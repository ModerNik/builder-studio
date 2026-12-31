import { expect, it, vi } from 'vitest'
import type { AgentMode } from '@shared/api'
import {
  appTool,
  complete,
  messageId,
  sessionRules,
  toolResult,
  type OpenCodeApi,
  type OpenCodeEvent
} from './opencode-api'

/** What OpenCode does with a request: the last matching rule wins. */
const effect = (major: 1 | 2, mode: AgentMode, action: string, resource = 'x'): string => {
  const matches = (pattern: string, value: string): boolean =>
    new RegExp(`^${pattern.replaceAll('.', '\\.').replaceAll('*', '.*')}$`).test(value)
  return sessionRules(major, mode).findLast(
    (r) => matches(r.action, action) && matches(r.resource, resource)
  )!.effect
}

it('asks before a change, never for reading, and lets the app decide on its own tools', () => {
  for (const major of [1, 2] as const) {
    const shell = major === 1 ? 'bash' : 'shell'
    for (const action of [shell, 'edit', 'webfetch', 'external_directory', 'other_mcp'])
      expect(effect(major, 'default', action)).toBe('ask')
    for (const action of ['read', 'grep', 'question', 'studio_show'])
      expect(effect(major, 'default', action)).toBe('allow')
    expect(effect(major, 'default', 'read', '.env')).toBe('ask')
    expect(effect(major, 'default', 'studio_remove_ref')).toBe('ask')
    expect(effect(major, 'default', 'studio_add_ref')).toBe('ask')

    expect(effect(major, 'plan', 'edit')).toBe('deny')
    expect(effect(major, 'plan', shell)).toBe('ask')

    for (const mode of ['auto', 'acceptEdits'] as const) {
      expect(effect(major, mode, shell)).toBe('allow')
      expect(effect(major, mode, 'external_directory')).toBe('allow')
      expect(effect(major, mode, 'studio_add_ref')).toBe('ask') // it can reach any file or address
    }
    // a second agent's work would not show in the chat
    for (const mode of ['default', 'plan', 'auto'] as const)
      expect(effect(major, mode, major === 1 ? 'task' : 'subagent')).toBe('deny')
  }
})

it('names tools as the transcript and the permission rules know them', () => {
  expect(appTool('shell', { command: 'ls' })).toEqual({ name: 'Bash', input: { command: 'ls' } })
  const edited = {
    name: 'Edit',
    input: { file_path: 'a.py', old_string: 'x', new_string: 'y', replaceAll: true }
  }
  const strings = { oldString: 'x', newString: 'y', replaceAll: true }
  expect(appTool('edit', { filePath: 'a.py', ...strings })).toEqual(edited)
  expect(appTool('edit', { path: 'a.py', ...strings })).toEqual(edited)
  expect(appTool('studio_show', { path: 'x' }).name).toBe('mcp__studio__show_in_viewer')
  const patchText = '*** Begin Patch\n*** Update File: a.py\n*** Move to: b.py\n*** End Patch'
  expect(appTool('apply_patch', { patchText }).input.changes).toEqual([
    { path: 'a.py' },
    { path: 'b.py' }
  ])
  expect(appTool('docs_search', undefined)).toEqual({ name: 'docs_search', input: {} })
})

it('makes message ids that sort in the order they were made', () => {
  const ids = [messageId(1000), messageId(1000), messageId(1001), messageId()]
  expect([...ids].sort()).toEqual(ids)
  expect(ids[0]).toMatch(/^msg_[0-9a-f]{26}$/)
})

it('marks a failed command and shows answers the way the transcript reads them', () => {
  const failed = toolResult('1', 'shell', {}, { text: 'no', failed: false, metadata: { exit: 3 } })
  expect(failed).toMatchObject({ error: true })
  const asked = { questions: [{ question: 'Which?' }, { question: 'Two?' }] }
  const metadata = { answers: [['A'], []] }
  const answered = toolResult('1', 'question', asked, { text: '', failed: false, metadata })
  expect(JSON.parse((answered as { text: string }).text)).toEqual({
    answers: [
      { question: 'Which?', answer: ['A'] },
      { question: 'Two?', answer: [] }
    ]
  })
})

it('gets one answer without tools and leaves no session behind', async () => {
  let on: (e: OpenCodeEvent) => void = () => undefined
  const api = {
    closed: new AbortController().signal,
    create: vi.fn(async () => 's1'),
    listen: (_: string, listener: typeof on) => {
      on = listener
      return () => undefined
    },
    permit: vi.fn(async () => undefined),
    interrupt: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    prompt: vi.fn(async () => {
      on({ type: 'ask', id: 'a1', action: 'bash', resources: [], call: null })
      const text = (id: string, more: object): void =>
        on({ type: 'msg', msg: { type: 'text', id, text: id, parent: null, ...more } })
      text('thinking', { thought: true })
      text('par', { delta: true })
      text('answer', {})
      on({ type: 'end', outcome: 'done' })
      return 'm1'
    })
  }
  const ask = (): Promise<string> =>
    complete(api as Partial<OpenCodeApi> as OpenCodeApi, 'system', 'text', null, 1000)
  expect(await ask()).toBe('answer')
  expect(api.permit).toHaveBeenCalledWith('s1', 'a1', expect.any(String))
  expect(api.interrupt).not.toHaveBeenCalled()

  api.prompt.mockRejectedValueOnce(new Error('no model'))
  await expect(ask()).rejects.toThrow('no model')
  expect(api.interrupt).toHaveBeenCalledOnce()
  expect(api.remove).toHaveBeenCalledTimes(2)
})
