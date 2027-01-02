import { existsSync, readFileSync, rmSync, watch, type FSWatcher, type Stats } from 'fs'
import { mkdir, readdir, readFile, rename, stat } from 'fs/promises'
import { dirname, isAbsolute, join, posix, relative, sep } from 'path'
import { setTimeout as sleep } from 'timers/promises'
import {
  ProjectMetaSchema,
  ProjectNameSchema,
  VERSION_PATH,
  type BuildChange,
  type BuildChangeArea,
  type BuildChangeEventKind,
  type BuildsChangedEvent,
  type BuildSummary,
  type Round
} from '@shared/api'
import { normalizeProjectName } from '@shared/project-name'
import { DEFAULT_MINECRAFT_VERSION, isMinecraftVersion } from '@shared/minecraft'
import { readRecord } from '../publish/record'
import { isMissing, toolPath, under, writeAtomic } from './paths'

const PROJECT_META_FILE = 'project.json'
/** The engine's views of a whole version, best Gallery preview first. Agents choose which ones a build renders. */
const PREVIEW_VIEWS = [
  /^iso_se\.png$/i,
  /^iso_sw\.png$/i,
  /^iso_ne\.png$/i,
  /^iso_nw\.png$/i,
  /^iso_.*\.png$/i,
  /^oblique_.*\.png$/i,
  /^front_.*\.png$/i,
  /^eye_.*\.png$/i,
  /^elev_.*\.png$/i,
  /^top\.png$/i
]

export function readProjectDisplayName(repo: string, name: string): string {
  try {
    const file = toolPath(repo, posix.join('builds', name, PROJECT_META_FILE))
    const parsed = ProjectMetaSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
    if (parsed.success) return parsed.data.name
  } catch {
    // missing or malformed metadata falls back to the folder name
  }
  return name
}

export function writeProjectDisplayName(repo: string, name: string, displayName: string): string {
  const clean = ProjectNameSchema.parse(displayName)
  buildDir(repo, name)
  const file = toolPath(repo, posix.join('builds', name, PROJECT_META_FILE))
  writeAtomic(file, JSON.stringify({ name: clean }, null, 2) + '\n')
  return clean
}

const mainFile = (name: string): string => `builds/${name}/out/main.json`

/** The version the user set as main, or undefined while it is the newest one or the file is gone. */
export function readMainVersion(repo: string, name: string): string | undefined {
  try {
    const stem = JSON.parse(readFileSync(toolPath(repo, mainFile(name)), 'utf8'))?.version
    const path = `builds/${name}/out/${stem}.litematic`
    return VERSION_PATH.test(path) && existsSync(toolPath(repo, path)) ? path : undefined
  } catch {
    return undefined
  }
}

export function setMainVersion(repo: string, name: string, path: string | null): void {
  buildDir(repo, name)
  const file = toolPath(repo, mainFile(name))
  if (path === null) return rmSync(file, { force: true })
  const m = VERSION_PATH.exec(path)
  if (m?.[1] !== name || !existsSync(toolPath(repo, path))) throw new Error(`no version ${path}`)
  writeAtomic(file, JSON.stringify({ version: m[2] }) + '\n')
}

function readMinecraftVersion(path: string): string {
  let content: string
  try {
    content = readFileSync(path, 'utf8')
  } catch (error) {
    if (isMissing(error)) return DEFAULT_MINECRAFT_VERSION
    throw error
  }
  return minecraftVersionOf(content)
}

function minecraftVersionOf(content: string): string {
  const value = JSON.parse(content)?.minecraftVersion
  if (typeof value !== 'string' || !isMinecraftVersion(value))
    throw new Error('This project or draft uses an unsupported Minecraft version')
  return value
}

export function projectMinecraftVersion(repo: string, name: string): string {
  buildDir(repo, name)
  return readMinecraftVersion(toolPath(repo, `builds/${name}/minecraft.json`))
}

export function draftMinecraftVersion(repo: string, path: string): string {
  if (!path.endsWith('.litematic')) return DEFAULT_MINECRAFT_VERSION
  return readMinecraftVersion(toolPath(repo, path.replace(/\.litematic$/, '.minecraft.json')))
}

function originOf(content: string): [number, number, number] | undefined {
  try {
    const origin = JSON.parse(content)?.origin
    return Array.isArray(origin) && origin.length === 3 && origin.every(Number.isInteger)
      ? (origin as [number, number, number])
      : undefined
  } catch {
    return undefined
  }
}

export function parseDesign(md: string): { status: string[]; rounds: Round[]; shipped: string[] } {
  const status: string[] = []
  const rounds: Round[] = []
  const shipped: string[] = []
  let inStatus = false
  for (const line of md.split(/\r?\n/)) {
    if (/^##\s/.test(line)) inStatus = /^##\s+Status\b/i.test(line)
    else if (inStatus && line.trim()) {
      if (/^\s*[-*]\s/.test(line)) status.push(line.replace(/^\s*[-*]\s+/, ''))
      else if (status.length) status[status.length - 1] += ' ' + line.trim() // wrapped bullet
    }
    const r = /^###\s+Round\s+(\d+)\s*[:.\-–—]?\s*(.*)$/i.exec(line)
    if (r) rounds.push({ n: Number(r[1]), title: r[2].trim() })
    const s = /^###\s+Shipped\s+(.+?)(?:\s+\(\d{4}-\d{2}-\d{2}\))?\s*$/.exec(line)
    if (s) shipped.push(s[1].trim())
  }
  return { status, rounds, shipped }
}

async function dirs(p: string): Promise<string[]> {
  const entries = await readdir(p, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== '__pycache__')
    .map((e) => e.name)
}

/** One unreadable or newer version file must not hide every project; running it still fails in projectSettings. */
function listedVersion(read: () => string): string | undefined {
  try {
    return read()
  } catch {
    return undefined
  }
}

async function findVersionRender(
  out: string,
  rel: (...p: string[]) => string,
  renders: Set<string>,
  stem: string
): Promise<{ path: string; mtime: number } | undefined> {
  for (const dir of [`${stem}_3d`, `${stem}_ctx`]) {
    if (!renders.has(dir)) continue
    const entries = await readdir(join(out, dir), { withFileTypes: true }).catch(() => [])
    const names = entries
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .sort()
    for (const view of PREVIEW_VIEWS) {
      const file = names.find((n) => view.test(n))
      const s = file && (await stat(join(out, dir, file)).catch(() => null))
      if (s) return { path: rel('out', dir, file), mtime: s.mtimeMs }
    }
  }
  return undefined
}

async function summary(repo: string, name: string): Promise<BuildSummary> {
  const dir = join(repo, 'builds', name)
  const displayName = readProjectDisplayName(repo, name)
  const minecraftVersion = listedVersion(() => projectMinecraftVersion(repo, name))
  const design = await readFile(join(dir, 'DESIGN.md'), 'utf8').catch(() => '')
  const out = join(dir, 'out')
  const rel = (...p: string[]): string => posix.join('builds', name, ...p)
  const files = await readdir(out, { withFileTypes: true }).catch(() => [])
  const versions: BuildSummary['versions'] = []
  let sheet: { path: string; mtime: number } | undefined
  // one link check for out/; a sidecar is read only when readdir lists it as a plain file (never a link)
  const outInside = listedVersion(() => toolPath(repo, rel('out'))) !== undefined
  const plain = new Set(files.filter((f) => f.isFile()).map((f) => f.name))
  await Promise.all(
    files.map(async (f) => {
      if (f.isFile() && f.name.endsWith('.litematic')) {
        const sidecar = f.name.replace(/\.litematic$/, '.minecraft.json')
        const [s, meta] = await Promise.all([
          stat(join(out, f.name)),
          outInside && plain.has(sidecar)
            ? readFile(join(out, sidecar), 'utf8').catch(() => undefined)
            : null
        ])
        versions.push({
          path: rel('out', f.name),
          mtime: s.mtimeMs,
          size: s.size,
          minecraftVersion: !outInside
            ? undefined
            : meta === null
              ? DEFAULT_MINECRAFT_VERSION
              : listedVersion(() => minecraftVersionOf(meta ?? '')),
          origin: meta ? originOf(meta) : undefined
        })
      } else if (f.isDirectory() && !f.name.startsWith('.')) {
        const s = await stat(join(out, f.name, 'sheet.png')).catch(() => null)
        if (s && (!sheet || s.mtimeMs > sheet.mtime))
          sheet = { path: rel('out', f.name, 'sheet.png'), mtime: s.mtimeMs }
      }
    })
  )
  const renders = new Set(files.filter((f) => f.isDirectory()).map((f) => f.name))
  for (const v of versions) {
    const stem = posix.basename(v.path, '.litematic')
    if (plain.has(`${stem}.parts.npz`)) v.parts = true
    const dir = [`${stem}_3d`, `${stem}_ctx`].find(
      (d) => renders.has(d) && existsSync(join(out, d, 'sheet.png'))
    )
    if (dir) v.sheet = rel('out', dir, 'sheet.png')
  }
  versions.sort((a, b) => b.mtime - a.mtime)
  const mainVersion = readMainVersion(repo, name)
  const parsed = parseDesign(design)
  const previewCandidates = [
    ...(mainVersion ? [posix.basename(mainVersion, '.litematic')] : []),
    ...[...parsed.shipped].reverse(),
    ...versions.map((v) => posix.basename(v.path, '.litematic')),
    posix.basename(name),
    'full'
  ]
  const seen = new Set<string>()
  let preview: { path: string; mtime: number } | undefined
  // Custom Render Studio thumbnails (preview.png) take priority over the engine's renders
  for (const dir of renders) {
    if (!dir.endsWith('_3d') && !dir.endsWith('_ctx')) continue
    const s = await stat(join(out, dir, 'preview.png')).catch(() => null)
    if (s?.isFile() && (!preview || s.mtimeMs > preview.mtime))
      preview = { path: rel('out', dir, 'preview.png'), mtime: s.mtimeMs }
  }
  if (!preview) {
    for (const stem of previewCandidates) {
      if (!stem || seen.has(stem)) continue
      seen.add(stem)
      preview = await findVersionRender(out, rel, renders, stem)
      if (preview) break
    }
  }
  const published = readRecord(repo, name).site
  const mtime = Math.max(0, versions[0]?.mtime ?? 0, sheet?.mtime ?? 0, preview?.mtime ?? 0)
  return {
    name,
    displayName,
    minecraftVersion,
    ...parsed,
    preview: preview?.path,
    previewMtime: preview?.mtime,
    sheet: sheet?.path,
    versions,
    mainVersion,
    ...(published && { published: published.url ?? '' }),
    mtime
  }
}

export function compareBuildSummaries(a: BuildSummary, b: BuildSummary): number {
  return b.mtime - a.mtime || a.name.localeCompare(b.name)
}

function isBuildRoot(repo: string, name: string): boolean {
  const dir = join(repo, 'builds', name)
  return ['build.py', 'DESIGN.md'].some((f) => existsSync(join(dir, f)))
}

async function listBuildNames(repo: string): Promise<string[]> {
  if (!repo) return []
  const root = join(repo, 'builds')
  const names: string[] = []
  for (const d of await dirs(root)) {
    if (d === ARCHIVE) continue
    if (d.startsWith('_')) names.push(...(await dirs(join(root, d))).map((s) => `${d}/${s}`))
    else names.push(d)
  }
  return names.filter((n) => isValidBuildName(n) && isBuildRoot(repo, n))
}

export async function readBuildSummary(
  repo: string,
  name: string,
  onSummaryRead?: (build: string) => void
): Promise<BuildSummary | null> {
  if (!repo || !isValidBuildName(name)) return null
  const dir = under(repo, posix.join('builds', name))
  if (!dir || !existsSync(dir) || !isBuildRoot(repo, name)) return null
  onSummaryRead?.(name)
  return summary(repo, name)
}

export async function listBuilds(repo: string): Promise<BuildSummary[]> {
  const real = await listBuildNames(repo)
  return (await Promise.all(real.map((n) => summary(repo, n)))).sort(compareBuildSummaries)
}

const ARCHIVE = '_archive'
const BUILD_SEG_RE = /^[\w.-]+$/
const IGNORED_SEGMENTS = new Set(['__pycache__', '.cache', '.diff', '.parts', 'node_modules'])
export const ALL_BUILD_AREAS: readonly BuildChangeArea[] = [
  'summary',
  'design',
  'review',
  'refs',
  'out',
  'site'
]

function isSafeSegment(seg: string): boolean {
  return BUILD_SEG_RE.test(seg) && seg !== '.' && seg !== '..'
}

/** Valid build id (`castle`, `_examples/showcase`), rejecting `.`/`..` segments and `_archive`. */
export function isValidBuildName(name: string): boolean {
  const parts = name.split('/')
  if (parts.length === 1) return isSafeSegment(parts[0]) && parts[0] !== ARCHIVE
  if (parts.length === 2) {
    const [group, leaf] = parts
    return group.startsWith('_') && group !== ARCHIVE && isSafeSegment(group) && isSafeSegment(leaf)
  }
  return false
}

/** Sends a file or folder to the Recycle Bin (Electron's shell.trashItem; injected so tests can run in node). */
export type Trash = (path: string) => Promise<void>

export function buildDir(repo: string, name: string): string {
  const dir = isValidBuildName(name) ? under(repo, posix.join('builds', name)) : null
  if (!dir || !existsSync(dir)) throw new Error(`no build ${name}`)
  return dir
}

export async function deleteVersion(repo: string, path: string, trash: Trash): Promise<void> {
  const m = VERSION_PATH.exec(path)
  const file = m && under(repo, path)
  if (!file || !existsSync(file)) throw new Error(`no version ${path}`)
  const wasMain = readMainVersion(repo, m[1]) === path
  await trash(file)
  if (wasMain) setMainVersion(repo, m[1], null)
  const beside = [
    `${m[2]}_3d`,
    `${m[2]}_ctx`,
    `${m[2]}_pictures`,
    `${m[2]}.parts.npz`,
    `${m[2]}.minecraft.json`,
    `.parts/${m[2]}`
  ]
  for (const p of beside.map((s) => join(dirname(file), s))) if (existsSync(p)) await trash(p)
}

export async function renameBuild(repo: string, name: string, to: string): Promise<string> {
  const clean = ProjectNameSchema.parse(to)
  buildDir(repo, name)
  const existing = await listBuildNames(repo)
  const target = normalizeProjectName(clean)
  if (
    existing.some(
      (b) => b !== name && normalizeProjectName(readProjectDisplayName(repo, b)) === target
    )
  )
    throw new Error(`${clean} already exists`)
  writeProjectDisplayName(repo, name, clean)
  return name
}

/** Keeps the sources: the build to builds/_archive/<name>, its out/ (drafts and renders) to the Recycle Bin.
 *  When either step fails, the build stays where it was. */
export async function archiveBuild(repo: string, name: string, trash: Trash): Promise<string> {
  const dir = buildDir(repo, name)
  let target = join(repo, 'builds', ARCHIVE, posix.basename(name))
  if (existsSync(target)) target += '_' + new Date().toISOString().slice(0, 19).replace(/\D/g, '')
  await mkdir(dirname(target), { recursive: true })
  // first the move: Windows refuses it while a file in the build is open, such as an attachment being copied
  await rename(dir, target)
  const out = join(target, 'out')
  try {
    if (existsSync(out)) await trash(out)
  } catch (e) {
    await rename(target, dir)
    throw e
  }
  return target
}

export async function outSize(repo: string, name: string): Promise<number> {
  const walk = async (p: string): Promise<number> => {
    const entries = await readdir(p, { withFileTypes: true }).catch(() => [])
    const sizes = await Promise.all(
      entries.map((e) =>
        e.isDirectory()
          ? walk(join(p, e.name))
          : stat(join(p, e.name)).then(
              (s) => s.size,
              () => 0
            )
      )
    )
    return sizes.reduce((a, b) => a + b, 0)
  }
  return walk(join(buildDir(repo, name), 'out'))
}

export interface RawWatchEvent {
  event: BuildChangeEventKind
  path: string
}

export type ClassifiedWorkspaceChange =
  | { kind: 'ignore' }
  | { kind: 'ambiguous' }
  | { kind: 'build'; build: string; areas: BuildChangeArea[]; event: BuildChangeEventKind }

const DEFAULT_MAX_DELTA_BUILDS = 32
const DEFAULT_DEBOUNCE_MS = 300
const DEFAULT_STABILITY_MS = 400
const DEFAULT_RECOVERY_DELAY_MS = 1000
const WATCH_SEGMENTS = 5 // <group>/<name>/out/<stem>_3d/sheet.png

/** Classifies a watched path under `builds/` into an ignored event, a specific build & area, or an ambiguous full refresh. */
export function classifyWorkspacePath(
  buildsRoot: string,
  event: BuildChangeEventKind,
  filePath: string
): ClassifiedWorkspaceChange {
  const rel = relative(buildsRoot, filePath).replace(/\\/g, '/')
  if (rel === '' || rel === '.') return { kind: 'ambiguous' }
  if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return { kind: 'ignore' }
  const parts = rel.split('/').filter(Boolean)
  if (parts.length === 0) return { kind: 'ambiguous' }
  if (parts.some((seg) => IGNORED_SEGMENTS.has(seg))) return { kind: 'ignore' }
  if (parts[0] === ARCHIVE || parts[0].startsWith('.')) return { kind: 'ignore' }

  const isDirEvent = event === 'addDir' || event === 'unlinkDir'
  let build: string
  let sub: string[]
  if (parts[0].startsWith('_')) {
    if (parts.length === 1) return isDirEvent ? { kind: 'ambiguous' } : { kind: 'ignore' }
    if (parts[1].startsWith('.')) return { kind: 'ignore' }
    build = `${parts[0]}/${parts[1]}`
    if (!isValidBuildName(build)) return { kind: 'ignore' }
    if (parts.length === 2) {
      return isDirEvent
        ? { kind: 'build', build, areas: [...ALL_BUILD_AREAS], event }
        : { kind: 'ignore' }
    }
    sub = parts.slice(2)
  } else {
    build = parts[0]
    if (!isValidBuildName(build)) return { kind: 'ignore' }
    if (parts.length === 1) {
      return isDirEvent
        ? { kind: 'build', build, areas: [...ALL_BUILD_AREAS], event }
        : { kind: 'ignore' }
    }
    sub = parts.slice(1)
  }

  const top = sub[0]
  if (top === 'DESIGN.md') return { kind: 'build', build, areas: ['summary', 'design'], event }
  if (top === 'build.py' || top === PROJECT_META_FILE || top === 'minecraft.json')
    return { kind: 'build', build, areas: ['summary'], event }
  if (top === 'out') return { kind: 'build', build, areas: ['summary', 'out'], event }
  if (top === 'review') return { kind: 'build', build, areas: ['review'], event }
  if (top === 'refs') return { kind: 'build', build, areas: ['refs'], event }
  if (top === 'data' && (sub.length === 1 || sub[1] === 'site.json'))
    return { kind: 'build', build, areas: ['site'], event }
  return { kind: 'ignore' }
}

export type CoalescedWorkspaceBatch =
  | { kind: 'empty' }
  | { kind: 'full'; reason: 'ambiguous' }
  | {
      kind: 'delta'
      entries: Map<string, { areas: Set<BuildChangeArea>; events: Set<BuildChangeEventKind> }>
    }

/** Coalesces a burst of raw filesystem events by build id, falling back to full refresh on ambiguity or burst overflow. */
export function coalesceWorkspaceEvents(
  buildsRoot: string,
  rawEvents: readonly RawWatchEvent[],
  maxDeltaBuilds = DEFAULT_MAX_DELTA_BUILDS
): CoalescedWorkspaceBatch {
  const entries = new Map<
    string,
    { areas: Set<BuildChangeArea>; events: Set<BuildChangeEventKind> }
  >()
  for (const raw of rawEvents) {
    const classified = classifyWorkspacePath(buildsRoot, raw.event, raw.path)
    if (classified.kind === 'ignore') continue
    if (classified.kind === 'ambiguous') return { kind: 'full', reason: 'ambiguous' }
    let entry = entries.get(classified.build)
    if (!entry) {
      entry = { areas: new Set(), events: new Set() }
      entries.set(classified.build, entry)
      if (entries.size > maxDeltaBuilds) return { kind: 'full', reason: 'ambiguous' }
    }
    for (const area of classified.areas) entry.areas.add(area)
    entry.events.add(classified.event)
  }
  return entries.size === 0 ? { kind: 'empty' } : { kind: 'delta', entries }
}

/** Resolves a burst of raw filesystem events into a typed `BuildsChangedEvent`, reading summaries only for affected builds. */
export async function resolveWorkspaceChanges(
  repo: string,
  rawEvents: readonly RawWatchEvent[],
  options: { maxDeltaBuilds?: number; onSummaryRead?: (build: string) => void } = {}
): Promise<BuildsChangedEvent | null> {
  if (!repo || rawEvents.length === 0) return null
  const batch = coalesceWorkspaceEvents(
    join(repo, 'builds'),
    rawEvents,
    options.maxDeltaBuilds ?? DEFAULT_MAX_DELTA_BUILDS
  )
  if (batch.kind === 'empty') return null
  if (batch.kind === 'full') return batch
  const changes: BuildChange[] = await Promise.all(
    [...batch.entries.entries()].map(async ([build, entry]) => {
      const areas = [...entry.areas]
      const events = [...entry.events]
      if (entry.areas.has('summary') || entry.areas.has('out')) {
        const s = await readBuildSummary(repo, build, options.onSummaryRead)
        return { build, summary: s, areas, events }
      }
      return { build, areas, events }
    })
  )
  return { kind: 'delta', changes }
}

/** Builds an immediate typed delta event for a single IPC-mutated build (reading at most one summary). */
export async function createBuildDeltaEvent(
  repo: string,
  build: string,
  areas: readonly BuildChangeArea[],
  event: BuildChangeEventKind = 'ipc',
  onSummaryRead?: (build: string) => void
): Promise<BuildsChangedEvent> {
  const uniqueAreas = [...new Set(areas)]
  const needsSummary = uniqueAreas.includes('summary') || uniqueAreas.includes('out')
  const s = needsSummary ? await readBuildSummary(repo, build, onSummaryRead) : undefined
  return {
    kind: 'delta',
    changes: [
      {
        build,
        ...(needsSummary ? { summary: s } : {}),
        areas: uniqueAreas,
        events: [event]
      }
    ]
  }
}

export interface ProjectServiceOptions {
  debounceMs?: number
  maxDeltaBuilds?: number
  stabilityThresholdMs?: number
  recoveryDelayMs?: number
  onSummaryRead?: (build: string) => void
}

export class ProjectService {
  private watcher: FSWatcher | null = null
  private timer: NodeJS.Timeout | undefined
  private recoveryTimer: NodeJS.Timeout | undefined
  private epoch = 0
  private repo = ''
  private pending: RawWatchEvent[] = []
  private settling = new Set<string>()
  private seen = new Map<string, string>()
  private flushChain: Promise<void> = Promise.resolve()

  constructor(
    private changed: (event: BuildsChangedEvent) => void,
    private options: ProjectServiceOptions = {}
  ) {}

  async watch(repo: string): Promise<void> {
    const epoch = ++this.epoch
    this.repo = repo
    this.clearPending()
    this.closeWatcher()
    const root = join(repo, 'builds')
    if (!repo || !existsSync(root)) return
    try {
      // one OS handle for the whole tree: a handle per file blocks the main process for seconds at startup
      this.watcher = watch(root, { recursive: true }, (type, file) => {
        if (epoch !== this.epoch) return
        // no name: Windows dropped events in a burst, so only a full refresh is right
        if (!file) this.record('change', root)
        else void this.observe(epoch, root, type, file)
      })
    } catch {
      this.handleWatcherError(epoch, repo)
      return
    }
    this.watcher.on('error', () => this.handleWatcherError(epoch, repo))
  }

  /** Records what happened to a path once its file stopped growing, so a half-written version is never loaded. */
  private async observe(epoch: number, root: string, type: string, file: string): Promise<void> {
    const path = join(root, file)
    if (file.split(sep).length > WATCH_SEGMENTS || this.settling.has(path)) return
    if (classifyWorkspacePath(root, 'addDir', path).kind === 'ignore') return
    const read = (): Promise<Stats | null> => stat(path).catch(() => null)
    const stampOf = (s: Stats | null): string => (s ? `${s.size}:${s.mtimeMs}` : '')
    let before: Stats | null
    this.settling.add(path)
    let now = await read()
    if (now?.isDirectory()) {
      this.settling.delete(path)
      // a folder also reports a change whenever its content does; that content has its own event
      if (type === 'rename' && epoch === this.epoch) this.record('addDir', path)
      return
    }
    do {
      before = now
      this.settling.add(path)
      if (before) await sleep(this.options.stabilityThresholdMs ?? DEFAULT_STABILITY_MS)
      this.settling.delete(path) // before the read: a later write starts its own wait
      if (epoch !== this.epoch) return
      now = await read()
    } while (stampOf(now) !== stampOf(before))
    if (epoch !== this.epoch) return
    if (!now) {
      this.seen.delete(path)
      this.record('unlinkDir', path) // a removed path no longer tells whether it was a folder
      return
    }
    // Windows also reports reads (last-access time): without this, reading a summary would trigger the next read
    if (this.seen.get(path) === stampOf(now)) return
    this.seen.set(path, stampOf(now))
    this.record(type === 'rename' ? 'add' : 'change', path)
  }

  /** Records a raw watcher event into the current debounce window (exposed for deterministic tests). */
  record(event: BuildChangeEventKind, filePath: string): void {
    if (!this.repo) return
    const classified = classifyWorkspacePath(join(this.repo, 'builds'), event, filePath)
    if (classified.kind === 'ignore') return
    this.pending.push({ event, path: filePath })
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flush()
    }, this.options.debounceMs ?? DEFAULT_DEBOUNCE_MS)
  }

  /** Resolves and emits any queued changes in serialized order. */
  flush(): Promise<void> {
    const run = this.flushChain.then(() => this.flushNow())
    this.flushChain = run.catch(() => {})
    return run
  }

  private async flushNow(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    const epoch = this.epoch
    const repo = this.repo
    if (!repo || this.pending.length === 0) return
    const batch = this.pending
    this.pending = []
    const resolvedEvent = await resolveWorkspaceChanges(repo, batch, {
      maxDeltaBuilds: this.options.maxDeltaBuilds,
      onSummaryRead: this.options.onSummaryRead
    })
    if (epoch !== this.epoch || !resolvedEvent) return
    this.changed(resolvedEvent)
  }

  /** Emits an immediate delta for an IPC-mutated build without waiting for the filesystem debounce. */
  async notifyBuild(repo: string, build: string, areas: readonly BuildChangeArea[]): Promise<void> {
    if (!repo) return
    const epoch = this.epoch
    const event = await createBuildDeltaEvent(repo, build, areas, 'ipc', this.options.onSummaryRead)
    if (this.repo && repo !== this.repo) return
    if (epoch !== this.epoch) return
    this.changed(event)
  }

  /** Recovers from a watcher error by emitting full reconciliation and re-establishing the watcher. */
  handleWatcherError(epoch = this.epoch, repo = this.repo): void {
    if (epoch !== this.epoch || !repo || this.recoveryTimer) return
    this.clearPending()
    this.closeWatcher()
    this.changed({ kind: 'full', reason: 'watcher-recovery' })
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = undefined
      if (epoch !== this.epoch || this.repo !== repo) return
      void this.watch(repo).then(() => {
        if (this.repo === repo && this.watcher) {
          this.changed({ kind: 'full', reason: 'watcher-recovery' })
        }
      })
    }, this.options.recoveryDelayMs ?? DEFAULT_RECOVERY_DELAY_MS)
  }

  private clearPending(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    clearTimeout(this.recoveryTimer)
    this.recoveryTimer = undefined
    this.pending = []
    this.settling.clear()
    this.seen.clear()
  }

  private closeWatcher(): void {
    this.watcher?.close()
    this.watcher = null
  }

  async dispose(): Promise<void> {
    this.epoch++
    this.clearPending()
    this.closeWatcher()
  }
}
