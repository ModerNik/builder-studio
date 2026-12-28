import { z } from 'zod'
import { create } from 'zustand'
import { WorldDimensionSchema } from '@shared/api'
import { readStored, writeStored } from '@/shared/lib/layout'

const Box2DSchema = z.tuple([z.int32(), z.int32(), z.int32(), z.int32()])
const Vec3Schema = z.tuple([z.int32(), z.int32(), z.int32()])

export const SiteStoredStateSchema = z.object({
  version: z.literal(1),
  world: z.string().min(1),
  dimension: WorldDimensionSchema.nullable().default(null),
  mode: z.enum(['area', 'build']).nullable().default(null),
  versionPath: z.string().nullable().default(null),
  cameraMode: z.enum(['3d', 'iso', 'top']).default('3d'),
  lighting: z.enum(['sun', 'game']).default('sun'),
  netherRoof: z.boolean().default(false),
  areaBox: Box2DSchema.nullable().default(null),
  origin: Vec3Schema.nullable().default(null),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
  margin: z.int32().min(0).default(48),
  clipY: z.int32().min(0).nullable().default(null),
  locked: z.boolean().default(false)
})

export type SiteStoredState = z.infer<typeof SiteStoredStateSchema>

export const siteStateStorageKey = (build: string): string => `site:state:${build}`
export const legacySiteWorldKey = (build: string): string => `site:world:${build}`

export function readSiteState(build: string): SiteStoredState | null {
  const raw = readStored<unknown>(siteStateStorageKey(build), null)
  if (raw === null) return null
  const parsed = SiteStoredStateSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

function removeStored(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    // ignore private/full storage errors
  }
}

export function writeSiteState(build: string, state: SiteStoredState): void {
  writeStored(siteStateStorageKey(build), state)
  removeStored(legacySiteWorldKey(build))
}

/** How often each build's state was reset; an open Location screen starts over when it changes. */
export const useSiteResets = create<Record<string, number>>(() => ({}))
export const siteResets = (build: string): number => useSiteResets.getState()[build] ?? 0

/** Forget the screen's own state, so data/site.json counts again. */
export function resetSiteState(build: string): void {
  removeStored(siteStateStorageKey(build))
  removeStored(legacySiteWorldKey(build))
  useSiteResets.setState({ [build]: siteResets(build) + 1 })
}
