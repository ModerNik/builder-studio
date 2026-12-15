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

export function usePortalHost(className = 'flex h-full min-h-0 flex-col'): PortalHost {
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [content] = useState(() => createElement('div', { ref: setHost, className }))
  return {
    content,
    portal: (children) => (host ? createPortal(children, host) : null)
  }
}

export function useRegisterScreenPanels(next: WorkbenchPanel[]): void {
  useEffect(() => {
    setScreenPanels(next)
  }, [next])
  useEffect(() => clearScreenPanels, [])
}

export function usePortalPanel(
  panel: Omit<WorkbenchPanel, 'content'>,
  className?: string
): (children: ReactNode) => ReactPortal | null {
  const { content, portal } = usePortalHost(className)
  const [registered] = useState<WorkbenchPanel[]>(() => [{ ...panel, content }])
  useRegisterScreenPanels(registered)
  return portal
}
