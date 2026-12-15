import * as React from 'react'
import { cn } from '@/shared/lib/utils'

function Skeleton({ className, ...props }: React.ComponentProps<'div'>): React.ReactElement {
  return (
    <div
      data-slot="skeleton"
      aria-hidden
      className={cn(
        'animate-pulse rounded-md bg-surface-hover motion-reduce:animate-none',
        className
      )}
      {...props}
    />
  )
}

export { Skeleton }
