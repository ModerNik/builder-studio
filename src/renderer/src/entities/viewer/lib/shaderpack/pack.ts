// Reads an Iris / OptiFine shader pack: its options, shaders.properties, block ids and programs.
import { strFromU8, unzipSync } from 'fflate'
import type { ShaderPackFiles } from '@shared/api'
import { evaluate, type ExprValue } from './expr'
import {
  Conditionals,
  condition,
  DEFINE,
  expand,
  macro,
  parseFile,
  preprocess,
  TOKEN,
  type Macros,
  type SourceFile
} from './preprocess'
import { link, translate } from './glsl'

export type PackDimension = 'overworld' | 'nether' | 'end'
const FOLDERS: Record<PackDimension, string> = {
  overworld: 'world0',
  nether: 'world-1',
  end: 'world1'
}
const DIMENSION_IDS: Record<PackDimension, string> = {
  overworld: 'minecraft:overworld',
  nether: 'minecraft:the_nether',
  end: 'minecraft:the_end'
}

/** Iris' render stages, in its order: packs compare `renderStage` to them. */
const STAGES =
  'NONE SKY SUNSET CUSTOM_SKY SUN MOON STARS VOID TERRAIN_SOLID TERRAIN_CUTOUT_MIPPED TERRAIN_CUTOUT ENTITIES BLOCK_ENTITIES DESTROY OUTLINE DEBUG HAND_SOLID TERRAIN_TRANSLUCENT TRIPWIRE PARTICLES CLOUDS RAIN_SNOW WORLD_BORDER HAND_TRANSLUCENT'.split(
    ' '
  )
export const renderStage = (name: string): number => STAGES.indexOf(name)

// WebGL2 has no compute shaders, like macOS' OpenGL: packs already switch off what needs them there
const ENVIRONMENT: Record<string, string> = {
  MC_VERSION: '12111',
  MC_GL_VERSION: '410',
  MC_GLSL_VERSION: '410',
  MC_OS_MAC: '',
  MC_GL_VENDOR_OTHER: '',
  MC_GL_RENDERER_OTHER: '',
  IS_IRIS: '',
  IRIS_VERSION: '10800',
  MC_RENDER_QUALITY: '1.0',
  MC_SHADOW_QUALITY: '1.0',
  MC_HAND_DEPTH: '0.125',
  MC_NORMAL_MAP: '',
  MC_SPECULAR_MAP: '',
  ...Object.fromEntries(STAGES.map((s, i) => [`MC_RENDER_STAGE_${s}`, String(i)])),
  IRIS_FEATURE_SEPARATE_HARDWARE_SAMPLERS: '',
  IRIS_FEATURE_PER_BUFFER_BLENDING: ''
}
const UNSUPPORTED_FEATURES = /^(COMPUTE_SHADERS|CUSTOM_IMAGES|SSBO|TESSELLATION_SHADERS)$/
/** Options that need those features and, left on, replace the picture with a warning. */
const UNSUPPORTED_OPTIONS = [
  ['COLORED_LIGHTING', '0'],
  ['WORLD_SPACE_REFLECTIONS', '-1']
] as const

// what a uniform compares to; any stable number per name does
const constants = new Map<string, number>([
  ['PPT_NONE', 0],
  ['PPT_RAIN', 1],
  ['PPT_SNOW', 2]
])
/** Number behind a BIOME_*, CAT_* or PPT_* name, or undefined for any other name. */
export function constant(name: string): number | undefined {
  if (!/^(BIOME|CAT|PPT)_/.test(name)) return undefined
  if (!constants.has(name)) constants.set(name, 1000 + constants.size)
  return constants.get(name)
}

export interface ProgramSource {
  name: string
  vertex: string
  fragment: string
  drawBuffers: number[]
  /** Fragment outputs the shader really writes. */
  outputs: Set<number>
  mipmapped: string[]
  uniformDefaults: Map<string, number>
}

export interface CustomUniform {
  name: string
  expr: string[]
}

export class ShaderPack {
  readonly properties = new Map<string, string>()
  /** `const` settings of the programs built so far, such as shadowMapResolution. */
  readonly consts = new Map<string, string>()
  readonly customs: CustomUniform[] = []
  /** Programs that did not translate, with the reason. */
  readonly problems: { program: string; reason: string }[] = []
  private readonly files: Map<string, Uint8Array>
  private readonly options: Map<string, string>
  private readonly parsed = new Map<string, SourceFile | null>()
  private readonly macros: Macros = new Map(
    Object.entries(ENVIRONMENT).map(([k, v]) => macro(k, v))
  )
  private readonly folder: string
  /** Where programs come from: a dimension with a folder of its own uses nothing else, as in the game. */
  private readonly programs: string

  constructor(
    source: ShaderPackFiles,
    readonly dimension: PackDimension
  ) {
    this.files = packFiles(source)
    if (!this.files.size)
      throw new Error('This file has no shaders folder, so it is not a shader pack')
    this.options = new Map(
      [...source.options.matchAll(/^\s*([\w.]+)\s*=\s*(.*?)\s*$/gm)].map((m) => [m[1], m[2]])
    )
    for (const [name, value] of UNSUPPORTED_OPTIONS) this.options.set(name, value)
    this.folder = this.dimensionFolder()
    const own = [...this.files.keys()].some((f) => f.startsWith(this.folder) && f.endsWith('.fsh'))
    this.programs = own ? this.folder : ''
    const defines = this.optionDefines()
    for (const [key, value] of this.readProperties('shaders.properties', defines)) {
      this.properties.set(key, value)
      const custom = /^(?:uniform|variable)\.\w+\.(\w+)$/.exec(key)
      if (custom) this.customs.push({ name: custom[1], expr: value.match(TOKEN_EXPR) ?? [] })
    }
    const missing = (this.properties.get('iris.features.required') ?? '')
      .split(/\s+/)
      .filter((f) => UNSUPPORTED_FEATURES.test(f))
    if (missing.length)
      throw new Error(
        `This shader pack needs ${missing.join(', ')}, which Render Studio cannot run`
      )
  }

  file(path: string): Uint8Array | null {
    return this.files.get(path.replace(/^\/+/, '')) ?? null
  }

  has(program: string): boolean {
    return this.files.has(`${this.programs}${program}.fsh`)
  }

  private source = (path: string): SourceFile | null => {
    let known = this.parsed.get(path)
    if (known === undefined) {
      const bytes = this.files.get(path)
      known = bytes ? parseFile(strFromU8(bytes), this.options) : null
      this.parsed.set(path, known)
    }
    return known
  }

  private dimensionFolder(): string {
    const text = this.files.get('dimension.properties')
    const wanted = DIMENSION_IDS[this.dimension]
    let fallback = ''
    if (text)
      for (const [, folder, ids] of strFromU8(text).matchAll(
        /^\s*dimension\.(\S+)\s*=\s*(.*)$/gm
      )) {
        const list = ids.trim().split(/\s+/)
        if (list.includes(wanted)) return `${folder}/`
        if (list.includes('*')) fallback ||= `${folder}/`
      }
    const own = `${FOLDERS[this.dimension]}/`
    return [...this.files.keys()].some((f) => f.startsWith(own)) ? own : fallback
  }

  /** Every option the pack's sources define, for the conditions in its .properties files. */
  private optionDefines(): Macros {
    const out: Macros = new Map(this.macros)
    for (const [path, bytes] of this.files) {
      if (!/\.(glsl|[fvgc]sh|settings|inc|h)$/.test(path)) continue
      const text = strFromU8(bytes)
      if (!text.includes('define')) continue
      for (const line of text.split('\n')) {
        const m = line.includes('define') && DEFINE.exec(line.trimEnd())
        if (!m || out.has(m[2])) continue
        const choice = this.options.get(m[2])
        const on = choice === undefined ? !m[1] : choice !== 'false'
        if (on) out.set(...macro(m[2], choice && choice !== 'true' ? choice : (m[3] ?? '')))
      }
    }
    return out
  }

  private *readProperties(path: string, macros: Macros): Generator<[string, string]> {
    const bytes = this.files.get(path)
    if (!bytes) return
    const cond = new Conditionals()
    for (const line of strFromU8(bytes)
      .replace(/\r/g, '')
      .replace(/\\\n\s*/g, ' ')
      .split('\n')) {
      const directive = /^\s*#\s*(ifdef|ifndef|if|elif|else|endif|define|undef)\b\s*(.*)$/.exec(
        line
      )
      if (directive) {
        const [, name, body] = directive
        if (
          cond.handle(name, (kind) =>
            kind === 'if'
              ? condition(body, macros, constant)
              : macros.has(body.trim()) === (kind === 'ifdef')
          )
        )
          continue
        const define = cond.active && name === 'define' && /^(\w+)\s*(.*)$/.exec(body)
        if (define) macros.set(...macro(define[1], define[2]))
        continue
      }
      if (!cond.active || /^\s*[#!]/.test(line)) continue
      const eq = line.indexOf('=')
      if (eq < 0) continue
      const key = line.slice(0, eq).trim()
      let value = line.slice(eq + 1).trim()
      if (/^(size|scale|alphaTest)\./.test(key))
        value = value.replace(/[A-Za-z_]\w*/g, (n) => macros.get(n)?.body.join('') ?? n)
      if (/^program\..*\.enabled$/.test(key))
        // options read as booleans here: a switched-on one has no value
        value = value.replace(/[A-Za-z_]\w*/g, (n) =>
          n === 'true' || n === 'false'
            ? n
            : macros.has(n)
              ? macros.get(n)!.body.join('') || '1'
              : '0'
        )
      yield [key, value]
    }
  }

  /** Block id by state from block.properties: `ids(name, props)` is -1 for a block the pack does not list. */
  blockIds(): (name: string, props: Record<string, string>) => number {
    const rules = new Map<string, { id: number; props: [string, string][] }[]>()
    for (const [key, value] of this.readProperties('block.properties', this.optionDefines())) {
      const id = /^block\.(-?\d+)$/.exec(key)
      if (!id) continue
      for (const entry of value.split(/\s+/).filter(Boolean)) {
        const parts = entry.split(':')
        const named = parts.length > 1 && !parts[1].includes('=')
        const name = named
          ? parts[0] === 'minecraft'
            ? parts[1]
            : `${parts[0]}:${parts[1]}`
          : parts[0]
        const props = parts
          .slice(named ? 2 : 1)
          .filter((p) => p.includes('='))
          .map((p) => p.split('=') as [string, string])
        const list = rules.get(name)
        const rule = { id: Number(id[1]), props }
        if (list) list.push(rule)
        else rules.set(name, [rule])
      }
    }
    const listed = rules.size > 0
    return (name, props) => {
      const hit = rules
        .get(name)
        ?.find((r) => r.props.every(([k, v]) => v.split(',').includes(props[k] ?? '')))
      return hit?.id ?? (listed ? -1 : (LEGACY_IDS.find(([re]) => re.test(name))?.[1] ?? -1))
    }
  }

  private enabled(name: string): boolean {
    const value =
      this.properties.get(`program.${this.folder}${name}.enabled`) ??
      this.properties.get(`program.${name}.enabled`)
    return value === undefined || !!evaluate(value, constant)
  }

  /** The first program of `names` the pack has, translated; null when it has none or it is switched off. */
  program(names: readonly string[], alphaTest: number | null = null): ProgramSource | null {
    for (const name of names) {
      if (!this.has(name)) continue
      if (!this.enabled(name)) return null
      try {
        return this.translateProgram(name, `${this.programs}${name}`, alphaTest)
      } catch (e) {
        this.problems.push({ program: name, reason: e instanceof Error ? e.message : String(e) })
        return null
      }
    }
    return null
  }

  private translateProgram(name: string, path: string, alphaTest: number | null): ProgramSource {
    const vsh = this.files.has(`${path}.vsh`) ? `${path}.vsh` : null
    const run = (file: string): ReturnType<typeof preprocess> =>
      preprocess(file, this.source, this.macros, constant)
    const fragment = run(`${path}.fsh`)
    const vertex = vsh ? run(vsh) : null
    if (vertex) this.readConsts(vertex)
    const mipmapped = this.readConsts(fragment)
    const vs = translate(vertex?.tokens ?? DEFAULT_VERTEX, 'vertex')
    // WebGL reads 16 textures at once, desktop 32: over that, stained glass casts an untinted light
    const reads = new Set(
      fragment.tokens.filter((_, i, all) => /^[iu]?sampler/.test(all[i - 1] ?? ''))
    )
    const white = reads.size > 16 ? ['shadowcolor', 'shadowcolor0', 'shadowcolor1'] : []
    const fs = translate(fragment.tokens, 'fragment', white)
    const override = /^GREATER\s+([\d.]+)/.exec(this.properties.get(`alphaTest.${name}`) ?? '')
    const off = /^(off|false)/.test(this.properties.get(`alphaTest.${name}`) ?? '')
    const [vertexText, fragmentText] = link(
      vs,
      fs,
      alphaTest === null || off ? null : override ? Number(override[1]) : alphaTest
    )
    return {
      name,
      vertex: vertexText,
      fragment: fragmentText,
      drawBuffers: drawBuffers(fragment.directives),
      outputs: new Set(fs.outputs.keys()),
      mipmapped,
      uniformDefaults: new Map([...vs.uniformDefaults, ...fs.uniformDefaults])
    }
  }

  /** Keep the pack settings a shader states as constants; returns the buffers it wants mipmapped. */
  private readConsts({ directives, macros }: ReturnType<typeof preprocess>): string[] {
    const mipmapped: string[] = []
    for (const [, name, raw] of directives.matchAll(/const\s+\w+\s+(\w+)\s*=\s*([^;]+);/g)) {
      const out: string[] = []
      expand(raw.match(TOKEN) ?? [], macros, [], out)
      const value = out.join(' ')
      const mip = /^(\w+)MipmapEnabled$/.exec(name)
      if (mip) {
        if (value === 'true') mipmapped.push(mip[1])
      } else if (SETTING.test(name)) this.consts.set(name, value)
    }
    return mipmapped
  }

  number(name: string, fallback: number): number {
    const value = this.consts.get(name)
    const n = value === undefined ? NaN : Number(evaluate(value, () => NaN) as ExprValue)
    return Number.isFinite(n) ? n : fallback
  }
}

const TOKEN_EXPR = /[A-Za-z_]\w*|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|&&|\|\||[<>=!]=|\S/g
const SETTING =
  /Format$|Clear$|ClearColor$|^shadow|^sunPathRotation$|^noiseTextureResolution$|^ambientOcclusionLevel$/

// packs older than block.properties compare against the ids of Minecraft 1.12
const LEGACY_IDS: [RegExp, number][] = [
  [/^(water|bubble_column)$/, 8],
  [/^lava$/, 10],
  [/^(short_grass|grass|fern)$/, 31],
  [/leaves$/, 18],
  [/^(soul_|redstone_)?(wall_)?torch$/, 50],
  [/^(soul_)?fire$/, 51],
  [/^glowstone$/, 89],
  [/^(tall_grass|large_fern|sunflower|lilac|rose_bush|peony)$/, 175],
  [/^vine$/, 106],
  [/^ice$/, 79],
  [/stained_glass$/, 95]
]

const DEFAULT_VERTEX =
  'varying vec2 texcoord ; void main ( ) { gl_Position = ftransform ( ) ; texcoord = gl_MultiTexCoord0 . xy ; }'.split(
    ' '
  )

export function drawBuffers(directives: string): number[] {
  const all = [...directives.matchAll(/(DRAWBUFFERS|RENDERTARGETS):\s*([\d,\s]+)/g)]
  const last = all[all.length - 1]
  if (!last) return [0]
  return (last[1] === 'DRAWBUFFERS' ? [...last[2].replace(/\D/g, '')] : last[2].split(','))
    .map((n) => Number(String(n).trim()))
    .filter((n) => Number.isInteger(n))
}

const MAX_UNPACKED = 512 * 1024 * 1024

/** The pack's `shaders/` files by path; the folder may sit inside another one in the zip. */
function packFiles(source: ShaderPackFiles): Map<string, Uint8Array> {
  let size = 0
  const wanted = (f: { name: string; originalSize: number }): boolean => {
    if (!/(^|\/)shaders\//.test(f.name)) return false
    size += f.originalSize
    if (size > MAX_UNPACKED) throw new Error('This file is too large to be a shader pack')
    return true
  }
  const found = source.zip
    ? Object.entries(unzipSync(source.zip, { filter: wanted }))
    : Object.entries(source.files ?? {})
  const out = new Map<string, Uint8Array>()
  for (const [name, bytes] of found) {
    const path = name.replaceAll('\\', '/')
    const at = path.startsWith('shaders/') ? 0 : path.indexOf('/shaders/') + 1
    if (!path.endsWith('/')) out.set(path.slice(at + 8), bytes)
  }
  return out
}
