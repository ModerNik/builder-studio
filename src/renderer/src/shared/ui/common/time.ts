import { useSyncExternalStore } from 'react'

type Listener = () => void

export type ClockCadence = 'second' | 'relative'

const IDLE_SYNC_MS = 1000
const noopSubscribe = (): (() => void) => () => {}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

class SharedClock {
  private now = Date.now()
  private stale = true
  private listeners = new Set<Listener>()
  private timer: ReturnType<typeof setInterval> | null = null
  private visibilityTarget: Document | null = null

  constructor(private readonly intervalMs: number) {}

  private tick = (): void => {
    if (isDocumentHidden()) {
      this.stopTimer()
      return
    }
    this.now = Date.now()
    this.stale = false
    for (const listener of [...this.listeners]) {
      listener()
    }
  }

  private onVisibilityChange = (): void => {
    if (this.listeners.size === 0) return
    if (isDocumentHidden()) {
      this.stopTimer()
    } else {
      this.startTimer()
      this.tick()
    }
  }

  private startTimer(): void {
    if (this.timer !== null || isDocumentHidden()) return
    this.timer = setInterval(this.tick, this.intervalMs)
  }

  private stopTimer(): void {
    if (this.timer === null) return
    clearInterval(this.timer)
    this.timer = null
  }

  private syncIfStale(): void {
    const current = Date.now()
    if (this.stale || current - this.now >= IDLE_SYNC_MS || current < this.now) {
      this.now = current
      this.stale = false
    }
  }

  getNow = (): number => {
    if (this.listeners.size === 0) {
      this.syncIfStale()
    }
    return this.now
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      this.syncIfStale()
      if (typeof document !== 'undefined' && this.visibilityTarget === null) {
        this.visibilityTarget = document
        this.visibilityTarget.addEventListener('visibilitychange', this.onVisibilityChange)
      }
      this.startTimer()
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        this.stopTimer()
        if (this.visibilityTarget !== null) {
          this.visibilityTarget.removeEventListener('visibilitychange', this.onVisibilityChange)
          this.visibilityTarget = null
        }
        this.stale = true
      }
    }
  }
}

const secondClock = new SharedClock(1000)
const relativeClock = new SharedClock(30_000)

export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
}

export function useElapsed(startedAt: number | undefined, live = true): number {
  const active = live && startedAt !== undefined
  const getSnapshot = (): number =>
    startedAt === undefined ? 0 : Math.max(0, Math.floor((secondClock.getNow() - startedAt) / 1000))
  return useSyncExternalStore(
    active ? secondClock.subscribe : noopSubscribe,
    getSnapshot,
    getSnapshot
  )
}

export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (diffSec < 45) return 'just now'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 7) return `${diffDay}d ago`
  const d = new Date(timestamp)
  const sameYear = d.getFullYear() === new Date(now).getFullYear()
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' })
  }).format(d)
}

export function formatFullDateTime(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(new Date(timestamp))
}

export function formatClock(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(timestamp))
}

export function useRelativeTime(timestamp: number | undefined): string | null {
  const getSnapshot = (): string | null =>
    timestamp === undefined ? null : formatRelativeTime(timestamp, relativeClock.getNow())
  return useSyncExternalStore(
    timestamp !== undefined ? relativeClock.subscribe : noopSubscribe,
    getSnapshot,
    getSnapshot
  )
}

export function useVisibleNow(cadence: ClockCadence, active = true): number {
  const clock = cadence === 'second' ? secondClock : relativeClock
  return useSyncExternalStore(active ? clock.subscribe : noopSubscribe, clock.getNow, clock.getNow)
}
