// What OpenCode 1 and OpenCode 2 have in common for a chat. opencode-v1.ts and opencode-v2.ts translate the two APIs.
import { randomBytes } from 'crypto'
import {
  EFFORTS,
  type AgentCommand,
  type AgentMode,
  type AgentModel,
  type AgentMsg,
  type AgentQuestion,
  type Effort,
  type McpStatus
} from '@shared/api'
import { questionResult } from './ask-queue'
import { STUDIO_TOOLS } from './mcp'

export type OpenCodeEvent =
  | { type: 'msg'; msg: AgentMsg }
  | { type: 'start' }
  | { type: 'end'; outcome: 'done' | 'stopped' | 'failed'; error?: string }
  /** One model call; model: providerID/modelID. */
  | { type: 'step'; tokens: Tokens; cost: number; model: string | null }
  /** The model has read the user messages up to this one. */
  | { type: 'read'; id: string }
  /** call: the id of the tool row it belongs to. */
  | { type: 'ask'; id: string; action: string; resources: string[]; call: string | null }
  | { type: 'question'; id: string; questions: AgentQuestion[] }

export interface Tokens {
  input: number
  output: number
  reasoning: number
  cache: { read: number; write: number }
}
export interface Rule {
  action: string
  resource: string
  effect: 'allow' | 'ask' | 'deny'
}
/** context: the model's window in tokens. */
export type OpenCodeModel = AgentModel & { context: number | null }
export interface ModelPick {
  model: string | null // providerID/modelID
  variant: string | null
}
export interface Prompt extends ModelPick {
  id: string // see messageId()
  text: string
  images: { name: string; mime: string; url: string }[] // data: URLs
  agent: 'build' | 'plan'
  system: string
}

/** One server and workspace. `session` is OpenCode's own id. */
export interface OpenCodeApi {
  readonly major: 1 | 2
  readonly closed: AbortSignal
  listen(session: string, on: (e: OpenCodeEvent) => void): () => void
  models(): Promise<OpenCodeModel[]>
  create(title: string, rules: Rule[]): Promise<string>
  rename(session: string, title: string): Promise<void>
  setRules(session: string, rules: Rule[]): Promise<void>
  remove(session: string): Promise<void>
  /** Copies the session, without the message `before` and what follows it. */
  fork(session: string, before?: string): Promise<string>
  history(session: string): Promise<AgentMsg[]>
  /** Returns the message's id. While a turn runs the message joins it. */
  prompt(session: string, p: Prompt): Promise<string>
  /** Runs a command or skill; fails later through `failed`, because OpenCode 1 answers when the turn is over. */
  command(
    session: string,
    name: string,
    args: string,
    p: Prompt,
    failed: (e: unknown) => void
  ): Promise<string | undefined>
  compact(session: string, model: string | null, failed: (e: unknown) => void): Promise<void>
  interrupt(session: string): Promise<void>
  /** Takes back a message the model has not read. */
  unsend(session: string, message: string): Promise<void>
  /** message: why not, for the model; the turn goes on. null allows the call once. */
  permit(session: string, ask: string, refusal: string | null): Promise<void>
  /** replies: by question id; a question left out was skipped. */
  answer(
    session: string,
    ask: string,
    questions: AgentQuestion[],
    replies: Record<string, string[]>
  ): Promise<void>
  commands(): Promise<AgentCommand[]>
  /** Registers the companion MCP server. */
  connectStudio(): Promise<void>
  disconnectStudio(): Promise<void>
  mcp(): Promise<McpStatus[]>
}

export const MCP_TIMEOUT_MS = 24 * 60 * 60_000 // request_review waits for the user
export const splitModel = (model: string): { providerID: string; modelID: string } => {
  const at = model.indexOf('/')
  return { providerID: model.slice(0, at), modelID: model.slice(at + 1) }
}
export const effortsOf = (variants: string[]): Effort[] =>
  EFFORTS.filter((e) => variants.includes(e))

let lastMs = 0
let counter = 0
/** An id that sorts after the earlier ones: OpenCode 1 compares ids to find what it has not answered yet. */
export function messageId(now = Date.now()): string {
  if (now !== lastMs) {
    lastMs = now
    counter = 0
  }
  const time = BigInt.asUintN(48, BigInt(now) * 0x1000n + BigInt(++counter))
  return `msg_${time.toString(16).padStart(12, '0')}${randomBytes(7).toString('hex')}`
}

/** The companion MCP server's name in OpenCode, which registers servers per folder: all chats share it. */
export const STUDIO = 'studio'
const OWN_TOOL = /^studio_(.+)$/

/** OpenCode's tool under the name and arguments the transcript and the permission rules know. */
export function appTool(
  name: string,
  raw: unknown
): { name: string; input: Record<string, unknown> } {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const own = OWN_TOOL.exec(name)?.[1]
  if (own) {
    const tool = STUDIO_TOOLS.find((t) => t.mcpName === own)?.name ?? own
    return { name: `mcp__studio__${tool}`, input }
  }
  const { filePath, path, oldString, newString, patchText, ...rest } = input
  const file = filePath ?? path
  switch (name) {
    case 'bash':
    case 'shell':
      return { name: 'Bash', input }
    case 'read':
      return { name: 'Read', input: { file_path: file, ...rest } }
    case 'edit':
      return {
        name: 'Edit',
        input: { file_path: file, old_string: oldString, new_string: newString, ...rest }
      }
    case 'write':
      return { name: 'Write', input: { file_path: file, ...rest } }
    case 'patch':
    case 'apply_patch':
      return {
        name: 'file changes',
        input: {
          changes: [
            ...String(patchText ?? '').matchAll(
              /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm
            )
          ].map((m) => ({ path: m[1].trim() })),
          patch: patchText
        }
      }
    case 'glob':
      return { name: 'Glob', input }
    case 'grep':
      return { name: 'Grep', input }
    case 'webfetch':
      return { name: 'WebFetch', input }
    case 'websearch':
      return { name: 'WebSearch', input }
    case 'todowrite':
      return { name: 'TodoWrite', input }
    case 'question':
      return { name: 'request_user_input', input }
    default:
      return { name, input }
  }
}

/** Provider call ids may repeat within a session. */
export const rowId = (message: unknown, call: unknown): string => `${message}:${call}`

export function toolCall(id: string, name: string, raw: unknown, timestamp?: number): AgentMsg {
  return { type: 'tool', id, ...appTool(name, raw), parent: null, ...(timestamp && { timestamp }) }
}

export function toolResult(
  id: string,
  name: string,
  input: unknown,
  r: { text: string; failed: boolean; metadata?: Record<string, unknown> }
): AgentMsg {
  const { answers, exit } = r.metadata ?? {}
  const asked = (input as { questions?: { question?: unknown }[] } | undefined)?.questions
  // the answers in the shape the transcript reads
  if (name === 'question' && !r.failed && Array.isArray(answers) && Array.isArray(asked)) {
    const questions = asked.map((q, i) => ({
      id: String(i),
      header: '',
      question: String(q?.question ?? ''),
      options: [],
      multiSelect: false,
      allowOther: true
    }))
    const replies = Object.fromEntries(answers.map((a, i) => [String(i), [a].flat().map(String)]))
    return {
      type: 'tool-result',
      id,
      text: JSON.stringify(questionResult(questions, replies)),
      error: false
    }
  }
  const failed = r.failed || (typeof exit === 'number' && exit !== 0)
  return { type: 'tool-result', id, text: r.text, error: failed }
}

const all = (effect: Rule['effect'], ...actions: string[]): Rule[] =>
  actions.map((action) => ({ action, resource: '*', effect }))

/** Studio tools that always go through the app: they ask the user, or decide per call whether to. */
const DECIDED = STUDIO_TOOLS.flatMap((t) =>
  t.mcpName && (t.requiresApproval || t.mcpName === 'add_ref') ? [t.mcpName] : []
)

/** The session's permission rules, over the user's own OpenCode config; the last match wins. */
export function sessionRules(major: 1 | 2, mode: AgentMode): Rule[] {
  const free = mode === 'auto' || mode === 'acceptEdits' // see FREE in agent.ts
  return [
    ...(free
      ? all('allow', '*', 'external_directory')
      : [
          ...all('ask', '*'),
          ...all('allow', 'question', 'read', 'glob', 'grep', 'list', 'lsp', 'skill'),
          ...all('allow', 'todowrite', 'todoread', 'plan_enter', 'plan_exit'),
          { action: 'read', resource: '*.env', effect: 'ask' as const },
          { action: 'read', resource: '*.env.*', effect: 'ask' as const },
          { action: 'read', resource: '*.env.example', effect: 'allow' as const }
        ]),
    ...(mode === 'plan' ? all('deny', 'edit') : []),
    // this app shows one agent per chat, and follows only its session
    ...(major === 1
      ? all('deny', 'task')
      : all('deny', 'subagent', 'automation_create', 'automation_update', 'automation_resume')),
    ...all('allow', `${STUDIO}_*`),
    ...all('ask', ...(free ? ['add_ref'] : DECIDED).map((tool) => `${STUDIO}_${tool}`))
  ]
}

/** One answer without tools, in a session of its own: OpenCode 2's endpoint for this refuses free models. */
export async function complete(
  api: OpenCodeApi,
  system: string,
  text: string,
  model: string | null,
  ms: number
): Promise<string> {
  // free models also refuse a session that denies tools, so asks are turned down as they come
  const session = await api.create('Title', all('ask', '*'))
  const texts: string[] = []
  const stop = AbortSignal.any([api.closed, AbortSignal.timeout(ms)])
  let unlisten = (): void => undefined
  const done = new Promise<void>((resolve, reject) => {
    stop.addEventListener('abort', () => reject(new Error('OpenCode did not answer in time.')))
    unlisten = api.listen(session, (e) => {
      if (e.type === 'msg' && e.msg.type === 'text' && !e.msg.delta && !e.msg.thought)
        texts.push(e.msg.text)
      else if (e.type === 'ask') api.permit(session, e.id, 'Answer without tools.').catch(reject)
      else if (e.type === 'end') {
        if (e.outcome === 'done') resolve()
        else reject(new Error(e.error ?? 'OpenCode stopped.'))
      }
    })
  })
  const prompt = { id: messageId(), text, system, model, variant: null, images: [] }
  try {
    await Promise.all([done, api.prompt(session, { ...prompt, agent: 'build' })])
    return texts.join('\n')
  } catch (e) {
    await api.interrupt(session).catch(() => undefined)
    throw e
  } finally {
    unlisten()
    await api.remove(session).catch((e) => console.error(`OpenCode title session: ${e}`))
  }
}
