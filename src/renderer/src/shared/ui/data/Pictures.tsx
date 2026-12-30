import { useState, type ReactElement } from 'react'
import { ArrowLeft, ArrowRight, Check, MoreHorizontal, Star, X } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { Badge } from '@/shared/ui/primitives/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/shared/ui/primitives/dropdown-menu'
import { IconButton } from '@/shared/ui/primitives/icon-button'
import { ImageMedia } from './ImageCards'

export interface Picture {
  id: string
  src: string
  label: string
}

/** One picture that can be chosen. `place` is where it is among the chosen ones, from 1, or 0. */
export function PictureTile({
  picture: { src, label },
  place,
  disabled,
  onToggle
}: {
  picture: Picture
  place: number
  disabled?: boolean
  onToggle: () => void
}): ReactElement {
  const on = place > 0
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={on ? `${label}, picture ${place}` : label}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        'focus-ring relative flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-xl border bg-surface-raised text-start disabled:cursor-not-allowed disabled:opacity-50',
        on
          ? 'border-primary-solid ring-1 ring-primary-solid'
          : 'border-border-default can-hover:border-border-strong'
      )}
    >
      <ImageMedia src={src} aspect="16 / 10" />
      <span
        aria-hidden
        className={cn(
          'absolute end-1.5 top-1.5 grid size-5 place-items-center rounded-full border',
          on
            ? 'border-primary-solid bg-primary-solid text-primary-on-solid'
            : 'border-border-strong bg-surface-overlay'
        )}
      >
        {on && <Check className="size-3" strokeWidth={3} />}
      </span>
      <span className="truncate px-2 py-1.5 text-xs text-fg-secondary">{label}</span>
    </button>
  )
}

/** The chosen pictures in the order people see them, the cover first. Drag them, or use the menu on each. */
export function PictureOrder({
  pictures,
  onChange
}: {
  pictures: readonly Picture[]
  onChange: (ids: string[]) => void
}): ReactElement {
  const [drag, setDrag] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const ids = pictures.map((p) => p.id)
  const move = (from: number, to: number): void => {
    const next = [...ids]
    next.splice(to, 0, ...next.splice(from, 1))
    onChange(next)
  }
  const end = (): void => {
    setDrag(null)
    setOver(null)
  }
  return (
    <ol className="grid grid-cols-3 gap-2 sm:grid-cols-5">
      {pictures.map(({ id, src, label }, i) => (
        <li
          key={id}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move'
            setDrag(i)
          }}
          onDragOver={(e) => {
            if (drag === null) return
            e.preventDefault()
            setOver(i)
          }}
          onDrop={(e) => {
            e.preventDefault()
            if (drag !== null && drag !== i) move(drag, i)
            end()
          }}
          onDragEnd={end}
          className={cn(
            'relative min-w-0 cursor-grab overflow-hidden rounded-xl border border-border-default',
            drag === i && 'opacity-50',
            drag !== null &&
              over === i &&
              drag !== i &&
              'outline-2 outline-primary-solid outline-dashed'
          )}
        >
          <ImageMedia src={src} alt={label} aspect="16 / 10" />
          <span className="absolute start-1.5 bottom-1.5">
            {i === 0 ? (
              <Badge>
                <Star aria-hidden /> Cover
              </Badge>
            ) : (
              <Badge
                variant="secondary"
                className="border-border-default bg-surface-overlay text-fg"
              >
                {i + 1}
              </Badge>
            )}
          </span>
          <span className="absolute end-1 top-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  size="icon-xs"
                  label={`Move or remove ${label}`}
                  className="border border-border-default bg-surface-overlay text-fg"
                >
                  <MoreHorizontal aria-hidden />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={i === 0} onSelect={() => move(i, 0)}>
                  <Star aria-hidden /> Make cover
                </DropdownMenuItem>
                <DropdownMenuItem disabled={i === 0} onSelect={() => move(i, i - 1)}>
                  <ArrowLeft aria-hidden /> Move earlier
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={i === pictures.length - 1}
                  onSelect={() => move(i, i + 1)}
                >
                  <ArrowRight aria-hidden /> Move later
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => onChange(ids.filter((x) => x !== id))}>
                  <X aria-hidden /> Remove
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </li>
      ))}
    </ol>
  )
}
