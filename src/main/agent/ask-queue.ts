import {
  CAPABILITIES,
  type AgentQuestion,
  type AgentState,
  type PermissionAsk,
  type Permit,
  type Provider
} from '@shared/api'

/** Pending permission/question prompts for one agent service, wired to AbortSignal. */
export class AskQueue {
  private asks = new Map<string, { ask: PermissionAsk; done: (p: Permit) => void }>()

  constructor(private emit: (payload: PermissionAsk | { done: string }) => void) {}

  ask(ask: PermissionAsk, signal: AbortSignal): Promise<Permit> {
    if (signal.aborted) return Promise.resolve({ id: ask.id, decision: 'deny' })
    return new Promise<Permit>((resolve) => {
      const abort = (): void => done({ id: ask.id, decision: 'deny' })
      const done = (p: Permit): void => {
        if (!this.asks.delete(ask.id)) return
        signal.removeEventListener('abort', abort)
        this.emit({ done: ask.id })
        resolve(p)
      }
      this.asks.set(ask.id, { ask, done })
      signal.addEventListener('abort', abort, { once: true })
      this.emit(ask)
    })
  }

  pending(): PermissionAsk[] {
    return [...this.asks.values()].map((a) => a.ask)
  }

  permit(p: Permit): void {
    this.asks.get(p.id)?.done(p)
  }

  denyAll(): void {
    for (const [id, { done }] of [...this.asks]) done({ id, decision: 'deny' })
  }
}

export function offState(provider: Provider): AgentState {
  return {
    provider,
    capabilities: CAPABILITIES[provider],
    build: null,
    sessionId: null,
    status: 'off',
    mode: 'default',
    model: null,
    effort: null,
    context: null,
    cost: provider === 'claude' ? 0 : null,
    usage: null,
    auth: null,
    error: null
  }
}

export const targetInstruction = (version?: string): string =>
  version
    ? `\nThis build targets Minecraft Java ${version}. Use its block catalog and state properties.\n`
    : ''

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'

export function parseQuestions(
  input: Record<string, unknown>,
  provider: 'claude' | 'codex'
): AgentQuestion[] {
  if (!Array.isArray(input.questions)) return []
  return input.questions
    .filter(isRecord)
    .map((q): AgentQuestion => {
      const question = String(q.question ?? '')
      const options = Array.isArray(q.options)
        ? q.options.filter(isRecord).map((o) => ({
            label: String(o.label ?? ''),
            description: String(o.description ?? ''),
            ...(provider === 'claude' && typeof o.preview === 'string' && o.preview
              ? { preview: o.preview }
              : {})
          }))
        : []
      return provider === 'claude'
        ? {
            id: question,
            header: String(q.header ?? ''),
            question,
            options,
            multiSelect: Boolean(q.multiSelect),
            allowOther: true
          }
        : {
            id: String(q.id ?? ''),
            header: String(q.header ?? ''),
            question,
            options,
            multiSelect: false,
            allowOther: Boolean(q.isOther) || options.length === 0,
            secret: Boolean(q.isSecret)
          }
    })
    .filter((q) => q.id.length > 0 && q.question.length > 0)
}

export function trimAnswers(answers: Record<string, string[]> | undefined): [string, string[]][] {
  return Object.entries(answers ?? {})
    .map(([k, v]): [string, string[]] => [k, v.map((s) => s.trim()).filter(Boolean)])
    .filter(([, v]) => v.length > 0)
}
