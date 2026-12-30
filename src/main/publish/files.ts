import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { readFile, rm } from 'fs/promises'
import { isAbsolute, join, relative } from 'path'
import type { Job, Settings } from '@shared/api'
import type { ExportFormat } from '@shared/minecraft'
import { JobService } from '../engine/jobs'
import { under } from '../workspace/paths'

/** Exports a saved version and returns the file; nothing stays on the disk. It has its own job list, so the
 *  Export page and the activity center never show it as an export of the user's. */
export async function exportVersion(
  build: string,
  version: string,
  format: ExportFormat,
  settings: Settings,
  signal: AbortSignal
): Promise<Uint8Array<ArrayBuffer>> {
  signal.throwIfAborted()
  const ended = Promise.withResolvers<void>()
  const jobs = new JobService((u) => u.kind === 'end' && ended.resolve())
  const id = jobs.run(
    { part: 'full', build, ship: true, version, format, noRender: true },
    settings
  )
  const job = jobs.list()[0]
  const stop = (): void => jobs.cancel(id)
  signal.addEventListener('abort', stop)
  try {
    await ended.promise
    signal.throwIfAborted()
    return new Uint8Array(await readFile(stagedFile(job, settings.workspace)))
  } finally {
    signal.removeEventListener('abort', stop)
    if (job.staging) await rm(job.staging, { recursive: true, force: true }).catch(() => {})
  }
}

function stagedFile(job: Job, workspace: string): string {
  const copied = job.events.find((e) => e.event === 'copied')
  if (job.state !== 'done' || copied?.event !== 'copied') {
    const reason = job.log.findLast((line) => line.trim())
    throw new Error(`The schematic couldn’t be exported${reason ? `: ${reason.trim()}` : '.'}`)
  }
  const file = isAbsolute(copied.path) ? copied.path : join(workspace, copied.path)
  if (!under(job.staging!, relative(job.staging!, file)))
    throw new Error('The schematic couldn’t be exported: the engine wrote it to another folder.')
  return file
}

/** A picture's id on the website comes from its content, so a repeated upload never adds a second copy and an
 *  update skips the pictures that are already there. Written as a UUID, which is what the site takes. */
export function pictureKey(data: Uint8Array): string {
  const hex = createHash('sha256').update(data).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** The engine's colour of every block, for the material list on the website: it must not host Minecraft's textures. */
export function blockColors(resources: string): Record<string, string> {
  const { colors } = JSON.parse(
    readFileSync(join(resources, 'lib/mcb/data/block_colors.json'), 'utf8')
  ) as { colors: Record<string, [number, number, number]> }
  const hex = (v: number): string =>
    Math.round(Math.min(1, Math.max(0, v)) * 255)
      .toString(16)
      .padStart(2, '0')
  return Object.fromEntries(
    Object.entries(colors).map(([id, rgb]) => [
      id.replace(/^minecraft:/, ''),
      `#${rgb.map(hex).join('')}`
    ])
  )
}
