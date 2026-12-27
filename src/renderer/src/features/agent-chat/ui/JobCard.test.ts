import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('@/shared/api/studio', () => ({ queryClient: {}, studio: {} }))

import { TooltipProvider } from '@/shared/ui/primitives/tooltip'
import type { OpenView } from '@/entities/build/model/builds'
import { JobCard } from './ToolCallRow'

const noop = (): void => undefined
const marked = (openView: OpenView | null): string[] => {
  const card = createElement(JobCard, {
    command: 'python build.py proto',
    status: 'done',
    artifact: { afterName: 'v2', afterStatus: 'current' },
    openView,
    onShow: noop,
    onCompare: noop,
    onReview: noop,
    onSheet: noop
  })
  const html = renderToStaticMarkup(createElement(TooltipProvider, null, card))
  return [...html.matchAll(/<button[^>]*aria-current="true"[^>]*>(.*?)<\/button>/g)].map((m) =>
    m[1].replace(/<[^>]*>/g, '')
  )
}

it('marks only the button of the view that is open', () => {
  expect(marked('3d')).toEqual(['3D view'])
  expect(marked('compare')).toEqual(['Compare'])
  expect(marked('review')).toEqual(['Review'])
  expect(marked(null)).toEqual([])
})
