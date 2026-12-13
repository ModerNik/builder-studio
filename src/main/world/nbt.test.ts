import { describe, expect, it } from 'vitest'
import {
  extractLazySections,
  formatBlockName,
  formatBlockState,
  isPackedPadded,
  lazyBlockNameAt,
  parseChunkNbt,
  parseGzippedNbt,
  parseNbt,
  readHeightmap,
  readPackedIndex,
  readRegionChunk,
  unpackLazySection,
  unpackLongs
} from './nbt'
import { makeRegionFile, NbtWriter, packLongsBigInt } from '../testing/nbt-writer'

describe('nbt parser & chunk decoders', () => {
  it('parses gzipped level.dat with spawn and player position', () => {
    const w = new NbtWriter()
    w.compound('', () => {
      w.compound('Data', () => {
        w.tStr('LevelName', 'Test World')
        w.tInt('DataVersion', 4189)
        w.tInt('SpawnX', 120)
        w.tInt('SpawnY', 70)
        w.tInt('SpawnZ', -45)
        w.compound('Player', () => {
          w.list('Pos', 6, 3)
          w.double(12.4)
          w.double(65.0)
          w.double(-33.7)
          w.tStr('Dimension', 'minecraft:overworld')
        })
      })
    })

    const parsed = parseGzippedNbt(w.gzip())
    const data = parsed.Data as Record<string, unknown>
    expect(data.LevelName).toBe('Test World')
    expect(data.SpawnX).toBe(120)
    expect(data.SpawnZ).toBe(-45)
    const player = data.Player as { Pos: number[]; Dimension: string }
    expect(player.Pos).toEqual([12.4, 65.0, -33.7])
    expect(player.Dimension).toBe('minecraft:overworld')
  })

  it('unpacks both padded (1.16+) and unpadded (1.13-1.15) bit-packed long arrays', () => {
    const values = Array.from({ length: 4096 }, (_, i) => i % 17)
    for (const padded of [true, false]) {
      const longs = packLongsBigInt(values, 5, padded)
      const words = new Uint32Array(longs.length * 2)
      longs.forEach((v, i) => {
        words[i * 2] = Number(v & 0xffffffffn)
        words[i * 2 + 1] = Number((v >> 32n) & 0xffffffffn)
      })
      const unpacked = unpackLongs(words, 4096, 5)
      expect(Array.from(unpacked.slice(0, 64))).toEqual(values.slice(0, 64))
      expect(unpacked[4095]).toBe(values[4095])
    }
  })

  it('formats block state entries across 1.13-26.2 and 26.3+ schemas', () => {
    expect(formatBlockState('minecraft:stone')).toBe('minecraft:stone')
    expect(formatBlockState({ '': 'minecraft:dirt' })).toBe('minecraft:dirt')
    expect(
      formatBlockState({
        Name: 'minecraft:oak_stairs',
        Properties: { half: 'bottom', facing: 'east' }
      })
    ).toBe('minecraft:oak_stairs[facing=east,half=bottom]')
    expect(formatBlockState({ id: 'minecraft:grass_block', properties: { snowy: 'false' } })).toBe(
      'minecraft:grass_block[snowy=false]'
    )
  })

  it('reads modern compressed chunks from an .mca region buffer and decodes heightmap + sections', () => {
    const w = new NbtWriter()
    w.compound('', () => {
      w.tInt('DataVersion', 4189)
      // WORLD_SURFACE heightmap: every column at y=3 (stored as 3 + 64 + 1 = 68)
      w.compound('Heightmaps', () => {
        w.longArray('WORLD_SURFACE', packLongsBigInt(new Array(256).fill(68), 9, true))
      })
      w.list('sections', 10, 1)
      w.tByte('Y', 0)
      w.compound('block_states', () => {
        w.list('palette', 10, 2)
        w.tStr('Name', 'minecraft:air')
        w.byte(0)
        w.tStr('Name', 'minecraft:grass_block')
        w.byte(0)
        const cells = new Array(4096).fill(0)
        cells[3 * 256] = 1 // (x=0, y=3, z=0)
        w.longArray('data', packLongsBigInt(cells, 4, true))
      })
      w.byte(0) // end section[0]
    })

    const raw = w.finish()
    const chunk = readRegionChunk(makeRegionFile(raw), 0, 0)
    expect(chunk).not.toBeNull()
    const hm = readHeightmap(chunk!, 'WORLD_SURFACE')
    expect(hm?.[0]).toBe(3)
    const secs = extractLazySections(chunk!).map(unpackLazySection)
    expect(secs).toHaveLength(1)
    expect(secs[0].palette).toEqual(['minecraft:air', 'minecraft:grass_block'])
    expect(secs[0].indices?.[3 * 256]).toBe(1)
    expect(parseNbt(raw).DataVersion).toBe(4189)
  })

  it('readPackedIndex matches unpackLongs for both padded and unpadded layouts across bit widths', () => {
    for (const bits of [4, 5, 6, 7, 9]) {
      const mod = (1 << bits) - 1
      const values = Array.from({ length: 4096 }, (_, i) => (i * 13 + 7) % mod)
      for (const padded of [true, false]) {
        const longs = packLongsBigInt(values, bits, padded)
        const words = new Uint32Array(longs.length * 2)
        longs.forEach((v, i) => {
          words[i * 2] = Number(v & 0xffffffffn)
          words[i * 2 + 1] = Number((v >> 32n) & 0xffffffffn)
        })
        const detectedPadded = isPackedPadded(words, 4096, bits)
        const unpacked = unpackLongs(words, 4096, bits)
        for (const idx of [0, 1, 7, 15, 63, 64, 511, 2048, 4094, 4095]) {
          expect(readPackedIndex(words, idx, bits, detectedPadded)).toBe(unpacked[idx])
          expect(readPackedIndex(words, idx, bits, detectedPadded)).toBe(values[idx])
        }
      }
    }
  })

  it('parseChunkNbt skips heavy lighting, entity, and structure tags while preserving heightmaps and lazy sections', () => {
    const w = new NbtWriter()
    w.compound('', () => {
      w.tInt('DataVersion', 4189)
      // Heavy ignored fields
      w.list('entities', 10, 2)
      w.tStr('id', 'minecraft:sheep')
      w.byte(0)
      w.tStr('id', 'minecraft:cow')
      w.byte(0)
      w.compound('structures', () => w.intArray('starts', [1, 2, 3, 4]))
      // Required fields
      w.compound('Heightmaps', () => {
        w.longArray('WORLD_SURFACE', packLongsBigInt(new Array(256).fill(68), 9, true))
      })
      w.list('sections', 10, 1)
      w.tByte('Y', 0)
      w.byteArray('BlockLight', new Uint8Array(2048).fill(15))
      w.byteArray('SkyLight', new Uint8Array(2048).fill(15))
      w.compound('block_states', () => {
        w.list('palette', 10, 2)
        w.tStr('Name', 'minecraft:air')
        w.byte(0)
        w.tStr('Name', 'minecraft:oak_stairs')
        w.compound('Properties', () => w.tStr('facing', 'north'))
        w.byte(0)
        const cells = new Array(4096).fill(0)
        cells[(3 << 8) | (5 << 4) | 2] = 1
        w.longArray('data', packLongsBigInt(cells, 4, true))
      })
      w.byte(0) // end section
    })

    const parsed = parseChunkNbt(w.finish())
    expect(parsed.entities).toBeUndefined()
    expect(parsed.structures).toBeUndefined()
    expect(readHeightmap(parsed, 'WORLD_SURFACE')?.[0]).toBe(3)
    const lazy = extractLazySections(parsed)
    expect(lazy).toHaveLength(1)
    expect(lazyBlockNameAt(lazy[0], 2, 3, 5)).toBe('minecraft:oak_stairs')
    expect(lazyBlockNameAt(lazy[0], 0, 0, 0)).toBe('minecraft:air')
    expect(formatBlockName('minecraft:oak_stairs[facing=east]')).toBe('minecraft:oak_stairs')
  })
})
