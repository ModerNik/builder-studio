import { create } from 'zustand'
import type { Availability, RuntimeAction, RuntimeState } from '@shared/api'
import { isEngineOutdated } from '@shared/availability'
import { queryClient, studio } from '@/shared/api/studio'
import { errorMessage } from '@/shared/ui/feedback/errors'

export type RuntimeRunStatus = 'idle' | 'running' | 'done' | 'failed' | 'canceled'

export interface RuntimeActivityState {
  state: RuntimeState
  runId: number
  action: RuntimeAction | null
  status: RuntimeRunStatus
  startedAt: number | null
  endedAt: number | null
  error: string | null
  canceledByUser: boolean
  /** Set when a run starts: it replaces an outdated engine, so the UI says update instead of install. */
  updating?: boolean
}

export const INITIAL_RUNTIME_ACTIVITY: RuntimeActivityState = {
  state: { busy: false, stage: 'idle' },
  runId: 0,
  action: null,
  status: 'idle',
  startedAt: null,
  endedAt: null,
  error: null,
  canceledByUser: false
}

export const RUNTIME_ACTION_LABEL: Record<RuntimeAction, string> = {
  engine: 'Build engine',
  browser: 'Preview browser',
  git: 'Git',
  rollback: 'Build engine rollback'
}

const isCancelMessage = (msg: string | undefined): boolean => !!msg && /\bcancel/i.test(msg)

/** Pure transition reducer for runtime setup events, exported for unit tests. */
export function reduceRuntimeState(
  prev: RuntimeActivityState,
  next: RuntimeState,
  now = Date.now()
): RuntimeActivityState {
  if (next.busy) {
    const starting = prev.status !== 'running'
    return {
      state: next,
      runId: starting ? prev.runId + 1 : prev.runId,
      action: next.action ?? (starting ? null : prev.action),
      status: 'running',
      startedAt: starting ? now : (prev.startedAt ?? now),
      endedAt: null,
      error: null,
      canceledByUser: starting ? false : prev.canceledByUser
    }
  }

  if (next.error) {
    const canceled = prev.canceledByUser || isCancelMessage(next.error)
    return {
      state: next,
      runId: prev.runId > 0 ? prev.runId : 1,
      action: next.action ?? prev.action,
      status: canceled ? 'canceled' : 'failed',
      startedAt: prev.startedAt ?? now,
      endedAt: now,
      error: canceled ? null : next.error,
      canceledByUser: false
    }
  }

  if (prev.status === 'running') {
    return {
      state: next,
      runId: prev.runId,
      action: next.action ?? prev.action,
      status: prev.canceledByUser ? 'canceled' : 'done',
      startedAt: prev.startedAt ?? now,
      endedAt: now,
      error: null,
      canceledByUser: false
    }
  }

  return {
    ...prev,
    state: next
  }
}

export const useRuntime = create<RuntimeActivityState>(() => INITIAL_RUNTIME_ACTIVITY)

let liveReceived = false

const isUpdate = (action: RuntimeAction | null): boolean =>
  action === 'engine' &&
  isEngineOutdated(queryClient.getQueryData<Availability>(['availability'])?.requirements.engine)

function applyRuntimeEvent(next: RuntimeState): void {
  const wasBusy = useRuntime.getState().state.busy
  useRuntime.setState((prev) => {
    const state = reduceRuntimeState(prev, next)
    // later events of the same install leave the flag as it was: setState merges
    return state.runId === prev.runId && state.action === prev.action
      ? state
      : { ...state, updating: isUpdate(state.action) }
  })
  if (wasBusy && !next.busy) {
    void queryClient.invalidateQueries({ queryKey: ['availability'] })
    void queryClient.invalidateQueries({ queryKey: ['runtime-diagnostics'] })
  }
}

studio.runtime.onState((s) => {
  liveReceived = true
  applyRuntimeEvent(s)
})

void studio.runtime.state().then((s) => {
  if (liveReceived || !s) return
  if (s.busy || s.error) applyRuntimeEvent(s)
  else useRuntime.setState((prev) => ({ ...prev, state: s }))
})

export async function installRuntime(action: RuntimeAction): Promise<void> {
  const cur = useRuntime.getState()
  if (cur.status === 'running') return
  const now = Date.now()
  useRuntime.setState((prev) => ({
    state: { busy: true, action, stage: 'starting' },
    runId: prev.runId + 1,
    action,
    status: 'running',
    startedAt: now,
    endedAt: null,
    error: null,
    canceledByUser: false,
    updating: isUpdate(action)
  }))
  try {
    await studio.runtime.install(action)
    useRuntime.setState((prev) =>
      prev.status === 'running'
        ? {
            ...prev,
            state: { busy: false, stage: 'idle' },
            status: prev.canceledByUser ? 'canceled' : 'done',
            endedAt: Date.now(),
            error: null,
            canceledByUser: false
          }
        : prev
    )
    void queryClient.invalidateQueries({ queryKey: ['availability'] })
    void queryClient.invalidateQueries({ queryKey: ['runtime-diagnostics'] })
  } catch (e) {
    const msg = errorMessage(e)
    useRuntime.setState((prev) => {
      const canceled = prev.canceledByUser || isCancelMessage(msg)
      return {
        ...prev,
        state: { busy: false, stage: 'idle', ...(canceled ? {} : { error: msg }) },
        status: canceled ? 'canceled' : 'failed',
        endedAt: Date.now(),
        error: canceled ? null : msg,
        canceledByUser: false
      }
    })
  }
}

export const cancelRuntime = (): Promise<void> => {
  useRuntime.setState((prev) =>
    prev.status === 'running' ? { ...prev, canceledByUser: true } : prev
  )
  return studio.runtime.cancel()
}
