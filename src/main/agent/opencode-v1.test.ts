import { expect, it, vi } from 'vitest'
import type { OpenCodeEvent } from './opencode-api'
import type { OpenCodeConnection, RawEvent } from './opencode-server'
import { OpenCodeV1, V1Events, v1History } from './opencode-v1'

const tokens = { input: 5, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }
const reader = (): ((type: string, properties: object) => OpenCodeEvent[]) => {
  const events = new V1Events('s1')
  return (type, properties) =>
    events.read({ type, properties: { sessionID: 's1', ...properties } } as RawEvent)
}
const answer = {
  id: 'm2',
  sessionID: 's1',
  role: 'assistant',
  parentID: 'm1',
  time: { created: 1 }
}

it('translates a turn: start, read, streamed text, a call with its result, usage, one end', () => {
  const on = reader()
  expect(on('session.status', { status: { type: 'busy' } })).toEqual([{ type: 'start' }])
  expect(on('session.status', { status: { type: 'busy' } })).toEqual([])
  const info = { ...answer, providerID: 'p', modelID: 'm' }
  expect(on('message.updated', { info })).toEqual([{ type: 'read', id: 'm1' }])
  const part = (p: object): OpenCodeEvent[] =>
    on('message.part.updated', { part: { sessionID: 's1', messageID: 'm2', ...p } })

  expect(part({ id: 't', type: 'text', text: '' })).toEqual([])
  const delta = { partID: 't', field: 'text', delta: 'Hel' }
  expect(on('message.part.delta', delta)).toMatchObject([
    { msg: { id: 't', text: 'Hel', delta: true } }
  ])
  expect(part({ id: 't', type: 'text', text: 'Hello', time: { end: 2 } })).toEqual([
    { type: 'msg', msg: { type: 'text', id: 't', text: 'Hello', parent: null } }
  ])
  // the user's own text is not an answer
  const own = { id: 'u', type: 'text', text: 'hi', messageID: 'm1', time: { end: 1 } }
  expect(part(own)).toEqual([])

  const tool = { id: 'c', type: 'tool', tool: 'bash', callID: 'c1' }
  const input = { command: 'ls' }
  expect(part({ ...tool, state: { status: 'pending', input: {} } })).toEqual([])
  expect(part({ ...tool, state: { status: 'running', input } })).toMatchObject([
    { msg: { type: 'tool', id: 'm2:c1', name: 'Bash', input } }
  ])
  expect(part({ ...tool, state: { status: 'completed', input, output: 'a' } })).toEqual([
    { type: 'msg', msg: { type: 'tool-result', id: 'm2:c1', text: 'a', error: false } }
  ])
  expect(part({ id: 'f', type: 'step-finish', tokens, cost: 0.1 })).toEqual([
    { type: 'step', tokens, cost: 0.1, model: 'p/m' }
  ])
  expect(on('session.status', { status: { type: 'idle' } })).toEqual([
    { type: 'end', outcome: 'done' }
  ])
  expect(on('session.idle', {})).toEqual([])
})

it('tells a stop, a failure and a refused start apart, and ignores other sessions', () => {
  const on = reader()
  const busy = { status: { type: 'busy' } }
  const abort = { error: { name: 'MessageAbortedError' } }
  on('session.status', busy)
  expect(on('session.error', abort)).toEqual([])
  expect(on('session.idle', {})).toEqual([{ type: 'end', outcome: 'stopped' }])
  const failed = { error: { name: 'APIError', data: { message: 'no credit' } } }
  const end = { type: 'end', outcome: 'failed', error: 'no credit' }
  on('session.status', busy)
  on('session.error', failed)
  expect(on('session.idle', {})).toEqual([end])
  expect(on('session.error', failed)).toEqual([end]) // before anything started
  expect(on('session.status', { sessionID: 's2', ...busy })).toEqual([])
})

const text = (t: string, more = {}): object => ({ id: `p${t}`, type: 'text', text: t, ...more })
const stored = (
  ...all: [id: string, role: string, parts: object[], info?: object][]
): Parameters<typeof v1History>[0] =>
  all.map(([id, role, parts, info], i) => ({
    info: { id, sessionID: 's1', role, time: { created: i, completed: i }, ...info },
    parts
  })) as Parameters<typeof v1History>[0]
const hidden = text('instructions', { synthetic: true, metadata: { typed: '/roof steep' } })

it('reads a stored chat back as the transcript showed it', () => {
  const tool = {
    id: 'c',
    messageID: 'm2',
    type: 'tool',
    tool: 'read',
    callID: 'c1',
    state: { status: 'error', input: { filePath: 'a' }, error: 'gone' }
  }
  const brief = v1History(
    stored(
      ['m1', 'user', [text('hi')]],
      ['m2', 'assistant', [tool], { finish: 'tool-calls' }],
      ['m3', 'user', [text('also')]], // sent into the turn
      ['m4', 'assistant', [text('ok')], { finish: 'stop' }],
      ['m5', 'user', [hidden]],
      ['m6', 'user', [text('the whole skill')]],
      ['m7', 'assistant', [], { error: { name: 'MessageAbortedError' } }],
      ['m8', 'user', [{ id: 'x', type: 'compaction' }]],
      ['m9', 'assistant', [text('summary')], { summary: true, finish: 'stop' }]
    )
  ).map((m) => [m.type, m.id, 'text' in m ? m.text : null, 'point' in m ? m.point : null])
  expect(brief).toEqual([
    ['user', 'm1', 'hi', 'm1'],
    ['tool', 'm2:c1', null, null],
    ['tool-result', 'm2:c1', 'gone', null],
    ['user', 'm3', 'also', null],
    ['text', 'pok', 'ok', null],
    ['turn-end', 'm1', 'completed', null],
    ['user', 'm6', '/roof steep', 'm6'],
    ['note', 'm8', 'context compacted', null],
    ['turn-end', 'm6', 'Stopped', null]
  ])
})

it('forks ahead of the hidden message that belongs to a command', async () => {
  const messages = stored(
    ['m1', 'user', [text('hi')]],
    ['m2', 'user', [hidden]],
    ['m3', 'user', [text('body')]]
  )
  const call = vi.fn(async (method: string) => (method === 'GET' ? messages : { id: 's2' }))
  const api = new OpenCodeV1({ call } as Partial<OpenCodeConnection> as OpenCodeConnection)
  expect(await api.fork('s1', 'm3')).toBe('s2')
  expect(call).toHaveBeenLastCalledWith('POST', '/session/s1/fork', { messageID: 'm2' })
  await api.fork('s1', 'm1')
  expect(call).toHaveBeenLastCalledWith('POST', '/session/s1/fork', { messageID: 'm1' })
})
