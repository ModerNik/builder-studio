import * as React from 'react'
import { Loader2Icon } from 'lucide-react'
import { cn } from '@/shared/lib/utils'

function Spinner({
  className,
  label = 'Loading',
  ...props
}: React.ComponentProps<'svg'> & { label?: string }): React.ReactElement {
  return (
    <Loader2Icon
      data-slot="spinner"
      role="status"
      aria-label={label}
      className={cn('size-4 shrink-0 animate-spin motion-reduce:animate-none', className)}
      {...props}
    />
  )
}

export { Spinner }
