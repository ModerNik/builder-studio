import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/primitives/popover'
import { IconButton } from '@/shared/ui/common/parts'
import { cn } from '@/shared/lib/utils'
import { focusRing } from '@/shared/ui/common/styles'

export type PinState = 'open' | 'selected' | 'resolved'

const FILL: Record<PinState, string> = {
  open: 'bg-pin-open text-pin-open-text ring-pin-open-ring',
  selected: 'bg-pin-selected text-pin-selected-text ring-pin-selected-ring',
  resolved: 'bg-pin-resolved text-pin-resolved-text ring-pin-resolved-ring'
}

// a speech bubble: its one square corner is the tip
const bubble =
  'grid size-6 shrink-0 place-items-center rounded-full rounded-bl-none font-mono text-xs font-semibold tabular-nums'
// the tip sits on the spot, in both reading directions
const onSpot = 'absolute -translate-y-full ring-2 shadow-md'

export function PinBadge({
  state = 'open',
  className,
  ...rest
}: ComponentProps<'span'> & { state?: PinState }): ReactElement {
  return <span className={cn(bubble, FILL[state], className)} {...rest} />
}

/** The pin a click would drop here. */
export function PinGhost({ x = '0', y = '0' }: { x?: string; y?: string }): ReactElement {
  return (
    <PinBadge
      aria-hidden
      style={{ left: x, top: y }}
      className={cn(onSpot, 'pointer-events-none opacity-70')}
    >
      <Plus className="size-3.5" />
    </PinBadge>
  )
}

export function PinMarker({
  n,
  x = '0',
  y = '0',
  state,
  open,
  onOpenChange,
  where,
  note,
  onRemove
}: {
  n: number
  x?: string
  y?: string
  state: PinState
  open?: boolean
  onOpenChange?: (open: boolean) => void
  where: string
  note: ReactNode
  onRemove?: () => void
}): ReactElement {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Pin ${n}${state === 'resolved' ? ', resolved' : ''}: ${where}`}
          style={{ left: x, top: y }}
          className={cn(
            bubble,
            onSpot,
            'pointer-events-auto z-floating',
            // 44px hit area on touch without a bigger mark
            'after:absolute after:-inset-2.5 pointer-fine:after:-inset-1',
            'transition-colors duration-fast ease-standard',
            FILL[state],
            focusRing
          )}
        >
          {n}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        aria-label={`Pin ${n}`}
        updatePositionStrategy="always" // the pin moves with the camera
        className="w-64 space-y-2 p-3"
      >
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 font-mono text-xs break-words text-fg-muted">{where}</p>
          {onRemove && (
            <IconButton size="sm" icon={Trash2} label={`Remove pin ${n}`} onClick={onRemove} />
          )}
        </div>
        <div>{note}</div>
      </PopoverContent>
    </Popover>
  )
}
