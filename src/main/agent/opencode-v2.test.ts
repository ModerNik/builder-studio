import { expect, it, vi } from 'vitest'
import type { OpenCodeEvent } from './opencode-api'
import type { RawEvent } from './opencode-server'
import { V2Events, v2History } from './opencode-v2'

const unanswerable = vi.fn()
const reader = (): ((type: string, data?: object) => OpenCodeEvent[]) => {
  const events = new V2Events('s1', unanswerable)
  return (type, data) => events.read({ type, data: { sessionID: 's1', ...data } } as RawEvent)
}

it('translates a turn: start, read, streamed text, a call with its result, usage, end', () => {
  const on = reader()
  expect(on('session.execution.started')).toEqual([{ type: 'start' }])
  expect(on('session.inbox.delivered', { inboxID: 'm1' })).toEqual([{ type: 'read', id: 'm1' }])
  expect(on('session.step.started', { model: { providerID: 'p', id: 'm' } })).toEqual([])
  const at = { assistantMessageID: 'm2', ordinal: 0 }
  expect(on('session.reasoning.delta', { ...at, delta: 'hm' })).toMatchObject([
    { msg: { id: 'm2:reasoning:0', text: 'hm', delta: true, thought: true } }
  ])
  expect(on('session.text.ended', { ...at, text: 'Hello' })).toEqual([
    { type: 'msg', msg: { type: 'text', id: 'm2:text:0', text: 'Hello', parent: null } }
  ])
  const call = { assistantMessageID: 'm2', id: 'c1' }
  expect(on('session.tool.input.started', { ...call, name: 'shell' })).toEqual([])
  expect(on('session.tool.called', { ...call, input: { command: 'ls' } })).toMatchObject([
    { msg: { type: 'tool', id: 'm2:c1', name: 'Bash', input: { command: 'ls' } } }
  ])
  const content = [{ type: 'text', text: 'a' }]
  expect(on('session.tool.success', { ...call, content })).toEqual([
    { type: 'msg', msg: { type: 'tool-result', id: 'm2:c1', text: 'a', error: false } }
  ])
  const tokens = { input: 5, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }
  expect(on('session.step.ended', { tokens, cost: 0.1 })).toEqual([
    { type: 'step', tokens, cost: 0.1, model: 'p/m' }
  ])
  expect(on('session.execution.succeeded')).toEqual([{ type: 'end', outcome: 'done' }])
  expect(on('session.execution.started', { sessionID: 's2' })).toEqual([])
})

it('shows a call that never ran, and why', () => {
  const on = reader()
  on('session.tool.input.started', { assistantMessageID: 'm2', id: 'c1', name: 'write' })
  const error = { type: 'x', message: 'bad arguments' }
  expect(on('session.tool.failed', { assistantMessageID: 'm2', id: 'c1', error })).toMatchObject([
    { msg: { type: 'tool', name: 'Write' } },
    { msg: { type: 'tool-result', text: 'bad arguments', error: true } }
  ])
})

it('asks a form as questions, and cancels one it cannot show', () => {
  const on = reader()
  const form = (field: object): object => ({
    sessionID: undefined, // a form carries its own
    form: { id: 'f1', sessionID: 's1', fields: [{ key: 'q0', title: 'Roof', ...field }] }
  })
  const options = [{ value: 'A', label: 'A' }]
  const picked = { type: 'multiselect', description: 'Which?', options, custom: false }
  expect(on('form.created', form(picked))).toEqual([
    {
      type: 'question',
      id: 'f1',
      questions: [
        {
          id: 'q0',
          header: 'Roof',
          question: 'Which?',
          options: [{ label: 'A', description: '' }],
          multiSelect: true,
          allowOther: false
        }
      ]
    }
  ])
  expect(on('form.created', form({ type: 'number' }))).toMatchObject([{ msg: { type: 'note' } }])
  expect(unanswerable).toHaveBeenCalledExactlyOnceWith('f1')
})

it('reads a stored chat back as the transcript showed it', () => {
  const time = { created: 1 }
  const state = { status: 'completed', input: {}, content: [{ type: 'text', text: 'ok' }] }
  const messages = [
    { id: 'm1', type: 'user', text: 'hi' },
    {
      id: 'm2',
      type: 'assistant',
      content: [
        { type: 'reasoning', text: 'hm' },
        { type: 'text', text: 'one' },
        { type: 'tool', id: 'c1', name: 'glob', state }
      ]
    },
    { id: 'm3', type: 'user', text: 'also' }, // sent into the turn
    { id: 'm4', type: 'idle', outcome: 'interrupted' },
    { id: 'm5', type: 'compaction', status: 'completed' },
    { id: 'm6', type: 'user', text: 'next' },
    { id: 'm7', type: 'idle', outcome: 'failed', error: { type: 'x', message: 'no credit' } }
  ].map((m) => ({ time, ...m })) as Parameters<typeof v2History>[0]
  expect(
    v2History(messages).map((m) => [
      m.type,
      m.id,
      'text' in m ? m.text : null,
      'error' in m && m.error
    ])
  ).toEqual([
    ['user', 'm1', 'hi', false],
    ['text', 'm2:reasoning:0', 'hm', false],
    ['text', 'm2:text:0', 'one', false],
    ['tool', 'm2:c1', null, false],
    ['tool-result', 'm2:c1', 'ok', false],
    ['user', 'm3', 'also', false],
    ['turn-end', 'm1', 'Stopped', false],
    ['note', 'm5', 'context compacted', false],
    ['user', 'm6', 'next', false],
    ['turn-end', 'm6', 'no credit', true]
  ])
})
