// Translates the desktop GLSL of shader packs (1.20 to 4.x compatibility) into the ESSL 3.00 WebGL2 compiles.
// A small typed parser adds the int-to-float conversions desktop GLSL makes silently, moves globals that read
// uniforms into main(), maps the fixed-function names, and keeps only the code main() reaches.
import { isIdent } from './preprocess'

export type Stage = 'vertex' | 'fragment'

interface Shape {
  base: 'float' | 'int' | 'uint' | 'bool'
  rows: number
  cols?: number // matrices only
}
interface Expr {
  s: string
  t: string // '' when unknown: left as written
  c: boolean // a constant expression
}
interface Variable {
  t: string
  s: string
  c: boolean
  global?: string
}
interface Param {
  t: string
  out: boolean
}
interface Item {
  names: string[]
  refs: Set<string>
  text: string
  init?: string
}
export interface Interface {
  t: string
  size: string // array suffix, '' for a plain variable
  flat: boolean
}
export interface Shader {
  stage: Stage
  items: Item[]
  reached: Set<Item>
  varyings: Map<string, Interface>
  /** Fragment outputs by location. */
  outputs: Map<number, { name: string; t: string }>
  attributes: Map<string, string>
  polyfills: Set<string>
  /** Initial values written on uniform declarations. */
  uniformDefaults: Map<string, number>
}

const SHAPES = new Map<string, Shape>()
const VECTORS = { float: 'vec', int: 'ivec', uint: 'uvec', bool: 'bvec' } as const
for (const base of ['float', 'int', 'uint', 'bool'] as const) {
  SHAPES.set(base, { base, rows: 1 })
  for (const rows of [2, 3, 4]) SHAPES.set(`${VECTORS[base]}${rows}`, { base, rows })
}
for (const cols of [2, 3, 4]) {
  SHAPES.set(`mat${cols}`, { base: 'float', rows: cols, cols })
  for (const rows of [2, 3, 4]) SHAPES.set(`mat${cols}x${rows}`, { base: 'float', rows, cols })
}
const typeName = (base: Shape['base'], rows: number): string =>
  rows === 1 ? base : `${VECTORS[base]}${rows}`
const matName = (cols: number, rows: number): string =>
  cols === rows ? `mat${cols}` : `mat${cols}x${rows}`
const SAMPLER = /^[iu]?sampler(1D|2D|3D|Cube|2DArray|2DRect|Buffer)(Array)?(Shadow)?$/
const isType = (t: string): boolean => SHAPES.has(t) || t === 'void' || SAMPLER.test(t)

const QUALIFIERS = new Set(
  (
    'const in out inout uniform varying attribute flat smooth noperspective centroid sample invariant ' +
    'precise highp mediump lowp readonly writeonly coherent volatile restrict shared buffer'
  ).split(' ')
)

const FLOAT_FUNCTIONS = new Set(
  (
    'radians degrees sin cos tan asin acos atan sinh cosh tanh asinh acosh atanh pow exp log exp2 log2 sqrt ' +
    'inversesqrt floor trunc round roundEven ceil fract mod step smoothstep normalize faceforward reflect ' +
    'refract dFdx dFdy fwidth mix cross modf'
  ).split(' ')
)
const ANY_FUNCTIONS = new Set(['abs', 'sign', 'min', 'max', 'clamp'])
const WIDENED = new Set(['pow', 'atan']) // drivers take a scalar second argument here; ESSL does not
const FIXED_RESULT: Record<string, string> = {
  length: 'float',
  distance: 'float',
  dot: 'float',
  determinant: 'float',
  any: 'bool',
  all: 'bool',
  packHalf2x16: 'uint',
  packUnorm2x16: 'uint',
  packSnorm2x16: 'uint',
  unpackHalf2x16: 'vec2',
  unpackUnorm2x16: 'vec2',
  unpackSnorm2x16: 'vec2'
}
const COMPARE = new Set(
  'lessThan lessThanEqual greaterThan greaterThanEqual equal notEqual not isnan isinf'.split(' ')
)
const BITS: Record<string, Shape['base']> = {
  floatBitsToInt: 'int',
  floatBitsToUint: 'uint',
  intBitsToFloat: 'float',
  uintBitsToFloat: 'float'
}

/** Functions ESSL 3.00 lacks, written out. Keyed by the desktop name; `t` is the result type. */
const POLYFILLS: Record<string, { t: string; code: string }> = {
  textureGather: {
    t: 'vec4',
    code: `vec4 pf_textureGather(sampler2D s, vec2 p, int c) {
  ivec2 z = textureSize(s, 0); ivec2 i = ivec2(floor(p * vec2(z) - 0.5)); ivec2 m = z - 1;
  return vec4(texelFetch(s, clamp(i + ivec2(0, 1), ivec2(0), m), 0)[c], texelFetch(s, clamp(i + 1, ivec2(0), m), 0)[c],
    texelFetch(s, clamp(i + ivec2(1, 0), ivec2(0), m), 0)[c], texelFetch(s, clamp(i, ivec2(0), m), 0)[c]);
}
vec4 pf_textureGather(sampler2D s, vec2 p) { return pf_textureGather(s, p, 0); }
vec4 pf_textureGather(sampler2DShadow s, vec2 p, float r) {
  vec2 z = vec2(textureSize(s, 0)); vec2 i = (floor(p * z - 0.5) + 0.5) / z; vec2 o = 1.0 / z;
  return vec4(textureLod(s, vec3(i + vec2(0.0, o.y), r), 0.0), textureLod(s, vec3(i + o, r), 0.0),
    textureLod(s, vec3(i + vec2(o.x, 0.0), r), 0.0), textureLod(s, vec3(i, r), 0.0));
}`
  },
  packUnorm4x8: {
    t: 'uint',
    code: `uint pf_packUnorm4x8(vec4 v) {
  uvec4 b = uvec4(round(clamp(v, 0.0, 1.0) * 255.0)); return b.x | (b.y << 8u) | (b.z << 16u) | (b.w << 24u);
}`
  },
  unpackUnorm4x8: {
    t: 'vec4',
    code: `vec4 pf_unpackUnorm4x8(uint p) {
  return vec4(uvec4(p, p >> 8u, p >> 16u, p >> 24u) & 255u) / 255.0;
}`
  },
  bitfieldExtract: {
    t: 'uint',
    code: `uint pf_bitfieldExtract(uint v, int o, int n) { return n == 0 ? 0u : (v >> uint(o)) & (0xffffffffu >> uint(32 - n)); }
int pf_bitfieldExtract(int v, int o, int n) { return n == 0 ? 0 : (v << (32 - o - n)) >> (32 - n); }`
  },
  bitfieldInsert: {
    t: 'uint',
    code: `uint pf_bitfieldInsert(uint b, uint v, int o, int n) {
  uint m = n == 0 ? 0u : (0xffffffffu >> uint(32 - n)) << uint(o); return (b & ~m) | ((v << uint(o)) & m);
}`
  }
}

/** Fixed-function names, as [type, replacement]. The replacements are declared in `BUILTIN_DECLS`. */
const BUILTINS: Record<Stage, Record<string, [string, string]>> = {
  vertex: {
    gl_Vertex: ['vec4', 'iris_Vertex'],
    gl_Normal: ['vec3', 'iris_Normal'],
    gl_Color: ['vec4', 'iris_Color'],
    gl_MultiTexCoord0: ['vec4', 'iris_UV0'],
    gl_MultiTexCoord1: ['vec4', 'iris_UV1'],
    gl_MultiTexCoord2: ['vec4', 'iris_UV1'],
    gl_FrontColor: ['vec4', 'iris_FrontColor'],
    gl_BackColor: ['vec4', 'iris_BackColor'],
    gl_Position: ['vec4', 'gl_Position'],
    gl_PointSize: ['float', 'gl_PointSize'],
    gl_VertexID: ['int', 'gl_VertexID'],
    gl_InstanceID: ['int', 'gl_InstanceID']
  },
  fragment: {
    gl_Color: ['vec4', 'iris_FrontColor'],
    gl_FragCoord: ['vec4', 'gl_FragCoord'],
    gl_FrontFacing: ['bool', 'gl_FrontFacing'],
    gl_PointCoord: ['vec2', 'gl_PointCoord'],
    gl_FragDepth: ['float', 'gl_FragDepth']
  }
}
const BUILTIN_UNIFORMS: Record<string, [string, string]> = {
  gl_ModelViewMatrix: ['mat4', 'iris_ModelView'],
  gl_ProjectionMatrix: ['mat4', 'iris_Projection'],
  gl_ModelViewProjectionMatrix: ['mat4', '(iris_Projection * iris_ModelView)'],
  gl_ModelViewMatrixInverse: ['mat4', 'inverse(iris_ModelView)'],
  gl_ProjectionMatrixInverse: ['mat4', 'inverse(iris_Projection)'],
  gl_NormalMatrix: ['mat3', 'mat3(iris_ModelView)'],
  gl_TextureMatrix: ['mat4[]', 'iris_TextureMatrix'],
  gl_Fog: ['iris_FogT', 'iris_Fog']
}
const FOG_FIELDS: Record<string, string> = {
  color: 'vec4',
  density: 'float',
  start: 'float',
  end: 'float',
  scale: 'float'
}

const PRECISION = [
  'float',
  'int',
  ...[
    'sampler2D',
    'sampler3D',
    'sampler2DShadow',
    'sampler2DArray',
    'usampler2D',
    'usampler3D',
    'isampler2D'
  ]
]
  .map((t) => `precision highp ${t};`)
  .join('\n')

const BUILTIN_DECLS = `uniform mat4 iris_ModelView;
uniform mat4 iris_Projection;
uniform mat4 iris_TextureMatrix[2];
struct iris_FogT { vec4 color; float density; float start; float end; float scale; };
uniform iris_FogT iris_Fog;`

/** Attribute slots, shared by every program so one vertex array fits all. */
export const ATTRIBUTES = {
  a_Position: 0,
  a_Normal: 1,
  a_UV: 2,
  a_Color: 3,
  mc_midTexCoord: 4,
  at_tangent: 5,
  mc_Entity: 6,
  a_Light: 7,
  at_midBlock: 8
} as const

const VERTEX_DECLS = `in vec3 a_Position;
in vec3 a_Normal;
in vec2 a_UV;
in vec4 a_Color;
in vec2 a_Light;
uniform mat3 iris_Turn;
uniform vec3 iris_Offset;
uniform vec2 iris_Jitter;
vec4 iris_Vertex, iris_Color, iris_UV0, iris_UV1;
vec3 iris_Normal;`
const VERTEX_SETUP = `iris_Vertex = vec4(iris_Turn * a_Position + iris_Offset, 1.0);
  iris_Normal = normalize(iris_Turn * a_Normal);
  iris_Color = a_Color;
  iris_UV0 = vec4(a_UV, 0.0, 1.0);
  iris_UV1 = vec4(a_Light, 0.0, 1.0);`

/** User names get a prefix, so none meets an ESSL keyword, a built-in or a reserved `__`. */
export const userName = (n: string): string => 'X' + n.replace(/__/g, '_U_')

const PRECEDENCE: Record<string, number> = {}
;[
  ['||'],
  ['^^'],
  ['&&'],
  ['|'],
  ['^'],
  ['&'],
  ['==', '!='],
  ['<', '>', '<=', '>='],
  ['<<', '>>'],
  ['+', '-'],
  ['*', '/', '%']
].forEach((ops, i) => ops.forEach((op) => (PRECEDENCE[op] = i + 1)))
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>='])

/** `white`: samplers to leave out, read as an even gray. */
export function translate(
  tokens: readonly string[],
  stage: Stage,
  white: readonly string[] = []
): Shader {
  let at = 0
  const items: Item[] = []
  const scopes: Map<string, Variable>[] = [new Map()]
  const functions = new Map<string, { params: Param[]; ret: string }[]>()
  const structs = new Map<string, { t: string; name: string }[]>()
  const varyings = new Map<string, Interface>()
  const outputs = new Map<number, { name: string; t: string }>()
  const attributes = new Map<string, string>()
  const uniformDefaults = new Map<string, number>()
  const polyfills = new Set<string>()
  let refs = new Set<string>()
  let returns = 'void'
  let switches = 'int' // type of the innermost switch: its case labels must match

  const fail = (what: string): never => {
    throw new Error(`${what} near "${tokens.slice(Math.max(0, at - 8), at + 6).join(' ')}"`)
  }
  const peek = (n = 0): string => tokens[at + n] ?? ''
  const take = (t: string): boolean => tokens[at] === t && !!++at
  const expect = (t: string): void => {
    if (!take(t)) fail(`Expected "${t}"`)
  }
  const isTypeAt = (n = 0): boolean => isType(peek(n)) || structs.has(peek(n))
  const outType = (t: string): string => (structs.has(t) ? userName(t) : t.replace('1D', '2D'))
  const lookup = (n: string): Variable | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const v = scopes[i].get(n)
      if (v) return v
    }
    return undefined
  }
  const declare = (n: string, t: string, c: boolean): void => {
    const global = scopes.length === 1
    scopes[scopes.length - 1].set(n, { t, c, s: userName(n), ...(global ? { global: n } : {}) })
  }

  /** `e` as an operand of base type `base`, converted only where desktop GLSL converts silently. */
  const toBase = (e: Expr, base: Shape['base']): string => {
    const from = SHAPES.get(e.t)
    if (!from || from.base === base || from.base === 'bool' || base === 'bool' || base === 'int')
      return e.s
    if (from.base === 'float') return e.s
    if (/^\d+$/.test(e.s)) return base === 'float' ? `${e.s}.0` : `${e.s}u`
    return `${typeName(base, from.rows)}(${e.s})`
  }
  const convert = (e: Expr, t: string): string => {
    const to = SHAPES.get(t)
    return to ? toBase(e, to.base) : e.s
  }
  const commonBase = (es: readonly Expr[]): Shape['base'] => {
    const bases = es.map((e) => SHAPES.get(e.t)?.base)
    return bases.includes('float')
      ? 'float'
      : bases.includes('uint')
        ? 'uint'
        : bases.includes('bool')
          ? 'bool'
          : 'int'
  }
  const widest = (es: readonly Expr[]): number =>
    Math.max(1, ...es.map((e) => (SHAPES.get(e.t)?.cols ? 1 : (SHAPES.get(e.t)?.rows ?? 1))))

  const binaryType = (op: string, l: Expr, r: Expr, base: Shape['base']): string => {
    const [a, b] = [SHAPES.get(l.t), SHAPES.get(r.t)]
    if (!a || !b) return l.t || r.t
    if (a.cols && b.cols) return op === '*' ? matName(b.cols, a.rows) : l.t
    if (a.cols) return op === '*' && b.rows > 1 ? typeName('float', a.rows) : l.t
    if (b.cols) return op === '*' && a.rows > 1 ? typeName('float', b.cols) : r.t
    return typeName(base, Math.max(a.rows, b.rows))
  }

  const args = (): Expr[] => {
    const out: Expr[] = []
    if (take(')')) return out
    if (peek() === 'void' && peek(1) === ')') {
      at += 2
      return out
    }
    do out.push(assignment())
    while (take(','))
    expect(')')
    return out
  }
  const allConst = (es: readonly Expr[]): boolean => es.every((e) => e.c)
  const join = (es: readonly string[]): string => es.join(', ')

  const construct = (t: string): Expr => {
    let type = t
    let size = ''
    if (take('[')) {
      size = peek() === ']' ? '' : expression().s
      expect(']')
      type = `${t}[]`
    }
    expect('(')
    const list = args()
    const fields = structs.get(t)
    const converted = type.endsWith('[]')
      ? list.map((e) => convert(e, t))
      : fields
        ? list.map((e, i) => convert(e, fields[i]?.t ?? ''))
        : list.map((e) => e.s)
    if (fields) refs.add(t)
    return {
      s: `${outType(t)}${type === t ? '' : `[${size}]`}(${join(converted)})`,
      t: type,
      c: allConst(list)
    }
  }

  const callUser = (name: string, list: Expr[]): Expr | null => {
    let best: { params: Param[]; ret: string } | null = null
    let bestCost = Infinity
    for (const f of functions.get(name) ?? []) {
      if (f.params.length !== list.length) continue
      let cost = 0
      f.params.forEach((p, i) => {
        const [from, to] = [SHAPES.get(list[i].t), SHAPES.get(p.t)]
        if (!list[i].t || list[i].t === p.t) return
        const widens = from && to && from.rows === to.rows && !from.cols === !to.cols
        cost +=
          widens && (to.base === 'float' || (to.base === 'uint' && from.base === 'int')) ? 1 : 1000
      })
      if (cost < bestCost) [best, bestCost] = [f, cost]
    }
    if (!best || (bestCost >= 1000 && (FLOAT_FUNCTIONS.has(name) || ANY_FUNCTIONS.has(name))))
      return null
    refs.add(name)
    const { params, ret } = best
    return {
      s: `${userName(name)}(${join(list.map((e, i) => (params[i].out ? e.s : convert(e, params[i].t))))})`,
      t: ret,
      c: false
    }
  }

  const callTexture = (name: string, list: Expr[]): Expr | null => {
    const m =
      /^(texture|shadow|texelFetch)(1D|2D|3D|Cube|2DRect|2DArray)?(Proj)?(Lod|Grad)?(ARB|EXT)?(Offset)?$/.exec(
        name
      )
    if (!m || !list.length) return null
    const [, kind, , proj = '', mode = '', , offset = ''] = m
    const sampler = list[0].t
    const result = sampler.startsWith('u') ? 'uvec4' : sampler.startsWith('i') ? 'ivec4' : 'vec4'
    const shadow = sampler.endsWith('Shadow')
    if (white.some((w) => userName(w) === list[0].s))
      return { s: 'vec4(0.25)', t: 'vec4', c: false }
    if (kind === 'texelFetch') {
      const lod = list.length < 3 ? ['0'] : []
      return {
        s: `texelFetch${offset}(${join([...list.map((e) => e.s), ...lod])})`,
        t: result,
        c: false
      }
    }
    const fn = `texture${proj}${mode}${offset}`
    const offsetAt = offset ? (mode === 'Lod' ? 3 : mode === 'Grad' ? 4 : 2) : -1
    const parts = list.map((e, i) => (i === offsetAt ? e.s : toBase(e, 'float')))
    if (sampler === 'sampler1D') parts[1] = `vec2(${parts[1]}, 0.5)`
    const s = `${fn}(${join(parts)})`
    // the old shadow2D() returned a vec4; a sampler the pack declared without comparison reads like any texture
    if (shadow)
      return kind === 'shadow'
        ? { s: `vec4(${s})`, t: 'vec4', c: false }
        : { s, t: 'float', c: false }
    return { s, t: result, c: false }
  }

  const callBuiltin = (name: string, list: Expr[]): Expr => {
    const c = allConst(list)
    const raw = list.map((e) => e.s)
    if (name === 'ftransform')
      return { s: '(iris_Projection * iris_ModelView * iris_Vertex)', t: 'vec4', c: false }
    if (name === 'fma') {
      const [a, b, d] = list.map((e) => toBase(e, 'float'))
      return { s: `((${a}) * (${b}) + (${d}))`, t: typeName('float', widest(list)), c }
    }
    if (name === 'textureSize') {
      const t = list[0]?.t.includes('3D') ? 'ivec3' : 'ivec2'
      return { s: `textureSize(${join(raw.length < 2 ? [...raw, '0'] : raw)})`, t, c: false }
    }
    if (POLYFILLS[name]) {
      polyfills.add(name)
      const t = name.startsWith('bitfield') ? list[0].t : POLYFILLS[name].t
      const typed = list.map((e, i) =>
        name === 'textureGather'
          ? i === 2 && !list[0].t.endsWith('Shadow')
            ? e.s
            : toBase(e, 'float')
          : e.s
      )
      return { s: `pf_${name}(${join(typed)})`, t, c: false }
    }
    const texture = callTexture(name, list)
    if (texture) return texture
    if (/^image|^atomic|^memoryBarrier|^interpolateAt|^textureQuery/.test(name))
      throw new Error(`${name}() needs a newer graphics API than WebGL2`)
    if (BITS[name]) return { s: `${name}(${join(raw)})`, t: typeName(BITS[name], widest(list)), c }
    const fn = name.replace(/^(dFdx|dFdy|fwidth)(Fine|Coarse)$/, '$1')
    if (COMPARE.has(fn)) {
      const base = commonBase(list)
      return {
        s: `${fn}(${join(list.map((e) => toBase(e, base)))})`,
        t: typeName('bool', widest(list)),
        c
      }
    }
    const floats = FLOAT_FUNCTIONS.has(fn)
    const result = FIXED_RESULT[fn]
    if (floats || ANY_FUNCTIONS.has(fn) || result) {
      const base = floats || result === 'float' ? 'float' : commonBase(list)
      const rows = widest(list)
      const parts = list.map((e) => {
        const s = toBase(e, base)
        const narrow = SHAPES.get(e.t)?.rows === 1
        return WIDENED.has(fn) && rows > 1 && narrow ? `vec${rows}(${s})` : s
      })
      // min(1.0, v) is an error on both sides, but drivers take it
      if ((fn === 'min' || fn === 'max') && rows > 1 && SHAPES.get(list[0]?.t)?.rows === 1)
        parts[0] = `${typeName(base, rows)}(${parts[0]})`
      return { s: `${fn}(${join(parts)})`, t: result ?? typeName(base, rows), c }
    }
    const t =
      fn === 'transpose' || fn === 'inverse' || fn === 'matrixCompMult' ? (list[0]?.t ?? '') : ''
    return { s: `${fn}(${join(raw)})`, t, c }
  }

  const fragmentOutput = (index: number): string => {
    const known = outputs.get(index)
    if (known) return known.name
    const name = `iris_Out${index}`
    outputs.set(index, { name, t: 'vec4' })
    return name
  }

  const varying = (name: string, t: string, size = ''): string => {
    if (!varyings.has(name)) varyings.set(name, { t, size, flat: false })
    refs.add(name)
    return name
  }

  const identifier = (name: string): Expr => {
    const v = lookup(name)
    if (v) {
      if (v.global) refs.add(v.global)
      return { s: v.s, t: v.t, c: v.c }
    }
    if (name === 'true' || name === 'false') return { s: name, t: 'bool', c: true }
    if (name === 'gl_FragData' && stage === 'fragment') {
      expect('[')
      const index = Number(tokens[at++])
      expect(']')
      if (!Number.isInteger(index)) fail('gl_FragData needs a constant index')
      return { s: fragmentOutput(index), t: 'vec4', c: false }
    }
    if (name === 'gl_FragColor') return { s: fragmentOutput(0), t: 'vec4', c: false }
    if (name === 'gl_TexCoord')
      return { s: varying('iris_TexCoord', 'vec4', '[4]'), t: 'vec4[]', c: false }
    if (name === 'gl_FogFragCoord')
      return { s: varying('iris_FogCoord', 'float'), t: 'float', c: false }
    const builtin = BUILTINS[stage][name] ?? BUILTIN_UNIFORMS[name]
    if (builtin) {
      if (builtin[1] === 'iris_FrontColor' || builtin[1] === 'iris_BackColor')
        varying(builtin[1], 'vec4')
      return { s: builtin[1], t: builtin[0], c: false }
    }
    if (name.startsWith('gl_MultiTexCoord'))
      return { s: 'vec4(0.0, 0.0, 0.0, 1.0)', t: 'vec4', c: true }
    return { s: userName(name), t: '', c: false }
  }

  const primary = (): Expr => {
    const t = tokens[at++]
    if (t === undefined) return fail('Unexpected end of shader')
    if (t === '(') {
      const e = expression()
      expect(')')
      return { ...e, s: `(${e.s})` }
    }
    if (/^[\d.]/.test(t) && t !== '.') {
      if (/^0[xX]/.test(t)) return { s: t, t: /[uU]$/.test(t) ? 'uint' : 'int', c: true }
      if (/[uU]$/.test(t)) return { s: t, t: 'uint', c: true }
      const bare = t.replace(/(?:lf|LF|[fF])$/, '')
      if (/^\d+$/.test(bare) && bare === t) return { s: String(Number(t)), t: 'int', c: true }
      return { s: /[.eE]/.test(bare) ? bare : `${bare}.0`, t: 'float', c: true }
    }
    if (!isIdent(t)) return fail(`Unexpected "${t}"`)
    if (peek() === '(' || (peek() === '[' && (isType(t) || structs.has(t)))) {
      if ((isType(t) && !lookup(t)) || structs.has(t)) return construct(t)
      at++
      const list = args()
      return callUser(t, list) ?? callBuiltin(t, list)
    }
    return identifier(t)
  }

  const postfix = (): Expr => {
    let e = primary()
    for (;;) {
      if (take('[')) {
        const i = expression()
        expect(']')
        const shape = SHAPES.get(e.t)
        const t = e.t.endsWith('[]')
          ? e.t.slice(0, -2)
          : shape
            ? typeName(shape.base, shape.cols ? shape.rows : 1)
            : ''
        e = { s: `${e.s}[${i.s}]`, t, c: e.c && i.c }
      } else if (take('.')) {
        const field = tokens[at++]
        if (field === 'length' && take('(')) {
          expect(')')
          e = { s: `${e.s}.length()`, t: 'int', c: true }
          continue
        }
        const shape = SHAPES.get(e.t)
        if (shape) e = { s: `${e.s}.${field}`, t: typeName(shape.base, field.length), c: e.c }
        else if (e.t === 'iris_FogT')
          e = { s: `${e.s}.${field}`, t: FOG_FIELDS[field] ?? '', c: false }
        else {
          const member = structs.get(e.t)?.find((f) => f.name === field)
          e = { s: `${e.s}.${member ? userName(field) : field}`, t: member?.t ?? '', c: e.c }
        }
      } else if (peek() === '++' || peek() === '--')
        e = { s: `${e.s}${tokens[at++]}`, t: e.t, c: false }
      else return e
    }
  }

  const unary = (): Expr => {
    const op = peek()
    if (op === '-' || op === '+' || op === '!' || op === '~' || op === '++' || op === '--') {
      at++
      const e = unary()
      // "- -x" must not become "--x"
      return {
        s: `${op}${e.s.startsWith(op[0]) ? ' ' : ''}${e.s}`,
        t: e.t,
        c: e.c && op.length === 1
      }
    }
    return postfix()
  }

  const binary = (min: number): Expr => {
    let l = unary()
    for (;;) {
      const op = peek()
      const level = PRECEDENCE[op]
      if (!level || level < min) return l
      at++
      const r = binary(level + 1)
      const c = l.c && r.c
      if (op === '&&' || op === '||' || op === '^^') l = { s: `${l.s} ${op} ${r.s}`, t: 'bool', c }
      else if (op === '<<' || op === '>>') l = { s: `${l.s} ${op} ${r.s}`, t: l.t, c }
      else {
        const base = commonBase([l, r])
        const s = `${toBase(l, base)} ${op} ${toBase(r, base)}`
        l = { s, t: level === 7 || level === 8 ? 'bool' : binaryType(op, l, r, base), c }
      }
    }
  }

  const assignment = (): Expr => {
    const l = binary(1)
    if (take('?')) {
      const a = assignment()
      expect(':')
      const b = assignment()
      const base = commonBase([a, b])
      const shape = SHAPES.get(a.t)
      const t = shape && !shape.cols ? typeName(base, shape.rows) : a.t || b.t
      return { s: `${l.s} ? ${toBase(a, base)} : ${toBase(b, base)}`, t, c: l.c && a.c && b.c }
    }
    if (ASSIGN.has(peek())) {
      const op = tokens[at++]
      const r = assignment()
      return {
        s: `${l.s} ${op} ${op === '<<=' || op === '>>=' ? r.s : convert(r, l.t)}`,
        t: l.t,
        c: false
      }
    }
    return l
  }

  const expression = (): Expr => {
    let e = assignment()
    while (take(',')) {
      const next = assignment()
      e = { s: `${e.s}, ${next.s}`, t: next.t, c: false }
    }
    return e
  }

  const arraySize = (): string => {
    if (!take('[')) return ''
    const size = peek() === ']' ? '' : expression().s
    expect(']')
    return `[${size}]`
  }

  const initializer = (t: string): Expr => {
    if (!take('{')) return assignment()
    const element = t.endsWith('[]') ? t.slice(0, -2) : t
    const list: Expr[] = []
    while (!take('}')) {
      list.push(initializer(t.endsWith('[]') ? element : ''))
      take(',')
    }
    const parts = list.map((e) => (t.endsWith('[]') ? convert(e, element) : e.s))
    return {
      s: `${outType(element)}${t.endsWith('[]') ? '[]' : ''}(${join(parts)})`,
      t,
      c: allConst(list)
    }
  }

  interface Qualifiers {
    set: Set<string>
    location: number | null
  }
  const qualifiers = (): Qualifiers => {
    const q: Qualifiers = { set: new Set(), location: null }
    for (;;) {
      if (take('layout')) {
        expect('(')
        while (!take(')')) {
          const key = tokens[at++]
          if (take('=')) {
            const value = assignment()
            if (key === 'location') q.location = Number(value.s)
          }
          take(',')
          if (at >= tokens.length) fail('Unclosed layout()')
        }
      } else if (
        QUALIFIERS.has(peek()) &&
        !lookup(peek()) &&
        (isIdent(peek(1)) || peek(1) === '(' || peek(1) === '{')
      )
        q.set.add(tokens[at++])
      else return q
    }
  }

  const structBody = (): string => {
    expect('struct')
    const name = isIdent(peek()) ? tokens[at++] : fail('Unnamed struct')
    expect('{')
    const fields: { t: string; name: string }[] = []
    let text = `struct ${userName(name)} { `
    while (!take('}')) {
      qualifiers()
      const t = tokens[at++]
      if (structs.has(t)) refs.add(t)
      const typeSize = arraySize()
      do {
        const field = tokens[at++]
        const size = arraySize() || typeSize
        fields.push({ t: size ? `${t}[]` : t, name: field })
        text += `${outType(t)} ${userName(field)}${size}; `
      } while (take(','))
      expect(';')
    }
    structs.set(name, fields)
    return `${text}}`
  }

  const localDeclaration = (): string => {
    const q = qualifiers()
    const t = tokens[at++]
    if (structs.has(t)) refs.add(t)
    const typeSize = arraySize()
    const parts: string[] = []
    let constant = q.set.has('const')
    const declared: [string, string][] = []
    do {
      const name = tokens[at++]
      const size = arraySize() || typeSize
      const type = size ? `${t}[]` : t
      let text = `${userName(name)}${size}`
      if (take('=')) {
        const e = initializer(type)
        constant &&= e.c
        text += ` = ${convert(e, type)}`
      } else constant = false
      parts.push(text)
      declared.push([name, type])
      declare(name, type, false)
    } while (take(','))
    for (const [name, type] of declared) declare(name, type, constant)
    return `${constant ? 'const ' : ''}${outType(t)} ${join(parts)}`
  }

  const isDeclaration = (): boolean =>
    peek() === 'const' ||
    /^(highp|mediump|lowp|precise)$/.test(peek()) ||
    (isTypeAt() &&
      !lookup(peek()) &&
      (isIdent(peek(1)) || (peek(1) === '[' && isArrayDeclaration())))
  /** `float[3] x` declares; `float[3](…)` constructs. */
  const isArrayDeclaration = (): boolean => {
    let i = 1
    while (peek(i) !== ']' && at + i < tokens.length) i++
    return isIdent(peek(i + 1))
  }

  const simple = (): string =>
    isDeclaration() ? localDeclaration() : peek() === ';' ? '' : expression().s

  const block = (): string => {
    scopes.push(new Map())
    const out: string[] = []
    while (!take('}')) {
      if (at >= tokens.length) fail('Unclosed block')
      out.push(statement())
    }
    scopes.pop()
    return `{\n${out.join('\n')}\n}`
  }

  const statement = (): string => {
    if (take('{')) return block()
    if (take(';')) return ';'
    if (take('if')) {
      expect('(')
      const test = expression().s
      expect(')')
      const then = statement()
      return `if (${test}) ${then}${take('else') ? ` else ${statement()}` : ''}`
    }
    if (take('for')) {
      scopes.push(new Map())
      expect('(')
      const init = simple()
      expect(';')
      const test = peek() === ';' ? '' : expression().s
      expect(';')
      const step = peek() === ')' ? '' : expression().s
      expect(')')
      const body = statement()
      scopes.pop()
      return `for (${init}; ${test}; ${step}) ${body}`
    }
    if (take('while')) {
      expect('(')
      const test = expression().s
      expect(')')
      return `while (${test}) ${statement()}`
    }
    if (take('do')) {
      const body = statement()
      expect('while')
      expect('(')
      const test = expression().s
      expect(')')
      expect(';')
      return `do ${body} while (${test});`
    }
    if (take('switch')) {
      expect('(')
      const on = expression()
      expect(')')
      expect('{')
      const outer = switches
      switches = on.t
      const s = `switch (${on.s}) ${block()}`
      switches = outer
      return s
    }
    if (take('case')) {
      const value = convert(binary(1), switches)
      expect(':')
      return `case ${value}:`
    }
    if (peek() === 'default' && peek(1) === ':') {
      at += 2
      return 'default:'
    }
    if (take('return')) {
      const s = peek() === ';' ? 'return' : `return ${convert(expression(), returns)}`
      expect(';')
      return `${s};`
    }
    if (peek(1) === ';' && /^(break|continue|discard)$/.test(peek())) {
      at += 2
      return `${tokens[at - 2]};`
    }
    const s = simple()
    expect(';')
    return `${s};`
  }

  const parameters = (): { params: Param[]; text: string } => {
    const params: Param[] = []
    const text: string[] = []
    while (!take(')')) {
      if (peek() === 'void' && peek(1) === ')') {
        at++
        continue
      }
      const { set } = qualifiers()
      const t = tokens[at++]
      if (!t) fail('Unclosed parameter list')
      if (structs.has(t)) refs.add(t)
      const typeSize = arraySize()
      const name = isIdent(peek()) ? tokens[at++] : ''
      const size = arraySize() || typeSize
      const type = size ? `${t}[]` : t
      const direction = set.has('inout') ? 'inout ' : set.has('out') ? 'out ' : ''
      params.push({ t: type, out: !!direction })
      text.push(`${direction}${outType(t)} ${name && userName(name)}${size}`)
      if (name) declare(name, type, false)
      take(',')
    }
    return { params, text: join(text) }
  }

  const functionDefinition = (ret: string, name: string): void => {
    scopes.push(new Map())
    const { params, text } = parameters()
    const known = functions.get(name) ?? []
    if (!known.some((f) => f.params.map((p) => p.t).join() === params.map((p) => p.t).join()))
      functions.set(name, [...known, { params, ret }])
    const head = `${outType(ret)} ${userName(name)}(${text})`
    if (structs.has(ret)) refs.add(ret)
    if (take(';')) items.push({ names: [name], refs, text: `${head};` })
    else {
      expect('{')
      returns = ret
      items.push({ names: [name], refs, text: '' })
      const item = items[items.length - 1]
      item.text = `${head} ${block()}`
    }
    scopes.pop()
  }

  const skipBlock = (): void => {
    let depth = 0
    do {
      if (peek() === '{') depth++
      if (peek() === '}') depth--
      at++
    } while (depth > 0 && at < tokens.length)
    while (at < tokens.length && !take(';')) at++
  }

  const globalVariable = (q: Qualifiers, t: string, typeSize: string): void => {
    const name = tokens[at++]
    const size = arraySize() || typeSize
    const type = size ? `${t}[]` : t
    const own = (text: string, init?: string): void => {
      declare(name, type, false)
      items.push({ names: [name], refs, text, ...(init ? { init } : {}) })
      refs = new Set()
    }
    if (structs.has(t)) refs.add(t)
    if (q.set.has('uniform')) {
      if (take('=')) uniformDefaults.set(name, Number(expression().s) || 0)
      own(`uniform ${outType(t)} ${userName(name)}${size};`)
    } else if (q.set.has('attribute') || (stage === 'vertex' && q.set.has('in'))) {
      attributes.set(name, type)
      const width = SHAPES.get(t)?.rows ?? 4
      own(
        `${t} ${userName(name)};`,
        `${userName(name)} = ${t}(${name in ATTRIBUTES ? `a_${name}` : 'vec4(0.0)'}${name in ATTRIBUTES || width === 4 ? '' : `.${'xyzw'.slice(0, width)}`});`
      )
    } else if (stage === 'fragment' && q.set.has('out')) {
      const index = q.location ?? outputs.size
      declare(name, type, false)
      outputs.set(index, { name: userName(name), t })
      refs = new Set()
    } else if (q.set.has('varying') || q.set.has('in') || q.set.has('out')) {
      varyings.set(userName(name), {
        t: outType(t),
        size,
        flat: q.set.has('flat') || /^[iu]/.test(t)
      })
      declare(name, type, false)
      const v = scopes[0].get(name)!
      v.global = v.s
      if (structs.has(t)) items.push({ names: [v.s], refs, text: '' }) // keeps the struct it is made of
      refs = new Set()
    } else if (take('=')) {
      const e = initializer(type)
      const value = convert(e, type)
      const keep = q.set.has('const') && e.c
      if (keep) own(`const ${outType(t)} ${userName(name)}${size} = ${value};`)
      else own(`${outType(t)} ${userName(name)}${size};`, `${userName(name)} = ${value};`)
      scopes[0].get(name)!.c = keep
    } else own(`${outType(t)} ${userName(name)}${size};`)
  }

  while (at < tokens.length) {
    refs = new Set()
    if (take(';')) continue
    if (peek() === 'precision') {
      at += 4
      continue
    }
    const q = qualifiers()
    if (take(';')) continue // layout(...) in;
    if (peek() === 'struct') {
      const name = peek(1)
      const text = structBody()
      items.push({ names: [name], refs, text: `${text};` })
      refs = new Set()
      if (take(';')) continue
      do globalVariable(q, name, '')
      while (take(','))
      expect(';')
      continue
    }
    if (peek(1) === '{' || peek().includes('image')) {
      // buffer blocks and images: gone, so code that reaches them fails by name
      if (peek(1) === '{') skipBlock()
      else while (at < tokens.length && !take(';')) at++
      continue
    }
    const t = tokens[at++]
    if (!isType(t) && !structs.has(t)) fail(`Unknown type "${t}"`)
    const typeSize = arraySize()
    if (peek(1) === '(') {
      const name = tokens[at]
      at += 2
      functionDefinition(typeSize ? `${t}[]` : t, name)
      continue
    }
    do globalVariable(q, t, typeSize)
    while (take(','))
    expect(';')
  }

  // everything main() reaches, in source order
  const byName = new Map<string, Item[]>()
  for (const item of items)
    for (const n of item.names) byName.set(n, [...(byName.get(n) ?? []), item])
  if (!byName.has('main')) fail('No main()')
  const reached = new Set<Item>()
  const usedVaryings = new Set<string>()
  const queue = ['main']
  const seen = new Set(queue)
  for (let n = queue.pop(); n !== undefined; n = queue.pop()) {
    if (varyings.has(n)) usedVaryings.add(n)
    for (const item of byName.get(n) ?? []) {
      reached.add(item)
      for (const r of item.refs)
        if (!seen.has(r)) {
          seen.add(r)
          queue.push(r)
        }
    }
  }
  for (const n of [...varyings.keys()]) if (!usedVaryings.has(n)) varyings.delete(n)
  return { stage, items, reached, varyings, outputs, attributes, polyfills, uniformDefaults }
}

/** The two ESSL sources of a program. The stages must agree on what passes between them, so neither prints alone. */
export function link(vs: Shader, fs: Shader, alphaTest: number | null): [string, string] {
  const print = (sh: Shader, other: Shader): string => {
    const vertex = sh.stage === 'vertex'
    const out = ['#version 300 es', PRECISION, BUILTIN_DECLS]
    if (vertex) out.push(VERTEX_DECLS)
    const reached = sh.items.filter((i) => sh.reached.has(i) && i.text)
    const body = reached.filter((i) => !i.text.startsWith('struct '))
    if (vertex)
      for (const [name, t] of sh.attributes)
        if (name in ATTRIBUTES && body.some((i) => i.names.includes(name)))
          out.push(`in ${typeName('float', SHAPES.get(t)?.rows ?? 4)} a_${name};`)
    for (const i of reached) if (!body.includes(i)) out.push(i.text) // before the varyings made of them
    for (const [name, v] of sh.varyings) {
      const mate = other.varyings.get(name)
      const flat = v.flat || mate?.flat ? 'flat ' : ''
      if (mate)
        out.push(
          `${flat}${vertex ? 'out' : 'in'} ${mate.t === v.t || vertex ? v.t : mate.t} ${name}${v.size};`
        )
      else out.push(`${v.t} ${name}${v.size};`)
    }
    if (!vertex)
      for (const [index, o] of sh.outputs)
        out.push(`layout(location = ${index}) out ${o.t} ${o.name};`)
    for (const p of sh.polyfills) out.push(POLYFILLS[p].code)
    for (const i of body) out.push(i.text)
    const setup = body.flatMap((i) => (i.init ? [i.init] : []))
    const test =
      !vertex && alphaTest !== null && sh.outputs.has(0) && sh.outputs.get(0)!.t === 'vec4'
        ? `if (!(${sh.outputs.get(0)!.name}.a > ${alphaTest.toFixed(6)})) discard;`
        : ''
    // sub-pixel shift of the averaged frames, unknown to the pack: its own matrices hold still
    const end = vertex ? 'gl_Position.xy += iris_Jitter * gl_Position.w;' : test
    // WebGL refuses to draw a program that leaves an output unwritten
    const begin = vertex
      ? VERTEX_SETUP
      : [...sh.outputs.values()].map((o) => `${o.name} = ${o.t}(0);`).join(' ')
    out.push(
      `void main() {\n  ${[begin, ...setup, 'Xmain();', end].filter(Boolean).join('\n  ')}\n}`
    )
    return out.join('\n')
  }
  return [print(vs, fs), print(fs, vs)]
}
