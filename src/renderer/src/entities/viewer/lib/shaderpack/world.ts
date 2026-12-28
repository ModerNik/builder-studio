// The build as shader packs see a world: one vertex buffer with the attributes Iris provides (block id, light
// levels, smooth lighting, tangents), taken from the chunk meshes the viewer already has.
import type * as THREE from 'three'
import { BlockState } from 'deepslate'
import { buildBlockInfo, STRIDE, type BlockColorMap } from '../render/mesher-core'
import { CUTOUT, LIQUID, OPAQUE, type Resources } from '../render/resources'
import type { Schematic } from '../render/schematic'
import { emissiveInfo } from '../cinematic/emissive'

export const VERTEX_BYTES = 52
/** [attribute, components, GL type name, normalized, byte offset] */
export const VERTEX_LAYOUT = [
  ['a_Position', 3, 'FLOAT', false, 0],
  ['a_UV', 2, 'FLOAT', false, 12],
  ['mc_midTexCoord', 2, 'FLOAT', false, 20],
  ['a_Normal', 3, 'BYTE', true, 28],
  ['a_Color', 4, 'UNSIGNED_BYTE', true, 32],
  ['at_tangent', 4, 'BYTE', true, 36],
  ['mc_Entity', 2, 'SHORT', false, 40],
  ['a_Light', 2, 'UNSIGNED_BYTE', false, 44],
  ['at_midBlock', 4, 'BYTE', false, 48]
] as const

export interface PackWorld {
  vertices: ArrayBuffer
  /** Quads per kind, in buffer order. */
  opaque: number
  cutout: number
  translucent: number
  /** Center of each translucent quad, for drawing far to near. */
  centers: Float32Array
}

export interface LightLevels {
  sky: Uint8Array
  block: Uint8Array
}

// shortcut: a grid past this many cells is lit as open sky, move the flood fill to a worker to raise it
export const MAX_LIT_CELLS = 24_000_000

/** Light level (0-15) a block gives off, from the glow the viewer already knows it by. */
export function lightLevel(state: string): number {
  const glow = emissiveInfo(state)
  return glow ? Math.max(1, Math.min(15, Math.round(4 + (glow.intensity - 1) * 22))) : 0
}

/** The game's two flood fills: sky light from above and the sides, block light from every light source. */
export function lightLevels(
  s: Schematic,
  opaque: readonly boolean[],
  levels: readonly number[]
): LightLevels {
  const [sx, sy, sz] = s.size
  const cells = s.data.length
  const sky = new Uint8Array(cells)
  const block = new Uint8Array(cells)
  if (cells > MAX_LIT_CELLS) return { sky: sky.fill(15), block }
  const { data } = s
  const layer = sx * sz

  const spread = (light: Uint8Array, seeds: number[][]): void => {
    for (let level = 15; level > 1; level--)
      for (const i of seeds[level]) {
        if (light[i] !== level) continue
        const x = i % sx
        const z = Math.floor(i / sx) % sz
        const next = level - 1
        const visit = (n: number): void => {
          if (light[n] >= next || opaque[data[n]]) return
          light[n] = next
          seeds[next].push(n)
        }
        if (x > 0) visit(i - 1)
        if (x < sx - 1) visit(i + 1)
        if (z > 0) visit(i - sx)
        if (z < sz - 1) visit(i + sx)
        if (i >= layer) visit(i - layer)
        if (i < cells - layer) visit(i + layer)
      }
  }
  const empty = (): number[][] => Array.from({ length: 16 }, () => [])

  const skySeeds = empty()
  for (let z = 0; z < sz; z++)
    for (let x = 0; x < sx; x++) {
      let open = true
      const edge = x === 0 || z === 0 || x === sx - 1 || z === sz - 1
      for (let y = sy - 1; y >= 0; y--) {
        const i = (y * sz + z) * sx + x
        if (opaque[data[i]]) open = false
        else if (open) sky[i] = 15
        else if (edge) {
          sky[i] = 14
          skySeeds[14].push(i)
        }
      }
    }
  // only open cells beside a darker one have anything to spread
  for (let i = 0; i < cells; i++) {
    if (sky[i] !== 15) continue
    const x = i % sx
    const z = Math.floor(i / sx) % sz
    if (
      (x > 0 && sky[i - 1] < 14) ||
      (x < sx - 1 && sky[i + 1] < 14) ||
      (z > 0 && sky[i - sx] < 14) ||
      (z < sz - 1 && sky[i + sx] < 14) ||
      (i >= layer && sky[i - layer] < 14)
    )
      skySeeds[15].push(i)
  }
  spread(sky, skySeeds)

  if (levels.some(Boolean)) {
    const seeds = empty()
    for (let i = 0; i < cells; i++) {
      const level = levels[data[i]]
      if (!level) continue
      block[i] = level
      seeds[level].push(i)
    }
    spread(block, seeds)
  }
  return { sky, block }
}

const byte = (v: number): number => Math.max(-127, Math.min(127, Math.round(v * 127)))

export interface BuildPackWorldOptions {
  meshes: readonly THREE.Mesh[]
  schematic: Schematic
  resources: Resources | null
  colors: BlockColorMap | null
  blockId: (name: string, props: Record<string, string>) => number
  /** Highest visible layer, or null for the whole build. */
  clipY: number | null
  /** Ambient occlusion in the alpha channel instead of baked into the tint. */
  separateAo: boolean
  aoLevel: number
}

interface PackWorldState {
  s: Schematic
  opaque: boolean[]
  levels: number[]
  ids: number[]
  water: number
  light: LightLevels | null
  sx: number
  sy: number
  sz: number
  mx: number
  my: number
  mz: number
  clipY: number | null
  separateAo: boolean
  aoLevel: number
  sources: { kind: number; data: Float32Array }[]
  quads: number
  vertices: ArrayBuffer
  f32: Float32Array
  i16: Int16Array
  i8: Int8Array
  u8: Uint8Array
  count: [number, number, number]
  centers: number[]
  v: number
}

const orderOf = (k: number): number => (k === OPAQUE ? 0 : k === CUTOUT ? 1 : 2)

function initPackWorld(opts: BuildPackWorldOptions): PackWorldState {
  const { schematic: s, resources, colors, clipY, separateAo, aoLevel } = opts
  const states = s.palette.map((p) => BlockState.parse(p))
  const opaque = s.palette.map((p) => buildBlockInfo(p, resources, colors).opaque)
  const levels = s.palette.map(lightLevel)
  const ids = states.map((b) => {
    const { namespace, path } = b.getName()
    return opts.blockId(
      namespace === 'minecraft' ? path : `${namespace}:${path}`,
      b.getProperties()
    )
  })
  const water = opts.blockId('water', { level: '0' })
  // Skip allocating 2 × cells Uint8Arrays when the grid exceeds MAX_LIT_CELLS (open-sky fallback).
  const light = s.data.length > MAX_LIT_CELLS ? null : lightLevels(s, opaque, levels)
  const [sx, sy, sz] = s.size
  const [mx, my, mz] = s.min

  // opaque, then cutout, then everything see-through
  const sources = opts.meshes
    .map((m) => ({ kind: m.renderOrder, data: vertexData(m) }))
    .sort((a, b) => orderOf(a.kind) - orderOf(b.kind))
  const quads = sources.reduce((n, m) => n + m.data.length / STRIDE / 4, 0)
  const vertices = new ArrayBuffer(quads * 4 * VERTEX_BYTES)
  return {
    s,
    opaque,
    levels,
    ids,
    water,
    light,
    sx,
    sy,
    sz,
    mx,
    my,
    mz,
    clipY,
    separateAo,
    aoLevel,
    sources,
    quads,
    vertices,
    f32: new Float32Array(vertices),
    i16: new Int16Array(vertices),
    i8: new Int8Array(vertices),
    u8: new Uint8Array(vertices),
    count: [0, 0, 0],
    centers: [],
    v: 0
  }
}

function packQuad(st: PackWorldState, kind: number, data: Float32Array, q: number): void {
  const {
    s,
    opaque,
    levels,
    ids,
    water,
    light,
    sx,
    sy,
    sz,
    mx,
    my,
    mz,
    clipY,
    separateAo,
    aoLevel,
    f32,
    i16,
    i8,
    u8,
    count,
    centers
  } = st
  let [cx, cy, cz, cu, cv] = [0, 0, 0, 0, 0]
  for (let k = 0; k < 4; k++) {
    const o = q + k * STRIDE
    cx += data[o] / 4
    cy += data[o + 1] / 4
    cz += data[o + 2] / 4
    cu += data[o + 6] / 4
    cv += data[o + 7] / 4
  }
  const [nx, ny, nz] = [data[q + 3], data[q + 4], data[q + 5]]
  const bx = Math.round(cx - nx * 0.02)
  const by = Math.round(cy - ny * 0.02)
  const bz = Math.round(cz - nz * 0.02)
  if (clipY !== null && by > clipY) return
  const [lx, ly, lz] = [bx - mx, by - my, bz - mz]
  const inside = lx >= 0 && ly >= 0 && lz >= 0 && lx < sx && ly < sy && lz < sz
  const p = inside ? s.data[(ly * sz + lz) * sx + lx] : 0
  const id = kind === LIQUID ? water : (ids[p] ?? -1)
  const glow = levels[p] ?? 0

  // tangent: where the texture's u grows
  const [a, b, c] = [q, q + STRIDE, q + 2 * STRIDE]
  const [du1, dv1] = [data[b + 6] - data[a + 6], data[b + 7] - data[a + 7]]
  const [du2, dv2] = [data[c + 6] - data[a + 6], data[c + 7] - data[a + 7]]
  const det = du1 * dv2 - du2 * dv1
  const r = det ? 1 / det : 0
  let tx = ((data[b] - data[a]) * dv2 - (data[c] - data[a]) * dv1) * r
  let ty = ((data[b + 1] - data[a + 1]) * dv2 - (data[c + 1] - data[a + 1]) * dv1) * r
  let tz = ((data[b + 2] - data[a + 2]) * dv2 - (data[c + 2] - data[a + 2]) * dv1) * r
  const len = Math.hypot(tx, ty, tz)
  if (len) [tx, ty, tz] = [tx / len, ty / len, tz / len]
  else [tx, ty, tz] = Math.abs(nx) > 0.5 ? [0, 0, 1] : [1, 0, 0]

  // the four cells around a corner, in the layer the face looks into
  const [ax, ay, az] = [Math.abs(nx), Math.abs(ny), Math.abs(nz)]
  const main = ay >= ax && ay >= az ? 1 : ax >= az ? 0 : 2
  for (let k = 0; k < 4; k++) {
    const o = q + k * STRIDE
    const [x, y, z] = [data[o], data[o + 1], data[o + 2]]
    let [sky, lit, open, shade] = [0, 0, 0, 0]
    for (let corner = 0; corner < 4; corner++) {
      const d1 = corner & 1 ? 0.25 : -0.25
      const d2 = corner & 2 ? 0.25 : -0.25
      const gx = Math.round(x + nx * 0.25 + (main === 0 ? 0 : d1)) - mx
      const gy = Math.round(y + ny * 0.25 + (main === 1 ? 0 : main === 0 ? d1 : d2)) - my
      const gz = Math.round(z + nz * 0.25 + (main === 2 ? 0 : d2)) - mz
      if (gx < 0 || gy < 0 || gz < 0 || gx >= sx || gy >= sy || gz >= sz) {
        sky += 15
        open++
        shade += 1
        continue
      }
      const g = (gy * sz + gz) * sx + gx
      const hidden = opaque[s.data[g]] && (clipY === null || gy + my <= clipY)
      if (hidden) {
        shade += 0.2
        continue
      }
      sky += clipY !== null && gy + my > clipY ? 15 : light ? light.sky[g] : 15
      lit += light ? light.block[g] : 0
      open++
      shade += 1
    }
    const ao = 1 - (1 - shade / 4) * aoLevel
    const tint = separateAo ? 255 : 255 * ao
    const at = st.v * VERTEX_BYTES
    const f = at >> 2
    f32[f] = x
    f32[f + 1] = y
    f32[f + 2] = z
    f32[f + 3] = data[o + 6]
    f32[f + 4] = data[o + 7]
    f32[f + 5] = cu
    f32[f + 6] = cv
    i8[at + 28] = byte(data[o + 3])
    i8[at + 29] = byte(data[o + 4])
    i8[at + 30] = byte(data[o + 5])
    u8[at + 32] = data[o + 8] * tint
    u8[at + 33] = data[o + 9] * tint
    u8[at + 34] = data[o + 10] * tint
    u8[at + 35] = separateAo ? 255 * ao : 255
    i8[at + 36] = byte(tx)
    i8[at + 37] = byte(ty)
    i8[at + 38] = byte(tz)
    i8[at + 39] = 127
    i16[(at + 40) >> 1] = id
    i16[(at + 42) >> 1] = kind === LIQUID ? 1 : 0
    u8[at + 44] = Math.max(glow, open ? lit / open : 0) * 16
    u8[at + 45] = (open ? sky / open : 0) * 16
    i8[at + 48] = Math.max(-127, Math.min(127, (bx - x) * 64))
    i8[at + 49] = Math.max(-127, Math.min(127, (by - y) * 64))
    i8[at + 50] = Math.max(-127, Math.min(127, (bz - z) * 64))
    i8[at + 51] = glow
    st.v++
  }
  const group = orderOf(kind)
  count[group]++
  if (group === 2) centers.push(cx, cy, cz)
}

function finishPackWorld(st: PackWorldState): PackWorld {
  return {
    vertices: st.v === st.quads * 4 ? st.vertices : st.vertices.slice(0, st.v * VERTEX_BYTES),
    opaque: st.count[0],
    cutout: st.count[1],
    translucent: st.count[2],
    centers: new Float32Array(st.centers)
  }
}

export function buildPackWorld(opts: BuildPackWorldOptions): PackWorld {
  const st = initPackWorld(opts)
  for (const { kind, data } of st.sources) {
    for (let q = 0; q < data.length; q += STRIDE * 4) packQuad(st, kind, data, q)
  }
  return finishPackWorld(st)
}

/** Time-sliced version of `buildPackWorld` so large builds never stall the UI thread; returns null if `stale` fires. */
export async function buildPackWorldAsync(
  opts: BuildPackWorldOptions,
  stale?: () => boolean,
  budgetMs = 12
): Promise<PackWorld | null> {
  if (stale?.()) return null
  const st = initPackWorld(opts)
  let sliceStart = performance.now()
  let processed = 0
  for (const { kind, data } of st.sources) {
    for (let q = 0; q < data.length; q += STRIDE * 4) {
      packQuad(st, kind, data, q)
      if ((++processed & 4095) === 0 && performance.now() - sliceStart >= budgetMs) {
        await new Promise((r) => setTimeout(r, 0))
        if (stale?.()) return null
        sliceStart = performance.now()
      }
    }
  }
  return stale?.() ? null : finishPackWorld(st)
}

const vertexData = (m: THREE.Mesh): Float32Array =>
  (m.geometry.getAttribute('position') as THREE.InterleavedBufferAttribute).data
    .array as Float32Array

/** Indices of the translucent quads, farthest from (x, y, z) first; `first` is the first one's number. */
export function sortQuads(
  centers: Float32Array,
  first: number,
  [x, y, z]: readonly [number, number, number]
): Uint32Array {
  const n = centers.length / 3
  const far = new Float32Array(n)
  for (let i = 0; i < n; i++)
    far[i] =
      (centers[i * 3] - x) ** 2 + (centers[i * 3 + 1] - y) ** 2 + (centers[i * 3 + 2] - z) ** 2
  const order = new Uint32Array(n)
  for (let i = 0; i < n; i++) order[i] = i
  order.sort((a, b) => far[b] - far[a])
  const out = new Uint32Array(n * 6)
  for (let i = 0; i < n; i++) {
    const base = (first + order[i]) * 4
    out.set([base, base + 1, base + 2, base, base + 2, base + 3], i * 6)
  }
  return out
}
