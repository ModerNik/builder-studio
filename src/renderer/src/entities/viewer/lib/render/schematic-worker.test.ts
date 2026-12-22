import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { readSchematic } from './schematic'
import {
  handleSchematicWorkerRequest,
  type SchematicWorkerRequest,
  type SchematicWorkerResponse
} from './schematic-parser.worker'
import { isAbortError, SchematicParserPool, type ParserWorkerLike } from './schematic-worker'

const fixturesDir = join(__dirname, 'fixtures')

interface ControlledWorker extends ParserWorkerLike {
  posted: Array<{ msg: SchematicWorkerRequest; transfer?: Transferable[] }>
  replies: Array<{ msg: SchematicWorkerResponse; transfer?: Transferable[] }>
  terminate: ReturnType<typeof vi.fn<() => void>>
  flushNext?: () => void
}

function makeAsyncWorker(
  opts: {
    mode?: 'ok' | 'manual' | 'startup-error' | 'crash-on-second'
    delayMs?: number
  } = {}
): ControlledWorker {
  const mode = opts.mode ?? 'ok'
  const cancelled = new Set<number>()
  let count = 0
  const posted: ControlledWorker['posted'] = []
  const replies: ControlledWorker['replies'] = []

  const worker: ControlledWorker = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    posted,
    replies,
    terminate: vi.fn<() => void>(),
    postMessage(msg: SchematicWorkerRequest, transfer?: Transferable[]) {
      posted.push({ msg, transfer })
      if (msg.type === 'cancel') {
        void handleSchematicWorkerRequest(msg, () => {}, cancelled)
        return
      }
      count++
      const run = (): void => {
        if (mode === 'startup-error' || (mode === 'crash-on-second' && count === 2)) {
          worker.onerror?.({ message: 'worker crashed' } as ErrorEvent)
          return
        }
        void handleSchematicWorkerRequest(
          msg,
          (reply, replyTransfer) => {
            replies.push({ msg: reply, transfer: replyTransfer })
            worker.onmessage?.({ data: reply } as MessageEvent<SchematicWorkerResponse>)
          },
          cancelled
        )
      }
      if (mode === 'manual') {
        worker.flushNext = run
      } else if (opts.delayMs) {
        setTimeout(run, opts.delayMs)
      } else {
        queueMicrotask(run)
      }
    }
  }
  return worker
}

describe('SchematicParserPool', () => {
  it.each(['mixed.litematic', 'wide.litematic', 'negative.litematic', 'mixed.schem'])(
    'produces bit-for-bit identical grids to readSchematic for %s with transferable outputs',
    async (name) => {
      const raw = readFileSync(join(fixturesDir, name))
      const expected = await readSchematic(raw)
      const workers: ControlledWorker[] = []
      const pool = new SchematicParserPool({
        maxWorkers: 2,
        idleTimeoutMs: 0,
        createWorker: () => {
          const w = makeAsyncWorker()
          workers.push(w)
          return w
        }
      })

      const got = await pool.parse(raw)
      expect(got.min).toEqual(expected.min)
      expect(got.size).toEqual(expected.size)
      expect(got.palette).toEqual(expected.palette)
      expect(got.data).toEqual(expected.data)

      expect(workers).toHaveLength(1)
      expect(workers[0].posted[0].transfer).toHaveLength(1)
      expect(workers[0].posted[0].transfer![0]).toBeInstanceOf(ArrayBuffer)
      expect(workers[0].replies[0].transfer).toEqual([got.data.buffer])
      pool.dispose()
    }
  )

  it('transfers owned ArrayBuffers on warm workers when transfer=true and preserves caller buffer when transfer=false', async () => {
    const raw = readFileSync(join(fixturesDir, 'mixed.litematic'))
    const workers: ControlledWorker[] = []
    const pool = new SchematicParserPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => {
        const w = makeAsyncWorker()
        workers.push(w)
        return w
      }
    })

    // First job warms up worker (keeps caller buffer safe for startup fallback)
    const first = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
    await pool.parse(first, { transfer: true })
    expect(workers[0].posted[0].transfer![0]).not.toBe(first)

    // Second job with transfer=true transfers the caller's ArrayBuffer directly (zero copy)
    const second = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
    await pool.parse(second, { transfer: true })
    expect(workers[0].posted[1].transfer![0]).toBe(second)

    // Third job with transfer=false copies instead of transferring caller's ArrayBuffer
    const third = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
    await pool.parse(third, { transfer: false })
    expect(workers[0].posted[2].transfer![0]).not.toBe(third)

    pool.dispose()
  })

  it('propagates malformed-file errors cleanly and keeps the worker reusable', async () => {
    const valid = readFileSync(join(fixturesDir, 'mixed.litematic'))
    const pool = new SchematicParserPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => makeAsyncWorker()
    })

    await expect(pool.parse(new Uint8Array())).rejects.toThrow(/Empty schematic buffer/)
    await expect(pool.parse(new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xff]))).rejects.toThrow(
      /Malformed gzip schematic/
    )
    await expect(pool.parse(new Uint8Array([0x01, 0x00, 0x00]))).rejects.toThrow(
      /not an NBT compound/
    )

    // Worker still works after errors
    const ok = await pool.parse(valid)
    expect(ok.size.every((n) => n > 0)).toBe(true)
    expect(pool.stats().completed).toBe(1)
    pool.dispose()
  })

  it('cancels queued jobs without touching workers and terminates busy workers on in-flight abort', async () => {
    const raw = readFileSync(join(fixturesDir, 'mixed.litematic'))
    const workers: ControlledWorker[] = []
    const pool = new SchematicParserPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => {
        const w = makeAsyncWorker({ mode: 'manual' })
        workers.push(w)
        return w
      }
    })

    const ac1 = new AbortController()
    const ac2 = new AbortController()

    const p1 = pool.parse(raw, { signal: ac1.signal })
    const p2 = pool.parse(raw, { signal: ac2.signal })
    const p3 = pool.parse(raw)

    expect(pool.stats()).toMatchObject({ activeWorkers: 1, busyWorkers: 1, queued: 2 })

    // Cancel queued job p2: should reject immediately without spawning/terminating any worker
    ac2.abort()
    await expect(p2).rejects.toSatisfy(isAbortError)
    expect(workers).toHaveLength(1)
    expect(workers[0].terminate).not.toHaveBeenCalled()
    expect(pool.stats().queued).toBe(1)

    // Cancel active job p1: should immediately terminate worker 0 and spawn worker 1 for p3
    ac1.abort()
    await expect(p1).rejects.toSatisfy(isAbortError)
    expect(workers[0].terminate).toHaveBeenCalledTimes(1)
    expect(workers).toHaveLength(2)

    // Flush p3 on worker 1
    workers[1].flushNext?.()
    const res3 = await p3
    expect(res3.size.every((n) => n > 0)).toBe(true)
    expect(pool.stats()).toMatchObject({ completed: 1, cancelled: 2, terminated: 1 })

    pool.dispose()
  })

  it('discards stale results when stale() flips true while parsing', async () => {
    const raw = readFileSync(join(fixturesDir, 'mixed.litematic'))
    let workerRef: ControlledWorker | null = null
    const pool = new SchematicParserPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => {
        workerRef = makeAsyncWorker({ mode: 'manual' })
        return workerRef
      }
    })

    let stale = false
    const promise = pool.parse(raw, { stale: () => stale })
    stale = true
    workerRef!.flushNext?.()

    await expect(promise).rejects.toSatisfy(isAbortError)
    expect(pool.stats().completed).toBe(0)
    expect(pool.stats().cancelled).toBe(1)
    pool.dispose()
  })

  it('falls back to inline readSchematic if worker startup fails before first completion', async () => {
    const raw = readFileSync(join(fixturesDir, 'mixed.schem'))
    const expected = await readSchematic(raw)
    const pool = new SchematicParserPool({
      maxWorkers: 1,
      idleTimeoutMs: 0,
      createWorker: () => makeAsyncWorker({ mode: 'startup-error' })
    })

    const got = await pool.parse(raw)
    expect(got.data).toEqual(expected.data)
    expect(got.palette).toEqual(expected.palette)
    pool.dispose()
  })

  it('reclaims idle workers after idleTimeoutMs', async () => {
    vi.useFakeTimers()
    try {
      const raw = readFileSync(join(fixturesDir, 'mixed.litematic'))
      const workers: ControlledWorker[] = []
      const pool = new SchematicParserPool({
        maxWorkers: 2,
        idleTimeoutMs: 500,
        createWorker: () => {
          const w = makeAsyncWorker()
          workers.push(w)
          return w
        }
      })

      await pool.parse(raw)
      expect(pool.stats().activeWorkers).toBe(1)

      vi.advanceTimersByTime(500)
      expect(pool.stats().activeWorkers).toBe(0)
      expect(workers[0].terminate).toHaveBeenCalledTimes(1)
      pool.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('handles worker cancel messages before async parse finishes without transferring data', async () => {
    const raw = readFileSync(join(fixturesDir, 'mixed.litematic'))
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
    const cancelled = new Set<number>()
    const posted: Array<{ msg: SchematicWorkerResponse; transfer?: Transferable[] }> = []

    const p = handleSchematicWorkerRequest(
      { type: 'parse', id: 7, buffer: ab },
      (msg, transfer) => posted.push({ msg, transfer }),
      cancelled
    )
    await handleSchematicWorkerRequest({ type: 'cancel', id: 7 }, () => {}, cancelled)
    await p

    expect(posted).toHaveLength(1)
    expect(posted[0].msg).toEqual({ type: 'cancelled', id: 7 })
    expect(posted[0].transfer).toBeUndefined()
  })

  it('falls back cleanly when Worker is unavailable (Node/test environment)', async () => {
    const raw = readFileSync(join(fixturesDir, 'mixed.litematic'))
    const expected = await readSchematic(raw)
    const pool = new SchematicParserPool()
    const got = await pool.parse(raw)
    expect(got.data).toEqual(expected.data)
    expect(got.palette).toEqual(expected.palette)
    const ac = new AbortController()
    ac.abort()
    await expect(pool.parse(raw, { signal: ac.signal })).rejects.toSatisfy(isAbortError)
    pool.dispose()
  })
})
