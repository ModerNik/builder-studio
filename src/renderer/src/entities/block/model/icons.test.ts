import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Painter } from './icons'
import type { IconBatch } from './icons.worker'

class FakeWorker {
  static all: FakeWorker[] = []
  onmessage: ((e: { data: IconBatch }) => void) | null = null
  onerror: ((e: { message: string }) => void) | null = null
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

  it('retries after a failed load when the picker is opened again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const p = new Painter('mcpack://pack/a.zip')
    vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }))
    p.retain()
    p.get('stone')
    await vi.advanceTimersByTimeAsync(0)
    expect(FakeWorker.all[0].terminate).toHaveBeenCalled()
    p.release()
    p.retain()
    FakeWorker.all[1].onerror!({ message: 'no WebGL' })
    expect(FakeWorker.all[1].terminate).toHaveBeenCalled()
    p.release()
    p.retain()
    expect(FakeWorker.all[2].sent).toEqual(['stone'])
    warn.mockRestore()
  })

  it('reports a load error in the worker to the page', async () => {
    const self = { postMessage: vi.fn(), onmessage: async (e: unknown): Promise<unknown> => e }
    const reportError = vi.fn()
    vi.stubGlobal('self', self)
    vi.stubGlobal('reportError', reportError)
    await import('./icons.worker')
    await self.onmessage({ data: new ArrayBuffer(3) })
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'invalid zip data' })
    )
  })
})
