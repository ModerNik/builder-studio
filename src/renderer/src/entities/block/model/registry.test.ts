import { describe, expect, it } from 'vitest'
import { filterBlocks, formatState, fullState, parseState, type BlockInfo } from './registry'

const STAIRS: BlockInfo = {
  id: 'minecraft:oak_stairs',
  label: 'Oak Stairs',
  props: [
    { name: 'facing', type: 'enum', values: ['north', 'south', 'west', 'east'] },
    { name: 'waterlogged', type: 'bool', values: ['true', 'false'] }
  ],
  defaults: { facing: 'north', waterlogged: 'false' }
}

describe('block states', () => {
  it('parses and formats states with sorted properties', () => {
    expect(parseState('oak_stairs[half=top,facing=east]')).toEqual({
      id: 'minecraft:oak_stairs',
      props: { half: 'top', facing: 'east' }
    })
    expect(parseState('minecraft:stone')).toEqual({ id: 'minecraft:stone', props: {} })
    expect(formatState('minecraft:oak_stairs', { half: 'top', facing: 'east' })).toBe(
      'minecraft:oak_stairs[facing=east,half=top]'
    )
  })

  it('fills every property, keeping only the values the block has', () => {
    expect(fullState(STAIRS, { facing: 'east', shape: 'inner_left' })).toBe(
      'minecraft:oak_stairs[facing=east,waterlogged=false]'
    )
    expect(fullState(STAIRS, { facing: 'up' })).toBe(
      'minecraft:oak_stairs[facing=north,waterlogged=false]'
    )
  })
})

const plain = (id: string, label: string): BlockInfo => ({
  id: `minecraft:${id}`,
  label,
  props: [],
  defaults: {}
})
const BLOCKS = [
  plain('stone', 'Stone'),
  plain('red_wool', 'Red Wool'),
  plain('blue_wool', 'Blue Wool'),
  plain('bricks', 'Bricks'),
  plain('oak_button', 'Oak Button'),
  plain('lantern', 'Lantern')
]
const COLORS: Record<string, string> = {
  'minecraft:stone': 'rgb(125,125,125)',
  'minecraft:red_wool': 'rgb(160,39,34)',
  'minecraft:blue_wool': 'rgb(53,57,157)',
  'minecraft:bricks': 'rgb(150,97,83)'
}
const ids = (opts: Partial<Parameters<typeof filterBlocks>[1]>): string[] =>
  filterBlocks(BLOCKS, {
    category: 'all',
    shapes: [],
    search: '',
    recent: [],
    starred: [],
    sort: 'game',
    color: (id) => COLORS[id] ?? null,
    ...opts
  }).map((b) => b.id.slice(10))

describe('filterBlocks', () => {
  it('searches only inside the chosen type', () => {
    expect(ids({ search: 'wool' })).toEqual(['red_wool', 'blue_wool'])
    expect(ids({ category: 'building', search: 'wool' })).toEqual([])
    expect(ids({ category: 'colored', search: 'red' })).toEqual(['red_wool'])
    expect(ids({ category: 'starred', starred: ['minecraft:bricks'] })).toEqual(['bricks'])
  })

  it('filters by variant, Other included', () => {
    expect(ids({ shapes: ['other'] })).toEqual(['oak_button', 'lantern'])
  })

  it('sorts by name and by color, keeping Recent newest first', () => {
    expect(ids({ sort: 'name' })).toEqual([
      'blue_wool',
      'bricks',
      'lantern',
      'oak_button',
      'red_wool',
      'stone'
    ])
    // colors by hue, then grays, then unknown in game order
    expect(ids({ sort: 'color' })).toEqual([
      'red_wool',
      'bricks',
      'blue_wool',
      'stone',
      'oak_button',
      'lantern'
    ])
    const recent = ['minecraft:stone', 'minecraft:blue_wool']
    expect(ids({ category: 'recent', recent, sort: 'name' })).toEqual(['stone', 'blue_wool'])
  })
})
