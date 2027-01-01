import { decodeHiresChunk, type HiresChunkData } from '@shared/world-tiles'
import { rotatedFootprint } from '@/entities/world-map/model/placement'
import type { RotationDeg, WorldDataSource } from '@/entities/world-map/model/types'
import type { Schematic, Vec3 } from '@/entities/viewer/lib/render/schematic'

/** Where a build stands in a world, as the Location tab places it. */
export interface StudioWorld {
  source: WorldDataSource
  origin: Vec3
  rotation: RotationDeg
  /** Blocks of terrain shown around the build. */
  margin: number
}

/** The terrain kept around a build: wider costs meshing time and shadow sharpness for little gain. */
export const MAX_SCENE_MARGIN = 96
const MAX_CELLS = 64_000_000
const VOID = /^(?:minecraft:)?structure_void$/
const AIR = /^(?:minecraft:)?(?:air|cave_air|void_air)$/

const TURN: Record<string, string> = { north: 'east', east: 'south', south: 'west', west: 'north' }
const NS = new Set(['north', 'south'])

/** `state` turned clockwise (seen from above) by `quarters` quarter turns. */
export function rotateBlockState(state: string, quarters: number): string {
  const q = ((quarters % 4) + 4) % 4
  const open = state.indexOf('[')
  if (!q || open < 0) return state
  const props = state
    .slice(open + 1, -1)
    .split(',')
    .map((p) => p.split('=') as [string, string])
  for (let i = 0; i < q; i++) {
    for (const p of props) {
      if (TURN[p[0]])
        p[0] = TURN[p[0]] // fence, wall, pane, vine and redstone sides
      else if (p[0] === 'facing' && TURN[p[1]]) p[1] = TURN[p[1]]
      else if (p[0] === 'axis' && p[1] !== 'y') p[1] = p[1] === 'x' ? 'z' : 'x'
      else if (p[0] === 'rotation') p[1] = String((Number(p[1]) + 4) % 16)
      else if (p[0] === 'shape') p[1] = turnRailShape(p[1])
    }
  }
  props.sort((a, b) => a[0].localeCompare(b[0]))
  return `${state.slice(0, open)}[${props.map((p) => p.join('=')).join(',')}]`
}

/** Rail shapes name sides (`north_east`, `ascending_west`); stair shapes (`inner_left`) name none and stay. */
function turnRailShape(shape: string): string {
  const words = shape.split('_')
  if (!words.some((w) => TURN[w])) return shape
  if (words[0] === 'ascending') return `ascending_${TURN[words[1]]}`
  const [a, b] = words.map((w) => TURN[w])
  if (NS.has(a) === NS.has(b)) return NS.has(a) ? 'north_south' : 'east_west'
  return NS.has(a) ? `${a}_${b}` : `${b}_${a}` // a curve names north or south first
}

/**
 * One block grid holding the world's terrain around `build` with the build pasted in at its placed origin and
 * rotation (its air clears the terrain it covers, as a paste does). `focus` is the build's cell box.
 */
export async function composeWorldScene(
  build: Schematic,
  world: StudioWorld,
  signal?: AbortSignal
): Promise<{ schematic: Schematic; focus: { min: Vec3; max: Vec3 } }> {
  const [ox, oy, oz] = world.origin
  const [sx, sy, sz] = build.size
  const [fw, fd] = rotatedFootprint(build.size, world.rotation)
  const m = Math.max(0, Math.min(MAX_SCENE_MARGIN, Math.round(world.margin)))
  const x1 = ox - m
  const z1 = oz - m
  const x2 = ox + fw - 1 + m
  const z2 = oz + fd - 1 + m

  const keys: [number, number][] = []
  for (let cz = z1 >> 4; cz <= z2 >> 4; cz++)
    for (let cx = x1 >> 4; cx <= x2 >> 4; cx++) keys.push([cx, cz])
  // the main process reads chunks on its worker pool and caches them; asking for all at once keeps it busy
  const chunks = (
    await Promise.all(
      keys.map(async ([cx, cz]) => {
        const buf = await world.source.fetchHires(cx, cz, signal ?? new AbortController().signal)
        return buf ? decodeHiresChunk(buf) : null
      })
    )
  ).filter((c): c is HiresChunkData => c !== null)
  signal?.throwIfAborted()

  let y1 = oy
  let y2 = oy + sy - 1
  for (const c of chunks) {
    y1 = Math.min(y1, c.minY)
    y2 = Math.max(y2, c.minY + c.height - 1)
  }
  const W = x2 - x1 + 1
  const H = y2 - y1 + 1
  const D = z2 - z1 + 1
  if (W * H * D > MAX_CELLS) {
    throw new Error(`The terrain around this build is too large to render (${W}×${H}×${D} blocks)`)
  }

  const palette = ['minecraft:air']
  const ids = new Map<string, number>([['minecraft:air', 0]])
  const idOf = (state: string): number => {
    if (AIR.test(state)) return 0
    let id = ids.get(state)
    if (id === undefined) {
      id = palette.push(state) - 1
      ids.set(state, id)
    }
    return id
  }
  const data = new Uint16Array(W * H * D)

  for (const c of chunks) {
    const remap = Uint16Array.from(c.palette, idOf)
    const bx = c.cx * 16
    const bz = c.cz * 16
    const lx1 = Math.max(0, x1 - bx)
    const lx2 = Math.min(15, x2 - bx)
    const lz1 = Math.max(0, z1 - bz)
    const lz2 = Math.min(15, z2 - bz)
    for (let ly = 0; ly < c.height; ly++) {
      const gy = c.minY + ly - y1
      for (let lz = lz1; lz <= lz2; lz++) {
        const src = (ly * 16 + lz) * 16
        const dst = (gy * D + bz + lz - z1) * W + bx - x1
        for (let lx = lx1; lx <= lx2; lx++) data[dst + lx] = remap[c.blocks[src + lx]]
      }
    }
  }

  const quarters = world.rotation / 90
  // structure_void keeps the terrain under it
  const remap = Int32Array.from(build.palette, (s) =>
    VOID.test(s) ? -1 : idOf(rotateBlockState(s, quarters))
  )
  // same turn as the Location preview, the build's min corner staying at the origin:
  // [x, z] of local cell (0, 0), then the steps of one cell along local x and along local z
  const [[cx0, cz0], [xx, xz], [zx, zz]] = (
    [
      [
        [0, 0],
        [1, 0],
        [0, 1]
      ],
      [
        [fw - 1, 0],
        [0, 1],
        [-1, 0]
      ],
      [
        [sx - 1, sz - 1],
        [-1, 0],
        [0, -1]
      ],
      [
        [0, fd - 1],
        [0, -1],
        [1, 0]
      ]
    ] as const
  )[quarters]
  const stepX = xx + xz * W
  const stepZ = zx + zz * W
  const bd = build.data
  let i = 0
  for (let ly = 0; ly < sy; ly++) {
    const row = ((oy + ly - y1) * D + oz - z1 + cz0) * W + ox - x1 + cx0
    for (let lz = 0; lz < sz; lz++) {
      let at = row + lz * stepZ
      for (let lx = 0; lx < sx; lx++, i++, at += stepX) {
        const id = remap[bd[i]]
        if (id >= 0) data[at] = id
      }
    }
  }

  return {
    schematic: { min: [x1, y1, z1], size: [W, H, D], palette, data },
    focus: { min: [ox, oy, oz], max: [ox + fw - 1, oy + sy - 1, oz + fd - 1] }
  }
}
