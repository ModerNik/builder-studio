import type { JobState } from './state'

export type Stage = { id: string; label: string }

export const DRAFT_STAGES: Stage[] = [
  { id: 'generate', label: 'Generating blocks' },
  { id: 'lint', label: 'Checking blocks' },
  { id: 'hollow', label: 'Removing hidden blocks' },
  { id: 'write', label: 'Saving the schematic' },
  { id: 'render', label: 'Creating preview images' }
]

export type SegmentState = 'done' | 'current' | 'failed' | 'pending'

export type StageProgress = {
  index: number
  total: number
  fraction: number
  segments: SegmentState[]
  label: string
}

export function stageProgress(
  stages: Stage[],
  current: string | null | undefined,
  state: JobState
): StageProgress {
  const total = stages.length
  const found = stages.findIndex((s) => s.id === current)
  const index = state === 'done' ? total - 1 : found
  const at = index >= 0 ? stages[index] : undefined
  const segments = stages.map((_, i): SegmentState => {
    if (state === 'done' || i < index) return 'done'
    if (i !== index) return 'pending'
    if (state === 'failed') return 'failed'
    return state === 'running' || state === 'awaiting-approval' ? 'current' : 'pending'
  })
  const finished = segments.filter((s) => s === 'done').length
  const label =
    state === 'done'
      ? 'Complete'
      : state === 'failed'
        ? at
          ? `Failed at ${at.label}`
          : 'Failed before it started'
        : state === 'canceled'
          ? at
            ? `Stopped at ${at.label}`
            : 'Stopped'
          : state === 'queued'
            ? 'Waiting to start'
            : state === 'idle'
              ? 'Not started'
              : (at?.label ?? 'Starting')
  return { index, total, fraction: total ? finished / total : 0, segments, label }
}
