import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Painter } from './icons'
import type { IconBatch } from './icons.worker'

class FakeWorker {
  static all: FakeWorker[] = []
  onmessage: ((e: { data: IconBatch }) => void) | null = null
  sent: unknown[] = []
  terminate = vi.fn()
  constructor() {
    FakeWorker.all.push(this)
  }
  postMessage(m: unknown): void {
    this.sent.push(m)
  }
}

const png = 'data:image/png;base64,eA=='

beforeEach(() => {
  vi.useFakeTimers()
  FakeWorker.all = []
  vi.stubGlobal('Worker', FakeWorker)
  vi.stubGlobal('fetch', async () => new Response('zip'))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('block icon painter', () => {
  it('asks a worker once for each state and hands out the drawn icons', () => {
    const p = new Painter('mcpack://pack/a.zip')
    p.get('stone') // asked while rendering, before the picker is mounted
    expect(FakeWorker.all).toHaveLength(0)
    p.retain()
    p.get('stone')
    p.get('air')
    const [w] = FakeWorker.all
    expect(w.sent).toEqual(['stone', 'air'])

    const changed = vi.fn()
    p.subscribe(changed)
    w.onmessage!({
      data: [
        ['stone', png],
        ['air', '']
      ]
    })
    expect(changed).toHaveBeenCalledOnce()
    expect(p.get('stone')).toBe(png)
    expect(p.get('air')).toBe('')
    expect(w.sent).toHaveLength(2)
  })

  it('ends the idle worker and starts another for a new state', () => {
    const p = new Painter('mcpack://pack/a.zip')
    p.retain()
    p.get('stone')
    FakeWorker.all[0].onmessage!({ data: [['stone', png]] })
    vi.runAllTimers()
    expect(FakeWorker.all[0].terminate).toHaveBeenCalled()
    p.get('dirt')
    expect(FakeWorker.all[1].sent).toEqual(['dirt'])
  })

  it('stops with the last picker and asks again for what was not drawn', () => {
    const p = new Painter('mcpack://pack/a.zip')
    p.retain()
    p.get('stone')
    p.release()
    expect(FakeWorker.all[0].terminate).toHaveBeenCalled()
    p.retain()
    expect(FakeWorker.all[1].sent).toEqual(['stone'])
  })
})
