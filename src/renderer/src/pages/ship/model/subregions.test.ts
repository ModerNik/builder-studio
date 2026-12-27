import { expect, it } from 'vitest'
import type { PartInfo } from '@shared/api'
import { moveParts, subregionsOf } from './subregions'

const part = (name: string, group: string, blocks: number): PartInfo => ({
  name,
  group,
  blocks,
  box: [
    [0, 0, 0],
    [1, 1, 1]
  ],
  sources: []
})
const PARTS = [
  part('left: base', 'left', 10),
  part('left: roof', 'left', 5),
  part('lamps', 'lamps', 2)
]
const shown = (moved: Record<string, string>): [string, number, string[]][] =>
  subregionsOf(PARTS, moved).map((g) => [g.name, g.blocks, g.parts.map((p) => p.name)])

it('groups parts automatically until the user moves them', () => {
  expect(shown({})).toEqual([
    ['left', 15, ['left: base', 'left: roof']],
    ['lamps', 2, ['lamps']]
  ])
  expect(shown({ 'left: roof': 'roofs', gone: 'x' })).toEqual([
    ['left', 10, ['left: base']],
    ['roofs', 5, ['left: roof']],
    ['lamps', 2, ['lamps']]
  ])
})

it('keeps only the parts that left their automatic group', () => {
  const merged = moveParts(PARTS, {}, ['left: roof', 'lamps'], 'top')
  expect(merged).toEqual({ 'left: roof': 'top', lamps: 'top' })
  expect(moveParts(PARTS, merged, ['left: roof'], 'left')).toEqual({ lamps: 'top' })
  expect(moveParts(PARTS, {}, ['lamps'], 'left')).toEqual({ lamps: 'left' })
})
