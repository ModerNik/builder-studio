// OpenCode as a provider, the way T3 Code runs it: through its own server, which opencode-server.ts starts and shares.
import { randomUUID } from 'crypto'
import { mkdirSync, readFileSync } from 'fs'
import { basename, join } from 'path'
import { setTimeout as sleep } from 'timers/promises'
import { z } from 'zod'
import { CAPABILITIES, offState } from '@shared/constants'
import type {
  AgentCapabilities,
  AgentCommand,
  AgentMode,
  AgentModel,
  AgentMsg,
  AgentRewindPoint,
  AgentSend,
  AgentSession,
  AgentState,
  Effort,
  HistoryPage,
  McpStatus,
  PermissionAsk,
  Permit,
  ProviderUsage,
  Settings
} from '@shared/api'
import { isMissing, toolPath, writeAtomic } from '../workspace/paths'
import { filesText, imageType, splitAttachments } from '../workspace/refs'
import type { AgentDeps } from './agent'
import { agentResources } from './agent-resources'
import { AskQueue, questionInstruction, targetInstruction, trimAnswers } from './ask-queue'
import { sliceHistoryMessages } from './history-page'
import { STUDIO_TOOLS } from './mcp'
import {
  appTool,
  complete,
  messageId,
  sessionRules,
  STUDIO,
  type OpenCodeApi,
  type OpenCodeEvent,
  type Prompt,
  type Tokens
} from './opencode-api'
import { OpenCodeError, type Lease, type OpenCodeHost } from './opencode-server'
import { guard, outsideRef, ruleAllows, suggestRule } from './permissions'
import { TITLE_SYSTEM, TITLE_TIMEOUT_MS } from './thread-title'

// session: OpenCode's own id. The app names chats by uuid.
const Saved = z.object({
  session: z.string(),
  workspace: z.string(),
  build: z.string(),
  title: z.string(),
  modified: z.number()
})
const Index = z.record(z.uuid(), Saved)

const STOP_MS = 5000
const CALL_MS = 1000
const DENIED =
  'The user denied this in Builder Studio. Do not try it again another way: go on without it, or ask how to proceed.'

type Event<T extends OpenCodeEvent['type']> = Extract<OpenCodeEvent, { type: T }>
interface Live {
  api: OpenCodeApi
  session: string
  leave(): void
}

const total = (t: Tokens): number => t.input + t.output + t.reasoning + t.cache.read + t.cache.write

/** What an ask is about when the call behind it is not known, as inside OpenCode 2's code mode. */
function askedTool(e: Event<'ask'>): { name: string; input: Record<string, unknown> } {
  switch (e.action) {
    case 'bash':
    case 'shell':
      return { name: 'Bash', input: { command: e.resources.join('\n') } }
    case 'edit':
      return { name: 'file changes', input: { changes: e.resources.map((path) => ({ path })) } }
    default:
      return { name: appTool(e.action, {}).name, input: { resources: e.resources } }
  }
}

export class OpenCodeAgent {
  readonly capabilities: AgentCapabilities = CAPABILITIES.opencode
  state = offState('opencode')
  private live: Live | null = null
  private epoch = 0
  private minecraftVersion: string | undefined
  private mode: AgentMode | null = null // the one the session's rules are for
  private abort = new AbortController()
  private asks: AskQueue
  private turn: string | null = null // the user message that started it
  private started = false // OpenCode works on the session
  private pick: Omit<Prompt, 'id' | 'text' | 'images'> | null = null // the turn's
  private steers = new Map<string, string>() // unread ones: OpenCode's message id -> the app's
  private calls = new Map<string, { name: string; input: Record<string, unknown> }>() // the turn's, by row id
  private outside = new Set<string>() // calls the user let out of the workspace
  private windows = new Map<string, number | null>() // context sizes by model

  constructor(
    private d: AgentDeps,
    private home: string,
    private host: OpenCodeHost
  ) {
    this.asks = new AskQueue((p) => this.d.emit('agent:ask', p))
  }

  private set(p: Partial<AgentState>): void {
    this.state = { ...this.state, ...p }
    this.d.emit('agent:state', this.state)
  }
  private emit(m: AgentMsg): void {
    this.d.emit('agent:msg', m)
  }

  private indexFile(): string {
    return join(this.home, 'sessions.json')
  }
  private index(): z.infer<typeof Index> {
    try {
      return Index.parse(JSON.parse(readFileSync(this.indexFile(), 'utf8')))
    } catch (e) {
      if (isMissing(e)) return {}
      throw new Error(
        'Provider session index is unreadable; restore its backup before continuing.',
        { cause: e }
      )
    }
  }
  private save(id: string, saved: z.infer<typeof Saved> | null): void {
    const index = this.index()
    if (saved) index[id] = saved
    else delete index[id]
    mkdirSync(this.home, { recursive: true })
    writeAtomic(this.indexFile(), JSON.stringify(index, null, 2))
  }
  private owned(id: string, build?: string): z.infer<typeof Saved> {
    const saved = this.index()[id]
    if (
      !saved ||
      saved.workspace !== this.d.settings().workspace ||
      (build !== undefined && saved.build !== build)
    )
      throw new Error('This session belongs to another provider, workspace or build.')
    return saved
  }
  /** A call that needs no session of its own. */
  private async with<T>(run: (api: OpenCodeApi) => Promise<T>): Promise<T> {
    if (this.live) return run(this.live.api)
    const lease = await this.host.use(this.d.settings(), false)
    try {
      return await run(lease.api)
    } finally {
      lease.release()
    }
  }

  private content(a: AgentSend, workspace: string): { files: string; images: Prompt['images'] } {
    const { images, files } = splitAttachments(workspace, a.attachments ?? [])
    for (const f of files) toolPath(workspace, f)
    return {
      files: filesText(files),
      images: images.map((f) => ({
        name: basename(f),
        mime: imageType(f),
        url: `data:${imageType(f)};base64,${readFileSync(toolPath(workspace, f)).toString('base64')}`
      }))
    }
  }

  async send(a: AgentSend): Promise<string | undefined> {
    if (a.provider !== 'opencode' || (a.resume && a.resume.provider !== 'opencode'))
      throw new Error('Cannot resume another provider’s session.')
    if (this.state.status === 'running' || this.state.status === 'starting')
      throw new Error('The agent is still working. Stop it before sending another turn.')
    const s = this.d.projectSettings?.(a.build) ?? this.d.settings()
    if (!s.workspace) throw new Error('Select a workspace in Settings first.')
    if (a.resume) this.owned(a.resume.id, a.build)
    const { files, images } = this.content(a, s.workspace)
    const same = this.state.build === a.build && (!a.resume || a.resume.id === this.state.sessionId)
    if (this.live && (!same || this.minecraftVersion !== s.minecraftVersion)) this.close()
    const mode = a.mode ?? 'default'
    const { epoch } = this
    const current = (): void => {
      if (epoch !== this.epoch) throw new Error('Agent start canceled')
    }
    this.set({ status: 'starting', error: null })
    try {
      const { api, session } = this.live ?? (await this.open(a, s, mode, current))
      if (this.mode !== mode) {
        await api.setRules(session, sessionRules(api.major, mode))
        current()
        this.mode = mode
      }
      const running = (): boolean => epoch === this.epoch && this.state.status === 'running'
      const failed = (e: unknown): void => {
        if (running()) this.fail(e)
      }
      const compact = a.text.trim() === '/compact' && !a.attachments?.length
      const command = compact ? null : await this.command(api, a.text)
      current()
      this.abort = new AbortController()
      this.pick = {
        model: a.model,
        variant: a.effort,
        agent: mode === 'plan' ? 'plan' : 'build',
        system: this.instructions(a.build, s)
      }
      this.turn = null
      this.set({ status: 'running', model: a.model, effort: a.effort, mode })
      if (compact) {
        await api.compact(session, a.model, failed)
        return undefined
      }
      const p: Prompt = { ...this.pick, id: messageId(), text: a.text + files, images }
      if (!command) this.turn = p.id // a command's message may get another id
      const id = command
        ? await api.command(session, command.name, command.args + files, p, failed)
        : await api.prompt(session, p)
      if (id && running()) this.turn = id
      return id
    } catch (e) {
      if (epoch === this.epoch) this.fail(e, false)
      throw e
    }
  }

  /** Connects the chat's session to a server, and the server to the companion tools. */
  private async open(
    a: AgentSend,
    s: Settings,
    mode: AgentMode,
    current: () => void
  ): Promise<Live> {
    this.minecraftVersion = s.minecraftVersion
    const lease: Lease = await this.host.use(s, true)
    const { api } = lease
    try {
      current()
      const own = (await api.mcp()).find((m) => m.name === STUDIO)
      if (own?.status !== 'connected')
        await api.connectStudio().catch((e) =>
          this.emit({
            type: 'note',
            id: `mcp:${Date.now()}`,
            text: `OpenCode could not connect to Builder Studio's tools: ${e instanceof Error ? e.message : e}`,
            error: true
          })
        )
      current()
      const id = a.resume?.id ?? randomUUID()
      let session = a.resume && this.owned(a.resume.id).session
      if (!session) {
        const title = a.title ?? a.text.slice(0, 100)
        session = await api.create(title, sessionRules(api.major, mode))
        this.save(id, {
          session,
          workspace: s.workspace,
          build: a.build,
          title,
          modified: Date.now()
        })
        this.mode = mode
        current()
      }
      const { epoch } = this
      const unlisten = api.listen(session, (e) => this.receive(e))
      const lost = (): void => {
        if (epoch !== this.epoch) return
        if (this.state.status === 'idle') this.close()
        else this.fail(new Error('The OpenCode server stopped.'))
      }
      api.closed.addEventListener('abort', lost)
      this.live = {
        api,
        session,
        leave: () => {
          unlisten()
          api.closed.removeEventListener('abort', lost)
          lease.release()
        }
      }
      if (api.closed.aborted) throw new Error('The OpenCode server stopped.')
      this.set({ build: a.build, sessionId: id, context: null, usage: null, cost: null })
      void api.models().then(
        (models) => {
          this.windows = new Map(models.map((m) => [m.value, m.context]))
        },
        (e) => console.error(`OpenCode models: ${e}`) // only the context meter needs them here
      )
      return this.live
    } catch (e) {
      if (!this.live) lease.release()
      throw e
    }
  }

  private instructions(build: string, s: Settings): string {
    return (
      agentResources(s).instructions +
      targetInstruction(build, s.minecraftVersion) +
      questionInstruction('the question tool') +
      `\nBuilder Studio's own tools start with ${STUDIO}_. Use ${STUDIO}_show, ${STUDIO}_sheet and ${STUDIO}_request_review to work with the user.\n` +
      'Do not invoke the companion MCP server from shell commands.\n' +
      'On Windows PowerShell, run Python with & $env:MCB_PYTHON (e.g. & $env:MCB_PYTHON -m tools.new_build <name>); Bash examples use "$MCB_PYTHON". Use your native editing and shell tools for workflow references to Write/Bash. Critique renders yourself.'
    )
  }

  /** The OpenCode command or skill a message calls, if it starts with one. */
  private async command(
    api: OpenCodeApi,
    text: string
  ): Promise<{ name: string; args: string } | null> {
    const [, name, args] = /^\/(\S+)\s*([\s\S]*)$/.exec(text) ?? []
    if (!name || !(await api.commands()).some((c) => c.name === name)) return null
    return { name, args }
  }

  /** Adds a message to the running turn; OpenCode reads it between steps. */
  async steer(a: AgentSend & { steer: string }): Promise<void> {
    const { live, pick, epoch, abort } = this
    if (!live || !pick || this.state.status !== 'running' || abort.signal.aborted)
      throw new Error('No turn is running.')
    const { files, images } = this.content(a, this.d.settings().workspace)
    if (await this.command(live.api, a.text))
      throw new Error(
        'Commands start with a new turn. Wait for this one to finish or stop it, then send again.'
      )
    if (epoch !== this.epoch || abort.signal.aborted) throw new Error('No turn is running.')
    const id = messageId()
    this.steers.set(id, a.steer)
    try {
      await live.api.prompt(live.session, { ...pick, id, text: a.text + files, images })
    } catch (e) {
      this.steers.delete(id)
      throw e
    }
  }

  private receive(e: OpenCodeEvent): void {
    switch (e.type) {
      case 'msg':
        if (e.msg.type === 'tool') this.calls.set(e.msg.id, e.msg)
        return this.emit(e.msg)
      case 'start':
        this.started = true
        if (this.state.status === 'idle') this.begin()
        return
      case 'read':
        return this.read(e.id)
      case 'step':
        return this.step(e)
      case 'ask':
      case 'question':
        return void (e.type === 'ask' ? this.decide(e) : this.question(e)).catch((error) => {
          // also when the ask was withdrawn; the turn itself goes on or reports its own end
          console.error(`OpenCode ${e.type}: ${error}`)
        })
      case 'end':
        this.started = false
        return void this.end(e)
    }
  }
  /** OpenCode went on by itself, with a steer that came too late for the turn before. */
  private begin(): void {
    this.abort = new AbortController()
    this.turn = null
    this.set({ status: 'running', error: null })
  }
  private read(id: string): void {
    for (const [message, steer] of [...this.steers]) {
      if (message > id) continue
      this.steers.delete(message)
      if (this.turn) this.emit({ type: 'steer', id: steer, state: 'read' })
      else {
        this.turn = message
        this.emit({ type: 'steer', id: steer, state: 'turn', point: message })
      }
    }
    this.turn ??= id
  }
  private step({ tokens: t, cost, model }: Event<'step'>): void {
    const u = this.state.usage
    const window = model && this.windows.get(model)
    this.set({
      usage: {
        input: (u?.input ?? 0) + t.input,
        output: (u?.output ?? 0) + t.output,
        cacheRead: (u?.cacheRead ?? 0) + t.cache.read,
        cacheWrite: (u?.cacheWrite ?? 0) + t.cache.write,
        reasoning: (u?.reasoning ?? 0) + t.reasoning
      },
      context: window ? { tokens: total(t), max: window } : null,
      cost: (this.state.cost ?? 0) + cost || null // plans and local models report 0
    })
  }

  private async end({ outcome, error }: Event<'end'>): Promise<void> {
    const { live, epoch } = this
    if (!live || this.state.status !== 'running') return
    // OpenCode 1 reports a retry the user stopped as a normal end
    const stopped = outcome === 'stopped' || this.abort.signal.aborted
    this.abort.abort()
    await Promise.all(
      [...this.steers].map(async ([message, steer]) => {
        try {
          await live.api.unsend(live.session, message)
        } catch {
          return // OpenCode took it after all, and goes on with a turn of its own
        }
        if (this.steers.delete(message)) this.emit({ type: 'steer', id: steer, state: 'dropped' })
      })
    )
    if (epoch !== this.epoch) return
    const turn = this.turn ?? randomUUID()
    const id = this.state.sessionId!
    void this.d.checkpoint?.(id, turn)
    this.turn = null
    this.calls.clear()
    this.outside.clear()
    const failed =
      !stopped && outcome === 'failed' ? (error ?? 'OpenCode stopped with an error.') : null
    this.set({ status: 'idle', error: failed })
    this.save(id, { ...this.owned(id), modified: Date.now() })
    this.emit({
      type: 'turn-end',
      id: turn,
      text: failed ?? (stopped ? 'Stopped' : 'completed'),
      error: !!failed
    })
    if (this.started) this.begin()
  }

  /** The call behind an ask; OpenCode 1 often asks a moment before it reports the call. */
  private async callOf(
    id: string,
    signal: AbortSignal
  ): Promise<{ name: string; input: Record<string, unknown> } | undefined> {
    const end = Date.now() + CALL_MS
    while (!this.calls.has(id) && !signal.aborted && Date.now() < end) await sleep(10)
    return this.calls.get(id)
  }

  /** Answers a permission request like Claude Code's canUseTool in agent.ts. */
  private async decide(e: Event<'ask'>): Promise<void> {
    const { live } = this
    const { signal } = this.abort
    if (!live || this.state.status !== 'running' || signal.aborted) return
    const { workspace, agentAllow } = this.d.settings()
    const build = this.state.build ?? ''
    // a program in code mode calls other tools: what counts is what it asks for
    const known = e.call ? await this.callOf(e.call, signal) : undefined
    if (signal.aborted) return
    const call = known && known.name !== 'execute' ? known : undefined
    const { name, input } = call ?? askedTool(e)
    const leaves = e.action === 'external_directory'
    const g = guard(name, input, workspace) ?? (leaves ? 'outside the workspace' : null)
    const studio = STUDIO_TOOLS.find((t) => `mcp__studio__${t.name}` === name)
    const otherBuild = !!studio && 'build' in input && input.build !== build

    const allowed = async (): Promise<boolean> => {
      const { mode } = this.state
      // these modes let OpenCode ask only for add_ref; without its call there is no telling which file
      if (mode === 'auto') return !!call && !outsideRef(name, input, workspace)
      if (mode === 'acceptEdits') return !!call && !(studio && g)
      if (call && !leaves && this.outside.has(e.call!)) return true // the card showed the whole call
      if (
        typeof studio?.requiresApproval === 'function' &&
        !(await studio.requiresApproval(this.d.tools, input).catch(() => true))
      )
        return true
      return (
        !g &&
        !otherBuild &&
        (agentAllow[build] ?? []).some((r) => ruleAllows(r, name, input, workspace))
      )
    }
    let refusal: string | null = null
    if (!(await allowed())) {
      // rules are read back by name, and "file changes" is not one
      const rule = g || otherBuild || /\s/.test(name) ? null : suggestRule(name, input, workspace)
      const { decision } = await this.asks.ask(
        {
          id: e.id,
          build,
          tool: name,
          kind: 'permission',
          input,
          title: null,
          reason: null,
          guard: g,
          rule,
          agent: null
        },
        signal
      )
      if (decision === 'deny') refusal = DENIED
      else if (leaves && call) this.outside.add(e.call!)
      if (decision === 'always' && rule) this.d.addRule(build, rule)
    }
    if (!signal.aborted) await live.api.permit(live.session, e.id, refusal)
  }

  private async question(e: Event<'question'>): Promise<void> {
    const { live } = this
    const { signal } = this.abort
    if (!live || this.state.status !== 'running' || signal.aborted) return
    const { decision, answers } = await this.asks.ask(
      {
        id: e.id,
        build: this.state.build ?? '',
        tool: 'request_user_input',
        kind: 'question',
        input: { questions: e.questions },
        questions: e.questions,
        title: null,
        reason: null,
        guard: null,
        rule: null,
        agent: null
      },
      signal
    )
    if (signal.aborted) return
    const replies = decision === 'deny' ? {} : Object.fromEntries(trimAnswers(answers))
    await live.api.answer(live.session, e.id, e.questions, replies)
  }

  /** ended: whether a running turn is reported as over; a send that throws reports itself. */
  private fail(e: unknown, ended = true): void {
    const error = e instanceof Error ? e.message : String(e)
    if (ended && this.state.status === 'running')
      this.emit({ type: 'turn-end', id: this.turn ?? randomUUID(), text: error, error: true })
    this.close()
    this.set({ error })
  }
  close(): void {
    const { live } = this
    const working = this.state.status === 'running'
    ++this.epoch
    this.abort.abort()
    this.live = null
    this.mode = null
    this.turn = null
    this.started = false
    this.pick = null
    this.calls.clear()
    this.outside.clear()
    for (const id of this.steers.values()) this.emit({ type: 'steer', id, state: 'dropped' })
    this.steers.clear()
    if (live) {
      // the server outlives this chat, so a turn left running would go on unseen
      const stop = working && !live.api.closed.aborted ? live.api.interrupt(live.session) : null
      void Promise.resolve(stop)
        .catch((e) => console.error(`OpenCode stop: ${e}`))
        .finally(live.leave)
    }
    this.set(offState('opencode'))
  }
  async interrupt(): Promise<void> {
    if (this.state.status === 'starting') return this.close()
    const { live, epoch } = this
    if (!live || this.state.status !== 'running') return
    this.abort.abort()
    const { signal } = this.abort
    setTimeout(() => {
      if (epoch !== this.epoch || this.abort.signal !== signal || this.state.status !== 'running')
        return
      this.emit({ type: 'turn-end', id: this.turn ?? randomUUID(), text: 'Stopped', error: false })
      this.close()
    }, STOP_MS).unref()
    await live.api.interrupt(live.session)
  }

  /** The next turn starts with its own model and reasoning. */
  async configure(model: string | null, effort: Effort | null): Promise<void> {
    if (this.state.status !== 'running' && this.state.status !== 'starting')
      this.set({ model, effort })
  }
  /** Takes effect with the next turn's rules. */
  async setMode(mode: AgentMode): Promise<void> {
    if (this.state.status === 'running' || this.state.status === 'starting')
      throw new Error('Wait for the agent before changing its mode.')
    this.set({ mode })
  }
  pending(): PermissionAsk[] {
    return this.asks.pending()
  }
  permit(p: Permit): void {
    this.asks.permit(p)
  }

  async sessions(build: string): Promise<AgentSession[]> {
    const { workspace } = this.d.settings()
    return Object.entries(this.index())
      .filter(([, s]) => s.workspace === workspace && s.build === build)
      .map(([id, s]): AgentSession => ({
        provider: 'opencode',
        id,
        title: s.title,
        tag: build,
        modified: s.modified
      }))
      .sort((a, b) => b.modified - a.modified)
  }
  async history(id: string): Promise<AgentMsg[]> {
    const { session } = this.owned(id)
    return this.with((api) => api.history(session))
  }
  async historyPage(
    id: string,
    opts?: { cursor?: string | null; limit?: number }
  ): Promise<HistoryPage> {
    return sliceHistoryMessages(await this.history(id), opts)
  }
  async rewindPoints(id: string): Promise<AgentRewindPoint[]> {
    return (await this.history(id)).flatMap((m) =>
      m.type === 'user' && m.point ? [{ id: m.point, text: m.text }] : []
    )
  }
  private async turnAt(id: string, point: string): Promise<{ turns: string[]; at: number }> {
    const turns = (await this.rewindPoints(id)).map((p) => p.id)
    const at = turns.indexOf(point)
    if (at < 0) throw new Error('That turn is no longer in the conversation.')
    return { turns, at }
  }
  private async copy(id: string, tag: string, before?: string): Promise<string> {
    const { session, title, workspace } = this.owned(id)
    const fork = randomUUID()
    this.save(fork, {
      session: await this.with((api) => api.fork(session, before)),
      workspace,
      build: tag,
      title,
      modified: Date.now()
    })
    return fork
  }
  /** Forks through `point` (inclusive) when given, dropping later turns. */
  async fork(id: string, tag: string, point?: string): Promise<string> {
    if (!point) return this.copy(id, tag)
    const { turns, at } = await this.turnAt(id, point)
    return this.copy(id, tag, turns[at + 1])
  }
  async rewind(id: string, tag: string, point: string): Promise<string | null> {
    const { at } = await this.turnAt(id, point)
    return at === 0 ? null : this.copy(id, tag, point)
  }
  async rename(id: string, title: string): Promise<void> {
    const saved = this.owned(id)
    await this.with((api) => api.rename(saved.session, title))
    this.save(id, { ...this.owned(id), title })
  }
  async remove(id: string): Promise<void> {
    const { session } = this.owned(id)
    await this.with((api) => api.remove(session)).catch((e) => {
      // deleted in OpenCode itself
      if (!(e instanceof OpenCodeError && e.status === 404)) throw e
    })
    this.save(id, null)
  }

  async commands(): Promise<AgentCommand[]> {
    return this.with((api) => api.commands())
  }
  async mcp(): Promise<McpStatus[]> {
    const all = (await this.live?.api.mcp()) ?? []
    return all.map((m) => ({ ...m, status: m.status.replace('_', '-') }))
  }
  async mcpToggle(): Promise<void> {
    throw new Error('Switch MCP servers in OpenCode itself.')
  }
  async models(): Promise<AgentModel[]> {
    return this.with((api) => api.models())
  }
  /** One answer without tools, for a chat's title. */
  async complete(prompt: string): Promise<string> {
    const { model } = this.state
    return this.with((api) => complete(api, TITLE_SYSTEM, prompt, model, TITLE_TIMEOUT_MS))
  }
  async limits(): Promise<ProviderUsage> {
    return { plan: null, limits: [] }
  }
}
