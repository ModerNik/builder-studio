export type Command = { name: string; description?: string; hint?: string; skill?: boolean }

export function matchCommands(
  text: string,
  sigils: readonly string[],
  commands: readonly Command[]
): { query: string | null; matches: Command[] } {
  const m = /^(\S)(\S*)$/.exec(text)
  if (!m || !sigils.includes(m[1])) return { query: null, matches: [] }
  const q = m[2].toLowerCase()
  const prefix: Command[] = []
  const rest: Command[] = []
  for (const c of commands) {
    const name = c.name.toLowerCase()
    if (name.startsWith(q)) prefix.push(c)
    else if (name.includes(q) || c.description?.toLowerCase().includes(q)) rest.push(c)
  }
  return { query: q, matches: [...prefix, ...rest] }
}
