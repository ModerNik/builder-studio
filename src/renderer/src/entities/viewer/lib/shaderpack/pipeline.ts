// Runs a shader pack over the build the way Iris does, in raw WebGL2 on the renderer's own context:
// shadow, prepare, sky, terrain, deferred, water, composite, final. Frames of a still view are averaged, which
// gives anti-aliasing and lets the noise of the packs settle; an unchanged view then costs nothing.
import * as THREE from 'three'
import type { ShaderPackFiles } from '@shared/api'
import type { ExprValue } from './expr'
import { ATTRIBUTES } from './glsl'
import { renderStage, ShaderPack, type PackDimension, type ProgramSource } from './pack'
import { dimensionTime, sunAt } from './celestial'
import {
  bufferFormat,
  celestialDisc,
  deviceCaps,
  filter,
  lightmap,
  noise,
  packTextures,
  pixelTexture,
  plainUploads,
  type Caps,
  type Format,
  type PackTexture
} from './textures'
import { buildFrame, LEAST_SHADOW_DISTANCE, type Frame, type PackView } from './uniforms'
import { buildQuadIndices } from '../render/mesher-core'
import { ATLAS_MAX_MIP_LEVEL } from '../render/resources'
import { sortQuads, VERTEX_BYTES, VERTEX_LAYOUT, type PackWorld } from './world'

type GL = WebGL2RenderingContext
type Stage = 'gbuffers' | 'prepare' | 'deferred' | 'composite'

/** Frames a pack gets to settle its history before they count (some fill in 1 of 16 pixels a frame), and frames averaged after. */
export const SETTLE_FRAMES = 24
export const AVERAGED_FRAMES = 20
/** Bounded concurrent GLSL->HLSL/SPIR-V compiles so large packs do not OOM the GPU process. */
const COMPILE_CONCURRENCY = 3
/** Cap per-pass GPU fence waits during warm() so a stalled driver never hangs loading indefinitely. */
const WARM_PASS_TIMEOUT_MS = 10_000
const CONTEXT_LOST_ERROR = 'The graphics card stopped responding to this pack'

interface Bound {
  texture: WebGLTexture | null
  sampler: WebGLSampler | null
}
interface Uniform {
  name: string
  at: WebGLUniformLocation
  type: number
  sampler?: { unit: number; target: number; bind: () => Bound; buffer: number }
}
interface Pass {
  source: ProgramSource
  stage: Stage
  program: WebGLProgram
  uniforms: Uniform[]
}
interface ColorBuffer {
  format: Format
  width: number
  height: number
  levels: number
  clear: number[] | null
  sides: [WebGLTexture | null, WebGLTexture | null]
}

const ALIASES = 'gcolor gdepth gnormal composite gaux1 gaux2 gaux3 gaux4'.split(' ')
/** Number of the color buffer a sampler name stands for, or -1. */
export function bufferIndex(name: string): number {
  const n = /^colortex(\d+)$/.exec(name)
  return n ? Number(n[1]) : ALIASES.indexOf(name)
}

const LIT = ['gbuffers_textured_lit', 'gbuffers_textured', 'gbuffers_basic']
const CHAINS = {
  shadowSolid: ['shadow_solid', 'shadow'],
  shadowCutout: ['shadow_cutout', 'shadow'],
  shadowWater: ['shadow_water', 'shadow'],
  sky: ['gbuffers_skybasic', 'gbuffers_basic'],
  skyTextured: ['gbuffers_skytextured', 'gbuffers_textured', 'gbuffers_basic'],
  solid: ['gbuffers_terrain_solid', 'gbuffers_terrain', ...LIT],
  cutout: ['gbuffers_terrain_cutout', 'gbuffers_terrain', ...LIT],
  water: ['gbuffers_water', 'gbuffers_terrain', ...LIT]
}
type Geometry = keyof typeof CHAINS

export class ShaderPipeline {
  /** Passes that did not run, with the reason. */
  readonly problems: { program: string; reason: string }[] = []
  private readonly gl: GL
  private readonly caps: Caps
  private readonly geometry = new Map<Geometry, Pass>()
  private readonly fullscreen: Record<'prepare' | 'deferred' | 'composite', Pass[]> = {
    prepare: [],
    deferred: [],
    composite: []
  }
  private final: Pass | null = null
  private copy!: { program: WebGLProgram; source: WebGLUniformLocation | null }
  private textures = new Map<string, PackTexture[]>()
  private readonly buffers = new Map<number, ColorBuffer>()
  private readonly flipped = new Set<number>()
  private readonly fbos = new Map<string, WebGLFramebuffer>()
  private readonly samplers: Record<'linear' | 'nearest' | 'mip' | 'shadow' | 'atlas', WebGLSampler>
  private readonly blank: { [target: number]: WebGLTexture } = {}
  private readonly fixed: Record<
    'light' | 'normals' | 'specular' | 'noise' | 'sun' | 'moon' | 'white',
    WebGLTexture
  >
  private depth: [WebGLTexture, WebGLTexture] | null = null
  private output: WebGLTexture | null = null
  private average: WebGLTexture | null = null
  private shadow: {
    depth: [WebGLTexture, WebGLTexture]
    colors: WebGLTexture[]
    size: number
  } | null = null
  private shadowStale = true
  private sunTime = NaN
  private width = 0
  private height = 0
  private readonly indexed: { [fn: string]: (...a: number[]) => void } | null
  private readonly quad: { array: WebGLVertexArrayObject; buffer: WebGLBuffer }
  private readonly sky: { array: WebGLVertexArrayObject; buffer: WebGLBuffer }
  private build: {
    array: WebGLVertexArrayObject
    buffers: WebGLBuffer[]
    world: PackWorld
    sortedFrom: THREE.Vector3 | null
  } | null = null
  private frame: Frame | null = null
  private frames = 0
  private still = 0
  private jitter: [number, number] = [0, 0]
  private skyTexture: WebGLTexture | null = null

  private constructor(
    private readonly renderer: THREE.WebGLRenderer,
    readonly pack: ShaderPack,
    private readonly atlas: { texture: WebGLTexture; width: number; height: number }
  ) {
    const gl = (this.gl = renderer.getContext() as GL)
    this.caps = deviceCaps(gl)
    this.indexed = gl.getExtension('OES_draw_buffers_indexed')
    const sampler = (min: number, mag: number, set?: (s: WebGLSampler) => void): WebGLSampler => {
      const s = gl.createSampler()!
      gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, min)
      gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, mag)
      for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R])
        gl.samplerParameteri(s, wrap, gl.CLAMP_TO_EDGE)
      set?.(s)
      return s
    }
    this.samplers = {
      linear: sampler(gl.LINEAR, gl.LINEAR),
      nearest: sampler(gl.NEAREST, gl.NEAREST),
      mip: sampler(gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR),
      shadow: sampler(gl.LINEAR, gl.LINEAR, (s) =>
        gl.samplerParameteri(s, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE)
      ),
      atlas: sampler(gl.NEAREST_MIPMAP_LINEAR, gl.NEAREST, (s) =>
        gl.samplerParameterf(s, gl.TEXTURE_MAX_LOD, ATLAS_MAX_MIP_LEVEL)
      )
    }
    plainUploads(gl)
    const size = pack.number('noiseTextureResolution', 256)
    this.fixed = {
      light: pixelTexture(gl, 16, 16, lightmap(pack.dimension, 1)),
      normals: pixelTexture(gl, 1, 1, new Uint8Array([128, 128, 255, 255])),
      specular: pixelTexture(gl, 1, 1, new Uint8Array(4)),
      noise: pixelTexture(gl, size, size, noise(size)),
      sun: pixelTexture(gl, 32, 32, celestialDisc(false)),
      moon: pixelTexture(gl, 32, 32, celestialDisc(true)),
      white: pixelTexture(gl, 1, 1, new Uint8Array(4).fill(255))
    }
    gl.bindTexture(gl.TEXTURE_2D, this.fixed.noise)
    filter(gl, gl.TEXTURE_2D, gl.LINEAR, gl.REPEAT)
    this.quad = this.simpleArray([
      [0, 0, 0, 0, 0],
      [1, 0, 0, 1, 0],
      [0, 1, 0, 0, 1],
      [1, 1, 0, 1, 1]
    ])
    this.sky = this.simpleArray([])
  }

  /** Read, translate and compile a pack. Compiling runs beside the page, so the app stays responsive. */
  static async create(
    renderer: THREE.WebGLRenderer,
    files: ShaderPackFiles,
    opts: {
      dimension: PackDimension
      atlas: THREE.Texture | null
      stale?: () => boolean
      onProgress?: (done: number) => void
    }
  ): Promise<ShaderPipeline | null> {
    let pack = new ShaderPack(files, opts.dimension)
    // a pack only shades shadows this near the camera, and the viewer looks from farther away than a player
    pack.program(CHAINS.cutout, 0.1)
    pack.program(['composite', 'composite1', 'deferred', 'deferred1'])
    if (pack.number('shadowDistance', 160) < LEAST_SHADOW_DISTANCE)
      pack = new ShaderPack(
        { ...files, options: `${files.options}\nshadowDistance=${LEAST_SHADOW_DISTANCE}.0` },
        opts.dimension
      )
    pack.problems.length = 0

    if ((renderer.getContext() as GL).isContextLost()) throw new Error(CONTEXT_LOST_ERROR)
    const texture = opts.atlas ?? whiteTexture()
    renderer.initTexture(texture)
    const image = texture.image as { width: number; height: number }
    const uploaded = (renderer.properties.get(texture) as { __webglTexture: WebGLTexture })
      .__webglTexture
    const pipeline = new ShaderPipeline(renderer, pack, { texture: uploaded, ...sizeOf(image) })
    try {
      const ok = await pipeline.compile(opts.stale ?? (() => false), opts.onProgress)
      if (ok) return pipeline
    } catch (e) {
      pipeline.dispose()
      throw e
    }
    pipeline.dispose()
    return null
  }

  private async compile(
    stale: () => boolean,
    onProgress?: (done: number) => void
  ): Promise<boolean> {
    const { gl, pack } = this
    const parallel = gl.getExtension('KHR_parallel_shader_compile')
    const atlas = { texture: this.atlas.texture, target: gl.TEXTURE_2D }
    this.textures = await packTextures(gl, this.caps, pack, atlas)
    if (stale()) return false
    if (gl.isContextLost()) throw new Error(CONTEXT_LOST_ERROR)

    interface JobSpec {
      stage: Stage
      translate: () => ProgramSource | null
      done: (p: Pass) => void
    }
    interface Job {
      source: ProgramSource
      stage: Stage
      written: Set<number>
      program: WebGLProgram
      shaders: WebGLShader[]
      done: (p: Pass) => void
    }

    const specs: JobSpec[] = []
    const queueGeometry = (kind: Geometry, alpha: number | null): void => {
      specs.push({
        stage: 'gbuffers',
        translate: () => pack.program(CHAINS[kind], alpha),
        done: (p) => this.geometry.set(kind, p)
      })
    }
    queueGeometry('shadowCutout', 0.1)
    if (pack.has('shadow_solid')) queueGeometry('shadowSolid', null)
    if (pack.has('shadow_water')) queueGeometry('shadowWater', null)
    queueGeometry('cutout', 0.1)
    if (pack.has('gbuffers_terrain_solid')) queueGeometry('solid', null)
    queueGeometry('water', null)
    queueGeometry('sky', null)
    queueGeometry('skyTextured', null)
    for (const stage of ['prepare', 'deferred', 'composite'] as const)
      for (let i = 0; i < 100; i++) {
        const name = `${stage}${i || ''}`
        if (!pack.has(name)) continue
        const passes = this.fullscreen[stage]
        const at = passes.length
        passes.push(null as never)
        specs.push({
          stage,
          translate: () => pack.program([name]),
          done: (p) => (passes[at] = p)
        })
      }
    specs.push({
      stage: 'composite',
      translate: () => pack.program(['final']),
      done: (p) => (this.final = p)
    })

    const inFlight: Job[] = []
    const cleanupInFlight = (): void => {
      for (const j of inFlight) {
        j.shaders.forEach((s) => gl.deleteShader(s))
        gl.deleteProgram(j.program)
      }
      inFlight.length = 0
    }

    let failed: string | null = null
    let finished = 0
    const total = Math.max(1, specs.length)

    const finalizeOne = async (job: Job): Promise<boolean> => {
      while (parallel && !gl.getProgramParameter(job.program, parallel.COMPLETION_STATUS_KHR)) {
        await new Promise((r) => setTimeout(r, 16))
        if (gl.isContextLost()) {
          job.shaders.forEach((s) => gl.deleteShader(s))
          gl.deleteProgram(job.program)
          cleanupInFlight()
          throw new Error(CONTEXT_LOST_ERROR)
        }
        if (stale()) {
          job.shaders.forEach((s) => gl.deleteShader(s))
          gl.deleteProgram(job.program)
          cleanupInFlight()
          return false
        }
      }
      if (gl.isContextLost()) {
        job.shaders.forEach((s) => gl.deleteShader(s))
        gl.deleteProgram(job.program)
        cleanupInFlight()
        throw new Error(CONTEXT_LOST_ERROR)
      }
      if (stale()) {
        job.shaders.forEach((s) => gl.deleteShader(s))
        gl.deleteProgram(job.program)
        cleanupInFlight()
        return false
      }
      const { program, source, stage, written } = job
      if (gl.getProgramParameter(program, gl.LINK_STATUS))
        job.done({
          source,
          stage,
          program,
          uniforms: this.introspect(program, source, stage, written)
        })
      else {
        const broken = job.shaders.find((s) => !gl.getShaderParameter(s, gl.COMPILE_STATUS))
        const log = broken ? gl.getShaderInfoLog(broken) : gl.getProgramInfoLog(program)
        const reason = /ERROR.*/.exec(log ?? '')?.[0] ?? log?.trim() ?? 'did not compile'
        pack.problems.push({ program: source.name, reason })
        if (/^gbuffers_te|^final/.test(source.name)) failed = `${source.name}: ${reason}`
        gl.deleteProgram(program)
      }
      job.shaders.forEach((s) => gl.deleteShader(s))
      onProgress?.(++finished / total)
      return true
    }

    let [writing, written] = ['', new Set<number>()]
    let lastYield = performance.now()
    for (const spec of specs) {
      if (stale()) {
        cleanupInFlight()
        return false
      }
      if (gl.isContextLost()) {
        cleanupInFlight()
        throw new Error(CONTEXT_LOST_ERROR)
      }
      const source = spec.translate()
      if (!source) {
        onProgress?.(++finished / total)
        continue
      }
      const program = gl.createProgram()
      if (!program || gl.isContextLost()) {
        cleanupInFlight()
        throw new Error(CONTEXT_LOST_ERROR)
      }
      const shaders = [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].map((type) => {
        const shader = gl.createShader(type)!
        gl.shaderSource(shader, type === gl.VERTEX_SHADER ? source.vertex : source.fragment)
        gl.compileShader(shader)
        gl.attachShader(program, shader)
        return shader
      })
      for (const [name, at] of Object.entries(ATTRIBUTES))
        gl.bindAttribLocation(program, at, name.startsWith('a_') ? name : `a_${name}`)
      gl.linkProgram(program)
      if (spec.stage !== writing) [writing, written] = [spec.stage, new Set()]
      inFlight.push({ source, stage: spec.stage, written, program, shaders, done: spec.done })
      written = new Set([...written, ...source.drawBuffers])

      if (inFlight.length >= COMPILE_CONCURRENCY) {
        if (!(await finalizeOne(inFlight.shift()!))) return false
        lastYield = performance.now()
      } else if (performance.now() - lastYield >= 12) {
        await new Promise((r) => setTimeout(r, 0))
        lastYield = performance.now()
      }
    }
    while (inFlight.length > 0) {
      if (!(await finalizeOne(inFlight.shift()!))) return false
    }
    if (gl.isContextLost()) throw new Error(CONTEXT_LOST_ERROR)
    this.problems.push(...pack.problems)
    for (const stage of ['prepare', 'deferred', 'composite'] as const)
      this.fullscreen[stage] = this.fullscreen[stage].filter(Boolean)
    if (failed) throw new Error(`This shader pack does not run here. ${failed}`)
    if (!this.geometry.has('cutout'))
      throw new Error('This shader pack has no program that draws blocks')
    this.copy = this.copyProgram()
    return true
  }

  private copyProgram(): { program: WebGLProgram; source: WebGLUniformLocation | null } {
    const { gl } = this
    const program = gl.createProgram()!
    const add = (type: number, text: string): void => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, `#version 300 es\nprecision highp float;\n${text}`)
      gl.compileShader(s)
      gl.attachShader(program, s)
      gl.deleteShader(s)
    }
    add(
      gl.VERTEX_SHADER,
      'in vec3 a_Position; void main() { gl_Position = vec4(a_Position.xy * 2.0 - 1.0, 0.0, 1.0); }'
    )
    add(
      gl.FRAGMENT_SHADER,
      'uniform sampler2D source; out vec4 color; void main() { color = vec4(texelFetch(source, ivec2(gl_FragCoord.xy), 0).rgb, 1.0); }'
    )
    gl.bindAttribLocation(program, ATTRIBUTES.a_Position, 'a_Position')
    gl.linkProgram(program)
    return { program, source: gl.getUniformLocation(program, 'source') }
  }

  private introspect(
    program: WebGLProgram,
    source: ProgramSource,
    stage: Stage,
    written: ReadonlySet<number>
  ): Uniform[] {
    const { gl } = this
    const out: Uniform[] = []
    const targets: Record<number, number> = {
      [gl.SAMPLER_2D]: gl.TEXTURE_2D,
      [gl.SAMPLER_2D_SHADOW]: gl.TEXTURE_2D,
      [gl.INT_SAMPLER_2D]: gl.TEXTURE_2D,
      [gl.UNSIGNED_INT_SAMPLER_2D]: gl.TEXTURE_2D,
      [gl.SAMPLER_3D]: gl.TEXTURE_3D,
      [gl.INT_SAMPLER_3D]: gl.TEXTURE_3D,
      [gl.UNSIGNED_INT_SAMPLER_3D]: gl.TEXTURE_3D,
      [gl.SAMPLER_2D_ARRAY]: gl.TEXTURE_2D_ARRAY
    }
    gl.useProgram(program)
    let unit = 0
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(program, i)!
      const at = gl.getUniformLocation(program, info.name)
      if (!at) continue
      const own = /^iris_/.test(info.name)
      const name = (own ? info.name : info.name.slice(1))
        .replace(/\[0\]$/, '')
        .replace(/_U_/g, '__')
      const target = targets[info.type]
      const uniform: Uniform = { name, at, type: info.type }
      if (target) {
        const buffer = bufferIndex(name)
        const compare = info.type === gl.SAMPLER_2D_SHADOW
        gl.uniform1i(at, unit)
        uniform.sampler = {
          unit: unit++,
          target,
          ...this.resolve(name, target, compare, stage, source, buffer, written)
        }
      }
      out.push(uniform)
    }
    return out
  }

  /** What a sampler reads: the pack's own image, a buffer of this pipeline, or a stand-in. */
  private resolve(
    name: string,
    target: number,
    compare: boolean,
    stage: Stage,
    source: ProgramSource,
    buffer: number,
    written: ReadonlySet<number>
  ): { bind: () => Bound; buffer: number } {
    const { gl, samplers, fixed } = this
    const names =
      buffer < 0 ? [name] : [`colortex${buffer}`, ...(ALIASES[buffer] ? [ALIASES[buffer]] : [])]
    // the pack's image stands in for a buffer only until an earlier pass of the stage has filled that buffer
    const replaced = stage !== 'gbuffers' && written.has(buffer)
    for (const key of replaced ? [] : names.flatMap((n) => [`${stage}.${n}`, `*.${n}`])) {
      const own = this.textures.get(key)?.find((t) => t.target === target)
      const sampler = own?.texture === this.atlas.texture ? samplers.atlas : null
      if (own) return { bind: () => ({ texture: own.texture, sampler }), buffer: -1 }
    }
    const fixedTexture = (texture: WebGLTexture): { bind: () => Bound; buffer: number } => ({
      bind: () => ({ texture, sampler: null }),
      buffer: -1
    })
    if (target !== gl.TEXTURE_2D) return fixedTexture(this.blankOf(target))
    if (/^(tex|texture|gtexture)$/.test(name)) {
      if (stage === 'gbuffers')
        return {
          bind: () =>
            this.skyTexture
              ? { texture: this.skyTexture, sampler: null }
              : { texture: this.atlas.texture, sampler: samplers.atlas },
          buffer: -1
        }
      buffer = 0
    }
    if (name === 'lightmap') return fixedTexture(fixed.light)
    if (name === 'normals') return fixedTexture(fixed.normals)
    if (name === 'specular') return fixedTexture(fixed.specular)
    if (name === 'noisetex') return fixedTexture(fixed.noise)
    const shadow = /^(?:shadow|watershadow|shadowtex(\d))(HW)?$/.exec(name)
    if (shadow) {
      // with "watershadow" in use, plain "shadow" leaves out the translucent blocks
      const solid =
        shadow[1] === '1' || (name === 'shadow' && /\bXwatershadow\b/.test(source.fragment))
      return {
        bind: () => ({
          texture: this.shadow?.depth[+solid] ?? this.blankOf(target, true),
          sampler: compare ? samplers.shadow : samplers.nearest
        }),
        buffer: -1
      }
    }
    const color = /^shadowcolor(\d?)$/.exec(name)
    if (color)
      return {
        bind: () => ({
          texture: this.shadow?.colors[Number(color[1] || 0)] ?? fixed.white,
          sampler: samplers.linear
        }),
        buffer: -1
      }
    const depth = /^(?:g?depthtex)(\d?)$/.exec(name)
    if (depth) {
      // the depth being drawn cannot be read, so blocks see the copy without water
      const side = stage === 'gbuffers' || Number(depth[1] || 0) > 0 ? 1 : 0
      return { bind: () => ({ texture: this.depth![side], sampler: samplers.nearest }), buffer: -1 }
    }
    if (buffer < 0) return fixedTexture(this.blankOf(target))
    const mipmapped = source.mipmapped.some((m) => bufferIndex(m) === buffer)
    return {
      buffer,
      bind: () => {
        const b = this.buffer(buffer)
        return {
          texture: this.side(buffer, this.flipped.has(buffer)),
          sampler: !b.format.filterable
            ? samplers.nearest
            : mipmapped
              ? samplers.mip
              : samplers.linear
        }
      }
    }
  }

  private blankOf(target: number, depth = false): WebGLTexture {
    const { gl } = this
    return (this.blank[depth ? 0 : target] ??= (() => {
      const t = gl.createTexture()!
      gl.bindTexture(target, t)
      if (depth) {
        // the farthest depth: nothing is in shadow
        const far = new Uint32Array([0xffffffff])
        gl.texImage2D(
          target,
          0,
          gl.DEPTH_COMPONENT24,
          1,
          1,
          0,
          gl.DEPTH_COMPONENT,
          gl.UNSIGNED_INT,
          far
        )
        gl.texParameteri(target, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL)
      } else if (target === gl.TEXTURE_2D) gl.texStorage2D(target, 1, gl.RGBA8, 1, 1)
      else gl.texStorage3D(target, 1, gl.RGBA8, 1, 1, 1)
      filter(gl, target, gl.NEAREST, gl.CLAMP_TO_EDGE)
      return t
    })())
  }

  private simpleArray(vertices: number[][]): {
    array: WebGLVertexArrayObject
    buffer: WebGLBuffer
  } {
    const { gl } = this
    const [array, buffer] = [gl.createVertexArray()!, gl.createBuffer()!]
    gl.bindVertexArray(array)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices.flat()), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(ATTRIBUTES.a_Position)
    gl.vertexAttribPointer(ATTRIBUTES.a_Position, 3, gl.FLOAT, false, 20, 0)
    gl.enableVertexAttribArray(ATTRIBUTES.a_UV)
    gl.vertexAttribPointer(ATTRIBUTES.a_UV, 2, gl.FLOAT, false, 20, 12)
    gl.bindVertexArray(null)
    return { array, buffer }
  }

  setWorld(world: PackWorld): void {
    const { gl } = this
    if (gl.isContextLost()) throw new Error(CONTEXT_LOST_ERROR)
    this.dropWorld()
    const array = gl.createVertexArray()!
    const [vertices, solid, sorted] = [gl.createBuffer()!, gl.createBuffer()!, gl.createBuffer()!]
    gl.bindVertexArray(array)
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices)
    gl.bufferData(gl.ARRAY_BUFFER, world.vertices, gl.STATIC_DRAW)
    for (const [name, size, type, normalized, offset] of VERTEX_LAYOUT) {
      gl.enableVertexAttribArray(ATTRIBUTES[name])
      gl.vertexAttribPointer(ATTRIBUTES[name], size, gl[type], normalized, VERTEX_BYTES, offset)
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, solid)
    gl.bufferData(
      gl.ELEMENT_ARRAY_BUFFER,
      buildQuadIndices(world.opaque + world.cutout),
      gl.STATIC_DRAW
    )
    gl.bindVertexArray(null)
    this.build = { array, buffers: [vertices, solid, sorted], world, sortedFrom: null }
    this.shadowStale = true
    this.renderer.resetState()
    this.restart()
  }

  dropWorld(): void {
    if (!this.build) return
    if (!this.gl.isContextLost()) {
      this.gl.deleteVertexArray(this.build.array)
      this.build.buffers.forEach((b) => this.gl.deleteBuffer(b))
    }
    this.build = null
  }

  /** The view changed: average its frames from the start. */
  restart(): void {
    this.still = 0
  }

  // ---- buffers

  private buffer(index: number): ColorBuffer {
    let b = this.buffers.get(index)
    if (b) return b
    const { pack, gl } = this
    const setting = (what: string): string | undefined =>
      pack.consts.get(`colortex${index}${what}`) ??
      (ALIASES[index] ? pack.consts.get(`${ALIASES[index]}${what}`) : undefined)
    const size = [`colortex${index}`, ALIASES[index]]
      .map((n) => pack.properties.get(`size.buffer.${n}`))
      .find(Boolean)
      ?.split(/\s+/)
    const side = (value: string | undefined, full: number): number =>
      !value
        ? full
        : Math.max(
            1,
            /^\d+$/.test(value) ? Number(value) : Math.floor(Number(value) * full) || full
          )
    const [width, height] = [side(size?.[0], this.width), side(size?.[1], this.height)]
    const color = setting('ClearColor')
      ?.match(/-?[\d.]+(?=\s*[,)])/g)
      ?.map(Number)
    const passes = [
      ...this.fullscreen.prepare,
      ...this.fullscreen.deferred,
      ...this.fullscreen.composite,
      ...(this.final ? [this.final] : []),
      ...this.geometry.values()
    ]
    const mipmapped = passes.some((p) => p.source.mipmapped.some((m) => bufferIndex(m) === index))
    b = {
      format: bufferFormat(gl, this.caps, setting('Format')),
      width,
      height,
      levels: mipmapped ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1,
      clear:
        setting('Clear') === 'false'
          ? null
          : (color ?? (index === 1 ? [1, 1, 1, 1] : [0, 0, 0, 0])),
      sides: [null, null]
    }
    if (index === 0 && b.clear && !color) b.clear = [-1, -1, -1, -1] // the fog color, set per frame
    this.buffers.set(index, b)
    return b
  }

  private side(index: number, other: boolean): WebGLTexture {
    const { gl } = this
    const b = this.buffer(index)
    const at = +other as 0 | 1
    if (b.sides[at]) return b.sides[at]
    const t = gl.createTexture()!
    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texStorage2D(gl.TEXTURE_2D, b.levels, b.format.internal, b.width, b.height)
    b.sides[at] = t
    this.clearSide(index, at)
    return t
  }

  private clearSide(index: number, at: 0 | 1): void {
    const b = this.buffer(index)
    if (!b.sides[at]) return
    const { gl } = this
    const fbo = this.framebuffer([b.sides[at]], null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.disable(gl.SCISSOR_TEST)
    gl.colorMask(true, true, true, true)
    const fog = this.frame?.fogColor ?? [0, 0, 0]
    const c = b.clear?.[0] === -1 ? [...fog, 1] : (b.clear ?? [0, 0, 0, 0])
    if (b.format.kind === 'int') gl.clearBufferiv(gl.COLOR, 0, c.map(Math.round))
    else if (b.format.kind === 'uint')
      gl.clearBufferuiv(
        gl.COLOR,
        0,
        c.map((v) => Math.round(Math.abs(v)))
      )
    else gl.clearBufferfv(gl.COLOR, 0, c)
  }

  private readonly ids = new WeakMap<WebGLTexture, number>()
  private nextId = 1
  private framebuffer(
    colors: (WebGLTexture | null)[],
    depth: WebGLTexture | null
  ): WebGLFramebuffer {
    const { gl } = this
    const id = (t: WebGLTexture | null): number => {
      if (!t) return 0
      if (!this.ids.has(t)) this.ids.set(t, this.nextId++)
      return this.ids.get(t)!
    }
    const key = [...colors, depth].map(id).join()
    let fbo = this.fbos.get(key)
    if (fbo) return fbo
    fbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    colors.forEach((t, i) => {
      if (t) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0)
    })
    if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0)
    gl.drawBuffers(colors.map((t, i) => (t ? gl.COLOR_ATTACHMENT0 + i : gl.NONE)))
    this.fbos.set(key, fbo)
    return fbo
  }

  private target(width: number, height: number, internal: number, compare = false): WebGLTexture {
    const { gl } = this
    const t = gl.createTexture()!
    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, width, height)
    filter(gl, gl.TEXTURE_2D, gl.NEAREST, gl.CLAMP_TO_EDGE)
    if (compare) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL)
    return t
  }

  private resize(width: number, height: number): void {
    if (width === this.width && height === this.height) return
    this.dropTargets()
    this.width = width
    this.height = height
    const { gl } = this
    this.depth = [
      this.target(width, height, gl.DEPTH_COMPONENT24),
      this.target(width, height, gl.DEPTH_COMPONENT24)
    ]
    this.output = this.target(width, height, gl.RGBA8)
    this.average = this.target(width, height, gl.RGBA16F)
    this.frame = null
    this.restart()
  }

  private dropTargets(): void {
    const { gl } = this
    for (const f of this.fbos.values()) gl.deleteFramebuffer(f)
    this.fbos.clear()
    for (const b of this.buffers.values()) b.sides.forEach((t) => gl.deleteTexture(t))
    this.buffers.clear()
    this.flipped.clear()
    for (const t of [...(this.depth ?? []), this.output, this.average]) gl.deleteTexture(t)
    this.depth = this.output = this.average = null
    // the shadow framebuffer went with the others, its textures stay
  }

  // ---- drawing

  /** Draw one frame of `view` and show the average so far. False once more frames would not change it. */
  render(view: PackView, settle = SETTLE_FRAMES, averaged = AVERAGED_FRAMES): boolean {
    if (!this.build || this.gl.isContextLost()) return false
    const steps = this.draw(view, settle)
    while (!steps.next().done) {
      if (this.gl.isContextLost()) return false
    }
    return this.still < settle + averaged
  }

  /**
   * Draw one frame pass by pass, letting the page run in between. Drivers finish compiling a program when it first
   * draws, which adds up to seconds for a large pack. False when `stale` stopped it.
   */
  async warm(
    view: PackView,
    stale: () => boolean,
    onProgress?: (done: number) => void,
    passTimeoutMs = WARM_PASS_TIMEOUT_MS
  ): Promise<boolean> {
    if (!this.build) return true
    const { gl } = this
    if (gl.isContextLost()) throw new Error(CONTEXT_LOST_ERROR)
    const { prepare, deferred, composite } = this.fullscreen
    const total = this.geometry.size + prepare.length + deferred.length + composite.length + 1
    let done = 0
    for (const steps = this.draw(view, SETTLE_FRAMES); !steps.next().done;) {
      if (gl.isContextLost()) throw new Error(CONTEXT_LOST_ERROR)
      this.release()
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
      gl.flush()
      const deadline = performance.now() + passTimeoutMs
      do {
        await new Promise((r) => setTimeout(r, 4))
        if (gl.isContextLost()) {
          if (fence) gl.deleteSync(fence)
          throw new Error(CONTEXT_LOST_ERROR)
        }
        if (performance.now() > deadline) {
          if (fence) gl.deleteSync(fence)
          throw new Error(CONTEXT_LOST_ERROR)
        }
      } while (!stale() && fence && gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.UNSIGNALED)
      if (fence) gl.deleteSync(fence)
      if (stale()) return false
      onProgress?.(Math.min(1, ++done / total))
    }
    if (gl.isContextLost()) throw new Error(CONTEXT_LOST_ERROR)
    this.restart()
    return true
  }

  /** One frame. Yields after each pass; what draws in between must leave the context reset. */
  private *draw(view: PackView, settle: number): Generator<void> {
    if (!this.build) return
    const { gl } = this
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    this.resize(view.width, view.height)
    const counted = this.still - settle
    this.frame = buildFrame(this.pack, view, {
      frame: this.frames++,
      previous: this.frame,
      atlas: [this.atlas.width, this.atlas.height]
    })
    this.jitter =
      counted < 0
        ? [0, 0]
        : [
            (halton(counted + 1, 2) * 2 - 1) / view.width,
            (halton(counted + 1, 3) * 2 - 1) / view.height
          ]
    const time = dimensionTime(this.pack.dimension, view.time)
    if (time !== this.sunTime) this.moveSun(time)
    this.sortWater(view.camera.position)

    if (this.shadowStale) {
      this.setState()
      this.drawShadow()
      yield
    }
    this.setState()
    for (const [index, b] of this.buffers)
      if (b.clear) for (const at of [0, 1] as const) this.clearSide(index, at)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer([], this.depth![0]))
    gl.depthMask(true)
    gl.clear(gl.DEPTH_BUFFER_BIT)

    yield* this.drawStage('prepare')
    this.setState()
    this.drawSky()
    yield
    const { opaque, cutout, translucent } = this.build.world
    const solid = this.geometry.get('solid')
    this.setState()
    if (solid) this.drawBlocks(solid, 0, opaque, 'TERRAIN_SOLID')
    const rest = solid ? opaque : 0
    this.drawBlocks(
      this.geometry.get('cutout')!,
      rest,
      opaque + cutout - rest,
      'TERRAIN_CUTOUT_MIPPED'
    )
    this.copyDepth(this.depth!, this.width)
    yield
    yield* this.drawStage('deferred')
    const water = this.geometry.get('water')
    if (water && translucent) {
      this.setState()
      this.drawBlocks(water, opaque + cutout, translucent, 'TERRAIN_TRANSLUCENT')
      yield
    }
    yield* this.drawStage('composite')
    this.setState()
    if (this.final) this.drawFullscreen(this.final, this.output)
    else this.copyTo(this.side(0, this.flipped.has(0)), this.output)

    // the first frames show as they are, the ones after that as their mean
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA)
    gl.blendEquation(gl.FUNC_ADD)
    gl.blendColor(0, 0, 0, 1 / Math.max(1, counted + 1))
    this.copyTo(this.output!, this.average)
    gl.disable(gl.BLEND)
    this.copyTo(this.average!, null)
    this.still++
    this.release()
  }

  /** Leave the context the way three.js expects it. */
  private release(): void {
    const { gl } = this
    gl.bindVertexArray(null)
    for (let i = 0; i < SCRATCH_UNIT; i++) gl.bindSampler(i, null)
    this.renderer.resetState()
  }

  private *drawStage(stage: 'prepare' | 'deferred' | 'composite'): Generator<void> {
    for (const pass of this.fullscreen[stage]) {
      this.setState()
      this.drawFullscreen(pass)
      yield
    }
  }

  /** The state every draw starts from. */
  private setState(): void {
    const { gl } = this
    gl.disable(gl.STENCIL_TEST)
    gl.disable(gl.SCISSOR_TEST)
    gl.disable(gl.POLYGON_OFFSET_FILL)
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE)
    gl.colorMask(true, true, true, true)
    gl.frontFace(gl.CCW)
    gl.cullFace(gl.BACK)
    gl.depthFunc(gl.LEQUAL)
    gl.clearDepth(1)
    gl.enable(gl.CULL_FACE)
    // what a draw without its own attribute reads: white, facing up, in full sky light
    gl.vertexAttrib4f(ATTRIBUTES.a_Color, 1, 1, 1, 1)
    gl.vertexAttrib3f(ATTRIBUTES.a_Normal, 0, 1, 0)
    gl.vertexAttrib4f(ATTRIBUTES.a_Light, 0, 240, 0, 1)
    gl.vertexAttrib4f(ATTRIBUTES.mc_Entity, -1, 0, 0, 0)
    gl.vertexAttrib4f(ATTRIBUTES.at_tangent, 1, 0, 0, 1)
  }

  private moveSun(time: number): void {
    const { gl, pack } = this
    const tilt = pack.number('sunPathRotation', 0)
    const sun = sunAt(time, tilt)
    const axis = new THREE.Vector3(
      0,
      Math.sin((tilt * Math.PI) / 180),
      Math.cos((tilt * Math.PI) / 180)
    )
    const across = new THREE.Vector3().crossVectors(axis, sun).normalize()
    const out: number[] = []
    // a box around the camera, seen from inside
    const box = new THREE.BoxGeometry(200, 200, 200).toNonIndexed()
    const [p, uv] = [box.getAttribute('position'), box.getAttribute('uv')]
    for (let i = 0; i < p.count; i++)
      out.push(p.getX(i), p.getY(i), p.getZ(i), uv.getX(i), uv.getY(i))
    for (const [direction, size] of [
      [sun, 30],
      [sun.clone().negate(), 20]
    ] as const)
      for (const [u, v] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1]
      ]) {
        const at = direction
          .clone()
          .multiplyScalar(100)
          .addScaledVector(axis, (u - 0.5) * 2 * size)
          .addScaledVector(across, (v - 0.5) * 2 * size)
        out.push(...at.toArray(), u, v)
      }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sky.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out), gl.STATIC_DRAW)
    plainUploads(gl)
    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, this.fixed.light)
    const light = lightmap(pack.dimension, this.frame!.day)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, light)
    this.sunTime = time
    this.shadowStale = true
  }

  private sortWater(eye: THREE.Vector3): void {
    const { gl } = this
    const build = this.build!
    const { world, buffers, sortedFrom } = build
    if (!world.translucent) return
    // sorting far quads again for every small step of the camera would change nothing on screen
    if (sortedFrom && sortedFrom.distanceTo(eye) < 0.5) return
    const order = sortQuads(world.centers, world.opaque + world.cutout, [eye.x, eye.y, eye.z])
    gl.bindVertexArray(null)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers[2])
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, order, gl.DYNAMIC_DRAW)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null)
    build.sortedFrom = eye.clone()
  }

  private drawShadow(): void {
    this.shadowStale = false
    const { gl, pack } = this
    const cutout = this.geometry.get('shadowCutout')
    if (!cutout) return
    const max = Math.min(8192, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number)
    const size = Math.min(max, pack.number('shadowMapResolution', 1024))
    if (!this.shadow) {
      const color = (i: number): WebGLTexture =>
        this.target(
          size,
          size,
          bufferFormat(gl, this.caps, pack.consts.get(`shadowcolor${i}Format`)).internal
        )
      this.shadow = {
        size,
        depth: [
          this.target(size, size, gl.DEPTH_COMPONENT24, true),
          this.target(size, size, gl.DEPTH_COMPONENT24, true)
        ],
        colors: [color(0), color(1)]
      }
    }
    const { depth, colors } = this.shadow
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer(colors, depth[0]))
    gl.viewport(0, 0, size, size)
    gl.depthMask(true)
    colors.forEach((_, i) => {
      const own = pack.consts.get(`shadowcolor${i}ClearColor`)?.match(/-?[\d.]+(?=\s*[,)])/g)
      gl.clearBufferfv(gl.COLOR, i, own?.map(Number) ?? [1, 1, 1, 1])
    })
    gl.clear(gl.DEPTH_BUFFER_BIT)
    gl.disable(gl.CULL_FACE) // a wall whose lit side is out of the map still casts its shadow
    const { opaque, cutout: clear, translucent } = this.build!.world
    const solid = this.geometry.get('shadowSolid')
    if (solid) this.drawBlocks(solid, 0, opaque, 'TERRAIN_SOLID', true)
    const rest = solid ? opaque : 0
    this.drawBlocks(cutout, rest, opaque + clear - rest, 'TERRAIN_CUTOUT_MIPPED', true)
    this.copyDepth(depth, size)
    if (translucent && pack.properties.get('shadowTranslucent') !== 'false') {
      const water = this.geometry.get('shadowWater') ?? cutout
      this.drawBlocks(water, opaque + clear, translucent, 'TERRAIN_TRANSLUCENT', true)
    }
  }

  private copyDepth([from, to]: [WebGLTexture, WebGLTexture], width: number): void {
    const { gl } = this
    const height = from === this.depth?.[0] ? this.height : width
    // framebuffer() binds a new one to FRAMEBUFFER, so look both up first
    const [read, draw] = [this.framebuffer([], from), this.framebuffer([], to)]
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw)
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST)
  }

  private drawBlocks(
    pass: Pass,
    first: number,
    count: number,
    stage: string,
    shadow = false
  ): void {
    if (!count) return
    const { gl } = this
    const { array, buffers, world } = this.build!
    const water = first >= world.opaque + world.cutout
    this.use(pass, {
      turn: this.frame!.turn,
      offset: this.frame!.offset,
      modelView: shadow ? this.frame!.shadowModelView : this.frame!.modelView,
      projection: shadow ? this.frame!.shadowProjection : this.frame!.projection,
      jitter: shadow ? [0, 0] : this.jitter,
      stage
    })
    this.bindOutputs(pass, shadow)
    gl.enable(gl.DEPTH_TEST)
    gl.depthMask(true)
    this.blend(pass, water ? WATER_BLEND : null)
    gl.bindVertexArray(array)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, water ? buffers[2] : buffers[1])
    gl.drawElements(gl.TRIANGLES, count * 6, gl.UNSIGNED_INT, water ? 0 : first * 24)
  }

  private drawSky(): void {
    const { gl, pack } = this
    if (pack.dimension === 'nether') return // the game draws none there: the fog color is the sky
    const draw = (
      kind: 'sky' | 'skyTextured',
      stage: string,
      first: number,
      count: number,
      color: readonly number[],
      texture: WebGLTexture,
      blend: string | null
    ): void => {
      const pass = this.geometry.get(kind)
      if (!pass) return
      this.skyTexture = texture
      this.use(pass, {
        turn: IDENTITY3,
        offset: ORIGIN,
        modelView: this.frame!.modelView,
        projection: this.frame!.projection,
        jitter: this.jitter,
        stage
      })
      this.bindOutputs(pass, false)
      this.blend(pass, blend)
      gl.vertexAttrib4f(ATTRIBUTES.a_Color, color[0], color[1], color[2], 1)
      gl.bindVertexArray(this.sky.array)
      gl.drawArrays(count === 4 ? gl.TRIANGLE_STRIP : gl.TRIANGLES, first, count)
      this.skyTexture = null
    }
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    gl.depthMask(false)
    const { white, sun, moon } = this.fixed
    if (pack.dimension === 'end')
      draw('skyTextured', 'CUSTOM_SKY', 0, 36, [0.1, 0.09, 0.12], white, null)
    else {
      draw('sky', 'SKY', 0, 36, this.frame!.skyColor, white, null)
      for (const [name, at, texture] of [
        ['sun', 36, sun],
        ['moon', 40, moon]
      ] as const)
        // no ground hides the one that has set
        if (
          pack.properties.get(name) !== 'false' &&
          sunAt(this.sunTime, 0).y > 0 === (name === 'sun')
        )
          draw('skyTextured', name.toUpperCase(), at, 4, [1, 1, 1], texture, SUN_BLEND)
    }
    gl.vertexAttrib4f(ATTRIBUTES.a_Color, 1, 1, 1, 1)
  }

  /** Point the draw at the buffers the program writes: the side they are read from later. */
  private bindOutputs(pass: Pass, shadow: boolean): void {
    const { gl } = this
    const { drawBuffers, outputs } = pass.source
    if (shadow) {
      const { colors, depth, size } = this.shadow!
      const targets = drawBuffers.map((b, i) => (outputs.has(i) ? (colors[b] ?? null) : null))
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer(targets, depth[0]))
      gl.viewport(0, 0, size, size)
      return
    }
    // a buffer that is read and drawn at once is read from a copy
    for (const u of pass.uniforms) {
      const b = u.sampler?.buffer ?? -1
      if (b < 0 || !drawBuffers.some((d, i) => d === b && outputs.has(i))) continue
      const now = this.flipped.has(b)
      const [read, draw] = [
        this.framebuffer([this.side(b, now)], null),
        this.framebuffer([this.side(b, !now)], null)
      ]
      const { width, height } = this.buffer(b)
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read)
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw)
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    }
    const targets = drawBuffers.map((b, i) =>
      outputs.has(i) ? this.side(b, this.flipped.has(b)) : null
    )
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer(targets, this.depth![0]))
    gl.viewport(0, 0, this.width, this.height)
  }

  private drawFullscreen(pass: Pass, to: WebGLTexture | null = null): void {
    const { gl, pack } = this
    const { source } = pass
    for (const m of source.mipmapped) {
      const index = bufferIndex(m)
      if (index < 0) continue
      gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT)
      gl.bindTexture(gl.TEXTURE_2D, this.side(index, this.flipped.has(index)))
      gl.generateMipmap(gl.TEXTURE_2D)
    }
    this.use(pass, {
      turn: IDENTITY3,
      offset: ORIGIN,
      modelView: IDENTITY4,
      projection: UNIT_SQUARE,
      jitter: [0, 0],
      stage: 'NONE'
    })
    const written = source.drawBuffers.filter((_, i) => source.outputs.has(i))
    let [width, height] = [this.width, this.height]
    if (to) gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer([to], null))
    else {
      const targets = source.drawBuffers.map((b, i) =>
        source.outputs.has(i) ? this.side(b, !this.flipped.has(b)) : null
      )
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer(targets, null))
      if (written.length) ({ width, height } = this.buffer(written[0]))
    }
    const [scale, x = 0, y = 0] = (pack.properties.get(`scale.${source.name}`) ?? '1')
      .split(/\s+/)
      .map(Number)
    gl.viewport(x * width, y * height, width * (scale || 1), height * (scale || 1))
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    gl.enable(gl.BLEND) // see blend()
    gl.disable(gl.BLEND)
    gl.depthMask(false)
    gl.bindVertexArray(this.quad.array)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    if (to) return
    for (const [index] of new Map(written.map((b) => [b, b]))) this.flip(source.name, index, true)
    for (const [key, value] of pack.properties) {
      const [, name, buffer] = /^flip\.(\w+)\.(\w+)$/.exec(key) ?? []
      if (name === source.name && value === 'true' && !written.includes(bufferIndex(buffer)))
        this.flip(name, bufferIndex(buffer), true)
    }
  }

  private flip(program: string, index: number, fallback: boolean): void {
    const own = [`colortex${index}`, ALIASES[index]]
      .map((n) => this.pack.properties.get(`flip.${program}.${n}`))
      .find(Boolean)
    if (own ? own !== 'true' : !fallback) return
    if (!this.flipped.delete(index)) this.flipped.add(index)
  }

  private copyTo(from: WebGLTexture, to: WebGLTexture | null): void {
    const { gl } = this
    gl.bindFramebuffer(gl.FRAMEBUFFER, to && this.framebuffer([to], null))
    gl.viewport(0, 0, this.width, this.height)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    gl.useProgram(this.copy.program)
    gl.uniform1i(this.copy.source, 0)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, from)
    gl.bindSampler(0, this.samplers.nearest)
    gl.bindVertexArray(this.quad.array)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  private blend(pass: Pass, fallback: string | null): void {
    const { gl, indexed } = this
    const { name, drawBuffers } = pass.source
    const own = this.pack.properties.get(`blend.${name}`)
    const whole = own ?? fallback
    // the browser skips a call that repeats its last one and does not count the per-buffer calls below, so a
    // buffer could keep blending: turning it on and off again always goes through
    gl.enable(gl.BLEND)
    gl.disable(gl.BLEND)
    const factors = (spec: string): [number, number, number, number] => {
      const f = spec.split(/\s+/).map((n) => (gl as unknown as Record<string, number>)[n] ?? gl.ONE)
      return [f[0], f[1], f[2] ?? f[0], f[3] ?? f[1]]
    }
    if (whole && whole !== 'off') {
      gl.enable(gl.BLEND)
      gl.blendEquation(gl.FUNC_ADD)
      gl.blendFuncSeparate(...factors(whole))
    }
    if (!indexed) return
    drawBuffers.forEach((b, i) => {
      const spec = [`colortex${b}`, ALIASES[b]]
        .map((n) => this.pack.properties.get(`blend.${name}.${n}`))
        .find(Boolean)
      if (!spec) return
      if (spec === 'off') indexed.disableiOES(gl.BLEND, i)
      else {
        indexed.enableiOES(gl.BLEND, i)
        indexed.blendFuncSeparateiOES(i, ...factors(spec))
      }
    })
  }

  /** Bind a program and all it reads. Outputs come after: a buffer made here is cleared, which binds it. */
  private use(
    pass: Pass,
    draw: {
      turn: THREE.Matrix3
      offset: THREE.Vector3
      modelView: THREE.Matrix4
      projection: THREE.Matrix4
      jitter: readonly [number, number]
      stage: string
    }
  ): void {
    const { gl } = this
    const { values, fogStart, fogEnd, fogColor } = this.frame!
    const own: Record<string, ExprValue> = {
      iris_ModelView: draw.modelView.elements,
      iris_Projection: draw.projection.elements,
      iris_TextureMatrix: TEXTURE_MATRICES,
      iris_Turn: draw.turn.elements,
      iris_Offset: draw.offset.toArray(),
      iris_Jitter: draw.jitter,
      'iris_Fog.color': [...fogColor, 1],
      'iris_Fog.density': 1 / fogEnd,
      'iris_Fog.start': fogStart,
      'iris_Fog.end': fogEnd,
      'iris_Fog.scale': 1 / (fogEnd - fogStart),
      renderStage: renderStage(draw.stage)
    }
    gl.useProgram(pass.program)
    for (const { name, at, type, sampler } of pass.uniforms) {
      if (sampler) {
        const { texture, sampler: filterBy } = sampler.bind()
        const fallback =
          pass.stage === 'gbuffers' && this.drawsTo(pass, sampler.buffer)
            ? this.side(sampler.buffer, !this.flipped.has(sampler.buffer))
            : texture
        gl.activeTexture(gl.TEXTURE0 + sampler.unit)
        gl.bindTexture(sampler.target, fallback)
        gl.bindSampler(sampler.unit, filterBy)
        continue
      }
      const value = own[name] ?? values.get(name) ?? pass.source.uniformDefaults.get(name)
      if (value !== undefined) this.set(at, type, value)
    }
  }

  private drawsTo(pass: Pass, buffer: number): boolean {
    const { drawBuffers, outputs } = pass.source
    return buffer >= 0 && drawBuffers.some((d, i) => d === buffer && outputs.has(i))
  }

  private set(at: WebGLUniformLocation, type: number, value: ExprValue): void {
    const { gl } = this
    const list = typeof value === 'number' ? [value] : value
    const pad = (n: number): number[] => Array.from({ length: n }, (_, i) => list[i] ?? 0)
    switch (type) {
      case gl.FLOAT:
        return gl.uniform1f(at, list[0])
      case gl.FLOAT_VEC2:
        return gl.uniform2fv(at, pad(2))
      case gl.FLOAT_VEC3:
        return gl.uniform3fv(at, pad(3))
      case gl.FLOAT_VEC4:
        return gl.uniform4fv(at, pad(4))
      case gl.FLOAT_MAT3:
        return gl.uniformMatrix3fv(at, false, list)
      case gl.FLOAT_MAT4:
        return gl.uniformMatrix4fv(at, false, list)
      case gl.INT:
      case gl.BOOL:
        return gl.uniform1i(at, list[0])
      case gl.UNSIGNED_INT:
        return gl.uniform1ui(at, Math.max(0, list[0]))
      case gl.INT_VEC2:
        return gl.uniform2iv(at, pad(2))
      case gl.INT_VEC3:
        return gl.uniform3iv(at, pad(3))
      case gl.INT_VEC4:
        return gl.uniform4iv(at, pad(4))
    }
  }

  dispose(): void {
    const { gl } = this
    const lost = gl.isContextLost()
    this.dropWorld()
    if (lost) {
      this.fbos.clear()
      this.buffers.clear()
      this.flipped.clear()
      this.depth = this.output = this.average = null
      this.shadow = null
      this.textures.clear()
      return
    }
    this.dropTargets()
    if (this.shadow)
      [...this.shadow.depth, ...this.shadow.colors].forEach((t) => gl.deleteTexture(t))
    this.shadow = null
    for (const t of [...this.textures.values()].flat())
      if (t.texture !== this.atlas.texture) gl.deleteTexture(t.texture)
    Object.values(this.fixed).forEach((t) => gl.deleteTexture(t))
    Object.values(this.blank).forEach((t) => gl.deleteTexture(t))
    Object.values(this.samplers).forEach((s) => gl.deleteSampler(s))
    for (const { array, buffer } of [this.quad, this.sky]) {
      gl.deleteVertexArray(array)
      gl.deleteBuffer(buffer)
    }
    const passes = [...this.geometry.values(), ...Object.values(this.fullscreen).flat(), this.final]
    for (const p of passes) if (p) gl.deleteProgram(p.program)
    if (this.copy) gl.deleteProgram(this.copy.program)
    this.renderer.resetState()
  }
}

/** Past the 16 units a program may read, so work on a texture disturbs no binding. */
const SCRATCH_UNIT = 16
const WATER_BLEND = 'SRC_ALPHA ONE_MINUS_SRC_ALPHA ONE ONE_MINUS_SRC_ALPHA'
const SUN_BLEND = 'SRC_ALPHA ONE ONE ZERO'
const IDENTITY3 = new THREE.Matrix3()
const IDENTITY4 = new THREE.Matrix4()
const ORIGIN = new THREE.Vector3()
/** The full-screen quad spans 0 to 1, as the game's does. */
const UNIT_SQUARE = new THREE.Matrix4().set(2, 0, 0, -1, 0, 2, 0, -1, 0, 0, 1, 0, 0, 0, 0, 1)
/** Texture coordinates as they are; light levels (0-240) to the centers of the lightmap's texels. */
const TEXTURE_MATRICES = [
  ...IDENTITY4.elements,
  ...new THREE.Matrix4()
    .makeTranslation(1 / 32, 1 / 32, 1 / 32)
    .scale(new THREE.Vector3(1, 1, 1).divideScalar(256)).elements
]

const sizeOf = ({
  width,
  height
}: {
  width: number
  height: number
}): { width: number; height: number } => ({
  width,
  height
})

/** Stands in for the block textures when no Minecraft files are set up. */
function whiteTexture(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array(4).fill(255), 1, 1)
  t.needsUpdate = true
  return t
}

/** Low-discrepancy sequence: spreads the sub-pixel offsets evenly however many frames there are. */
function halton(index: number, base: number): number {
  let [f, r] = [1, 0]
  for (let i = index; i > 0; i = Math.floor(i / base)) {
    f /= base
    r += f * (i % base)
  }
  return r
}
