import type { Job } from '@shared/api'
import { EXPORT_FORMAT_INFO, type ExportFormat } from '@shared/minecraft'
import { useJobs } from '@/entities/job/model/jobs'
import type { Stage } from '@/shared/ui/status/stages'

/** The engine's `full` stages, then the app's own copy into the export folder. */
export const EXPORT_STAGES: Stage[] = [
  { id: 'generate', label: 'Generating blocks' },
  { id: 'finish', label: 'Finishing blocks' },
  { id: 'write', label: 'Writing the schematic' },
  { id: 'render', label: 'Creating preview images' },
  { id: 'save', label: 'Saving to your folder' }
]

export function exceedsVanillaStructureLimit(
  format: ExportFormat,
  shape: readonly number[] | undefined
): boolean {
  return format === 'nbt' && !!shape && shape.some((axis) => axis > 48)
}

export function exportResultsRows(input: {
  file: string
  format: ExportFormat
  shape: readonly number[]
  paste: readonly number[]
  exportedTo: string
}): [string, string][] {
  const fmt = EXPORT_FORMAT_INFO[input.format]
  return [
    ['File', input.file],
    ['Format', `${fmt.extension} (${fmt.label})`],
    ['Shape', input.shape.join(' × ')],
    ['Paste at', input.paste.join(', ')],
    ['Exported to', input.exportedTo]
  ]
}

export function waitForJob(id: number): Promise<Job> {
  return new Promise((resolve) => {
    const ended = (): Job | undefined =>
      useJobs.getState().jobs.find((j) => j.id === id && j.state !== 'running')
    const now = ended()
    if (now) return resolve(now)
    const off = useJobs.subscribe(() => {
      const j = ended()
      if (j) {
        off()
        resolve(j)
      }
    })
  })
}
