// OpenCode 2 (one server for all folders, its own HTTP API and event names) as an OpenCodeApi.
import {
  EFFORTS,
  type AgentCommand,
  type AgentMsg,
  type AgentQuestion,
  type McpStatus,
  type QuestionOption
} from '@shared/api'
import { MCP_URL } from '@shared/constants'
import {
  MCP_TIMEOUT_MS,
  STUDIO,
  effortsOf,
  rowId,
  splitModel,
  toolCall,
  toolResult,
  type ModelPick,
  type OpenCodeApi,
  type OpenCodeEvent,
  type OpenCodeModel,
  type Prompt,
  type Rule,
  type Tokens
} from './opencode-api'
import type { OpenCodeConnection, RawEvent } from './opencode-server'

const CATALOG_MS = 20_000 // a cold server lists its models only after a while
const MCP_START_MS = 20_000
const INSTRUCTIONS = 'builder-studio'

interface StructuredError {
  type: string
  message: string
}
type Content = { type: 'text'; text: string } | { type: 'file'; uri: string; name?: string | null }
interface ModelRef {
  providerID: string
  id: string
  variant?: string
}
interface Field {
  key: string
  type: string
  title?: string
  description?: string
  hidden?: boolean
  when?: unknown[]
  options?: { value: string; label: string; description?: string }[]
  custom?: boolean
}
interface Form {
  id: string
  sessionID: string
  fields: Field[]
}
type Block =
  | { type: 'text' | 'reasoning'; text: string }
  | {
      type: 'tool'
      id: string
      name: string
      state: {
        status: 'streaming' | 'running' | 'completed' | 'error'
        input: unknown
        content?: Content[]
        error?: StructuredError
        metadata?: Record<string, unknown>
      }
    }
interface Message {
  id: string
  type: string
  time: { created: number; completed?: number }
  text?: string
  content?: Block[]
  outcome?: 'succeeded' | 'failed' | 'interrupted'
  error?: StructuredError
  status?: string // of a compaction
}

const contentText = (content: Content[] | undefined): string =>
  (content ?? []).map((c) => (c.type === 'text' ? c.text : (c.name ?? 'file'))).join('\n')
const textId = (message: unknown, kind: string, ordinal: unknown): string =>
  `${message}:${kind}:${ordinal}`

/** The form as questions, or null when it holds something the question card cannot ask. */
function questionsOf({ fields }: Form): AgentQuestion[] | null {
  const plain = (f: Field): boolean =>
    (f.type === 'string' || f.type === 'multiselect') && !f.hidden && !f.when?.length
  if (!fields.length || !fields.every(plain)) return null
  return fields.map((f) => ({
    id: f.key,
    header: f.description ? (f.title ?? '') : '',
    question: f.description ?? f.title ?? f.key,
    options: (f.options ?? []).map((o): QuestionOption => ({
      label: o.label,
      description: o.description ?? ''
    })),
    multiSelect: f.type === 'multiselect',
    allowOther: f.custom !== false || !f.options?.length
  }))
}

/** One session's events. */
export class V2Events {
  private names = new Map<string, string>() // tool names by row id
  private inputs = new Map<string, unknown>()
  private model: string | null = null

  constructor(
    private session: string,
    private unanswerable: (form: string) => void
  ) {}

  read(e: RawEvent): OpenCodeEvent[] {
    const d = (e.data ?? {}) as Record<string, unknown> & { form?: Form; error?: StructuredError }
    if ((d.sessionID ?? d.form?.sessionID) !== this.session) return []
    const msg = (m: AgentMsg): OpenCodeEvent[] => [{ type: 'msg', msg: m }]
    const text = /^session\.(text|reasoning)\.(delta|ended)$/.exec(e.type)
    if (text) {
      const delta = text[2] === 'delta'
      const value = String((delta ? d.delta : d.text) ?? '')
      if (!value || (!delta && !value.trim())) return []
      return msg({
        type: 'text',
        id: textId(d.assistantMessageID, text[1], d.ordinal),
        text: value,
        parent: null,
        ...(delta && { delta }),
        ...(text[1] === 'reasoning' && { thought: true })
      })
    }
    const row = rowId(d.assistantMessageID, d.id)
    switch (e.type) {
      case 'session.execution.started':
        return [{ type: 'start' }]
      case 'session.execution.succeeded':
        return [{ type: 'end', outcome: 'done' }]
      case 'session.execution.interrupted':
        return [{ type: 'end', outcome: 'stopped' }]
      case 'session.execution.failed':
        return [{ type: 'end', outcome: 'failed', error: d.error?.message }]
      case 'session.inbox.delivered':
        return [{ type: 'read', id: String(d.inboxID) }]
      case 'session.step.started': {
        const { providerID, id } = d.model as ModelRef
        this.model = `${providerID}/${id}`
        return []
      }
      case 'session.step.ended':
        return [
          { type: 'step', tokens: d.tokens as Tokens, cost: Number(d.cost ?? 0), model: this.model }
        ]
      case 'session.tool.input.started':
        this.names.set(row, String(d.name))
        return []
      case 'session.tool.called':
        this.inputs.set(row, d.input)
        return msg(toolCall(row, this.names.get(row) ?? 'tool', d.input))
      case 'session.tool.success':
      case 'session.tool.failed': {
        const name = this.names.get(row) ?? 'tool'
        const out: AgentMsg[] = []
        // refused before it was called, such as arguments that did not parse
        if (!this.inputs.has(row)) out.push(toolCall(row, name, {}))
        out.push(
          toolResult(row, name, this.inputs.get(row), {
            text: d.error?.message ?? contentText(d.content as Content[]),
            failed: e.type === 'session.tool.failed',
            metadata: d.metadata as Record<string, unknown> | undefined
          })
        )
        this.names.delete(row)
        this.inputs.delete(row)
        return out.flatMap(msg)
      }
      case 'session.retry.scheduled':
        return msg({
          type: 'note',
          id: `retry:${Date.now()}`,
          text: `retry ${d.attempt}: ${d.error?.message}`,
          error: true
        })
      case 'session.compaction.ended':
        return msg({ type: 'note', id: `compact:${Date.now()}`, text: 'context compacted' })
      case 'session.compaction.failed':
        return msg({
          type: 'note',
          id: `compact:${Date.now()}`,
          text: `compaction failed: ${d.error?.message}`,
          error: true
        })
      case 'permission.asked': {
        const source = d.source as { messageID: string; id: string } | undefined
        return [
          {
            type: 'ask',
            id: String(d.id),
            action: String(d.action),
            resources: (d.resources as string[] | undefined) ?? [],
            call: source ? rowId(source.messageID, source.id) : null
          }
        ]
      }
      case 'form.created': {
        const { id } = d.form!
        const questions = questionsOf(d.form!)
        if (questions) return [{ type: 'question', id, questions }]
        this.unanswerable(id)
        return msg({
          type: 'note',
          id: `form:${id}`,
          text: 'An MCP server asked for a form that Builder Studio cannot show, so it was canceled.',
          error: true
        })
      }
      default:
        return []
    }
  }
}

/** A stored conversation, oldest first, as the transcript shows it. */
export function v2History(stored: Message[]): AgentMsg[] {
  const out: AgentMsg[] = []
  let turn: string | null = null // the user message that started the running turn
  for (const m of stored) {
    const timestamp = m.time.created
    if (m.type === 'user')
      out.push({
        type: 'user',
        id: m.id,
        text: m.text ?? '',
        timestamp,
        ...(turn ? { steer: true } : { point: (turn = m.id) })
      })
    else if (m.type === 'idle' && turn) {
      const text =
        m.outcome === 'interrupted' ? 'Stopped' : (m.error?.message ?? m.outcome ?? 'completed')
      out.push({
        type: 'turn-end',
        id: turn,
        text: m.outcome === 'succeeded' ? 'completed' : text,
        error: m.outcome === 'failed'
      })
      turn = null
    } else if (m.type === 'compaction' && m.status !== 'running')
      out.push(
        m.status === 'completed'
          ? { type: 'note', id: m.id, text: 'context compacted', timestamp }
          : { type: 'note', id: m.id, text: `compaction failed: ${m.error?.message}`, error: true }
      )
    else if (m.type === 'assistant') {
      const ordinals = { text: 0, reasoning: 0 } // counted per kind, as the live events do
      for (const b of m.content ?? []) {
        if (b.type !== 'tool') {
          const id = textId(m.id, b.type, ordinals[b.type]++)
          if (b.text.trim())
            out.push({
              type: 'text',
              id,
              text: b.text,
              parent: null,
              timestamp,
              ...(b.type === 'reasoning' && { thought: true })
            })
          continue
        }
        const { state } = b
        const id = rowId(m.id, b.id)
        out.push(toolCall(id, b.name, state.input, timestamp))
        if (state.status === 'completed' || state.status === 'error')
          out.push(
            toolResult(id, b.name, state.input, {
              text: state.error?.message ?? contentText(state.content),
              failed: state.status === 'error',
              metadata: state.metadata
            })
          )
      }
    }
  }
  return out
}

/** Asks again until the answer is ready. */
async function until<T>(ms: number, ask: () => Promise<T>, ready: (t: T) => boolean): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const answer = await ask()
    if (ready(answer) || Date.now() > end) return answer
    await new Promise((r) => setTimeout(r, 250))
  }
}

export class OpenCodeV2 implements OpenCodeApi {
  readonly major = 2
  readonly closed: AbortSignal
  private at: string
  private picks = new Map<string, string>() // the agent and model each session was last set to
  private skills = new Map<string, string>() // ids by name

  constructor(
    private c: OpenCodeConnection,
    private workspace: string
  ) {
    this.closed = c.closed
    this.at = `?location%5Bdirectory%5D=${encodeURIComponent(workspace)}`
  }
  private async get<T>(path: string): Promise<T> {
    return (await this.c.call<{ data: T }>('GET', path)).data
  }

  listen(session: string, on: (e: OpenCodeEvent) => void): () => void {
    const events = new V2Events(session, (form) => {
      this.c
        .call('DELETE', `/api/session/${session}/form/${form}`)
        .catch((e) => console.error(`OpenCode form: ${e}`))
    })
    return this.c.on((e) => events.read(e).forEach(on))
  }

  async models(): Promise<OpenCodeModel[]> {
    const list = await until(
      CATALOG_MS,
      () =>
        this.get<
          {
            id: string
            providerID: string
            name: string
            enabled: boolean
            status: string
            variants: { id: string }[]
            limit: { context: number }
            experimental?: { defaultVariant?: string }
          }[]
        >(`/api/model${this.at}`),
      (models) => models.length > 0
    )
    const [first, providers] = await Promise.all([
      this.get<ModelRef | null>(`/api/model/default${this.at}`),
      this.get<{ id: string; name: string }[]>(`/api/provider${this.at}`)
    ])
    const names = new Map(providers.map((p) => [p.id, p.name]))
    return list
      .filter((m) => m.enabled && m.status !== 'deprecated')
      .map((m) => ({
        value: `${m.providerID}/${m.id}`,
        name: `${m.name} · ${names.get(m.providerID) ?? m.providerID}`,
        isDefault: first?.providerID === m.providerID && first.id === m.id,
        efforts: effortsOf(m.variants.map((v) => v.id)),
        defaultEffort: EFFORTS.find((e) => e === m.experimental?.defaultVariant),
        context: m.limit.context || null
      }))
  }

  /** The model a session gets; without a pick OpenCode's default, so a chat can go back to it. */
  private async ref(pick: ModelPick): Promise<ModelRef | null> {
    let ref: ModelRef | null
    if (pick.model) {
      const { providerID, modelID } = splitModel(pick.model)
      ref = { providerID, id: modelID }
    } else ref = await this.get<ModelRef | null>(`/api/model/default${this.at}`)
    return (
      ref && {
        providerID: ref.providerID,
        id: ref.id,
        ...(pick.variant && { variant: pick.variant })
      }
    )
  }

  async create(title: string, permissions: Rule[]): Promise<string> {
    const { data } = await this.c.call<{ data: { id: string } }>('POST', '/api/session', {
      title,
      permissions,
      location: { directory: this.workspace }
    })
    return data.id
  }
  async rename(session: string, title: string): Promise<void> {
    await this.c.call('PATCH', `/api/session/${session}`, { title })
  }
  async setRules(session: string, permissions: Rule[]): Promise<void> {
    await this.c.call('PATCH', `/api/session/${session}`, { permissions })
  }
  async remove(session: string): Promise<void> {
    await this.c.call('DELETE', `/api/session/${session}`)
    this.picks.delete(session)
  }
  async fork(session: string, before?: string): Promise<string> {
    const { data } = await this.c.call<{ data: { id: string } }>(
      'POST',
      `/api/session/${session}/fork`,
      before ? { before } : {}
    )
    return data.id
  }
  async history(session: string): Promise<AgentMsg[]> {
    const stored: Message[] = []
    let query = 'order=asc'
    for (;;) {
      const page = await this.c.call<{ data: Message[]; cursor: { next?: string | null } }>(
        'GET',
        `/api/session/${session}/message?limit=200&${query}`
      )
      stored.push(...page.data)
      if (!page.cursor.next || !page.data.length) return v2History(stored)
      query = `cursor=${encodeURIComponent(page.cursor.next)}`
    }
  }

  private async prepare(session: string, p: Prompt): Promise<void> {
    await this.c.call(
      'PUT',
      `/api/experimental/session/${session}/instructions/entries/${INSTRUCTIONS}`,
      { value: p.system }
    )
    const pick = JSON.stringify([p.agent, p.model, p.variant])
    if (this.picks.get(session) === pick) return
    const model = await this.ref(p)
    await this.c.call('POST', `/api/session/${session}/agent`, { agent: p.agent })
    if (model) await this.c.call('POST', `/api/session/${session}/model`, { model })
    this.picks.set(session, pick)
  }
  private files(p: Prompt): { uri: string; name: string }[] {
    return p.images.map((i) => ({ uri: i.url, name: i.name }))
  }
  async prompt(session: string, p: Prompt, skills: { id: string }[] = []): Promise<string> {
    await this.prepare(session, p)
    await this.c.call('POST', `/api/session/${session}/prompt`, {
      id: p.id,
      text: p.text,
      files: this.files(p),
      ...(skills.length && { skills })
    })
    return p.id
  }
  async command(
    session: string,
    name: string,
    args: string,
    p: Prompt,
    failed: (e: unknown) => void
  ): Promise<string | undefined> {
    const skill = this.skills.get(name)
    if (skill) return this.prompt(session, p, [{ id: skill }])
    await this.prepare(session, p)
    this.c
      .call(
        'POST',
        `/api/session/${session}/command`,
        { name, text: args, files: this.files(p) },
        0
      )
      .catch(failed)
    return undefined
  }
  async compact(session: string): Promise<void> {
    await this.c.call('POST', `/api/session/${session}/compact`, {})
  }
  async interrupt(session: string): Promise<void> {
    await this.c.call('POST', `/api/session/${session}/interrupt`)
  }
  async unsend(session: string, message: string): Promise<void> {
    await this.c.call('DELETE', `/api/session/${session}/inbox/${message}`)
  }

  async permit(session: string, ask: string, refusal: string | null): Promise<void> {
    await this.c.call(
      'POST',
      `/api/session/${session}/permission/${ask}/reply`,
      refusal === null ? { decision: 'once' } : { decision: 'reject', message: refusal }
    )
  }
  async answer(
    session: string,
    ask: string,
    questions: AgentQuestion[],
    replies: Record<string, string[]>
  ): Promise<void> {
    const answer = Object.fromEntries(
      questions.flatMap((q) => {
        const reply = replies[q.id]
        if (!reply?.length) return []
        return [[q.id, q.multiSelect ? reply : reply.join(', ')]]
      })
    )
    await this.c.call('POST', `/api/session/${session}/form/${ask}/reply`, { answer })
  }

  async commands(): Promise<AgentCommand[]> {
    const [commands, skills] = await Promise.all([
      this.get<{ name: string; description?: string }[]>(`/api/command${this.at}`),
      this.get<{ id: string; name: string; description?: string }[]>(`/api/skill${this.at}`)
    ])
    const taken = new Set(commands.map((c) => c.name))
    const own = skills.filter((k) => !taken.has(k.name))
    this.skills = new Map(own.map((k) => [k.name, k.id]))
    return [
      ...commands.map((c) => ({ name: c.name, description: c.description ?? '', hint: '' })),
      ...own.map((k) => ({
        name: k.name,
        description: k.description ?? '',
        hint: '',
        skill: true
      }))
    ]
  }

  async connectStudio(): Promise<void> {
    const timeout = { execution: MCP_TIMEOUT_MS }
    await this.c.call('PUT', `/api/experimental/mcp/${STUDIO}${this.at}`, {
      config: { type: 'remote', url: MCP_URL, oauth: false, codemode: false, timeout }
    })
    const own = await until(
      MCP_START_MS,
      async () => (await this.mcp()).find((m) => m.name === STUDIO),
      (m) => !!m && m.status !== 'pending'
    )
    if (own?.status !== 'connected') throw new Error(own?.error ?? own?.status ?? 'no answer')
  }
  async disconnectStudio(): Promise<void> {
    await this.c.call('DELETE', `/api/experimental/mcp/${STUDIO}${this.at}`)
  }
  async mcp(): Promise<McpStatus[]> {
    const all = await this.get<{ name: string; status: { status: string; error?: string } }[]>(
      `/api/mcp${this.at}`
    )
    return all.map(({ name, status }) => ({
      name,
      status: status.status,
      scope: null,
      error: status.error ?? null
    }))
  }
}
