// Reads .litematic and Sponge .schem files into one block grid. lib/mcb/prefab.py in the engine is the reference.

export type Vec3 = [number, number, number]

/** A block grid: palette indices in x-fastest, then z, then y order; palette[0] is air. */
export interface Schematic {
  min: Vec3 // world position of cell (0, 0, 0)
  size: Vec3
  palette: string[]
  data: Uint16Array
}

const AIR = /^(?:minecraft:)?(?:air|cave_air|void_air)$/
const NON_MATERIAL = /^(?:minecraft:)?(?:air|cave_air|void_air|structure_void)$/
export const isAir = (state: string): boolean => AIR.test(state)

/** Counts non-air block states in `s`, matching `mcb.export.bill` (`total` and sorted `[state, count]` rows). */
export function countMaterials(s: Schematic): { total: number; top: [string, number][] } {
  const counts = new Uint32Array(s.palette.length)
  const data = s.data
  for (let i = 0; i < data.length; i++) counts[data[i]]++
  const merged = new Map<string, number>()
  let total = 0
  for (let i = 0; i < s.palette.length; i++) {
    const n = counts[i]
    if (!n) continue
    const raw = s.palette[i]
    if (NON_MATERIAL.test(raw)) continue
    const name = raw.replace(/^minecraft:/, '')
    merged.set(name, (merged.get(name) ?? 0) + n)
    total += n
  }
  const top = [...merged.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  return { total, top }
}

export function blockAt(s: Schematic, x: number, y: number, z: number): string | null {
  const [lx, ly, lz] = [x - s.min[0], y - s.min[1], z - s.min[2]]
  if (lx < 0 || ly < 0 || lz < 0 || lx >= s.size[0] || ly >= s.size[1] || lz >= s.size[2])
    return null
  return s.palette[s.data[(ly * s.size[2] + lz) * s.size[0] + lx]]
}

export function setBlock(s: Schematic, x: number, y: number, z: number, state: string): boolean {
  const [lx, ly, lz] = [x - s.min[0], y - s.min[1], z - s.min[2]]
  if (lx < 0 || ly < 0 || lz < 0 || lx >= s.size[0] || ly >= s.size[1] || lz >= s.size[2])
    return false
  let p = isAir(state) ? 0 : s.palette.indexOf(state)
  if (p < 0) p = s.palette.push(state) - 1
  s.data[(ly * s.size[2] + lz) * s.size[0] + lx] = p
  return true
}

/** A copy of `s` grown to hold every cell in `cells` with `margin` cells of air around them; the palette is
 *  shared, so its indices stay the same. */
export function grow(s: Schematic, cells: Vec3[], margin = 16): Schematic {
  const hi0 = s.min.map((m, i) => m + s.size[i] - 1)
  const min = s.min.map((m, i) => Math.min(m, ...cells.map((c) => c[i] - margin))) as Vec3
  const max = hi0.map((h, i) => Math.max(h, ...cells.map((c) => c[i] + margin)))
  const size = max.map((h, i) => h - min[i] + 1) as Vec3
  const data = new Uint16Array(size[0] * size[1] * size[2])
  const [ox, oy, oz] = s.min.map((m, i) => m - min[i])
  for (let y = 0; y < s.size[1]; y++)
    for (let z = 0; z < s.size[2]; z++) {
      const from = (y * s.size[2] + z) * s.size[0]
      data.set(
        s.data.subarray(from, from + s.size[0]),
        ((y + oy) * size[2] + z + oz) * size[0] + ox
      )
    }
  return { min, size, palette: s.palette, data }
}

// ---- NBT: plain objects; long arrays as little-endian 32-bit word pairs (low word first)
type Tag =
  number | bigint | string | Tag[] | { [k: string]: Tag } | Int8Array | Int32Array | Uint32Array
type Compound = { [k: string]: Tag }

const MAX_DIM = 4096
const MAX_CELLS = 64_000_000
const MAX_PALETTE = 65535
const TEXT_DECODER = new TextDecoder()

function validateBounds(size: Vec3): number {
  const [sx, sy, sz] = size
  if (
    !Number.isInteger(sx) ||
    !Number.isInteger(sy) ||
    !Number.isInteger(sz) ||
    sx <= 0 ||
    sy <= 0 ||
    sz <= 0
  ) {
    throw new Error(`Invalid schematic dimensions: ${sx}x${sy}x${sz}`)
  }
  const len = sx * sy * sz
  if (
    sx > MAX_DIM ||
    sy > MAX_DIM ||
    sz > MAX_DIM ||
    !Number.isSafeInteger(len) ||
    len > MAX_CELLS
  ) {
    throw new Error(
      `Schematic bounds (${sx}x${sy}x${sz}) exceed safety limit (${MAX_DIM}/axis, ${MAX_CELLS} cells)`
    )
  }
  return len
}

function readNbt(buf: Uint8Array): Compound {
  if (buf.byteLength === 0) throw new Error('Empty schematic buffer')
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const len = buf.byteLength
  let p = 0
  const need = (n: number): void => {
    if (n < 0 || p + n > len) throw new Error(`Truncated NBT payload at byte ${p}`)
  }
  const str = (): string => {
    need(2)
    const n = v.getUint16(p)
    p += 2
    need(n)
    const out = TEXT_DECODER.decode(buf.subarray(p, p + n))
    p += n
    return out
  }
  const read = (t: number): Tag => {
    switch (t) {
      case 1:
        need(1)
        return v.getInt8(p++)
      case 2:
        need(2)
        return v.getInt16((p += 2) - 2)
      case 3:
        need(4)
        return v.getInt32((p += 4) - 4)
      case 4:
        need(8)
        return v.getBigInt64((p += 8) - 8)
      case 5:
        need(4)
        return v.getFloat32((p += 4) - 4)
      case 6:
        need(8)
        return v.getFloat64((p += 8) - 8)
      case 7: {
        need(4)
        const n = v.getInt32((p += 4) - 4)
        if (n < 0) throw new Error(`Invalid NBT byte array length ${n}`)
        need(n)
        const a = new Int8Array(buf.buffer, buf.byteOffset + p, n)
        p += n
        return a
      }
      case 8:
        return str()
      case 9: {
        need(5)
        const et = v.getUint8(p++)
        const n = v.getInt32((p += 4) - 4)
        if (n < 0) return []
        const out = new Array<Tag>(n)
        for (let i = 0; i < n; i++) out[i] = read(et)
        return out
      }
      case 10: {
        const o: Compound = {}
        for (;;) {
          need(1)
          const et = v.getUint8(p++)
          if (et === 0) break
          const k = str()
          o[k] = read(et)
        }
        return o
      }
      case 11: {
        need(4)
        const n = v.getInt32((p += 4) - 4)
        if (n < 0) throw new Error(`Invalid NBT int array length ${n}`)
        need(n * 4)
        const a = new Int32Array(n)
        for (let i = 0; i < n; i++, p += 4) a[i] = v.getInt32(p)
        return a
      }
      case 12: {
        need(4)
        const n = v.getInt32((p += 4) - 4)
        if (n < 0) throw new Error(`Invalid NBT long array length ${n}`)
        need(n * 8)
        const a = new Uint32Array(2 * n)
        for (let i = 0; i < n; i++, p += 8) {
          a[2 * i + 1] = v.getUint32(p)
          a[2 * i] = v.getUint32(p + 4)
        }
        return a
      }
    }
    throw new Error(`bad NBT tag ${t} at ${p}`)
  }
  need(1)
  const t = v.getUint8(p++)
  if (t !== 10) throw new Error('not an NBT compound')
  str()
  return read(10) as Compound
}

async function gunzip(buf: Uint8Array): Promise<Uint8Array> {
  if (buf.byteLength === 0) throw new Error('Empty schematic buffer')
  if (buf[0] !== 0x1f || buf[1] !== 0x8b) return buf
  try {
    const out = new Blob([buf as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))
    return new Uint8Array(await new Response(out).arrayBuffer())
  } catch (err) {
    throw new Error(
      `Malformed gzip schematic: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err }
    )
  }
}

/** A block state tag -> 'minecraft:x[a=b]', properties sorted. Up to 26.2 {Name, Properties}; since 26.3 a bare
 *  id string or {id, properties}, and a list mixing both wraps the strings as {"": id}. */
function stateOf(e: Tag): string {
  if (typeof e === 'string') return e
  const o = e as Compound
  if ('' in o) return String(o[''])
  const props = (o.properties ?? o.Properties) as Compound | undefined
  const name = String(o.id ?? o.Name)
  const keys = props ? Object.keys(props).sort() : []
  return keys.length ? `${name}[${keys.map((k) => `${k}=${props![k]}`).join(',')}]` : name
}

const num = (t: Tag): number => Number(t)

function litematic(t: Compound): Schematic {
  const rawRegions = t.Regions
  if (!rawRegions || typeof rawRegions !== 'object' || Array.isArray(rawRegions)) {
    throw new Error('Invalid litematic: missing Regions compound')
  }
  const regionTags = Object.values(rawRegions as Compound)
  if (!regionTags.length) throw new Error('Invalid litematic: no regions found')

  const regions = regionTags.map((r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      throw new Error('Invalid litematic region')
    }
    const reg = r as Compound
    const xyz = (c: Tag, label: string): Vec3 => {
      if (!c || typeof c !== 'object' || Array.isArray(c)) {
        throw new Error(`Invalid litematic region ${label}`)
      }
      const o = c as Compound
      return [num(o.x), num(o.y), num(o.z)]
    }
    const pos = xyz(reg.Position, 'Position')
    const size = xyz(reg.Size, 'Size')
    const n: Vec3 = [Math.abs(size[0]), Math.abs(size[1]), Math.abs(size[2])]
    const count = validateBounds(n)
    if (!Array.isArray(reg.BlockStatePalette) || reg.BlockStatePalette.length === 0) {
      throw new Error('Invalid litematic region: missing BlockStatePalette')
    }
    if (!(reg.BlockStates instanceof Uint32Array)) {
      throw new Error('Invalid litematic region: missing BlockStates long array')
    }
    const pal = reg.BlockStatePalette.map(stateOf)
    const bits = Math.max(2, (pal.length - 1).toString(2).length)
    const words = reg.BlockStates
    const neededBits = count * bits
    if (words.length * 32 < neededBits) {
      throw new Error('Truncated litematic BlockStates data')
    }
    const mask = bits >= 32 ? 0xffffffff : (1 << bits) - 1
    const min: Vec3 = [
      size[0] < 0 ? pos[0] + size[0] + 1 : pos[0],
      size[1] < 0 ? pos[1] + size[1] + 1 : pos[1],
      size[2] < 0 ? pos[2] + size[2] + 1 : pos[2]
    ]
    return { min, n, pal, bits, mask, words, count }
  })

  let loX = Infinity
  let loY = Infinity
  let loZ = Infinity
  let hiX = -Infinity
  let hiY = -Infinity
  let hiZ = -Infinity
  for (const r of regions) {
    if (r.min[0] < loX) loX = r.min[0]
    if (r.min[1] < loY) loY = r.min[1]
    if (r.min[2] < loZ) loZ = r.min[2]
    if (r.min[0] + r.n[0] > hiX) hiX = r.min[0] + r.n[0]
    if (r.min[1] + r.n[1] > hiY) hiY = r.min[1] + r.n[1]
    if (r.min[2] + r.n[2] > hiZ) hiZ = r.min[2] + r.n[2]
  }
  const lo: Vec3 = [loX, loY, loZ]
  const size: Vec3 = [hiX - loX, hiY - loY, hiZ - loZ]
  const totalCells = validateBounds(size)

  const palette = ['minecraft:air']
  const ids = new Map<string, number>([['minecraft:air', 0]])
  const data = new Uint16Array(totalCells)
  const [sx, , sz] = size

  for (const r of regions) {
    // region palette[0] is air: later regions only paint their solid cells
    const lut = new Uint16Array(r.pal.length)
    for (let k = 0; k < r.pal.length; k++) {
      const s = r.pal[k]
      if (isAir(s)) {
        lut[k] = 0
      } else {
        let id = ids.get(s)
        if (id === undefined) {
          if (palette.length >= MAX_PALETTE) {
            throw new Error(`Schematic palette exceeds ${MAX_PALETTE} distinct block states`)
          }
          id = palette.push(s) - 1
          ids.set(s, id)
        }
        lut[k] = id
      }
    }

    const { bits, mask, words, count } = r
    const lutLen = lut.length
    const ox = r.min[0] - loX
    const oy = r.min[1] - loY
    const oz = r.min[2] - loZ

    // Fast flat unpack when this region spans the entire bounding grid (common single-region case)
    if (regions.length === 1 && ox === 0 && oy === 0 && oz === 0) {
      for (let i = 0, at = 0; i < count; i++, at += bits) {
        const w = at >>> 5
        const off = at & 31
        let val = words[w] >>> off
        if (off + bits > 32) val |= (words[w + 1] ?? 0) << (32 - off)
        const rawIdx = (val & mask) >>> 0
        if (rawIdx < lutLen) data[i] = lut[rawIdx]
      }
      continue
    }

    const [rx, ry, rz] = r.n
    let at = 0
    for (let y = 0; y < ry; y++) {
      const yBase = (y + oy) * sz
      for (let z = 0; z < rz; z++) {
        const rowBase = (yBase + z + oz) * sx + ox
        for (let x = 0; x < rx; x++, at += bits) {
          const w = at >>> 5
          const off = at & 31
          let val = words[w] >>> off
          if (off + bits > 32) val |= (words[w + 1] ?? 0) << (32 - off)
          const rawIdx = (val & mask) >>> 0
          if (rawIdx < lutLen) {
            const v = lut[rawIdx]
            if (v) data[rowBase + x] = v
          }
        }
      }
    }
  }

  return { min: lo, size, palette, data }
}

function sponge(t: Compound): Schematic {
  const size: Vec3 = [num(t.Width), num(t.Height), num(t.Length)]
  const totalCells = validateBounds(size)
  const blocks = (t.Blocks ?? t) as Compound // v3 nests Palette/Data under Blocks
  const pal = blocks.Palette
  const raw = blocks.Data ?? blocks.BlockData
  if (!pal || typeof pal !== 'object' || Array.isArray(pal)) {
    throw new Error('Invalid Sponge schematic: missing Palette')
  }
  if (!(raw instanceof Int8Array)) {
    throw new Error('Invalid Sponge schematic: missing block data')
  }

  let maxIdx = -1
  const entries = Object.entries(pal as Compound)
  for (let k = 0; k < entries.length; k++) {
    const idx = num(entries[k][1])
    if (!Number.isInteger(idx) || idx < 0) {
      throw new Error(`Invalid Sponge palette index ${idx}`)
    }
    if (idx > maxIdx) maxIdx = idx
  }
  if (maxIdx > MAX_PALETTE) {
    throw new Error(`Sponge palette index ${maxIdx} exceeds safety limit`)
  }

  // keep palette[0] air: remap the file's ids
  const palette = ['minecraft:air']
  const lut = new Uint16Array(Math.max(0, maxIdx + 1))
  for (let k = 0; k < entries.length; k++) {
    const [state, rawId] = entries[k]
    const idx = num(rawId)
    if (isAir(state)) {
      lut[idx] = 0
    } else {
      if (palette.length >= MAX_PALETTE) {
        throw new Error(`Schematic palette exceeds ${MAX_PALETTE} distinct block states`)
      }
      lut[idx] = palette.push(state) - 1
    }
  }

  const data = new Uint16Array(totalCells)
  const rawLen = raw.length
  const lutLen = lut.length
  // varints in file order x + z*W + y*W*L, the same order as ours
  let p = 0
  let i = 0
  for (; i < totalCells && p < rawLen; i++) {
    let val = 0
    let shift = 0
    for (;;) {
      if (p >= rawLen) throw new Error('Truncated Sponge block data varint')
      const b = raw[p++] & 0xff
      val |= (b & 0x7f) << shift
      if (!(b & 0x80)) break
      shift += 7
      if (shift > 28) throw new Error('Malformed Sponge block data varint')
    }
    if (val < 0 || val >= lutLen) {
      throw new Error(`Unknown Sponge palette index ${val}`)
    }
    data[i] = lut[val]
  }
  if (i < totalCells) {
    throw new Error(`Truncated Sponge block data: expected ${totalCells} cells, got ${i}`)
  }
  return { min: [0, 0, 0], size, palette, data }
}

export async function readSchematic(buf: ArrayBuffer | Uint8Array): Promise<Schematic> {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  const root = readNbt(await gunzip(bytes))
  const t = (root.Schematic as Compound | undefined) ?? root
  if ('Regions' in t) return litematic(t)
  if ('Width' in t) return sponge(t)
  throw new Error(`unrecognized schematic (keys ${Object.keys(t).slice(0, 8).join(', ')})`)
}
