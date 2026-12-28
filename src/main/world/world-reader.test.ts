import { existsSync } from 'fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeHiresChunk, decodeLowresTile, FLAG_WATER, LOWRES_GRID } from '@shared/world-tiles'
import { inspectWorld, readHiresChunk, readLowresTile, removeRegionCopies } from './world-reader'
import { readSiteMeta, saveSiteMeta, updateBuildOrigin } from './site-meta'
import { makeRegionFile, NbtWriter, packLongsBigInt } from '../testing/nbt-writer'

function makeTestNbtChunk(surfaceBlock: string, topY: number): Uint8Array {
  const w = new NbtWriter()
  w.compound('', () => {
    w.tInt('DataVersion', 4189)
    w.compound('Heightmaps', () => {
      w.longArray('WORLD_SURFACE', packLongsBigInt(new Array(256).fill(topY + 64 + 1), 9))
      w.longArray('OCEAN_FLOOR', packLongsBigInt(new Array(256).fill(topY - 2 + 64 + 1), 9))
    })
    w.list('sections', 10, 1)
    w.tByte('Y', topY >> 4)
    w.compound('block_states', () => {
      w.list('palette', 10, 3)
      for (const name of ['minecraft:air', 'minecraft:sand', surfaceBlock]) {
        w.tStr('Name', name)
        w.byte(0)
      }
      const cells = new Array(4096).fill(0)
      const ly = topY & 15
      for (let z = 0; z < 16; z++) {
        for (let x = 0; x < 16; x++) {
          cells[(ly << 8) | (z << 4) | x] = 2
          if (ly >= 2) cells[((ly - 2) << 8) | (z << 4) | x] = 1
        }
      }
      w.longArray('data', packLongsBigInt(cells, 4))
    })
    w.byte(0) // end section
  })
  return w.finish()
}

function makeLevelDat(): Uint8Array {
  const w = new NbtWriter()
  w.compound('', () => {
    w.compound('Data', () => {
      w.tStr('LevelName', 'Meadow Valley')
      w.tInt('SpawnX', 16)
      w.tInt('SpawnY', 68)
      w.tInt('SpawnZ', -24)
    })
  })
  return w.gzip()
}

const dirs: string[] = []
function tempRoot(prefix: string): string {
  const root = join(tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  dirs.push(root)
  return root
}

afterEach(async () => {
  while (dirs.length) {
    const d = dirs.pop()!
    // retries: cache writes can still be finishing when cleanup starts, and Windows then reports ENOTEMPTY
    await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

describe('world-reader & site-meta', () => {
  it('inspects world dimensions/spawn and extracts lowres + hires tiles without touching original save', async () => {
    const root = tempRoot('bs-world-test')
    const world = join(root, 'save')
    const cache = join(root, 'cache')
    await mkdir(join(world, 'region'), { recursive: true })
    await mkdir(join(world, 'DIM-1', 'region'), { recursive: true })

    const levelBytes = makeLevelDat()
    const regionBytes = makeRegionFile(makeTestNbtChunk('minecraft:water', 66))
    await writeFile(join(world, 'level.dat'), levelBytes)
    await writeFile(join(world, 'region', 'r.0.0.mca'), regionBytes)
    await writeFile(join(world, 'DIM-1', 'region', 'r.0.0.mca'), regionBytes)

    const info = await inspectWorld(world)
    expect(info.name).toBe('Meadow Valley')
    expect(info.spawn).toEqual([16, 68, -24])
    expect(info.dimensions).toEqual(['overworld', 'nether'])
    expect(info.regions.overworld).toEqual([[0, 0]])

    const lowBuf = await readLowresTile(world, 'overworld', 0, 0, cache)
    expect(lowBuf).not.toBeNull()
    const low = decodeLowresTile(new Uint8Array(lowBuf!).buffer)
    expect(low.grid).toBe(LOWRES_GRID)
    expect(low.surfaceY[0]).toBe(66)
    expect(low.oceanFloorY[0]).toBe(64)
    expect(low.flags[0] & FLAG_WATER).toBe(FLAG_WATER)

    const hiBuf = await readHiresChunk(world, 'overworld', 0, 0)
    expect(hiBuf).not.toBeNull()
    const hi = decodeHiresChunk(new Uint8Array(hiBuf!).buffer)
    expect(hi.cx).toBe(0)
    expect(hi.cz).toBe(0)
    expect(hi.surfaceY[0]).toBe(66)
    expect(hi.palette).toContain('minecraft:water')

    expect(await readFile(join(world, 'region', 'r.0.0.mca'))).toEqual(Buffer.from(regionBytes))
    expect(await readFile(join(world, 'level.dat'))).toEqual(Buffer.from(levelBytes))
  })

  it('caches tiles without region copies and clears the copies of older versions', async () => {
    const root = tempRoot('bs-world-test')
    const world = join(root, 'save')
    const cache = join(root, 'cache')
    await mkdir(join(world, 'region'), { recursive: true })
    const region = join(world, 'region', 'r.0.0.mca')
    await writeFile(region, makeRegionFile(makeTestNbtChunk('minecraft:stone', 66)))
    const cached = async (): Promise<string[]> =>
      (await readdir(cache, { recursive: true })).filter((n) => /\.(mca|stamp|wlo)$/.test(n))

    await removeRegionCopies(cache) // no cache yet
    const { buffer } = (await readLowresTile(world, 'overworld', 0, 0, cache))!
    structuredClone(buffer, { transfer: [buffer as ArrayBuffer] }) // as the worker does
    const [tile, ...others] = await cached()
    expect(tile).toMatch(/\.wlo$/)
    expect(others).toEqual([])
    expect((await stat(join(cache, tile))).size).toBeGreaterThan(0)
    const copy = join(cache, dirname(tile), 'r.0.0.mca')
    await writeFile(copy, 'old copy')
    await writeFile(`${copy}.stamp`, '1_8')
    await writeFile(join(cache, 'r.9.9.mca'), 'not in world-cache')
    await removeRegionCopies(cache)
    expect((await cached()).sort()).toEqual(['r.9.9.mca', tile].sort())
    expect(existsSync(region)).toBe(true)
  })

  it('keeps only the lowres tile of the current region stamp in the cache', async () => {
    const root = tempRoot('bs-world-test')
    const world = join(root, 'save')
    const cache = join(root, 'cache')
    await mkdir(join(world, 'region'), { recursive: true })
    await writeFile(join(world, 'level.dat'), makeLevelDat())
    await writeFile(
      join(world, 'region', 'r.0.0.mca'),
      makeRegionFile(makeTestNbtChunk('minecraft:stone', 66))
    )

    const tiles = async (): Promise<string[]> => {
      const out: string[] = []
      const walk = async (d: string): Promise<void> => {
        for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
          if (e.isDirectory()) await walk(join(d, e.name))
          else if (e.name.endsWith('.wlo')) out.push(e.name)
        }
      }
      await walk(cache)
      return out
    }
    const waitForTiles = async (n: number): Promise<string[]> => {
      for (let i = 0; i < 50; i++) {
        const t = await tiles()
        if (t.length === n) return t
        await new Promise((r) => setTimeout(r, 20))
      }
      return tiles()
    }

    await readLowresTile(world, 'overworld', 0, 0, cache)
    const [first] = await waitForTiles(1)
    expect(first).toMatch(/^r\.0\.0\.mca\..+\.wlo$/)

    await new Promise((r) => setTimeout(r, 20))
    await writeFile(
      join(world, 'region', 'r.0.0.mca'),
      makeRegionFile(makeTestNbtChunk('minecraft:dirt', 70))
    )
    await readLowresTile(world, 'overworld', 0, 0, cache)
    await new Promise((r) => setTimeout(r, 100))
    const after = await waitForTiles(1)
    expect(after).toHaveLength(1)
    expect(after[0]).not.toBe(first)
  })

  it('slices off the solid Nether ceiling unless the roof is asked for', async () => {
    const root = tempRoot('bs-nether-test')
    const world = join(root, 'save')
    const cache = join(root, 'cache')
    await mkdir(join(world, 'DIM-1', 'region'), { recursive: true })
    await writeFile(join(world, 'level.dat'), makeLevelDat())

    const w = new NbtWriter()
    w.compound('', () => {
      w.tInt('DataVersion', 4189)
      w.list('sections', 10, 2)
      for (const secY of [2, 7]) {
        w.tByte('Y', secY)
        w.compound('block_states', () => {
          w.list('palette', 10, 1)
          w.tStr('Name', 'minecraft:netherrack')
          w.byte(0)
        })
        w.byte(0)
      }
    })

    await writeFile(join(world, 'DIM-1', 'region', 'r.0.0.mca'), makeRegionFile(w.finish()))
    const hiBuf = await readHiresChunk(world, 'nether', 0, 0)
    expect(hiBuf).not.toBeNull()
    const hi = decodeHiresChunk(new Uint8Array(hiBuf!).buffer)
    expect(hi.surfaceY[0]).toBe(47)
    const roofLy = 115 - hi.minY
    const floorLy = 47 - hi.minY
    expect(hi.blocks[(roofLy << 8) | 0]).toBe(0)
    expect(hi.blocks[(floorLy << 8) | 0]).toBeGreaterThan(0)

    const roofBuf = await readHiresChunk(world, 'nether', 0, 0, true)
    const roof = decodeHiresChunk(new Uint8Array(roofBuf!).buffer)
    expect(roof.surfaceY[0]).toBe(127)
    expect(roof.blocks[((127 - roof.minY) << 8) | 0]).toBeGreaterThan(0)

    // both views are cached on disk under one region stamp: neither may answer for the other
    for (let pass = 0; pass < 2; pass++) {
      for (const [show, y] of [
        [false, 47],
        [true, 127]
      ] as const) {
        const low = await readLowresTile(world, 'nether', 0, 0, cache, show)
        expect(decodeLowresTile(new Uint8Array(low!).buffer).surfaceY[0]).toBe(y)
      }
    }
  })

  it('persists site.json and updates top-level ORIGIN in build.py while keeping inline comments', async () => {
    const ws = tempRoot('bs-meta-test')
    await mkdir(join(ws, 'builds', 'keep'), { recursive: true })
    await writeFile(
      join(ws, 'builds', 'keep', 'build.py'),
      'FINAL_SUB = "Keep"\nORIGIN = (0, 0, 0)  # paste origin\nSIZE = (32, 24, 32)\n',
      'utf8'
    )

    const placement = {
      version: 1 as const,
      world: 'C:\\saves\\MyWorld',
      dimension: 'overworld' as const,
      mode: 'build' as const,
      box: [100, -50, 131, -19] as [number, number, number, number],
      areaBox: [90, -60, 140, -10] as [number, number, number, number],
      origin: [100, 69, -50] as [number, number, number],
      rotation: 90 as const,
      margin: 48,
      cameraMode: 'iso' as const,
      lighting: 'game' as const,
      clipY: 12,
      ground: { min: 65, max: 71, median: 68 }
    }
    await saveSiteMeta(ws, 'keep', placement)
    expect(await readSiteMeta(ws, 'keep')).toEqual(placement)

    const updated = await updateBuildOrigin(ws, 'keep', [100, 69, -50])
    expect(updated).toBe(true)
    const src = await readFile(join(ws, 'builds', 'keep', 'build.py'), 'utf8')
    expect(src).toContain('ORIGIN = (100, 69, -50)  # paste origin')
  })

  it('reads singleplayer position and dimension from players/data/<uuid>.dat on 26.1+ saves', async () => {
    const root = tempRoot('bs-263-player')
    const world = join(root, 'save')
    await mkdir(join(world, 'dimensions', 'minecraft', 'overworld', 'region'), { recursive: true })
    await mkdir(join(world, 'players', 'data'), { recursive: true })

    const levelW = new NbtWriter()
    levelW.compound('', () => {
      levelW.compound('Data', () => {
        levelW.tStr('LevelName', 'Modern 26.3 World')
        levelW.tInt('DataVersion', 5023)
        levelW.intArray('singleplayer_uuid', [1559731907, -104382295, -1923550735, -914302618])
      })
    })
    const playerW = new NbtWriter()
    playerW.compound('', () => {
      playerW.list('Pos', 6, 3)
      playerW.double(205.87)
      playerW.double(22.49)
      playerW.double(-4836.5)
      playerW.tStr('Dimension', 'minecraft:overworld')
    })

    await writeFile(join(world, 'level.dat'), levelW.gzip())
    await writeFile(
      join(world, 'players', 'data', '5cf79ec3-f9c7-40a9-8d58-f1f1c980d966.dat'),
      playerW.gzip()
    )
    await writeFile(
      join(world, 'dimensions', 'minecraft', 'overworld', 'region', 'r.0.0.mca'),
      makeRegionFile(makeTestNbtChunk('minecraft:grass_block', 64))
    )

    const info = await inspectWorld(world)
    expect(info.name).toBe('Modern 26.3 World')
    expect(info.player).toEqual([206, 22, -4836])
    expect(info.playerDimension).toBe('overworld')
    expect(info.dimensions).toEqual(['overworld'])
  })

  it('allows world:// fetches in the renderer Content-Security-Policy', async () => {
    const html = await readFile(join(process.cwd(), 'src', 'renderer', 'index.html'), 'utf8')
    const csp = /http-equiv="Content-Security-Policy"[^>]*content="([^"]+)"/s.exec(html)?.[1]
    expect(csp).toBeTruthy()
    const connectSrc = /connect-src\s+([^;]+)/.exec(csp!)?.[1] ?? ''
    expect(connectSrc).toContain('world:')
    expect(connectSrc).toContain('build:')
    expect(connectSrc).toContain('mcpack:')
  })
})
