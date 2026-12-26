// The expression language of shaders.properties: `#if` conditions, `program.*.enabled` and custom uniforms.

export type ExprValue = number | readonly number[]
export type ExprScope = (name: string) => ExprValue | undefined

const TOKEN =
  /[A-Za-z_]\w*|0[xX][\da-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|&&|\|\||[<>=!]=|<<|>>|\S/g
const LEVELS = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>=']]
const TIGHT = [
  ['<<', '>>'],
  ['+', '-'],
  ['*', '/', '%']
]
const ORDER = [...LEVELS, ...TIGHT]

const num = (v: ExprValue): number => (typeof v === 'number' ? v : (v[0] ?? 0))

const BINARY: Record<string, (a: number, b: number) => number> = {
  '||': (a, b) => +(!!a || !!b),
  '&&': (a, b) => +(!!a && !!b),
  '|': (a, b) => a | b,
  '^': (a, b) => a ^ b,
  '&': (a, b) => a & b,
  '==': (a, b) => +(a === b),
  '!=': (a, b) => +(a !== b),
  '<': (a, b) => +(a < b),
  '>': (a, b) => +(a > b),
  '<=': (a, b) => +(a <= b),
  '>=': (a, b) => +(a >= b),
  '<<': (a, b) => a << b,
  '>>': (a, b) => a >> b,
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '%': (a, b) => a - b * Math.trunc(a / b)
}

const fract = (x: number): number => x - Math.floor(x)
const FUNCTIONS: Record<string, (...a: number[]) => ExprValue> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: (y, x) => (x === undefined ? Math.atan(y) : Math.atan2(y, x)),
  atan2: Math.atan2,
  torad: (d) => (d * Math.PI) / 180,
  todeg: (r) => (r * 180) / Math.PI,
  exp: Math.exp,
  exp2: (x) => 2 ** x,
  exp10: (x) => 10 ** x,
  log: Math.log,
  log2: Math.log2,
  log10: Math.log10,
  pow: Math.pow,
  sqrt: Math.sqrt,
  abs: Math.abs,
  sign: Math.sign,
  signum: Math.sign,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  frac: fract,
  fract,
  min: Math.min,
  max: Math.max,
  clamp: (x, lo, hi) => Math.min(Math.max(x, lo), hi),
  mix: (a, b, t) => a + (b - a) * t,
  edge: (k, x) => +(x >= k),
  fmod: (a, b) => a - b * Math.floor(a / b),
  mod: (a, b) => a - b * Math.floor(a / b),
  random: () => 0.5,
  between: (x, lo, hi) => +(x >= lo && x <= hi),
  equals: (a, b, eps) => +(Math.abs(a - b) <= eps),
  in: (x, ...set) => +set.includes(x),
  vec2: (...a) => a,
  vec3: (...a) => a,
  vec4: (...a) => a
}

/** Evaluate `source`; names come from `scope`, and an unknown one is 0 as in the C preprocessor. */
export function evaluate(source: string | readonly string[], scope: ExprScope): ExprValue {
  const tokens = typeof source === 'string' ? (source.match(TOKEN) ?? []) : source
  let at = 0
  const take = (t: string): boolean => tokens[at] === t && !!++at

  const primary = (): ExprValue => {
    const t = tokens[at++]
    if (t === undefined) return 0
    if (t === '!') return +!num(primary())
    if (t === '-') return -num(primary())
    if (t === '+') return primary()
    if (t === '~') return ~num(primary())
    if (t === '(') {
      const v = binary(0)
      take(')')
      return v
    }
    if (/^[\d.]/.test(t)) return Number(t.replace(/(?<!^0[xX].*)[fFuUlL]+$/, ''))
    if (take('(')) return call(t)
    let v = t === 'true' ? 1 : t === 'false' ? 0 : (scope(t) ?? 0)
    // members: cameraPosition.x, or a matrix cell as gbufferModelView.1.0 (lexed ".1" ".0")
    let index = -1
    while (at < tokens.length) {
      const next = tokens[at]
      const digits = /^\.(\d)(?:\.(\d))?$/.exec(next)
      if (next === '.' && 'xyzwrgba'.includes(tokens[at + 1] ?? '!')) {
        index = 'xyzwrgba'.indexOf(tokens[at + 1]) % 4
        at += 2
      } else if (digits) {
        index = index < 0 ? Number(digits[1]) : index * 4 + Number(digits[1])
        if (digits[2]) index = index * 4 + Number(digits[2])
        at++
      } else break
    }
    if (index >= 0) v = typeof v === 'number' ? v : (v[index] ?? 0)
    return v
  }

  const call = (name: string): ExprValue => {
    const hasId = /^\d+$/.test(tokens[at] ?? '')
    const args: ExprValue[] = []
    if (!take(')')) {
      do args.push(binary(0))
      while (take(','))
      take(')')
    }
    if (name === 'if') {
      for (let i = 0; i + 1 < args.length; i += 2) if (num(args[i])) return args[i + 1]
      return args[args.length - 1] ?? 0
    }
    if (name === 'smooth') {
      // a still image has no history: a smoothed value is at its target already
      const rest = hasId && args.length >= 3 ? args.slice(1) : args
      // "once it happened it stays" latches (a fade-out of years) count as happened
      return num(rest[2] ?? 0) > 1e6 ? 1 : (rest[0] ?? 0)
    }
    const fn = FUNCTIONS[name]
    return fn ? fn(...args.map(num)) : 0
  }

  const binary = (level: number): ExprValue => {
    if (level === ORDER.length) return primary()
    let left = binary(level + 1)
    while (ORDER[level].includes(tokens[at])) {
      const op = tokens[at++]
      left = BINARY[op](num(left), num(binary(level + 1)))
    }
    return left
  }
  return binary(0)
}
