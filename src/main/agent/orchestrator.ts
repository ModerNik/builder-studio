import { randomUUID } from 'crypto'
import { CAPABILITIES, EFFORTS, PROVIDER_NAMES, PROVIDERS, offState } from '@shared/constants'
import type {
  AgentMode,
  AgentModel,
  AgentMsg,
  AgentSend,
  AgentSession,
  AgentState,
  Effort,
  Feature,
  PermissionAsk,
  Provider,
  ProviderDiagnostic,
  SessionRef,
  Settings,
  ThreadEvent
} from '@shared/api'
import { buildDir } from '../workspace/projects'
import type { ToolCaller } from './studio-tool'

export const DELEGATE_ROLES = [
  'implementation',
  'research',
  'review',
  'design',
  'test',
  'general'
] as const
export type DelegateRole = (typeof DELEGATE_ROLES)[number]

export type ThreadView = 'messages' | 'activity'
export type SendDelivery = 'auto' | 'steer' | 'restart'
export type TaskWorkState = 'working' | 'waiting_for_user' | 'completed' | 'failed' | 'cancelled'
export type OrchestratedThreadStatus =
  'idle' | 'starting' | 'running' | 'waiting_for_user' | 'failed' | 'off'

export interface OrchestratorAgent {
  readonly selected: Provider
  state(): { primary: AgentState; threads: Record<string, AgentState> }
  pending(): { thread: string; ask: PermissionAsk }[]
  diagnose(only?: Provider): Promise<ProviderDiagnostic[]>
  models(provider: Provider): Promise<AgentModel[]>
  sessions(build: string): Promise<AgentSession[]>
  history(ref: SessionRef): Promise<AgentMsg[]>
  send(thread: string, a: AgentSend): Promise<string | undefined>
  configure(
    thread: string,
    model: string | null,
    effort: Effort | null,
    speed?: string | null
  ): Promise<void>
  interrupt(thread: string): Promise<void>
  rename(ref: SessionRef, title: string): Promise<void>
  close(thread: string): void
}

export interface OrchestratorDeps {
  settings(): Settings
  ready(feature: Feature, settings?: Settings): Promise<void>
  runtimeIdle(): void
  openBuild(): string | null
  listBuilds(): Promise<string[]>
  emit(channel: 'agent:msg' | 'agent:state' | 'agent:ask', payload: ThreadEvent<unknown>): void
  agent: OrchestratorAgent
}

export interface ModelSelectionInput {
  provider?: Provider
  model?: string | null
  effort?: Effort | null
  speed?: string | null
  mode?: AgentMode
}

export interface ResolvedSelection {
  provider: Provider
  model: string | null
  effort: Effort | null
  speed: string | null
  mode: AgentMode
}

export interface ProviderCapabilityInfo {
  provider: Provider
  displayName: string
  available: boolean
  capabilities: {
    effort: boolean
    speed: boolean
    modelSelect: boolean
    fork: boolean
    modes: readonly AgentMode[]
  }
  models: {
    id: string
    label?: string
    isDefault?: boolean
    efforts?: Effort[]
    defaultEffort?: Effort
    speeds?: { id: string; label: string; description?: string }[]
  }[]
  omittedModels?: number
  constraints: string[]
}

export interface CapabilitiesResult {
  parentThreadId: string | null
  inheritedBuild: string | null
  inheritedProvider: Provider
  inheritedModel: string | null
  inheritedEffort: Effort | null
  inheritedSpeed: string | null
  inheritedMode: AgentMode | null
  providers: ProviderCapabilityInfo[]
  features: {
    delegatedTasks: true
    batchThreadCreation: true
    threadManagement: true
    incrementalThreadRead: true
    maxBatchThreads: number
  }
}

export interface LaunchThreadInput extends ModelSelectionInput {
  build?: string
  title?: string
  message?: string
  attachments?: string[]
  clientRequestId?: string
}

export interface LaunchedThreadResult {
  threadId: string
  sessionId: string | null
  build: string
  title: string
  provider: Provider
  model: string | null
  effort: Effort | null
  speed: string | null
  mode: AgentMode
  status: OrchestratedThreadStatus
}

export interface DelegateTaskInput extends ModelSelectionInput {
  task: string
  build?: string
  title?: string
  role?: DelegateRole
  waitMode?: 'async' | 'wait'
  timeoutMs?: number
  clientRequestId?: string
}

export interface DelegatedTaskResult {
  taskId: string
  threadId: string
  build: string
  title: string
  role: DelegateRole
  provider: Provider
  model: string | null
  effort: Effort | null
  speed: string | null
  mode: AgentMode
  status: OrchestratedThreadStatus
  workState: TaskWorkState
  pendingAskCount: number
  timedOut?: boolean
  summary?: string | null
  error?: string | null
}

export interface ThreadListRow {
  threadId: string
  sessionRef: SessionRef | null
  build: string
  title: string
  provider: Provider
  model: string | null
  effort: Effort | null
  speed: string | null
  mode: AgentMode | null
  status: OrchestratedThreadStatus
  hasPendingAsk: boolean
  isDelegate: boolean
  taskId: string | null
  parentThreadId: string | null
  modified: number
}

export interface ThreadListResult {
  build: string | null
  currentThreadId: string | null
  threads: ThreadListRow[]
  nextCursor: number | null
  total: number
}

export interface ReadThreadItem {
  position: number
  itemId: string
  type:
    | 'user_message'
    | 'assistant_message'
    | 'thought'
    | 'tool_call'
    | 'tool_result'
    | 'note'
    | 'error'
  text: string
  textTruncated?: boolean
  nextTextOffset?: number
  toolName?: string
  toolInput?: Record<string, unknown>
  timestamp?: number
}

export interface ReadThreadResult {
  thread: ThreadListRow & { itemCount: number }
  items: ReadThreadItem[]
  nextPosition: number | null
  earlierPosition?: number
  hasMore: boolean
}

export interface SendToThreadResult {
  threadId: string
  sessionId: string | null
  build: string
  provider: Provider
  model: string | null
  effort: Effort | null
  speed: string | null
  mode: AgentMode
  status: OrchestratedThreadStatus
  delivery: 'started' | 'steered' | 'restarted'
  taskId?: string
}

export interface WaitForThreadResult {
  threadId: string
  status: OrchestratedThreadStatus
  timedOut: boolean
  pendingAskCount: number
  lastReply: string | null
  error: string | null
}

export interface ConfigureThreadResult {
  threadId: string
  build: string
  provider: Provider
  model: string | null
  effort: Effort | null
  speed: string | null
  mode: AgentMode
  status: OrchestratedThreadStatus
  pendingHandoff?: boolean
}

const MODE_RANK: Record<AgentMode, number> = {
  plan: 0,
  default: 1,
  acceptEdits: 2,
  auto: 3
}

export const MAX_BATCH_THREADS = 20
const MAX_DELEGATION_DEPTH = 4
const CACHE_TTL_MS = 60_000
const DEFAULT_WAIT_MS = 30_000
const DEFAULT_DELEGATE_WAIT_MS = 45_000
const MAX_WAIT_MS = 300_000
const DEFAULT_READ_LIMIT = 10
const MAX_READ_LIMIT = 100
const DEFAULT_MAX_CHARS = 4_000
const MAX_ITEM_CHARS = 20_000
const RESTART_WAIT_MS = 5_000
const MAX_RECEIPTS = 256
const SESSION_REF_RE = /^(claude|codex|antigravity|opencode|ollama):(.+)$/

interface LiveThreadRecord {
  threadId: string
  build: string
  title: string | null
  state: AgentState
  asks: Set<string>
  messages: AgentMsg[]
  lastReply: string | null
  lastError: string | null
  updatedAt: number
  createdBy: 'user' | 'agent'
  parentThreadId: string | null
  isDelegate: boolean
  taskId: string | null
  role: DelegateRole | null
  clientRequestIds: Set<string>
  configured: ResolvedSelection | null
  pendingHandoff: SessionRef | null
  depth: number
}

interface DelegatedTaskRecord {
  taskId: string
  parentThreadId: string | null
  childThreadId: string
  build: string
  title: string
  role: DelegateRole
  createdAt: number
  endedAt: number | null
  cancelled: boolean
}

const working = (s: AgentState): boolean => s.status === 'running' || s.status === 'starting'

const firstLineTitle = (raw: string | undefined, fallback: string): string => {
  const line = (raw ?? '')
    .trim()
    .split(/[\r\n\u2028\u2029]/, 1)[0]
    ?.trim()
  if (!line) return fallback
  return line.length <= 80 ? line : `${line.slice(0, 79).trimEnd()}…`
}

function appendLiveMsg(messages: AgentMsg[], msg: AgentMsg): void {
  if (msg.type === 'suggestion' || msg.type === 'steer' || msg.type === 'title') return
  if (msg.type === 'text') {
    if (msg.replaceLive) {
      const livePrefix = `live:${msg.parent ?? 'root'}:${msg.thought ? 'thought' : 'text'}`
      for (let i = messages.length - 1; i >= 0; i--) {
        const cur = messages[i]
        if (cur.type === 'text' && cur.id === livePrefix) messages.splice(i, 1)
      }
    }
    const existing = messages.findIndex((m) => m.type === 'text' && m.id === msg.id)
    if (existing >= 0) {
      const prev = messages[existing] as Extract<AgentMsg, { type: 'text' }>
      messages[existing] = {
        ...msg,
        text: msg.delta ? prev.text + msg.text : msg.text,
        timestamp: msg.timestamp ?? prev.timestamp
      }
      return
    }
    messages.push({ ...msg })
    return
  }
  const existing = messages.findIndex((m) => m.type === msg.type && m.id === msg.id)
  if (existing >= 0) messages[existing] = { ...msg }
  else messages.push({ ...msg })
}

function extractLastReply(messages: readonly AgentMsg[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.type === 'text' && !m.thought && !m.parent && m.text.trim()) return m.text.trim()
  }
  return null
}

function normalizeTimeline(messages: readonly AgentMsg[], view: ThreadView): ReadThreadItem[] {
  const items: ReadThreadItem[] = []
  for (const m of messages) {
    if (m.type === 'suggestion' || m.type === 'steer' || m.type === 'title') continue
    if (m.type === 'user') {
      items.push({
        position: items.length,
        itemId: m.id,
        type: 'user_message',
        text: m.text,
        ...(m.timestamp !== undefined ? { timestamp: m.timestamp } : {})
      })
      continue
    }
    if (m.type === 'text') {
      if (m.thought) {
        if (view !== 'activity') continue
        items.push({
          position: items.length,
          itemId: m.id,
          type: 'thought',
          text: m.text,
          ...(m.timestamp !== undefined ? { timestamp: m.timestamp } : {})
        })
      } else {
        items.push({
          position: items.length,
          itemId: m.id,
          type: 'assistant_message',
          text: m.text,
          ...(m.timestamp !== undefined ? { timestamp: m.timestamp } : {})
        })
      }
      continue
    }
    if (m.type === 'tool') {
      if (view !== 'activity') continue
      items.push({
        position: items.length,
        itemId: m.id,
        type: 'tool_call',
        text: m.name,
        toolName: m.name,
        toolInput: m.input,
        ...(m.timestamp !== undefined ? { timestamp: m.timestamp } : {})
      })
      continue
    }
    if (m.type === 'tool-result') {
      if (view !== 'activity') continue
      items.push({
        position: items.length,
        itemId: `result:${m.id}`,
        type: m.error ? 'error' : 'tool_result',
        text: m.text
      })
      continue
    }
    if (m.type === 'note' || m.type === 'turn-end') {
      if (m.error) {
        items.push({
          position: items.length,
          itemId: m.id,
          type: 'error',
          text: m.text,
          ...(m.timestamp !== undefined ? { timestamp: m.timestamp } : {})
        })
      } else if (view === 'activity') {
        items.push({
          position: items.length,
          itemId: m.id,
          type: 'note',
          text: m.text,
          ...(m.timestamp !== undefined ? { timestamp: m.timestamp } : {})
        })
      }
    }
  }
  return items
}

function sliceItemText(item: ReadThreadItem, offset: number, maxChars: number): ReadThreadItem {
  const full = item.text
  if (offset <= 0 && full.length <= maxChars) return item
  const slice = full.slice(offset, offset + maxChars)
  const nextOffset = offset + slice.length
  const truncated = nextOffset < full.length
  return {
    ...item,
    text: slice,
    ...(truncated ? { textTruncated: true, nextTextOffset: nextOffset } : {})
  }
}

function buildDelegatePrompt(task: string, role: DelegateRole): string {
  const prefix =
    role === 'general'
      ? 'You are a delegated subagent working on a focused task for a parent agent.'
      : `You are a delegated ${role} subagent working on a focused task for a parent agent.`
  return (
    `${prefix} Complete the task directly and return a clear, self-contained summary of your results. ` +
    `Do not spawn additional subagents or threads unless the task explicitly asks you to.\n\n` +
    task.trim()
  )
}

export class OrchestratorService {
  private live = new Map<string, LiveThreadRecord>()
  private tasks = new Map<string, DelegatedTaskRecord>()
  private waiters = new Map<string, Set<() => void>>()
  private receipts = new Map<string, unknown>()
  private diagCache: { at: number; data: ProviderDiagnostic[] } | null = null
  private modelCache = new Map<Provider, { at: number; data: AgentModel[] }>()

  constructor(private d: OrchestratorDeps) {}

  invalidateCache(): void {
    this.diagCache = null
    this.modelCache.clear()
  }

  /** Observes all agent events flowing through main so thread status, asks and replies stay current. */
  observe(channel: 'agent:msg' | 'agent:state' | 'agent:ask', payload: ThreadEvent<unknown>): void {
    const threadId = payload.thread
    if (!threadId) return
    if (channel === 'agent:state') {
      const state = payload.data as AgentState
      const existing = this.live.get(threadId)
      if (!existing && !state.build) return
      const rec =
        existing ??
        this.ensureRecord(threadId, state.build!, state.provider, {
          createdBy: 'user',
          state
        })
      const wasWorking = working(rec.state)
      // Preserve an orchestrated thread's configured provider/build when closing a previous provider on handoff
      if (state.status === 'off' && rec.state.provider !== state.provider) return
      rec.state = {
        ...state,
        build: state.build ?? rec.build
      }
      if (state.build) rec.build = state.build
      if (state.error) rec.lastError = state.error
      else if (working(state)) rec.lastError = null
      rec.updatedAt = Date.now()
      if (wasWorking && !working(state)) {
        const task = rec.taskId ? this.tasks.get(rec.taskId) : undefined
        if (task && task.endedAt === null) task.endedAt = Date.now()
      }
      this.notifyWaiters(threadId)
      return
    }
    if (channel === 'agent:ask') {
      const rec = this.live.get(threadId)
      if (!rec) return
      const ask = payload.data as PermissionAsk | { done: string }
      if ('done' in ask) rec.asks.delete(ask.done)
      else rec.asks.add(ask.id)
      rec.updatedAt = Date.now()
      this.notifyWaiters(threadId)
      return
    }
    if (channel === 'agent:msg') {
      const rec = this.live.get(threadId)
      if (!rec) return
      const msg = payload.data as AgentMsg
      if (msg.type === 'title') {
        rec.title = msg.text
        rec.updatedAt = Date.now()
        return
      }
      appendLiveMsg(rec.messages, msg)
      if (msg.type === 'text' && !msg.thought && !msg.parent && msg.text.trim()) {
        rec.lastReply = extractLastReply(rec.messages)
      }
      if (msg.type === 'turn-end') {
        rec.lastError = msg.error ? msg.text : null
        this.notifyWaiters(threadId)
      }
      rec.updatedAt = Date.now()
    }
  }

  private ensureRecord(
    threadId: string,
    build: string,
    provider: Provider,
    init?: Partial<LiveThreadRecord>
  ): LiveThreadRecord {
    let rec = this.live.get(threadId)
    if (!rec) {
      rec = {
        threadId,
        build,
        title: init?.title ?? null,
        state: init?.state ?? { ...offState(provider), build },
        asks: new Set(),
        messages: [],
        lastReply: null,
        lastError: null,
        updatedAt: Date.now(),
        createdBy: init?.createdBy ?? 'agent',
        parentThreadId: init?.parentThreadId ?? null,
        isDelegate: init?.isDelegate ?? false,
        taskId: init?.taskId ?? null,
        role: init?.role ?? null,
        clientRequestIds: new Set(),
        configured: init?.configured ?? null,
        pendingHandoff: null,
        depth: init?.depth ?? 0
      }
      this.live.set(threadId, rec)
    }
    return rec
  }

  private notifyWaiters(threadId: string): void {
    const set = this.waiters.get(threadId)
    if (!set) return
    for (const wake of [...set]) wake()
  }

  private recordReceipt<T>(key: string, value: T): T {
    if (this.receipts.size >= MAX_RECEIPTS) {
      const oldest = this.receipts.keys().next().value
      if (oldest !== undefined) this.receipts.delete(oldest)
    }
    this.receipts.set(key, value)
    return value
  }

  private receiptKey(
    op: string,
    caller: ToolCaller | undefined,
    clientRequestId?: string
  ): string | null {
    if (!clientRequestId?.trim()) return null
    return `${op}:${caller?.threadId ?? 'external'}:${clientRequestId.trim()}`
  }

  private async getDiagnostics(refresh = false): Promise<ProviderDiagnostic[]> {
    const now = Date.now()
    if (!refresh && this.diagCache && now - this.diagCache.at < CACHE_TTL_MS) {
      return this.diagCache.data
    }
    const data = await this.d.agent.diagnose()
    this.diagCache = { at: Date.now(), data }
    return data
  }

  private async getModels(provider: Provider, refresh = false): Promise<AgentModel[]> {
    const now = Date.now()
    const cached = this.modelCache.get(provider)
    if (!refresh && cached && now - cached.at < CACHE_TTL_MS) return cached.data
    const data = await this.d.agent.models(provider)
    this.modelCache.set(provider, { at: Date.now(), data })
    return data
  }

  private resolveBuild(requested: string | undefined, caller: ToolCaller | undefined): string {
    const build = requested?.trim() || caller?.build || this.d.openBuild() || ''
    if (!build)
      throw new Error(
        'Pass `build` (the folder name under builds/): this call has no active build context.'
      )
    buildDir(this.d.settings().workspace, build)
    return build
  }

  private assertModeWithinCaller(mode: AgentMode, caller: ToolCaller | undefined): void {
    if (!caller) return
    if (MODE_RANK[mode] > MODE_RANK[caller.mode]) {
      throw new Error(
        `Permission mode "${mode}" exceeds the calling thread's mode ("${caller.mode}").`
      )
    }
  }

  private defaultModeFor(provider: Provider, caller: ToolCaller | undefined): AgentMode {
    const supported = CAPABILITIES[provider].modes
    if (!caller) return supported.includes('default') ? 'default' : supported[0]
    if (supported.includes(caller.mode)) return caller.mode
    const callerRank = MODE_RANK[caller.mode]
    const allowed = [...supported]
      .filter((m) => MODE_RANK[m] <= callerRank)
      .sort((a, b) => MODE_RANK[b] - MODE_RANK[a])
    return allowed[0] ?? 'plan'
  }

  async resolveSelection(
    input: ModelSelectionInput,
    caller: ToolCaller | undefined,
    fallback?: Partial<ResolvedSelection>
  ): Promise<ResolvedSelection> {
    const diagnostics = await this.getDiagnostics(false)
    const diagOf = (p: Provider): ProviderDiagnostic | undefined =>
      diagnostics.find((d) => d.provider === p)

    let provider: Provider | undefined = input.provider
    const modelsByProvider = new Map<Provider, AgentModel[]>()

    const loadModels = async (p: Provider): Promise<AgentModel[]> => {
      if (!modelsByProvider.has(p)) {
        const list = await this.getModels(p, false).catch(() => [])
        modelsByProvider.set(p, list)
      }
      return modelsByProvider.get(p)!
    }

    const matchModel = (list: AgentModel[], query: string): AgentModel | undefined => {
      const exact = list.find((m) => m.value === query)
      if (exact) return exact
      const lower = query.toLowerCase()
      return list.find((m) => m.value.toLowerCase() === lower || m.name.toLowerCase() === lower)
    }

    if (!provider) {
      const preferred = fallback?.provider ?? caller?.provider ?? this.d.agent.selected
      if (input.model) {
        const prefDiag = diagOf(preferred)
        const prefModels = prefDiag?.ok ? await loadModels(preferred) : []
        if (matchModel(prefModels, input.model)) {
          provider = preferred
        } else {
          // Check if the requested model uniquely matches one available provider
          const matches: Provider[] = []
          for (const p of PROVIDERS) {
            if (p === preferred || !diagOf(p)?.ok) continue
            const list = await loadModels(p)
            if (matchModel(list, input.model)) matches.push(p)
          }
          if (matches.length === 1) {
            provider = matches[0]
          } else if (matches.length > 1) {
            throw new Error(
              `Model "${input.model}" exists on multiple providers (${matches.join(', ')}). Pass \`provider\` explicitly.`
            )
          } else {
            provider = preferred
          }
        }
      } else {
        provider = preferred
      }
    }

    const diag = diagOf(provider)
    if (diag && !diag.ok) {
      throw new Error(`Provider "${provider}" is unavailable: ${diag.detail}`)
    }

    const caps = CAPABILITIES[provider]
    const models = await loadModels(provider)

    let model: string | null
    let matched: AgentModel | undefined
    if (!caps.modelSelect) {
      const fixed = models[0]?.value ?? null
      if (input.model && fixed && input.model !== fixed) {
        throw new Error(
          `Provider "${provider}" uses the model configured in Settings ("${fixed}"), not "${input.model}".`
        )
      }
      model = fixed
      matched = models[0]
    } else if (input.model !== undefined && input.model !== null) {
      matched = matchModel(models, input.model)
      if (!matched && models.length > 0) {
        const listed = models
          .slice(0, 12)
          .map((m) => m.value)
          .join(', ')
        throw new Error(
          `Model "${input.model}" is not available on provider "${provider}". ` +
            `Available models include: ${listed}${models.length > 12 ? ', …' : ''}. ` +
            `Call orchestrator_capabilities to inspect all available models.`
        )
      }
      model = matched ? matched.value : input.model
    } else {
      const sameProviderAsFallback = fallback?.provider === provider
      const sameProviderAsCaller = caller?.provider === provider
      const candidate =
        input.model === null
          ? null
          : sameProviderAsFallback && fallback?.model
            ? fallback.model
            : sameProviderAsCaller && caller?.model
              ? caller.model
              : null
      matched = candidate ? matchModel(models, candidate) : undefined
      if (matched) {
        model = matched.value
      } else {
        const def =
          provider === 'claude'
            ? (models.find((m) => m.value === 'sonnet') ?? models[0])
            : (models.find((m) => m.isDefault) ?? models[0])
        matched = def
        model = def?.value ?? (provider === 'claude' ? 'sonnet' : null)
      }
    }

    const supportedEfforts: readonly Effort[] = caps.effort ? (matched?.efforts ?? EFFORTS) : []
    let effort: Effort | null
    if (input.effort !== undefined) {
      if (input.effort === null) {
        effort = null
      } else if (!caps.effort || supportedEfforts.length === 0) {
        throw new Error(
          `Reasoning effort is not supported for ${provider}${model ? `/${model}` : ''}.`
        )
      } else if (!supportedEfforts.includes(input.effort)) {
        throw new Error(
          `Effort "${input.effort}" is not supported for ${provider}${model ? `/${model}` : ''}. ` +
            `Supported efforts: ${supportedEfforts.join(', ')}.`
        )
      } else {
        effort = input.effort
      }
    } else if (!caps.effort || supportedEfforts.length === 0) {
      effort = null
    } else {
      const inherited =
        fallback?.provider === provider && fallback?.model === model
          ? fallback.effort
          : caller?.provider === provider && caller?.model === model
            ? caller.effort
            : undefined
      effort =
        inherited && supportedEfforts.includes(inherited)
          ? inherited
          : ((['medium', matched?.defaultEffort] as const).find(
              (e): e is Effort => !!e && supportedEfforts.includes(e)
            ) ??
            supportedEfforts[0] ??
            null)
    }

    const supportedSpeeds = (caps.speed && matched?.speeds) || []
    let speed: string | null
    if (input.speed !== undefined) {
      if (input.speed === null) {
        speed = null
      } else if (!caps.speed || !supportedSpeeds.some((s) => s.value === input.speed)) {
        const list = supportedSpeeds.map((s) => s.value).join(', ')
        throw new Error(
          list
            ? `Speed "${input.speed}" is not supported for ${provider}${model ? `/${model}` : ''}. Supported speeds: ${list}.`
            : `Speed tiers are not supported for ${provider}${model ? `/${model}` : ''}.`
        )
      } else {
        speed = input.speed
      }
    } else {
      const inherited =
        fallback?.provider === provider && fallback?.model === model
          ? fallback.speed
          : caller?.provider === provider && caller?.model === model
            ? caller.speed
            : null
      speed = inherited && supportedSpeeds.some((s) => s.value === inherited) ? inherited : null
    }

    const mode = input.mode ?? fallback?.mode ?? this.defaultModeFor(provider, caller)
    if (!caps.modes.includes(mode)) {
      throw new Error(
        `Permission mode "${mode}" is unavailable for provider "${provider}". Supported modes: ${caps.modes.join(', ')}.`
      )
    }
    this.assertModeWithinCaller(mode, caller)

    return { provider, model, effort, speed, mode }
  }

  async capabilities(
    caller: ToolCaller | undefined,
    opts: { search?: string; refresh?: boolean } = {}
  ): Promise<CapabilitiesResult> {
    const refresh = opts.refresh === true
    const diagnostics = await this.getDiagnostics(refresh)
    const terms = (opts.search ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean)

    const providers: ProviderCapabilityInfo[] = await Promise.all(
      PROVIDERS.map(async (provider) => {
        const diag = diagnostics.find((d) => d.provider === provider)
        const available = !!diag?.ok
        const caps = CAPABILITIES[provider]
        const constraints = diag && !diag.ok ? [diag.detail] : []
        let models: AgentModel[] = []
        if (available) {
          try {
            models = await this.getModels(provider, refresh)
          } catch (e) {
            constraints.push(e instanceof Error ? e.message : String(e))
          }
        }
        const filtered = terms.length
          ? models.filter((m) => {
              const hay =
                `${provider} ${PROVIDER_NAMES[provider]} ${m.value} ${m.name}`.toLowerCase()
              return terms.every((term) => hay.includes(term))
            })
          : models
        const limit = terms.length ? 40 : 20
        const listed = filtered.slice(0, limit)
        const omitted = Math.max(0, filtered.length - listed.length)
        return {
          provider,
          displayName: PROVIDER_NAMES[provider],
          available: available && constraints.length === 0,
          capabilities: {
            effort: caps.effort,
            speed: caps.speed,
            modelSelect: caps.modelSelect,
            fork: caps.fork,
            modes: caps.modes
          },
          models: listed.map((m) => ({
            id: m.value,
            ...(m.name.toLowerCase() !== m.value.toLowerCase() ? { label: m.name } : {}),
            ...(m.isDefault ? { isDefault: true } : {}),
            ...(caps.effort && m.efforts?.length ? { efforts: m.efforts } : {}),
            ...(caps.effort && m.defaultEffort ? { defaultEffort: m.defaultEffort } : {}),
            ...(caps.speed && m.speeds?.length
              ? {
                  speeds: m.speeds.map((s) => ({
                    id: s.value,
                    label: s.name,
                    ...(s.description ? { description: s.description } : {})
                  }))
                }
              : {})
          })),
          ...(omitted > 0 ? { omittedModels: omitted } : {}),
          constraints
        }
      })
    )

    return {
      parentThreadId: caller?.threadId ?? null,
      inheritedBuild: caller?.build ?? this.d.openBuild(),
      inheritedProvider: caller?.provider ?? this.d.agent.selected,
      inheritedModel: caller?.model ?? null,
      inheritedEffort: caller?.effort ?? null,
      inheritedSpeed: caller?.speed ?? null,
      inheritedMode: caller?.mode ?? null,
      providers,
      features: {
        delegatedTasks: true,
        batchThreadCreation: true,
        threadManagement: true,
        incrementalThreadRead: true,
        maxBatchThreads: MAX_BATCH_THREADS
      }
    }
  }

  private threadStatusOf(rec: LiveThreadRecord): OrchestratedThreadStatus {
    if (rec.asks.size > 0) return 'waiting_for_user'
    if (rec.state.status === 'starting') return 'starting'
    if (rec.state.status === 'running') return 'running'
    if (rec.state.error || rec.lastError) return 'failed'
    if (rec.state.status === 'idle') return 'idle'
    return 'off'
  }

  private rowFromLive(rec: LiveThreadRecord): ThreadListRow {
    const provider = rec.configured?.provider ?? rec.state.provider
    return {
      threadId: rec.threadId,
      sessionRef: rec.state.sessionId
        ? { provider: rec.state.provider, id: rec.state.sessionId }
        : null,
      build: rec.build,
      title: rec.title || 'New thread',
      provider,
      model: rec.configured?.model ?? rec.state.model,
      effort: rec.configured?.effort ?? rec.state.effort,
      speed: rec.configured?.speed ?? rec.state.speed,
      mode: rec.configured?.mode ?? rec.state.mode,
      status: this.threadStatusOf(rec),
      hasPendingAsk: rec.asks.size > 0,
      isDelegate: rec.isDelegate,
      taskId: rec.taskId,
      parentThreadId: rec.parentThreadId,
      modified: rec.updatedAt
    }
  }

  private emitAndObserve(
    channel: 'agent:msg' | 'agent:state' | 'agent:ask',
    thread: string,
    data: unknown
  ): void {
    const payload: ThreadEvent<unknown> = { thread, data }
    this.observe(channel, payload)
    this.d.emit(channel, payload)
  }

  async launchThread(
    input: LaunchThreadInput,
    caller: ToolCaller | undefined,
    internal?: {
      isDelegate?: boolean
      taskId?: string
      role?: DelegateRole
      depth?: number
    }
  ): Promise<LaunchedThreadResult> {
    const receiptKey = this.receiptKey(
      internal?.isDelegate ? 'delegate' : 'launch',
      caller,
      input.clientRequestId
    )
    if (receiptKey && this.receipts.has(receiptKey)) {
      return this.receipts.get(receiptKey) as LaunchedThreadResult
    }

    await this.d.ready('browse')
    this.d.runtimeIdle()
    const build = this.resolveBuild(input.build, caller)
    const selection = await this.resolveSelection(input, caller)
    const threadId = randomUUID()
    const title = firstLineTitle(input.title, firstLineTitle(input.message, 'New thread'))

    const rec = this.ensureRecord(threadId, build, selection.provider, {
      title,
      createdBy: 'agent',
      parentThreadId: caller?.threadId ?? null,
      isDelegate: internal?.isDelegate ?? false,
      taskId: internal?.taskId ?? null,
      role: internal?.role ?? null,
      configured: selection,
      depth: internal?.depth ?? 0,
      state: {
        ...offState(selection.provider),
        build,
        model: selection.model,
        effort: selection.effort,
        speed: selection.speed,
        mode: selection.mode
      }
    })
    if (input.clientRequestId?.trim()) rec.clientRequestIds.add(input.clientRequestId.trim())

    // Publish the initial thread record so the renderer creates the thread with its chosen model/effort/title
    this.emitAndObserve('agent:state', threadId, rec.state)
    if (title) {
      this.emitAndObserve('agent:msg', threadId, { type: 'title', id: threadId, text: title })
    }

    const message = input.message?.trim()
    if (message) {
      const userMsgId = `me:${randomUUID()}`
      const timestamp = Date.now()
      this.emitAndObserve('agent:msg', threadId, {
        type: 'user',
        id: userMsgId,
        text: message,
        timestamp
      })
      try {
        await this.d.agent.send(threadId, {
          provider: selection.provider,
          build,
          text: message,
          resume: null,
          model: selection.model,
          effort: selection.effort,
          speed: selection.speed,
          title,
          mode: selection.mode,
          ...(input.attachments?.length ? { attachments: input.attachments } : {})
        })
      } catch (e) {
        this.live.delete(threadId)
        this.d.emit('agent:state', {
          thread: threadId,
          data: {
            ...rec.state,
            status: 'off',
            error: e instanceof Error ? e.message : String(e)
          }
        })
        throw e
      }
    }

    const liveState = this.d.agent.state().threads[threadId] ?? rec.state
    rec.state = { ...liveState, build: liveState.build ?? build }

    const result: LaunchedThreadResult = {
      threadId,
      sessionId: rec.state.sessionId,
      build,
      title: rec.title ?? title,
      provider: selection.provider,
      model: rec.state.model ?? selection.model,
      effort: rec.state.effort ?? selection.effort,
      speed: rec.state.speed ?? selection.speed,
      mode: rec.state.mode ?? selection.mode,
      status: this.threadStatusOf(rec)
    }
    if (receiptKey) this.recordReceipt(receiptKey, result)
    return result
  }

  async createThreads(
    items: (Omit<LaunchThreadInput, 'message' | 'clientRequestId'> & { prompt?: string })[],
    caller: ToolCaller | undefined,
    clientRequestId?: string
  ): Promise<{ threads: LaunchedThreadResult[] }> {
    if (!items.length || items.length > MAX_BATCH_THREADS) {
      throw new Error(`Pass between 1 and ${MAX_BATCH_THREADS} threads.`)
    }
    const receiptKey = this.receiptKey('create_threads', caller, clientRequestId)
    if (receiptKey && this.receipts.has(receiptKey)) {
      return this.receipts.get(receiptKey) as { threads: LaunchedThreadResult[] }
    }
    const threads: LaunchedThreadResult[] = []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      const launched = await this.launchThread(
        {
          build: item.build,
          title: item.title,
          message: item.prompt,
          provider: item.provider,
          model: item.model,
          effort: item.effort,
          speed: item.speed,
          mode: item.mode,
          attachments: item.attachments,
          clientRequestId: clientRequestId ? `${clientRequestId}#${i}` : undefined
        },
        caller
      )
      threads.push(launched)
    }
    const res = { threads }
    if (receiptKey) this.recordReceipt(receiptKey, res)
    return res
  }

  private taskWorkState(
    task: DelegatedTaskRecord,
    rec: LiveThreadRecord | undefined
  ): TaskWorkState {
    if (task.cancelled) return 'cancelled'
    if (!rec) return 'failed'
    if (rec.asks.size > 0) return 'waiting_for_user'
    if (working(rec.state)) return 'working'
    if (rec.state.error || rec.lastError) return 'failed'
    return 'completed'
  }

  private formatTaskResult(task: DelegatedTaskRecord, timedOut?: boolean): DelegatedTaskResult {
    const rec = this.live.get(task.childThreadId)
    const workState = this.taskWorkState(task, rec)
    const status = rec ? this.threadStatusOf(rec) : 'off'
    return {
      taskId: task.taskId,
      threadId: task.childThreadId,
      build: task.build,
      title: rec?.title ?? task.title,
      role: task.role,
      provider: rec?.state.provider ?? this.d.agent.selected,
      model: rec?.state.model ?? rec?.configured?.model ?? null,
      effort: rec?.state.effort ?? rec?.configured?.effort ?? null,
      speed: rec?.state.speed ?? rec?.configured?.speed ?? null,
      mode: rec?.state.mode ?? rec?.configured?.mode ?? 'default',
      status,
      workState,
      pendingAskCount: rec?.asks.size ?? 0,
      ...(timedOut !== undefined ? { timedOut } : {}),
      ...(workState === 'completed' || workState === 'failed' || workState === 'cancelled'
        ? { summary: rec?.lastReply ?? null }
        : {}),
      ...(rec?.state.error || rec?.lastError
        ? { error: rec?.state.error ?? rec?.lastError ?? null }
        : {})
    }
  }

  async delegateTask(
    input: DelegateTaskInput,
    caller: ToolCaller | undefined,
    signal?: AbortSignal
  ): Promise<DelegatedTaskResult> {
    const receiptKey = this.receiptKey('delegate_task', caller, input.clientRequestId)
    if (receiptKey && this.receipts.has(receiptKey)) {
      const existingTaskId = this.receipts.get(receiptKey) as string
      const existing = this.tasks.get(existingTaskId)
      if (existing) {
        if (input.waitMode === 'wait') {
          const waited = await this.waitForThread(
            existing.childThreadId,
            { timeoutMs: input.timeoutMs ?? DEFAULT_DELEGATE_WAIT_MS },
            signal
          )
          return this.formatTaskResult(existing, waited.timedOut)
        }
        return this.formatTaskResult(existing)
      }
    }

    const parentRec = caller?.threadId ? this.live.get(caller.threadId) : undefined
    const depth = (parentRec?.depth ?? 0) + 1
    if (depth > MAX_DELEGATION_DEPTH) {
      throw new Error(
        `Delegation depth limit (${MAX_DELEGATION_DEPTH}) reached. Complete this work directly instead of delegating further.`
      )
    }

    const role: DelegateRole = input.role ?? 'general'
    const taskId = randomUUID()
    const title = firstLineTitle(input.title, firstLineTitle(input.task, `Delegated ${role} task`))
    const launched = await this.launchThread(
      {
        build: input.build,
        title,
        message: buildDelegatePrompt(input.task, role),
        provider: input.provider,
        model: input.model,
        effort: input.effort,
        speed: input.speed,
        mode: input.mode
      },
      caller,
      { isDelegate: true, taskId, role, depth }
    )

    const task: DelegatedTaskRecord = {
      taskId,
      parentThreadId: caller?.threadId ?? null,
      childThreadId: launched.threadId,
      build: launched.build,
      title: launched.title,
      role,
      createdAt: Date.now(),
      endedAt: null,
      cancelled: false
    }
    this.tasks.set(taskId, task)
    if (receiptKey) this.recordReceipt(receiptKey, taskId)

    if (input.waitMode === 'wait') {
      const waited = await this.waitForThread(
        launched.threadId,
        { timeoutMs: input.timeoutMs ?? DEFAULT_DELEGATE_WAIT_MS },
        signal
      )
      return this.formatTaskResult(task, waited.timedOut)
    }
    return this.formatTaskResult(task)
  }

  taskStatus(taskId: string): DelegatedTaskResult {
    const task = this.tasks.get(taskId)
    if (!task) throw new Error(`Delegated task not found: ${taskId}`)
    return this.formatTaskResult(task)
  }

  async cancelTask(
    taskId: string,
    caller: ToolCaller | undefined
  ): Promise<{ taskId: string; threadId: string; status: 'cancelled' | 'already_finished' }> {
    const task = this.tasks.get(taskId)
    if (!task) throw new Error(`Delegated task not found: ${taskId}`)
    const rec = this.live.get(task.childThreadId)
    if (rec && caller) {
      this.assertModeWithinCaller(rec.state.mode, caller)
    }
    const alreadyDone = !rec || (!working(rec.state) && rec.asks.size === 0)
    task.cancelled = true
    if (task.endedAt === null) task.endedAt = Date.now()
    // Cancel any descendant tasks first
    for (const child of this.tasks.values()) {
      if (child.parentThreadId === task.childThreadId && !child.cancelled) {
        await this.cancelTask(child.taskId, caller).catch(() => {})
      }
    }
    if (rec && (working(rec.state) || rec.asks.size > 0)) {
      await this.d.agent.interrupt(task.childThreadId)
    }
    this.notifyWaiters(task.childThreadId)
    return {
      taskId,
      threadId: task.childThreadId,
      status: alreadyDone ? 'already_finished' : 'cancelled'
    }
  }

  private async syncLiveFromAgent(): Promise<void> {
    const { threads } = this.d.agent.state()
    const pendingByThread = new Map<string, Set<string>>()
    for (const { thread, ask } of this.d.agent.pending()) {
      let set = pendingByThread.get(thread)
      if (!set) pendingByThread.set(thread, (set = new Set()))
      set.add(ask.id)
    }
    for (const [threadId, state] of Object.entries(threads)) {
      if (!state.build) continue
      const rec = this.ensureRecord(threadId, state.build, state.provider, {
        createdBy: 'user',
        state
      })
      rec.state = state
      rec.asks = pendingByThread.get(threadId) ?? new Set()
    }
  }

  private async resolveTargetThread(
    threadId: string | undefined,
    caller: ToolCaller | undefined
  ): Promise<
    | { kind: 'live'; rec: LiveThreadRecord }
    | { kind: 'stored'; ref: SessionRef; session: AgentSession; build: string }
  > {
    await this.syncLiveFromAgent()
    const id = threadId?.trim() || caller?.threadId
    if (!id) throw new Error('Pass `threadId`: this call is not running inside a thread.')

    const direct = this.live.get(id)
    if (direct) return { kind: 'live', rec: direct }

    // Check if `id` is a live thread's sessionId or provider:sessionId
    const refMatch = SESSION_REF_RE.exec(id)
    const targetProvider = refMatch ? (refMatch[1] as Provider) : undefined
    const targetSessionId = refMatch ? refMatch[2] : id

    for (const rec of this.live.values()) {
      if (
        rec.state.sessionId === targetSessionId &&
        (!targetProvider || rec.state.provider === targetProvider)
      ) {
        return { kind: 'live', rec }
      }
    }

    // Search stored sessions across builds (caller's/open build first)
    const builds = await this.d.listBuilds().catch(() => [] as string[])
    const priority = [caller?.build, this.d.openBuild()].filter(
      (b): b is string => !!b && builds.includes(b)
    )
    const ordered = [...new Set([...priority, ...builds])]
    for (const build of ordered) {
      const sessions = await this.d.agent.sessions(build).catch(() => [] as AgentSession[])
      const found = sessions.find(
        (s) => s.id === targetSessionId && (!targetProvider || s.provider === targetProvider)
      )
      if (found) {
        return {
          kind: 'stored',
          ref: { provider: found.provider, id: found.id },
          session: found,
          build
        }
      }
    }
    throw new Error(`Thread not found: ${id}`)
  }

  async listThreads(
    opts: {
      build?: string
      allBuilds?: boolean
      statuses?: OrchestratedThreadStatus[]
      titleContains?: string
      includeDelegates?: boolean
      clientRequestId?: string
      cursor?: number
      limit?: number
    },
    caller: ToolCaller | undefined
  ): Promise<ThreadListResult> {
    await this.d.ready('browse')
    await this.syncLiveFromAgent()

    const builds = opts.allBuilds
      ? await this.d.listBuilds()
      : [this.resolveBuild(opts.build, caller)]
    const buildSet = new Set(builds)

    const rows: ThreadListRow[] = []
    const liveSessionKeys = new Set<string>()
    for (const rec of this.live.values()) {
      if (!buildSet.has(rec.build)) continue
      if (opts.clientRequestId && !rec.clientRequestIds.has(opts.clientRequestId.trim())) continue
      const row = this.rowFromLive(rec)
      rows.push(row)
      if (row.sessionRef) liveSessionKeys.add(`${row.sessionRef.provider}:${row.sessionRef.id}`)
    }

    if (!opts.clientRequestId) {
      for (const build of builds) {
        const sessions = await this.d.agent.sessions(build).catch(() => [] as AgentSession[])
        for (const s of sessions) {
          const key = `${s.provider}:${s.id}`
          if (liveSessionKeys.has(key)) continue
          rows.push({
            threadId: key,
            sessionRef: { provider: s.provider, id: s.id },
            build,
            title: s.title || s.id.slice(0, 8),
            provider: s.provider,
            model: null,
            effort: null,
            speed: null,
            mode: null,
            status: 'idle',
            hasPendingAsk: false,
            isDelegate: false,
            taskId: null,
            parentThreadId: null,
            modified: s.modified
          })
        }
      }
    }

    const statusSet = opts.statuses?.length ? new Set(opts.statuses) : null
    const needle = opts.titleContains?.trim().toLowerCase()
    const includeDelegates = opts.includeDelegates !== false

    const filtered = rows
      .filter((r) => includeDelegates || !r.isDelegate)
      .filter((r) => !statusSet || statusSet.has(r.status))
      .filter((r) => !needle || r.title.toLowerCase().includes(needle))
      .sort((a, b) => b.modified - a.modified)

    const cursor = Math.max(0, opts.cursor ?? 0)
    const limit = Math.min(MAX_READ_LIMIT, Math.max(1, opts.limit ?? 20))
    const page = filtered.slice(cursor, cursor + limit)
    const nextCursor = cursor + page.length < filtered.length ? cursor + page.length : null

    return {
      build: opts.allBuilds ? null : (builds[0] ?? null),
      currentThreadId: caller?.threadId ?? null,
      threads: page,
      nextCursor,
      total: filtered.length
    }
  }

  async readThread(
    opts: {
      threadId: string
      view?: ThreadView
      afterPosition?: number
      beforePosition?: number
      limit?: number
      maxCharsPerItem?: number
      itemId?: string
      textOffset?: number
    },
    caller: ToolCaller | undefined
  ): Promise<ReadThreadResult> {
    await this.d.ready('browse')
    const target = await this.resolveTargetThread(opts.threadId, caller)
    const view: ThreadView = opts.view ?? 'messages'
    const limit = Math.min(MAX_READ_LIMIT, Math.max(1, opts.limit ?? DEFAULT_READ_LIMIT))
    const maxChars = Math.min(
      MAX_ITEM_CHARS,
      Math.max(1, opts.maxCharsPerItem ?? DEFAULT_MAX_CHARS)
    )

    let row: ThreadListRow
    let rawMessages: AgentMsg[]
    if (target.kind === 'live') {
      row = this.rowFromLive(target.rec)
      if (target.rec.messages.length > 0) {
        rawMessages = target.rec.messages
      } else if (target.rec.state.sessionId) {
        rawMessages = await this.d.agent
          .history({ provider: target.rec.state.provider, id: target.rec.state.sessionId })
          .catch(() => [])
      } else {
        rawMessages = []
      }
    } else {
      row = {
        threadId: `${target.ref.provider}:${target.ref.id}`,
        sessionRef: target.ref,
        build: target.build,
        title: target.session.title || target.ref.id.slice(0, 8),
        provider: target.ref.provider,
        model: null,
        effort: null,
        speed: null,
        mode: null,
        status: 'idle',
        hasPendingAsk: false,
        isDelegate: false,
        taskId: null,
        parentThreadId: null,
        modified: target.session.modified
      }
      rawMessages = await this.d.agent.history(target.ref)
    }

    const timeline = normalizeTimeline(rawMessages, view)

    if (opts.itemId !== undefined) {
      const found = timeline.find((item) => item.itemId === opts.itemId)
      const items = found ? [sliceItemText(found, opts.textOffset ?? 0, maxChars)] : []
      return {
        thread: { ...row, itemCount: timeline.length },
        items,
        nextPosition: found ? found.position : null,
        hasMore: false
      }
    }

    let sliced: ReadThreadItem[]
    let hasMore: boolean
    let earlierPosition: number | undefined

    if (opts.afterPosition !== undefined) {
      const start = Math.max(0, opts.afterPosition + 1)
      sliced = timeline.slice(start, start + limit)
      hasMore = start + sliced.length < timeline.length
      if (start > 0 && sliced.length > 0) earlierPosition = sliced[0].position
    } else {
      const end =
        opts.beforePosition !== undefined
          ? Math.min(timeline.length, Math.max(0, opts.beforePosition))
          : timeline.length
      const start = Math.max(0, end - limit)
      sliced = timeline.slice(start, end)
      hasMore = end < timeline.length
      if (start > 0 && sliced.length > 0) earlierPosition = sliced[0].position
    }

    const items = sliced.map((item) => sliceItemText(item, 0, maxChars))
    return {
      thread: { ...row, itemCount: timeline.length },
      items,
      nextPosition: items.length > 0 ? items[items.length - 1].position : null,
      ...(earlierPosition !== undefined ? { earlierPosition } : {}),
      hasMore
    }
  }

  async sendToThread(
    opts: {
      threadId: string
      message: string
      delivery?: SendDelivery
      attachments?: string[]
      clientRequestId?: string
    },
    caller: ToolCaller | undefined
  ): Promise<SendToThreadResult> {
    const receiptKey = this.receiptKey(`send:${opts.threadId}`, caller, opts.clientRequestId)
    if (receiptKey && this.receipts.has(receiptKey)) {
      return this.receipts.get(receiptKey) as SendToThreadResult
    }

    await this.d.ready('browse')
    this.d.runtimeIdle()

    const target = await this.resolveTargetThread(opts.threadId, caller)
    const deliveryMode: SendDelivery = opts.delivery ?? 'auto'
    const text = opts.message.trim()
    if (!text) throw new Error('Message cannot be empty.')

    let rec: LiveThreadRecord
    let resumeRef: SessionRef | null
    if (target.kind === 'live') {
      rec = target.rec
      resumeRef = rec.state.sessionId
        ? { provider: rec.state.provider, id: rec.state.sessionId }
        : null
    } else {
      const threadId = randomUUID()
      const selection = await this.resolveSelection({ provider: target.ref.provider }, caller)
      rec = this.ensureRecord(threadId, target.build, target.ref.provider, {
        title: target.session.title || null,
        configured: selection,
        state: {
          ...offState(target.ref.provider),
          build: target.build,
          sessionId: target.ref.id,
          model: selection.model,
          effort: selection.effort,
          speed: selection.speed,
          mode: selection.mode
        }
      })
      resumeRef = target.ref
    }

    if (caller) {
      this.assertModeWithinCaller(rec.configured?.mode ?? rec.state.mode, caller)
    }

    const selection =
      rec.configured ??
      (await this.resolveSelection(
        {
          provider: rec.state.provider,
          model: rec.state.model,
          effort: rec.state.effort,
          speed: rec.state.speed,
          mode: rec.state.mode
        },
        caller
      ))

    const isWorking = working(rec.state)
    let actualDelivery: 'started' | 'steered' | 'restarted' = 'started'
    let steerId: string | undefined

    if (isWorking) {
      if (deliveryMode === 'restart') {
        await this.d.agent.interrupt(rec.threadId)
        await this.waitForThread(rec.threadId, { timeoutMs: RESTART_WAIT_MS })
        if (working(rec.state)) {
          throw new Error(
            `Thread ${rec.threadId} did not stop in time to restart. Try interrupt_thread first.`
          )
        }
        actualDelivery = 'restarted'
      } else {
        steerId = randomUUID()
        actualDelivery = 'steered'
      }
    } else if (deliveryMode === 'steer') {
      throw new Error(`Thread ${rec.threadId} is not currently running, so it cannot be steered.`)
    }

    const handoff = !steerId && rec.pendingHandoff ? rec.pendingHandoff : undefined
    const effectiveResume = handoff ? null : resumeRef

    const userMsgId = steerId ? `me:${steerId}` : `me:${randomUUID()}`
    this.emitAndObserve('agent:msg', rec.threadId, {
      type: 'user',
      id: userMsgId,
      text,
      timestamp: Date.now(),
      ...(steerId ? { steer: true } : {})
    })

    await this.d.agent.send(rec.threadId, {
      provider: selection.provider,
      build: rec.build,
      text,
      resume: effectiveResume,
      ...(handoff ? { handoff } : {}),
      model: selection.model,
      effort: selection.effort,
      speed: selection.speed,
      title: effectiveResume ? undefined : (rec.title ?? undefined),
      mode: selection.mode,
      ...(opts.attachments?.length ? { attachments: opts.attachments } : {}),
      ...(steerId ? { steer: steerId } : {})
    })

    if (handoff) rec.pendingHandoff = null

    if (rec.taskId) {
      const task = this.tasks.get(rec.taskId)
      if (task) {
        task.cancelled = false
        task.endedAt = null
      }
    }

    const liveState = this.d.agent.state().threads[rec.threadId] ?? rec.state
    rec.state = { ...liveState, build: liveState.build ?? rec.build }

    const result: SendToThreadResult = {
      threadId: rec.threadId,
      sessionId: rec.state.sessionId,
      build: rec.build,
      provider: selection.provider,
      model: rec.state.model ?? selection.model,
      effort: rec.state.effort ?? selection.effort,
      speed: rec.state.speed ?? selection.speed,
      mode: rec.state.mode ?? selection.mode,
      status: this.threadStatusOf(rec),
      delivery: actualDelivery,
      ...(rec.taskId ? { taskId: rec.taskId } : {})
    }
    if (receiptKey) this.recordReceipt(receiptKey, result)
    return result
  }

  async waitForThread(
    threadId: string,
    opts: { timeoutMs?: number } = {},
    signal?: AbortSignal
  ): Promise<WaitForThreadResult> {
    await this.syncLiveFromAgent()
    const rec = this.live.get(threadId)
    if (!rec) {
      // Check if it's a stored session (which is always idle)
      const target = await this.resolveTargetThread(threadId, undefined)
      if (target.kind === 'stored') {
        const history = await this.d.agent.history(target.ref).catch(() => [])
        return {
          threadId: `${target.ref.provider}:${target.ref.id}`,
          status: 'idle',
          timedOut: false,
          pendingAskCount: 0,
          lastReply: extractLastReply(history),
          error: null
        }
      }
      return this.waitForThread(target.rec.threadId, opts, signal)
    }

    const done = (): boolean => !working(rec.state) || rec.asks.size > 0
    const timeoutMs = Math.min(MAX_WAIT_MS, Math.max(100, opts.timeoutMs ?? DEFAULT_WAIT_MS))

    if (!done()) {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason ?? new Error('Aborted'))
        let set = this.waiters.get(rec.threadId)
        if (!set) this.waiters.set(rec.threadId, (set = new Set()))
        const cleanup = (): void => {
          clearTimeout(timer)
          set?.delete(onWake)
          if (set?.size === 0) this.waiters.delete(rec.threadId)
          signal?.removeEventListener('abort', onAbort)
        }
        const onWake = (): void => {
          if (!done()) return
          cleanup()
          resolve()
        }
        const onAbort = (): void => {
          cleanup()
          reject(signal?.reason ?? new Error('Aborted'))
        }
        const timer = setTimeout(() => {
          cleanup()
          resolve()
        }, timeoutMs)
        set.add(onWake)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    }

    const timedOut = !done()
    return {
      threadId: rec.threadId,
      status: this.threadStatusOf(rec),
      timedOut,
      pendingAskCount: rec.asks.size,
      lastReply: rec.lastReply,
      error: rec.state.error ?? rec.lastError
    }
  }

  async configureThread(
    opts: {
      threadId?: string
      provider?: Provider
      model?: string | null
      effort?: Effort | null
      speed?: string | null
    },
    caller: ToolCaller | undefined
  ): Promise<ConfigureThreadResult> {
    await this.d.ready('browse')
    const target = await this.resolveTargetThread(opts.threadId, caller)
    const isUpdate =
      opts.provider !== undefined ||
      opts.model !== undefined ||
      opts.effort !== undefined ||
      opts.speed !== undefined

    if (target.kind === 'stored') {
      if (!isUpdate) {
        return {
          threadId: `${target.ref.provider}:${target.ref.id}`,
          build: target.build,
          provider: target.ref.provider,
          model: null,
          effort: null,
          speed: null,
          mode: this.defaultModeFor(target.ref.provider, caller),
          status: 'idle'
        }
      }
      // Materialize as a live idle record with the updated selection so follow-up sends use it
      const threadId = randomUUID()
      const selection = await this.resolveSelection(
        {
          provider: opts.provider ?? target.ref.provider,
          model: opts.model,
          effort: opts.effort,
          speed: opts.speed
        },
        caller
      )
      const switched = selection.provider !== target.ref.provider
      const rec = this.ensureRecord(threadId, target.build, selection.provider, {
        title: target.session.title || null,
        configured: selection,
        state: {
          ...offState(selection.provider),
          build: target.build,
          sessionId: switched ? null : target.ref.id,
          model: selection.model,
          effort: selection.effort,
          speed: selection.speed,
          mode: selection.mode
        }
      })
      if (switched) rec.pendingHandoff = target.ref
      this.emitAndObserve('agent:state', threadId, rec.state)
      return {
        threadId,
        build: rec.build,
        provider: selection.provider,
        model: selection.model,
        effort: selection.effort,
        speed: selection.speed,
        mode: selection.mode,
        status: this.threadStatusOf(rec),
        ...(switched ? { pendingHandoff: true } : {})
      }
    }

    const { rec } = target
    if (!isUpdate) {
      return {
        threadId: rec.threadId,
        build: rec.build,
        provider: rec.configured?.provider ?? rec.state.provider,
        model: rec.configured?.model ?? rec.state.model,
        effort: rec.configured?.effort ?? rec.state.effort,
        speed: rec.configured?.speed ?? rec.state.speed,
        mode: rec.configured?.mode ?? rec.state.mode,
        status: this.threadStatusOf(rec),
        ...(rec.pendingHandoff ? { pendingHandoff: true } : {})
      }
    }

    if (caller) {
      this.assertModeWithinCaller(rec.configured?.mode ?? rec.state.mode, caller)
    }

    const currentProvider = rec.configured?.provider ?? rec.state.provider
    const nextProvider = opts.provider ?? currentProvider
    const switchingProvider = nextProvider !== currentProvider

    if (switchingProvider && working(rec.state)) {
      throw new Error(
        'Wait for the current turn to finish before switching this thread’s provider.'
      )
    }

    const fallback: Partial<ResolvedSelection> = {
      provider: currentProvider,
      model: rec.configured?.model ?? rec.state.model,
      effort: rec.configured?.effort ?? rec.state.effort,
      speed: rec.configured?.speed ?? rec.state.speed,
      mode: rec.configured?.mode ?? rec.state.mode
    }
    const selection = await this.resolveSelection(
      {
        provider: nextProvider,
        model: opts.model,
        effort: opts.effort,
        speed: opts.speed,
        mode: CAPABILITIES[nextProvider].modes.includes(fallback.mode!)
          ? fallback.mode
          : this.defaultModeFor(nextProvider, caller)
      },
      caller,
      fallback
    )

    rec.configured = selection

    if (switchingProvider) {
      let restoredSessionId: string | null = null
      if (rec.pendingHandoff?.provider === selection.provider) {
        restoredSessionId = rec.pendingHandoff.id
        rec.pendingHandoff = null
      } else if (rec.state.sessionId) {
        rec.pendingHandoff = { provider: rec.state.provider, id: rec.state.sessionId }
      }
      this.d.agent.close(rec.threadId)
      rec.state = {
        ...offState(selection.provider),
        build: rec.build,
        sessionId: restoredSessionId,
        model: selection.model,
        effort: selection.effort,
        speed: selection.speed,
        mode: selection.mode
      }
      this.emitAndObserve('agent:state', rec.threadId, rec.state)
    } else if (rec.state.status !== 'off') {
      await this.d.agent.configure(rec.threadId, selection.model, selection.effort, selection.speed)
      rec.state = {
        ...rec.state,
        model: selection.model,
        effort: selection.effort,
        speed: selection.speed
      }
      this.emitAndObserve('agent:state', rec.threadId, rec.state)
    } else {
      rec.state = {
        ...rec.state,
        model: selection.model,
        effort: selection.effort,
        speed: selection.speed,
        mode: selection.mode
      }
      this.emitAndObserve('agent:state', rec.threadId, rec.state)
    }

    return {
      threadId: rec.threadId,
      build: rec.build,
      provider: selection.provider,
      model: selection.model,
      effort: selection.effort,
      speed: selection.speed,
      mode: selection.mode,
      status: this.threadStatusOf(rec),
      ...(rec.pendingHandoff ? { pendingHandoff: true } : {})
    }
  }

  async interruptThread(
    threadId: string,
    caller: ToolCaller | undefined
  ): Promise<{ threadId: string; status: 'interrupt_requested' | 'no_active_run' }> {
    const target = await this.resolveTargetThread(threadId, caller)
    if (target.kind === 'stored') {
      return { threadId: `${target.ref.provider}:${target.ref.id}`, status: 'no_active_run' }
    }
    const { rec } = target
    if (caller) {
      this.assertModeWithinCaller(rec.configured?.mode ?? rec.state.mode, caller)
    }
    if (!working(rec.state)) {
      return { threadId: rec.threadId, status: 'no_active_run' }
    }
    await this.d.agent.interrupt(rec.threadId)
    return { threadId: rec.threadId, status: 'interrupt_requested' }
  }

  async renameThread(
    opts: { threadId?: string; title: string },
    caller: ToolCaller | undefined
  ): Promise<{ threadId: string; title: string }> {
    const title = opts.title.trim()
    if (!title) throw new Error('Title cannot be empty.')
    const target = await this.resolveTargetThread(opts.threadId, caller)
    if (target.kind === 'stored') {
      await this.d.agent.rename(target.ref, title)
      return { threadId: `${target.ref.provider}:${target.ref.id}`, title }
    }
    const { rec } = target
    rec.title = title
    if (rec.state.sessionId) {
      await this.d.agent.rename({ provider: rec.state.provider, id: rec.state.sessionId }, title)
    }
    this.emitAndObserve('agent:msg', rec.threadId, { type: 'title', id: rec.threadId, text: title })
    return { threadId: rec.threadId, title }
  }
}
