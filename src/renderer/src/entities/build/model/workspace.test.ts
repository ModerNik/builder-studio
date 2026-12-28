import { describe, expect, it, vi } from 'vitest'

vi.mock('@/shared/api/studio', () => ({
  studio: {}
}))

import { groupMaterials, latestRenderOf, renderLabel, renderLabels } from './workspace'

describe('groupMaterials', () => {
  it('keeps only the states that change how many items a block needs', () => {
    expect(
      groupMaterials([
        ['basalt[axis=y]', 50],
        ['oak_slab[type=double,waterlogged=false]', 4],
        ['oak_slab[type=double,waterlogged=true]', 3],
        ['oak_slab[type=top,waterlogged=false]', 10],
        ['minecraft:candle[candles=1,lit=false,waterlogged=false]', 2],
        ['candle[candles=3,lit=true,waterlogged=false]', 5],
        ['stone', 1]
      ])
    ).toEqual([
      ['basalt', { n: 50, states: [] }],
      ['oak_slab', { n: 17, states: [['type=double', 7]] }],
      ['candle', { n: 7, states: [['candles=3', 5]] }],
      ['stone', { n: 1, states: [] }]
    ])
  })
})

describe('renderLabel', () => {
  it('names a render by its view', () => {
    expect(
      ['v1_3d/iso_se.png', 'v1_3d/eye_s.png', 'v1_3d/sheet.png', 'shots/roof_detail.png'].map(
        renderLabel
      )
    ).toEqual(['Southeast', 'Eye (south)', 'All views', 'Roof detail'])
    expect(['elev_s.png', 'front_s.png', 'elev_se.png'].map(renderLabel)).toEqual([
      'Front (south)',
      'Facade (south)',
      'Elevation (southeast)'
    ])
  })
  it('adds the folder to renders shown together that share a view', () => {
    expect(
      renderLabels([
        'builds/a/out/v4_3d/iso_se.png',
        'builds/a/out/v4_close/iso_se.png',
        'builds/a/out/v4_3d/top.png'
      ])
    ).toEqual(['Southeast · v4_3d', 'Southeast · v4_close', 'Top'])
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
