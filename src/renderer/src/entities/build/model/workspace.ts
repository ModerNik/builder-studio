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

/** Files over this size are checked only when asked when dimensions are not yet known. */
export const AUTO_LINT_BYTES = 512 * 1024
/** Unpacked builds over this many cells are checked only when asked, even if gzipped small. */
export const AUTO_LINT_CELLS = 10_000_000

export function shouldAutoAnalyze(size: number, dims?: readonly number[] | null): boolean {
  if (dims && dims.length === 3) return dims[0] * dims[1] * dims[2] <= AUTO_LINT_CELLS
  return size < AUTO_LINT_BYTES
}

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

const SIDES: Record<string, string> = {
  n: 'north',
  e: 'east',
  s: 'south',
  w: 'west',
  ne: 'northeast',
  nw: 'northwest',
  se: 'southeast',
  sw: 'southwest'
}

/** What a render file shows, from the view the engine named it after: eye_s.png is "Eye (south)". */
export function renderLabel(path: string): string {
  const stem = path
    .split(/[\\/]/)
    .pop()!
    .replace(/\.\w+$/, '')
  if (stem === 'sheet') return 'All views'
  const words = stem
    // "Front (south)" is the flat elev_s; front_s has perspective
    .replace(/^front_(?=[nesw]$)/, 'facade_')
    .replace(/^elev_/, 'elevation_')
    .replace(/_([ns][ew]|[nesw])$/, (_, side) => ` (${SIDES[side]})`)
    .replaceAll('_', ' ')
  return CAMERA_LABELS[stem as ViewName] ?? words.charAt(0).toUpperCase() + words.slice(1)
}

/** Names for renders shown together: two of the same view, say an overview and a close-up, add their folder. */
export function renderLabels(paths: readonly string[]): string[] {
  const labels = paths.map(renderLabel)
  return labels.map((label, i) =>
    labels.indexOf(label) === labels.lastIndexOf(label)
      ? label
      : `${label} · ${paths[i].split(/[\\/]/).at(-2)}`
  )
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

// The only properties a material list needs: those that make one block cost several items.
const ITEM_COUNT =
  /^(?:type=double|(?:layers|candles|pickles|eggs|flower_amount|segment_amount)=[2-9])$/

/** Blocks by count; `states` lists only the variants that cost more than one item each. */
export function groupMaterials(
  states: [string, number][]
): [string, { n: number; states: [string, number][] }][] {
  const grouped = new Map<string, { n: number; states: [string, number][] }>()
  for (const [state, n] of states) {
    const [id, properties = ''] = short(state).split('[')
    const block = grouped.get(id) ?? { n: 0, states: [] }
    block.n += n
    const variant = properties
      .replace(/]$/, '')
      .split(',')
      .find((p) => ITEM_COUNT.test(p))
    if (variant) {
      const row = block.states.find(([v]) => v === variant)
      if (row) row[1] += n
      else block.states.push([variant, n])
    }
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
