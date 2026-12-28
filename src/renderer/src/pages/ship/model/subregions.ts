import { z } from 'zod'
import type { PartInfo } from '@shared/api'
import { readStored, writeStored } from '@/shared/lib/layout'

export interface Subregion {
  name: string
  blocks: number
  parts: PartInfo[]
}

/** Where the parts the user set aside wait. Not a subregion of the file: export is blocked until it is empty. */
export const UNASSIGNED = 'Unassigned'

/** How a build's exports are split. `moved` holds only the parts the user regrouped: {part: subregion}.
 *  `empty` holds the subregions without parts: shown so parts can go in, never exported. */
const SplitSchema = z.object({
  on: z.boolean(),
  moved: z.record(z.string(), z.string()),
  empty: z.array(z.string()).default([])
})
export type Split = z.infer<typeof SplitSchema>

const key = (build: string): string => `export:subregions:${build}`

export function readSplit(build: string): Split {
  const stored = SplitSchema.safeParse(readStored<unknown>(key(build), null))
  return stored.success ? stored.data : { on: false, moved: {}, empty: [] }
}

export const writeSplit = (build: string, split: Split): void => writeStored(key(build), split)

const groupOf = (part: PartInfo, moved: Split['moved']): string =>
  moved[part.name] ?? part.group ?? part.name

/** Litematica's own list order (malilib AlphaNumComparator): the game sorts by name and ignores the file's order. */
function inGameOrder(a: string, b: string): number {
  const x = a.match(/\d+|\D+/g) ?? []
  const y = b.match(/\d+|\D+/g) ?? []
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue
    if (/^\d/.test(x[i]) && /^\d/.test(y[i]) && x[i].length !== y[i].length)
      return x[i].length - y[i].length
    return x[i] < y[i] ? -1 : 1
  }
  return a.length - b.length
}

export function subregionsOf(
  parts: PartInfo[],
  { moved, empty }: Pick<Split, 'moved' | 'empty'>
): Subregion[] {
  const groups = new Map<string, Subregion>(
    empty.map((name) => [name, { name, blocks: 0, parts: [] }])
  )
  for (const part of parts) {
    const name = groupOf(part, moved)
    const group = groups.get(name) ?? { name, blocks: 0, parts: [] }
    group.blocks += part.blocks
    group.parts.push(part)
    groups.set(name, group)
  }
  return [...groups.values()].sort((a, b) => inGameOrder(a.name, b.name))
}

/** How many parts still wait for a subregion. While the draft's parts are `undefined` (loading or unreadable), the
 *  stored split decides; parts that are gone from the draft don't count. */
export function unassignedCount(
  parts: PartInfo[] | null | undefined,
  moved: Split['moved']
): number {
  return parts === undefined
    ? Object.values(moved).filter((to) => to === UNASSIGNED).length
    : (parts ?? []).filter((p) => groupOf(p, moved) === UNASSIGNED).length
}

/** The moves an export sends: a set-aside part that left the draft goes back to its automatic group. */
export const exportedMoves = (moved: Split['moved']): Split['moved'] =>
  Object.fromEntries(Object.entries(moved).filter(([, to]) => to !== UNASSIGNED))

/** `split` with `names` in subregion `to`. A part back in its automatic group is no longer moved, and a
 *  subregion that loses its last part stays as an empty one. */
export function moveParts(parts: PartInfo[], split: Split, names: string[], to: string): Split {
  const moved = { ...split.moved }
  const left = new Set(split.empty)
  for (const part of parts) {
    if (!names.includes(part.name)) continue
    left.add(groupOf(part, moved))
    if (part.group === to) delete moved[part.name]
    else moved[part.name] = to
  }
  for (const part of parts) left.delete(groupOf(part, moved))
  left.delete(UNASSIGNED)
  return { ...split, moved, empty: [...left] }
}

/** `split` with subregion `from` gone and its parts in `to`: a rename, a merge, or a delete into UNASSIGNED. */
export function replaceSubregion(parts: PartInfo[], split: Split, from: string, to: string): Split {
  const names = parts.filter((p) => groupOf(p, split.moved) === from).map((p) => p.name)
  const next = moveParts(parts, split, names, to)
  const empty = next.empty.filter((name) => name !== from)
  if (!names.length && to !== UNASSIGNED) empty.push(to)
  return { ...next, empty }
}
