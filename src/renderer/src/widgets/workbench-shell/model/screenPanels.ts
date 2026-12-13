// Dock panels the open screen adds to the shell (before the Assistant, so they sit left of it): set on mount, cleared on unmount.
import {
  createElement,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
  type ReactPortal
} from 'react'
import { createPortal } from 'react-dom'
import type { WorkbenchPanel } from '@/widgets/workbench-shell/ui/Dock'

let panels: WorkbenchPanel[] = []
const listeners = new Set<() => void>()

export function setScreenPanels(next: WorkbenchPanel[]): void {
  panels = next
  listeners.forEach((l) => l())
}

export const clearScreenPanels = (): void => setScreenPanels([])

export function subscribeScreenPanels(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const getScreenPanels = (): WorkbenchPanel[] => panels

export const useScreenPanels = (): WorkbenchPanel[] =>
  useSyncExternalStore(subscribeScreenPanels, getScreenPanels)

export interface PortalHost {
  content: ReactElement
  portal: (children: ReactNode) => ReactPortal | null
}

/** A stable dock-panel host element and portal renderer so a screen can draw into a shell dock. */
export function usePortalHost(className = 'flex h-full min-h-0 flex-col'): PortalHost {
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [content] = useState(() => createElement('div', { ref: setHost, className }))
  return {
    content,
    portal: (children) => (host ? createPortal(children, host) : null)
  }
}

/** Registers a screen's dock panels while mounted and clears them on unmount. */
export function useRegisterScreenPanels(next: WorkbenchPanel[]): void {
  useEffect(() => {
    setScreenPanels(next)
  }, [next])
  useEffect(() => clearScreenPanels, [])
}

/** Registers a single static dock panel and returns a function that portals its content into the dock. */
export function usePortalPanel(
  panel: Omit<WorkbenchPanel, 'content'>,
  className?: string
): (children: ReactNode) => ReactPortal | null {
  const { content, portal } = usePortalHost(className)
  const [registered] = useState<WorkbenchPanel[]>(() => [{ ...panel, content }])
  useRegisterScreenPanels(registered)
  return portal
}
