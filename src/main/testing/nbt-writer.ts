import { deflateSync, gzipSync } from 'zlib'

/** Minimal NBT writer for building test fixtures (modern, flattened, legacy chunks & level.dat). */
export class NbtWriter {
  private chunks: Uint8Array[] = []
  private push(b: Uint8Array): void {
    this.chunks.push(b)
  }
  byte(v: number): void {
    this.push(new Uint8Array([v & 0xff]))
  }
  short(v: number): void {
    const b = new Uint8Array(2)
    new DataView(b.buffer).setInt16(0, v)
    this.push(b)
  }
  int(v: number): void {
    const b = new Uint8Array(4)
    new DataView(b.buffer).setInt32(0, v)
    this.push(b)
  }
  double(v: number): void {
    const b = new Uint8Array(8)
    new DataView(b.buffer).setFloat64(0, v)
    this.push(b)
  }
  str(s: string): void {
    const bytes = new TextEncoder().encode(s)
    this.short(bytes.length)
    this.push(bytes)
  }
  tag(type: number, name: string): void {
    this.byte(type)
    this.str(name)
  }
  tByte(name: string, v: number): void {
    this.tag(1, name)
    this.byte(v)
  }
  tInt(name: string, v: number): void {
    this.tag(3, name)
    this.int(v)
  }
  tStr(name: string, s: string): void {
    this.tag(8, name)
    this.str(s)
  }
  list(name: string, itemType: number, len: number): void {
    this.tag(9, name)
    this.byte(itemType)
    this.int(len)
  }
  compound(name: string, fn: () => void): void {
    this.tag(10, name)
    fn()
    this.byte(0)
  }
  longArray(name: string, longs: bigint[]): void {
    this.tag(12, name)
    this.int(longs.length)
    const b = new Uint8Array(longs.length * 8)
    const v = new DataView(b.buffer)
    longs.forEach((val, i) => v.setBigInt64(i * 8, BigInt.asIntN(64, val)))
    this.push(b)
  }
  intArray(name: string, ints: number[]): void {
    this.tag(11, name)
    this.int(ints.length)
    const b = new Uint8Array(ints.length * 4)
    const v = new DataView(b.buffer)
    ints.forEach((val, i) => v.setInt32(i * 4, val))
    this.push(b)
  }
  byteArray(name: string, bytes: Uint8Array): void {
    this.tag(7, name)
    this.int(bytes.length)
    this.push(bytes)
  }
  finish(): Uint8Array {
    const total = this.chunks.reduce((s, c) => s + c.length, 0)
    const out = new Uint8Array(total)
    let off = 0
    for (const c of this.chunks) {
      out.set(c, off)
      off += c.length
    }
    return out
  }
  gzip(): Uint8Array {
    return gzipSync(this.finish())
  }
}

export function packLongsBigInt(values: number[], bits: number, padded = true): bigint[] {
  if (padded) {
    const per = Math.floor(64 / bits)
    const out: bigint[] = []
    for (let i = 0; i < values.length; i += per) {
      let word = 0n
      for (let k = 0; k < per && i + k < values.length; k++)
        word |= BigInt(values[i + k]) << BigInt(k * bits)
      out.push(word)
    }
    return out
  }
  const longs = new Array<bigint>(Math.ceil((values.length * bits) / 64)).fill(0n)
  const mask64 = (1n << 64n) - 1n
  for (let i = 0; i < values.length; i++) {
    const bit = i * bits
    const w = bit >> 6
    const shift = bit & 63
    longs[w] = (longs[w] | (BigInt(values[i]) << BigInt(shift))) & mask64
    if (shift + bits > 64) {
      longs[w + 1] = (longs[w + 1] | (BigInt(values[i]) >> BigInt(64 - shift))) & mask64
    }
  }
  return longs
}

/** Wraps raw chunk NBT bytes into a single-chunk (0, 0) zlib-compressed .mca region buffer. */
export function makeRegionFile(chunkBytes: Uint8Array): Uint8Array {
  const compressed = deflateSync(chunkBytes)
  const body = new Uint8Array(5 + compressed.length)
  new DataView(body.buffer).setUint32(0, compressed.length + 1)
  body[4] = 2 // zlib
  body.set(compressed, 5)
  const sectors = Math.ceil(body.length / 4096)
  const out = new Uint8Array(8192 + sectors * 4096)
  out[2] = 2
  out[3] = sectors
  out.set(body, 8192)
  return out
}
