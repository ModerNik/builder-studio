import { mkdirSync, mkdtempSync, rmSync } from 'fs'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { CAPABILITIES, offState, PROVIDERS } from '@shared/constants'
import {
  SettingsSchema,
  type AgentModel,
  type AgentMsg,
  type AgentSend,
  type AgentSession,
  type AgentState,
  type PermissionAsk,
  type Provider,
  type ProviderDiagnostic,
  type SessionRef,
  type ThreadEvent
} from '@shared/api'
import { OrchestratorService, type OrchestratorAgent } from './orchestrator'
import { orchestrationTools } from './tools/orchestration'
import { bindChat, startMcp } from './mcp'
import type { McpDeps, ToolCaller } from './studio-tool'

const CATALOG: Record<Provider, AgentModel[]> = {
  claude: [
    {
      value: 'claude-sonnet-4-6',
      name: 'Claude Sonnet 4.6',
      isDefault: true,
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium',
      speeds: [{ value: 'fast', name: 'Fast' }]
    },
    {
      value: 'claude-opus-4-6',
      name: 'Claude Opus 4.6',
      efforts: ['low', 'medium', 'high', 'max'],
      defaultEffort: 'high',
      speeds: [{ value: 'fast', name: 'Fast' }]
    }
  ],
  codex: [
    {
      value: 'gpt-5.4',
      name: 'GPT-5.4',
      isDefault: true,
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      speeds: [{ value: 'priority', name: 'Fast' }]
    },
    {
      value: 'shared-model',
      name: 'Shared Model'
    }
  ],
  antigravity: [
    {
      value: 'gemini-3-pro',
      name: 'Gemini 3 Pro',
      isDefault: true
    }
  ],
  opencode: [
    {
      value: 'anthropic/claude-sonnet-4-5',
      name: 'Claude Sonnet 4.5',
      isDefault: true,
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium'
    },
    {
      value: 'shared-model',
      name: 'Shared Model'
    }
  ],
  ollama: [
    {
      value: 'qwen3:32b',
      name: 'qwen3:32b',
      isDefault: true
    }
  ]
}

interface Harness {
  repo: string
  orch: OrchestratorService
  agent: OrchestratorAgent & {
    states: Map<string, AgentState>
    sends: Array<{ thread: string; send: AgentSend }>
    storedSessions: Map<string, AgentSession[]>
    storedHistory: Map<string, AgentMsg[]>
    diagnostics: ProviderDiagnostic[]
    completeTurn(thread: string, reply?: string, error?: string): void
    pushAsk(thread: string, id: string): void
    resolveAsk(thread: string, id: string): void
    failNextSend(err: Error): void
  }
  events: Array<{ channel: string; payload: ThreadEvent<unknown> }>
  deps: McpDeps
}

function createHarness(builds = ['tower', 'tree-stump-city']): Harness {
  const repo = mkdtempSync(join(tmpdir(), 'bs-orch-'))
  for (const b of builds) {
    mkdirSync(join(repo, 'builds', b), { recursive: true })
  }

  const states = new Map<string, AgentState>()
  const pendingAsks = new Map<string, PermissionAsk[]>()
  const sends: Array<{ thread: string; send: AgentSend }> = []
  const storedSessions = new Map<string, AgentSession[]>()
  const storedHistory = new Map<string, AgentMsg[]>()
  const events: Array<{ channel: string; payload: ThreadEvent<unknown> }> = []
  let nextSendError: Error | null = null

  const diagnostics: ProviderDiagnostic[] = PROVIDERS.map((provider) => ({
    provider,
    ok: provider !== 'ollama',
    detail: provider === 'ollama' ? 'Ollama server is not running' : 'Ready',
    command: provider
  }))

  const ref: { orch?: OrchestratorService } = {}

  const emit = (
    channel: 'agent:msg' | 'agent:state' | 'agent:ask',
    payload: ThreadEvent<unknown>
  ): void => {
    events.push({ channel, payload })
    ref.orch?.observe(channel, payload)
  }

  const agent: Harness['agent'] = {
    selected: 'claude',
    states,
    sends,
    storedSessions,
    storedHistory,
    diagnostics,
    state() {
      return {
        primary: offState(this.selected),
        threads: Object.fromEntries(states)
      }
    },
    pending() {
      const out: { thread: string; ask: PermissionAsk }[] = []
      for (const [thread, asks] of pendingAsks) {
        for (const ask of asks) out.push({ thread, ask })
      }
      return out
    },
    async diagnose(only) {
      const list = only ? diagnostics.filter((d) => d.provider === only) : diagnostics
      return list.map((d) => ({ ...d }))
    },
    async models(provider) {
      return CATALOG[provider] ?? []
    },
    async send(thread, a) {
      if (nextSendError) {
        const err = nextSendError
        nextSendError = null
        throw err
      }
      sends.push({ thread, send: a })
      const prev = states.get(thread)
      const sessionId = a.resume?.id ?? prev?.sessionId ?? `sess-${sends.length}`
      const next: AgentState = {
        ...offState(a.provider),
        build: a.build,
        sessionId,
        status: 'running',
        model: a.model ?? prev?.model ?? null,
        effort: a.effort ?? prev?.effort ?? null,
        speed: a.speed ?? prev?.speed ?? null,
        mode: a.mode ?? prev?.mode ?? 'default'
      }
      states.set(thread, next)
      emit('agent:state', { thread, data: next })
      return `turn-${sends.length}`
    },
    async interrupt(thread) {
      const prev = states.get(thread)
      if (!prev) return
      const next: AgentState = { ...prev, status: 'idle' }
      states.set(thread, next)
      emit('agent:state', { thread, data: next })
    },
    async configure(thread, model, effort, speed) {
      const prev = states.get(thread)
      if (!prev) return
      const next: AgentState = {
        ...prev,
        model: model ?? prev.model,
        effort: effort === undefined ? prev.effort : effort,
        speed: speed === undefined ? prev.speed : speed
      }
      states.set(thread, next)
      emit('agent:state', { thread, data: next })
    },
    close(thread) {
      const prev = states.get(thread)
      states.delete(thread)
      if (prev) {
        emit('agent:state', { thread, data: offState(prev.provider) })
      }
    },
    async sessions(build) {
      return storedSessions.get(build) ?? []
    },
    async history(ref) {
      return storedHistory.get(`${ref.provider}:${ref.id}`) ?? []
    },
    async rename(ref, title) {
      for (const list of storedSessions.values()) {
        const hit = list.find((s) => s.provider === ref.provider && s.id === ref.id)
        if (hit) hit.title = title
      }
    },
    completeTurn(thread, reply = 'Built the tower.', error) {
      const prev = states.get(thread)
      if (!prev) throw new Error(`No live state for ${thread}`)
      if (reply) {
        emit('agent:msg', {
          thread,
          data: { type: 'text', id: `msg-${Date.now()}`, parent: null, text: reply }
        })
      }
      if (error) {
        emit('agent:msg', {
          thread,
          data: { type: 'turn-end', id: `end-${Date.now()}`, text: error, error: true }
        })
      } else {
        emit('agent:msg', {
          thread,
          data: { type: 'turn-end', id: `end-${Date.now()}`, text: 'done', error: false }
        })
      }
      const next: AgentState = { ...prev, status: 'idle', error: error ?? null }
      states.set(thread, next)
      emit('agent:state', { thread, data: next })
    },
    pushAsk(thread, id) {
      const ask: PermissionAsk = {
        id,
        tool: 'ask_questions',
        kind: 'question',
        build: states.get(thread)?.build ?? 'tower',
        input: {},
        title: null,
        reason: null,
        guard: null,
        rule: null,
        agent: null,
        questions: [
          {
            id: 'q1',
            header: 'Wood',
            question: 'Which wood?',
            multiSelect: false,
            allowOther: true,
            options: [{ label: 'Oak', description: '' }]
          }
        ]
      }
      const list = pendingAsks.get(thread) ?? []
      list.push(ask)
      pendingAsks.set(thread, list)
      emit('agent:ask', { thread, data: ask })
    },
    resolveAsk(thread, id) {
      const list = (pendingAsks.get(thread) ?? []).filter((a) => a.id !== id)
      if (list.length) pendingAsks.set(thread, list)
      else pendingAsks.delete(thread)
      emit('agent:ask', { thread, data: { done: id } })
    },
    failNextSend(err) {
      nextSendError = err
    }
  }

  const settings = SettingsSchema.parse({
    workspace: repo,
    resources: repo,
    python: '',
    claude: '',
    jar: '',
    pack: '',
    schematics: ''
  })

  const orch = new OrchestratorService({
    settings: () => settings,
    ready: async () => {},
    runtimeIdle: () => {},
    openBuild: () => 'tower',
    listBuilds: async () => builds,
    emit: (channel, payload) => {
      events.push({ channel, payload })
    },
    agent
  })
  ref.orch = orch

  const deps = {
    build: { settings: () => settings },
    orchestrator: orch
  } as unknown as McpDeps
  return { repo, orch, agent, events, deps }
}

const callerOf = (overrides: Partial<ToolCaller> = {}): ToolCaller => ({
  ...offState('claude'),
  build: 'tower',
  status: 'running',
  mode: 'auto',
  model: 'claude-sonnet-4-6',
  effort: 'medium',
  speed: null,
  threadId: 'caller-thread-1',
  ...overrides
})

let h: Harness
beforeEach(() => {
  h = createHarness()
})
afterEach(() => {
  rmSync(h.repo, { recursive: true, force: true })
})

describe('OrchestratorService', () => {
  it('lists capabilities, models, efforts, speeds, constraints, search, and cache refresh', async () => {
    const caller = callerOf({
      provider: 'claude',
      build: 'tower',
      model: 'claude-sonnet-4-6',
      effort: 'high',
      mode: 'acceptEdits'
    })
    const caps = await h.orch.capabilities(caller)
    expect(caps.parentThreadId).toBe('caller-thread-1')
    expect(caps.inheritedBuild).toBe('tower')
    expect(caps.inheritedProvider).toBe('claude')
    expect(caps.inheritedModel).toBe('claude-sonnet-4-6')
    expect(caps.inheritedEffort).toBe('high')
    expect(caps.inheritedMode).toBe('acceptEdits')
    expect(caps.providers.map((p) => p.provider)).toEqual([...PROVIDERS])

    const codex = caps.providers.find((p) => p.provider === 'codex')!
    expect(codex.available).toBe(true)
    expect(codex.models[0]).toMatchObject({
      id: 'gpt-5.4',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      speeds: [{ id: 'priority', label: 'Fast' }]
    })

    const ollama = caps.providers.find((p) => p.provider === 'ollama')!
    expect(ollama.available).toBe(false)
    expect(ollama.constraints).toEqual(['Ollama server is not running'])
    expect(ollama.models).toEqual([])

    const filtered = await h.orch.capabilities(caller, { search: 'opus' })
    expect(
      filtered.providers.find((p) => p.provider === 'claude')!.models.map((m) => m.id)
    ).toEqual(['claude-opus-4-6'])
    expect(filtered.providers.find((p) => p.provider === 'codex')!.models).toEqual([])

    // Cache keeps old status until refresh: true or invalidateCache()
    const ollamaDiag = h.agent.diagnostics.find((d) => d.provider === 'ollama')!
    ollamaDiag.ok = true
    ollamaDiag.detail = 'Ready'
    expect(
      (await h.orch.capabilities(caller)).providers.find((p) => p.provider === 'ollama')!.available
    ).toBe(false)
    const refreshed = await h.orch.capabilities(caller, { refresh: true })
    expect(refreshed.providers.find((p) => p.provider === 'ollama')!.available).toBe(true)
    expect(refreshed.providers.find((p) => p.provider === 'ollama')!.models[0].id).toBe('qwen3:32b')
  })

  it('launches a top-level thread on another build with any provider, model, effort, and speed', async () => {
    const caller = callerOf({ mode: 'auto' })
    const res = await h.orch.launchThread(
      {
        build: 'tree-stump-city',
        title: 'Tree stump city',
        message: 'Build the giant tree stump city.',
        provider: 'codex',
        model: 'gpt-5.4',
        effort: 'xhigh',
        speed: 'priority',
        mode: 'auto',
        clientRequestId: 'req-tree-1'
      },
      caller
    )

    expect(res).toMatchObject({
      build: 'tree-stump-city',
      title: 'Tree stump city',
      provider: 'codex',
      model: 'gpt-5.4',
      effort: 'xhigh',
      speed: 'priority',
      mode: 'auto',
      status: 'running'
    })
    expect(h.agent.sends).toHaveLength(1)
    expect(h.agent.sends[0].send).toMatchObject({
      provider: 'codex',
      build: 'tree-stump-city',
      text: 'Build the giant tree stump city.',
      model: 'gpt-5.4',
      effort: 'xhigh',
      speed: 'priority',
      mode: 'auto',
      title: 'Tree stump city'
    })
    // Emitted title and user prompt so the renderer shows the prompt immediately
    expect(
      h.events.some(
        (e) =>
          e.channel === 'agent:msg' &&
          e.payload.thread === res.threadId &&
          (e.payload.data as { type?: string; text?: string }).type === 'user' &&
          (e.payload.data as { text?: string }).text === 'Build the giant tree stump city.'
      )
    ).toBe(true)

    // Idempotent retry with same clientRequestId returns the same thread without re-sending
    const retry = await h.orch.launchThread(
      {
        build: 'tree-stump-city',
        message: 'Build the giant tree stump city.',
        provider: 'codex',
        model: 'gpt-5.4',
        clientRequestId: 'req-tree-1'
      },
      caller
    )
    expect(retry.threadId).toBe(res.threadId)
    expect(h.agent.sends).toHaveLength(1)
  })

  it('infers provider from unique model id and rejects invalid/ambiguous selections and mode escalations', async () => {
    const autoCaller = callerOf({ mode: 'auto' })
    const inferred = await h.orch.launchThread(
      { model: 'gemini-3-pro', title: 'Gemini thread' },
      autoCaller
    )
    expect(inferred).toMatchObject({
      provider: 'antigravity',
      model: 'gemini-3-pro',
      effort: null,
      status: 'off'
    })
    expect(h.agent.sends).toHaveLength(0)

    // Ambiguous model across claude + codex without explicit provider
    await expect(h.orch.launchThread({ model: 'shared-model' }, autoCaller)).rejects.toThrow(
      /multiple providers/i
    )

    // Unavailable provider
    await expect(
      h.orch.launchThread({ provider: 'ollama', model: 'qwen3:32b' }, autoCaller)
    ).rejects.toThrow(/unavailable/i)

    // Unsupported effort for model
    await expect(
      h.orch.launchThread(
        { provider: 'claude', model: 'claude-sonnet-4-6', effort: 'max' },
        autoCaller
      )
    ).rejects.toThrow(/effort "max" is not supported/i)

    // Unsupported speed
    await expect(
      h.orch.launchThread(
        { provider: 'claude', model: 'claude-sonnet-4-6', speed: 'priority' },
        autoCaller
      )
    ).rejects.toThrow(/speed "priority" is not supported/i)

    // Mode escalation blocked (plan caller cannot launch auto or default)
    const planCaller = callerOf({ mode: 'plan' })
    await expect(
      h.orch.launchThread({ provider: 'codex', model: 'gpt-5.4', mode: 'auto' }, planCaller)
    ).rejects.toThrow(/exceeds the calling thread/i)
    await expect(
      h.orch.launchThread({ provider: 'codex', model: 'gpt-5.4', mode: 'default' }, planCaller)
    ).rejects.toThrow(/exceeds the calling thread/i)

    // Non-existent build rejected
    await expect(
      h.orch.launchThread(
        { build: 'missing-build', provider: 'codex', model: 'gpt-5.4' },
        autoCaller
      )
    ).rejects.toThrow(/no build missing-build/i)

    // Failed send cleans up live thread and emits off+error state
    h.agent.failNextSend(new Error('rate limited'))
    await expect(
      h.orch.launchThread(
        { provider: 'claude', model: 'claude-opus-4-6', message: 'go' },
        autoCaller
      )
    ).rejects.toThrow('rate limited')
    const listed = await h.orch.listThreads({ build: 'tower' }, autoCaller)
    expect(listed.threads.some((t) => t.model === 'claude-opus-4-6')).toBe(false)
  })

  it('creates multiple top-level threads in batch with createThreads', async () => {
    const caller = callerOf({ mode: 'auto' })
    const batch = await h.orch.createThreads(
      [
        {
          build: 'tower',
          title: 'Design with Opus',
          prompt: 'Draft the silhouette',
          provider: 'claude',
          model: 'claude-opus-4-6',
          effort: 'max'
        },
        {
          build: 'tree-stump-city',
          title: 'Build with Codex',
          prompt: 'Construct the stump',
          provider: 'codex',
          model: 'gpt-5.4',
          effort: 'xhigh'
        }
      ],
      caller,
      'batch-1'
    )
    expect(batch.threads).toHaveLength(2)
    expect(batch.threads[0]).toMatchObject({
      provider: 'claude',
      model: 'claude-opus-4-6',
      effort: 'max',
      build: 'tower'
    })
    expect(batch.threads[1]).toMatchObject({
      provider: 'codex',
      model: 'gpt-5.4',
      effort: 'xhigh',
      build: 'tree-stump-city'
    })
    expect(h.agent.sends).toHaveLength(2)

    const retry = await h.orch.createThreads(
      [{ build: 'tower', prompt: 'ignored' }],
      caller,
      'batch-1'
    )
    expect(retry.threads.map((t) => t.threadId)).toEqual(batch.threads.map((t) => t.threadId))
    expect(h.agent.sends).toHaveLength(2)
  })

  it('delegates async and wait tasks, enforces depth, and cancels descendants recursively', async () => {
    const rootCaller = callerOf({ mode: 'auto', threadId: 'root-thread' })

    // Wait mode resolves as soon as the child finishes
    const waitPromise = h.orch.delegateTask(
      {
        task: 'Review the roof proportions',
        role: 'review',
        provider: 'codex',
        model: 'gpt-5.4',
        effort: 'high',
        waitMode: 'wait',
        timeoutMs: 5000
      },
      rootCaller
    )
    await vi.waitFor(() => expect(h.agent.sends).toHaveLength(1))
    const childThreadId = h.agent.sends[0].thread
    h.agent.completeTurn(childThreadId, 'Roof looks balanced.')
    const waited = await waitPromise
    expect(waited.workState).toBe('completed')
    expect(waited.summary).toBe('Roof looks balanced.')

    const status = h.orch.taskStatus(waited.taskId)
    expect(status).toMatchObject({
      taskId: waited.taskId,
      threadId: childThreadId,
      workState: 'completed',
      summary: 'Roof looks balanced.'
    })

    // Async parent -> child -> grandchild cancellation + max depth check
    const d1 = await h.orch.delegateTask(
      { task: 'Level 1', provider: 'claude', model: 'claude-sonnet-4-6', waitMode: 'async' },
      rootCaller
    )
    const d2 = await h.orch.delegateTask(
      { task: 'Level 2', provider: 'claude', model: 'claude-sonnet-4-6', waitMode: 'async' },
      callerOf({ threadId: d1.threadId })
    )
    const d3 = await h.orch.delegateTask(
      { task: 'Level 3', provider: 'claude', model: 'claude-sonnet-4-6', waitMode: 'async' },
      callerOf({ threadId: d2.threadId })
    )
    const d4 = await h.orch.delegateTask(
      { task: 'Level 4', provider: 'claude', model: 'claude-sonnet-4-6', waitMode: 'async' },
      callerOf({ threadId: d3.threadId })
    )
    await expect(
      h.orch.delegateTask(
        { task: 'Level 5', provider: 'claude', model: 'claude-sonnet-4-6' },
        callerOf({ threadId: d4.threadId })
      )
    ).rejects.toThrow(/delegation depth/i)

    const cancelled = await h.orch.cancelTask(d1.taskId, rootCaller)
    expect(cancelled).toEqual({
      taskId: d1.taskId,
      threadId: d1.threadId,
      status: 'cancelled'
    })
    expect(h.orch.taskStatus(d1.taskId).workState).toBe('cancelled')
    expect(h.orch.taskStatus(d2.taskId).workState).toBe('cancelled')
    expect(h.orch.taskStatus(d3.taskId).workState).toBe('cancelled')
    expect(h.orch.taskStatus(d4.taskId).workState).toBe('cancelled')
  })

  it('lists, filters, reads with pagination/truncation, sends, steers, restarts, waits, configures, interrupts, and renames threads', async () => {
    const caller = callerOf({ mode: 'auto' })

    // Seed a stored session
    const storedRef: SessionRef = { provider: 'claude', id: 'stored-sess-1' }
    h.agent.storedSessions.set('tower', [
      {
        provider: 'claude',
        id: 'stored-sess-1',
        title: 'Old tower draft',
        tag: 'tower',
        modified: 1000
      }
    ])
    h.agent.storedHistory.set('claude:stored-sess-1', [
      { type: 'user', id: 'u1', text: 'Build old tower', timestamp: 1000 },
      { type: 'tool', id: 't1', name: 'Bash', input: { command: 'python build.py' }, parent: null },
      { type: 'tool-result', id: 't1', text: 'ok', error: false },
      { type: 'text', id: 'a1', parent: null, text: 'ABCDEFGHIJ0123456789', timestamp: 1001 }
    ])

    // Launch a live thread + a delegate
    const live = await h.orch.launchThread(
      {
        build: 'tower',
        title: 'Spire work',
        message: 'Start spire',
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        effort: 'medium',
        clientRequestId: 'spire-req'
      },
      caller
    )
    const del = await h.orch.delegateTask(
      { task: 'Check masonry', provider: 'codex', model: 'gpt-5.4' },
      caller
    )

    // listThreads includes delegates by default and can filter them out with includeDelegates: false
    const listNoDelegates = await h.orch.listThreads(
      { build: 'tower', includeDelegates: false },
      caller
    )
    expect(listNoDelegates.threads.map((t) => t.title)).toEqual(['Spire work', 'Old tower draft'])
    const listAll = await h.orch.listThreads({ allBuilds: true, includeDelegates: true }, caller)
    expect(listAll.threads.some((t) => t.threadId === del.threadId && t.isDelegate)).toBe(true)
    const byReq = await h.orch.listThreads({ clientRequestId: 'spire-req' }, caller)
    expect(byReq.threads.map((t) => t.threadId)).toEqual([live.threadId])

    // readThread on stored session: messages vs activity + truncation continuation
    const storedMsgs = await h.orch.readThread(
      { threadId: 'claude:stored-sess-1', view: 'messages', maxCharsPerItem: 10 },
      caller
    )
    expect(storedMsgs.items).toHaveLength(2)
    expect(storedMsgs.items[1]).toMatchObject({
      type: 'assistant_message',
      text: 'ABCDEFGHIJ',
      textTruncated: true,
      nextTextOffset: 10
    })
    const cont = await h.orch.readThread(
      {
        threadId: 'claude:stored-sess-1',
        itemId: storedMsgs.items[1].itemId,
        textOffset: 10,
        maxCharsPerItem: 10
      },
      caller
    )
    expect(cont.items[0]).toMatchObject({ text: '0123456789' })
    expect(cont.items[0].textTruncated).toBeFalsy()

    const storedActivity = await h.orch.readThread(
      { threadId: 'claude:stored-sess-1', view: 'activity', afterPosition: -1, limit: 2 },
      caller
    )
    expect(storedActivity.items).toHaveLength(2)
    expect(storedActivity.hasMore).toBe(true)

    // Steer running live thread
    const steered = await h.orch.sendToThread(
      { threadId: live.threadId, message: 'Use copper roof', delivery: 'steer' },
      caller
    )
    expect(steered.delivery).toBe('steered')
    expect(h.agent.sends.at(-1)?.send.steer).toBeTruthy()

    // Restart running live thread
    const restarted = await h.orch.sendToThread(
      { threadId: live.threadId, message: 'Redo with slate', delivery: 'restart' },
      caller
    )
    expect(restarted.delivery).toBe('restarted')

    // wait_for_thread wakes on pending ask, then completes when idle
    const askWait = h.orch.waitForThread(live.threadId, { timeoutMs: 5000 })
    h.agent.pushAsk(live.threadId, 'ask-1')
    const askRes = await askWait
    expect(askRes).toMatchObject({
      status: 'waiting_for_user',
      timedOut: false,
      pendingAskCount: 1
    })
    h.agent.resolveAsk(live.threadId, 'ask-1')

    const doneWait = h.orch.waitForThread(live.threadId, { timeoutMs: 5000 })
    h.agent.completeTurn(live.threadId, 'Slate spire done.')
    const doneRes = await doneWait
    expect(doneRes).toMatchObject({
      status: 'idle',
      timedOut: false,
      lastReply: 'Slate spire done.'
    })

    // Rejects steering an idle thread
    await expect(
      h.orch.sendToThread({ threadId: live.threadId, message: 'x', delivery: 'steer' }, caller)
    ).rejects.toThrow(/not currently running/i)

    // configure_thread: update model/effort in-place, then switch provider -> pendingHandoff -> switch back restores session
    const updated = await h.orch.configureThread(
      { threadId: live.threadId, model: 'claude-opus-4-6', effort: 'max' },
      caller
    )
    expect(updated).toMatchObject({
      provider: 'claude',
      model: 'claude-opus-4-6',
      effort: 'max'
    })

    const origSession = h.agent.states.get(live.threadId)?.sessionId
    expect(origSession).toBeTruthy()
    const switched = await h.orch.configureThread(
      { threadId: live.threadId, provider: 'codex', model: 'gpt-5.4', effort: 'xhigh' },
      caller
    )
    expect(switched).toMatchObject({
      provider: 'codex',
      model: 'gpt-5.4',
      effort: 'xhigh',
      pendingHandoff: true
    })

    // Switching back before sending cancels the handoff and restores the session
    const reverted = await h.orch.configureThread(
      { threadId: live.threadId, provider: 'claude', model: 'claude-opus-4-6' },
      caller
    )
    expect(reverted.pendingHandoff).toBeUndefined()

    // Switch again to codex and send -> triggers handoff on send
    await h.orch.configureThread(
      { threadId: live.threadId, provider: 'codex', model: 'gpt-5.4', effort: 'high' },
      caller
    )
    await h.orch.sendToThread({ threadId: live.threadId, message: 'Continue in Codex' }, caller)
    expect(h.agent.sends.at(-1)?.send).toMatchObject({
      provider: 'codex',
      model: 'gpt-5.4',
      effort: 'high',
      resume: null,
      handoff: { provider: 'claude', id: origSession }
    })

    // Interrupt running thread and rename live + stored threads
    expect(await h.orch.interruptThread(live.threadId, caller)).toEqual({
      threadId: live.threadId,
      status: 'interrupt_requested'
    })
    expect(await h.orch.interruptThread(live.threadId, caller)).toEqual({
      threadId: live.threadId,
      status: 'no_active_run'
    })

    expect(
      await h.orch.renameThread({ threadId: live.threadId, title: 'Copper & Slate Spire' }, caller)
    ).toEqual({
      threadId: live.threadId,
      title: 'Copper & Slate Spire'
    })
    await h.orch.renameThread(
      { threadId: `${storedRef.provider}:${storedRef.id}`, title: 'Archived Tower' },
      caller
    )
    expect(h.agent.storedSessions.get('tower')![0].title).toBe('Archived Tower')
  })

  it('has valid Codex JSON schemas for every orchestration tool and exposes caller context over MCP HTTP', async () => {
    for (const tool of orchestrationTools) {
      const schema = z.toJSONSchema(z.object(tool.shape))
      expect(schema.type).toBe('object')
    }

    // configure_thread read-only requires no approval; mutating requires approval
    const cfgTool = orchestrationTools.find((t) => t.name === 'configure_thread')!
    expect(typeof cfgTool.requiresApproval).toBe('function')
    const check = cfgTool.requiresApproval as (
      d: McpDeps,
      a: Record<string, unknown>
    ) => Promise<boolean>
    expect(await check(h.deps, {})).toBe(false)
    expect(await check(h.deps, { threadId: 't1' })).toBe(false)
    expect(await check(h.deps, { model: 'gpt-5.4' })).toBe(true)

    // Verify startMcp exposes all orchestration tools and propagates bindChat caller context
    const server = startMcp(h.deps, () => 'Studio guide', 0)
    await new Promise<void>((resolve) => {
      if (server.listening) resolve()
      else server.once('listening', () => resolve())
    })
    const { port } = server.address() as AddressInfo
    const url = `http://127.0.0.1:${port}/mcp`
    try {
      const header = bindChat(
        'chat-key-1',
        async () => ({}),
        () => ({
          ...offState('antigravity'),
          capabilities: CAPABILITIES.antigravity,
          build: 'tree-stump-city',
          model: 'gemini-3-pro',
          mode: 'auto',
          threadId: 'acp-thread-99'
        })
      )
      const callMcp = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            [header.name]: header.value
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
        })
        const raw = await res.text()
        const line = raw.split('\n').find((l) => l.startsWith('data: '))
        return JSON.parse(line ? line.slice(6) : raw)
      }

      const listed = (await callMcp('tools/list', {})) as {
        result: { tools: Array<{ name: string }> }
      }
      const names = listed.result.tools.map((t) => t.name)
      for (const tool of orchestrationTools) {
        expect(names).toContain(tool.mcpName)
      }

      const capsResp = (await callMcp('tools/call', {
        name: 'orchestrator_capabilities',
        arguments: {}
      })) as { result: { content: Array<{ text: string }> } }
      const parsed = JSON.parse(capsResp.result.content[0].text) as {
        parentThreadId: string
        inheritedBuild: string
        inheritedProvider: string
        inheritedModel: string
      }
      expect(parsed).toMatchObject({
        parentThreadId: 'acp-thread-99',
        inheritedBuild: 'tree-stump-city',
        inheritedProvider: 'antigravity',
        inheritedModel: 'gemini-3-pro'
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
