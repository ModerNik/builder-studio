import { randomUUID } from 'crypto'
import type { AgentQuestion, PermissionAsk, Permit } from '@shared/api'

export const questionInstruction = (tool: string, fallback?: string): string =>
  `\nMake creative and technical decisions yourself, and mention the important ones in your reply. Ask only when the answer would change the build a lot and you cannot find or infer it. To ask, call ${tool} in this chat with all questions together, not as a list in a message. ` +
  'Offer short choices with a recommendation, or omit options for free text such as a link. ' +
  'If a question is skipped, decide yourself and do not ask it again. Render reviews are separate from questions. ' +
  (fallback ? `If the quiz tool is unavailable, use ${fallback}. ` : '') +
  '\n'

export function questionResult(
  questions: AgentQuestion[],
  replies: Record<string, string[]>
): {
  answers: { question: string; answer: string[] }[]
} {
  return {
    answers: questions.map((q) => ({
      question: q.question,
      answer: q.secret && replies[q.id]?.length ? ['••••'] : (replies[q.id] ?? [])
    }))
  }
}

export class AskQueue {
  private asks = new Map<string, { ask: PermissionAsk; done: (p: Permit) => void }>()

  constructor(private emit: (payload: PermissionAsk | { done: string }) => void) {}

  async quiz(
    build: string,
    questions: AgentQuestion[],
    signal: AbortSignal
  ): Promise<Record<string, string[]>> {
    const reply = await this.ask(
      {
        id: randomUUID(),
        build,
        tool: 'ask_questions',
        kind: 'question',
        questions,
        input: { questions },
        title: null,
        reason: null,
        guard: null,
        rule: null,
        agent: null
      },
      signal
    )
    signal.throwIfAborted()
    return reply.decision === 'allow' ? Object.fromEntries(trimAnswers(reply.answers)) : {}
  }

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

export const targetInstruction = (build: string, version?: string): string =>
  `\nThis conversation belongs to builds/${build}. Other agents may be working on other builds in this workspace: work only on builds/${build} unless the user names another, whatever status says is open. Never run Git commands that touch the whole workspace (stash, reset, checkout, clean, add -A); limit them to builds/${build}.\n` +
  `Your replies show Markdown images. Put renders next to the words about them: ![Roof from the southeast](builds/${build}/out/<run>/iso_se.png), path from the workspace root, short caption in the brackets. Pictures on consecutive lines form one group. When comparing options, name the option in every caption. Use single view files; sheet.png and tiled images (render.compare) are for your own checks. Use show_sheet only for renders the user needs before your reply, and do not repeat those in it.\n` +
  (version
    ? `This build targets Minecraft Java ${version}. "$MCB_PYTHON" -m tools.blocks lists its blocks and the shapes each comes in.\n`
    : '')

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
