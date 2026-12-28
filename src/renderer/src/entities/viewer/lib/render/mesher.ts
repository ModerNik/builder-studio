import * as THREE from 'three'
import {
  BUCKETS,
  CHUNK,
  ChunkMesherEngine,
  DIRS,
  STRIDE,
  VertexBuf,
  buildBlockInfo,
  buildBlockTemplate,
  buildQuadIndices,
  chunkBoundsSphere,
  extractChunkSlice,
  needsFaceCull,
  type BlockColorMap,
  type BlockInfo,
  type BucketGeometryBuffer,
  type ChunkMeshResult,
  type Template
} from './mesher-core'
import {
  computeChunkPriority,
  extractCameraHint,
  getDefaultChunkMesher,
  type ChunkMesher,
  type ChunkPriorityHint
} from './mesher-worker'
import { CUTOUT, OPAQUE, type Resources } from './resources'
import type { Schematic, Vec3 } from './schematic'
import { isAbortError } from './schematic-worker'

export { BUCKETS, type BlockColorMap }

const INITIAL_SHARED_QUADS = 32768
let sharedQuadIndex: THREE.BufferAttribute | null = null
let sharedQuadIndexCapacity = 0

/** Return a shared GPU quad index BufferAttribute covering at least `quadCount` quads. */
export function ensureSharedQuadIndex(quadCount: number): THREE.BufferAttribute {
  if (sharedQuadIndex && quadCount <= sharedQuadIndexCapacity) {
    return sharedQuadIndex
  }
  const nextQuads = Math.max(quadCount, sharedQuadIndexCapacity * 2, INITIAL_SHARED_QUADS)
  sharedQuadIndex = new THREE.BufferAttribute(buildQuadIndices(nextQuads), 1)
  sharedQuadIndexCapacity = nextQuads
  return sharedQuadIndex
}

/** Dispose a BufferGeometry while detaching any shared quad index so it is never freed from WebGL. */
export function disposeChunkGeometry(geo: THREE.BufferGeometry): void {
  if (geo.userData?.sharedIndex) geo.setIndex(null)
  geo.dispose()
}

/** Build a Three.js BufferGeometry directly from a worker/inline `BucketGeometryBuffer` (zero vertex copy). */
export function buildChunkGeometry(buf: BucketGeometryBuffer): THREE.BufferGeometry {
  const ib = new THREE.InterleavedBuffer(buf.vertices, STRIDE)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.InterleavedBufferAttribute(ib, 3, 0))
  g.setAttribute('normal', new THREE.InterleavedBufferAttribute(ib, 3, 3))
  g.setAttribute('uv', new THREE.InterleavedBufferAttribute(ib, 2, 6))
  g.setAttribute('color', new THREE.InterleavedBufferAttribute(ib, 3, 8))
  g.setIndex(ensureSharedQuadIndex(buf.quadCount))
  g.setDrawRange(0, buf.quadCount * 6)
  g.userData.sharedIndex = true
  const [minX, minY, minZ, maxX, maxY, maxZ] = buf.bounds
  g.boundingBox = new THREE.Box3(
    new THREE.Vector3(minX, minY, minZ),
    new THREE.Vector3(maxX, maxY, maxZ)
  )
  g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere())
  return g
}

export function buildChunkMeshes(
  result: ChunkMeshResult,
  materials: THREE.Material[]
): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = []
  for (let i = 0; i < result.buckets.length; i++) {
    const b = result.buckets[i]
    if (!b.quadCount || !b.vertices.length) continue
    const m = new THREE.Mesh(buildChunkGeometry(b), materials[b.bucket])
    m.castShadow = m.receiveShadow = true
    m.renderOrder = b.bucket // translucent after cutout after opaque
    meshes.push(m)
  }
  return meshes
}

export interface MesherBuildOptions {
  signal?: AbortSignal
  camera?: THREE.Camera | null
  priorityHint?: ChunkPriorityHint | null
  tier?: number
  pool?: ChunkMesher
  batchId?: string
  /** Optional frame-budgeted GPU mount scheduler (provided by Renderer). */
  enqueueMount?: (priority: number, mount: () => void, isStale: () => boolean) => Promise<void>
  /** Optional hook called immediately after a chunk's meshes are mounted into `group`. */
  onChunkMounted?: (meshes: THREE.Mesh[]) => void
}

const HERE = [['here', 0, 0, 0] as const, ...DIRS]

/** The chunks a change to `cells` (local coordinates) re-meshes: theirs and the ones beside them, whose faces
 *  against the cells may change. Chunk ids count x fastest, then z, then y. */
export function chunksAround(size: Vec3, cells: Vec3[]): Set<number> {
  const [nx, , nz] = size.map((n) => Math.ceil(n / CHUNK))
  const out = new Set<number>()
  for (const [x, y, z] of cells)
    for (const [, dx, dy, dz] of HERE) {
      const [a, b, c] = [x + dx, y + dy, z + dz]
      if (a < 0 || b < 0 || c < 0 || a >= size[0] || b >= size[1] || c >= size[2]) continue
      out.add((Math.floor(b / CHUNK) * nz + Math.floor(c / CHUNK)) * nx + Math.floor(a / CHUNK))
    }
  return out
}

// batch ids share one pool, so a per-mesher count would let one mesher cancel another's chunks
let nextBatch = 1

export class Mesher {
  private infos: BlockInfo[] = [] // per palette entry, made as the palette grows (used by cap & sync fallback)
  private templates = new Map<number, Template>()
  private chunks = new Map<number, THREE.Mesh[]>()
  private chunkGen = new Map<number, number>()
  private inlineEngine = new ChunkMesherEngine()
  private nextGen = 1
  private activeBatchId: string | null = null
  private activeHint: ChunkPriorityHint | null = null
  private activeHintVersion = 0

  constructor(
    private s: Schematic,
    private res: Resources | null,
    private colors: BlockColorMap | null,
    private cullData: Uint16Array | null = null
  ) {}

  get currentBatchId(): string | null {
    return this.activeBatchId
  }

  /** Update camera/frustum priority hint while a background build is in flight. */
  reprioritize(hint: ChunkPriorityHint, pool?: ChunkMesher): void {
    this.activeHint = hint
    this.activeHintVersion++
    if (this.activeBatchId) {
      ;(pool ?? getDefaultChunkMesher()).reprioritizeBatch(this.activeBatchId, hint)
    }
  }

  private bumpChunkGen(id: number): number {
    const g = this.nextGen++
    this.chunkGen.set(id, g)
    return g
  }

  private info(p: number): BlockInfo {
    while (this.infos.length <= p) {
      const name = this.s.palette[this.infos.length]
      this.infos.push(buildBlockInfo(name, this.res, this.colors))
    }
    return this.infos[p]
  }

  /** The up faces of layer `ly` (local) that a block above hid: drawn while a clip plane cuts the layers above. */
  cap(ly: number, materials: THREE.Material[]): THREE.Mesh[] {
    const { size, min, data } = this.s
    const [sx, sy, sz] = size
    if (ly < 0 || ly >= sy - 1) return []
    const bufs = [new VertexBuf(), new VertexBuf()] // opaque, cutout: translucent faces are never culled by a different block
    for (let z = 0; z < sz; z++)
      for (let x = 0; x < sx; x++) {
        const p = data[(ly * sz + z) * sx + x]
        if (!p) continue
        const info = this.info(p)
        if (info.air) continue
        const above = data[((ly + 1) * sz + z) * sx + x]
        if (above <= 0 || !needsFaceCull(info, this.info(above), 0)) continue
        const key = (p << 6) | 62 // every side culled but up
        let t = this.templates.get(key)
        if (!t) {
          t = buildBlockTemplate(info, 62, this.res, this.colors)
          this.templates.set(key, t)
        }
        const ox = x + min[0] - 0.5
        const oy = ly + min[1] - 0.5
        const oz = z + min[2] - 0.5
        if (t[OPAQUE].length) bufs[OPAQUE].push(t[OPAQUE], ox, oy, oz)
        if (t[CUTOUT].length) bufs[CUTOUT].push(t[CUTOUT], ox, oy, oz)
      }
    const meshes: THREE.Mesh[] = []
    for (const k of [OPAQUE, CUTOUT]) {
      const bucket = bufs[k].toBucketBuffer(k)
      if (bucket) meshes.push(new THREE.Mesh(buildChunkGeometry(bucket), materials[k]))
    }
    return meshes
  }

  private meshChunkInline(id: number): ChunkMeshResult {
    const slice = extractChunkSlice(this.s, id, this.cullData)
    if (!slice) return { chunkId: id, buckets: [] }
    return this.inlineEngine.meshSlice(slice, null, this.colors, this.res)
  }

  private place(group: THREE.Group | null, id: number, meshes: THREE.Mesh[]): void {
    for (const m of this.chunks.get(id) ?? []) {
      m.removeFromParent()
      disposeChunkGeometry(m.geometry)
    }
    this.chunks.set(id, meshes)
    if (meshes.length) group?.add(...meshes)
  }

  private async meshChunkIds(
    group: THREE.Group,
    materials: THREE.Material[],
    chunkIds: number[],
    onProgress?: (frac: number) => void,
    stale?: () => boolean,
    opts?: MesherBuildOptions
  ): Promise<boolean> {
    const total = chunkIds.length
    if (total === 0) {
      onProgress?.(1)
      return true
    }

    const signal = opts?.signal
    const isStale = (): boolean => Boolean(stale?.() || signal?.aborted)
    if (isStale()) return false

    const pool = opts?.pool ?? getDefaultChunkMesher()
    const canUsePool = this.res === null || typeof this.res.toWorkerResources === 'function'
    const workerBacked = canUsePool && (pool.usesWorkers ? pool.usesWorkers(this.res) : true)
    const initialHint = opts?.priorityHint ?? extractCameraHint(opts?.camera, opts?.tier ?? 1)
    const batchId = opts?.batchId ?? `mesh-${nextBatch++}`
    this.activeBatchId = batchId
    this.activeHint = initialHint
    let seenHintVersion = this.activeHintVersion

    // Build lightweight chunk descriptors without pre-allocating halo slices for the entire build
    const queue: {
      id: number
      gen: number
      priority: number
      sphere: { center: Vec3; radius: number }
    }[] = new Array(total)
    for (let i = 0; i < total; i++) {
      const id = chunkIds[i]
      const gen = this.bumpChunkGen(id)
      const sphere = chunkBoundsSphere(this.s.min, this.s.size, id)
      const priority = computeChunkPriority(sphere.center, sphere.radius, initialHint)
      queue[i] = { id, gen, priority, sphere }
    }
    queue.sort((a, b) => a.priority - b.priority || a.id - b.id)

    let completed = 0
    let lastProgressAt = performance.now()
    const reportProgress = (): void => {
      const now = performance.now()
      if (completed === total || now - lastProgressAt >= 25) {
        lastProgressAt = now
        onProgress?.(completed / total)
      }
    }

    const mountResult = async (
      id: number,
      gen: number,
      priority: number,
      result: ChunkMeshResult
    ): Promise<void> => {
      const mountNow = (): void => {
        if (isStale() || this.chunkGen.get(id) !== gen) return
        const meshes = buildChunkMeshes(result, materials)
        this.place(group, id, meshes)
        if (meshes.length) opts?.onChunkMounted?.(meshes)
      }
      if (opts?.enqueueMount) {
        await opts.enqueueMount(
          priority,
          mountNow,
          () => isStale() || this.chunkGen.get(id) !== gen
        )
      } else {
        mountNow()
      }
    }

    if (!workerBacked) {
      let lastYield = performance.now()
      for (let i = 0; i < queue.length; i++) {
        if (isStale()) return false
        const t = queue[i]
        const slice = extractChunkSlice(this.s, t.id, this.cullData)
        if (!slice) {
          this.place(group, t.id, [])
        } else {
          const result = this.inlineEngine.meshSlice(slice, null, this.colors, this.res)
          await mountResult(t.id, t.gen, t.priority, result)
        }
        completed++
        if (performance.now() - lastYield > 20) {
          onProgress?.(completed / total)
          await new Promise((r) => setTimeout(r))
          lastYield = performance.now()
          if (isStale()) return false
        }
      }
      onProgress?.(1)
      return !isStale()
    }

    // Bounded sliding dispatch window: keeps all pool workers saturated while capping in-flight halo RAM
    // and allowing live reprioritization when the camera orbits mid-load.
    let cursor = 0
    const takeNext = (): (typeof queue)[number] | null => {
      if (cursor >= queue.length) return null
      if (seenHintVersion !== this.activeHintVersion && this.activeHint) {
        seenHintVersion = this.activeHintVersion
        const remaining = queue.slice(cursor)
        for (let i = 0; i < remaining.length; i++) {
          const item = remaining[i]
          item.priority = computeChunkPriority(
            item.sphere.center,
            item.sphere.radius,
            this.activeHint
          )
        }
        remaining.sort((a, b) => a.priority - b.priority || a.id - b.id)
        for (let i = 0; i < remaining.length; i++) queue[cursor + i] = remaining[i]
      }
      return queue[cursor++]
    }

    const windowSize = Math.min(total, 8)
    const runFeeder = async (): Promise<void> => {
      while (!isStale()) {
        const t = takeNext()
        if (!t) return
        const slice = extractChunkSlice(this.s, t.id, this.cullData)
        if (!slice) {
          if (!isStale() && this.chunkGen.get(t.id) === t.gen) {
            this.place(group, t.id, [])
          }
          completed++
          reportProgress()
          continue
        }
        const result = await pool.meshChunk(slice, this.res, this.colors, {
          priority: t.priority,
          batchId,
          sphere: t.sphere,
          signal,
          stale: () => isStale() || this.chunkGen.get(t.id) !== t.gen,
          fallbackSlice: () => extractChunkSlice(this.s, t.id, this.cullData)
        })
        if (isStale() || this.chunkGen.get(t.id) !== t.gen) return
        await mountResult(t.id, t.gen, t.priority, result)
        completed++
        reportProgress()
      }
    }

    try {
      await Promise.all(Array.from({ length: windowSize }, () => runFeeder()))
      return !isStale()
    } catch (err) {
      if (isStale() || isAbortError(err)) {
        pool.cancelBatch(batchId)
        return false
      }
      throw err
    } finally {
      if (this.activeBatchId === batchId) this.activeBatchId = null
    }
  }

  /** Mesh every chunk into `group` (cell centers on integer schematic coordinates).
   *  Runs off-thread in the shared bounded `ChunkMesherPool` when available, prioritizing visible geometry
   *  and respecting per-frame GPU mount budgets; returns false when cancelled or stale. */
  async build(
    group: THREE.Group,
    materials: THREE.Material[],
    onProgress?: (frac: number) => void,
    stale?: () => boolean,
    opts?: MesherBuildOptions
  ): Promise<boolean> {
    const [nx, ny, nz] = this.s.size.map((n) => Math.ceil(n / CHUNK))
    const count = nx * ny * nz
    const ids = new Array<number>(count)
    for (let id = 0; id < count; id++) ids[id] = id
    return this.meshChunkIds(group, materials, ids, onProgress, stale, opts)
  }

  /** Re-mesh after `cells` (local coordinates) changed in the grid (synchronous path for icons & sync callers). */
  rebuild(group: THREE.Group, materials: THREE.Material[], cells: Vec3[]): void {
    for (const id of chunksAround(this.s.size, cells)) {
      this.bumpChunkGen(id)
      this.place(group, id, buildChunkMeshes(this.meshChunkInline(id), materials))
    }
  }

  /** Re-mesh chunks touched by `cells` asynchronously with highest priority (tier 0) via the worker pool. */
  async rebuildAsync(
    group: THREE.Group,
    materials: THREE.Material[],
    cells: Vec3[],
    opts?: MesherBuildOptions
  ): Promise<boolean> {
    const ids = [...chunksAround(this.s.size, cells)]
    if (!ids.length) return true
    return this.meshChunkIds(group, materials, ids, undefined, undefined, {
      tier: 0,
      ...opts
    })
  }

  /** Swap in a resized grid with the same palette (schematic `grow`); build() meshes it again. */
  reset(s: Schematic): void {
    for (const id of this.chunks.keys()) {
      this.bumpChunkGen(id)
      this.place(null, id, [])
    }
    this.chunks.clear()
    this.s = s
  }
}
