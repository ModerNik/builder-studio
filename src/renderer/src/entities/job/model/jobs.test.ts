import { expect, it, vi } from 'vitest'
import { type Job } from '@shared/api'
import { MAX_JOB_LOG, MAX_JOBS } from '@shared/constants'

// every window.studio call resolves to [] and every subscription is a no-op
vi.hoisted(() => {
  const api: object = new Proxy(() => Promise.resolve([]), { get: () => api })
  Object.assign(globalThis, { window: { studio: api, location: {} } })
})
const { mergeJobsSnapshot, useJobs } = await import('./jobs')

it('keeps a running job log out of the job list, capped, and folds it in at the end', () => {
  const job = {
    id: 1,
    spec: { build: 'b', part: 'proto' },
    state: 'running',
    events: [],
    log: ['x']
  }
  const { apply } = useJobs.getState()
  apply({ id: 1, kind: 'start', job: job as unknown as Job })
  const jobs = useJobs.getState().jobs
  apply({ id: 1, kind: 'log', lines: ['a', 'b'] })
  expect(useJobs.getState().jobs).toBe(jobs)
  expect(useJobs.getState().logs[1]).toEqual(['x', 'a', 'b'])
  apply({ id: 1, kind: 'log', lines: Array.from({ length: MAX_JOB_LOG }, (_, i) => String(i)) })
  expect(useJobs.getState().logs[1]).toHaveLength(MAX_JOB_LOG)
  apply({ id: 1, kind: 'end', state: 'failed', code: 1 })
  expect(useJobs.getState().logs).toEqual({})
  expect(useJobs.getState().jobs[0].log.at(-1)).toBe(String(MAX_JOB_LOG - 1))
})

it('keeps only the newest jobs, like main, and every running one', () => {
  const { apply } = useJobs.getState()
  const running = { id: 99, state: 'running', events: [], log: [] } as unknown as Job
  apply({ id: 99, kind: 'start', job: running })
  for (let id = 100; id < 100 + MAX_JOBS + 5; id++)
    apply({ id, kind: 'start', job: { id, events: [], log: [] } as unknown as Job })
  const ids = useJobs.getState().jobs.map((j) => j.id)
  expect(ids).toHaveLength(MAX_JOBS + 1)
  expect(ids.at(-1)).toBe(99)
  expect(ids[0]).toBe(100 + MAX_JOBS + 4)
})

it('ignores stale log, event, and duplicate end updates after a job finishes', () => {
  const { apply } = useJobs.getState()
  apply({
    id: 500,
    kind: 'start',
    job: {
      id: 500,
      spec: { build: 'b', part: 'proto' },
      state: 'running',
      started: 100,
      events: [],
      log: ['start']
    } as unknown as Job
  })
  apply({ id: 500, kind: 'end', state: 'canceled', code: null })
  const finished = useJobs.getState().jobs.find((j) => j.id === 500)!
  expect(finished.state).toBe('canceled')

  apply({ id: 500, kind: 'log', lines: ['stale late output'] })
  apply({ id: 500, kind: 'end', state: 'failed', code: 1 })
  const after = useJobs.getState().jobs.find((j) => j.id === 500)!
  expect(after.state).toBe('canceled')
  expect(after.log).toEqual(['start'])
})

it('preserves fresher live state when merging an in-flight jobs.list() snapshot', () => {
  const live = [
    { id: 2, state: 'done', events: [], log: ['ok'] },
    { id: 3, state: 'running', events: [], log: [] }
  ] as unknown as Job[]
  const snapshot = [
    { id: 1, state: 'done', events: [], log: [] },
    { id: 2, state: 'running', events: [], log: [] }
  ] as unknown as Job[]
  const merged = mergeJobsSnapshot(live, snapshot)
  expect(merged.map((j) => j.id)).toEqual([3, 2, 1])
  expect(merged.find((j) => j.id === 2)?.state).toBe('done')
})
