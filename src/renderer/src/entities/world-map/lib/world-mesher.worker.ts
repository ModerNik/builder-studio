// Off-main-thread BlueMap-style dual-LOD mesher Web Worker.
// Builds transferable vertex buffers for LOD-1 region tiles (.wlo) and LOD-0 voxel chunks (.whi).
// Uses chunk-aligned greedy 2D meshing for lowres terrain/water and flat-scalar buffers for minimal GC.
import {
  decodeHiresChunk,
  decodeLowresTile,
  FLAG_FOLIAGE,
  FLAG_GRASS,
  FLAG_LAVA,
  FLAG_WATER,
  NO_HEIGHT
} from '@shared/world-tiles'
import { BIOME_TINTS, FALLBACK_COLORS, type BlockAtlasMap, type Rgb } from '../model/colors'

const OPAQUE = 0
const CUTOUT = 1
const TRANSLUCENT = 2
const LIQUID = 3
export const UNTEXTURED = 4

export type LowresLod = 0 | 1 | 2

export interface MeshBucketBuffer {
  /** World-space XYZ positions (3 float32 per vertex = 12 B/v). */
  positions: Float32Array
  /** Quantized signed normals in [-127, 127] (4 int8 per vertex, w = 0; 4-byte aligned for ANGLE/D3D11). */
  normals: Int8Array
  /** Atlas UVs (Float32Array) for hires chunks or chunk-mask UVs (Uint8Array normalized) for lowres regions. */
  uvs: Float32Array | Uint8Array
  /** Quantized RGBA vertex colors in [0, 255] (4 uint8 per vertex, alpha = 255; 4-byte aligned). */
  colors: Uint8Array
  quadCount: number
  /** Precomputed [minX, minY, minZ, maxX, maxY, maxZ] so main-thread mounting needs 0 vertex loops. */
  bounds: [number, number, number, number, number, number] | null
}

export interface LowresMeshResult {
  type: 'lowres'
  id: number
  rx: number
  rz: number
  lod: LowresLod
  terrain: MeshBucketBuffer
  water: MeshBucketBuffer
  /** Surface heightmap at this LOD's resolution for fast main-thread height queries. */
  surfaceY: Int16Array
  grid: number
  step: number
}

export interface HiresMeshResult {
  type: 'hires'
  id: number
  cx: number
  cz: number
  buckets: [
    MeshBucketBuffer,
    MeshBucketBuffer,
    MeshBucketBuffer,
    MeshBucketBuffer,
    MeshBucketBuffer
  ]
  surfaceY: Int16Array
}

export interface WorkerErrorResult {
  type: 'error'
  id: number
  message: string
}

type WorkerIn =
  | { type: 'init'; colors: Record<string, Rgb>; atlas: BlockAtlasMap | null }
  | { type: 'lowres'; id: number; buffer: ArrayBuffer; lod?: LowresLod }
  | { type: 'hires'; id: number; buffer: ArrayBuffer }

let colors: Record<string, Rgb> = { ...FALLBACK_COLORS }
let atlas: BlockAtlasMap | null = null

/** Build the standard repeating quad triangle index buffer [0,1,2, 0,2,3, ...]. */
export function buildQuadIndices(quadCount: number): Uint32Array {
  const indices = new Uint32Array(quadCount * 6)
  for (let q = 0; q < quadCount; q++) {
    const b = q * 4
    const o = q * 6
    indices[o] = b
    indices[o + 1] = b + 1
    indices[o + 2] = b + 2
    indices[o + 3] = b
    indices[o + 4] = b + 2
    indices[o + 5] = b + 3
  }
  return indices
}

function packNorm(v: number): number {
  const n = Math.round(v * 127)
  return n < -127 ? -127 : n > 127 ? 127 : n
}

function packColor(v: number): number {
  const n = Math.round(v * 255)
  return n < 0 ? 0 : n > 255 ? 255 : n
}

function growTyped<T extends Float32Array | Int8Array | Uint8Array>(
  arr: T,
  used: number,
  nextLen: number
): T {
  const next = new (arr.constructor as new (len: number) => T)(nextLen)
  next.set(arr.subarray(0, used))
  return next
}

class QuadBuf {
  pos: Float32Array
  norm: Int8Array
  uvF: Float32Array | null
  uvU8: Uint8Array | null
  col: Uint8Array
  verts = 0
  cap: number
  private minX = Infinity
  private minY = Infinity
  private minZ = Infinity
  private maxX = -Infinity
  private maxY = -Infinity
  private maxZ = -Infinity

  constructor(
    initialVerts = 1024,
    private byteUv = false
  ) {
    this.cap = Math.max(16, initialVerts)
    this.pos = new Float32Array(this.cap * 3)
    this.norm = new Int8Array(this.cap * 4)
    this.uvF = byteUv ? null : new Float32Array(this.cap * 2)
    this.uvU8 = byteUv ? new Uint8Array(this.cap * 2) : null
    this.col = new Uint8Array(this.cap * 4)
  }

  private ensure(extraVerts: number): void {
    if (this.verts + extraVerts <= this.cap) return
    const nextCap = Math.max(this.cap * 2, this.verts + extraVerts)
    this.pos = growTyped(this.pos, this.verts * 3, nextCap * 3)
    this.norm = growTyped(this.norm, this.verts * 4, nextCap * 4)
    if (this.byteUv) this.uvU8 = growTyped(this.uvU8!, this.verts * 2, nextCap * 2)
    else this.uvF = growTyped(this.uvF!, this.verts * 2, nextCap * 2)
    this.col = growTyped(this.col, this.verts * 4, nextCap * 4)
    this.cap = nextCap
  }

  private writeVert(
    vi: number,
    x: number,
    y: number,
    z: number,
    u: number,
    v: number,
    r: number,
    g: number,
    b: number,
    ao: number
  ): void {
    if (x < this.minX) this.minX = x
    if (x > this.maxX) this.maxX = x
    if (y < this.minY) this.minY = y
    if (y > this.maxY) this.maxY = y
    if (z < this.minZ) this.minZ = z
    if (z > this.maxZ) this.maxZ = z

    const p3 = vi * 3
    this.pos[p3] = x
    this.pos[p3 + 1] = y
    this.pos[p3 + 2] = z

    const p4 = vi * 4
    this.col[p4] = packColor(r * ao)
    this.col[p4 + 1] = packColor(g * ao)
    this.col[p4 + 2] = packColor(b * ao)
    this.col[p4 + 3] = 255

    const p2 = vi * 2
    if (this.byteUv) {
      this.uvU8![p2] = packColor(u)
      this.uvU8![p2 + 1] = packColor(v)
    } else {
      this.uvF![p2] = u
      this.uvF![p2 + 1] = v
    }
  }

  pushQuad(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    x3: number,
    y3: number,
    z3: number,
    nx: number,
    ny: number,
    nz: number,
    u0: number,
    v0t: number,
    u1: number,
    v1t: number,
    r: number,
    g: number,
    b: number,
    ao0 = 1,
    ao1 = 1,
    ao2 = 1,
    ao3 = 1,
    flip = false
  ): void {
    this.ensure(4)
    const pnx = packNorm(nx)
    const pny = packNorm(ny)
    const pnz = packNorm(nz)
    const norm = this.norm
    const base = this.verts
    const nOff = base * 4

    // Fill shared face normal for all 4 vertices (w stays 0)
    for (let i = nOff; i < nOff + 16; i += 4) {
      norm[i] = pnx
      norm[i + 1] = pny
      norm[i + 2] = pnz
    }

    // Flipping the quad diagonal is a 1-step cyclic shift of the 4 vertex slots
    this.writeVert(base + (flip ? 3 : 0), x0, y0, z0, u0, v0t, r, g, b, ao0)
    this.writeVert(base + (flip ? 0 : 1), x1, y1, z1, u1, v0t, r, g, b, ao1)
    this.writeVert(base + (flip ? 1 : 2), x2, y2, z2, u1, v1t, r, g, b, ao2)
    this.writeVert(base + (flip ? 2 : 3), x3, y3, z3, u0, v1t, r, g, b, ao3)

    this.verts += 4
  }

  finish(): MeshBucketBuffer {
    const v = this.verts
    const quadCount = v / 4
    return {
      positions: this.pos.slice(0, v * 3),
      normals: this.norm.slice(0, v * 4),
      uvs: this.byteUv ? this.uvU8!.slice(0, v * 2) : this.uvF!.slice(0, v * 2),
      colors: this.col.slice(0, v * 4),
      quadCount,
      bounds:
        quadCount > 0
          ? [
              Math.fround(this.minX),
              Math.fround(this.minY),
              Math.fround(this.minZ),
              Math.fround(this.maxX),
              Math.fround(this.maxY),
              Math.fround(this.maxZ)
            ]
          : null
    }
  }
}

function shortName(state: string): string {
  const noNs = state.startsWith('minecraft:') ? state.slice(10) : state
  const bracket = noNs.indexOf('[')
  return bracket >= 0 ? noNs.slice(0, bracket) : noNs
}

function colorForBlock(short: string, flags: number): Rgb {
  const biome = BIOME_TINTS[(flags >>> 4) & 0x0f] ?? BIOME_TINTS[0]
  if (flags & FLAG_LAVA) return [0.95, 0.42, 0.12]
  if (flags & FLAG_GRASS) return biome.grass
  if (flags & FLAG_FOLIAGE) {
    if (short.includes('cherry')) return [0.94, 0.66, 0.78]
    if (short.includes('spruce')) return [0.27, 0.44, 0.29]
    if (short.includes('birch')) return [0.43, 0.63, 0.26]
    return biome.foliage
  }
  return colors[short] ?? [0.55, 0.56, 0.58]
}

const INV_63 = 1 / 63
const SKIRT_DIRS: readonly [boolean, 1 | -1, number][] = [
  [true, 1, 0.84],
  [true, -1, 0.76],
  [false, 1, 0.74],
  [false, -1, 0.8]
]

const CROSS_LO = 0.14
const CROSS_HI = 1 - CROSS_LO
const CROSS_QUADS: readonly [number, number, number, number, number, number, number][] = [
  [CROSS_LO, CROSS_LO, CROSS_HI, CROSS_HI, 0.7, -0.7, 0.92],
  [CROSS_HI, CROSS_HI, CROSS_LO, CROSS_LO, -0.7, 0.7, 0.92],
  [CROSS_LO, CROSS_HI, CROSS_HI, CROSS_LO, -0.7, -0.7, 0.88],
  [CROSS_HI, CROSS_LO, CROSS_LO, CROSS_HI, 0.7, 0.7, 0.88]
]

// Horizontal hires voxel faces: [nx, nz, u0x, u0z, u1x, u1z, tx, tz, shade]
const HORIZONTAL_FACES: readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number
][] = [
  [0, 1, 1, 1, 0, 1, 1, 0, 0.88], // +Z (south)
  [0, -1, 0, 0, 1, 0, -1, 0, 0.84], // -Z (north)
  [1, 0, 1, 0, 1, 1, 0, -1, 0.78], // +X (east)
  [-1, 0, 0, 1, 0, 0, 0, 1, 0.76] // -X (west)
]

function packRgb6(r: number, g: number, b: number): number {
  const rq = Math.max(0, Math.min(63, Math.round(r * 63)))
  const gq = Math.max(0, Math.min(63, Math.round(g * 63)))
  const bq = Math.max(0, Math.min(63, Math.round(b * 63)))
  return (rq << 12) | (gq << 6) | bq
}

function packSurfaceKey(y: number, rgb6: number): number {
  return (((y + 256) & 0x3ff) << 18) | rgb6
}

/** Build a greedy-merged volumetric 3D lowres terrain + translucent water mesh from a 256x256 region tile,
 *  optionally downsampled in-memory to Voxy-style coarser distance LODs (lod 0=step 2, lod 1=step 4, lod 2=step 8). */
export function meshLowres(id: number, buffer: ArrayBuffer, lod: LowresLod = 0): LowresMeshResult {
  const tile = decodeLowresTile(buffer)
  const { rx, rz, palette } = tile
  const factor =
    lod > 0 && tile.grid >= 32 * (1 << lod) && tile.grid % (1 << lod) === 0 ? 1 << lod : 1
  const effectiveLod: LowresLod = factor === 4 ? 2 : factor === 2 ? 1 : 0
  const grid = tile.grid / factor
  const step = tile.step * factor
  const cells = grid * grid

  let surfaceY: Int16Array
  let oceanFloorY: Int16Array
  let topBlock: Uint16Array
  let flags: Uint8Array

  if (factor === 1) {
    surfaceY = tile.surfaceY
    oceanFloorY = tile.oceanFloorY
    topBlock = tile.topBlock
    flags = tile.flags
  } else {
    surfaceY = new Int16Array(cells).fill(NO_HEIGHT)
    oceanFloorY = new Int16Array(cells).fill(NO_HEIGHT)
    topBlock = new Uint16Array(cells)
    flags = new Uint8Array(cells)
    const srcGrid = tile.grid
    const srcSy = tile.surfaceY
    const srcOf = tile.oceanFloorY
    const srcTop = tile.topBlock
    const srcFl = tile.flags

    // Pick the highest valid surface sample in each factor x factor block so peaks/coastlines stay crisp
    for (let gz = 0; gz < grid; gz++) {
      const sz0 = gz * factor
      const dstRow = gz * grid
      for (let gx = 0; gx < grid; gx++) {
        const sx0 = gx * factor
        let bestY = NO_HEIGHT
        let bestIdx = -1
        for (let dz = 0; dz < factor; dz++) {
          const sRow = (sz0 + dz) * srcGrid + sx0
          for (let dx = 0; dx < factor; dx++) {
            const si = sRow + dx
            const y = srcSy[si]
            if (y !== NO_HEIGHT && (bestIdx < 0 || y > bestY)) {
              bestY = y
              bestIdx = si
            }
          }
        }
        if (bestIdx >= 0) {
          const di = dstRow + gx
          surfaceY[di] = bestY
          oceanFloorY[di] = srcOf[bestIdx]
          topBlock[di] = srcTop[bestIdx]
          flags[di] = srcFl[bestIdx]
        }
      }
    }
  }

  const terrainBuf = new QuadBuf(Math.max(1024, cells >> 2), true)
  const waterBuf = new QuadBuf(Math.max(256, cells >> 4), true)
  const ox = rx * 512
  const oz = rz * 512

  // Pre-resolve palette short names
  const shorts = palette.map(shortName)

  // Precompute per-cell ground height, packed base colour, terrain top key, and water key
  const groundYArr = new Int16Array(cells).fill(NO_HEIGHT)
  const baseRgbArr = new Int32Array(cells)
  const terrainKeyArr = new Int32Array(cells).fill(-1)
  const waterKeyArr = new Int32Array(cells).fill(-1)

  for (let gz = 0; gz < grid; gz++) {
    const rowOff = gz * grid
    for (let gx = 0; gx < grid; gx++) {
      const idx = rowOff + gx
      const sy = surfaceY[idx]
      if (sy === NO_HEIGHT) continue

      const fl = flags[idx]
      const isWater = (fl & FLAG_WATER) !== 0
      const groundY = isWater ? oceanFloorY[idx] : sy
      groundYArr[idx] = groundY

      const short = shorts[topBlock[idx]] ?? 'stone'
      let [r, g, b] = colorForBlock(short, isWater ? fl & ~FLAG_WATER : fl)

      // Subtle neighbor slope shading (NW sun key)
      const hW = gx > 0 && surfaceY[idx - 1] !== NO_HEIGHT ? surfaceY[idx - 1] : sy
      const hN = gz > 0 && surfaceY[idx - grid] !== NO_HEIGHT ? surfaceY[idx - grid] : sy
      const slope = Math.max(-0.18, Math.min(0.16, (sy - hW + (sy - hN)) * 0.03))

      if (isWater) {
        const depth = Math.max(1, sy - groundY)
        const dim = Math.max(0.45, 0.92 - depth * 0.035)
        r *= dim
        g *= dim
        b *= dim
        const biome = BIOME_TINTS[(fl >>> 4) & 0x0f] ?? BIOME_TINTS[0]
        const [wr, wg, wb] = biome.water
        const depthTint = Math.max(0.72, 1.04 - depth * 0.015)
        waterKeyArr[idx] = packSurfaceKey(
          sy,
          packRgb6(wr * depthTint, wg * depthTint, wb * depthTint)
        )
      }

      baseRgbArr[idx] = packRgb6(r, g, b)
      const shade = Math.max(0.68, Math.min(1.16, 1 + slope))
      terrainKeyArr[idx] = packSurfaceKey(groundY, packRgb6(r * shade, g * shade, b * shade))
    }
  }

  // Greedy-merge within each 8x8 Minecraft chunk sub-grid so every quad stays strictly inside
  // one 32x32 hires-mask texel (exact chunk-center UV prevents boundary bleed or Z-fighting).
  const chunksPerSide = grid >= 32 && grid % 32 === 0 ? 32 : 1
  const chunkCells = grid / chunksPerSide
  const visited = new Uint8Array(chunkCells * chunkCells)

  const mergeLayer = (
    keys: Int32Array,
    heights: Int16Array,
    yOffset: number,
    buf: QuadBuf,
    gxBase: number,
    gzBase: number,
    uc: number,
    vc: number
  ): void => {
    visited.fill(0)
    for (let lz = 0; lz < chunkCells; lz++) {
      const gz = gzBase + lz
      const rowOff = gz * grid + gxBase
      const vRow = lz * chunkCells
      for (let lx = 0; lx < chunkCells; lx++) {
        if (visited[vRow + lx]) continue
        const key = keys[rowOff + lx]
        if (key < 0) continue

        let w = 1
        while (lx + w < chunkCells && !visited[vRow + lx + w] && keys[rowOff + lx + w] === key) {
          w++
        }

        let h = 1
        outer: while (lz + h < chunkCells) {
          const nextRow = (gz + h) * grid + gxBase + lx
          const nextVRow = (lz + h) * chunkCells + lx
          for (let dx = 0; dx < w; dx++) {
            if (visited[nextVRow + dx] || keys[nextRow + dx] !== key) break outer
          }
          h++
        }

        for (let dz = 0; dz < h; dz++) {
          const vr = (lz + dz) * chunkCells + lx
          for (let dx = 0; dx < w; dx++) visited[vr + dx] = 1
        }

        const y = heights[rowOff + lx] + yOffset
        const wx0 = ox + (gxBase + lx) * step
        const wx1 = wx0 + w * step
        const wz0 = oz + gz * step
        const wz1 = wz0 + h * step
        const r = ((key >>> 12) & 63) * INV_63
        const g = ((key >>> 6) & 63) * INV_63
        const b = (key & 63) * INV_63
        buf.pushQuad(
          wx0,
          y,
          wz0,
          wx0,
          y,
          wz1,
          wx1,
          y,
          wz1,
          wx1,
          y,
          wz0,
          0,
          1,
          0,
          uc,
          vc,
          uc,
          vc,
          r,
          g,
          b
        )
      }
    }
  }

  const emitSkirt = (
    axisZ: boolean,
    sign: 1 | -1,
    shade: number,
    gxBase: number,
    gzBase: number,
    uc: number,
    vc: number
  ): void => {
    const nDelta = axisZ ? sign * grid : sign
    const stepDelta = axisZ ? 1 : grid
    const gInnerBase = axisZ ? gxBase : gzBase
    for (let outer = 0; outer < chunkCells; outer++) {
      const gOuter = (axisZ ? gzBase : gxBase) + outer
      const hasNeighbor = sign > 0 ? gOuter + 1 < grid : gOuter > 0
      const baseIdx = axisZ ? gOuter * grid + gxBase : gzBase * grid + gOuter
      for (let inner = 0; inner < chunkCells;) {
        const idx = baseIdx + inner * stepDelta
        const gY = groundYArr[idx]
        if (gY === NO_HEIGHT) {
          inner++
          continue
        }
        const nY = hasNeighbor ? groundYArr[idx + nDelta] : NO_HEIGHT
        const yN = nY === NO_HEIGHT ? gY - 4 : nY
        if (yN >= gY) {
          inner++
          continue
        }
        const bot = Math.max(yN + 1, gY - 24)
        const rgb = baseRgbArr[idx]
        let run = 1
        while (inner + run < chunkCells) {
          const nIdx = baseIdx + (inner + run) * stepDelta
          if (groundYArr[nIdx] !== gY || baseRgbArr[nIdx] !== rgb) break
          const nnY = hasNeighbor ? groundYArr[nIdx + nDelta] : NO_HEIGHT
          const nyN = nnY === NO_HEIGHT ? gY - 4 : nnY
          if (nyN >= gY || Math.max(nyN + 1, gY - 24) !== bot) break
          run++
        }
        const topY = gY + 1
        const r = Math.min(1, ((rgb >>> 12) & 63) * INV_63 * shade)
        const g = Math.min(1, ((rgb >>> 6) & 63) * INV_63 * shade)
        const b = Math.min(1, (rgb & 63) * INV_63 * shade)
        if (axisZ) {
          const wz = oz + (gOuter + (sign > 0 ? 1 : 0)) * step
          const wx0 = ox + (gInnerBase + inner) * step
          const wx1 = wx0 + run * step
          const xa = sign > 0 ? wx1 : wx0
          const xb = sign > 0 ? wx0 : wx1
          terrainBuf.pushQuad(
            xa,
            topY,
            wz,
            xb,
            topY,
            wz,
            xb,
            bot,
            wz,
            xa,
            bot,
            wz,
            0,
            0,
            sign,
            uc,
            vc,
            uc,
            vc,
            r,
            g,
            b
          )
        } else {
          const wx = ox + (gOuter + (sign > 0 ? 1 : 0)) * step
          const wz0 = oz + (gInnerBase + inner) * step
          const wz1 = wz0 + run * step
          const za = sign > 0 ? wz0 : wz1
          const zb = sign > 0 ? wz1 : wz0
          terrainBuf.pushQuad(
            wx,
            topY,
            za,
            wx,
            topY,
            zb,
            wx,
            bot,
            zb,
            wx,
            bot,
            za,
            sign,
            0,
            0,
            uc,
            vc,
            uc,
            vc,
            r,
            g,
            b
          )
        }
        inner += run
      }
    }
  }

  for (let lcz = 0; lcz < chunksPerSide; lcz++) {
    const gzBase = lcz * chunkCells
    const vc = (lcz + 0.5) / chunksPerSide

    for (let lcx = 0; lcx < chunksPerSide; lcx++) {
      const gxBase = lcx * chunkCells
      const uc = (lcx + 0.5) / chunksPerSide

      // 1. Greedy 2D terrain top & water surface quads inside chunk (lcx, lcz)
      mergeLayer(terrainKeyArr, groundYArr, 1, terrainBuf, gxBase, gzBase, uc, vc)
      mergeLayer(waterKeyArr, surfaceY, 0.85, waterBuf, gxBase, gzBase, uc, vc)

      // 2. Cliff skirts with 1D run-length merging along each face direction (+Z, -Z, +X, -X)
      for (const [axisZ, sign, shade] of SKIRT_DIRS) {
        emitSkirt(axisZ, sign, shade, gxBase, gzBase, uc, vc)
      }
    }
  }

  return {
    type: 'lowres',
    id,
    rx,
    rz,
    lod: effectiveLod,
    terrain: terrainBuf.finish(),
    water: waterBuf.finish(),
    surfaceY: factor === 1 ? new Int16Array(surfaceY) : surfaceY,
    grid,
    step
  }
}

// Block classification for fast hires voxel meshing
const CROSS_RE =
  /^(?:short_grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower|lily_of_the_valley|wither_rose|sunflower|lilac|rose_bush|peony|sugar_cane|sweet_berry_bush|pink_petals|brown_mushroom|red_mushroom|crimson_fungus|warped_fungus|crimson_roots|warped_roots|nether_sprouts|bamboo|seagrass|tall_seagrass|kelp|kelp_plant|.*_sapling)$/
const THIN_RE = /^(?:snow|lily_pad|.*_carpet|.*_pressure_plate|moss_carpet)$/
const SLAB_RE = /_slab$/

interface PaletteMeta {
  short: string
  air: boolean
  opaque: boolean
  water: boolean
  leaves: boolean
  selfCull: boolean
  cross: boolean
  height: number
  bucket: number
  topUv: [number, number, number, number]
  sideUv: [number, number, number, number]
  bottomUv: [number, number, number, number]
  topColor: Rgb
  sideColor: Rgb
  bottomColor: Rgb
}

const ZERO_UV: [number, number, number, number] = [0, 0, 0, 0]
const AO_CURVE = [1.0, 0.84, 0.69, 0.55]

function aoFactor(side1: number, side2: number, corner: number): number {
  if (side1 && side2) return AO_CURVE[3]
  return AO_CURVE[side1 + side2 + corner]
}

/** Build full 3D face-culled, AO-shaded, textured voxel geometry for a 16x16 hires chunk. */
export function meshHires(
  id: number,
  buffer: ArrayBuffer,
  atlasOverride?: BlockAtlasMap | null
): HiresMeshResult {
  const chunk = decodeHiresChunk(buffer)
  const { cx, cz, minY, height, palette, surfaceY, blocks } = chunk
  const activeAtlas = atlasOverride !== undefined ? atlasOverride : atlas
  const bufs: [QuadBuf, QuadBuf, QuadBuf, QuadBuf, QuadBuf] = [
    new QuadBuf(2048, false),
    new QuadBuf(512, false),
    new QuadBuf(128, false),
    new QuadBuf(512, false),
    new QuadBuf(128, false)
  ]

  const meta: PaletteMeta[] = palette.map((raw, i) => {
    if (i === 0) {
      return {
        short: 'air',
        air: true,
        opaque: false,
        water: false,
        leaves: false,
        selfCull: false,
        cross: false,
        height: 1,
        bucket: OPAQUE,
        topUv: ZERO_UV,
        sideUv: ZERO_UV,
        bottomUv: ZERO_UV,
        topColor: [1, 1, 1],
        sideColor: [1, 1, 1],
        bottomColor: [1, 1, 1]
      }
    }
    const short = shortName(raw)
    const isWater = short === 'water' || short === 'bubble_column'
    const isCross = CROSS_RE.test(short)
    const isThin = THIN_RE.test(short)
    const isSlab = SLAB_RE.test(short)
    const isLeaves = short.endsWith('_leaves')
    const isGlass = short.includes('glass')
    const isIce = short === 'ice'
    const uv = isWater ? (activeAtlas?.[short] ?? activeAtlas?.['water']) : activeAtlas?.[short]
    const fallbackRgb = colors[short] ?? [0.58, 0.59, 0.61]

    const baseBucket = isWater
      ? LIQUID
      : isCross || isLeaves
        ? CUTOUT
        : uv
          ? uv.bucket
          : isIce || (isGlass && short.includes('stained'))
            ? TRANSLUCENT
            : isGlass
              ? CUTOUT
              : OPAQUE

    // When a texture atlas is active, route blocks without a sprite to the untextured solid-color
    // bucket instead of sampling the missing-texture tile at UV (0, 0).
    const bucket = activeAtlas && !uv ? UNTEXTURED : baseBucket
    const opaque = baseBucket === OPAQUE && !isCross && !isThin && !isSlab
    const selfCull = isWater || isIce || isGlass
    const blockH = isThin ? 0.14 : isSlab ? 0.5 : 1

    const topColor: Rgb = uv ? (uv.tintTop ?? [1, 1, 1]) : fallbackRgb
    const sideColor: Rgb = uv
      ? (uv.tintSide ?? [1, 1, 1])
      : short === 'grass_block'
        ? [0.53, 0.38, 0.26]
        : fallbackRgb
    const bottomColor: Rgb = uv
      ? [1, 1, 1]
      : short === 'grass_block'
        ? [0.53, 0.38, 0.26]
        : fallbackRgb

    return {
      short,
      air: false,
      opaque,
      water: isWater,
      leaves: isLeaves,
      selfCull,
      cross: isCross,
      height: blockH,
      bucket,
      topUv: uv?.top ?? ZERO_UV,
      sideUv: uv?.side ?? ZERO_UV,
      bottomUv: uv?.bottom ?? ZERO_UV,
      topColor,
      sideColor,
      bottomColor
    }
  })

  // Flat opacity lookup grid for fast 6-neighbor early-out and O(1) AO sampling
  const metaOpaque = new Uint8Array(meta.length)
  for (let i = 0; i < meta.length; i++) metaOpaque[i] = meta[i].opaque ? 1 : 0
  const opaqueGrid = new Uint8Array(blocks.length)
  for (let i = 0; i < blocks.length; i++) opaqueGrid[i] = metaOpaque[blocks[i]]

  const ox = cx * 16
  const oz = cz * 16

  const at = (lx: number, ly: number, lz: number): PaletteMeta => {
    if (lx < 0 || lx > 15 || lz < 0 || lz > 15 || ly < 0 || ly >= height) return meta[0]
    return meta[blocks[(ly << 8) | (lz << 4) | lx]]
  }
  const occ = (lx: number, ly: number, lz: number): number => {
    if (lx < 0 || lx > 15 || lz < 0 || lz > 15 || ly < 0 || ly >= height) return 0
    return opaqueGrid[(ly << 8) | (lz << 4) | lx]
  }

  const hiddenBy = (cur: PaletteMeta, neighbor: PaletteMeta): boolean => {
    if (neighbor.opaque) return true
    if (cur.selfCull && neighbor.short === cur.short) return true
    if (cur.water && neighbor.water) return true
    // Fast leaves (as in Minecraft's "Fast" graphics): faces between any two leaf blocks are never seen from outside
    if (cur.leaves && neighbor.leaves) return true
    return false
  }

  const maxLy = height - 1
  for (let ly = 0; ly < height; ly++) {
    const wy = minY + ly
    const yOff = ly << 8
    const innerY = ly > 0 && ly < maxLy
    for (let lz = 0; lz < 16; lz++) {
      const wz = oz + lz
      const zOff = yOff | (lz << 4)
      const innerYZ = innerY && lz > 0 && lz < 15
      for (let lx = 0; lx < 16; lx++) {
        const idx = zOff | lx
        const pid = blocks[idx]
        if (pid === 0) continue

        // Skip completely enclosed interior full-cube blocks in one fast typed-array check
        if (
          innerYZ &&
          lx > 0 &&
          lx < 15 &&
          opaqueGrid[idx] &&
          opaqueGrid[idx + 256] &&
          opaqueGrid[idx - 256] &&
          opaqueGrid[idx + 16] &&
          opaqueGrid[idx - 16] &&
          opaqueGrid[idx + 1] &&
          opaqueGrid[idx - 1]
        ) {
          continue
        }

        const m = meta[pid]
        if (m.air) continue
        const wx = ox + lx
        const dst = bufs[m.bucket]

        // Cross-quad plants (flowers, short grass, ferns, saplings)
        if (m.cross) {
          const [u0, v0, u1, v1] = m.sideUv
          const [r, g, b] = m.topColor
          const y1 = wy + 0.9
          for (const [dx0, dz0, dx1, dz1, nx, nz, shade] of CROSS_QUADS) {
            dst.pushQuad(
              wx + dx0,
              y1,
              wz + dz0,
              wx + dx1,
              y1,
              wz + dz1,
              wx + dx1,
              wy,
              wz + dz1,
              wx + dx0,
              wy,
              wz + dz0,
              nx,
              0.3,
              nz,
              u0,
              v0,
              u1,
              v1,
              r * shade,
              g * shade,
              b * shade
            )
          }
          continue
        }

        const nUp = ly < maxLy ? meta[blocks[idx + 256]] : meta[0]
        const topY = m.water && !nUp.water ? wy + 0.875 : wy + m.height

        // +Y (top)
        if (!hiddenBy(m, nUp) || m.height < 1) {
          const [u0, v0, u1, v1] = m.topUv
          const [r, g, b] = m.topColor
          const ay = ly + 1
          const a0 = aoFactor(occ(lx - 1, ay, lz), occ(lx, ay, lz - 1), occ(lx - 1, ay, lz - 1))
          const a1 = aoFactor(occ(lx - 1, ay, lz), occ(lx, ay, lz + 1), occ(lx - 1, ay, lz + 1))
          const a2 = aoFactor(occ(lx + 1, ay, lz), occ(lx, ay, lz + 1), occ(lx + 1, ay, lz + 1))
          const a3 = aoFactor(occ(lx + 1, ay, lz), occ(lx, ay, lz - 1), occ(lx + 1, ay, lz - 1))
          dst.pushQuad(
            wx,
            topY,
            wz,
            wx,
            topY,
            wz + 1,
            wx + 1,
            topY,
            wz + 1,
            wx + 1,
            topY,
            wz,
            0,
            1,
            0,
            u0,
            v0,
            u1,
            v1,
            r,
            g,
            b,
            a0,
            a1,
            a2,
            a3,
            a0 + a2 < a1 + a3
          )
        }

        // -Y (bottom)
        if (ly > 0 && !hiddenBy(m, meta[blocks[idx - 256]])) {
          const [u0, v0, u1, v1] = m.bottomUv
          const [r, g, b] = m.bottomColor
          dst.pushQuad(
            wx,
            wy,
            wz + 1,
            wx,
            wy,
            wz,
            wx + 1,
            wy,
            wz,
            wx + 1,
            wy,
            wz + 1,
            0,
            -1,
            0,
            u0,
            v0,
            u1,
            v1,
            r * 0.58,
            g * 0.58,
            b * 0.58
          )
        }

        // Horizontal faces (+Z, -Z, +X, -X)
        const [su0, sv0, su1, sv1] = m.sideUv
        const [sr, sg, sb] = m.sideColor
        for (const [nx, nz, u0x, u0z, u1x, u1z, tx, tz, shade] of HORIZONTAL_FACES) {
          const ax = lx + nx
          const az = lz + nz
          if (m.water && (ax < 0 || ax > 15 || az < 0 || az > 15)) continue
          if (hiddenBy(m, at(ax, ly, az))) continue
          const a0 = aoFactor(
            occ(ax + tx, ly, az + tz),
            occ(ax, ly + 1, az),
            occ(ax + tx, ly + 1, az + tz)
          )
          const a1 = aoFactor(
            occ(ax - tx, ly, az - tz),
            occ(ax, ly + 1, az),
            occ(ax - tx, ly + 1, az - tz)
          )
          const a2 = aoFactor(
            occ(ax - tx, ly, az - tz),
            occ(ax, ly - 1, az),
            occ(ax - tx, ly - 1, az - tz)
          )
          const a3 = aoFactor(
            occ(ax + tx, ly, az + tz),
            occ(ax, ly - 1, az),
            occ(ax + tx, ly - 1, az + tz)
          )
          dst.pushQuad(
            wx + u0x,
            topY,
            wz + u0z,
            wx + u1x,
            topY,
            wz + u1z,
            wx + u1x,
            wy,
            wz + u1z,
            wx + u0x,
            wy,
            wz + u0z,
            nx,
            0,
            nz,
            su1,
            sv0,
            su0,
            sv1,
            sr * shade,
            sg * shade,
            sb * shade,
            a0,
            a1,
            a2,
            a3,
            a0 + a2 < a1 + a3
          )
        }
      }
    }
  }

  return {
    type: 'hires',
    id,
    cx,
    cz,
    buckets: [
      bufs[0].finish(),
      bufs[1].finish(),
      bufs[2].finish(),
      bufs[3].finish(),
      bufs[4].finish()
    ],
    surfaceY: new Int16Array(surfaceY)
  }
}

function pushBucketTransfers(transfers: Transferable[], b: MeshBucketBuffer): void {
  transfers.push(b.positions.buffer, b.normals.buffer, b.uvs.buffer, b.colors.buffer)
}

if (typeof self !== 'undefined') {
  const workerScope = self as unknown as {
    onmessage: ((e: MessageEvent<WorkerIn>) => void) | null
    postMessage(message: unknown, transfer?: Transferable[]): void
  }

  workerScope.onmessage = (e: MessageEvent<WorkerIn>) => {
    const msg = e.data
    if (msg.type === 'init') {
      colors = { ...FALLBACK_COLORS, ...msg.colors }
      atlas = msg.atlas
      return
    }
    try {
      if (msg.type === 'lowres') {
        const res = meshLowres(msg.id, msg.buffer, msg.lod ?? 0)
        const transfers: Transferable[] = [res.surfaceY.buffer]
        pushBucketTransfers(transfers, res.terrain)
        pushBucketTransfers(transfers, res.water)
        workerScope.postMessage(res, transfers)
        return
      }
      if (msg.type === 'hires') {
        const res = meshHires(msg.id, msg.buffer)
        const transfers: Transferable[] = [res.surfaceY.buffer]
        for (const b of res.buckets) {
          pushBucketTransfers(transfers, b)
        }
        workerScope.postMessage(res, transfers)
      }
    } catch (err) {
      const errorMsg: WorkerErrorResult = {
        type: 'error',
        id: msg.id,
        message: err instanceof Error ? err.message : String(err)
      }
      workerScope.postMessage(errorMsg)
    }
  }
}
