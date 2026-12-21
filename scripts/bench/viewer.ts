import { gzipSync } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { Worker as NodeWorker } from 'node:worker_threads'
import * as THREE from 'three'
import { NbtWriter, packLongsBigInt } from '../../src/main/testing/nbt-writer'
import {
  Mesher,
  disposeChunkGeometry
} from '../../src/renderer/src/entities/viewer/lib/render/mesher'
import {
  ChunkMesherPool,
  type MesherWorkerLike
} from '../../src/renderer/src/entities/viewer/lib/render/mesher-worker'
import type {
  ChunkMesherWorkerRequest,
  ChunkMesherWorkerResponse
} from '../../src/renderer/src/entities/viewer/lib/render/chunk-mesher.worker'
import {
  readSchematic,
  setBlock,
  type Schematic,
  type Vec3
} from '../../src/renderer/src/entities/viewer/lib/render/schematic'
import {
  SchematicParserPool,
  type ParserWorkerLike
} from '../../src/renderer/src/entities/viewer/lib/render/schematic-worker'
import type {
  SchematicWorkerRequest,
  SchematicWorkerResponse
} from '../../src/renderer/src/entities/viewer/lib/render/schematic-parser.worker'
import {
  meshHires,
  meshLowres
} from '../../src/renderer/src/entities/world-map/lib/world-mesher.worker'
import {
  BIOME_FOREST,
  BIOME_PLAINS,
  encodeHiresChunk,
  encodeLowresTile,
  FLAG_GRASS,
  FLAG_WATER,
  LOWRES_CELLS,
  LOWRES_GRID,
  LOWRES_STEP
} from '../../src/shared/world-tiles'
import {
  measureMetric,
  mulberry32,
  summarizeSamples,
  type BenchReport,
  type BenchScenarioResult
} from '../../src/shared/perf-bench'
import { collectHardwareMetadata, parseCliArgs, writeBenchReport } from './common.mts'

const PALETTE = [
  'minecraft:air',
  'minecraft:stone_bricks',
  'minecraft:oak_planks',
  'minecraft:cobblestone',
  'minecraft:glass',
  'minecraft:deepslate_tiles',
  'minecraft:spruce_log[axis=y]',
  'minecraft:water[level=0]',
  'minecraft:sea_lantern'
]

function makeSyntheticGrid(size: Vec3, seed: number): Schematic {
  const [sx, sy, sz] = size
  const data = new Uint16Array(sx * sy * sz)
  const rng = mulberry32(seed)
  for (let y = 0; y < sy; y++) {
    const floor = y === 0 || y % 12 === 0
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const edgeX = x === 0 || x === sx - 1 || x % 16 === 0
        const edgeZ = z === 0 || z === sz - 1 || z % 16 === 0
        const idx = (y * sz + z) * sx + x
        if (y === 0) {
          data[idx] = x > 4 && x < 12 && z > 4 && z < 12 ? 7 : 3
        } else if (floor && (x % 2 === 0 || z % 2 === 0)) {
          data[idx] = 2
        } else if (edgeX || edgeZ) {
          const isWindow = y % 6 === 3 && ((x + z) & 3) === 1
          if (isWindow) data[idx] = 4
          else if ((x === 0 || x === sx - 1) && (z === 0 || z === sz - 1)) data[idx] = 6
          else data[idx] = y > sy - 6 ? 5 : 1
        } else if (y % 12 === 1 && x % 8 === 4 && z % 8 === 4) {
          data[idx] = 8
        } else if (rng() < 0.04) {
          data[idx] = 1 + Math.floor(rng() * (PALETTE.length - 1))
        }
      }
    }
  }
  return { min: [0, 0, 0], size, palette: [...PALETTE], data }
}

function encodeLitematic(s: Schematic): Uint8Array {
  const [sx, sy, sz] = s.size
  const bits = Math.max(2, (s.palette.length - 1).toString(2).length)
  const longs = packLongsBigInt(Array.from(s.data), bits, false)
  const w = new NbtWriter()
  w.compound('', () => {
    w.tInt('Version', 6)
    w.compound('Regions', () => {
      w.compound('main', () => {
        w.compound('Position', () => {
          w.tInt('x', s.min[0])
          w.tInt('y', s.min[1])
          w.tInt('z', s.min[2])
        })
        w.compound('Size', () => {
          w.tInt('x', sx)
          w.tInt('y', sy)
          w.tInt('z', sz)
        })
        w.list('BlockStatePalette', 10, s.palette.length)
        for (const state of s.palette) {
          const [name, propStr] = state.split('[')
          w.tStr('Name', name)
          if (propStr) {
            w.compound('Properties', () => {
              for (const kv of propStr.replace(/\]$/, '').split(',')) {
                const [k, v] = kv.split('=')
                w.tStr(k, v)
              }
            })
          }
          w.byte(0)
        }
        w.longArray('BlockStates', longs)
      })
    })
  })
  return w.gzip()
}

function encodeSpongeSchem(s: Schematic): Uint8Array {
  const [sx, sy, sz] = s.size
  const varints: number[] = []
  for (let i = 0; i < s.data.length; i++) {
    let val = s.data[i]
    while (val >= 0x80) {
      varints.push((val & 0x7f) | 0x80)
      val >>>= 7
    }
    varints.push(val)
  }
  const w = new NbtWriter()
  w.compound('Schematic', () => {
    w.tInt('Version', 2)
    w.tag(2, 'Width')
    w.short(sx)
    w.tag(2, 'Height')
    w.short(sy)
    w.tag(2, 'Length')
    w.short(sz)
    w.compound('Palette', () => {
      s.palette.forEach((name, idx) => w.tInt(name, idx))
    })
    w.byteArray('BlockData', new Int8Array(varints) as unknown as Uint8Array)
  })
  return gzipSync(w.finish())
}

function disposeGroup(group: THREE.Group): { meshes: number; quads: number } {
  let meshes = 0
  let quads = 0
  for (const child of [...group.children]) {
    if (child instanceof THREE.Mesh) {
      meshes++
      const pos = child.geometry.getAttribute('position')
      if (pos) quads += pos.count / 4
      disposeChunkGeometry(child.geometry)
    }
    group.remove(child)
  }
  return { meshes, quads }
}

function makeWorldFixtures(): { lowres: ArrayBuffer; hires: ArrayBuffer[] } {
  const rng = mulberry32(9001)
  const surfaceY = new Int16Array(LOWRES_CELLS)
  const oceanFloorY = new Int16Array(LOWRES_CELLS)
  const topBlock = new Uint16Array(LOWRES_CELLS)
  const flags = new Uint8Array(LOWRES_CELLS)
  const palette = [
    'minecraft:grass_block',
    'minecraft:stone',
    'minecraft:sand',
    'minecraft:oak_leaves'
  ]

  for (let gz = 0; gz < LOWRES_GRID; gz++) {
    for (let gx = 0; gx < LOWRES_GRID; gx++) {
      const i = gz * LOWRES_GRID + gx
      const hill = Math.round(
        64 + Math.sin(gx * 0.08) * 14 + Math.cos(gz * 0.07) * 12 + (rng() - 0.5) * 2
      )
      if (hill < 62) {
        surfaceY[i] = 62
        oceanFloorY[i] = hill
        topBlock[i] = 2
        flags[i] = FLAG_WATER | (BIOME_PLAINS << 4)
      } else {
        surfaceY[i] = hill
        oceanFloorY[i] = hill
        topBlock[i] = hill > 76 ? 1 : 0
        flags[i] =
          (topBlock[i] === 0 ? FLAG_GRASS : 0) | ((gx > 128 ? BIOME_FOREST : BIOME_PLAINS) << 4)
      }
    }
  }
  const lowresBytes = encodeLowresTile({
    rx: 0,
    rz: 0,
    step: LOWRES_STEP,
    grid: LOWRES_GRID,
    palette,
    surfaceY,
    oceanFloorY,
    topBlock,
    flags
  })
  const lowres = lowresBytes.buffer.slice(
    lowresBytes.byteOffset,
    lowresBytes.byteOffset + lowresBytes.byteLength
  )

  const hires: ArrayBuffer[] = []
  const hiresPalette = [
    'minecraft:air',
    'minecraft:stone',
    'minecraft:dirt',
    'minecraft:grass_block',
    'minecraft:water'
  ]
  const height = 64
  for (let cz = 0; cz < 4; cz++) {
    for (let cx = 0; cx < 4; cx++) {
      const colY = new Int16Array(256)
      const blocks = new Uint16Array(16 * 16 * height)
      for (let lz = 0; lz < 16; lz++) {
        for (let lx = 0; lx < 16; lx++) {
          const top = Math.min(
            height - 2,
            Math.max(
              8,
              Math.round(
                32 + Math.sin((cx * 16 + lx) * 0.12) * 8 + Math.cos((cz * 16 + lz) * 0.12) * 8
              )
            )
          )
          colY[lz * 16 + lx] = top
          for (let ly = 0; ly <= top; ly++) {
            const b = ly === top ? 3 : ly > top - 4 ? 2 : 1
            blocks[(ly * 16 + lz) * 16 + lx] = b
          }
        }
      }
      const bytes = encodeHiresChunk({
        cx,
        cz,
        minY: 0,
        height,
        palette: hiresPalette,
        surfaceY: colY,
        blocks
      })
      hires.push(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
    }
  }
  return { lowres, hires }
}

function makeNodeParserWorker(schematicUrl: string): ParserWorkerLike {
  const code = `
    import { parentPort } from 'node:worker_threads';
    import { readSchematic } from ${JSON.stringify(schematicUrl)};
    parentPort.on('message', async (msg) => {
      if (msg.type !== 'parse') return;
      try {
        const s = await readSchematic(msg.buffer);
        parentPort.postMessage(
          { type: 'ok', id: msg.id, min: s.min, size: s.size, palette: s.palette, data: s.data },
          [s.data.buffer]
        );
      } catch (err) {
        parentPort.postMessage({ type: 'error', id: msg.id, message: err instanceof Error ? err.message : String(err) });
      }
    });
  `
  const nw = new NodeWorker(code, { eval: true })
  const adapter: ParserWorkerLike = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(msg: SchematicWorkerRequest, transfer?: Transferable[]) {
      nw.postMessage(msg, transfer as unknown as import('node:worker_threads').Transferable[])
    },
    terminate() {
      void nw.terminate()
    }
  }
  nw.on('message', (data: SchematicWorkerResponse) => {
    adapter.onmessage?.({ data } as MessageEvent<SchematicWorkerResponse>)
  })
  nw.on('error', (err: Error) => {
    adapter.onerror?.({ message: err.message } as ErrorEvent)
  })
  return adapter
}

function makeNodeMesherWorker(mesherCoreUrl: string): MesherWorkerLike {
  const code = `
    import { registerHooks } from 'node:module';
    import { existsSync } from 'node:fs';
    import { fileURLToPath } from 'node:url';
    import { parentPort } from 'node:worker_threads';
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\\.[a-z0-9]+$/i.test(specifier) && context.parentURL) {
          const candidate = new URL(specifier + '.ts', context.parentURL);
          if (existsSync(fileURLToPath(candidate))) {
            return nextResolve(candidate.href, context);
          }
        }
        return nextResolve(specifier, context);
      }
    });
    const { ChunkMesherEngine } = await import(${JSON.stringify(mesherCoreUrl)});
    const engine = new ChunkMesherEngine();
    parentPort.on('message', (msg) => {
      if (msg.type === 'initPack') {
        engine.registerPack(msg.resources);
        return;
      }
      if (msg.type !== 'mesh') return;
      try {
        const result = engine.meshSlice(msg.slice, msg.packId, msg.colors);
        const transfer = result.buckets.map((b) => b.vertices.buffer);
        parentPort.postMessage({ type: 'ok', id: msg.id, result }, transfer);
      } catch (err) {
        parentPort.postMessage({ type: 'error', id: msg.id, message: err instanceof Error ? err.message : String(err) });
      }
    });
  `
  const nw = new NodeWorker(code, { eval: true })
  const adapter: MesherWorkerLike = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(msg: ChunkMesherWorkerRequest, transfer?: Transferable[]) {
      nw.postMessage(msg, transfer as unknown as import('node:worker_threads').Transferable[])
    },
    terminate() {
      void nw.terminate()
    }
  }
  nw.on('message', (data: ChunkMesherWorkerResponse) => {
    adapter.onmessage?.({ data } as MessageEvent<ChunkMesherWorkerResponse>)
  })
  nw.on('error', (err: Error) => {
    adapter.onerror?.({ message: err.message } as ErrorEvent)
  })
  return adapter
}

async function measureMainThreadMaxStall(fn: () => Promise<void>): Promise<{
  elapsedMs: number
  maxStallMs: number
}> {
  // Use setImmediate ticks instead of setInterval to avoid Windows' 15.6 ms system timer granularity
  let maxStallMs = 0
  let running = true
  let last = performance.now()
  let handle: NodeJS.Immediate
  const tick = (): void => {
    const now = performance.now()
    const gap = now - last
    if (gap > maxStallMs) maxStallMs = gap
    last = now
    if (running) handle = setImmediate(tick)
  }
  handle = setImmediate(tick)
  const t0 = performance.now()
  try {
    await fn()
  } finally {
    running = false
    clearImmediate(handle)
    const end = performance.now()
    const tail = end - last
    if (tail > maxStallMs) maxStallMs = tail
  }
  return { elapsedMs: performance.now() - t0, maxStallMs }
}

export async function run(repoRoot: string, argv: string[]): Promise<void> {
  const opts = parseCliArgs(argv)
  const warmup = opts.warmup ?? 2
  const samples = opts.samples ?? 5

  const largeGrid = makeSyntheticGrid([64, 48, 64], 42)
  const largeLitematic = encodeLitematic(largeGrid)
  const mediumGrid = makeSyntheticGrid([48, 32, 48], 84)
  const mediumSchem = encodeSpongeSchem(mediumGrid)
  const fourVersions = [1, 2, 3, 4].map((v) =>
    encodeLitematic(makeSyntheticGrid([48, 32, 48], 100 + v))
  )
  const world = makeWorldFixtures()

  const scenarios: BenchScenarioResult[] = []

  // 1. Large schematic parsing (.litematic & .schem)
  const litematicVoxels = largeGrid.size[0] * largeGrid.size[1] * largeGrid.size[2]
  const parseLitematic = await measureMetric({
    name: 'parse .litematic',
    unit: 'ms',
    direction: 'lower-is-better',
    warmup,
    samples,
    run: async () => {
      const t0 = performance.now()
      await readSchematic(largeLitematic)
      return performance.now() - t0
    }
  })

  const parseSchem = await measureMetric({
    name: 'parse .schem',
    unit: 'ms',
    direction: 'lower-is-better',
    warmup,
    samples,
    run: async () => {
      const t0 = performance.now()
      await readSchematic(mediumSchem)
      return performance.now() - t0
    }
  })

  scenarios.push({
    id: 'schematic-parse',
    title: 'Large schematic parsing (.litematic 64×48×64, .schem 48×32×48)',
    params: {
      litematicVoxels,
      litematicBytes: largeLitematic.byteLength,
      schemVoxels: mediumGrid.size[0] * mediumGrid.size[1] * mediumGrid.size[2],
      schemBytes: mediumSchem.byteLength
    },
    metrics: [
      parseLitematic,
      {
        name: 'litematic parse throughput',
        unit: 'Mvox/s',
        direction: 'higher-is-better',
        warm: summarizeSamples(
          parseLitematic.warm.samples.map((ms) => (ms > 0 ? litematicVoxels / (ms * 1000) : 0))
        )
      },
      parseSchem
    ]
  })

  // 1b. Off-thread worker pool parsing & main-thread interaction latency (4× 64×48×64 concurrent)
  const schematicModuleUrl = pathToFileURL(
    resolve(repoRoot, 'src/renderer/src/entities/viewer/lib/render/schematic.ts')
  ).href
  const fourLarge = [1, 2, 3, 4].map((v) =>
    encodeLitematic(makeSyntheticGrid([64, 48, 64], 200 + v))
  )
  const workerPool = new SchematicParserPool({
    maxWorkers: 2,
    idleTimeoutMs: 0,
    createWorker: () => makeNodeParserWorker(schematicModuleUrl)
  })
  try {
    const mainThreadStalls: number[] = []
    const mainThreadBatch = await measureMetric({
      name: '4× large parse (main thread)',
      unit: 'ms',
      direction: 'lower-is-better',
      warmup: 1,
      samples,
      run: async (phase) => {
        const res = await measureMainThreadMaxStall(async () => {
          await Promise.all(fourLarge.map((b) => readSchematic(b)))
        })
        if (phase === 'warm') mainThreadStalls.push(res.maxStallMs)
        return res.elapsedMs
      }
    })

    const workerStalls: number[] = []
    const workerBatch = await measureMetric({
      name: '4× large parse (worker pool, transferable)',
      unit: 'ms',
      direction: 'lower-is-better',
      warmup: 1,
      samples,
      run: async (phase) => {
        const res = await measureMainThreadMaxStall(async () => {
          await Promise.all(fourLarge.map((b) => workerPool.parse(b)))
        })
        if (phase === 'warm') workerStalls.push(res.maxStallMs)
        return res.elapsedMs
      }
    })

    scenarios.push({
      id: 'schematic-worker-parse',
      title: 'Off-thread worker pool parsing & main-thread stall (4× 64×48×64 .litematic)',
      params: {
        versions: 4,
        voxelsPerVersion: litematicVoxels,
        workers: 2
      },
      metrics: [
        mainThreadBatch,
        workerBatch,
        {
          name: 'main-thread max stall (inline)',
          unit: 'ms',
          direction: 'lower-is-better',
          warm: summarizeSamples(mainThreadStalls)
        },
        {
          name: 'main-thread max stall (worker pool)',
          unit: 'ms',
          direction: 'lower-is-better',
          warm: summarizeSamples(workerStalls)
        }
      ]
    })
  } finally {
    workerPool.dispose()
  }

  // 2. Chunked meshing & incremental brush edits
  const mats = [0, 1, 2, 3].map(() => new THREE.MeshBasicMaterial())
  const chunkCount = largeGrid.size.reduce((acc, n) => acc * Math.ceil(n / 16), 1)
  let emittedQuads = 0
  let peakMeshHeapMB = 0

  try {
    const meshBuild = await measureMetric({
      name: 'full chunked mesh build',
      unit: 'ms',
      direction: 'lower-is-better',
      warmup,
      samples,
      run: async () => {
        const group = new THREE.Group()
        const mesher = new Mesher(largeGrid, null, null)
        const before = process.memoryUsage().heapUsed
        const t0 = performance.now()
        await mesher.build(group, mats)
        const elapsed = performance.now() - t0
        const after = process.memoryUsage().heapUsed
        peakMeshHeapMB = Math.max(peakMeshHeapMB, Math.max(0, (after - before) / 1048576))
        emittedQuads = disposeGroup(group).quads
        return elapsed
      }
    })

    // Incremental 3x3x3 brush edits crossing chunk boundaries
    const editGrid: Schematic = {
      ...largeGrid,
      palette: [...largeGrid.palette],
      data: new Uint16Array(largeGrid.data)
    }
    const editGroup = new THREE.Group()
    const editMesher = new Mesher(editGrid, null, null)
    await editMesher.build(editGroup, mats)

    const brushMetric = await measureMetric({
      name: 'brush edit remesh (3×3×3 at boundary)',
      unit: 'ms',
      direction: 'lower-is-better',
      warmup: 3,
      samples: Math.max(samples, 15),
      run: (_phase, idx) => {
        const cx = 15 + (idx % 2) * 16
        const cy = 15
        const cz = 15 + ((idx >>> 1) % 2) * 16
        const block = idx % 2 === 0 ? 'minecraft:cobblestone' : 'minecraft:stone_bricks'
        const cells: Vec3[] = []
        const t0 = performance.now()
        for (let dy = -1; dy <= 1; dy++)
          for (let dz = -1; dz <= 1; dz++)
            for (let dx = -1; dx <= 1; dx++) {
              setBlock(editGrid, cx + dx, cy + dy, cz + dz, block)
              cells.push([cx + dx, cy + dy, cz + dz])
            }
        editMesher.rebuild(editGroup, mats, cells)
        return performance.now() - t0
      }
    })
    disposeGroup(editGroup)

    scenarios.push({
      id: 'viewer-meshing',
      title: 'Large schematic chunked meshing and brush edits (64×48×64)',
      params: { chunks: chunkCount, emittedQuads },
      metrics: [
        meshBuild,
        {
          name: 'mesh chunk throughput',
          unit: 'chunks/s',
          direction: 'higher-is-better',
          warm: summarizeSamples(
            meshBuild.warm.samples.map((ms) => (ms > 0 ? (chunkCount / ms) * 1000 : 0))
          )
        },
        {
          name: 'mesh quad throughput',
          unit: 'kquads/s',
          direction: 'higher-is-better',
          warm: summarizeSamples(
            meshBuild.warm.samples.map((ms) => (ms > 0 ? emittedQuads / ms : 0))
          )
        },
        brushMetric,
        {
          name: 'peak mesh heap delta',
          unit: 'MB',
          direction: 'lower-is-better',
          warm: summarizeSamples([peakMeshHeapMB])
        }
      ]
    })

    // 3. Four-version concurrent comparison load (inline vs bounded background worker pool)
    let peakCompareHeapMB = 0
    const compareInlineStalls: number[] = []
    const compareLoad = await measureMetric({
      name: '4-version parse + mesh (inline)',
      unit: 'ms',
      direction: 'lower-is-better',
      warmup: 1,
      samples,
      run: async (phase) => {
        const before = process.memoryUsage().heapUsed
        const groups: THREE.Group[] = []
        const res = await measureMainThreadMaxStall(async () => {
          for (const buf of fourVersions) {
            const parsed = await readSchematic(buf)
            const group = new THREE.Group()
            await new Mesher(parsed, null, null).build(group, mats)
            groups.push(group)
          }
        })
        const after = process.memoryUsage().heapUsed
        peakCompareHeapMB = Math.max(peakCompareHeapMB, Math.max(0, (after - before) / 1048576))
        if (phase === 'warm') compareInlineStalls.push(res.maxStallMs)
        for (const g of groups) disposeGroup(g)
        return res.elapsedMs
      }
    })

    const mesherCoreUrl = pathToFileURL(
      resolve(repoRoot, 'src/renderer/src/entities/viewer/lib/render/mesher-core.ts')
    ).href
    const meshPool = new ChunkMesherPool({
      maxWorkers: 4,
      idleTimeoutMs: 0,
      createWorker: () => makeNodeMesherWorker(mesherCoreUrl)
    })
    const parsePool = new SchematicParserPool({
      maxWorkers: 2,
      idleTimeoutMs: 0,
      createWorker: () => makeNodeParserWorker(schematicModuleUrl)
    })

    let peakCompareWorkerHeapMB = 0
    const compareWorkerStalls: number[] = []
    const singleWorkerStalls: number[] = []
    const mountFrameTimes: number[] = []
    try {
      const singleWorkerBuild = await measureMetric({
        name: 'full chunked mesh build (worker pool, 4w)',
        unit: 'ms',
        direction: 'lower-is-better',
        warmup: 1,
        samples,
        run: async (phase) => {
          const group = new THREE.Group()
          const mesher = new Mesher(largeGrid, null, null)
          const res = await measureMainThreadMaxStall(async () => {
            await mesher.build(group, mats, undefined, undefined, { pool: meshPool })
          })
          if (phase === 'warm') singleWorkerStalls.push(res.maxStallMs)
          disposeGroup(group)
          return res.elapsedMs
        }
      })

      const compareWorkerLoad = await measureMetric({
        name: '4-version parse + mesh (bounded worker pool)',
        unit: 'ms',
        direction: 'lower-is-better',
        warmup: 1,
        samples,
        run: async (phase) => {
          const before = process.memoryUsage().heapUsed
          const groups = fourVersions.map(() => new THREE.Group())
          const res = await measureMainThreadMaxStall(async () => {
            await Promise.all(
              fourVersions.map(async (buf, i) => {
                const parsed = await parsePool.parse(buf)
                await new Mesher(parsed, null, null).build(groups[i], mats, undefined, undefined, {
                  pool: meshPool,
                  batchId: `cmp-${i}`,
                  enqueueMount: (_priority, mount) => {
                    const m0 = performance.now()
                    mount()
                    if (phase === 'warm') mountFrameTimes.push(performance.now() - m0)
                    return Promise.resolve()
                  }
                })
              })
            )
          })
          const after = process.memoryUsage().heapUsed
          peakCompareWorkerHeapMB = Math.max(
            peakCompareWorkerHeapMB,
            Math.max(0, (after - before) / 1048576)
          )
          if (phase === 'warm') compareWorkerStalls.push(res.maxStallMs)
          for (const g of groups) disposeGroup(g)
          return res.elapsedMs
        }
      })

      if (meshPool.stats().inlineFallbacks > 0) {
        throw new Error(
          `Expected ChunkMesherPool workers to run off-thread, got ${meshPool.stats().inlineFallbacks} inline fallbacks`
        )
      }

      scenarios.push({
        id: 'version-compare-4x',
        title: 'Four-version comparison load & background chunk meshing (4× 48×32×48 + 64×48×64)',
        params: { versions: 4, chunksPerVersion: 18, mesherWorkers: 4 },
        metrics: [
          singleWorkerBuild,
          {
            name: 'single build main-thread max stall (worker pool)',
            unit: 'ms',
            direction: 'lower-is-better',
            warm: summarizeSamples(singleWorkerStalls)
          },
          compareLoad,
          compareWorkerLoad,
          {
            name: '4-version main-thread max stall (inline)',
            unit: 'ms',
            direction: 'lower-is-better',
            warm: summarizeSamples(compareInlineStalls)
          },
          {
            name: '4-version main-thread max stall (worker pool)',
            unit: 'ms',
            direction: 'lower-is-better',
            warm: summarizeSamples(compareWorkerStalls)
          },
          {
            name: 'chunk mount time per chunk',
            unit: 'ms',
            direction: 'lower-is-better',
            warm: summarizeSamples(mountFrameTimes)
          },
          {
            name: 'peak heap delta (inline)',
            unit: 'MB',
            direction: 'lower-is-better',
            warm: summarizeSamples([peakCompareHeapMB])
          },
          {
            name: 'peak heap delta (worker pool)',
            unit: 'MB',
            direction: 'lower-is-better',
            warm: summarizeSamples([peakCompareWorkerHeapMB])
          }
        ]
      })
    } finally {
      meshPool.dispose()
      parsePool.dispose()
    }
  } finally {
    mats.forEach((m) => m.dispose())
  }

  // 4. World traversal chunk meshing (LOD-1 region + 16 hires chunks)
  let lowresQuads = 0
  const lowresMetric = await measureMetric({
    name: 'world lowres tile mesh (256×256)',
    unit: 'ms',
    direction: 'lower-is-better',
    warmup,
    samples,
    run: () => {
      const t0 = performance.now()
      const res = meshLowres(1, world.lowres, 0)
      const elapsed = performance.now() - t0
      lowresQuads = res.terrain.quadCount + res.water.quadCount
      return elapsed
    }
  })

  let hiresQuads = 0
  const hiresMetric = await measureMetric({
    name: 'world hires batch mesh (16 chunks)',
    unit: 'ms',
    direction: 'lower-is-better',
    warmup,
    samples,
    run: () => {
      const t0 = performance.now()
      let q = 0
      for (let i = 0; i < world.hires.length; i++) {
        const res = meshHires(i, world.hires[i])
        q += res.buckets.reduce((sum, b) => sum + b.quadCount, 0)
      }
      const elapsed = performance.now() - t0
      hiresQuads = q
      return elapsed
    }
  })

  scenarios.push({
    id: 'world-traversal',
    title: 'World map terrain chunk meshing (1 lowres region + 16 hires chunks)',
    params: { lowresQuads, hiresQuads, hiresChunks: world.hires.length },
    metrics: [
      lowresMetric,
      hiresMetric,
      {
        name: 'hires chunk throughput',
        unit: 'chunks/s',
        direction: 'higher-is-better',
        warm: summarizeSamples(
          hiresMetric.warm.samples.map((ms) => (ms > 0 ? (world.hires.length / ms) * 1000 : 0))
        )
      }
    ]
  })

  const report: BenchReport = {
    schemaVersion: 1,
    product: 'minecraft',
    suite: 'viewer',
    timestamp: new Date().toISOString(),
    hardware: collectHardwareMetadata(repoRoot),
    config: { warmup, samples },
    scenarios
  }

  writeBenchReport(repoRoot, report, opts.out, opts.json)
}
