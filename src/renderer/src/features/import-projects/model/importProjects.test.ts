import { describe, expect, it, vi } from 'vitest'
import { createPreviewQueue } from './helpers'

describe('createPreviewQueue', () => {
  it('serializes cancel and replacement preview so the next call waits for the cancelled scan to unwind', async () => {
    const events: string[] = []
    let finishFirst!: () => void
    let secondStarted = false
    const onCancel = vi.fn(() => events.push('cancel'))
    const queue = createPreviewQueue<string>(onCancel)

    queue.enqueue(
      () =>
        new Promise<string>((_resolve, reject) => {
          events.push('start-1')
          finishFirst = () => reject(new Error('aborted'))
        }),
      {
        onStart: () => events.push('checking-on-1'),
        onSuccess: (v) => events.push(`ok-1:${v}`),
        onError: () => events.push('err-1'),
        onSettled: () => events.push('settled-1')
      }
    )

    // Cancel scan #1 and immediately enqueue scan #2 (e.g., toggling the assets checkbox)
    queue.cancel()
    queue.enqueue(
      async () => {
        secondStarted = true
        events.push('start-2')
        return 'preview-2'
      },
      {
        onStart: () => events.push('checking-on-2'),
        onSuccess: (v) => events.push(`ok-2:${v}`),
        onError: () => events.push('err-2'),
        onSettled: () => events.push('settled-2')
      }
    )

    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(secondStarted).toBe(false)

    // First scan finishes unwinding -> second scan now runs and settles cleanly
    finishFirst()
    await vi.waitFor(() => expect(events).toContain('settled-2'))
    expect(events).toEqual([
      'checking-on-1',
      'start-1',
      'cancel',
      'checking-on-2',
      'start-2',
      'ok-2:preview-2',
      'settled-2'
    ])
  })

  it('settles checking state when cancelled with no replacement scan', async () => {
    let finish!: () => void
    const settled = vi.fn()
    const onError = vi.fn()
    const queue = createPreviewQueue<string>(() => {})

    queue.enqueue(
      () =>
        new Promise<string>((_resolve, reject) => {
          finish = () => reject(new Error('aborted'))
        }),
      {
        onStart: () => {},
        onSuccess: () => {},
        onError,
        onSettled: settled
      }
    )

    queue.cancel()
    expect(settled).not.toHaveBeenCalled()
    finish()
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1))
    expect(onError).not.toHaveBeenCalled()
  })

  it('waits for a cancelled scan to finish unwinding before cancelAndWait resolves', async () => {
    let finish!: () => void
    const cancelSpy = vi.fn()
    const settled = vi.fn()
    const queue = createPreviewQueue<string>(cancelSpy)

    queue.enqueue(
      () =>
        new Promise<string>((_resolve, reject) => {
          finish = () => reject(new Error('aborted'))
        }),
      {
        onStart: () => {},
        onSuccess: () => {},
        onError: () => {},
        onSettled: settled
      }
    )

    let drained = false
    const wait = queue.cancelAndWait().then(() => {
      drained = true
    })
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    expect(drained).toBe(false)

    finish()
    await wait
    expect(drained).toBe(true)
    expect(settled).toHaveBeenCalledTimes(1)
  })
})
