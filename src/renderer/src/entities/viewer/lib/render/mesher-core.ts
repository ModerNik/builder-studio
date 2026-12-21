// Pure Three.js-free chunk meshing core: runs identically on the main thread and inside Web Workers.
import { mat4 } from 'gl-matrix'
import {
  BlockColors,
  type Color,
  BlockState,
  Cull,
  Identifier,
  Mesh,
  SpecialRenderers,
  type BlockModel
} from 'deepslate'
import {
  CUTOUT,
  LIQUID,
  OPAQUE,
  TRANSLUCENT,
  createWorkerResources,
  type MeshResources,
  type SerializedResources
} from './resources'
import { isAir, type Schematic, type Vec3 } from './schematic'

export const BUCKETS = [OPAQUE, CUTOUT, TRANSLUCENT, LIQUID] as const
export const CHUNK = 16
export const STRIDE = 11 // per vertex: x y z, nx ny nz, u v, r g b

// Neighbor bits, in this order: up, down, north (-z), south (+z), west (-x), east (+x)
export const DIRS = [
  ['up', 0, 1, 0],
  ['down', 0, -1, 0],
  ['north', 0, 0, -1],
  ['south', 0, 0, 1],
  ['west', -1, 0, 0],
  ['east', 1, 0, 0]
] as const

export interface BlockInfo {
  state: BlockState
  air: boolean
  opaque: boolean // a full cube of opaque texels: hides its neighbors' faces
  selfCull: boolean // hides faces against the same block (glass, water)
  wet: boolean
}

export type Template = Float32Array[] // per bucket, quads of 4 vertices (STRIDE = 11)

/** Block colors by id (0..1 rgb), for the color-only fallback. */
export type BlockColorMap = Record<string, number[]>

/** One non-empty render bucket's raw interleaved vertex buffer, ready for zero-copy transfer. */
export interface BucketGeometryBuffer {
  bucket: number
  /** Interleaved float vertices (STRIDE = 11: x, y, z, nx, ny, nz, u, v, r, g, b). */
  vertices: Float32Array
  quadCount: number
  /** Tight world-space AABB [minX, minY, minZ, maxX, maxY, maxZ]. */
  bounds: [number, number, number, number, number, number]
}

/** Meshed chunk output returned from a worker or inline mesher. */
export interface ChunkMeshResult {
  chunkId: number
  buckets: BucketGeometryBuffer[]
}

/**
 * Self-contained 1-voxel-halo slice for a single 16^3 chunk (at most 18x18x18 = 5,832 voxels).
 * Includes exact neighbor block ids along all 6 faces so chunk-boundary face culling is bit-exact.
 */
export interface ChunkSliceInput {
  chunkId: number
  /** World-space origin of local cell (0, 0, 0) in this chunk (`[min[0]+cx, min[1]+cy, min[2]+cz]`). */
  origin: Vec3
  /** Active chunk dimensions `[w, h, d]` (each 1..16). */
  chunkSize: Vec3
  /** Palette strings referenced by `blocks` (and `cullBlocks` when provided). */
  palette: string[]
  /** `(w+2) * (h+2) * (d+2)` voxel ids (index 0 for out-of-bounds/air). */
  blocks: Uint16Array
  /** Optional separate `(w+2) * (h+2) * (d+2)` neighbor culling grid (e.g. emissive sub-volumes). */
  cullBlocks?: Uint16Array
}

/** Shared quad index table builder (`[0,1,2, 0,2,3]` repeated `quadCount` times). */
export function buildQuadIndices(quadCount: number): Uint32Array {
  const index = new Uint32Array(quadCount * 6)
  for (let q = 0; q < quadCount; q++) {
    const base = q << 2
    const off = q * 6
    index[off] = base
    index[off + 1] = base + 1
    index[off + 2] = base + 2
    index[off + 3] = base
    index[off + 4] = base + 2
    index[off + 5] = base + 3
  }
  return index
}

export class VertexBuf {
  f = new Float32Array(1024)
  n = 0
  minX = Infinity
  minY = Infinity
  minZ = Infinity
  maxX = -Infinity
  maxY = -Infinity
  maxZ = -Infinity

  push(src: Float32Array, dx: number, dy: number, dz: number): void {
    const len = src.length
    if (this.n + len > this.f.length) {
      const g = new Float32Array(Math.max(this.f.length * 2, this.n + len))
      g.set(this.f.subarray(0, this.n))
      this.f = g
    }
    this.f.set(src, this.n)
    let minX = this.minX
    let minY = this.minY
    let minZ = this.minZ
    let maxX = this.maxX
    let maxY = this.maxY
    let maxZ = this.maxZ
    const end = this.n + len
    for (let i = this.n; i < end; i += STRIDE) {
      const x = (this.f[i] += dx)
      const y = (this.f[i + 1] += dy)
      const z = (this.f[i + 2] += dz)
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
    }
    this.minX = minX
    this.minY = minY
    this.minZ = minZ
    this.maxX = maxX
    this.maxY = maxY
    this.maxZ = maxZ
    this.n = end
  }

  toBucketBuffer(bucket: number): BucketGeometryBuffer | null {
    if (!this.n) return null
    const vertices = this.n === this.f.length ? this.f : this.f.slice(0, this.n)
    return {
      bucket,
      vertices,
      quadCount: this.n / STRIDE / 4,
      bounds: [this.minX, this.minY, this.minZ, this.maxX, this.maxY, this.maxZ]
    }
  }
}

/** Flatten deepslate quads into per-bucket vertex arrays (block units, 0..1). */
function flatten(mesh: Mesh, res: MeshResources | null): Template {
  const out: number[][] = BUCKETS.map(() => [])
  for (const q of mesh.quads) {
    const n = q.normal()
    const lim = q.v1.textureLimit
    const kind =
      res && lim ? res.spriteAt((lim[0] + lim[2]) / 2, (lim[1] + lim[3]) / 2).kind : OPAQUE
    for (const v of q.vertices()) {
      const t = v.texture ?? [0, 0]
      out[kind].push(v.pos.x, v.pos.y, v.pos.z, n.x, n.y, n.z, t[0], t[1], ...v.color)
    }
  }
  return out.map((a) => new Float32Array(a))
}

// The game's default uvs for a face, from where its vertex sits (block pixels): uvlock keeps these after a turn.
function uvlock(mesh: Mesh, res: MeshResources): void {
  for (const q of mesh.quads) {
    const n = q.normal()
    const lim = q.v1.textureLimit
    if (!lim) continue
    const [u0, v0, u1, v1] = res.spriteAt((lim[0] + lim[2]) / 2, (lim[1] + lim[3]) / 2).uv
    const [ax, ay, az] = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)]
    for (const v of q.vertices()) {
      const { x, y, z } = v.pos
      const [s, t] =
        ay >= ax && ay >= az
          ? n.y > 0
            ? [x, z]
            : [x, 16 - z]
          : az >= ax
            ? n.z < 0
              ? [16 - x, 16 - y]
              : [x, 16 - y]
            : n.x < 0
              ? [z, 16 - y]
              : [16 - z, 16 - y]
      v.texture = [u0 + ((u1 - u0) * s) / 16, v0 + ((v1 - v0) * t) / 16]
    }
  }
}

/** Every face of a quad lies on the unit cube's surface and the six cover it: a full cube. */
function fullCube(t: Template): boolean {
  const all = t.flatMap((a) => [...a])
  if (all.length !== 6 * 4 * STRIDE) return false
  const faces = new Set<string>()
  for (let q = 0; q < 6; q++) {
    const vs = [0, 1, 2, 3].map((k) => all.slice((q * 4 + k) * STRIDE, (q * 4 + k) * STRIDE + 3))
    const axis = [0, 1, 2].find((a) =>
      vs.every((v) => v[a] === vs[0][a] && (v[a] === 0 || v[a] === 1))
    )
    if (axis === undefined) return false
    const others = [0, 1, 2].filter((a) => a !== axis)
    if (!others.every((a) => vs.some((v) => v[a] === 0) && vs.some((v) => v[a] === 1))) return false
    faces.add(`${axis}${vs[0][axis]}`)
  }
  return faces.size === 6
}

// deepslate's tint table, with grass and foliage in the plains biome's colors (the engine sheets' sky too)
const DS_GRASS = BlockColors.grass_block?.({})
const DS_FOLIAGE = BlockColors.oak_leaves?.({})
const rgb = (c: number): Color => [(c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255]
const [GRASS, FOLIAGE] = [rgb(0x91bd59), rgb(0x77ab2f)]
function tintOf(path: string, props: Record<string, string>): Color | undefined {
  const t = BlockColors[path]?.(props)
  return t === DS_GRASS ? GRASS : t === DS_FOLIAGE ? FOLIAGE : t
}

const WATER = new BlockState('minecraft:water', { level: '0' })

const CUBE_FACE_POS: Record<string, readonly number[]> = {
  up: [0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 0],
  down: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1],
  north: [1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 0],
  south: [0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1],
  west: [0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0],
  east: [1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 1, 1]
}

const EMPTY_F32 = new Float32Array(0)

function buildCubeTemplate(info: BlockInfo, cull: Cull, colors: BlockColorMap | null): Template {
  const c = colors?.[info.state.getName().toString()] ?? [0.6, 0.6, 0.6]
  const out: number[] = []
  for (let i = 0; i < DIRS.length; i++) {
    const [d, dx, dy, dz] = DIRS[i]
    if (cull[d]) continue
    const p = CUBE_FACE_POS[d]
    for (let k = 0; k < 4; k++) {
      out.push(p[3 * k], p[3 * k + 1], p[3 * k + 2], dx, dy, dz, 0, 0, c[0], c[1], c[2])
    }
  }
  return [new Float32Array(out), EMPTY_F32, EMPTY_F32, EMPTY_F32]
}

export function buildBlockTemplate(
  info: BlockInfo,
  mask: number,
  res: MeshResources | null,
  colors: BlockColorMap | null
): Template {
  const cull: Cull = {
    up: Boolean(mask & 1),
    down: Boolean(mask & 2),
    north: Boolean(mask & 4),
    south: Boolean(mask & 8),
    west: Boolean(mask & 16),
    east: Boolean(mask & 32)
  }
  if (!res) return buildCubeTemplate(info, cull, colors)
  const name = info.state.getName()
  const props = info.state.getProperties()
  const mesh = new Mesh()
  let empty = true
  try {
    const def = res.getBlockDefinition(name)
    const tint = tintOf(name.path, props)
    for (const v of def?.getModelVariants(props) ?? []) {
      const model: BlockModel | null = res.getBlockModel(Identifier.parse(v.model))
      if (!model) continue
      const m = model.getMesh(res, Cull.rotate(cull, v.x ?? 0, v.y ?? 0), tint)
      if (v.x || v.y) {
        const t = mat4.create()
        mat4.translate(t, t, [8, 8, 8])
        mat4.rotateY(t, t, (-(v.y ?? 0) * Math.PI) / 180)
        mat4.rotateX(t, t, (-(v.x ?? 0) * Math.PI) / 180)
        mat4.translate(t, t, [-8, -8, -8])
        m.transform(t)
        if (v.uvlock) uvlock(m, res)
      }
      if (!m.isEmpty()) empty = false
      mesh.merge(m)
    }
  } catch (e) {
    console.warn(`render: ${info.state}`, e)
  }
  mesh.transform(mat4.fromScaling(mat4.create(), [1 / 16, 1 / 16, 1 / 16]))
  // blocks the pack draws no model for (chests, skulls, banners, shulkers, liquids): deepslate's box models,
  // textured from the pack's entity textures; a model-drawn waterlogged block only adds its water
  const special = empty || info.state.is('bell')
  const extra = special ? info.state : info.wet && !info.state.isFluid() ? WATER : null
  if (extra) {
    try {
      mesh.merge(SpecialRenderers.getBlockMesh(extra, undefined, res, cull))
    } catch (e) {
      console.warn(`render: ${info.state}`, e)
    }
  }
  return flatten(mesh, res)
}

export function buildBlockInfo(
  name: string,
  res: MeshResources | null,
  colors: BlockColorMap | null
): BlockInfo {
  const state = BlockState.parse(name)
  const info: BlockInfo = {
    state,
    air: isAir(name),
    opaque: false,
    selfCull: false,
    wet: state.isWaterlogged()
  }
  if (!info.air && !res) info.opaque = true
  else if (!info.air) {
    const t = buildBlockTemplate(info, 0, res, colors)
    const cube = fullCube(t)
    info.opaque = cube && t[OPAQUE].length === 6 * 4 * STRIDE
    info.selfCull = state.isFluid() || (cube && !state.getName().path.endsWith('leaves'))
  }
  return info
}

export function needsFaceCull(a: BlockInfo, b: BlockInfo | null, dir: number): boolean {
  if (!b || b.air) return false
  if (b.selfCull && a.state.getName().equals(b.state.getName())) return true
  if (b.opaque) return !(dir === 0 && a.wet)
  return a.wet && b.wet
}

/** Return the world-space center and bounding radius of chunk `id` for camera/frustum prioritization. */
export function chunkBoundsSphere(
  min: Vec3,
  size: Vec3,
  chunkId: number
): { center: Vec3; radius: number } {
  const nx = Math.ceil(size[0] / CHUNK)
  const nz = Math.ceil(size[2] / CHUNK)
  const cx = (chunkId % nx) * CHUNK
  const cz = (Math.floor(chunkId / nx) % nz) * CHUNK
  const cy = Math.floor(chunkId / nx / nz) * CHUNK
  const w = Math.min(CHUNK, size[0] - cx)
  const h = Math.min(CHUNK, size[1] - cy)
  const d = Math.min(CHUNK, size[2] - cz)
  return {
    center: [min[0] + cx + w * 0.5 - 0.5, min[1] + cy + h * 0.5 - 0.5, min[2] + cz + d * 0.5 - 0.5],
    radius: 0.5 * Math.hypot(w, h, d)
  }
}

/**
 * Extract a self-contained 1-voxel-halo slice for chunk `chunkId`.
 * Returns `null` when the chunk contains no non-zero voxels (skipping worker overhead for empty chunks).
 */
export function extractChunkSlice(
  s: Schematic,
  chunkId: number,
  cullData?: Uint16Array | null
): ChunkSliceInput | null {
  const [sx, sy, sz] = s.size
  const nx = Math.ceil(sx / CHUNK)
  const nz = Math.ceil(sz / CHUNK)
  const cx = (chunkId % nx) * CHUNK
  const cz = (Math.floor(chunkId / nx) % nz) * CHUNK
  const cy = Math.floor(chunkId / nx / nz) * CHUNK
  const w = Math.min(CHUNK, sx - cx)
  const h = Math.min(CHUNK, sy - cy)
  const d = Math.min(CHUNK, sz - cz)
  if (w <= 0 || h <= 0 || d <= 0) return null

  const data = s.data
  const hw = w + 2
  const hh = h + 2
  const hd = d + 2
  const total = hw * hh * hd
  const blocks = new Uint16Array(total)

  // Copy interior first and detect empty chunks early (skips neighbor copy & worker dispatch)
  let nonZero = false
  for (let ly = 0; ly < h; ly++) {
    const syOff = (cy + ly) * sz
    const dyOff = (ly + 1) * hd
    for (let lz = 0; lz < d; lz++) {
      const srcStart = (syOff + cz + lz) * sx + cx
      const dstStart = (dyOff + lz + 1) * hw + 1
      for (let lx = 0; lx < w; lx++) {
        const v = data[srcStart + lx]
        if (v !== 0) {
          nonZero = true
          blocks[dstStart + lx] = v
        }
      }
    }
  }
  if (!nonZero) return null

  const copyHalo = (src: Uint16Array, dst: Uint16Array, includeInterior: boolean): void => {
    const yMin = cy > 0 ? -1 : 0
    const yMax = cy + h < sy ? h : h - 1
    const zMin = cz > 0 ? -1 : 0
    const zMax = cz + d < sz ? d : d - 1
    const xMin = cx > 0 ? -1 : 0
    const xMax = cx + w < sx ? w : w - 1

    if (includeInterior) {
      for (let ly = yMin; ly <= yMax; ly++) {
        const syOff = (cy + ly) * sz
        const dyOff = (ly + 1) * hd
        for (let lz = zMin; lz <= zMax; lz++) {
          const srcRow = (syOff + cz + lz) * sx + cx + xMin
          const dstRow = (dyOff + lz + 1) * hw + 1 + xMin
          const count = xMax - xMin + 1
          dst.set(src.subarray(srcRow, srcRow + count), dstRow)
        }
      }
      return
    }

    // Fill only the 6 1-voxel boundary faces of `blocks` (interior is already copied)
    if (yMin === -1) {
      const syOff = (cy - 1) * sz
      for (let lz = 0; lz < d; lz++) {
        const srcRow = (syOff + cz + lz) * sx + cx
        const dstRow = (lz + 1) * hw + 1
        dst.set(src.subarray(srcRow, srcRow + w), dstRow)
      }
    }
    if (yMax === h) {
      const syOff = (cy + h) * sz
      const dyOff = (h + 1) * hd
      for (let lz = 0; lz < d; lz++) {
        const srcRow = (syOff + cz + lz) * sx + cx
        const dstRow = (dyOff + lz + 1) * hw + 1
        dst.set(src.subarray(srcRow, srcRow + w), dstRow)
      }
    }
    if (zMin === -1) {
      for (let ly = 0; ly < h; ly++) {
        const srcRow = ((cy + ly) * sz + cz - 1) * sx + cx
        const dstRow = (ly + 1) * hd * hw + 1
        dst.set(src.subarray(srcRow, srcRow + w), dstRow)
      }
    }
    if (zMax === d) {
      for (let ly = 0; ly < h; ly++) {
        const srcRow = ((cy + ly) * sz + cz + d) * sx + cx
        const dstRow = ((ly + 1) * hd + d + 1) * hw + 1
        dst.set(src.subarray(srcRow, srcRow + w), dstRow)
      }
    }
    if (xMin === -1) {
      for (let ly = 0; ly < h; ly++) {
        const syOff = (cy + ly) * sz
        const dyOff = (ly + 1) * hd
        for (let lz = 0; lz < d; lz++) {
          dst[(dyOff + lz + 1) * hw] = src[(syOff + cz + lz) * sx + cx - 1]
        }
      }
    }
    if (xMax === w) {
      for (let ly = 0; ly < h; ly++) {
        const syOff = (cy + ly) * sz
        const dyOff = (ly + 1) * hd
        for (let lz = 0; lz < d; lz++) {
          dst[(dyOff + lz + 1) * hw + w + 1] = src[(syOff + cz + lz) * sx + cx + w]
        }
      }
    }
  }

  let cullBlocks: Uint16Array | undefined
  if (cullData && cullData !== data) {
    cullBlocks = new Uint16Array(total)
    copyHalo(cullData, cullBlocks, true)
  } else {
    copyHalo(data, blocks, false)
  }

  return {
    chunkId,
    origin: [s.min[0] + cx, s.min[1] + cy, s.min[2] + cz],
    chunkSize: [w, h, d],
    palette: s.palette,
    blocks,
    ...(cullBlocks ? { cullBlocks } : {})
  }
}

interface PackCacheEntry {
  res: MeshResources | null
  infos: Map<string, BlockInfo>
  templates: Map<string, Template>
}

const MAX_CACHED_PACKS = 2
const MAX_CACHED_TEMPLATES = 8192

/**
 * Stateful, Three.js-free chunk meshing engine cached per worker (or inline).
 * Keeps parsed `BlockDefinition`s, `BlockModel`s, `BlockInfo`s and flattened `Template`s warm
 * across schematics and comparison viewports sharing the same resource pack.
 */
export class ChunkMesherEngine {
  private packs = new Map<string, PackCacheEntry>()

  registerPack(data: SerializedResources): void {
    if (this.packs.has(data.packId)) {
      const existing = this.packs.get(data.packId)!
      this.packs.delete(data.packId)
      this.packs.set(data.packId, existing)
      return
    }
    const res = createWorkerResources(data)
    this.packs.set(data.packId, { res, infos: new Map(), templates: new Map() })
    while (this.packs.size > MAX_CACHED_PACKS) {
      const oldest = this.packs.keys().next().value
      if (oldest === undefined) break
      this.packs.delete(oldest)
    }
  }

  hasPack(packId: string): boolean {
    return this.packs.has(packId)
  }

  private getEntry(packId: string | null, directRes?: MeshResources | null): PackCacheEntry {
    if (packId !== null) {
      const hit = this.packs.get(packId)
      if (hit) return hit
    }
    if (directRes) {
      return { res: directRes, infos: new Map(), templates: new Map() }
    }
    const fallbackKey = '__color_only__'
    let entry = this.packs.get(fallbackKey)
    if (!entry) {
      entry = { res: null, infos: new Map(), templates: new Map() }
      this.packs.set(fallbackKey, entry)
    }
    return entry
  }

  meshSlice(
    slice: ChunkSliceInput,
    packId: string | null,
    colors: BlockColorMap | null,
    directRes?: MeshResources | null
  ): ChunkMeshResult {
    const entry = this.getEntry(packId, directRes)
    const res = entry.res
    // When rendering color-only fallback, colors can differ per call (null vs map), so key templates carefully
    const useColorCache = res === null && colors !== null
    const palette = slice.palette
    const pLen = palette.length
    const pInfos: (BlockInfo | null)[] = new Array(pLen)
    const pNames: string[] = palette

    const infoOf = (p: number): BlockInfo | null => {
      if (p <= 0 || p >= pLen) return null
      const cached = pInfos[p]
      if (cached !== undefined) return cached
      const name = pNames[p]
      let info = entry.infos.get(name)
      if (!info) {
        info = buildBlockInfo(name, res, colors)
        entry.infos.set(name, info)
      }
      pInfos[p] = info
      return info
    }

    const [w, h, d] = slice.chunkSize
    const [oxBase, oyBase, ozBase] = slice.origin
    const hw = w + 2
    const hd = d + 2
    const yStride = hd * hw
    const zStride = hw
    const blocks = slice.blocks
    const neighbors = slice.cullBlocks ?? blocks

    // Local per-slice template cache indexed by (p * 64 + mask) to avoid string key construction in the hot loop
    const localTemplates = new Map<number, Template>()
    const bufs = [new VertexBuf(), new VertexBuf(), new VertexBuf(), new VertexBuf()]

    for (let ly = 0; ly < h; ly++) {
      const yOff = (ly + 1) * yStride
      const oy = oyBase + ly - 0.5
      for (let lz = 0; lz < d; lz++) {
        const zOff = yOff + (lz + 1) * zStride
        const oz = ozBase + lz - 0.5
        for (let lx = 0; lx < w; lx++) {
          const idx = zOff + lx + 1
          const p = blocks[idx]
          if (p === 0) continue
          const info = infoOf(p)
          if (!info || info.air) continue

          // Unrolled 6-neighbor cull check against the 1-voxel halo (no bounds checks, no closures)
          let mask = 0
          const up = neighbors[idx + yStride]
          if (up > 0 && needsFaceCull(info, infoOf(up), 0)) mask |= 1
          const down = neighbors[idx - yStride]
          if (down > 0 && needsFaceCull(info, infoOf(down), 1)) mask |= 2
          const north = neighbors[idx - zStride]
          if (north > 0 && needsFaceCull(info, infoOf(north), 2)) mask |= 4
          const south = neighbors[idx + zStride]
          if (south > 0 && needsFaceCull(info, infoOf(south), 3)) mask |= 8
          const west = neighbors[idx - 1]
          if (west > 0 && needsFaceCull(info, infoOf(west), 4)) mask |= 16
          const east = neighbors[idx + 1]
          if (east > 0 && needsFaceCull(info, infoOf(east), 5)) mask |= 32

          // Skip completely enclosed opaque cubes without touching templates
          if (mask === 63 && info.opaque) continue

          const localKey = (p << 6) | mask
          let t = localTemplates.get(localKey)
          if (!t) {
            if (!useColorCache) {
              const globalKey = `${pNames[p]}#${mask}`
              t = entry.templates.get(globalKey)
              if (!t) {
                t = buildBlockTemplate(info, mask, res, colors)
                if (entry.templates.size >= MAX_CACHED_TEMPLATES) entry.templates.clear()
                entry.templates.set(globalKey, t)
              }
            } else {
              t = buildBlockTemplate(info, mask, res, colors)
            }
            localTemplates.set(localKey, t)
          }

          const ox = oxBase + lx - 0.5
          if (t[0].length) bufs[0].push(t[0], ox, oy, oz)
          if (t[1].length) bufs[1].push(t[1], ox, oy, oz)
          if (t[2].length) bufs[2].push(t[2], ox, oy, oz)
          if (t[3].length) bufs[3].push(t[3], ox, oy, oz)
        }
      }
    }

    const buckets: BucketGeometryBuffer[] = []
    for (let k = 0; k < BUCKETS.length; k++) {
      const b = bufs[k].toBucketBuffer(k)
      if (b) buckets.push(b)
    }
    return { chunkId: slice.chunkId, buckets }
  }
}
