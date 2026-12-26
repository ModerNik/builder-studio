import { useEffect, useSyncExternalStore } from 'react'
import type { IconBatch } from './icons.worker'

const IDLE_MS = 30_000

/** Draws one pack's icons in a worker with its own copy of the pack, so the app never waits for them. */
export class Painter {
  private urls = new Map<string, string>()
  private asked = new Set<string>() // not drawn yet
  private listeners = new Set<() => void>()
  private worker: Worker | null = null
  private idle: ReturnType<typeof setTimeout> | undefined
  private users = 0

  constructor(private pack: string) {}

  retain(): void {
    this.users++
    if (this.asked.size) this.start()
  }
  /** With no picker left, stop drawing; the drawn icons stay. */
  release(): void {
    if (!--this.users) this.stop()
  }
  /** Asks for the icon when it isn't drawn yet. */
  get(state: string): string | undefined {
    const url = this.urls.get(state)
    if (url === undefined && !this.asked.has(state)) {
      this.asked.add(state)
      if (this.worker) {
        clearTimeout(this.idle)
        this.worker.postMessage(state)
      } else if (this.users) this.start()
    }
    return url
  }
  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }
  private start(): void {
    if (this.worker) return
    const worker = new Worker(new URL('./icons.worker.ts', import.meta.url), { type: 'module' })
    this.worker = worker
    const fail = (e: unknown): void => {
      console.warn('block icons', e)
      if (this.worker === worker) this.stop()
    }
    worker.onmessage = ({ data }: MessageEvent<IconBatch>) => this.drawn(data)
    worker.onerror = (e) => fail(e.message)
    for (const state of this.asked) worker.postMessage(state)
    fetch(this.pack)
      .then((r) => {
        if (!r.ok) throw new Error(`texture pack: ${r.status}`)
        return r.arrayBuffer()
      })
      .then((zip) => worker.postMessage(zip, [zip]))
      .catch(fail)
  }
  private stop(): void {
    clearTimeout(this.idle)
    this.worker?.terminate()
    this.worker = null
  }
  private drawn(batch: IconBatch): void {
    for (const [state, url] of batch) {
      this.asked.delete(state)
      this.urls.set(state, url)
    }
    this.listeners.forEach((cb) => cb())
    clearTimeout(this.idle)
    if (!this.asked.size) this.idle = setTimeout(() => this.stop(), IDLE_MS)
  }
}

const painters = new Map<string, Painter>()
const never = (): (() => void) => () => {}

/** Keeps the icons of the texture pack at `pack` (an mcpack:// URL) being drawn while the caller is `open`.
 *  Opening it again retries the icons that could not be drawn. */
export function useBlockIcons(pack: string | null | undefined, open: boolean): Painter | undefined {
  let painter = pack ? painters.get(pack) : undefined
  if (pack && !painter) painters.set(pack, (painter = new Painter(pack)))
  useEffect(() => {
    if (!painter || !open) return
    painter.retain()
    return () => painter.release()
  }, [painter, open])
  return painter
}

/** One icon's URL: undefined while it is being drawn or without `icons`, '' for a block that draws nothing.
 *  Only the caller re-renders when the icon arrives, so use it in the component that shows the image. */
export function useBlockIcon(icons: Painter | undefined, state = ''): string | undefined {
  return useSyncExternalStore(icons?.subscribe ?? never, () =>
    state ? icons?.get(state) : undefined
  )
}
