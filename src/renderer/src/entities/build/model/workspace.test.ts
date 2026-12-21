import { describe, expect, it, vi } from 'vitest'
import type { PartInfo } from '@shared/api'

vi.mock('@/shared/api/studio', () => ({
  studio: {}
}))

import { latestRenderOf, selectedPartsCenter } from './workspace'

const part = (
  name: string,
  min: [number, number, number],
  max: [number, number, number]
): PartInfo => ({
  name,
  blocks: 10,
  box: [min, max],
  sources: []
})

describe('selectedPartsCenter', () => {
  it('returns null when no parts are selected', () => {
    expect(selectedPartsCenter([])).toBeNull()
  })

  it('returns the center of a single selected part', () => {
    expect(selectedPartsCenter([part('roof', [0, 10, 0], [10, 20, 10])])).toEqual([5, 15, 5])
  })

  it('returns the combined bounding-box center for multiple selected parts', () => {
    expect(
      selectedPartsCenter([
        part('west_tower', [0, 0, 0], [4, 12, 4]),
        part('east_tower', [16, 4, 8], [20, 16, 12])
      ])
    ).toEqual([10, 8, 6])
  })
})

describe('latestRenderOf', () => {
  it('prefers the selected version sheet, then build sheet, then build preview', () => {
    const build = {
      sheet: 'builds/castle/out/v2_3d/sheet.png',
      preview: 'builds/castle/out/v2_preview.png',
      previewMtime: 200,
      mtime: 150
    }
    expect(
      latestRenderOf(build, { sheet: 'builds/castle/out/v1_3d/sheet.png', mtime: 100.4 })
    ).toEqual({
      path: 'builds/castle/out/v1_3d/sheet.png',
      mtime: 100
    })
    expect(latestRenderOf(build, { mtime: 100 })).toEqual({
      path: 'builds/castle/out/v2_3d/sheet.png',
      mtime: 150
    })
    expect(latestRenderOf({ preview: build.preview, previewMtime: 200, mtime: 150 })).toEqual({
      path: 'builds/castle/out/v2_preview.png',
      mtime: 200
    })
    expect(latestRenderOf({ mtime: 150 })).toBeNull()
  })
})
