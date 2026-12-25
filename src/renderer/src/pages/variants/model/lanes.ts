type LaneLike = { asks: unknown[]; state: { status: string; error?: string | null } | null }
type LaneState = 'queued' | 'running' | 'awaiting-approval' | 'done' | 'failed' | 'idle'

export function laneState(l: LaneLike | undefined): LaneState {
  if (!l?.state || l.state.status === 'starting') return 'queued'
  if (l.asks.length) return 'awaiting-approval'
  if (l.state.status === 'running') return 'running'
  if (l.state.error) return 'failed'
  return l.state.status === 'idle' ? 'done' : 'idle'
}

export function laneSummary(states: LaneState[]): string {
  const n = (s: LaneState): number => states.filter((x) => x === s).length
  return [
    n('awaiting-approval') && `${n('awaiting-approval')} needs you`,
    n('failed') && `${n('failed')} failed`,
    n('done') && `${n('done')} done`
  ]
    .filter(Boolean)
    .join(' · ')
}
