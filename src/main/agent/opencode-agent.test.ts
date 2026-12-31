import { mkdirSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  SettingsSchema,
  type AgentMode,
  type AgentMsg,
  type AgentSend,
  type PermissionAsk
} from '@shared/api'
import type { AgentDeps } from './agent'
import { OpenCodeAgent } from './opencode-agent'
import type { OpenCodeApi, OpenCodeEvent } from './opencode-api'
import type { OpenCodeHost } from './opencode-server'

vi.mock('../app/settings', () => ({ pythonEnv: () => ({}) }))
vi.mock('./agent-resources', () => ({ agentResources: () => ({ instructions: 'Build rules' }) }))

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

const message = (text: string, more: Partial<AgentSend> = {}): AgentSend => ({
  provider: 'opencode',
  build: 'tower',
  text,
  resume: null,
  model: 'p/m',
  effort: null,
  ...more
})
const call = (name: string, input: object): OpenCodeEvent => ({
  type: 'msg',
  msg: { type: 'tool', id: 'c1', name, input: input as Record<string, unknown>, parent: null }
})
const ask = (action: string, id = 'a1'): OpenCodeEvent => ({
  type: 'ask',
  id,
  action,
  resources: ['*'],
  call: 'c1'
})
const done: OpenCodeEvent = { type: 'end', outcome: 'done' }

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- its mocks are the type
function setup() {
  root = mkdtempSync(join(tmpdir(), 'studio opencode '))
  mkdirSync(join(root, 'builds', 'tower'), { recursive: true })
  const settings = SettingsSchema.parse({ workspace: root, provider: 'opencode' })
  const closed = new AbortController()
  const wire: { on: (e: OpenCodeEvent) => void } = { on: () => undefined }
  const nothing = async (): Promise<void> => undefined
  const api = {
    major: 1 as const,
    closed: closed.signal,
    listen: vi.fn((_: string, on: (e: OpenCodeEvent) => void) => {
      wire.on = on
      return () => undefined
    }),
    models: vi.fn(async () => [
      { value: 'p/m', name: 'M', isDefault: true, efforts: [], context: 1000 }
    ]),
    create: vi.fn(async () => 's1'),
    setRules: vi.fn(nothing),
    remove: vi.fn(nothing),
    fork: vi.fn(async () => 's2'),
    history: vi.fn(async (): Promise<AgentMsg[]> => []),
    prompt: vi.fn(async (_: string, p: { id: string }) => p.id),
    command: vi.fn(async () => 'command-1'),
    compact: vi.fn(nothing),
    interrupt: vi.fn(nothing),
    unsend: vi.fn(nothing),
    permit: vi.fn(nothing),
    answer: vi.fn(nothing),
    commands: vi.fn(async () => [{ name: 'roof', description: '', hint: '' }]),
    connectStudio: vi.fn(nothing),
    mcp: vi.fn(async () => [])
  }
  const release = vi.fn()
  const host = {
    use: vi.fn(async () => ({ api: api as Partial<OpenCodeApi> as OpenCodeApi, release }))
  } as Partial<OpenCodeHost> as OpenCodeHost
  const msgs: AgentMsg[] = []
  const asks: PermissionAsk[] = []
  const addRule = vi.fn()
  const checkpoint = vi.fn(nothing)
  const agent = new OpenCodeAgent(
    {
      settings: () => settings,
      addRule,
      checkpoint,
      emit: (channel: string, payload: unknown) => {
        if (channel === 'agent:msg') msgs.push(payload as AgentMsg)
        if (channel === 'agent:ask' && (payload as PermissionAsk).kind)
          asks.push(payload as PermissionAsk)
      }
    } as Partial<AgentDeps> as AgentDeps,
    join(root, 'home'),
    host
  )
  const send = (text: string, mode: AgentMode = 'default'): Promise<string | undefined> =>
    agent.send(message(text, { mode }))
  const finish = async (e: OpenCodeEvent = done): Promise<void> => {
    wire.on(e)
    await vi.waitFor(() => expect(agent.state.status).toBe('idle'))
  }
  const ends = (): unknown[] => msgs.filter((m) => m.type === 'turn-end')
  return { agent, api, wire, msgs, asks, addRule, checkpoint, release, closed, send, finish, ends }
}

it('runs turns in one session: rules follow the mode, usage adds up, each turn is a checkpoint', async () => {
  const { agent, api, wire, send, finish, checkpoint, ends } = setup()
  const first = await send('hi')
  expect(api.prompt).toHaveBeenCalledWith(
    's1',
    expect.objectContaining({
      id: first,
      text: 'hi',
      model: 'p/m',
      agent: 'build',
      system: expect.stringContaining('Build rules')
    })
  )
  await expect(send('again')).rejects.toThrow(/still working/)
  const tokens = { input: 90, output: 10, reasoning: 0, cache: { read: 0, write: 0 } }
  wire.on({ type: 'step', tokens, cost: 0.5, model: 'p/m' })
  wire.on({ type: 'step', tokens, cost: 0.5, model: 'p/m' })
  expect(agent.state).toMatchObject({
    usage: { input: 180, output: 20 },
    context: { tokens: 100, max: 1000 },
    cost: 1
  })
  await finish()
  const id = agent.state.sessionId!
  expect(checkpoint).toHaveBeenCalledWith(id, first)
  expect(ends()).toEqual([{ type: 'turn-end', id: first, text: 'completed', error: false }])

  await send('plan it', 'plan')
  expect(api.create).toHaveBeenCalledOnce()
  expect(api.setRules).toHaveBeenCalledOnce()
  expect(api.prompt).toHaveBeenLastCalledWith('s1', expect.objectContaining({ agent: 'plan' }))
  await finish({ type: 'end', outcome: 'failed', error: 'no credit' })
  expect(agent.state.error).toBe('no credit')
  expect(await agent.sessions('tower')).toMatchObject([{ id, title: 'hi', tag: 'tower' }])
  expect(await agent.sessions('barn')).toEqual([])
  await expect(
    agent.send(message('x', { build: 'barn', resume: { provider: 'opencode', id } }))
  ).rejects.toThrow(/belongs to another/)
})

it('starts commands and compaction by their own calls', async () => {
  const { api, send, finish, ends } = setup()
  expect(await send('/roof steep one')).toBe('command-1')
  const prompt = expect.objectContaining({ model: 'p/m' })
  const failed = expect.any(Function)
  expect(api.command).toHaveBeenCalledWith('s1', 'roof', 'steep one', prompt, failed)
  await finish()
  expect(ends()).toMatchObject([{ id: 'command-1' }])
  await send('/unknown thing')
  expect(api.prompt).toHaveBeenCalledOnce()
  await finish()
  expect(await send('/compact')).toBeUndefined()
  expect(api.compact).toHaveBeenCalledOnce()
})

it('shows an ask with its call even when the call is reported later, and remembers a rule', async () => {
  const { agent, api, wire, asks, addRule, send } = setup()
  await send('hi')
  wire.on(ask('bash'))
  setTimeout(() => wire.on(call('Bash', { command: 'npm test' })), 30)
  await vi.waitFor(() => expect(asks).toHaveLength(1))
  expect(asks[0]).toMatchObject({ tool: 'Bash', input: { command: 'npm test' }, guard: null })
  agent.permit({ id: 'a1', decision: 'always' })
  await vi.waitFor(() => expect(api.permit).toHaveBeenCalledWith('s1', 'a1', null))
  expect(addRule).toHaveBeenCalledWith('tower', asks[0].rule)

  wire.on(ask('bash', 'a2'))
  await vi.waitFor(() => expect(asks).toHaveLength(2))
  agent.permit({ id: 'a2', decision: 'deny' })
  await vi.waitFor(() =>
    expect(api.permit).toHaveBeenCalledWith('s1', 'a2', expect.stringMatching(/denied/))
  )
})

it('asks once for a call that leaves the workspace, and never offers a rule for it', async () => {
  const { agent, api, wire, asks, send } = setup()
  await send('hi')
  wire.on(call('Write', { file_path: join(root, '..', 'x.txt'), content: '' }))
  wire.on(ask('external_directory'))
  await vi.waitFor(() => expect(asks).toHaveLength(1))
  expect(asks[0]).toMatchObject({ guard: 'outside the workspace', rule: null })
  agent.permit({ id: 'a1', decision: 'allow' })
  await vi.waitFor(() => expect(api.permit).toHaveBeenCalledTimes(1))
  wire.on(ask('edit', 'a2'))
  await vi.waitFor(() => expect(api.permit).toHaveBeenLastCalledWith('s1', 'a2', null))
  expect(asks).toHaveLength(1)
})

it('in auto mode asks only for a reference from outside the workspace', async () => {
  const { api, wire, asks, send } = setup()
  await send('hi', 'auto')
  wire.on(call('mcp__studio__add_ref', { build: 'tower', image: 'https://e.com/a.png' }))
  wire.on(ask('studio_add_ref'))
  await vi.waitFor(() => expect(api.permit).toHaveBeenCalledWith('s1', 'a1', null))
  wire.on(call('mcp__studio__add_ref', { build: 'tower', image: 'C:/Windows/x.png' }))
  wire.on(ask('studio_add_ref', 'a2'))
  await vi.waitFor(() => expect(asks).toHaveLength(1))
  expect(api.permit).toHaveBeenCalledOnce()
})

it('reports a steer as read, or drops it when the turn ends first', async () => {
  const { agent, api, wire, msgs, send, finish } = setup()
  const turn = (await send('hi'))!
  wire.on({ type: 'read', id: turn })
  await agent.steer({ ...message('use spruce'), steer: 'one' })
  const id = api.prompt.mock.calls[1][1].id
  expect(id > turn).toBe(true)
  wire.on({ type: 'read', id })
  await agent.steer({ ...message('and stone'), steer: 'two' })
  await expect(agent.steer({ ...message('/roof'), steer: 'three' })).rejects.toThrow(/new turn/)
  await finish()
  expect(api.unsend).toHaveBeenCalledExactlyOnceWith('s1', api.prompt.mock.calls[2][1].id)
  expect(msgs.filter((m) => m.type === 'steer')).toEqual([
    { type: 'steer', id: 'one', state: 'read' },
    { type: 'steer', id: 'two', state: 'dropped' }
  ])
})

it('follows the turn OpenCode starts for a steer it had already taken', async () => {
  const { agent, api, wire, msgs, send, ends } = setup()
  const first = await send('hi')
  await agent.steer({ ...message('late'), steer: 'one' })
  api.unsend.mockRejectedValueOnce(new Error('already read'))
  wire.on(done)
  wire.on({ type: 'start' })
  await vi.waitFor(() => expect(ends()).toHaveLength(1))
  expect(agent.state.status).toBe('running')
  const { id } = api.prompt.mock.calls[1][1]
  wire.on({ type: 'read', id })
  expect(msgs).toContainEqual({ type: 'steer', id: 'one', state: 'turn', point: id })
  wire.on(done)
  await vi.waitFor(() => expect(ends()).toHaveLength(2))
  expect(ends()).toMatchObject([{ id: first }, { id }])
})

it('says Stopped after a stop however OpenCode reports it, and withdraws the open ask', async () => {
  const { agent, api, wire, asks, send, finish, ends } = setup()
  await send('hi')
  wire.on(call('Bash', { command: 'x' }))
  wire.on(ask('bash'))
  await vi.waitFor(() => expect(asks).toHaveLength(1))
  await agent.interrupt()
  expect(agent.pending()).toEqual([])
  await finish()
  expect(ends()).toMatchObject([{ text: 'Stopped', error: false }])
  expect(api.interrupt).toHaveBeenCalledOnce()
  expect(api.permit).not.toHaveBeenCalled()
})

it('stops the turn when its chat closes, and reports a server that went away', async () => {
  const { agent, api, release, closed, send, ends } = setup()
  await send('hi')
  agent.close()
  await vi.waitFor(() => expect(release).toHaveBeenCalledOnce())
  expect(api.interrupt).toHaveBeenCalledOnce()
  await send('again')
  closed.abort()
  expect(agent.state).toMatchObject({ status: 'off', error: 'The OpenCode server stopped.' })
  expect(ends()).toMatchObject([{ error: true }])
})

it('forks through a turn and rewinds to before it', async () => {
  const { agent, api, send, finish } = setup()
  await send('hi')
  await finish()
  const id = agent.state.sessionId!
  const user = (point: string): AgentMsg => ({ type: 'user', id: point, text: point, point })
  api.history.mockResolvedValue([user('m1'), user('m2')])
  await agent.fork(id, 'tower', 'm1')
  expect(api.fork).toHaveBeenLastCalledWith('s1', 'm2')
  await agent.fork(id, 'tower', 'm2')
  expect(api.fork).toHaveBeenLastCalledWith('s1', undefined)
  await agent.rewind(id, 'tower', 'm2')
  expect(api.fork).toHaveBeenLastCalledWith('s1', 'm2')
  expect(await agent.rewind(id, 'tower', 'm1')).toBeNull()
  await expect(agent.rewind(id, 'tower', 'gone')).rejects.toThrow(/no longer/)
  await agent.remove(id)
  expect((await agent.sessions('tower')).map((s) => s.id)).not.toContain(id)
})
