// Textures of a shader pack: buffer formats WebGL2 can draw to, the images a pack ships, and the game's own
// lightmap, sun and moon, drawn here because nothing from the game comes with the app.
import type { PackDimension, ShaderPack } from './pack'

type GL = WebGL2RenderingContext

export interface Caps {
  norm16: { [name: string]: number } | null
  snorm: boolean
  floatLinear: boolean
}

export interface Format {
  internal: number
  format: number
  type: number
  /** Which clear and sampler calls it takes. */
  kind: 'float' | 'int' | 'uint'
  filterable: boolean
}

export function deviceCaps(gl: GL): Caps {
  if (!gl.getExtension('EXT_color_buffer_float'))
    throw new Error('This graphics card cannot draw to float buffers, which shader packs need')
  gl.getExtension('EXT_float_blend')
  return {
    norm16: gl.getExtension('EXT_texture_norm16') as Caps['norm16'],
    snorm: !!gl.getExtension('EXT_render_snorm'),
    floatLinear: !!gl.getExtension('OES_texture_float_linear')
  }
}

/** The closest format WebGL2 can draw to: three-channel float and 16-bit ones gain a channel. */
export function bufferFormat(gl: GL, caps: Caps, name = 'RGBA'): Format {
  const [, channels, bits, suffix] = /^(R|RG|RGB|RGBA)(8|16|32)(F|I|UI|_SNORM)?$/.exec(name) ?? []
  const make = (
    internal: number,
    format: number,
    type: number,
    kind: Format['kind'] = 'float',
    filterable = true
  ): Format => ({ internal, format, type, kind, filterable })
  if (name === 'R11F_G11F_B10F') return make(gl.R11F_G11F_B10F, gl.RGB, gl.HALF_FLOAT)
  if (name === 'RGB10_A2') return make(gl.RGB10_A2, gl.RGBA, gl.UNSIGNED_INT_2_10_10_10_REV)
  if (name === 'RGB9_E5') return make(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT)
  if (!channels) return make(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
  const wide = channels === 'RGB' && !(bits === '8' && !suffix) ? 'RGBA' : channels
  const integer = suffix === 'I' || suffix === 'UI'
  const format = {
    R: integer ? gl.RED_INTEGER : gl.RED,
    RG: integer ? gl.RG_INTEGER : gl.RG,
    RGB: gl.RGB,
    RGBA: integer ? gl.RGBA_INTEGER : gl.RGBA
  }[wide as 'R' | 'RG' | 'RGB' | 'RGBA']
  const sized = (s: string): number => (gl as unknown as Record<string, number>)[s]
  if (integer) {
    const types = { 8: gl.BYTE, 16: gl.SHORT, 32: gl.INT }
    const unsigned = { 8: gl.UNSIGNED_BYTE, 16: gl.UNSIGNED_SHORT, 32: gl.UNSIGNED_INT }
    const type = (suffix === 'I' ? types : unsigned)[Number(bits) as 8 | 16 | 32]
    return make(
      sized(`${wide}${bits}${suffix}`),
      format,
      type,
      suffix === 'I' ? 'int' : 'uint',
      false
    )
  }
  if (suffix === 'F')
    return bits === '32'
      ? make(sized(`${wide}32F`), format, gl.FLOAT, 'float', caps.floatLinear)
      : make(sized(`${wide}16F`), format, gl.HALF_FLOAT)
  if (suffix === '_SNORM')
    return bits === '8' && caps.snorm
      ? make(sized(`${wide}8_SNORM`), format, gl.BYTE)
      : make(sized(`${wide}16F`), format, gl.HALF_FLOAT)
  if (bits === '16')
    return caps.norm16
      ? make(caps.norm16[`${wide}16_EXT`], format, gl.UNSIGNED_SHORT)
      : make(sized(`${wide}32F`), format, gl.FLOAT, 'float', caps.floatLinear)
  return make(sized(`${wide}8`), format, gl.UNSIGNED_BYTE)
}

export interface PackTexture {
  texture: WebGLTexture
  target: number
}

const PIXELS: Record<string, new (b: ArrayBuffer) => ArrayBufferView> = {
  UNSIGNED_BYTE: Uint8Array,
  BYTE: Int8Array,
  UNSIGNED_SHORT: Uint16Array,
  SHORT: Int16Array,
  HALF_FLOAT: Uint16Array,
  UNSIGNED_INT: Uint32Array,
  INT: Int32Array,
  FLOAT: Float32Array
}

export function filter(gl: GL, target: number, min: number, wrap: number, mag = min): void {
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, min)
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, mag)
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap)
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap)
  if (target === gl.TEXTURE_3D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, wrap)
}

export function pixelTexture(
  gl: GL,
  width: number,
  height: number,
  pixels: Uint8Array
): WebGLTexture {
  const t = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, t)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
  filter(gl, gl.TEXTURE_2D, gl.LINEAR, gl.CLAMP_TO_EDGE)
  return t
}

/** three.js leaves these at its own values, which would flip or multiply the pixels of an upload. */
export function plainUploads(gl: GL): void {
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0)
  gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, 0)
  gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0)
  gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0)
  gl.pixelStorei(gl.UNPACK_SKIP_IMAGES, 0)
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null)
}

/** The images `texture.*` and `customTexture.*` name, as `<stage>.<sampler>` (stage `*` for every one). */
export async function packTextures(
  gl: GL,
  caps: Caps,
  pack: ShaderPack,
  atlas: PackTexture
): Promise<Map<string, PackTexture[]>> {
  const out = new Map<string, PackTexture[]>()
  const wanted: [string, string][] = []
  for (const [key, value] of pack.properties) {
    const custom = /^customTexture\.(\w+)$/.exec(key)
    const stage = /^texture\.(\w+)(?:\.(\w+))?/.exec(key)
    if (custom) wanted.push([`*.${custom[1]}`, value])
    else if (stage) wanted.push([stage[2] ? `${stage[1]}.${stage[2]}` : `*.${stage[1]}tex`, value])
  }
  // the game's own images: the block atlas is here, any other reads as transparent
  const missing = (): PackTexture => ({
    texture: pixelTexture(gl, 1, 1, new Uint8Array(4)),
    target: gl.TEXTURE_2D
  })
  const loaded = new Map<string, Promise<PackTexture | null>>()
  await Promise.all(
    wanted.map(async ([name, spec]) => {
      if (!loaded.has(spec))
        loaded.set(
          spec,
          spec.includes('atlas/blocks') ? Promise.resolve(atlas) : loadTexture(gl, caps, pack, spec)
        )
      const t = await loaded.get(spec)
      out.set(name, [...(out.get(name) ?? []), t ?? missing()])
    })
  )
  return out
}

async function loadTexture(
  gl: GL,
  caps: Caps,
  pack: ShaderPack,
  spec: string
): Promise<PackTexture | null> {
  const [path, target, internal, ...rest] = spec.split(/\s+/)
  const bytes = pack.file(path)
  if (!bytes) return null
  if (!target) {
    const meta = pack.file(`${path}.mcmeta`)
    const text = meta ? new TextDecoder().decode(meta) : ''
    let image: ImageBitmap
    try {
      image = await createImageBitmap(new Blob([bytes as BlobPart]), {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none'
      })
    } catch {
      return null
    }
    const texture = gl.createTexture()!
    plainUploads(gl)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image)
    image.close()
    filter(
      gl,
      gl.TEXTURE_2D,
      /"blur"\s*:\s*false/.test(text) ? gl.NEAREST : gl.LINEAR,
      /"clamp"\s*:\s*true/.test(text) ? gl.CLAMP_TO_EDGE : gl.REPEAT
    )
    return { texture, target: gl.TEXTURE_2D }
  }
  const volume = target === 'TEXTURE_3D'
  const sizes = volume ? 3 : target === 'TEXTURE_1D' ? 1 : 2
  const [w, h = 1, d = 1] = rest.slice(0, sizes).map(Number)
  const [pixelFormat, pixelType] = rest.slice(sizes)
  const Pixels = PIXELS[pixelType]
  const names = gl as unknown as Record<string, number>
  const format = names[pixelFormat]
  const internalFormat = names[internal] ?? caps.norm16?.[`${internal}_EXT`]
  if (!Pixels || !format || !internalFormat) return null
  const texture = gl.createTexture()!
  const to = volume ? gl.TEXTURE_3D : gl.TEXTURE_2D
  plainUploads(gl)
  gl.bindTexture(to, texture)
  const pixels = new Pixels(bytes.slice().buffer)
  if (volume) gl.texImage3D(to, 0, internalFormat, w, h, d, 0, format, names[pixelType], pixels)
  else gl.texImage2D(to, 0, internalFormat, w, h, 0, format, names[pixelType], pixels)
  filter(gl, to, gl.LINEAR, volume ? gl.CLAMP_TO_EDGE : gl.REPEAT)
  return { texture, target: to }
}

export function noise(size: number): Uint8Array {
  const out = new Uint8Array(size * size * 4)
  let s = 0x2545f491
  for (let i = 0; i < out.length; i++) {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    out[i] = (i & 3) === 3 ? 255 : s >>> 24
  }
  return out
}

/** The game's 16 x 16 light colors: block light across, sky light down. `day` is 0 at night, 1 by day. */
export function lightmap(dimension: PackDimension, day: number): Uint8Array {
  const out = new Uint8Array(16 * 16 * 4)
  const curve = (l: number): number => l / 15 / (4 - (3 * l) / 15)
  const ambient = dimension === 'nether' ? [0.45, 0.38, 0.34] : [0.25, 0.28, 0.25]
  const sun = dimension === 'overworld' ? 0.2 + 0.8 * day : dimension === 'end' ? 0.25 : 0
  for (let sky = 0; sky < 16; sky++)
    for (let block = 0; block < 16; block++) {
      const b = curve(block) * 1.5
      const s = curve(sky) * sun
      const warm = [b, b * ((b * 0.6 + 0.4) * 0.6 + 0.4), b * (b * b * 0.6 + 0.4)]
      const cool = [s * (0.65 + 0.35 * day), s * (0.65 + 0.35 * day), s]
      const at = (sky * 16 + block) * 4
      for (let c = 0; c < 3; c++) {
        const v = Math.min(
          1,
          Math.max(dimension === 'overworld' ? 0.04 : ambient[c], 0) + warm[c] + cool[c]
        )
        // half of the brightness slider, as a new game has it
        out[at + c] = 255 * (v * 0.5 + (1 - (1 - v) ** 4) * 0.5)
      }
      out[at + 3] = 255
    }
  return out
}

/** A square sun or moon with a faint halo, where the game's 32 x 32 textures have theirs. */
export function celestialDisc(moon: boolean): Uint8Array {
  const out = new Uint8Array(32 * 32 * 4)
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      const d = Math.max(Math.abs(x - 15.5), Math.abs(y - 15.5))
      const v = d < 4 ? 1 : moon ? 0 : Math.max(0, 0.22 * (1 - (d - 4) / 9))
      const at = (y * 32 + x) * 4
      out.set(moon ? [205 * v, 214 * v, 230 * v, 255] : [255 * v, 250 * v, 215 * v, 255], at)
    }
  return out
}
