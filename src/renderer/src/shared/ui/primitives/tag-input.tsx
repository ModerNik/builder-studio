import * as React from 'react'
import { PlusIcon } from 'lucide-react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { cn } from '@/shared/lib/utils'
import { isTag, toTag } from '@/shared/lib/tags'
import { RemovableChip } from '@/shared/ui/primitives/chip'
import { useFieldControl } from '@/shared/ui/primitives/field'
import { inputSurface } from '@/shared/ui/primitives/input'
import { menuContent, menuItem } from '@/shared/ui/primitives/menu-styles'
import { Popover, PopoverContent } from '@/shared/ui/primitives/popover'

type TagInputProps = {
  tags: readonly string[]
  onTagsChange: (tags: string[]) => void
  /** The text being typed. The owner has it to look up suggestions and to add it when the form is sent. */
  text: string
  onTextChange: (text: string) => void
  /** Tags other people use, offered when they start with the text. */
  suggestions?: readonly string[]
  max?: number
}

function TagInput({
  tags,
  onTagsChange,
  text,
  onTextChange,
  suggestions = [],
  max = Infinity
}: TagInputProps): React.ReactElement {
  const listId = React.useId()
  const field = useFieldControl({} as React.ComponentProps<'input'>)
  const input = React.useRef<HTMLInputElement>(null)
  const [at, setAt] = React.useState(-1)
  const [focused, setFocused] = React.useState(false)
  const [closed, setClosed] = React.useState(false)

  const typed = toTag(text)
  const found = typed ? suggestions.filter((t) => t.startsWith(typed) && !tags.includes(t)) : []
  const own = isTag(typed) && !found.includes(typed) && !tags.includes(typed)
  const rows = own ? [...found, typed] : found
  const open = focused && !closed && rows.length > 0

  const change = (next: string): void => {
    if (next.includes(',')) {
      // a pasted list: what can't be a tag stays in the field
      const parts = next.split(',').map(toTag).filter(Boolean)
      onTagsChange([...new Set([...tags, ...parts.filter(isTag)])].slice(0, max))
      next = parts.filter((t) => !isTag(t)).join(', ')
    }
    onTextChange(next)
    setAt(-1)
    setClosed(false)
  }
  const add = (tag: string): void => {
    if (!isTag(tag)) return
    if (!tags.includes(tag)) onTagsChange([...tags, tag])
    change('')
  }

  return (
    <Popover open={open}>
      <PopoverPrimitive.Anchor asChild>
        <div
          data-slot="tag-input"
          onClick={(e) => e.target === e.currentTarget && input.current?.focus()}
          className={cn(
            inputSurface,
            'flex min-h-(--density-control) cursor-text flex-wrap items-center gap-1 p-1 has-[input:focus-visible]:outline-(length:--focus-width) has-[input:focus-visible]:outline-offset-(--focus-offset) has-[input:focus-visible]:outline-focus has-[input[aria-invalid=true]]:border-danger-solid has-[input[aria-invalid=true]:focus-visible]:outline-danger-solid'
          )}
        >
          {tags.map((t) => (
            <RemovableChip
              key={t}
              className="h-6.5"
              onRemove={() => {
                onTagsChange(tags.filter((x) => x !== t))
                input.current?.focus()
              }}
            >
              {t}
            </RemovableChip>
          ))}
          <input
            {...field}
            ref={input}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={open && at >= 0 ? `${listId}-${at}` : undefined}
            autoComplete="off"
            value={text}
            readOnly={tags.length >= max}
            placeholder={
              tags.length >= max ? '' : tags.length ? 'Add a tag' : 'For example: desert, temple'
            }
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={(e) => change(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault()
                add(rows[at] ?? typed)
              } else if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault()
                const step = e.key === 'ArrowDown' ? 1 : -1
                setAt(
                  at < 0 && step < 0 ? rows.length - 1 : (at + step + rows.length) % rows.length
                )
              } else if (open && e.key === 'Escape') {
                // closes the list, not the dialog around the field
                e.stopPropagation()
                setClosed(true)
              } else if (e.key === 'Backspace' && !text) onTagsChange(tags.slice(0, -1))
            }}
            className="h-6.5 min-w-24 flex-1 bg-transparent px-1 text-(length:--density-text) outline-none placeholder:text-fg-muted"
          />
        </div>
      </PopoverPrimitive.Anchor>
      <PopoverContent
        align="start"
        role="presentation"
        className={cn(menuContent, 'w-(--radix-popover-trigger-width)')}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onEscapeKeyDown={() => setClosed(true)}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <div role="listbox" id={listId} aria-label="Tag suggestions">
          {rows.map((tag, i) => (
            <div
              key={tag}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === at}
              data-highlighted={i === at || undefined}
              className={menuItem}
              onMouseEnter={() => setAt(i)}
              onMouseDown={(e) => {
                e.preventDefault()
                add(tag)
              }}
            >
              {own && i === rows.length - 1 ? (
                <>
                  <PlusIcon aria-hidden /> New tag “{tag}”
                </>
              ) : (
                tag
              )}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export { TagInput, type TagInputProps }
