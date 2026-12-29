import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { Job, JobSpec } from '@shared/api'
import {
  DEFAULT_MINECRAFT_VERSION,
  defaultExportFormat,
  EXPORT_FORMAT_INFO,
  supportedExportFormats,
  type ExportFormat
} from '@shared/minecraft'
import { queryClient, studio } from '@/shared/api/studio'
import { lastOf, useJobs } from '@/entities/job/model/jobs'
import { useBuild } from '@/entities/build/model/builds'
import { useAvailability } from '@/entities/availability/model/availability'
import { useMinecraftPack, useSettings } from '@/entities/settings/model/settings'
import { stem } from '@/entities/review/model/review'
import { errorText } from '@/entities/build/model/workspace'
import { exportResultsRows, waitForJob } from './ship'
import { exportedMoves, readSplit, unassignedCount, writeSplit, type Split } from './subregions'

export interface ExportOutcome {
  fileName: string
  path: string
  format: ExportFormat
  shape: [number, number, number]
  paste?: [number, number, number] // unknown for a saved version
  recordWarning?: string
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the screen reads most of this state
export function useExport(name: string, initialVersion?: string) {
  const { data: build } = useBuild(name)
  // undefined until one is chosen; null is a fresh build
  const [versionPath, setVersionPath] = useState<string | null | undefined>(initialVersion)
  /** The saved version to export, by default the one set as main; undefined runs a fresh build. */
  const version = build?.versions.find(
    (v) => v.path === (versionPath === undefined ? build.mainVersion : versionPath)
  )
  const settings = useSettings().data
  const minecraftVersion =
    version?.minecraftVersion ??
    build?.minecraftVersion ??
    settings?.minecraftVersion ??
    DEFAULT_MINECRAFT_VERSION
  const targetPack = useMinecraftPack(minecraftVersion)
  const jobs = useJobs((s) => s.jobs)
  const logs = useJobs((s) => s.logs)

  const supportedFormats = supportedExportFormats(minecraftVersion)
  const defaultFmt = defaultExportFormat(minecraftVersion)
  const [chosenFormat, setChosenFormat] = useState<ExportFormat | null>(null)
  const format: ExportFormat =
    chosenFormat && supportedFormats.includes(chosenFormat) ? chosenFormat : defaultFmt

  const [split, setSplitState] = useState(() => readSplit(name))
  const splitting = split.on && format === 'litematic'
  const tagged = version
    ? version.parts
      ? version
      : undefined
    : build?.versions.find((v) => v.parts)
  const engine = !!useAvailability().data?.features.engine.ok
  const parts = useQuery({
    queryKey: ['parts', tagged?.path, tagged?.mtime, minecraftVersion], // shared with the Workspace
    queryFn: () => studio.bridge.call('parts', { path: tagged!.path }, undefined, minecraftVersion),
    enabled: splitting && !!tagged && engine
  })
  const unassigned = splitting && tagged ? unassignedCount(parts.data?.parts, split.moved) : 0
  function setSplit(next: Split): void {
    setSplitState(next)
    writeSplit(name, next)
  }

  const [customDir, setCustomDir] = useState<string | null>(null)
  const defaultDir = settings?.schematics ?? ''
  const exportDir = customDir ?? defaultDir
  const isCustomDir = customDir !== null

  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<ExportOutcome | null>(null)
  const [jobId, setJobId] = useState<number | null>(null)

  const activeJobId = useRef<number | null>(null)
  const canceled = useRef(false)

  const busy = running || jobs.some((j) => j.spec.build === name && j.state === 'running')

  const job = jobId !== null ? jobs.find((j) => j.id === jobId) : undefined
  const log = job ? (logs[job.id] ?? job.log) : []

  function setVersion(path: string | null): void {
    setVersionPath(path)
    setOutcome(null)
    setError(null)
  }

  async function pickExportDir(): Promise<void> {
    try {
      const picked = await studio.workspace.pick(exportDir)
      if (picked) setCustomDir(picked)
    } catch (e) {
      toast.error(errorText(e))
    }
  }

  function resetExportDir(): void {
    setCustomDir(null)
  }

  async function revealExported(): Promise<void> {
    if (!outcome?.path) return
    try {
      await studio.ship.reveal(outcome.path)
    } catch (e) {
      toast.error(errorText(e))
    }
  }

  async function cancelExport(): Promise<void> {
    canceled.current = true
    const id = activeJobId.current
    if (id !== null) {
      activeJobId.current = null
      await studio.jobs.cancel(id).catch(() => undefined)
    }
  }

  async function runJob(spec: JobSpec): Promise<Job | null> {
    const id = await studio.jobs.run(spec)
    if (canceled.current) {
      await studio.jobs.cancel(id).catch(() => undefined)
      return null
    }
    activeJobId.current = id
    setJobId(id)
    const finished = await waitForJob(id)
    activeJobId.current = null
    return finished
  }

  async function exportBuild(): Promise<void> {
    if (busy || unassigned) return
    canceled.current = false
    setRunning(true)
    setOutcome(null)
    setError(null)
    setJobId(null)

    const targetOverride = customDir ?? undefined

    try {
      await queryClient.cancelQueries({ queryKey: ['availability'] })
      const checked = await studio.availability.get(true)
      queryClient.setQueryData(['availability'], checked)
      if (canceled.current) return
      const missing = targetOverride
        ? checked.features.engine.missing
        : [...new Set([...checked.features.engine.missing, ...checked.features.export.missing])]
      if (missing.length) {
        setError(missing.map((n) => checked.requirements[n].detail).join('; '))
        return
      }

      const built = await runJob({
        part: 'full',
        build: name,
        ship: true,
        format: format === defaultFmt ? undefined : format,
        subregions: splitting ? exportedMoves(split.moved) : undefined,
        version: version?.path,
        noRender: !!version || !targetPack.data || !checked.requirements.browser.ok
      })
      if (!built || canceled.current || built.state === 'canceled') return
      const copied = built.events.findLast((e) => e.event === 'copied')
      const wrote = version
        ? copied?.shape && { path: version.path, shape: copied.shape, paste: undefined }
        : lastOf(built).wrote
      if (built.state !== 'done' || !wrote) {
        const lines = useJobs.getState().logs[built.id] ?? built.log
        const lastLine = lines.at(-1)
        // an older engine rejects these options, and so does a build.py with its own main()
        setError(
          splitting && lines.some((line) => /unrecognized arguments:.*--subregions/.test(line))
            ? 'This build’s own script or an older engine runtime can’t split into subregions. Turn off the split to export one region.'
            : format !== defaultFmt &&
                lines.some((line) => line.includes('unrecognized arguments: --format'))
              ? `This build’s own script or an older engine runtime can’t export ${EXPORT_FORMAT_INFO[format].extension}. Choose ${EXPORT_FORMAT_INFO[defaultFmt].extension} instead.`
              : `${version ? 'Export' : 'Build'} failed (exit ${built.code ?? '?'})${lastLine ? `: ${lastLine}` : ''}`
        )
        return
      }

      const exportedPath = await studio.ship.finalize(built.id, targetOverride)

      const builtStem = stem(wrote.path)
      let recordWarning: string | undefined
      try {
        await studio.ship.results(
          name,
          `Shipped ${builtStem} (${new Date().toLocaleDateString('sv')})`,
          exportResultsRows({
            file: wrote.path,
            format,
            shape: wrote.shape,
            paste: wrote.paste,
            exportedTo: exportedPath
          })
        )
        void queryClient.invalidateQueries({ queryKey: ['design', name] })
        if (checked.features.commit.ok) await studio.ship.commit(name, `${name}: ship ${builtStem}`)
      } catch (e) {
        recordWarning = errorText(e)
      }

      setOutcome({
        fileName: exportedPath.split(/[\\/]/).pop() ?? exportedPath,
        path: exportedPath,
        format,
        shape: wrote.shape,
        paste: wrote.paste,
        recordWarning
      })
    } catch (e) {
      setError(errorText(e))
    } finally {
      activeJobId.current = null
      setRunning(false)
    }
  }

  return {
    build,
    version,
    setVersion,
    minecraftVersion,
    supportedFormats,
    format,
    setFormat: setChosenFormat,
    split,
    setSplit,
    tagged: !!tagged,
    parts,
    unassigned,
    exportDir,
    isCustomDir,
    pickExportDir,
    resetExportDir,
    busy,
    running,
    job,
    log,
    error,
    outcome,
    exportBuild,
    cancelExport,
    revealExported
  }
}
