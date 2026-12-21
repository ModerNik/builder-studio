import { toast } from 'sonner'
import {
  type BuildSummary,
  type LintRule,
  type LintRuleToggles,
  type LintWhere,
  type PartInfo
} from '@shared/api'
import { DEFAULT_LINT_RULES } from '@shared/constants'
import { studio } from '@/shared/api/studio'
import type { Cell } from '@/entities/viewer/ui/BuildViewer'
import type { ViewName } from '@/entities/viewer/model/look'
import { isLintRuleEnabled, short } from '@/shared/lib/format'
import { fetchImageBytes } from '@/shared/lib/image-clipboard'
import { errorMessage } from '@/shared/ui/feedback/errors'
export { errorMessage as errorText } from '@/shared/ui/feedback/errors'

/** Files over this size are checked and counted only when asked: the bridge reads the whole array. */
export const AUTO_LINT_BYTES = 512 * 1024

export type BuildVersion = {
  path: string
  mtime: number
  size: number
  sheet?: string
  parts?: boolean
  minecraftVersion?: string
  origin?: [number, number, number] // where the file's (0, 0, 0) sits in build coordinates
}

export const versionName = (path: string): string =>
  path
    .split('/')
    .pop()!
    .replace(/\.litematica?$/i, '')

export const partLabel = (name: string): string => (name === '-' ? 'Untagged' : name)

export const partSources = (p: PartInfo): string[] =>
  p.sources.map(([f, l, fn]) => `${f}:${l} in ${fn}()`)

export const partCenter = (p: PartInfo): Cell =>
  p.box[0].map((lo, i) => Math.round((lo + p.box[1][i]) / 2)) as Cell

/** Returns the center of the combined bounding box of one or more selected parts. */
export function selectedPartsCenter(parts: readonly PartInfo[]): Cell | null {
  if (!parts.length) return null
  if (parts.length === 1) return partCenter(parts[0])
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (const p of parts) {
    minX = Math.min(minX, p.box[0][0])
    minY = Math.min(minY, p.box[0][1])
    minZ = Math.min(minZ, p.box[0][2])
    maxX = Math.max(maxX, p.box[1][0])
    maxY = Math.max(maxY, p.box[1][1])
    maxZ = Math.max(maxZ, p.box[1][2])
  }
  return [
    Math.round((minX + maxX) / 2),
    Math.round((minY + maxY) / 2),
    Math.round((minZ + maxZ) / 2)
  ]
}

/** Resolves the newest available render image (version sheet, build sheet, or build preview). */
export function latestRenderOf(
  build: Pick<BuildSummary, 'sheet' | 'preview' | 'previewMtime' | 'mtime'> | undefined,
  version?: Pick<BuildVersion, 'sheet' | 'mtime'> | null
): { path: string; mtime: number } | null {
  if (version?.sheet) return { path: version.sheet, mtime: Math.round(version.mtime) }
  if (build?.sheet) return { path: build.sheet, mtime: Math.round(build.mtime) }
  if (build?.preview)
    return { path: build.preview, mtime: Math.round(build.previewMtime ?? build.mtime) }
  return null
}

export const sheetOf = (version: BuildVersion): string =>
  version.sheet ?? `${version.path.replace(/\.litematic$/, '')}_3d/sheet.png`

export const CAMERA_LABELS: Partial<Record<ViewName, string>> = {
  iso_se: 'Southeast',
  iso_ne: 'Northeast',
  iso_nw: 'Northwest',
  iso_sw: 'Southwest',
  top: 'Top',
  elev_s: 'Front (south)',
  elev_e: 'Right (east)',
  elev_n: 'Back (north)',
  elev_w: 'Left (west)',
  orbit: 'Free orbit',
  bottom: 'Bottom'
}

export const CHECK_LABELS: Record<string, string> = {
  floating: 'Floating blocks',
  unattached: 'Missing support',
  gravity: 'Blocks that will fall',
  halves: 'Incomplete doors or beds',
  fire: 'Fire risk',
  leaves: 'Leaves that may decay',
  invalid: 'Invalid block states',
  dark: 'Dark areas',
  see_through: 'See-through gaps',
  groove: 'Slab gaps',
  palette: 'Block types'
}
export const checkLabel = (key: string): string => CHECK_LABELS[key] ?? key.replaceAll('_', ' ')

export const CHECK_COLORS: Record<string, string> = {
  floating: '--cat-8',
  unattached: '--cat-2',
  gravity: '--cat-4',
  halves: '--cat-7',
  fire: '--danger-solid',
  leaves: '--cat-6',
  invalid: '--cat-5',
  dark: '--cat-1',
  see_through: '--cat-3',
  groove: '--warning-solid'
}

export const CHECK_DESCRIPTIONS: Record<LintRule, string> = {
  floating: 'Gravity-affected blocks not supported from below by a non-gravity block or anchor.',
  unattached:
    'Torches, lanterns, signs, carpets, rails and other blocks with nothing to attach to.',
  gravity: 'Sand, gravel, concrete powder and other gravity blocks over air.',
  halves: 'Door or bed halves missing their matching half.',
  fire: 'Flammable blocks near lava or fire.',
  leaves: 'Non-persistent leaves that can decay in game.',
  invalid: 'Blocks or block-state properties unavailable in the target Minecraft version.',
  dark: 'Covered spawnable cells at block light 0. Turning this off also speeds up checks.',
  see_through: 'Stair or slab notches that leave an open gap through a wall.',
  groove: 'Half-block grooves where a slab or stair meets a full block.'
}

export function groupMaterials(
  states: [string, number][]
): [string, { n: number; states: [string, number][] }][] {
  const grouped = new Map<string, { n: number; states: [string, number][] }>()
  for (const [state, n] of states) {
    const [id, properties = ''] = short(state).split('[')
    const block = grouped.get(id) ?? { n: 0, states: [] }
    block.n += n
    if (properties) block.states.push([properties.replace(/]$/, '').replaceAll(',', ', '), n])
    grouped.set(id, block)
  }
  return [...grouped].sort((a, b) => b[1].n - a[1].n)
}

/**
 * The checks to locate: generation checks run before hidden blocks are removed, so a check is placed in
 * 3D only where the saved file found the same count as the job did.
 */
export function locatableChecks(
  where: Record<string, LintWhere>,
  counts: Record<string, number>,
  jobCounts?: Record<string, number>,
  rules: Partial<LintRuleToggles> = DEFAULT_LINT_RULES
): [string, LintWhere][] {
  return Object.entries(where).filter(
    ([k]) =>
      isLintRuleEnabled(k, rules) &&
      (!jobCounts || (jobCounts[k] > 0 && counts[k] === jobCounts[k]))
  )
}

export const shiftedChecks = (
  counts: Record<string, number>,
  jobCounts?: Record<string, number>,
  rules: Partial<LintRuleToggles> = DEFAULT_LINT_RULES
): string[] =>
  Object.entries(jobCounts ?? {})
    .filter(([k, n]) => isLintRuleEnabled(k, rules) && n > 0 && counts[k] !== n)
    .map(([k]) => k)

export async function copyImageToClipboard(src: string, successMessage: string): Promise<void> {
  try {
    const bytes = await fetchImageBytes(src)
    await studio.render.copyImage(bytes)
    toast.success(successMessage)
  } catch (e) {
    toast.error(errorMessage(e))
  }
}
