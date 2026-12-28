import { expect, it } from 'vitest'
import type { PartInfo } from '@shared/api'
import {
  exportedMoves,
  moveParts,
  replaceSubregion,
  subregionsOf,
  UNASSIGNED,
  unassignedCount,
  type Split
} from './subregions'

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
const AUTO: Split = { on: true, moved: {}, empty: [] }
const shown = (split: Split): [string, number, string[]][] =>
  subregionsOf(PARTS, split).map((g) => [g.name, g.blocks, g.parts.map((p) => p.name)])

it('groups parts automatically until the user moves them', () => {
  expect(shown(AUTO)).toEqual([
    ['lamps', 2, ['lamps']],
    ['left', 15, ['left: base', 'left: roof']]
  ])
  expect(shown({ ...AUTO, moved: { 'left: roof': 'roofs', gone: 'x' } })).toEqual([
    ['lamps', 2, ['lamps']],
    ['left', 10, ['left: base']],
    ['roofs', 5, ['left: roof']]
  ])
})

it('lists subregions in the order Litematica does', () => {
  const empty = ['ring 10', 'ring 2', 'ring', 'Zed', '10 a', '9 b', 'apple']
  expect(subregionsOf([], { moved: {}, empty }).map((g) => g.name)).toEqual([
    '9 b',
    '10 a',
    'Zed',
    'apple',
    'ring',
    'ring 2',
    'ring 10'
  ])
})

it('keeps only the parts that left their automatic group, and the subregions they emptied', () => {
  const merged = moveParts(PARTS, AUTO, ['left: roof', 'lamps'], 'top')
  expect(merged).toEqual({
    on: true,
    moved: { 'left: roof': 'top', lamps: 'top' },
    empty: ['lamps']
  })
  expect(moveParts(PARTS, merged, ['lamps'], 'lamps')).toEqual({
    on: true,
    moved: { 'left: roof': 'top' },
    empty: []
  })
})

it('renames, merges and deletes a subregion without losing its parts', () => {
  expect(replaceSubregion(PARTS, AUTO, 'left', 'west')).toEqual({
    on: true,
    moved: { 'left: base': 'west', 'left: roof': 'west' },
    empty: []
  })
  expect(shown(replaceSubregion(PARTS, AUTO, 'lamps', 'left'))).toEqual([
    ['left', 17, ['left: base', 'left: roof', 'lamps']]
  ])
  const deleted = replaceSubregion(PARTS, AUTO, 'lamps', UNASSIGNED)
  expect(deleted).toEqual({ on: true, moved: { lamps: UNASSIGNED }, empty: [] })
  expect(moveParts(PARTS, deleted, ['lamps'], 'left').empty).toEqual([])

  const added: Split = { ...AUTO, empty: ['new'] }
  expect(replaceSubregion(PARTS, added, 'new', 'newer').empty).toEqual(['newer'])
  expect(replaceSubregion(PARTS, added, 'new', UNASSIGNED)).toEqual(AUTO)
})

it('counts the parts that block an export and never sends the tray as a subregion', () => {
  const moved = { lamps: UNASSIGNED, gone: UNASSIGNED, 'left: roof': 'top' }
  expect(unassignedCount(PARTS, moved)).toBe(1)
  expect(unassignedCount(undefined, moved)).toBe(2) // not loaded yet: block rather than guess
  expect(unassignedCount(null, moved)).toBe(0) // the draft has no parts to assign
  expect(exportedMoves(moved)).toEqual({ 'left: roof': 'top' })
})
