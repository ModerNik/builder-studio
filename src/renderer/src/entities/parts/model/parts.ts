import type { PartInfo } from '@shared/api'

export function partsContext(version: string, parts: PartInfo[]): string {
  const lines = parts.map((p) => {
    const [lo, hi] = p.box
    const box = 'xyz'
      .split('')
      .map((a, i) => `${a} ${lo[i]}–${hi[i]}`)
      .join(' ')
    const at = p.sources.map(([file, line, fn]) => `${file}:${line} in ${fn}()`).join(', ')
    const name = p.name === '-' ? 'untagged (written outside any c.op)' : `"${p.name}"`
    return `- ${name}: ${p.blocks} blocks, ${box}${at ? `; opened at ${at}` : ''}`
  })
  return [
    `Selected parts of ${version}:`,
    ...lines,
    "Change only these parts; leave other parts' output unchanged. Line numbers are from the run that wrote this file."
  ].join('\n')
}

export interface SentParts {
  version: string
  names: string[]
  /** The block as the agent got it. */
  context: string
}

/** Takes the block `partsContext` wrote back out of a sent message: stored conversations keep only the text. */
export function splitPartsContext(message: string): { text: string; parts: SentParts | null } {
  const m = /(?:^|\n\n)(Selected parts of (.+):\n((?:- .+\n)+)Change only these parts; .*)/.exec(
    message
  )
  if (!m) return { text: message, parts: null }
  const names = [
    ...m[3].matchAll(/^- (?:"(.*)"|untagged \(written outside any c\.op\)): \d+ blocks, /gm)
  ].map((row) => row[1] ?? '-')
  return {
    text: message.slice(0, m.index) + message.slice(m.index + m[0].length),
    parts: { version: m[2], names, context: m[1] }
  }
}

export function pickPart(selected: string[], name: string, add: boolean): string[] {
  if (add) return selected.includes(name) ? selected.filter((n) => n !== name) : [...selected, name]
  return selected.length === 1 && selected[0] === name ? [] : [name]
}
