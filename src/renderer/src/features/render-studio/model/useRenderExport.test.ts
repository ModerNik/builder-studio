import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'

const views = vi.hoisted(() => vi.fn<(path: string) => Promise<string[]>>())
vi.mock('@/shared/api/studio', () => ({ studio: { render: { views } }, queryClient: {} }))
// these listen to the app as they load
vi.mock('@/entities/settings/model/settings', () => ({}))
vi.mock('@/entities/build/model/builds', () => ({}))
vi.mock('@/entities/block-edit/model/store', () => ({}))

import { resolvePinnedRenderVersion, sheetViewsQuery } from './useRenderExport'
import type { BuildVersion } from '@/entities/build/model/workspace'

const makeVersion = (name: string, mtime: number): BuildVersion => ({
  path: `builds/nether_hub/out/${name}.litematic`,
  mtime,
  size: 1024
})

it('reads the views of a sheet again when it is opened again', async () => {
  const item = { build: 'keep', path: 'builds/keep/out/proto_3d/sheet.png' }
  views.mockResolvedValueOnce(['iso_se.png']).mockResolvedValueOnce(['top.png'])
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const observer = new QueryObserver(client, sheetViewsQuery(item, true))
  const stop = observer.subscribe(() => undefined)
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(['iso_se.png']))
  observer.setOptions(sheetViewsQuery(item, false))
  observer.setOptions(sheetViewsQuery({ ...item }, true))
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(['top.png']))
  stop()
})

it('pins Render Studio version and mtime across background builds until switched or reopened', () => {
  const v1 = makeVersion('fallen_v1', 1000)
  const v1Rewritten = makeVersion('fallen_v1', 2000)
  const v2 = makeVersion('fallen_v2', 3000)

  // Opened without an explicit versionPath (e.g. Ctrl+Shift+E): pins initial versions[0]
  const first = resolvePinnedRenderVersion([v1], null, 1, null)
  expect(first.version?.path).toBe(v1.path)
  expect(first.sourceMtime).toBe(1000)

  // Agent writes fallen_v2 and rewrites fallen_v1 while Render Studio is open: stays pinned to v1@1000
  const afterAgent = resolvePinnedRenderVersion([v2, v1Rewritten], null, 1, first.nextPinned)
  expect(afterAgent.version?.path).toBe(v1.path)
  expect(afterAgent.sourceMtime).toBe(1000)

  // User explicitly chooses fallen_v2 from the dropdown: switches and updates pin
  const switched = resolvePinnedRenderVersion([v2, v1Rewritten], v2.path, 1, afterAgent.nextPinned)
  expect(switched.version?.path).toBe(v2.path)
  expect(switched.sourceMtime).toBe(3000)

  // Reopening Render Studio (new sessionId) without requestedPath starts on newest version
  const reopened = resolvePinnedRenderVersion([v2, v1Rewritten], null, 2, first.nextPinned)
  expect(reopened.version?.path).toBe(v2.path)
  expect(reopened.sourceMtime).toBe(3000)

  // If the pinned version is deleted externally, falls back cleanly to newest remaining version
  const deleted = resolvePinnedRenderVersion([v2], null, 1, first.nextPinned)
  expect(deleted.version?.path).toBe(v2.path)
  expect(deleted.sourceMtime).toBe(3000)
})
