import { expect, it } from 'vitest'
import { laneState } from './lanes'

it('reads Failed for a lane whose start failed, before and after its session said anything', () => {
  const st = (status: string): { status: string } => ({ status })
  expect(laneState({ asks: [], state: null })).toBe('queued')
  expect(laneState({ asks: [], state: null, lastOutcome: 'failed' })).toBe('failed')
  expect(laneState({ asks: [], state: st('off'), lastOutcome: 'failed' })).toBe('failed')
  expect(laneState({ asks: [], state: st('starting'), lastOutcome: 'failed' })).toBe('queued')
  expect(laneState({ asks: [], state: st('idle'), lastOutcome: 'done' })).toBe('done')
})
