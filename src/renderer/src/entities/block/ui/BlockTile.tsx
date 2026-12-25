import type { ComponentProps, ReactElement } from 'react'
import { X } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { Swatch } from '@/shared/ui/data/values'
import { useBlockIcon, type Painter } from '../model/icons'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/shared/ui/primitives/tooltip'

export function BlockIcon({
  icons,
  state,
  color,
  className
}: {
  icons?: Painter
  state?: string
  color?: string | null
  className?: string
}): ReactElement {
  const icon = useBlockIcon(icons, state)
  return icon ? (
    <img
      src={icon}
      alt=""
      draggable={false}
      className={cn('size-full object-contain [image-rendering:pixelated]', className)}
    />
  ) : (
    <Swatch color={color} size="md" className={className} />
  )
}

export function BlockTile({
  label,
  icons,
  state,
  color,
  selected = false,
  onRemove,
  className,
  ...props
}: Omit<ComponentProps<'button'>, 'children' | 'color'> & {
  label: string
  icons?: Painter
  /** The block state to draw from `icons`; the color shows until then. */
  state?: string
  color?: string | null
  selected?: boolean
  /** Shows a × on hover; the owner handles Delete on the focused tile. */
  onRemove?: () => void
}): ReactElement {
  const tile = (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={selected}
          aria-keyshortcuts={onRemove ? 'Delete' : undefined}
          className={cn(
            'focus-ring flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-surface-viewer p-1 transition-[background-color,box-shadow] duration-fast ease-standard can-hover:bg-surface-hover aria-pressed:shadow-[inset_0_0_0_1.5px_var(--primary-solid)]',
            onRemove ? 'size-full' : className
          )}
          {...props}
        >
          <BlockIcon icons={icons} state={state} color={color} />
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
  if (!onRemove) return tile
  // a sibling of the tile, since a button can't hold a button
  return (
    <div className={cn('group/tile relative size-9 shrink-0', className)}>
      {tile}
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Remove ${label}`}
        onClick={onRemove}
        className="absolute -end-1 -top-1 hidden size-4 cursor-pointer items-center justify-center rounded-full border border-border-default bg-surface-active text-fg group-hover/tile:flex can-hover:bg-surface-hover"
      >
        <X aria-hidden="true" className="size-2.5" />
      </button>
    </div>
  )
}
