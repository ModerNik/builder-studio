import { expect, it } from 'vitest'
import type { Item } from '@/features/agent-chat/model/transcript'
import { COMMAND_CATALOG } from '@/features/shortcuts/model/catalog'
import { screenCommandId } from '@/shared/lib/commands'
import { BUILD_SCREENS, rendersInChat } from './screens'

it('lists each screen in the shortcuts settings with the key of its tab', () => {
  for (const [i, s] of BUILD_SCREENS.entries())
    expect(COMMAND_CATALOG.find((c) => c.id === screenCommandId(s.id))?.defaultKeys).toBe(
      `Ctrl+${i + 1}`
    )
})

it('leaves out the renders toast only on the build whose chat shows them', () => {
  const call: Item = { kind: 'tool', id: 't', name: 'show_sheet', input: {}, parent: null }
  const threads = [{ build: 'my keep', items: [call] }]
  expect(rendersInChat('/build/my%20keep/review', 'my keep', threads)).toBe(true)
  // no build open: no chat either
  expect(rendersInChat('/settings', 'my keep', threads)).toBe(false)
  expect(rendersInChat('/build/tower', 'my keep', threads)).toBe(false)
  expect(rendersInChat('/build/my%20keep', 'my keep', [])).toBe(false)
})
