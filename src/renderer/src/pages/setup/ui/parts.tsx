import type { ReactElement, ReactNode } from 'react'
import { cn } from '@/shared/lib/utils'
import type { Settings } from '@shared/api'

export interface StepProps {
  form: Settings
  patch: (p: Partial<Settings>) => void
  act: (fn: () => Promise<void>) => Promise<void>
  save: () => Promise<void>
}

/** #setup-heading receives focus from Setup.tsx on step changes. */
export function StepHeader({
  eyebrow,
  title,
  children
}: {
  eyebrow?: string
  title: string
  children?: ReactNode
}): ReactElement {
  return (
    <div className="flex flex-col gap-2">
      {eyebrow && (
        <p
          className={cn(
            'text-sm font-medium',
            eyebrow.endsWith('Required') ? 'text-primary-text' : 'text-fg-muted'
          )}
        >
          {eyebrow}
        </p>
      )}
      <h1 id="setup-heading" tabIndex={-1} className="text-2xl font-semibold outline-none">
        {title}
      </h1>
      {children && <p className="text-pretty text-fg-secondary">{children}</p>}
    </div>
  )
}
