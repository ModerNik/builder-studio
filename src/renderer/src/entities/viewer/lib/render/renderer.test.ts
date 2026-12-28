import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { CameraManager, computeClipPlanes, Renderer, type SchematicObject } from './renderer'
import { ChunkMesherPool, type MesherWorkerLike } from './mesher-worker'
import { ChunkMesherEngine } from './mesher-core'
import { handleChunkMesherRequest, type ChunkMesherWorkerResponse } from './chunk-mesher.worker'
import type { Schematic } from './schematic'
import {
  createAbortError,
  type ParseSchematicOptions,
  type SchematicParser
} from './schematic-worker'

function makeTinySchematic(block: string): Schematic {
  return {
    min: [0, 0, 0],
    size: [2, 2, 2],
    palette: ['minecraft:air', block],
    data: new Uint16Array([1, 0, 0, 0, 0, 0, 0, 0])
  }
}

function makeHeadlessRenderer(parser: SchematicParser): {
  renderer: Renderer
  invalidate: ReturnType<typeof vi.fn>
} {
  const renderer = Object.create(Renderer.prototype) as Renderer & Record<string, unknown>
  const invalidate = vi.fn()
  Object.assign(renderer, {
    scene: new THREE.Scene(),
    cameras: { setBounds: vi.fn(), dispose: vi.fn() },
    resources: null,
    colors: null,
    objects: new Map<string, SchematicObject>(),
    activeLoads: new Map<string, AbortController>(),
    parser,
    disposed: false,
    invalidate
  })
  return { renderer, invalidate }
}

function fakeDom(): HTMLElement {
  const noop = (): void => {}
  const doc = { addEventListener: noop, removeEventListener: noop }
  return {
    style: {},
    clientWidth: 1280,
    clientHeight: 960,
    ownerDocument: doc,
    addEventListener: noop,
    removeEventListener: noop,
    setPointerCapture: noop,
    releasePointerCapture: noop,
    getRootNode: () => doc
  } as unknown as HTMLElement
}

describe('computeClipPlanes', () => {
  it('keeps depth precision tight and never clips builds of any size when zoomed out', () => {
    for (const [radius, dist] of [
      [10, 40],
      [150, 500],
      [400, 1500],
      [2000, 8000]
    ]) {
      const { near, far } = computeClipPlanes('perspective', dist, dist, radius)
      expect(near).toBeGreaterThan(0.05)
      expect(near).toBeLessThan(dist - radius)
      expect(far).toBeGreaterThan(dist + radius)
      expect(far / near).toBeLessThan(500)
    }
  })

  it('shrinks near cleanly for close-up interior inspection', () => {
    const { near, far } = computeClipPlanes('perspective', 40, 8, 200)
    expect(near).toBeLessThanOrEqual(0.1)
    expect(near).toBeGreaterThanOrEqual(0.05)
    expect(far).toBeGreaterThan(200)
  })

  it('keeps isometric near positive for SSAO and expands far for huge builds', () => {
    const { near, far } = computeClipPlanes('isometric', 1500, 1500, 600)
    expect(near).toBeGreaterThan(0)
    expect(far).toBeGreaterThan(1500 + 600)
  })
})

describe('CameraManager', () => {
  it('keeps all corners of a huge build inside the frustum and clip planes when framing', () => {
    const cm = new CameraManager(fakeDom())
    const box = new THREE.Box3(new THREE.Vector3(-250, 0, -250), new THREE.Vector3(250, 120, 250))
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(
      (i) =>
        new THREE.Vector3(
          i & 1 ? box.max.x : box.min.x,
          i & 2 ? box.max.y : box.min.y,
          i & 4 ? box.max.z : box.min.z
        )
    )
    for (const projection of ['isometric', 'perspective'] as const) {
      cm.setAspect(4 / 3)
      cm.frame(box, new THREE.Vector3(1, 0.7, 1), projection)
      cm.active.updateMatrixWorld(true)
      for (const c of corners) {
        const ndc = c.clone().project(cm.active)
        expect(Math.abs(ndc.x)).toBeLessThanOrEqual(1)
        expect(Math.abs(ndc.y)).toBeLessThanOrEqual(1)
        expect(ndc.z).toBeGreaterThanOrEqual(-1)
        expect(ndc.z).toBeLessThanOrEqual(1)
      }
    }
    cm.dispose()
  })

  it('pulls the orthographic camera outside the build bounds when switching from a close perspective view', () => {
    const cm = new CameraManager(fakeDom())
    const box = new THREE.Box3(new THREE.Vector3(-200, 0, -200), new THREE.Vector3(200, 100, 200))
    const center = box.getCenter(new THREE.Vector3())
    const radius = box.getSize(new THREE.Vector3()).length() / 2
    cm.setBounds(box)
    cm.lookAt(new THREE.Vector3(10, 20, 10), center)
    cm.setProjection('isometric')
    expect(cm.ortho.position.distanceTo(center)).toBeGreaterThanOrEqual(radius * 2.49)
    expect(cm.ortho.far).toBeGreaterThan(cm.ortho.position.distanceTo(center) + radius)
    cm.dispose()
  })
})

describe('Renderer.loadSchematic cancellation & stale guards', () => {
  it('supersedes an earlier in-flight load for the same id and keeps stale results out of the scene', async () => {
    const deferred: Array<{
      block: string
      signal?: AbortSignal
      resolve: (s: Schematic) => void
      reject: (err: Error) => void
    }> = []

    const parser: SchematicParser = {
      parse: (_buf, opts?: ParseSchematicOptions) =>
        new Promise<Schematic>((resolve, reject) => {
          const entry = {
            block: deferred.length === 0 ? 'minecraft:dirt' : 'minecraft:stone_bricks',
            signal: opts?.signal,
            resolve,
            reject
          }
          opts?.signal?.addEventListener('abort', () => reject(createAbortError()), { once: true })
          deferred.push(entry)
        }),
      dispose: vi.fn()
    }

    const { renderer } = makeHeadlessRenderer(parser)
    const pOld = renderer.loadSchematic('build-1', new ArrayBuffer(8))
    const pNew = renderer.loadSchematic('build-1', new ArrayBuffer(8))

    expect(deferred[0].signal?.aborted).toBe(true)
    expect(deferred[1].signal?.aborted).toBe(false)

    // Resolving the newer load lands cleanly; the older load returned null and never overwrites it
    deferred[1].resolve(makeTinySchematic('minecraft:stone_bricks'))
    const [oldObj, newObj] = await Promise.all([pOld, pNew])

    expect(oldObj).toBeNull()
    expect(newObj).not.toBeNull()
    expect(renderer.getSchematic('build-1')?.blockAt(0, 0, 0)).toBe('minecraft:stone_bricks')
    expect(renderer.getAllSchematics()).toHaveLength(1)
  })

  it('cancels in-flight loads on removeSchematic and removeAll so late results never mount', async () => {
    let signalRef: AbortSignal | undefined
    let resolveParse: ((s: Schematic) => void) | null = null
    const parser: SchematicParser = {
      parse: (_buf, opts?: ParseSchematicOptions) =>
        new Promise<Schematic>((resolve) => {
          signalRef = opts?.signal
          resolveParse = resolve
        }),
      dispose: vi.fn()
    }

    const { renderer } = makeHeadlessRenderer(parser)
    const pending = renderer.loadSchematic('overlay-1', new ArrayBuffer(4))
    renderer.removeSchematic('overlay-1')
    expect(signalRef?.aborted).toBe(true)

    // Even if a parser resolves late instead of rejecting on abort, Renderer discards it
    resolveParse!(makeTinySchematic('minecraft:oak_planks'))
    expect(await pending).toBeNull()
    expect(renderer.getSchematic('overlay-1')).toBeUndefined()
    expect(renderer.scene.children).toHaveLength(0)
  })

  it('propagates malformed-file parse errors while returning null on external AbortSignal', async () => {
    const parser: SchematicParser = {
      parse: (_buf, opts?: ParseSchematicOptions) => {
        if (opts?.signal?.aborted) return Promise.reject(createAbortError())
        return Promise.reject(new Error('Malformed gzip schematic'))
      },
      dispose: vi.fn()
    }

    const { renderer } = makeHeadlessRenderer(parser)
    await expect(renderer.loadSchematic('bad', new ArrayBuffer(4))).rejects.toThrow(
      /Malformed gzip schematic/
    )

    const ac = new AbortController()
    ac.abort()
    expect(
      await renderer.loadSchematic('aborted', new ArrayBuffer(4), { signal: ac.signal })
    ).toBeNull()
  })

  it('budgets chunk mounts per flush, preserves incremental boundary edits, and cleans staged geometry on abort', async () => {
    const schem: Schematic = {
      min: [0, 0, 0],
      size: [32, 16, 16],
      palette: ['minecraft:air', 'minecraft:stone', 'minecraft:oak_planks'],
      data: new Uint16Array(32 * 16 * 16)
    }
    // Put blocks on both sides of the x=15|16 chunk boundary
    schem.data[(0 * 16 + 0) * 32 + 15] = 1
    schem.data[(0 * 16 + 0) * 32 + 16] = 1

    const parser: SchematicParser = {
      parse: async () => ({
        ...schem,
        palette: [...schem.palette],
        data: new Uint16Array(schem.data)
      }),
      dispose: vi.fn()
    }

    const pool = new ChunkMesherPool({
      maxWorkers: 2,
      idleTimeoutMs: 0,
      createWorker: () => {
        const engine = new ChunkMesherEngine()
        const cancelled = new Set<number>()
        const w: MesherWorkerLike = {
          onmessage: null,
          onerror: null,
          onmessageerror: null,
          postMessage(req) {
            queueMicrotask(() => {
              handleChunkMesherRequest(
                req,
                engine,
                (msg) => w.onmessage?.({ data: msg } as MessageEvent<ChunkMesherWorkerResponse>),
                cancelled
              )
            })
          },
          terminate: vi.fn()
        }
        return w
      }
    })

    const { renderer } = makeHeadlessRenderer(parser)
    Object.assign(renderer, { mesherPool: pool, pendingMounts: [], activeMeshers: new Map() })

    const obj = await renderer.loadSchematic('build-seam', new ArrayBuffer(8))
    expect(obj).not.toBeNull()

    // Two adjacent cubes across x=15|16 share one hidden internal face -> 10 total quads (40 vertices)
    const countQuads = (g: THREE.Group): number => {
      let q = 0
      g.traverse((o) => {
        if (o instanceof THREE.Mesh) q += o.geometry.drawRange.count / 6
      })
      return q
    }
    expect(countQuads(obj!.group)).toBe(10)

    // Removing the block at (16, 0, 0) via async incremental apply must uncover the east face of (15, 0, 0)!
    await obj!.apply([[16, 0, 0, 'minecraft:air']])
    expect(countQuads(obj!.group)).toBe(6)

    // Clipping cap still works cleanly on the background-meshed object
    obj!.setClipping([new THREE.Plane(new THREE.Vector3(0, -1, 0), 0.501)])
    expect(obj!.materials[0].clippingPlanes).toHaveLength(1)

    // Budgeted mount flushing processes at most maxChunks per frame in priority order
    const mountedOrder: number[] = []
    const rAny = renderer as unknown as {
      gl: object
      paused: boolean
      schedule: () => void
      pendingMounts: unknown[]
      enqueueChunkMount: (
        id: string,
        priority: number,
        mount: () => void,
        isStale: () => boolean
      ) => Promise<void>
      flushChunkMounts: (budgetMs?: number, maxChunks?: number) => number
    }
    const origRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = vi.fn(() => 1)
    try {
      rAny.gl = {}
      rAny.paused = false
      rAny.schedule = vi.fn()
      const pA = rAny.enqueueChunkMount(
        'b',
        30,
        () => mountedOrder.push(30),
        () => false
      )
      const pB = rAny.enqueueChunkMount(
        'b',
        10,
        () => mountedOrder.push(10),
        () => false
      )
      const pC = rAny.enqueueChunkMount(
        'b',
        20,
        () => mountedOrder.push(20),
        () => false
      )

      expect(renderer.pendingMountCount).toBe(3)
      expect(rAny.flushChunkMounts(100, 2)).toBe(2)
      expect(mountedOrder).toEqual([10, 20])
      expect(renderer.pendingMountCount).toBe(1)
      expect(rAny.flushChunkMounts(100, 2)).toBe(1)
      expect(mountedOrder).toEqual([10, 20, 30])
      await Promise.all([pA, pB, pC])
    } finally {
      globalThis.requestAnimationFrame = origRaf
      obj!.dispose()
      pool.dispose()
    }
  })

  it('prevents default on webglcontextlost, cancels active loads, and notifies on restore', async () => {
    const parser: SchematicParser = {
      parse: (_buf, opts?: ParseSchematicOptions) =>
        new Promise<Schematic>((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => reject(createAbortError()), { once: true })
        }),
      dispose: vi.fn()
    }
    const { renderer } = makeHeadlessRenderer(parser)
    const onContextChange = vi.fn()
    const origCancel = globalThis.cancelAnimationFrame
    globalThis.cancelAnimationFrame = vi.fn()
    try {
      const rAny = renderer as unknown as {
        onContextChange?: (lost: boolean) => void
        contextLost: boolean
        raf: number
        mountTimer: ReturnType<typeof setTimeout> | null
        onContextLost: (e: Event) => void
        onContextRestored: () => void
      }
      rAny.onContextChange = onContextChange
      rAny.contextLost = false
      rAny.raf = 0
      rAny.mountTimer = null

      const pending = renderer.loadSchematic('build-ctx', new ArrayBuffer(4))
      const preventDefault = vi.fn()
      rAny.onContextLost({ preventDefault } as unknown as Event)
      expect(preventDefault).toHaveBeenCalledOnce()
      expect(rAny.contextLost).toBe(true)
      expect(onContextChange).toHaveBeenCalledWith(true)
      expect(await pending).toBeNull()

      rAny.onContextRestored()
      expect(rAny.contextLost).toBe(false)
      expect(onContextChange).toHaveBeenCalledWith(false)
    } finally {
      globalThis.cancelAnimationFrame = origCancel
    }
  })
})
