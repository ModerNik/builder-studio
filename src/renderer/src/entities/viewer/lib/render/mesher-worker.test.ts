import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ChunkMesherEngine,
  chunkBoundsSphere,
  extractChunkSlice,
  type ChunkMeshResult
} from './mesher-core'
import {
  handleChunkMesherRequest,
  type ChunkMesherWorkerRequest,
  type ChunkMesherWorkerResponse
} from './chunk-mesher.worker'
import {
  ChunkMesherPool,
  computeChunkPriority,
  extractCameraHint,
  type MesherWorkerLike
} from './mesher-worker'
import { Mesher, disposeChunkGeometry, ensureSharedQuadIndex } from './mesher'
import type { Resources, SerializedResources } from './resources'
import type { Schematic } from './schematic'
import { isAbortError } from './schematic-worker'

function makeMultiChunkSchematic(): Schematic {
  // 32x16x16 = 2 adjacent chunks (chunk 0: x 0..15, chunk 1: x 16..31) with blocks crossing the boundary
  const size: [number, number, number] = [32, 16, 16]
  const data = new Uint16Array(32 * 16 * 16)
  const palette = ['minecraft:air', 'minecraft:stone', 'minecraft:oak_planks', 'minecraft:glass']
  const set = (x: number, y: number, z: number, p: number): void => {
    data[(y * 16 + z) * 32 + x] = p
  }
  // Solid wall spanning x=14..17 across the x=15|16 chunk seam
  for (let y = 0; y < 4; y++) {
    for (let z = 2; z < 6; z++) {
      for (let x = 14; x <= 17; x++) {
        set(x, y, z, x < 16 ? 1 : 2)
      }
    }
  }
  set(2, 2, 2, 3)
  return { min: [-4, 10, 2], size, palette, data }
}

function makeFakeWorker(opts?: {
  delayMs?: number
  failOnFirst?: boolean
  onRequest?: (req: ChunkMesherWorkerRequest, transfer?: Transferable[]) => void
}): MesherWorkerLike {
  const engine = new ChunkMesherEngine()
  const cancelled = new Set<number>()
  const state = { maxHandledId: 0 }
  let terminated = false
  let first = true
  const timers: ReturnType<typeof setTimeout>[] = []

  const worker: MesherWorkerLike = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(req: ChunkMesherWorkerRequest, transfer?: Transferable[]) {
      if (terminated) return
      opts?.onRequest?.(req, transfer)
      if (opts?.failOnFirst && first && req.type === 'mesh') {
        first = false
        const t = setTimeout(() => {
          if (!terminated) worker.onerror?.({ message: 'worker script failed' } as ErrorEvent)
        }, opts?.delayMs ?? 2)
        timers.push(t)
        return
      }
      const run = (): void => {
        if (terminated) return
        handleChunkMesherRequest(
          req,
          engine,
          (msg) => {
            if (!terminated)
              worker.onmessage?.({ data: msg } as MessageEvent<ChunkMesherWorkerResponse>)
          },
          cancelled,
          state
        )
      }
      if (req.type === 'mesh' && (opts?.delayMs ?? 0) > 0) {
        timers.push(setTimeout(run, opts!.delayMs))
      } else {
        queueMicrotask(run)
      }
    },
    terminate() {
      terminated = true
      for (const t of timers) clearTimeout(t)
      timers.length = 0
    }
  }
  return worker
}

function makeSyntheticResources(packId: string): Resources {
  const snapshot: SerializedResources = {
    packId,
    width: 16,
    height: 16,
    cols: 1,
    cell: new Int32Array([-1]),
    uvs: {},
    rects: [],
    missing: { uv: [0, 0, 1, 1], kind: 0 },
    jsonFiles: {}
  }
  return {
    packId,
    texture: new THREE.Texture(),
    toWorkerResources: () => snapshot,
    getTextureAtlas: () => {
      throw new Error('unused')
    },
    getTextureUV: () => [0, 0, 1, 1],
    getPixelSize: () => 1 / 16,
    spriteAt: () => ({ uv: [0, 0, 1, 1], kind: 0 }),
    getBlockDefinition: () => null,
    getBlockModel: () => null
  }
}

describe('ChunkMesher worker protocol & parity', () => {
  it('matches inline meshing bit-for-bit across chunk boundaries and transfers vertex buffers', () => {
    const schem = makeMultiChunkSchematic()
    const engine = new ChunkMesherEngine()
    const workerEngine = new ChunkMesherEngine()
    const cancelled = new Set<number>()

    for (const chunkId of [0, 1]) {
      const slice = extractChunkSlice(schem, chunkId)!
      expect(slice).not.toBeNull()
      const expected = engine.meshSlice(slice, null, null)

      let posted: ChunkMesherWorkerResponse | null = null
      let transferred: Transferable[] | undefined
      handleChunkMesherRequest(
        { type: 'mesh', id: chunkId + 1, packId: null, colors: null, slice },
        workerEngine,
        (msg, transfer) => {
          posted = msg
          transferred = transfer
        },
        cancelled
      )

      expect(posted).not.toBeNull()
      const response = posted as unknown as ChunkMesherWorkerResponse
      expect(response.type).toBe('ok')
      if (response.type !== 'ok') throw new Error('expected ok')
      const actual = response.result
      expect(actual.chunkId).toBe(chunkId)
      expect(actual.buckets.length).toBe(expected.buckets.length)
      expect(transferred).toEqual(actual.buckets.map((b) => b.vertices.buffer))

      for (let i = 0; i < expected.buckets.length; i++) {
        expect(actual.buckets[i].bucket).toBe(expected.buckets[i].bucket)
        expect(actual.buckets[i].quadCount).toBe(expected.buckets[i].quadCount)
        expect(actual.buckets[i].bounds).toEqual(expected.buckets[i].bounds)
        expect(actual.buckets[i].vertices).toEqual(expected.buckets[i].vertices)
      }
    }

    // Verify chunk boundary seam faces (x=15 east face and x=16 west face) were culled cleanly:
    // The 4x4x4 solid block spans x=14..17, y=0..3, z=2..5 (surface area = 6 * 16 = 96 quads).
    // Plus 1 isolated glass cube at (2,2,2) = 6 quads -> total 102 quads across both chunks!
    const s0 = engine.meshSlice(extractChunkSlice(schem, 0)!, null, null)
    const s1 = engine.meshSlice(extractChunkSlice(schem, 1)!, null, null)
    const totalQuads =
      s0.buckets.reduce((a, b) => a + b.quadCount, 0) +
      s1.buckets.reduce((a, b) => a + b.quadCount, 0)
    expect(totalQuads).toBe(102)
  })

  it('skips completely air chunks early in extractChunkSlice', () => {
    const empty: Schematic = {
      min: [0, 0, 0],
      size: [32, 16, 16],
      palette: ['minecraft:air', 'minecraft:stone'],
      data: new Uint16Array(32 * 16 * 16)
    }
    empty.data[0] = 1
    expect(extractChunkSlice(empty, 0)).not.toBeNull()
    expect(extractChunkSlice(empty, 1)).toBeNull()
  })
})

describe('ChunkMesherPool', () => {
  const pools: ChunkMesherPool[] = []
  afterEach(() => {
    while (pools.length) pools.pop()!.dispose()
  })

  it('bounds worker concurrency across multiple simultaneous viewports and caches packs once per worker', async () => {
    const schem = makeMultiChunkSchematic()
    const res = makeSyntheticResources('shared-pack-1')
    let spawned = 0
    let maxBusyObserved = 0
    let initPackCalls = 0

    const pool = new ChunkMesherPool({
      maxWorkers: 2,
      idleTimeoutMs: 0,
      createWorker: () => {
        spawned++
        return makeFakeWorker({
          delayMs: 8,
          onRequest: (req) => {
            if (req.type === 'initPack') initPackCalls++
            maxBusyObserved = Math.max(maxBusyObserved, pool.stats().busyWorkers)
          }
        })
      }
    })
    pools.push(pool)

    const mats = [0, 1, 2, 3].map(() => new THREE.MeshBasicMaterial())
    const groups = [0, 1, 2, 3].map(() => new THREE.Group())

    // Simulate 4 comparison viewports meshing concurrently against the same shared pool
    const results = await Promise.all(
      groups.map((g, i) =>
        new Mesher(schem, res, null).build(g, mats, undefined, undefined, {
          pool,
          batchId: `viewport-${i}`
        })
      )
    )

    expect(results).toEqual([true, true, true, true])
    expect(spawned).toBeLessThanOrEqual(2)
    expect(maxBusyObserved).toBeLessThanOrEqual(2)
    // Pack was initialized at most once per worker (2 workers, NOT 4 viewports * 2 chunks = 8!)
    expect(initPackCalls).toBeLessThanOrEqual(spawned)
    expect(initPackCalls).toBeGreaterThanOrEqual(1)

    for (const g of groups) {
      g.traverse((o) => o instanceof THREE.Mesh && disposeChunkGeometry(o.geometry))
    }
    mats.forEach((m) => m.dispose())
    res.texture.dispose()
  })

  it('prioritizes frustum-visible, nearer, and higher-tier chunks and supports live reprioritization', async () => {
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 500)
    cam.position.set(0, 8, 40)
    cam.lookAt(0, 8, 0)
    cam.updateMatrixWorld(true)

    const hint = extractCameraHint(cam, 1)!
    const nearInFrustum = computeChunkPriority([0, 8, 0], 8, hint)
    const farInFrustum = computeChunkPriority([0, 8, -40], 8, hint)
    const behindCamera = computeChunkPriority([0, 8, 80], 8, hint)
    const editTier = computeChunkPriority([0, 8, 80], 8, { ...hint, tier: 0 })

    expect(nearInFrustum).toBeLessThan(farInFrustum)
    expect(farInFrustum).toBeLessThan(behindCamera)
    expect(editTier).toBeLessThan(nearInFrustum)

    // Verify queue dispatches highest priority first and honors reprioritizeBatch
    const order: number[] = []
    const pendingResolvers: Array<() => void> = []
    const pool = new ChunkMesherPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => {
        const w: MesherWorkerLike = {
          onmessage: null,
          onerror: null,
          onmessageerror: null,
          postMessage(req) {
            if (req.type !== 'mesh') return
            order.push(req.slice.chunkId)
            pendingResolvers.push(() => {
              const msg: ChunkMesherWorkerResponse = {
                type: 'ok',
                id: req.id,
                result: { chunkId: req.slice.chunkId, buckets: [] }
              }
              w.onmessage?.({ data: msg } as MessageEvent<ChunkMesherWorkerResponse>)
            })
          },
          terminate: vi.fn()
        }
        return w
      }
    })
    pools.push(pool)

    const schem = makeMultiChunkSchematic()
    const s0 = extractChunkSlice(schem, 0)!
    const s1 = extractChunkSlice(schem, 1)!

    // Job 0 occupies the single worker; jobs 10 & 20 wait in the queue
    const p0 = pool.meshChunk({ ...s0, chunkId: 0 }, null, null, { priority: 50, batchId: 'b1' })
    const pFar = pool.meshChunk({ ...s1, chunkId: 10 }, null, null, {
      priority: 100,
      batchId: 'b1',
      sphere: { center: [100, 0, 0], radius: 8 }
    })
    const pNear = pool.meshChunk({ ...s0, chunkId: 20 }, null, null, {
      priority: 200,
      batchId: 'b1',
      sphere: { center: [0, 0, 0], radius: 8 }
    })

    // Reprioritize batch so camera is now right next to chunk 20 (center [0,0,0])!
    pool.reprioritizeBatch('b1', {
      cameraPos: [0, 0, 5],
      cameraDir: [0, 0, -1],
      tier: 1
    })

    // Release jobs one by one
    while (pendingResolvers.length > 0 || pool.stats().queued > 0 || pool.stats().busyWorkers > 0) {
      const next = pendingResolvers.shift()
      if (next) next()
      await Promise.resolve()
    }
    await Promise.all([p0, pFar, pNear])

    expect(order).toEqual([0, 20, 10])
  })

  it('cancels queued and in-flight jobs cleanly and falls back inline if worker boot fails', async () => {
    const schem = makeMultiChunkSchematic()
    const pool = new ChunkMesherPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => makeFakeWorker({ delayMs: 25 })
    })
    pools.push(pool)

    const ac = new AbortController()
    const p1 = pool.meshChunk(extractChunkSlice(schem, 0)!, null, null, {
      signal: ac.signal,
      batchId: 'cancel-me'
    })
    const p2 = pool.meshChunk(extractChunkSlice(schem, 1)!, null, null, {
      signal: ac.signal,
      batchId: 'cancel-me'
    })
    ac.abort()

    const [r1, r2] = await Promise.allSettled([p1, p2])
    expect(r1.status).toBe('rejected')
    expect(r2.status).toBe('rejected')
    expect(isAbortError((r1 as PromiseRejectedResult).reason)).toBe(true)
    expect(isAbortError((r2 as PromiseRejectedResult).reason)).toBe(true)
    expect(pool.stats().queued).toBe(0)

    // Boot-failure fallback pool
    const fallbackPool = new ChunkMesherPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => makeFakeWorker({ delayMs: 2, failOnFirst: true })
    })
    pools.push(fallbackPool)

    const res: ChunkMeshResult = await fallbackPool.meshChunk(
      extractChunkSlice(schem, 0)!,
      null,
      null,
      { fallbackSlice: () => extractChunkSlice(schem, 0) }
    )
    expect(res.chunkId).toBe(0)
    expect(res.buckets.length).toBeGreaterThan(0)
    expect(fallbackPool.stats().inlineFallbacks).toBe(1)
  })

  it('finishes a build that replaces a cancelled one', async () => {
    const pool = new ChunkMesherPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => makeFakeWorker({ delayMs: 5 })
    })
    pools.push(pool)
    const schem = makeMultiChunkSchematic()
    const mats = [0, 1, 2, 3].map(() => new THREE.MeshBasicMaterial())
    const ac = new AbortController()
    const old = new Mesher(schem, null, null).build(new THREE.Group(), mats, undefined, undefined, {
      pool,
      signal: ac.signal
    })
    ac.abort()
    const group = new THREE.Group()
    const next = new Mesher(schem, null, null).build(group, mats, undefined, undefined, { pool })

    expect(await old).toBe(false)
    expect(await next).toBe(true)
    expect(group.children.length).toBeGreaterThan(0)
  })

  it('reclaims idle workers after idleTimeoutMs and preserves shared quad index on chunk disposal', async () => {
    vi.useFakeTimers()
    try {
      const terminated = vi.fn()
      const pool = new ChunkMesherPool({
        maxWorkers: 1,
        idleTimeoutMs: 50,
        createWorker: () => {
          const w = makeFakeWorker()
          const orig = w.terminate.bind(w)
          w.terminate = () => {
            terminated()
            orig()
          }
          return w
        }
      })
      pools.push(pool)

      const schem = makeMultiChunkSchematic()
      await pool.meshChunk(extractChunkSlice(schem, 0)!, null, null)
      expect(pool.stats().activeWorkers).toBe(1)

      await vi.advanceTimersByTimeAsync(60)
      expect(terminated).toHaveBeenCalledTimes(1)
      expect(pool.stats().activeWorkers).toBe(0)
    } finally {
      vi.useRealTimers()
    }

    // Shared quad index survives chunk geometry disposal intact
    const shared = ensureSharedQuadIndex(16)
    const g1 = new THREE.BufferGeometry()
    g1.setIndex(shared)
    g1.userData.sharedIndex = true
    const g2 = new THREE.BufferGeometry()
    g2.setIndex(shared)
    g2.userData.sharedIndex = true

    disposeChunkGeometry(g1)
    expect(g1.index).toBeNull()
    expect(g2.index).toBe(shared)
    expect(shared.array.length).toBeGreaterThanOrEqual(16 * 6)
    disposeChunkGeometry(g2)
  })

  it('computes accurate chunk bounding spheres for multi-chunk schematics', () => {
    const s0 = chunkBoundsSphere([0, 0, 0], [32, 16, 16], 0)
    const s1 = chunkBoundsSphere([0, 0, 0], [32, 16, 16], 1)
    expect(s0.center).toEqual([7.5, 7.5, 7.5])
    expect(s1.center).toEqual([23.5, 7.5, 7.5])
    expect(s0.radius).toBeCloseTo(0.5 * Math.hypot(16, 16, 16), 5)
  })
})
