// OpenCode 1 (opencode serve, HTTP and one event stream per folder) as an OpenCodeApi.
import type {
  AgentCommand,
  AgentModel,
  AgentMsg,
  AgentQuestion,
  McpStatus,
  QuestionOption
} from '@shared/api'
import { MCP_URL } from '@shared/constants'
import {
  MCP_TIMEOUT_MS,
  STUDIO,
  effortsOf,
  messageId,
  rowId,
  splitModel,
  toolCall,
  toolResult,
  type OpenCodeApi,
  type OpenCodeEvent,
  type OpenCodeModel,
  type Prompt,
  type Rule,
  type Tokens
} from './opencode-api'
import type { OpenCodeConnection, RawEvent } from './opencode-server'

interface NamedError {
  name: string
  data?: { message?: string }
}
interface Info {
  id: string
  sessionID: string
  role: 'user' | 'assistant'
  time: { created: number; completed?: number }
  parentID?: string
  summary?: unknown // true on the assistant message of a compaction
  finish?: string
  providerID?: string // on answers, like modelID
  modelID?: string
  error?: NamedError
}
interface Part {
  id: string
  sessionID: string
  messageID: string
  type: string
  text?: string
  synthetic?: boolean
  metadata?: { typed?: string } // see command()
  ignored?: boolean
  time?: { start?: number; end?: number }
  tool?: string
  callID?: string
  state?: {
    status: 'pending' | 'running' | 'completed' | 'error'
    input?: unknown
    output?: string
    error?: string
    metadata?: Record<string, unknown>
  }
  tokens?: Tokens
  cost?: number
}
type Stored = { info: Info; parts: Part[] }

const errorOf = (e: NamedError): string => e.data?.message || e.name
const modelOf = (i: Info): string | null =>
  i.providerID && i.modelID ? `${i.providerID}/${i.modelID}` : null
const isAbort = (e?: NamedError): boolean => e?.name === 'MessageAbortedError'
const thought = (p: Part): { thought?: true } => (p.type === 'reasoning' ? { thought: true } : {})
const isText = (p: Part): boolean => p.type === 'text' || p.type === 'reasoning'

function resultOf(p: Part): AgentMsg[] {
  const { state } = p
  if (state?.status !== 'completed' && state?.status !== 'error') return []
  return [
    toolResult(rowId(p.messageID, p.callID), String(p.tool), state.input, {
      text: (state.status === 'error' ? state.error : state.output) ?? '',
      failed: state.status === 'error',
      metadata: state.metadata
    })
  ]
}

/** One session's events. */
export class V1Events {
  private seen = new Map<string, Info>()
  private kinds = new Map<string, Part>() // texts being written, by part id
  private calls = new Set<string>() // tool rows already shown
  private busy = false
  private error: NamedError | undefined

  constructor(private session: string) {}

  read(e: RawEvent): OpenCodeEvent[] {
    const p = (e.properties ?? {}) as {
      sessionID?: string
      info?: Info
      part?: Part
      [key: string]: unknown
    }
    if ((p.sessionID ?? p.info?.sessionID ?? p.part?.sessionID) !== this.session) return []
    switch (e.type) {
      case 'message.updated':
        return this.message(p.info!)
      case 'message.part.updated':
        return this.part(p.part!)
      case 'message.part.delta': {
        const part = this.kinds.get(String(p.partID))
        if (!part || p.field !== 'text' || !p.delta) return []
        return [
          {
            type: 'msg',
            msg: {
              type: 'text',
              id: part.id,
              text: String(p.delta),
              parent: null,
              delta: true,
              ...thought(part)
            }
          }
        ]
      }
      case 'session.status':
        return this.status(p.status as { type: string; attempt?: number; message?: string })
      case 'session.idle':
        return this.end()
      case 'session.error': {
        this.error = p.error as NamedError | undefined
        if (this.busy || !this.error) return []
        // refused before it started, such as an unknown model
        this.busy = true
        return this.end()
      }
      case 'session.compacted':
        return [
          {
            type: 'msg',
            msg: { type: 'note', id: `compact:${Date.now()}`, text: 'context compacted' }
          }
        ]
      case 'permission.asked': {
        const call = p.tool as { messageID: string; callID: string } | undefined
        return [
          {
            type: 'ask',
            id: String(p.id),
            action: String(p.permission),
            resources: (p.patterns as string[] | undefined) ?? [],
            call: call ? rowId(call.messageID, call.callID) : null
          }
        ]
      }
      case 'question.asked':
        return [
          {
            type: 'question',
            id: String(p.id),
            questions: (
              p.questions as {
                question: string
                header: string
                options: QuestionOption[]
                multiple?: boolean
                custom?: boolean
              }[]
            ).map((q, i): AgentQuestion => ({
              id: String(i),
              header: q.header,
              question: q.question,
              options: q.options.map(({ label, description }) => ({ label, description })),
              multiSelect: !!q.multiple,
              allowOther: q.custom !== false
            }))
          }
        ]
      default:
        return []
    }
  }

  private message(info: Info): OpenCodeEvent[] {
    const known = this.seen.has(info.id)
    this.seen.set(info.id, info)
    if (known || info.role !== 'assistant') return []
    this.error = undefined // OpenCode went on after it, as after a full context
    return info.parentID ? [{ type: 'read', id: info.parentID }] : []
  }

  private part(p: Part): OpenCodeEvent[] {
    const info = this.seen.get(p.messageID)
    if (info?.role !== 'assistant') return []
    if (isText(p)) {
      if (info.summary === true) return [] // the compaction's own notes
      this.kinds.set(p.id, p)
      if (!p.time?.end || !p.text?.trim()) return []
      const text = p.text
      return [{ type: 'msg', msg: { type: 'text', id: p.id, text, parent: null, ...thought(p) } }]
    }
    if (p.type === 'step-finish' && p.tokens)
      return [{ type: 'step', tokens: p.tokens, cost: p.cost ?? 0, model: modelOf(info) }]
    if (p.type !== 'tool' || !p.state || p.state.status === 'pending') return []
    const id = rowId(p.messageID, p.callID)
    const msgs = resultOf(p)
    if (!this.calls.has(id)) {
      this.calls.add(id)
      msgs.unshift(toolCall(id, String(p.tool), p.state.input))
    }
    return msgs.map((msg) => ({ type: 'msg', msg }))
  }

  private status(s: { type: string; attempt?: number; message?: string }): OpenCodeEvent[] {
    if (s.type === 'idle') return this.end()
    const events: OpenCodeEvent[] = this.busy ? [] : [{ type: 'start' }]
    this.busy = true
    if (s.type === 'retry')
      events.push({
        type: 'msg',
        msg: {
          type: 'note',
          id: `retry:${Date.now()}`,
          text: `retry ${s.attempt}: ${s.message}`,
          error: true
        }
      })
    return events
  }

  /** OpenCode reports the end twice, and once more after a stop. */
  private end(): OpenCodeEvent[] {
    if (!this.busy) return []
    this.busy = false
    const { error } = this
    this.error = undefined
    this.kinds.clear()
    if (!error) return [{ type: 'end', outcome: 'done' }]
    if (isAbort(error)) return [{ type: 'end', outcome: 'stopped' }]
    return [{ type: 'end', outcome: 'failed', error: errorOf(error) }]
  }
}

/** What the user typed, when this is the hidden message ahead of a command. */
const typedOf = (m?: Stored): string | undefined =>
  m?.info.role === 'user' ? m.parts.find((p) => p.metadata?.typed)?.metadata?.typed : undefined

/** A stored conversation as the transcript shows it. */
export function v1History(stored: Stored[]): AgentMsg[] {
  const out: AgentMsg[] = []
  let turn: string | null = null // the user message that started it
  let last: Info | undefined // its latest answer
  const end = (): void => {
    if (!turn || !last?.time.completed || (last.finish === 'tool-calls' && !last.error)) return
    const stopped = isAbort(last.error)
    const text = stopped ? 'Stopped' : last.error ? errorOf(last.error) : 'completed'
    out.push({ type: 'turn-end', id: turn, text, error: !!last.error && !stopped })
  }
  for (const [i, { info, parts }] of stored.entries()) {
    const timestamp = info.time.created
    if (info.role === 'user') {
      if (parts.some((p) => p.type === 'compaction')) {
        out.push({ type: 'note', id: info.id, text: 'context compacted', timestamp })
        continue
      }
      const texts = parts.filter((p) => p.type === 'text' && !p.synthetic && !p.ignored)
      if (!texts.length) continue
      // sent into a running turn: the one before it was unanswered or not finished
      const steer = turn !== null && !last?.error && (!last || last.finish === 'tool-calls')
      if (!steer) {
        end()
        turn = info.id
        last = undefined
      }
      out.push({
        type: 'user',
        id: info.id,
        // OpenCode stores a command as the prompt it stands for
        text: typedOf(stored[i - 1]) ?? texts.map((p) => p.text).join('\n'),
        timestamp,
        ...(steer ? { steer } : { point: info.id })
      })
      continue
    }
    if (info.summary === true) continue
    last = info
    for (const p of parts) {
      if (isText(p) && p.text?.trim())
        out.push({ type: 'text', id: p.id, text: p.text, parent: null, timestamp, ...thought(p) })
      else if (p.type === 'tool' && p.state)
        out.push(
          toolCall(rowId(p.messageID, p.callID), String(p.tool), p.state.input, timestamp),
          ...resultOf(p)
        )
    }
  }
  end()
  return out
}

const v1Rules = (rules: Rule[]): { permission: string; pattern: string; action: string }[] =>
  rules.map((r) => ({ permission: r.action, pattern: r.resource, action: r.effect }))

/** Calls that answer when the model is done outlive fetch's own limit; the events tell how they went. */
const unlessSlow =
  (failed: (e: unknown) => void) =>
  (e: { cause?: { code?: string } }): void => {
    if (e?.cause?.code !== 'UND_ERR_HEADERS_TIMEOUT') failed(e)
  }

export class OpenCodeV1 implements OpenCodeApi {
  readonly major = 1
  readonly closed: AbortSignal

  constructor(private c: OpenCodeConnection) {
    this.closed = c.closed
  }

  listen(session: string, on: (e: OpenCodeEvent) => void): () => void {
    const events = new V1Events(session)
    return this.c.on((e) => events.read(e).forEach(on))
  }

  async models(): Promise<OpenCodeModel[]> {
    const [{ providers, default: first }, config] = await Promise.all([
      this.c.call<{
        providers: {
          id: string
          name: string
          models: Record<
            string,
            { name: string; limit?: { context?: number }; variants?: Record<string, unknown> }
          >
        }[]
        default: Record<string, string>
      }>('GET', '/config/providers'),
      this.c.call<{ model?: string }>('GET', '/config')
    ])
    const top = providers.find((p) => first[p.id])
    const preferred = config.model ?? (top && `${top.id}/${first[top.id]}`)
    return providers.flatMap((p) =>
      Object.entries(p.models).map(([id, m]): AgentModel & { context: number | null } => ({
        value: `${p.id}/${id}`,
        name: `${m.name} · ${p.name}`,
        isDefault: preferred === `${p.id}/${id}`,
        efforts: effortsOf(Object.keys(m.variants ?? {})),
        context: m.limit?.context || null
      }))
    )
  }

  async create(title: string, rules: Rule[]): Promise<string> {
    const body = { title, permission: v1Rules(rules) }
    return (await this.c.call<{ id: string }>('POST', '/session', body)).id
  }
  async rename(session: string, title: string): Promise<void> {
    await this.c.call('PATCH', `/session/${session}`, { title })
  }
  async setRules(session: string, rules: Rule[]): Promise<void> {
    await this.c.call('PATCH', `/session/${session}`, { permission: v1Rules(rules) })
  }
  async remove(session: string): Promise<void> {
    await this.c.call('DELETE', `/session/${session}`)
  }
  async fork(session: string, before?: string): Promise<string> {
    const all = before ? await this.stored(session) : []
    const hidden = all[all.findIndex(({ info }) => info.id === before) - 1]
    const body = before ? { messageID: typedOf(hidden) ? hidden.info.id : before } : {}
    return (await this.c.call<{ id: string }>('POST', `/session/${session}/fork`, body)).id
  }
  private stored(session: string): Promise<Stored[]> {
    return this.c.call('GET', `/session/${session}/message`)
  }
  async history(session: string): Promise<AgentMsg[]> {
    return v1History(await this.stored(session))
  }

  async prompt(session: string, p: Prompt): Promise<string> {
    await this.c.call('POST', `/session/${session}/prompt_async`, {
      messageID: p.id,
      ...(p.model && { model: splitModel(p.model) }),
      agent: p.agent,
      system: p.system,
      ...(p.variant && { variant: p.variant }),
      parts: [{ type: 'text', text: p.text }, ...this.files(p)]
    })
    return p.id
  }
  private files(p: Prompt): { type: 'file'; mime: string; filename: string; url: string }[] {
    return p.images.map((i) => ({ type: 'file', mime: i.mime, filename: i.name, url: i.url }))
  }
  async command(
    session: string,
    name: string,
    args: string,
    p: Prompt,
    failed: (e: unknown) => void
  ): Promise<string> {
    // the command itself takes no system prompt, so the instructions go ahead as a hidden message
    await this.c.call('POST', `/session/${session}/message`, {
      messageID: p.id,
      noReply: true,
      ...(p.model && { model: splitModel(p.model) }),
      agent: p.agent,
      parts: [{ type: 'text', text: p.system, synthetic: true, metadata: { typed: p.text } }]
    })
    const id = messageId()
    const body = {
      messageID: id,
      command: name,
      arguments: args,
      ...(p.model && { model: p.model }),
      agent: p.agent,
      ...(p.variant && { variant: p.variant }),
      parts: this.files(p)
    }
    this.c.call('POST', `/session/${session}/command`, body, 0).catch(unlessSlow(failed))
    return id
  }
  async compact(
    session: string,
    picked: string | null,
    failed: (e: unknown) => void
  ): Promise<void> {
    const model = picked ?? (await this.lastModel(session))
    if (!model) throw new Error('Send a message first: there is nothing to compact yet.')
    this.c
      .call('POST', `/session/${session}/summarize`, splitModel(model), 0)
      .catch(unlessSlow(failed))
  }
  private async lastModel(session: string): Promise<string | null> {
    const last = (await this.stored(session)).findLast(({ info }) => info.role === 'assistant')
    return last ? modelOf(last.info) : null
  }
  async interrupt(session: string): Promise<void> {
    await this.c.call('POST', `/session/${session}/abort`)
  }
  async unsend(session: string, message: string): Promise<void> {
    await this.c.call('DELETE', `/session/${session}/message/${message}`)
  }

  async permit(_session: string, ask: string, refusal: string | null): Promise<void> {
    await this.c.call(
      'POST',
      `/permission/${ask}/reply`,
      refusal === null ? { reply: 'once' } : { reply: 'reject', message: refusal }
    )
  }
  async answer(
    _session: string,
    ask: string,
    questions: AgentQuestion[],
    replies: Record<string, string[]>
  ): Promise<void> {
    const answers = questions.map((q) => replies[q.id] ?? [])
    await this.c.call('POST', `/question/${ask}/reply`, { answers })
  }

  async commands(): Promise<AgentCommand[]> {
    const list = await this.c.call<{ name: string; description?: string; source?: string }[]>(
      'GET',
      '/command'
    )
    return list.map((c) => ({
      name: c.name,
      description: c.description ?? '',
      hint: '',
      ...(c.source === 'skill' && { skill: true })
    }))
  }

  async connectStudio(): Promise<void> {
    const config = { type: 'remote', url: MCP_URL, oauth: false, timeout: MCP_TIMEOUT_MS }
    const all = await this.c.call<Record<string, { status: string; error?: string }>>(
      'POST',
      '/mcp',
      { name: STUDIO, config }
    )
    const own = all[STUDIO]
    if (own?.status !== 'connected') throw new Error(own?.error ?? own?.status ?? 'no answer')
  }
  async disconnectStudio(): Promise<void> {
    await this.c.call('POST', `/mcp/${STUDIO}/disconnect`)
  }
  async mcp(): Promise<McpStatus[]> {
    const all = await this.c.call<Record<string, { status: string; error?: string }>>('GET', '/mcp')
    return Object.entries(all).map(([name, s]) => ({
      name,
      status: s.status,
      scope: null,
      error: s.error ?? null
    }))
  }
}
