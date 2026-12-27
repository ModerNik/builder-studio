import { z } from 'zod'
import type { PartInfo } from '@shared/api'
import { readStored, writeStored } from '@/shared/lib/layout'

export interface Subregion {
  name: string
  blocks: number
  parts: PartInfo[]
}

/** How a build's exports are split. `moved` holds only the parts the user regrouped: {part: subregion}. */
const SplitSchema = z.object({ on: z.boolean(), moved: z.record(z.string(), z.string()) })
export type Split = z.infer<typeof SplitSchema>

const key = (build: string): string => `export:subregions:${build}`

export function readSplit(build: string): Split {
  const stored = SplitSchema.safeParse(readStored<unknown>(key(build), null))
  return stored.success ? stored.data : { on: false, moved: {} }
}

export const writeSplit = (build: string, split: Split): void => writeStored(key(build), split)

export function subregionsOf(parts: PartInfo[], moved: Split['moved']): Subregion[] {
  const groups = new Map<string, Subregion>()
  for (const part of parts) {
    const name = moved[part.name] ?? part.group ?? part.name
    const group = groups.get(name) ?? { name, blocks: 0, parts: [] }
    group.blocks += part.blocks
    group.parts.push(part)
    groups.set(name, group)
  }
  return [...groups.values()]
}

/** `moved` after putting `names` in subregion `to`; a part back in its automatic group is no longer moved. */
export function moveParts(
  parts: PartInfo[],
  moved: Split['moved'],
  names: string[],
  to: string
): Split['moved'] {
  const next = { ...moved }
  for (const part of parts) {
    if (!names.includes(part.name)) continue
    if (part.group === to) delete next[part.name]
    else next[part.name] = to
  }
  return next
}
