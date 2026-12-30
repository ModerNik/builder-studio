import { describe, expect, it } from 'vitest'
import { encodeHiresChunk } from '@shared/world-tiles'
import { blockAt, type Schematic } from '@/entities/viewer/lib/render/schematic'
import type { WorldDataSource } from '@/entities/world-map/model/types'
import { composeWorldScene, rotateBlockState } from './world-scene'

describe('rotateBlockState', () => {
  it('turns facings, axes, sides, sign rotation and rail shapes clockwise', () => {
    expect(
      rotateBlockState('minecraft:oak_stairs[facing=north,half=top,shape=inner_left]', 1)
    ).toBe('minecraft:oak_stairs[facing=east,half=top,shape=inner_left]')
    expect(rotateBlockState('minecraft:oak_log[axis=x]', 1)).toBe('minecraft:oak_log[axis=z]')
    expect(rotateBlockState('minecraft:oak_log[axis=y]', 3)).toBe('minecraft:oak_log[axis=y]')
    expect(
      rotateBlockState('minecraft:oak_fence[east=false,north=true,south=false,west=true]', 1)
    ).toBe('minecraft:oak_fence[east=true,north=true,south=false,west=false]')
    expect(rotateBlockState('minecraft:oak_sign[rotation=14]', 1)).toBe(
      'minecraft:oak_sign[rotation=2]'
    )
    expect(rotateBlockState('minecraft:rail[shape=north_east]', 1)).toBe(
      'minecraft:rail[shape=south_east]'
    )
    expect(rotateBlockState('minecraft:rail[shape=south_east]', 1)).toBe(
      'minecraft:rail[shape=south_west]'
    )
    expect(rotateBlockState('minecraft:rail[shape=north_south]', 1)).toBe(
      'minecraft:rail[shape=east_west]'
    )
    expect(rotateBlockState('minecraft:rail[shape=ascending_west]', 2)).toBe(
      'minecraft:rail[shape=ascending_east]'
    )
    expect(rotateBlockState('minecraft:hopper[facing=down]', 1)).toBe(
      'minecraft:hopper[facing=down]'
    )
    expect(rotateBlockState('minecraft:stone', 1)).toBe('minecraft:stone')
    expect(rotateBlockState('minecraft:oak_door[facing=south]', 4)).toBe(
      'minecraft:oak_door[facing=south]'
    )
  })
})

/** One chunk at (0, 0): grass at y 64, stone below, a band from y 60. */
function source(): WorldDataSource {
  const height = 5
  const blocks = new Uint16Array(16 * height * 16)
  for (let ly = 0; ly < height; ly++) blocks.fill(ly === 4 ? 2 : 1, ly * 256, ly * 256 + 256)
  const buf = encodeHiresChunk({
    cx: 0,
    cz: 0,
    minY: 60,
    height,
    palette: ['minecraft:air', 'minecraft:stone', 'minecraft:grass_block[snowy=false]'],
    surfaceY: new Int16Array(256).fill(64),
    blocks
  })
  return {
    key: 'test',
    dimension: 'overworld',
    regions: null,
    fetchLowres: async () => null,
    fetchHires: async (cx, cz) =>
      cx === 0 && cz === 0 ? (buf.buffer.slice(0) as ArrayBuffer) : null
  }
}

/** A 2 x 1 x 3 build: a stair facing north at local (1, 0, 0), air elsewhere. */
const build = (): Schematic => {
  const data = new Uint16Array(6)
  data[1] = 1
  return {
    min: [0, 0, 0],
    size: [2, 1, 3],
    palette: ['minecraft:air', 'minecraft:oak_stairs[facing=north]'],
    data
  }
}

describe('composeWorldScene', () => {
  it('pastes the build into the terrain at its origin, its air clearing the ground', async () => {
    const { schematic: s, focus } = await composeWorldScene(build(), {
      source: source(),
      origin: [4, 64, 4],
      rotation: 0,
      margin: 2
    })
    expect(s.min).toEqual([2, 60, 2])
    expect(s.size).toEqual([2 + 4, 5, 3 + 4])
    expect(focus).toEqual({ min: [4, 64, 4], max: [5, 64, 6] })
    expect(blockAt(s, 5, 64, 4)).toBe('minecraft:oak_stairs[facing=north]')
    expect(blockAt(s, 4, 64, 4)).toBe('minecraft:air') // the build's air
    expect(blockAt(s, 3, 64, 4)).toBe('minecraft:grass_block[snowy=false]')
    expect(blockAt(s, 4, 63, 4)).toBe('minecraft:stone')
  })

  it('turns the build like the Location preview, keeping its min corner at the origin', async () => {
    const at = async (rotation: 90 | 180 | 270): Promise<[Schematic, string]> => {
      const { schematic, focus } = await composeWorldScene(build(), {
        source: source(),
        origin: [4, 64, 4],
        rotation,
        margin: 0
      })
      expect(focus.min).toEqual([4, 64, 4])
      const found: string[] = []
      for (let z = focus.min[2]; z <= focus.max[2]; z++)
        for (let x = focus.min[0]; x <= focus.max[0]; x++)
          if (blockAt(schematic, x, 64, z)!.includes('stairs')) found.push(`${x},${z}`)
      expect(found).toHaveLength(1)
      return [schematic, found[0]]
    }
    // local (1, 0) -> 90: (fw-1-lz, lx) = (2, 1); 180: (sx-1-lx, sz-1-lz) = (0, 2); 270: (lz, fd-1-lx) = (0, 0)
    const [s90, p90] = await at(90)
    expect(p90).toBe('6,5')
    expect(blockAt(s90, 6, 64, 5)).toBe('minecraft:oak_stairs[facing=east]')
    expect((await at(180))[1]).toBe('4,6')
    expect((await at(270))[1]).toBe('4,4')
  })

  it('stands the build in the void where the world has no chunks', async () => {
    const empty = { ...source(), fetchHires: async () => null }
    const { schematic: s } = await composeWorldScene(build(), {
      source: empty,
      origin: [100, 70, 100],
      rotation: 0,
      margin: 1
    })
    expect(s.min).toEqual([99, 70, 99])
    expect(s.size).toEqual([4, 1, 5])
  })
})
