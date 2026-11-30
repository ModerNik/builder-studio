// A Minecraft block as a chip: its colour swatch, short id and count (the Editor, palettes, the kit).
import type { ReactElement } from 'react'
import { cn } from '@/shared/lib/utils'
import { Swatch } from './values'
import { splitState } from './blocks'

/** A block: swatch, short id in mono, optionally its properties and a count. The full state is the tooltip. */
export function BlockChip({
  state,
  color,
  count,
  showProps = false,
  className
}: {
  state: string
  color?: string | null
  count?: number
  showProps?: boolean
  className?: string
}): ReactElement {
  const { id, props } = splitState(state)
  return (
    <span
      className={cn(
        'inline-flex max-w-full min-w-0 items-center gap-1.5 font-mono text-sm',
        className
      )}
      title={state}
    >
      <Swatch color={color} />
      <span className="truncate">
        {id}
        {showProps && props && <span className="text-fg-muted">[{props}]</span>}
      </span>
      {count !== undefined && (
        <span className="ml-auto shrink-0 pl-2 text-fg-secondary tabular-nums">
          {count.toLocaleString('en-US')}
        </span>
      )}
    </span>
  )
}
