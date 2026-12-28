import { expect, it } from 'vitest'
import { parseTitle, titlePrompt, titleTalk } from './thread-title'

it('takes the title out of a reply', () => {
  expect(parseTitle('```json\n{"title": " \\"Stone  gate.\\" ", "vague": true}\n```')).toEqual({
    title: 'Stone gate',
    vague: true
  })
  expect(parseTitle('{"title": "Ель вместо дуба…"}')).toEqual({
    title: 'Ель вместо дуба',
    vague: false
  })
  for (const bad of ['', 'Stone gate', '{"title": ""}', '{"title": "Title"}', '{"name": "x"}'])
    expect(() => parseTitle(bad)).toThrow()
})

it('names a chat from what was said, and keeps both ends of a long one', () => {
  const talk = titleTalk([
    { type: 'user', id: '1', text: 'fix this' },
    { type: 'text', id: '2', text: 'secret thought', parent: null, thought: true },
    { type: 'text', id: '3', text: 'subagent', parent: 'x' },
    { type: 'text', id: '4', text: 'The roof is fixed.', parent: null }
  ])
  expect(talk).toBe('User: fix this\n\nAssistant: The roof is fixed.')
  const prompt = titlePrompt('tower', `START${'x'.repeat(50_000)}END`)
  expect(prompt).toMatch(/START[^]*END/)
  expect(prompt.length).toBeLessThan(10_000)
})
