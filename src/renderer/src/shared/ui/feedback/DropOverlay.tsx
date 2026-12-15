import type { ReactElement } from 'react'
import { Upload } from 'lucide-react'
import { cn } from '@/shared/lib/utils'

export function DropOverlay({
  active,
  label,
  detail,
  className
}: {
  active: boolean
  label: string
  detail?: string
  className?: string
}): ReactElement | null {
  if (!active) return null
  return (
    <div
      aria-hidden="true"
      data-state="open"
      className={cn(
        'motion-fade pointer-events-none absolute inset-1 z-[2] flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-primary-solid bg-surface-panel/90 p-4 text-center',
        className
      )}
    >
      <span className="flex items-center gap-2 text-base font-medium text-primary-text">
        <Upload aria-hidden className="size-4" />
        {label}
      </span>
      {detail && <span className="text-sm text-fg-secondary">{detail}</span>}
    </div>
  )
}
