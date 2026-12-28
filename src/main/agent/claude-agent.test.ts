import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it, vi } from 'vitest'
import { SettingsSchema } from '@shared/api'
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'
import { AgentService, diskSkills, type AgentDeps } from './agent'
import { ReviewQueue } from '../workspace/review'

const sdk = vi.hoisted(() => ({
  tools: new Map<string, (args: unknown) => Promise<unknown>>(),
  canUseTool: null as CanUseTool | null,
  env: {} as Record<string, string | undefined>,
  source: undefined as string | undefined, // accountInfo's apiKeySource
  plan: 'pro' as string | undefined,
  options: {} as {
    settings?: unknown
    persistSession?: boolean
    tools?: string[]
    settingSources?: string[]
    allowedTools?: string[]
    hooks?: { PreToolUse: { hooks: ((input: unknown) => Promise<unknown>)[] }[] }
  },
  flags: vi.fn(),
  setModel: vi.fn<(model?: string) => Promise<void>>(async () => undefined),
  models: vi.fn(),
  usage: vi.fn(),
  request: undefined as ReturnType<typeof vi.fn> | undefined, // the SDK's own control request
  close: vi.fn(),
  slowExit: false, // a closed query goes on until its finish()
  queries: [] as { resume?: string; finish: () => void }[],
  messages: [] as unknown[], // yielded before the query waits
  prompt: null as AsyncIterable<{ uuid: string }> | null,
  history: vi.fn(),
  fork: vi.fn(),
  tag: vi.fn(),
  setPermissionMode: vi.fn(),
  interrupt: vi.fn(async (): Promise<unknown> => undefined),
  wake: (): void => {}, // yields what was added to messages since
  fail: (error: Error): void => {
    throw error
  }
}))
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  tool: (
    name: string,
    _desc: string,
    _shape: unknown,
    handler: (args: unknown) => Promise<unknown>
  ) => {
    sdk.tools.set(name, handler)
    return { name }
  },
  createSdkMcpServer: vi.fn(),
  getSessionMessages: sdk.history,
  forkSession: sdk.fork,
  tagSession: sdk.tag,
  query: ({
    prompt,
    options
  }: {
    prompt: AsyncIterable<{ uuid: string }>
    options: {
      canUseTool: CanUseTool
      env: Record<string, string | undefined>
      resume?: string
    } & typeof sdk.options
  }) => {
    sdk.canUseTool = options.canUseTool
    sdk.env = options.env
    sdk.options = options
    sdk.prompt = prompt
    sdk.wake = () => {} // an earlier, closed session must not take this one's messages
    let finish!: () => void
    const exit = new Promise<true>((resolve) => (finish = () => resolve(true)))
    sdk.queries.push({ resume: options.resume, finish })
    return {
      accountInfo: async () => ({
        apiKeySource: sdk.source,
        apiProvider: 'firstParty',
        subscriptionType: sdk.plan
      }),
      async *[Symbol.asyncIterator]() {
        for (;;) {
          yield* sdk.messages.splice(0)
          const woken = new Promise<void>((resolve, reject) => {
            sdk.wake = resolve
            sdk.fail = reject
            if (sdk.messages.length) resolve()
          })
          if (await Promise.race([woken, exit])) return
        }
      },
      getContextUsage: async () => null,
      interrupt: sdk.interrupt,
      close: () => {
        sdk.close()
        if (!sdk.slowExit) finish()
      },
      setPermissionMode: sdk.setPermissionMode,
      setModel: sdk.setModel,
      applyFlagSettings: sdk.flags,
      supportedModels: sdk.models,
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: sdk.usage,
      request: sdk.request
    }
  }
}))
vi.mock('../app/settings', () => ({ pythonEnv: () => ({ ...process.env }) }))
vi.mock('./provider-config', () => ({ claudePrerequisites: () => null }))
vi.mock('./agent-resources', () => ({ agentResources: () => ({ instructions: '', critic: '' }) }))

const turn = {
  provider: 'claude' as const,
  build: 'tower',
  text: 'hi',
  resume: null,
  model: null,
  effort: null
}
const planner = (
  tools: AgentDeps['tools'] = {} as never,
  agentAllow: Record<string, string[]> = {}
): AgentService =>
  new AgentService({
    settings: () => SettingsSchema.parse({ workspace: 'workspace', agentAllow }),
    emit: vi.fn(),
    addRule: vi.fn(),
    tools
  })
it("answers one prompt outside every session, without tools or the user's settings", async () => {
  sdk.messages.push({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: '{"title":"Gate"}'
  })
  await expect(planner().complete('Name it')).resolves.toBe('{"title":"Gate"}')
  expect(sdk.options).toMatchObject({ persistSession: false, tools: [], settingSources: [] })
  sdk.messages.push({ type: 'result', subtype: 'error_during_execution', is_error: true })
  await expect(planner().complete('Name it')).rejects.toThrow('error_during_execution')
})

const callTool = (
  name: string,
  input: Record<string, unknown>,
  toolUseID: string
): ReturnType<CanUseTool> =>
  sdk.canUseTool!(name, input, { toolUseID, signal: new AbortController().signal } as never)

it.each(['interrupt', 'close', 'failure'] as const)(
  'cancels Claude reviews on %s',
  async (action) => {
    const queue = new ReviewQueue(vi.fn())
    const agent = planner({
      show: vi.fn(),
      sheet: vi.fn(),
      status: vi.fn(),
      logRound: vi.fn(),
      versions: async () => ['builds/tower/out/a.litematic'],
      ask: (req, signal) => queue.ask(req, signal),
      build: {} as never
    })
    try {
      await agent.send({ ...turn, text: 'review' })
      const review = sdk.tools.get('request_review')!({
        build: 'tower',
        question: '?',
        variants: ['a']
      })
      await vi.waitFor(() => expect(queue.list()).toHaveLength(1))
      if (action === 'failure') {
        sdk.fail(new Error('provider disconnected'))
        await vi.waitFor(() => expect(agent.state.status).toBe('off'))
      } else await agent[action]()
      expect(queue.list()).toEqual([])
      await expect(review).resolves.toMatchObject({ content: [{ text: 'declined' }] })
      await agent.send({ ...turn, text: 'review' })
      const next = sdk.tools.get('request_review')!({
        build: 'tower',
        question: 'again',
        variants: ['a']
      })
      await vi.waitFor(() => expect(queue.list()).toHaveLength(1))
      queue.answer(queue.list()[0].id!, null)
      await next
    } finally {
      agent.close()
    }
  }
)

const MARKER = {
  type: 'user',
  uuid: 'marker',
  message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] }
}
const aborted = (uuid: string): unknown => ({
  type: 'result',
  subtype: 'error_during_execution',
  is_error: true,
  uuid,
  total_cost_usd: 0,
  usage: {}
})

it('ends a stopped turn as stopped, and reports the same result as an error otherwise', async () => {
  const emit = vi.fn()
  const agent = new AgentService({
    settings: () => SettingsSchema.parse({ workspace: 'workspace' }),
    emit,
    addRule: vi.fn(),
    tools: {} as never
  })
  const events = (): unknown[] =>
    emit.mock.calls.filter(([channel]) => channel === 'agent:msg').map(([, e]) => e)
  try {
    await agent.send(turn)
    await agent.interrupt()
    sdk.messages.push(MARKER, aborted('r1'))
    sdk.wake()
    await vi.waitFor(() => expect(agent.state).toMatchObject({ status: 'idle', error: null }))
    expect(events()).toEqual([
      { type: 'turn-end', id: 'r1:stopped', text: 'Stopped', error: false }
    ])

    // the session stays live, and the stop does not leak into the next turn
    await agent.send(turn)
    sdk.messages.push(aborted('r2'))
    sdk.wake()
    await vi.waitFor(() => expect(agent.state.status).toBe('idle'))
    expect(events().at(-1)).toMatchObject({ id: 'r2', error: true })
  } finally {
    agent.close()
  }
})

it('closes a session that ignores the stop or is still starting', async () => {
  let stopStart = false
  const agent: AgentService = new AgentService({
    settings: () => SettingsSchema.parse({ workspace: 'workspace' }),
    emit: () => {
      if (stopStart && agent.state.status === 'starting') void agent.interrupt()
    },
    addRule: vi.fn(),
    tools: {} as never
  })
  vi.useFakeTimers()
  try {
    await agent.send(turn)
    sdk.interrupt.mockReturnValueOnce(new Promise(() => {}))
    void agent.interrupt()
    vi.advanceTimersByTime(9_999)
    expect(agent.state.status).toBe('running')
    vi.advanceTimersByTime(1)
    expect(agent.state).toMatchObject({ status: 'off', error: null })
  } finally {
    vi.useRealTimers()
  }
  stopStart = true
  await expect(agent.send(turn)).rejects.toThrow('canceled')
  expect(agent.state).toMatchObject({ status: 'off', error: null })
})

it('shows a stop in stored history as a note, not as a user message', async () => {
  sdk.history.mockResolvedValue([
    { uuid: 'u', type: 'user', message: { content: 'Build it' } },
    MARKER
  ])
  await expect(planner().history('source')).resolves.toEqual([
    { type: 'user', id: 'u:0', text: 'Build it', point: 'u' },
    { type: 'turn-end', id: 'marker:stopped', text: 'Stopped', error: false }
  ])
  await expect(planner().rewindPoints('source')).resolves.toHaveLength(1)
})

it('marks in stored history where background work started another turn', async () => {
  const notice = {
    type: 'user',
    message: { content: '<task-notification>done</task-notification>' },
    origin: { kind: 'task-notification' }
  }
  sdk.history.mockResolvedValue([
    { uuid: 'u', type: 'user', message: { content: 'Build it' } },
    { ...notice, uuid: 'read-mid-turn', isQueuedCommand: true },
    { uuid: 'a', type: 'assistant', message: { content: 'Built' } },
    { ...notice, uuid: 'wake' }
  ])
  await expect(planner().history('source')).resolves.toMatchObject([
    { type: 'user', id: 'u:0' },
    { type: 'text', id: 'a:0' },
    { type: 'turn-end', id: 'wake:before', text: 'completed' }
  ])
  await expect(planner().rewindPoints('source')).resolves.toHaveLength(1)
})

it('rewinds to the message immediately before a Claude prompt', async () => {
  sdk.history.mockResolvedValue([
    { uuid: 'first', type: 'user', message: { content: 'First prompt' } },
    { uuid: 'reply', type: 'assistant', message: { content: [] } },
    { uuid: 'later', type: 'user', message: { content: 'Later prompt' } }
  ])
  sdk.fork.mockResolvedValue({ sessionId: 'fork' })
  const agent = planner()
  await expect(agent.rewindPoints('source')).resolves.toEqual([
    { id: 'first', text: 'First prompt' },
    { id: 'later', text: 'Later prompt' }
  ])
  await expect(agent.rewind('source', 'tower', 'first')).resolves.toBeNull()
  await expect(agent.rewind('source', 'tower', 'later')).resolves.toBe('fork')
  expect(sdk.fork).toHaveBeenCalledWith('source', { dir: 'workspace', upToMessageId: 'reply' })
  expect(sdk.tag).toHaveBeenCalledWith('fork', 'tower', { dir: 'workspace' })
})

it('forks through a Claude prompt and its reply (including tool results), and tags history points', async () => {
  sdk.history.mockResolvedValue([
    { uuid: 'u1', type: 'user', message: { content: 'First prompt' } },
    {
      uuid: 'a1',
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }] }
    },
    {
      uuid: 'tr1',
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] }
    },
    { uuid: 'a1-final', type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } },
    { uuid: 'u2', type: 'user', message: { content: 'Second prompt' } },
    { uuid: 'a2', type: 'assistant', message: { content: [{ type: 'text', text: 'Sure' }] } }
  ])
  sdk.fork.mockReset()
  sdk.fork.mockResolvedValue({ sessionId: 'forked' })
  const agent = planner()
  const history = await agent.history('source')
  expect(history.filter((m) => m.type === 'user')).toEqual([
    { type: 'user', id: 'u1:0', text: 'First prompt', point: 'u1' },
    { type: 'user', id: 'u2:0', text: 'Second prompt', point: 'u2' }
  ])
  await expect(agent.fork('source', 'tower', 'u1')).resolves.toBe('forked')
  expect(sdk.fork).toHaveBeenLastCalledWith('source', {
    dir: 'workspace',
    upToMessageId: 'a1-final'
  })
  await expect(agent.fork('source', 'tower', 'u2')).resolves.toBe('forked')
  expect(sdk.fork).toHaveBeenLastCalledWith('source', { dir: 'workspace' })
  await expect(agent.fork('source', 'tower', 'missing')).rejects.toThrow(/no longer/)
})

const STEER = '00000000-0000-4000-8000-000000000001'
const STEER2 = '00000000-0000-4000-8000-000000000002'
/** A running turn, with what the agent emitted about steers and the checkpoints it finished. */
const steering = async (
  tools: AgentDeps['tools'] = {} as never
): Promise<{
  agent: AgentService
  first: string
  seen: unknown[]
  ended: string[]
  notes: string[]
  checkpoint: ReturnType<typeof vi.fn>
  steer: (id: string) => Promise<void>
  feed: (m: Record<string, unknown>) => Promise<void>
  result: (...named: string[]) => Promise<void>
}> => {
  const seen: unknown[] = []
  const ended: string[] = []
  const notes: string[] = []
  const checkpoint = vi.fn(async () => {})
  const agent = new AgentService({
    settings: () => SettingsSchema.parse({ workspace: 'workspace' }),
    emit: (_channel, data) => {
      const m = data as { type?: string; text: string }
      if (m.type === 'steer') seen.push(m)
      if (m.type === 'turn-end') ended.push(m.text)
      if (m.type === 'note') notes.push(m.text)
    },
    addRule: vi.fn(),
    tools,
    checkpoint
  })
  sdk.tag.mockResolvedValue(undefined)
  sdk.messages.push({ type: 'system', subtype: 'init', session_id: 'session' })
  const first = await agent.send(turn)
  await vi.waitFor(() => expect(agent.state.sessionId).toBe('session'))
  const feed = async (m: Record<string, unknown>): Promise<void> => {
    sdk.messages.push(m)
    sdk.wake()
    await new Promise((resolve) => setTimeout(resolve))
  }
  return {
    agent,
    first,
    seen,
    ended,
    notes,
    checkpoint,
    feed,
    steer: (id) => agent.steer({ ...turn, text: 'use spruce', steer: id }),
    result: (...named) =>
      feed({
        type: 'result',
        subtype: 'success',
        usage: {},
        total_cost_usd: 1,
        user_message_uuids: named
      })
  }
}
const lifecycle = (command_uuid: string, state: string): Record<string, unknown> => ({
  type: 'command_lifecycle',
  command_uuid,
  state
})

it('adds a steer to the running turn and reports when Claude reads it', async () => {
  const t = await steering()
  try {
    await t.steer(STEER)
    const sent = sdk.prompt![Symbol.asyncIterator]()
    await sent.next()
    expect((await sent.next()).value).toMatchObject({ uuid: STEER, priority: 'next' })
    await t.feed(lifecycle(STEER, 'queued'))
    expect(t.seen).toEqual([])
    await t.feed(lifecycle(STEER, 'started'))
    expect(t.seen).toEqual([{ type: 'steer', id: STEER, state: 'read' }])
    await t.result(t.first, STEER)
    expect(t.agent.state.status).toBe('idle')
    expect(t.checkpoint.mock.calls).toEqual([['session', t.first, false]])
    await expect(t.steer(STEER2)).rejects.toThrow('No turn is running.')
  } finally {
    t.agent.close()
  }
})

it('keeps running when a turn ends before Claude reads a steer, which becomes the next turn', async () => {
  const t = await steering()
  try {
    await t.steer(STEER)
    await t.steer(STEER2)
    await t.result(t.first)
    expect(t.agent.state.status).toBe('running')
    await t.feed(lifecycle(STEER, 'started'))
    await t.feed(lifecycle(STEER2, 'started'))
    // Claude Code stores both under the second one's id
    await t.feed({ type: 'assistant', message: { content: [] } })
    expect(t.seen).toEqual([
      { type: 'steer', id: STEER, state: 'turn' },
      { type: 'steer', id: STEER2, state: 'turn', point: STEER2 }
    ])
    await t.result(STEER, STEER2)
    expect(t.agent.state.status).toBe('idle')
    expect(t.checkpoint.mock.calls).toEqual([
      ['session', t.first, true],
      ['session', STEER2, false]
    ])
  } finally {
    t.agent.close()
  }
})

it('drops unread steers on Stop and on a refusal, so none runs afterwards', async () => {
  const t = await steering()
  try {
    await t.steer(STEER)
    await t.steer(STEER2)
    await t.feed(lifecycle(STEER, 'refused'))
    expect(t.seen).toEqual([{ type: 'steer', id: STEER, state: 'dropped' }])
    await t.agent.interrupt()
    expect(sdk.interrupt).toHaveBeenLastCalledWith({ cancelQueued: true })
    expect(t.seen.at(-1)).toEqual({ type: 'steer', id: STEER2, state: 'dropped' })
    await t.result(t.first)
    expect(t.agent.state.status).toBe('idle')
  } finally {
    t.agent.close()
  }
})

it('does not send a steer when Stop is pressed while its model is set', async () => {
  const t = await steering()
  let switched = (): void => {}
  sdk.setModel.mockImplementationOnce(() => new Promise<void>((resolve) => (switched = resolve)))
  try {
    const sent = sdk.prompt![Symbol.asyncIterator]()
    await sent.next()
    const steer = t.agent.steer({ ...turn, model: 'opus', steer: STEER })
    await vi.waitFor(() => expect(sdk.setModel).toHaveBeenCalledWith('opus'))
    await t.agent.interrupt()
    switched()
    await expect(steer).rejects.toThrow('No turn is running.')
    // a steer typed after Stop still goes out, as a turn of its own
    await t.steer(STEER2)
    expect((await sent.next()).value).toMatchObject({ uuid: STEER2 })
  } finally {
    t.agent.close()
  }
})

it('lets Claude Code say which steers a Stop still cancels once their turn may have begun', async () => {
  const t = await steering()
  const receipt = (...cancelled: string[]): void =>
    void sdk.interrupt.mockResolvedValueOnce({ still_queued: [], cancelled })
  try {
    // Claude starts the next turn while the ended one's files are still being recorded
    let saved = (): void => {}
    t.checkpoint.mockImplementationOnce(() => new Promise<void>((resolve) => (saved = resolve)))
    await t.steer(STEER)
    await t.feed(session('running'))
    await t.result(t.first)
    await t.feed(lifecycle(STEER, 'started'))
    receipt()
    await t.agent.interrupt()
    expect(t.seen).toEqual([])
    saved()
    await t.feed({
      type: 'result',
      subtype: 'error_during_execution',
      usage: {},
      total_cost_usd: 1
    })
    await t.feed(session('idle'))
    expect(t.seen).toEqual([{ type: 'steer', id: STEER, state: 'turn', point: STEER }])
    expect(t.ended.at(-1)).toBe('Stopped')
    expect(t.agent.state.status).toBe('idle')

    await t.agent.send(turn)
    await t.steer(STEER2)
    await t.result()
    vi.useFakeTimers()
    receipt(STEER2)
    await t.agent.interrupt()
    expect(t.seen.at(-1)).toEqual({ type: 'steer', id: STEER2, state: 'dropped' })
    expect(t.agent.state.status).toBe('idle')
    vi.advanceTimersByTime(20_000)
    expect(t.agent.state.status).toBe('idle') // the Stop is over, so its timeout closes nothing
  } finally {
    vi.useRealTimers()
    t.agent.close()
  }
})

it('applies reasoning and speed to the running turn, and another model with the next message', async () => {
  const t = await steering()
  sdk.flags.mockClear()
  sdk.setModel.mockClear()
  try {
    // Claude Code reports a full id, which is not another model
    await t.feed({ type: 'system', subtype: 'init', session_id: 'session', model: 'claude-x' })
    await Promise.all([
      t.agent.configure(null, 'high', 'fast'),
      t.agent.configure(null, null, 'fast') // picked before the first one was applied
    ])
    expect(sdk.flags.mock.calls).toEqual([
      [{ effortLevel: 'high' }],
      [{ fastMode: true }],
      [{ effortLevel: null }]
    ])
    sdk.flags.mockClear()
    await t.agent.configure('opus', 'max', 'fast')
    expect(sdk.setModel).not.toHaveBeenCalled()
    expect(sdk.flags).not.toHaveBeenCalled()

    const pick = { ...turn, model: 'opus', effort: 'max' as const, speed: 'fast' }
    sdk.setModel.mockRejectedValueOnce(new Error('restricted'))
    await expect(t.agent.steer({ ...pick, steer: STEER })).rejects.toThrow('restricted')
    await t.agent.steer({ ...pick, steer: STEER })
    expect(sdk.setModel.mock.calls).toEqual([['opus'], ['opus']])
    expect(sdk.flags.mock.calls).toEqual([[{ effortLevel: 'max' }]])
    expect(t.agent.state).toMatchObject({ model: 'opus', effort: 'max', speed: 'fast' })
  } finally {
    t.agent.close()
  }
})

const session = (state: string): Record<string, unknown> => ({
  type: 'system',
  subtype: 'session_state_changed',
  state
})
const INIT = { type: 'system', subtype: 'init', session_id: 'session' }

it('keeps running after a turn while its background subagent works, until the turn that reads its report ends', async () => {
  const t = await steering()
  try {
    expect(sdk.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS).toBe('1')
    await t.feed(session('running'))
    await t.result(t.first)
    // the subagent asks for a permission meanwhile
    await t.feed(session('requires_action'))
    await t.feed(session('running'))
    expect(t.agent.state.status).toBe('running')
    expect(t.checkpoint).not.toHaveBeenCalled()

    await t.feed(INIT)
    await t.steer(STEER)
    await t.result() // names no messages, which does not mean the steer was read
    expect(t.seen).toEqual([])
    await t.feed(lifecycle(STEER, 'started'))
    await t.feed({ type: 'assistant', message: { content: [] } })
    await t.result(STEER)
    expect(t.agent.state.status).toBe('running')
    await t.feed(session('idle'))
    expect(t.agent.state.status).toBe('idle')
    // the first one covers the edits of the turn that read the report too
    expect(t.checkpoint.mock.calls).toEqual([
      ['session', t.first, true],
      ['session', STEER, false]
    ])
  } finally {
    t.agent.close()
  }
})

it('is idle while only a background command runs and works again when its end wakes Claude', async () => {
  const queue = new ReviewQueue(vi.fn())
  const t = await steering({
    versions: async () => ['builds/tower/out/a.litematic'],
    ask: (req: Parameters<ReviewQueue['ask']>[0], signal: AbortSignal) => queue.ask(req, signal)
  } as never)
  try {
    await t.feed(session('running'))
    await t.result(t.first)
    await t.feed(session('idle'))
    expect(t.agent.state.status).toBe('idle')

    await t.feed(session('running'))
    await t.feed(INIT)
    expect(t.agent.state.status).toBe('running')
    const review = sdk.tools.get('request_review')!({
      build: 'tower',
      question: '?',
      variants: ['a']
    })
    await vi.waitFor(() => expect(queue.list()).toHaveLength(1))
    queue.answer(queue.list()[0].id!, null)
    await review
    await t.result()
    await t.feed(session('idle'))
    expect(t.agent.state.status).toBe('idle')
  } finally {
    t.agent.close()
  }
})

it('asks for a checkpoint of a steer that a turn Claude started by itself did not read', async () => {
  const t = await steering()
  try {
    await t.feed(session('running'))
    await t.result(t.first)
    await t.feed(session('idle'))
    await t.feed(session('running'))
    await t.feed(INIT)
    await t.steer(STEER)
    await t.result()
    await t.feed(lifecycle(STEER, 'started'))
    await t.feed({ type: 'assistant', message: { content: [] } })
    await t.result(STEER)
    await t.feed(session('idle'))
    expect(t.checkpoint.mock.calls).toEqual([
      ['session', t.first, false],
      ['session', undefined, true],
      ['session', STEER, false]
    ])
  } finally {
    t.agent.close()
  }
})

it.each(['close', 'failure'] as const)(
  'keeps the checkpoint of an ended turn on %s while only its subagents run',
  async (end) => {
    const t = await steering()
    const stop = async (): Promise<void> => {
      if (end === 'close') t.agent.close()
      else sdk.fail(new Error('provider disconnected'))
      await vi.waitFor(() => expect(t.agent.state.status).toBe('off'))
    }
    try {
      await t.feed(session('running'))
      await t.result(t.first)
      expect(t.checkpoint).not.toHaveBeenCalled()
      await stop()
      expect(t.checkpoint.mock.calls).toEqual([['session', t.first]])
    } finally {
      t.agent.close()
    }
    const cut = await steering()
    cut.agent.close()
    expect(cut.checkpoint).not.toHaveBeenCalled() // cut off mid-turn
  }
)

it.each(['close', 'failure'] as const)(
  'knows whether background work is live, and forgets it on %s',
  async (end) => {
    const t = await steering()
    const tasks = (...list: object[]): Record<string, unknown> => ({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: list
    })
    try {
      expect(t.agent.state.background).toBe(false)
      await t.feed(tasks({ task_id: 'build' }, { task_id: 'watch', ambient: true }))
      await t.result(t.first)
      expect(t.agent.state.status).toBe('idle')
      expect(t.agent.state.background).toBe(true)
      await t.feed(tasks({ task_id: 'watch', ambient: true }))
      expect(t.agent.state.background).toBe(false)

      await t.feed(tasks({ task_id: 'build' }))
      expect(t.agent.state.background).toBe(true)
      const notes = (): string[] => t.notes.filter((n) => n.startsWith('Background work was ended'))
      if (end === 'close') t.agent.close()
      else sdk.fail(new Error('provider disconnected'))
      await vi.waitFor(() => expect(t.agent.state.status).toBe('off'))
      expect(t.agent.state.background).toBe(false)
      t.agent.close() // nothing left to end
      expect(notes()).toHaveLength(end === 'close' ? 1 : 0)
    } finally {
      t.agent.close()
    }
  }
)

it('stops background subagents, which end without a result', async () => {
  const t = await steering()
  try {
    await t.feed(session('running'))
    await t.result(t.first)
    await t.agent.interrupt()
    expect(t.agent.state.status).toBe('running')
    await t.feed(session('idle'))
    expect(t.agent.state.status).toBe('idle')
    expect(t.ended.at(-1)).toBe('Stopped')
    expect(t.checkpoint.mock.calls).toEqual([['session', t.first, false]])
  } finally {
    t.agent.close()
  }
})

it('starts a turn of its own for a message sent while only background subagents run', async () => {
  const t = await steering()
  try {
    await t.feed(session('running'))
    await t.result(t.first)
    await t.steer(STEER)
    expect(t.checkpoint.mock.calls).toEqual([['session', t.first, true]])
    await t.feed(lifecycle(STEER, 'started'))
    await t.feed(INIT)
    await t.feed({ type: 'assistant', message: { content: [] } })
    expect(t.seen).toEqual([{ type: 'steer', id: STEER, state: 'turn', point: STEER }])
    await t.result(STEER)
    await t.feed(session('idle'))
    expect(t.agent.state.status).toBe('idle')
    expect(t.checkpoint.mock.calls.at(-1)).toEqual(['session', STEER, false])
  } finally {
    t.agent.close()
  }
})

it('keeps a stored steer inside its turn', async () => {
  sdk.history.mockResolvedValue([
    { uuid: 'u1', type: 'user', message: { content: 'First prompt' } },
    { uuid: 's1', type: 'user', isQueuedCommand: true, message: { content: 'Use spruce' } },
    { uuid: 'a1', type: 'assistant', message: { content: [] } }
  ])
  const agent = planner()
  expect((await agent.history('source')).filter((m) => m.type === 'user')).toEqual([
    { type: 'user', id: 'u1:0', text: 'First prompt', point: 'u1' },
    { type: 'user', id: 's1:0', text: 'Use spruce', steer: true }
  ])
  await expect(agent.rewindPoints('source')).resolves.toEqual([{ id: 'u1', text: 'First prompt' }])
  await expect(agent.rewind('source', 'tower', 's1')).rejects.toThrow(/no longer/)
})

it('tags a new session before its first turn ends, so a crash cannot hide the thread', async () => {
  const agent = planner()
  sdk.tag.mockReset()
  sdk.tag.mockRejectedValueOnce(new Error('Session not found')).mockResolvedValue(undefined)
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const reply = { type: 'assistant', message: { content: [{ type: 'text', text: 'Reading' }] } }
  sdk.messages.push({ type: 'system', subtype: 'init', session_id: 'new' }, reply, reply)
  try {
    await agent.send(turn)
    await vi.waitFor(() => expect(sdk.messages).toEqual([]))
    await vi.waitFor(() => expect(sdk.tag).toHaveBeenCalledTimes(2)) // the failed one is retried once
    expect(sdk.tag).toHaveBeenLastCalledWith('new', 'tower', { dir: 'workspace' })
    expect(agent.state.status).toBe('running')
  } finally {
    logged.mockRestore()
    agent.close()
  }
})

it('tags the session again before each turn end, which a long transcript needs to stay listed', async () => {
  const t = await steering()
  sdk.tag.mockClear()
  let listed = -1
  sdk.tag.mockImplementation(async () => void (listed = t.ended.length))
  try {
    await t.feed({ type: 'assistant', message: { content: [] } })
    expect(sdk.tag).not.toHaveBeenCalled()
    await t.result(t.first)
    expect(sdk.tag.mock.calls).toEqual([['session', 'tower', { dir: 'workspace' }]])
    expect([listed, t.ended.length]).toEqual([0, 1])
  } finally {
    sdk.tag.mockReset().mockResolvedValue(undefined)
    t.agent.close()
  }
})

it('runs only on the account signed in to Claude Code', async () => {
  const agent = planner()
  const ambient = {
    ANTHROPIC_API_KEY: 'ambient',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:1/proxy',
    CLAUDE_CODE_OAUTH_TOKEN: 'ambient'
  }
  const refused = { status: 'off', error: expect.stringMatching(/different billing source/) }
  try {
    for (const [name, value] of Object.entries(ambient)) vi.stubEnv(name, value)
    await agent.send(turn)
    for (const name of Object.keys(ambient)) expect(sdk.env[name]).toBeUndefined()
    agent.close()

    sdk.source = 'ANTHROPIC_API_KEY'
    await expect(agent.send(turn)).rejects.toThrow(/different billing source/)
    expect(agent.state).toMatchObject(refused)

    sdk.source = undefined
    sdk.plan = undefined
    await expect(agent.send(turn)).rejects.toThrow(/Sign in to Claude Code/)

    // the session itself reports a key after the account check passed
    sdk.plan = 'pro'
    sdk.messages.push({
      type: 'system',
      subtype: 'init',
      apiKeySource: 'ANTHROPIC_API_KEY',
      session_id: 's'
    })
    await agent.send(turn)
    await vi.waitFor(() => expect(agent.state).toMatchObject(refused))
  } finally {
    sdk.source = undefined
    sdk.plan = 'pro'
    vi.unstubAllEnvs()
    agent.close()
  }
})

it('starts in the picked speed and changes it in the live session', async () => {
  const agent = planner()
  try {
    await agent.send({ ...turn, speed: 'fast' })
    expect(sdk.options.settings).toMatchObject({ fastMode: true })
    expect(agent.state.speed).toBe('fast')
    sdk.flags.mockClear()
    await agent.configure(null, null, null)
    expect(sdk.flags.mock.calls).toEqual([[{ fastMode: false }]])
    expect(agent.state.speed).toBeNull()
  } finally {
    agent.close()
  }
})

it('reads plan limits without a session and passes a failure on', async () => {
  sdk.close.mockClear()
  sdk.usage.mockResolvedValueOnce({
    subscription_type: 'max',
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 45.6, resets_at: '2026-12-25T12:00:00Z' },
      seven_day: { utilization: 78, resets_at: null },
      seven_day_opus: null,
      seven_day_sonnet: { utilization: null, resets_at: null },
      model_scoped: [{ display_name: 'Fable', utilization: 12, resets_at: 'soon' }]
    }
  })
  const agent = planner()
  await expect(agent.limits()).resolves.toEqual({
    plan: 'Max',
    limits: [
      { name: '5-hour limit', used: 46, resetsAt: Date.UTC(2026, 11, 25, 12) },
      { name: 'Weekly limit', used: 78, resetsAt: null },
      { name: 'Weekly limit, Fable', used: 12, resetsAt: null }
    ]
  })
  expect(sdk.options).toMatchObject({ persistSession: false })
  expect(sdk.close).toHaveBeenCalledOnce()
  sdk.usage.mockResolvedValueOnce({ subscription_type: null, rate_limits: null })
  await expect(agent.limits()).resolves.toEqual({ plan: null, limits: [] })
  // how Claude Code answers when it is offline or gets a 429
  sdk.usage.mockResolvedValueOnce({
    subscription_type: 'max',
    rate_limits_available: true,
    rate_limits: null
  })
  await expect(agent.limits()).rejects.toThrow('Claude didn’t answer')
  sdk.usage.mockRejectedValueOnce(new Error('unknown request'))
  await expect(agent.limits()).rejects.toThrow('unknown request')

  // detached, so a message or Stop sent to a live chat meanwhile does not wait for it
  sdk.request = vi.fn(async () => ({ response: { subscription_type: 'pro', rate_limits: null } }))
  try {
    await expect(agent.limits()).resolves.toEqual({ plan: 'Pro', limits: [] })
    expect(sdk.request).toHaveBeenCalledWith({
      subtype: 'get_usage',
      skip_behaviors: true,
      detached: true
    })
  } finally {
    sdk.request = undefined
  }
})

it('asks Claude Code for its models without a session, and falls back when it cannot', async () => {
  sdk.close.mockClear()
  sdk.models.mockResolvedValueOnce([
    { value: 'default', displayName: 'Default' },
    {
      value: 'fable',
      displayName: 'Fable 5.2',
      supportsEffort: true,
      supportedEffortLevels: ['low', 'high'],
      supportsFastMode: true
    },
    { value: 'haiku', displayName: 'Haiku 4.5' }
  ])
  const agent = planner()
  await expect(agent.models()).resolves.toEqual([
    {
      value: 'fable',
      name: 'Fable 5.2',
      efforts: ['low', 'high'],
      speeds: [expect.objectContaining({ value: 'fast' })]
    },
    { value: 'haiku', name: 'Haiku 4.5', efforts: [] }
  ])
  expect(sdk.options).toMatchObject({ persistSession: false })
  expect(sdk.close).toHaveBeenCalledOnce()
  sdk.models.mockRejectedValueOnce(new Error('not signed in'))
  expect((await agent.models()).map((m) => m.value)).toEqual(['opus', 'sonnet', 'haiku'])
})

it.each([
  { decision: 'allow' as const, mode: 'default', cli: 'default' },
  {
    decision: 'allow' as const,
    next: 'auto' as const,
    mode: 'auto',
    cli: 'default',
    editedPlan: '1. User edited plan'
  },
  { decision: 'deny' as const, next: 'auto' as const, mode: 'plan', expectedMsg: /keep planning/ },
  {
    decision: 'deny' as const,
    mode: 'plan',
    feedback: 'Make walls 20 tall.',
    expectedMsg: 'Make walls 20 tall.'
  }
])('ExitPlanMode $decision transitions to $mode', async (c) => {
  const agent = planner()
  try {
    await agent.send({ ...turn, mode: 'plan' })
    expect(agent.state.mode).toBe('plan')
    const result = callTool('ExitPlanMode', { plan: '1. walls' }, 'exit')
    await vi.waitFor(() => expect(agent.pending()).toHaveLength(1))
    expect(agent.pending()[0].rule).toBeNull()
    agent.permit({
      id: 'exit',
      decision: c.decision,
      mode: c.next,
      feedback: c.feedback,
      editedPlan: c.editedPlan
    })
    expect(await result).toMatchObject(
      c.decision === 'allow'
        ? {
            behavior: 'allow',
            ...(c.editedPlan ? { updatedInput: { plan: c.editedPlan } } : {}),
            updatedPermissions: [{ type: 'setMode', mode: c.cli }]
          }
        : {
            behavior: 'deny',
            message:
              typeof c.expectedMsg === 'string'
                ? c.expectedMsg
                : expect.stringMatching(c.expectedMsg!)
          }
    )
    expect(agent.state.mode).toBe(c.mode)
  } finally {
    agent.close()
  }
})

it('tracks self-entered plan mode so switching back to Auto updates the CLI mode', async () => {
  const agent = planner()
  sdk.setPermissionMode.mockClear()
  try {
    await agent.send({ ...turn, mode: 'auto' })
    expect(agent.state.mode).toBe('auto')
    expect(await callTool('EnterPlanMode', {}, 'enter')).toMatchObject({ behavior: 'allow' })
    expect(agent.state.mode).toBe('plan')
    await agent.send({ ...turn, mode: 'auto' })
    expect(sdk.setPermissionMode).toHaveBeenCalledWith('default')
    expect(agent.state.mode).toBe('auto')
    agent.close()

    sdk.setPermissionMode.mockClear()
    sdk.messages.push({ type: 'system', subtype: 'status', status: null, permissionMode: 'plan' })
    await agent.send({ ...turn, mode: 'auto' })
    await vi.waitFor(() => expect(agent.state.mode).toBe('plan'))
    await agent.setMode('auto')
    expect(sdk.setPermissionMode).toHaveBeenCalledWith('default')
    expect(agent.state.mode).toBe('auto')
  } finally {
    agent.close()
  }
})

it('lists skills from SKILL.md frontmatter, the workspace before the user', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-skills-'))
  const skill = (dir: string, md: string): void => {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, dir, 'SKILL.md'), md)
  }
  skill('ws/.claude/skills/roof', '---\nname: roof\ndescription: "Pitched roofs"\n---\nbody')
  skill('home/.claude/skills/roof', '---\nname: roof\ndescription: shadowed\n---\n')
  skill(
    'home/.claude/skills/wall',
    '---\ndescription: >\n  Long\n  walls\nargument-hint: <block>\n---\n'
  )
  mkdirSync(join(root, 'home/.claude/skills/empty'))
  expect(diskSkills(join(root, 'ws'), join(root, 'home'))).toEqual([
    { name: 'roof', description: 'Pitched roofs', hint: '' },
    { name: 'wall', description: 'Long walls', hint: '<block>' }
  ])
  expect(diskSkills(join(root, 'none'), join(root, 'none'))).toEqual([])
})

it.each([
  ['auto', 'allows'],
  ['acceptEdits', 'allows'],
  ['default', 'asks for']
] as const)('%s %s a guarded Bash call', async (mode, verb) => {
  const agent = planner()
  try {
    await agent.send({ ...turn, mode })
    const result = callTool('Bash', { command: 'git push' }, 'push')
    if (verb === 'allows') expect(await result).toMatchObject({ behavior: 'allow' })
    else {
      await vi.waitFor(() => expect(agent.pending()).toHaveLength(1))
      expect(agent.pending()[0].guard).toBeTruthy()
      agent.permit({ id: 'push', decision: 'deny' })
      expect(await result).toMatchObject({ behavior: 'deny' })
    }
  } finally {
    agent.close()
  }
})

const OUTSIDE = '\\\\nas\\share\\a.png'
const WEB = 'https://example.com/a.png?q=1'
it.each([
  ['default', 'add_ref', { image: WEB }, true],
  ['acceptEdits', 'add_ref', { image: WEB }, true],
  ['plan', 'add_ref', { image: WEB }, true],
  ['auto', 'add_ref', { image: WEB }, false],
  ['default', 'add_ref', { image: OUTSIDE }, true],
  ['acceptEdits', 'add_ref', { image: OUTSIDE }, true],
  ['plan', 'add_ref', { image: OUTSIDE }, true],
  ['auto', 'add_ref', { image: OUTSIDE }, true],
  ['auto', 'add_ref', { image: '../a.png' }, true],
  ['default', 'write_brief', { brief: 'x' }, true],
  ['plan', 'write_brief', { brief: 'x' }, true],
  ['acceptEdits', 'write_brief', { brief: 'x' }, false],
  ['auto', 'write_brief', { brief: 'x' }, false],
  ['default', 'write_brief', { brief: 'x', build: 'new' }, false],
  ['plan', 'write_brief', { brief: 'x', build: 'new' }, false]
] as const)('%s: %s %j asks: %s', async (mode, name, args, asks) => {
  const readDesign = async (build: string): Promise<string> =>
    build === 'tower' ? '## 1. Brief (2026-09-01)\n\nA tower.\n' : ''
  const agent = planner({ build: { design: { readDesign } } } as never)
  const tool = `mcp__studio__${name}`
  const input = { build: 'tower', ...args }
  try {
    await agent.send({ ...turn, mode })
    // the CLI has to come to canUseTool: not pre-allowed, or sent there by the hook
    const hooked = await sdk.options.hooks!.PreToolUse[0].hooks[0]({
      hook_event_name: 'PreToolUse',
      tool_name: tool,
      tool_input: input
    })
    if (name === 'add_ref')
      expect(hooked).toMatchObject({ hookSpecificOutput: { permissionDecision: 'ask' } })
    else expect(sdk.options.allowedTools).not.toContain(tool)
    const result = callTool(tool, input, 'call')
    if (asks) {
      await vi.waitFor(() => expect(agent.pending()).toHaveLength(1))
      expect(agent.pending()[0]).toMatchObject({
        input,
        rule: name === 'write_brief' ? tool : null,
        guard:
          name === 'write_brief'
            ? null
            : expect.stringContaining(args.image === WEB ? WEB : 'outside the workspace')
      })
      agent.permit({ id: 'call', decision: 'deny' })
    }
    expect(await result).toMatchObject({ behavior: asks ? 'deny' : 'allow' })
  } finally {
    agent.close()
  }
})

it.each(['save_location', 'remove_ref'])('keeps Always for %s to its own build', async (name) => {
  const tool = `mcp__studio__${name}`
  const agent = planner(undefined, { tower: [tool] })
  const call = (build: string): ReturnType<CanUseTool> => callTool(tool, { build }, build)
  try {
    await agent.send(turn)
    expect(await call('tower')).toMatchObject({ behavior: 'allow' })
    const other = call('castle')
    await vi.waitFor(() => expect(agent.pending()).toHaveLength(1))
    expect(agent.pending()[0].rule).toBeNull() // it would be stored for tower
    agent.permit({ id: 'castle', decision: 'deny' })
    expect(await other).toMatchObject({ behavior: 'deny' })
  } finally {
    agent.close()
  }
})

it('waits for the chat quiz even in Auto and ends an outstanding quiz on Stop', async () => {
  const agent = planner()
  try {
    await agent.send({ ...turn, mode: 'auto' })
    expect(sdk.options).toMatchObject({
      systemPrompt: { append: expect.stringContaining('mcp__studio__ask_questions') },
      allowedTools: expect.arrayContaining(['mcp__studio__ask_questions'])
    })
    const ask = sdk.tools.get('ask_questions')!
    const input = {
      questions: [
        { question: 'Which mode?', options: ['Survival', 'Creative'] },
        { question: 'Reference link?' }
      ]
    }
    const result = ask(input)
    const [quiz] = agent.pending()
    expect(quiz).toMatchObject({
      kind: 'question',
      build: 'tower',
      questions: [{ allowOther: true }, { options: [] }]
    })
    agent.permit({ id: quiz.id, decision: 'allow', answers: { 0: ['Survival'] } })
    await expect(result).resolves.toMatchObject({
      content: [{ text: expect.stringContaining('Survival') }]
    })
    const stopped = expect(ask(input)).rejects.toMatchObject({ name: 'AbortError' })
    await agent.interrupt()
    await stopped
    expect(agent.pending()).toEqual([])
  } finally {
    agent.close()
  }
})

it('handles AskUserQuestion interactively even in auto mode, returning answers and annotations', async () => {
  const agent = planner()
  try {
    await agent.send({ ...turn, mode: 'auto' })
    const input = {
      questions: [
        {
          header: 'Palette',
          question: 'Which stone?',
          multiSelect: false,
          options: [
            { label: 'Deepslate', description: 'Dark', preview: 'deepslate_bricks' },
            { label: 'Stone', description: 'Light' }
          ]
        },
        {
          header: 'Details',
          question: 'Which details?',
          multiSelect: true,
          options: [
            { label: 'Lanterns', description: 'Warm glow' },
            { label: 'Banners', description: 'Flags' }
          ]
        }
      ]
    }
    const pending = callTool('AskUserQuestion', input, 'ask-1')
    await vi.waitFor(() => expect(agent.pending()).toHaveLength(1))
    expect(agent.pending()[0]).toMatchObject({
      kind: 'question',
      rule: null,
      questions: [
        expect.objectContaining({ id: 'Which stone?', header: 'Palette', allowOther: true }),
        expect.objectContaining({ id: 'Which details?', multiSelect: true })
      ]
    })
    agent.permit({
      id: 'ask-1',
      decision: 'allow',
      answers: { 'Which stone?': ['Deepslate'], 'Which details?': ['Lanterns', 'Banners'] },
      annotations: { 'Which stone?': { preview: 'deepslate_bricks' } }
    })
    expect(await pending).toEqual({
      behavior: 'allow',
      updatedInput: {
        ...input,
        answers: { 'Which stone?': 'Deepslate', 'Which details?': 'Lanterns, Banners' },
        annotations: { 'Which stone?': { preview: 'deepslate_bricks' } }
      }
    })
    const skipped = callTool('AskUserQuestion', input, 'ask-2')
    await vi.waitFor(() => expect(agent.pending()).toHaveLength(1))
    agent.permit({ id: 'ask-2', decision: 'deny' })
    expect(await skipped).toMatchObject({
      behavior: 'deny',
      message: expect.stringMatching(/skipped these questions/)
    })
  } finally {
    agent.close()
  }
})

/** Two agents on session `id`: the first closed while its Claude Code is still exiting, the second resuming it. */
async function resumeWhileExiting(id: string): Promise<{
  next: AgentService
  resuming: Promise<string>
  finish(): void
}> {
  sdk.queries.length = 0
  sdk.slowExit = true
  const resume = { provider: 'claude' as const, id }
  const first = planner()
  await first.send({ ...turn, resume })
  first.close()
  sdk.slowExit = false
  const next = planner()
  const resuming = next.send({ ...turn, resume })
  resuming.catch(() => undefined)
  await vi.waitFor(() => expect(next.state).toMatchObject({ status: 'starting', sessionId: id }))
  expect(sdk.queries).toHaveLength(1)
  return { next, resuming, finish: sdk.queries[0].finish }
}

it('resumes a session only after its earlier Claude Code exited, and others at once', async () => {
  const { next, resuming, finish } = await resumeWhileExiting('exiting')
  const other = planner()
  try {
    await expect(next.send(turn)).rejects.toThrow(/finish starting/)
    await other.send({ ...turn, resume: { provider: 'claude', id: 'other' } })
    expect(sdk.queries.map((q) => q.resume)).toEqual(['exiting', 'other'])
    finish()
    await resuming
    expect(sdk.queries.map((q) => q.resume)).toEqual(['exiting', 'other', 'exiting'])
    expect(next.state.status).toBe('running')
  } finally {
    next.close()
    other.close()
  }
})

it('does not wait for ever for a Claude Code that hangs', async () => {
  vi.useFakeTimers()
  const { next, resuming, finish } = await resumeWhileExiting('hung')
  try {
    await vi.advanceTimersByTimeAsync(9_000)
    expect(sdk.queries).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    await resuming
    expect(sdk.queries).toHaveLength(2)
  } finally {
    finish()
    next.close()
    vi.useRealTimers()
  }
})

it.each(['close', 'interrupt'] as const)('stops waiting for that exit on %s', async (action) => {
  const { next, resuming, finish } = await resumeWhileExiting(`cancelled-${action}`)
  await next[action]()
  await expect(resuming).rejects.toThrow(/canceled/)
  expect(next.state.status).toBe('off')
  finish()
  await Promise.resolve()
  expect(sdk.queries).toHaveLength(1)
})
