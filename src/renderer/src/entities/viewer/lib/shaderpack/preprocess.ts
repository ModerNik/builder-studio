// The C preprocessor of shader packs: #include, options, conditionals and macros. The output is a flat token
// list plus the comments of the active code, where packs keep directives such as DRAWBUFFERS.
import { evaluate } from './expr'

export const TOKEN =
  /[A-Za-z_]\w*|0[xX][\da-fA-F]+[uU]?|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:lf|LF|[fFuU])?|##|<<=|>>=|\+\+|--|&&|\|\||\^\^|<<|>>|[<>=!+\-*/%&|^]=|\S/g

export type Options = ReadonlyMap<string, string>

interface Line {
  directive: string | null
  body: string
  tokens: string[]
  comments: number[]
}
export interface SourceFile {
  lines: Line[]
  comments: string[]
}
interface Macro {
  params: string[] | null
  body: string[]
}
export type Macros = Map<string, Macro>

export interface Preprocessed {
  tokens: string[]
  /** Active code and comments as written, for `const` and comment directives. */
  directives: string
  macros: Macros
}

export const DEFINE = /^\s*(\/\/+\s*)?#\s*define\s+(\w+)(?:[ \t]+([^\s/][^/\n]*?))?[ \t]*(\/\/.*)?$/
const CONST = /^(\s*const\s+\w+\s+)(\w+)(\s*=\s*)([^;]+)(;.*)$/

/** Write the player's choices into the option lines of a file, as Iris does. */
function withOptions(line: string, options: Options): string {
  const def = DEFINE.exec(line)
  if (def) {
    const choice = options.get(def[2])
    if (choice === undefined) return line
    if (choice === 'true' || choice === 'false')
      return def[3] === undefined ? `${choice === 'true' ? '' : '//'}#define ${def[2]}` : line
    return def[1] ? line : `#define ${def[2]} ${choice}`
  }
  const constant = CONST.exec(line)
  const choice = constant && options.get(constant[2])
  return constant && choice
    ? `${constant[1]}${constant[2]}${constant[3]}${choice}${constant[5]}`
    : line
}

export function parseFile(text: string, options: Options): SourceFile {
  const comments: string[] = []
  const flat = text
    .replace(/\r\n?/g, '\n')
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map((l) => withOptions(l, options))
    .join('\n')
    .replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/g, (c) => {
      comments.push(c)
      return ` \uE000${comments.length - 1}\uE000 ` + '\n'.repeat(c.split('\n').length - 1)
    })
  const lines = flat.split('\n').map((raw): Line => {
    const at: number[] = []
    const code = raw.includes('\uE000')
      ? raw.replace(/\uE000(\d+)\uE000/g, (_, i) => {
          at.push(Number(i))
          return ' '
        })
      : raw
    const directive = /^\s*#\s*(\w*)\s*(.*)$/.exec(code)
    return directive
      ? { directive: directive[1], body: directive[2].trim(), tokens: [], comments: at }
      : { directive: null, body: code, tokens: code.match(TOKEN) ?? [], comments: at }
  })
  return { lines, comments }
}

export function macro(name: string, value = ''): [string, Macro] {
  return [name, { params: null, body: value.match(TOKEN) ?? [] }]
}

const IDENT = /^[A-Za-z_]/

export function expand(
  tokens: readonly string[],
  macros: Macros,
  hidden: readonly string[],
  out: string[]
): void {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    const m = macros.get(t)
    if (!m || hidden.includes(t)) {
      out.push(t)
      continue
    }
    if (!m.params) {
      if (m.body.length) expand(m.body, macros, [...hidden, t], out)
      continue
    }
    if (tokens[i + 1] !== '(') {
      out.push(t)
      continue
    }
    const args: string[][] = [[]]
    let depth = 0
    let j = i + 1
    for (; j < tokens.length; j++) {
      const a = tokens[j]
      if (a === '(' && depth++ === 0) continue
      if (a === ')' && --depth === 0) break
      if (a === ',' && depth === 1) args.push([])
      else args[args.length - 1].push(a)
    }
    i = j
    const expanded = args.map((a) => {
      const full: string[] = []
      expand(a, macros, hidden, full)
      return full
    })
    const body: string[] = []
    for (let k = 0; k < m.body.length; k++) {
      const p = m.params.indexOf(m.body[k])
      if (m.body[k] === '##' && body.length && k + 1 < m.body.length) {
        const next = m.params.indexOf(m.body[++k])
        const tail = next < 0 ? [m.body[k]] : (args[next] ?? [])
        body[body.length - 1] += tail[0] ?? ''
        body.push(...tail.slice(1))
      } else if (p < 0) body.push(m.body[k])
      else body.push(...((m.body[k + 1] === '##' ? args : expanded)[p] ?? []))
    }
    expand(body, macros, [...hidden, t], out)
  }
}

/** Value of an `#if` condition under `macros`. `constants` names what is not a macro, such as biome ids. */
export function condition(
  source: string,
  macros: Macros,
  constants: (name: string) => number | undefined = () => undefined
): boolean {
  const resolved = source.replace(/\bdefined\s*(?:\(\s*(\w+)\s*\)|(\w+))/g, (_, a, b) =>
    macros.has(a ?? b) ? '1' : '0'
  )
  const out: string[] = []
  expand(resolved.match(TOKEN) ?? [], macros, [], out)
  return !!evaluate(out, constants)
}

/** Track `#if` nesting. `handle` returns whether the directive was one of the conditionals. */
export class Conditionals {
  private stack: { outer: boolean; taken: boolean }[] = []
  active = true
  handle(name: string, test: (kind: string) => boolean): boolean {
    const top = this.stack[this.stack.length - 1]
    if (name === 'if' || name === 'ifdef' || name === 'ifndef') {
      const outer = this.active
      this.active = outer && test(name)
      this.stack.push({ outer, taken: this.active })
    } else if (name === 'elif' && top) {
      this.active = top.outer && !top.taken && test('if')
      top.taken ||= this.active
    } else if (name === 'else' && top) {
      this.active = top.outer && !top.taken
      top.taken = true
    } else if (name === 'endif' && top) {
      this.active = top.outer
      this.stack.pop()
    } else return false
    return true
  }
}

export function resolveInclude(from: string, target: string): string {
  const parts = target.startsWith('/') ? [] : from.split('/').slice(0, -1)
  for (const p of target.split('/')) {
    if (p === '..') parts.pop()
    else if (p && p !== '.') parts.push(p)
  }
  return parts.join('/')
}

export function preprocess(
  entry: string,
  file: (path: string) => SourceFile | null,
  defines: Macros,
  constants?: (name: string) => number | undefined
): Preprocessed {
  const macros: Macros = new Map(defines)
  const cond = new Conditionals()
  const tokens: string[] = []
  const directives: string[] = []
  let pending: string[] = []
  const flush = (): void => {
    if (pending.length) expand(pending, macros, [], tokens)
    pending = []
  }

  const run = (path: string, depth: number): void => {
    const source = file(path)
    if (!source) throw new Error(`Missing shader file: ${path}`)
    if (depth > 64) throw new Error(`Shader includes nest too deeply: ${path}`)
    for (const line of source.lines) {
      const { directive, body } = line
      if (directive === null) {
        if (!cond.active) continue
        for (const t of line.tokens) pending.push(t)
        if (body.includes('const')) directives.push(body)
        for (const c of line.comments) directives.push(source.comments[c])
        continue
      }
      flush()
      if (
        cond.handle(directive, (kind) =>
          kind === 'if'
            ? condition(body, macros, constants)
            : macros.has(/^\w+/.exec(body)?.[0] ?? '') === (kind === 'ifdef')
        ) ||
        !cond.active
      )
        continue
      for (const c of line.comments) directives.push(source.comments[c])
      if (directive === 'define') {
        const m = /^(\w+)(\(([^)]*)\))?\s*(.*)$/.exec(body)
        if (m)
          macros.set(m[1], {
            params: m[2]
              ? m[3]
                  .split(',')
                  .map((p) => p.trim())
                  .filter(Boolean)
              : null,
            body: m[4].match(TOKEN) ?? []
          })
      } else if (directive === 'undef') macros.delete(body)
      else if (directive === 'include') {
        const target = /["<]([^">]+)[">]/.exec(body)?.[1]
        if (target) run(resolveInclude(path, target), depth + 1)
      }
    }
  }
  run(entry, 0)
  flush()
  return { tokens, directives: directives.join('\n'), macros }
}

export const isIdent = (t: string | undefined): t is string => t !== undefined && IDENT.test(t)
