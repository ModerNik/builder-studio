// Claude runs only on the account signed in to Claude Code, never on an API key.
import { existsSync, readdirSync, readFileSync } from 'fs'
import { randomUUID } from 'crypto'
import { homedir } from 'os'
import { join } from 'path'
import type {
  CanUseTool,
  HookCallback,
  PermissionMode,
  Query,
  SDKControlGetUsageResponse,
  SDKUserMessage
} from '@anthropic-ai/claude-agent-sdk'
import {
  CAPABILITIES,
  type AgentCapabilities,
  type AgentCommand,
  type AgentModel,
  type AgentMode,
  type AgentMsg,
  type AgentRewindPoint,
  type AgentSend,
  type AgentSession,
  type AgentState,
  type Effort,
  type HistoryPage,
  type McpStatus,
  type PermissionAsk,
  type Permit,
  type ProviderUsage,
  type Settings
} from '@shared/api'
import { LANE_TOOLS, offeredTools, STUDIO_TOOLS, type McpDeps } from './mcp'
import { offState } from '@shared/constants'
import {
  AskQueue,
  parseQuestions,
  questionInstruction,
  targetInstruction,
  trimAnswers
} from './ask-queue'
import { guard, outsideRef, ruleAllows, suggestRule } from './permissions'
import { laneGuard } from './lanes'
import { pythonEnv } from '../app/settings'
import { agentResources } from './agent-resources'
import { sliceHistoryMessages } from './history-page'
import { claudeEvents, isStopMarker, startsOwnTurn, stoppedEvent } from './claude-events'
import { claudeLimits } from './limits'
import { claudePrerequisites } from './provider-config'
import { TITLE_SYSTEM, TITLE_TIMEOUT_MS } from './thread-title'
import { filesText, imageType, splitAttachments } from '../workspace/refs'
import { toolPath } from '../workspace/paths'

// the companion server is for the terminal agent only
const DISALLOWED = ['mcp__builder-studio']
const STOP_TIMEOUT_MS = 10_000
// allowed without canUseTool; the rest ask there (alwaysAsk still sends it an add_ref that guard() stops)
const AUTO = STUDIO_TOOLS.filter((t) => !t.requiresApproval).map((t) => `mcp__studio__${t.name}`)
const LANE_DISALLOWED = STUDIO_TOOLS.filter((t) => !LANE_TOOLS.has(t.name)).map(
  (t) => `mcp__studio__${t.name}`
)
// the CLI's aliases, as supportedModels() lists them; full ids work too
// Auto and Accept edits allow every call here (canUseTool) but some add_refs, so the CLI does not use its own classifier
const FREE: readonly AgentMode[] = ['auto', 'acceptEdits']
const cli = (mode: AgentMode): PermissionMode => (mode === 'auto' ? 'default' : mode)
const MODELS = [
  { value: 'opus', name: 'Opus' },
  { value: 'sonnet', name: 'Sonnet' },
  { value: 'haiku', name: 'Haiku' }
]

/** Sources reported by Claude Code for its locally managed account. */
const SUBSCRIPTION: readonly string[] = ['none', 'oauth', '/login managed key']
const billingError = (source: string | undefined): string | null =>
  SUBSCRIPTION.includes(source ?? 'none')
    ? null
    : 'Claude Code reported a different billing source. Check your CLI login and its API key settings.'

function claudeEnv(s: Settings): Record<string, string | undefined> {
  const bash = claudePrerequisites(s)
  const env: Record<string, string | undefined> = {
    ...pythonEnv(s),
    MCB_EVENTS: '1', // build.py prints @mcb lines, so the transcript can show job cards
    MCP_TOOL_TIMEOUT: '86400000', // request_review waits for the user as long as they take
    CLAUDE_AGENT_SDK_CLIENT_APP: 'builder-studio/0.3'
  }
  // Never inherit a parent token, account override or API endpoint.
  for (const k of Object.keys(env))
    if (/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$)/i.test(k)) delete env[k]
  if (bash) env.CLAUDE_CODE_GIT_BASH_PATH = bash
  env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = '1' // session_state_changed, see pump()
  return env
}

function inbox(): {
  push(m: SDKUserMessage): void
  end(): void
  iter: AsyncGenerator<SDKUserMessage>
} {
  const queue: SDKUserMessage[] = []
  let wake: (() => void) | null = null
  let done = false
  async function* iter(): AsyncGenerator<SDKUserMessage> {
    for (;;) {
      while (queue.length) yield queue.shift()!
      if (done) return
      await new Promise<void>((r) => (wake = r))
    }
  }
  const poke = (): void => {
    wake?.()
    wake = null
  }
  return {
    push: (m) => (queue.push(m), poke()),
    end: () => ((done = true), poke()),
    iter: iter()
  }
}

/** A SKILL.md frontmatter value: plain, quoted, or a `>`/`|` block of the indented lines below it. */
function frontmatter(md: string, key: string): string {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md)?.[1] ?? ''
  const m = new RegExp(`^${key}:[ \\t]*(.*)$((?:\\r?\\n[ \\t]+.*)*)`, 'm').exec(head)
  if (!m) return ''
  const v = /^[>|][-+]?$/.test(m[1].trim()) ? m[2] : m[1] + m[2]
  return v
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(['"])(.*)\1$/, '$2')
}

/** shortcut: plugin skills and built-in commands appear once the session starts, scan the plugin cache if missed. */
export function diskSkills(workspace: string, home = homedir()): AgentCommand[] {
  const seen = new Map<string, AgentCommand>()
  for (const root of [join(workspace, '.claude', 'skills'), join(home, '.claude', 'skills')]) {
    if (!existsSync(root)) continue
    for (const dir of readdirSync(root, { withFileTypes: true })) {
      const file = join(root, dir.name, 'SKILL.md')
      if (!dir.isDirectory() || !existsSync(file)) continue
      const md = readFileSync(file, 'utf8')
      const name = frontmatter(md, 'name') || dir.name
      if (!seen.has(name))
        seen.set(name, {
          name,
          description: frontmatter(md, 'description'),
          hint: frontmatter(md, 'argument-hint')
        })
    }
  }
  return [...seen.values()]
}

export interface AgentDeps {
  emit(channel: 'agent:msg' | 'agent:state' | 'agent:ask', payload: unknown): void
  settings(): Settings // resolved
  projectSettings?(build: string): Settings
  addRule(build: string, rule: string): void
  tools: McpDeps
  threadId?: string
  /** more: the session goes straight on with another turn. turn: none when Claude started the ended one by itself. */
  checkpoint?(session: string, turn: string | undefined, more?: boolean): void | Promise<void>
}

type Sdk = typeof import('@anthropic-ai/claude-agent-sdk')
let sdkLoad: Promise<Sdk> | undefined
const sdk = (): Promise<Sdk> => (sdkLoad ??= import('@anthropic-ai/claude-agent-sdk'))

const EXIT_WAIT_MS = 10_000 // a backstop: the SDK ends a closed query when its process exits, or after 2 seconds
/** Closed sessions whose Claude Code has not exited yet: a second one resuming them would write to the same file. */
const exiting = new Map<string, Promise<void>>()
function trackExit(session: string, exit: Promise<void>): void {
  const all: Promise<void> = Promise.allSettled([exiting.get(session), exit]).then(() => {
    if (exiting.get(session) === all) exiting.delete(session)
  })
  exiting.set(session, all)
}

export class AgentService {
  readonly capabilities: AgentCapabilities = CAPABILITIES.claude
  state: AgentState = offState('claude')
  private q: Query | null = null
  private exit: Promise<void> = Promise.resolve() // settles when the last query ended
  private waiting: AbortController | null = null // for an earlier Claude Code on the session to exit
  private box: ReturnType<typeof inbox> | null = null
  private asks: AskQueue
  private tagged = false
  private stderr: string[] = []
  private reviewAbort = new AbortController()
  // set from the user's Stop until the turn's result: closes a CLI that does not answer
  private stopping: NodeJS.Timeout | undefined
  private checkpoint: string | undefined
  private settling: Promise<void> | undefined // the finished turn's checkpoint
  private steers = new Set<string>() // sent into the running turn and not read yet
  private held = false // the turn ended but the session goes on: unread steers, or background subagents
  private reported: string | null = null // the CLI's own session state; null when it does not report one
  private opening: string[] = [] // the steers that other turn starts with
  private model: string | null = null // the one asked for; state.model is the id Claude Code reports
  private applying: Promise<void> = Promise.resolve()

  /** lane: a parallel variant (main/variants.ts), held to its own files; null for the Agent panel. */
  constructor(
    private d: AgentDeps,
    readonly lane: string | null = null
  ) {
    this.asks = new AskQueue((p) => this.d.emit('agent:ask', p))
  }

  private laneDenies(tool: string, input: Record<string, unknown>): string | null {
    return this.lane
      ? laneGuard(this.lane, this.state.build ?? '', tool, input, this.d.settings().workspace)
      : null
  }

  private set(p: Partial<AgentState>): void {
    this.state = { ...this.state, ...p }
    this.d.emit('agent:state', this.state)
  }

  async send(a: AgentSend): Promise<string> {
    if (a.provider !== 'claude' || (a.resume && a.resume.provider !== 'claude'))
      throw new Error('Claude requires a Claude session')
    // awaited before the live check, so two quick sends still see each other's session
    const lib = await sdk()
    const live =
      this.q &&
      this.state.build === a.build &&
      (a.resume === null || a.resume.id === this.state.sessionId)
    const content = this.content(a)
    if (this.state.status === 'starting')
      throw new Error('Wait for Claude Code to finish starting.')
    if (!live) {
      this.close()
      const exit = a.resume && exiting.get(a.resume.id)
      if (exit) await this.waitForExit(exit, a)
      let q: Query
      try {
        q = this.start(a, lib)
      } catch (e) {
        this.close()
        throw e
      }
      // Confirm the billing source before submitting the first message.
      const { apiKeySource, apiProvider, subscriptionType } = await q
        .accountInfo()
        .catch((error) => {
          if (q === this.q) this.close()
          throw error
        })
      if (q !== this.q) throw new Error('Agent start canceled')
      const mismatch =
        !subscriptionType || apiProvider !== 'firstParty'
          ? 'Sign in to Claude Code with an eligible Claude account.'
          : billingError(apiKeySource)
      if (mismatch) {
        this.close()
        this.set({ error: mismatch })
        throw new Error(mismatch)
      }
    } else {
      await this.apply(a)
      if ((a.mode ?? 'default') !== this.state.mode) await this.setMode(a.mode ?? 'default')
    }
    this.reviewAbort.abort()
    this.reviewAbort = new AbortController()
    const uuid = randomUUID()
    this.checkpoint = this.d.checkpoint ? uuid : undefined
    this.box!.push({
      type: 'user',
      uuid,
      message: { role: 'user', content },
      parent_tool_use_id: null
    })
    this.set({ status: 'running', error: null })
    return uuid
  }

  /** Adds a message to the running turn; Claude Code reads it between steps. */
  async steer(a: AgentSend & { steer: string }): Promise<void> {
    const { stopping } = this
    if (this.state.status === 'running') await this.apply(a)
    await this.settling
    // only background subagents still run, so this message starts a turn of its own
    if (this.held) await this.finishCheckpoint(true)
    // the user can press Stop while the model changes
    if (!this.box || this.state.status !== 'running' || this.stopping !== stopping)
      throw new Error('No turn is running.')
    const content = this.content(a)
    this.steers.add(a.steer)
    this.box.push({
      type: 'user',
      uuid: a.steer as ReturnType<typeof randomUUID>,
      priority: 'next',
      message: { role: 'user', content },
      parent_tool_use_id: null
    })
  }

  private readSteer(id: string): void {
    if (!this.steers.delete(id)) return
    if (this.held) this.opening.push(id)
    else this.d.emit('agent:msg', { type: 'steer', id, state: 'read' })
  }

  private openTurn(): void {
    // Claude Code stores steers it starts a turn with as one message, under the last one's id
    const point = this.opening.at(-1)
    if (!point) return
    this.held = false
    this.checkpoint = this.d.checkpoint ? point : undefined
    this.renewReviews()
    for (const id of this.opening.splice(0))
      this.d.emit('agent:msg', {
        type: 'steer',
        id,
        state: 'turn',
        ...(id === point ? { point } : {})
      })
  }

  private dropSteers(ids: Iterable<string> = [...this.steers]): void {
    for (const id of ids)
      if (this.steers.delete(id)) this.d.emit('agent:msg', { type: 'steer', id, state: 'dropped' })
    if (!this.held || this.steers.size || this.opening.length) return
    if (this.reported && this.reported !== 'idle') return
    this.held = false
    this.clearStop()
    if (this.state.status === 'running') this.set({ status: 'idle' })
  }

  private renewReviews(): void {
    if (this.reviewAbort.signal.aborted) this.reviewAbort = new AbortController()
  }

  private async finishCheckpoint(more: boolean): Promise<void> {
    await this.settling
    const turn = this.checkpoint
    this.checkpoint = undefined
    if ((turn || more) && this.state.sessionId)
      await (this.settling = Promise.resolve(this.d.checkpoint?.(this.state.sessionId, turn, more)))
  }

  /** The session ends while only background subagents run: the turn before them is complete, so its files are kept. */
  private keepCheckpoint(): void {
    if (this.held && this.checkpoint && this.state.sessionId)
      void this.d.checkpoint?.(this.state.sessionId, this.checkpoint)
    this.checkpoint = undefined
  }

  /** Nothing runs any more: no turn, no unread steer and no background subagent. */
  private async settle(q: Query): Promise<void> {
    await this.finishCheckpoint(false)
    // closed, or a steer arrived meanwhile and starts another turn
    if (q !== this.q || this.steers.size || this.opening.length) return
    // Stop while only background subagents ran: no turn was left to end with a result
    if (this.stopping) this.d.emit('agent:msg', stoppedEvent(randomUUID()))
    this.clearStop()
    this.reviewAbort.abort()
    this.held = false
    this.set({ status: 'idle' })
  }

  /**
   * The CLI stays 'running' past a turn's result while background subagents work, then starts the turn
   * that reads their report by itself. A background command does not hold it (it can be a dev server),
   * but its end starts such a turn too.
   */
  private async trackSession(state: string, q: Query): Promise<void> {
    this.reported = state
    if (state === 'idle') {
      if (this.state.status === 'running') await this.settle(q)
    } else if (this.state.status === 'idle') {
      this.renewReviews()
      this.set({ status: 'running' })
    }
  }

  /** The message ids a CLI message names; its lifecycle messages are missing from the SDK's types. */
  private trackSteers(m: object): string[] {
    const { type, command_uuid, state, user_message_uuid, user_message_uuids } = m as {
      type: string
      command_uuid?: string
      state?: string
      user_message_uuid?: string
      user_message_uuids?: string[]
    }
    if (type === 'command_lifecycle' && command_uuid) {
      if (state === 'started') this.readSteer(command_uuid)
      if (state === 'cancelled' || state === 'discarded' || state === 'refused')
        this.dropSteers([command_uuid])
    }
    const named = user_message_uuids ?? (user_message_uuid ? [user_message_uuid] : [])
    named.forEach((id) => this.readSteer(id))
    if (type === 'stream_event' || type === 'assistant' || type === 'result') this.openTurn()
    return named
  }

  private content(a: AgentSend): SDKUserMessage['message']['content'] {
    const root = this.d.settings().workspace
    const { images, files } = splitAttachments(root, a.attachments ?? [])
    for (const f of files) toolPath(root, f)
    const text = a.text + filesText(files)
    if (!images.length) return text
    return [
      { type: 'text', text },
      ...images.map((p) => ({
        type: 'image' as const,
        source: {
          type: 'base64' as const,
          media_type: imageType(p) as 'image/png',
          data: readFileSync(toolPath(root, p)).toString('base64')
        }
      }))
    ]
  }

  private setStarting(a: AgentSend): void {
    this.set({
      ...offState('claude'),
      build: a.build,
      sessionId: a.resume?.id ?? null,
      status: 'starting',
      mode: a.mode ?? 'default',
      model: a.model,
      effort: a.effort,
      speed: a.speed ?? null
    })
  }

  private async waitForExit(exit: Promise<void>, a: AgentSend): Promise<void> {
    const { signal } = (this.waiting = new AbortController())
    this.setStarting(a)
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      exit,
      new Promise((resolve) => {
        timer = setTimeout(resolve, EXIT_WAIT_MS)
        signal.addEventListener('abort', resolve)
      })
    ])
    clearTimeout(timer)
    if (signal.aborted) throw new Error('Agent start canceled')
  }

  private start(a: AgentSend, { createSdkMcpServer, query, tool }: Sdk): Query {
    const s = this.d.projectSettings?.(a.build) ?? this.d.settings()
    if (!s.workspace) throw new Error('set the workspace in Settings first')
    const env = claudeEnv(s)
    const resources = agentResources(s)
    const deps: McpDeps = {
      ...this.d.tools,
      questions: (questions) => this.asks.quiz(a.build, questions, this.reviewAbort.signal)
    }
    const studio = createSdkMcpServer({
      name: 'studio',
      version: '0.3.0',
      tools: offeredTools(s).map((t) =>
        tool(
          t.name,
          t.description,
          t.shape,
          (args) =>
            t.run(deps, args as Record<string, unknown>, this.reviewAbort.signal, {
              ...this.state,
              ...(this.d.threadId ? { threadId: this.d.threadId } : {})
            }),
          { alwaysLoad: true }
        )
      )
    })
    const box = inbox()
    this.stderr = []
    const q = query({
      prompt: box.iter,
      options: {
        cwd: s.workspace,
        systemPrompt: {
          type: 'preset',
          preset: 'claude_code',
          append:
            resources.instructions +
            targetInstruction(a.build, s.minecraftVersion) +
            questionInstruction('mcp__studio__ask_questions', 'AskUserQuestion')
        },
        agents: {
          'render-critic': {
            description:
              'Look at Minecraft build renders with fresh eyes and report what to improve.',
            prompt: resources.critic,
            tools: ['Read', 'Grep', 'Bash'],
            model: 'opus'
          }
        },
        pathToClaudeCodeExecutable: s.claude,
        settingSources: ['user', 'project', 'local'], // 'project' loads CLAUDE.md, skills, agents and hooks
        permissionMode: cli(a.mode ?? 'default'), // the SDK's own default is 'auto'; the user approves here instead
        canUseTool: this.canUseTool,
        hooks: { PreToolUse: [{ hooks: [this.alwaysAsk] }] },
        includePartialMessages: true,
        forwardSubagentText: true,
        promptSuggestions: !this.lane,
        toolConfig: { askUserQuestion: { previewFormat: 'markdown' } },
        mcpServers: { studio },
        allowedTools: AUTO,
        // a variant lane leaves the viewer, the log and Review to the Variants screen
        disallowedTools: this.lane ? [...DISALLOWED, ...LANE_DISALLOWED] : DISALLOWED,
        resume: a.resume?.id,
        title: a.resume ? undefined : a.title,
        model: a.model ?? undefined,
        effort: a.effort ?? undefined,
        settings: {
          fastMode: a.speed === 'fast', // over the user's own setting: the picker shows the speed
          showThinkingSummaries: true // without it the thoughts arrive empty
        },
        env,
        stderr: (t) => {
          this.stderr = [...this.stderr, ...t.split(/\r?\n/).filter(Boolean)].slice(-50)
        }
      }
    })
    this.q = q
    this.box = box
    this.model = a.model
    this.tagged = !!a.resume
    this.setStarting(a)
    this.exit = this.pump(q, a.build, s.workspace)
    return q
  }

  private async pump(q: Query, build: string, repo: string): Promise<void> {
    try {
      for await (const m of q) {
        if (q !== this.q) return
        const mismatch =
          m.type === 'system' && m.subtype === 'init' ? billingError(m.apiKeySource) : null
        if (mismatch) {
          this.close()
          this.set({ error: mismatch })
          return
        }
        const named = this.trackSteers(m)
        if (m.type === 'result') {
          // the SDK finds the tag only near the end of the file, and turn-end makes the panel read the list again
          this.tagged = false
          await this.tag(q, build, repo)
          if (q !== this.q) return
        }
        // the CLI reports a stopped turn as a failed one
        const stopped =
          m.type === 'result' && this.stopping && (m.subtype !== 'success' || m.is_error)
        for (const event of stopped ? [stoppedEvent(m.uuid)] : claudeEvents(m))
          this.d.emit('agent:msg', event)
        if (m.type === 'system' && m.subtype === 'session_state_changed')
          await this.trackSession(m.state, q)
        if (m.type === 'system' && m.subtype === 'background_tasks_changed') {
          const background = m.tasks.some((t) => !t.ambient)
          if (background !== this.state.background) this.set({ background })
        }
        // a turn the CLI started by itself: steers sent from here on join it
        if (m.type === 'system' && m.subtype === 'init' && this.reported && !this.opening.length)
          this.held = false
        if (m.type === 'system' && m.subtype === 'init')
          this.set({ sessionId: m.session_id, auth: m.apiKeySource, model: m.model })
        if (
          m.type === 'system' &&
          m.subtype === 'status' &&
          m.permissionMode === 'plan' &&
          this.state.mode !== 'plan'
        )
          this.set({ mode: 'plan' })
        if (m.type === 'result') {
          this.clearStop()
          // a CLI that names no messages does not say what it read either, so nothing would end the wait
          if (!named.length && !this.reported) this.steers.forEach((id) => this.readSteer(id))
          const unread = this.steers.size > 0
          this.held = unread || (!!this.reported && this.reported !== 'idle')
          this.set({
            cost: (this.state.cost ?? 0) + m.total_cost_usd,
            usage: {
              input: m.usage.input_tokens,
              output: m.usage.output_tokens,
              cacheRead: m.usage.cache_read_input_tokens ?? null,
              cacheWrite: m.usage.cache_creation_input_tokens ?? null,
              reasoning: null
            }
          })
          if (unread) await this.finishCheckpoint(true)
          else if (!this.held) await this.settle(q)
          const u = unread ? null : await q.getContextUsage({ detail: 'summary' }).catch(() => null)
          if (u && q === this.q)
            this.set({
              context: {
                tokens: u.totalTokens,
                max: u.maxTokens,
                categories: u.categories?.filter((c) => c.kind === 'used')
              }
            })
        }
        // from the start of the first turn: a crash mid-turn would hide the thread
        if (m.type !== 'stream_event') await this.tag(q, build, repo)
      }
      if (q === this.q) this.ended(null)
    } catch (e) {
      if (q !== this.q) return
      const tail = this.stderr.slice(-5).join('\n')
      this.ended(`${e instanceof Error ? e.message : String(e)}${tail ? `\n${tail}` : ''}`)
    }
  }

  /** The session list needs the tag. Lanes get their own, so the Agent panel's list stays the build's main line. */
  private async tag(q: Query, build: string, repo: string): Promise<void> {
    const id = this.state.sessionId
    if (q !== this.q || this.tagged || !id) return
    this.tagged = true
    await (
      await sdk()
    )
      .tagSession(id, this.lane ? `${build}#${this.lane}` : build, { dir: repo })
      .catch((e) => {
        console.error(`tagSession: ${e}`)
        if (q === this.q) this.tagged = false // the next message tries again
      })
  }

  private clearStop(): void {
    clearTimeout(this.stopping)
    this.stopping = undefined
  }

  private ended(error: string | null): void {
    this.clearStop()
    this.keepCheckpoint()
    this.reviewAbort.abort()
    this.q = null
    this.box = null
    this.asks.denyAll()
    this.openTurn()
    this.held = false
    this.dropSteers()
    this.set({ status: 'off', background: false, error })
  }

  async interrupt(): Promise<void> {
    this.reviewAbort.abort()
    this.asks.denyAll()
    // the turn that reads these may have begun already: only Claude Code knows which ones it still cancels
    const waiting = this.held ? [...this.steers] : []
    if (!waiting.length) this.dropSteers()
    // missing from the SDK's types; without it an unread steer starts a turn of its own after Stop
    const q = this.q as
      | (Query & {
          interrupt(o: { cancelQueued: boolean }): Promise<{ cancelled?: string[] } | undefined>
        })
      | null
    if (this.state.status === 'starting') return this.close()
    if (this.state.status === 'running') {
      this.clearStop()
      this.stopping = setTimeout(() => {
        this.d.emit('agent:msg', stoppedEvent(randomUUID()))
        this.close()
      }, STOP_TIMEOUT_MS).unref()
    }
    try {
      const receipt = await q?.interrupt({ cancelQueued: true })
      if (waiting.length && q === this.q) this.dropSteers(receipt?.cancelled ?? waiting)
    } catch (e) {
      if (q === this.q) throw e // otherwise the session closed meanwhile, which stopped the turn too
    }
  }

  /** Ends the live session (it stays resumable); the next send starts a new one. */
  close(): void {
    this.waiting?.abort()
    this.clearStop()
    this.keepCheckpoint()
    this.reviewAbort.abort()
    const q = this.q
    this.q = null
    this.box?.end()
    this.box = null
    this.asks.denyAll()
    this.openTurn()
    this.held = false
    if (this.state.background)
      this.d.emit('agent:msg', {
        type: 'note',
        id: randomUUID(),
        text: 'Background work was ended because this session closed, for example after a settings change. Ask for it again if you still need it.',
        error: true // a finished turn folds other notes away
      })
    this.reported = null
    this.dropSteers()
    if (q && this.state.sessionId) trackExit(this.state.sessionId, this.exit)
    q?.close()
    this.set(offState('claude'))
  }

  /** Reasoning and speed reach the running turn; another model waits for the next message, which brings its pick. */
  configure(
    model: string | null,
    effort: Effort | null,
    speed: string | null = null
  ): Promise<void> {
    return this.apply({ model, effort, speed }, true)
  }

  /** One at a time, so quick picks end on the last one. */
  private apply(
    { model, effort, speed = null }: Pick<AgentSend, 'model' | 'effort' | 'speed'>,
    keepModel = false
  ): Promise<void> {
    const run = async (): Promise<void> => {
      const { q } = this
      if (!q) return
      const working = this.state.status === 'running' || this.state.status === 'starting'
      if (model !== this.model) {
        if (keepModel && working) return
        await q.setModel(model ?? undefined)
        if (q !== this.q) return
        this.model = model
        this.set({ model })
      }
      if (effort !== this.state.effort) {
        await q.applyFlagSettings({ effortLevel: effort })
        if (q !== this.q) return
        this.set({ effort })
      }
      if (speed !== this.state.speed) {
        await q.applyFlagSettings({ fastMode: speed === 'fast' })
        if (q === this.q) this.set({ speed })
      }
    }
    return (this.applying = this.applying.catch(() => undefined).then(run))
  }

  async setMode(mode: AgentMode): Promise<void> {
    await this.q?.setPermissionMode(cli(mode))
    this.set({ mode })
  }

  pending(): PermissionAsk[] {
    return this.asks.pending()
  }

  permit(p: Permit): void {
    this.asks.permit(p)
  }

  /** Guarded calls (git push, deletes outside out/, paths outside the repo, web images) always reach canUseTool,
   *  even where a settings allow rule would have let them through. */
  private alwaysAsk: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {}
    const own = this.laneDenies(
      input.tool_name,
      (input.tool_input ?? {}) as Record<string, unknown>
    )
    if (own)
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: `Builder Studio: ${own}`
        }
      }
    const g = guard(
      input.tool_name,
      (input.tool_input ?? {}) as Record<string, unknown>,
      this.d.settings().workspace
    )
    return g
      ? {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'ask',
            permissionDecisionReason: `Builder Studio asks every time: ${g}`
          }
        }
      : {}
  }

  private canUseTool: CanUseTool = async (tool, input, opts) => {
    const s = this.d.settings()
    const build = this.state.build ?? ''
    const own = this.laneDenies(tool, input)
    if (own) return { behavior: 'deny', message: `Builder Studio: ${own}` }
    const allow = (): { behavior: 'allow'; updatedInput: Record<string, unknown> } => {
      if (tool === 'EnterPlanMode' && this.state.mode !== 'plan') this.set({ mode: 'plan' })
      return { behavior: 'allow', updatedInput: input }
    }
    const plan = tool === 'ExitPlanMode'
    const question = tool === 'AskUserQuestion'
    const interactive = plan || question
    const g = guard(tool, input, s.workspace)
    const studio = STUDIO_TOOLS.find((t) => `mcp__studio__${t.name}` === tool)
    // an add_ref from outside the workspace asks in both, one from the web only in Accept edits
    const refAsks =
      this.state.mode === 'auto' ? outsideRef(tool, input, s.workspace) : !!studio && !!g
    // plan and question cards still show in Auto/Accept edits: the agent can enter plan mode or ask by itself
    if (FREE.includes(this.state.mode) && !interactive && !refAsks) return allow()
    if (
      typeof studio?.requiresApproval === 'function' &&
      !(await studio.requiresApproval(this.d.tools, input).catch(() => true))
    )
      return allow()
    // the rules belong to this thread's build, and a studio tool can name another one
    const otherBuild = !!studio && 'build' in input && input.build !== build
    if (
      !interactive &&
      !otherBuild &&
      (s.agentAllow[build] ?? []).some((r) => ruleAllows(r, tool, input, s.workspace))
    )
      return allow()
    const ask: PermissionAsk = {
      id: opts.toolUseID,
      build,
      tool,
      kind: plan ? 'plan' : question ? 'question' : 'permission',
      input,
      ...(question ? { questions: parseQuestions(input, 'claude') } : {}),
      title: opts.title ?? null,
      reason: opts.decisionReason ?? null,
      guard: g,
      rule:
        g || opts.suppressAlwaysAllowRule || interactive || otherBuild
          ? null
          : suggestRule(tool, input, s.workspace),
      agent: opts.agentID ?? null
    }
    const { decision, mode, feedback, editedPlan, answers, annotations } = await this.asks.ask(
      ask,
      opts.signal
    )
    if (question) {
      if (decision === 'deny')
        return {
          behavior: 'deny',
          message:
            'The user skipped these questions. Continue using your best judgment without repeating them.'
        }
      const flatAnswers = Object.fromEntries(
        trimAnswers(answers).map(([k, v]) => [k, v.join(', ')])
      )
      return {
        behavior: 'allow',
        updatedInput: {
          ...input,
          answers: flatAnswers,
          ...(annotations && Object.keys(annotations).length ? { annotations } : {})
        }
      }
    }
    if (decision === 'deny')
      return {
        behavior: 'deny',
        message: plan
          ? feedback?.trim() ||
            'The user wants to keep planning. Wait for their feedback before you change the plan.'
          : 'The user denied this in Builder Studio.'
      }
    if (decision === 'always' && ask.rule) this.d.addRule(build, ask.rule)
    if (!plan) return allow()
    const next = mode && mode !== 'plan' ? mode : 'default'
    this.set({ mode: next })
    return {
      behavior: 'allow',
      updatedInput: editedPlan !== undefined ? { ...input, plan: editedPlan } : input,
      updatedPermissions: [{ type: 'setMode', mode: cli(next), destination: 'session' }]
    }
  }

  async sessions(build: string): Promise<AgentSession[]> {
    const all = await (
      await sdk()
    ).listSessions({ dir: this.d.settings().workspace, includeWorktrees: false })
    return all
      .filter((s) => s.tag === build)
      .sort((a, b) => b.lastModified - a.lastModified)
      .map((s) => ({
        provider: 'claude',
        id: s.sessionId,
        title: s.customTitle ?? s.summary,
        tag: s.tag ?? null,
        modified: s.lastModified
      }))
  }

  async history(id: string): Promise<AgentMsg[]> {
    const msgs = await (await sdk()).getSessionMessages(id, { dir: this.d.settings().workspace })
    // stored sessions keep the stop marker but not the turn's result
    return msgs.flatMap((m) => [
      ...(startsOwnTurn({ ...m })
        ? [{ type: 'turn-end' as const, id: `${m.uuid}:before`, text: 'completed' }]
        : []),
      ...claudeEvents({ ...m }),
      ...(isStopMarker({ ...m }) ? [stoppedEvent(m.uuid)] : [])
    ])
  }

  async historyPage(
    id: string,
    opts?: { cursor?: string | null; limit?: number }
  ): Promise<HistoryPage> {
    return sliceHistoryMessages(await this.history(id), opts)
  }

  private async findMessage(
    id: string,
    point: string,
    dir: string
  ): Promise<{
    messages: Awaited<ReturnType<Sdk['getSessionMessages']>>
    at: number
    isUser: (m: Awaited<ReturnType<Sdk['getSessionMessages']>>[number]) => boolean
  }> {
    const messages = await (await sdk()).getSessionMessages(id, { dir })
    const isUser = (m: (typeof messages)[number]): boolean =>
      claudeEvents({ ...m }).some((e) => e.type === 'user' && !e.steer)
    const at = messages.findIndex((m) => m.uuid === point && isUser(m))
    if (at < 0) throw new Error('That turn is no longer in the conversation.')
    return { messages, at, isUser }
  }

  async fork(id: string, tag: string, point?: string): Promise<string> {
    const dir = this.d.settings().workspace
    const { forkSession, tagSession } = await sdk()
    let upToMessageId: string | undefined
    if (point) {
      const { messages, at, isUser } = await this.findMessage(id, point, dir)
      const nextUser = messages.findIndex((m, idx) => idx > at && isUser(m))
      if (nextUser >= 0) upToMessageId = messages[nextUser - 1].uuid
    }
    const { sessionId } = await forkSession(id, upToMessageId ? { dir, upToMessageId } : { dir })
    await tagSession(sessionId, tag, { dir })
    return sessionId
  }

  async rewindPoints(id: string): Promise<AgentRewindPoint[]> {
    const messages = await (
      await sdk()
    ).getSessionMessages(id, {
      dir: this.d.settings().workspace
    })
    return messages.flatMap((m) =>
      claudeEvents({ ...m }).flatMap((e) =>
        e.type === 'user' && !e.steer ? [{ id: m.uuid, text: e.text }] : []
      )
    )
  }

  async rewind(id: string, tag: string, point: string): Promise<string | null> {
    const dir = this.d.settings().workspace
    const { forkSession, tagSession } = await sdk()
    const { messages, at } = await this.findMessage(id, point, dir)
    if (at === 0) return null
    const { sessionId } = await forkSession(id, { dir, upToMessageId: messages[at - 1].uuid })
    await tagSession(sessionId, tag, { dir })
    return sessionId
  }

  async rename(id: string, title: string): Promise<void> {
    return (await sdk()).renameSession(id, title, { dir: this.d.settings().workspace })
  }

  async remove(id: string): Promise<void> {
    return (await sdk()).deleteSession(id, { dir: this.d.settings().workspace })
  }

  async commands(): Promise<AgentCommand[]> {
    const list = await this.q?.supportedCommands()
    return (
      list?.map((c) => ({
        name: c.name,
        description: c.description,
        hint: c.argumentHint,
        ...(c.builtin ? { skill: false } : {})
      })) ?? diskSkills(this.d.settings().workspace)
    )
  }

  async mcp(): Promise<McpStatus[]> {
    const list = (await this.q?.mcpServerStatus()) ?? []
    return list.map((m) => ({
      name: m.name,
      status: m.status,
      scope: m.scope ?? null,
      error: m.error ?? null
    }))
  }

  async mcpToggle(name: string, enabled: boolean): Promise<void> {
    if (!this.q) throw new Error('Send a message first: MCP servers start with the session.')
    const now = (await this.q.mcpServerStatus()).find((m) => m.name === name)
    if (enabled && now?.status === 'failed') await this.q.reconnectMcpServer(name)
    else await this.q.toggleMcpServer(name, enabled)
  }

  async models(): Promise<AgentModel[]> {
    const all = await this.ask((q) => q.supportedModels()).catch(() => null)
    const list = all
      ?.filter((m) => m.value !== 'default')
      .map((m) => ({
        value: m.value,
        name: m.displayName,
        efforts: m.supportsEffort ? m.supportedEffortLevels : [],
        ...(m.supportsFastMode
          ? {
              speeds: [
                { value: 'fast', name: 'Fast', description: 'Quicker replies, higher usage rate' }
              ]
            }
          : {})
      }))
    return list?.length ? list : MODELS
  }

  async limits(): Promise<ProviderUsage> {
    return claudeLimits(
      await this.ask(async (q) => {
        // `detached` is missing from the SDK's call; without it a message or Stop waits for this network read
        const raw = q as Query & {
          request?(r: object): Promise<{ response: SDKControlGetUsageResponse }>
        }
        return raw.request
          ? (await raw.request({ subtype: 'get_usage', skip_behaviors: true, detached: true }))
              .response
          : q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })
      })
    )
  }

  /** One answer from a small model, outside every session and without tools. */
  async complete(prompt: string): Promise<string> {
    const s = this.d.settings()
    const { query } = await sdk()
    const q = query({
      prompt,
      options: {
        cwd: homedir(),
        pathToClaudeCodeExecutable: s.claude,
        settingSources: [],
        persistSession: false,
        strictMcpConfig: true,
        tools: [],
        model: 'haiku',
        maxTurns: 1,
        systemPrompt: TITLE_SYSTEM,
        env: claudeEnv(s)
      }
    })
    const timer = setTimeout(() => q.close(), TITLE_TIMEOUT_MS)
    try {
      for await (const m of q) {
        if (m.type !== 'result') continue
        if (m.subtype === 'success' && !m.is_error) return m.result
        throw new Error(`Claude Code answered with ${m.subtype}.`)
      }
      throw new Error('Claude Code gave no answer.')
    } finally {
      clearTimeout(timer)
      q.close()
    }
  }

  /** Asks the live session, or starts Claude Code only to ask: nothing is sent and no session is saved. */
  private async ask<T>(question: (q: Query) => Promise<T>): Promise<T> {
    if (this.q) return question(this.q)
    const s = this.d.settings()
    const env = claudeEnv(s)
    const { query } = await sdk()
    const q = query({
      prompt: inbox().iter,
      options: {
        cwd: homedir(),
        pathToClaudeCodeExecutable: s.claude,
        settingSources: [],
        persistSession: false,
        env
      }
    })
    const timer = setTimeout(() => q.close(), 15_000)
    try {
      return await question(q)
    } finally {
      clearTimeout(timer)
      q.close()
    }
  }
}
