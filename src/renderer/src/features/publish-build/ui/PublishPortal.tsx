// Mounted in Shell; the dialog, and Render Studio's drawing code it uses, load the first time it opens.
import { lazy, Suspense, type ReactElement } from 'react'
import { usePublish } from '../model/store'

const LazyPublish = lazy(() => import('./PublishHost').then((m) => ({ default: m.PublishHost })))

export function PublishPortal(): ReactElement | null {
  const open = usePublish((s) => s.target !== null)
  if (!open) return null
  return (
    <Suspense fallback={null}>
      <LazyPublish />
    </Suspense>
  )
}
