import { create } from 'zustand'
import type { PublishRun } from '@shared/api'
import { studio } from '@/shared/api/studio'

interface PublishStore {
  /** The build whose dialog is open. */
  target: { build: string; version?: string } | null
  /** The latest upload of each build. */
  runs: Record<string, PublishRun>
  /** When the uploads whose result the person has seen were started, by build. */
  seen: Record<string, number>
}

export const usePublish = create<PublishStore>(() => ({ target: null, runs: {}, seen: {} }))

let opener: HTMLElement | null = null
export const openPublish = (build: string, version?: string): void => {
  // a menu is gone by the time the dialog closes, so the focus goes back to the button that opened the menu
  const from = document.activeElement
  const menu = from?.closest('[role=menu]')
  opener = menu
    ? document.getElementById(menu.getAttribute('aria-labelledby') ?? '')
    : (from as HTMLElement | null)
  usePublish.setState({ target: { build, version } })
}
export const closePublish = (): void => {
  usePublish.setState({ target: null })
  window.setTimeout(() => document.activeElement === document.body && opener?.focus())
}

/** The result of the build's last upload has been read: the dialog goes back to the form or the published build. */
export const markSeen = (build: string): void =>
  usePublish.setState(({ runs, seen }) => {
    const run = runs[build]
    return run && run.state !== 'running' ? { seen: { ...seen, [build]: run.started } } : {}
  })

const loadRuns = async (): Promise<void> => {
  const runs = await studio.publish.runs()
  usePublish.setState({ runs: Object.fromEntries(runs.map((r) => [r.build, r])) })
}

if (studio?.publish) {
  studio.publish.onRun((run) =>
    usePublish.setState((s) => ({ runs: { ...s.runs, [run.build]: run } }))
  )
  // uploads belong to the open workspace; also brings them back after a reload of the window
  studio.builds.onChanged((e) => {
    if (e.kind === 'full' && e.reason === 'workspace-switch') void loadRuns()
  })
  void loadRuns()
}
