import { describe, expect, it } from 'vitest'
import { formatState, fullState, parseState, type BlockInfo } from './registry'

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
