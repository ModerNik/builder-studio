import {
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode
} from 'react'
import { ChevronRight, type LucideIcon } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { treeKey, visibleRows, type TreeNode } from './tree'

export type TreeItem = TreeNode & {
  icon?: LucideIcon
  meta?: ReactNode
  detail?: string
  /** Buttons at the row's end. Give them `tabIndex={-1}` and a key on the row: the tree is one tab stop. */
  actions?: ReactNode
  /** An input shown in place of the label. */
  edit?: ReactNode
  children?: TreeItem[]
}

export function TreeList({
  items,
  label,
  selected = [],
  onSelect,
  defaultExpanded = [],
  expanded: controlled,
  onExpandedChange,
  rowProps,
  className
}: {
  items: TreeItem[]
  label: string
  selected?: string[]
  onSelect?: (id: string, add: boolean) => void
  defaultExpanded?: string[]
  expanded?: string[]
  onExpandedChange?: (expanded: string[]) => void
  /** Extra props for a row, such as its drag handlers and keys. */
  rowProps?: (
    id: string
  ) => ComponentProps<'div'> & { [data: `data-${string}`]: string | undefined }
  className?: string
}): ReactElement {
  const [own, setOwn] = useState(defaultExpanded)
  const shown = controlled ?? own
  const expanded = useMemo(() => new Set(shown), [shown])
  const rows = useMemo(() => visibleRows(items, expanded), [items, expanded])
  const [focus, setFocus] = useState<string | null>(null)
  const refs = useRef(new Map<string, HTMLDivElement>())
  const chosen = new Set(selected)
  const current = rows.some((r) => r.node.id === focus) ? focus : (rows[0]?.node.id ?? null)

  const toggle = (id: string, show = !expanded.has(id)): void => {
    const next = show ? [...expanded, id] : [...expanded].filter((x) => x !== id)
    setOwn(next)
    onExpandedChange?.(next)
  }
  const moveTo = (id: string): void => {
    setFocus(id)
    refs.current.get(id)?.focus()
  }

  return (
    <div
      role="tree"
      aria-label={label}
      aria-multiselectable={onSelect ? true : undefined}
      className={cn('flex flex-col', className)}
      onKeyDown={(e) => {
        // keys typed in a row's input, its buttons or a menu opened from it are not the tree's
        if (!current || (e.target as Element).role !== 'treeitem' || e.defaultPrevented) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect?.(current, e.key === ' ' || e.ctrlKey || e.metaKey || e.shiftKey)
          return
        }
        const move = treeKey(rows, current, e.key, expanded)
        if (!move) return
        e.preventDefault()
        if (move.expand) toggle(move.expand, true)
        if (move.collapse) toggle(move.collapse, false)
        if (move.focus) moveTo(move.focus)
      }}
    >
      {rows.map(({ node, level, hasChildren }) => {
        const item = node as TreeItem
        const Icon = item.icon
        const open = expanded.has(item.id)
        const isSelected = chosen.has(item.id)
        const extra = rowProps?.(item.id)
        return (
          <div
            {...extra}
            key={item.id}
            ref={(el) => {
              if (el) refs.current.set(item.id, el)
              else refs.current.delete(item.id)
            }}
            role="treeitem"
            aria-level={level}
            aria-expanded={hasChildren ? open : undefined}
            aria-selected={onSelect ? isSelected : undefined}
            tabIndex={item.id === current ? 0 : -1}
            onFocus={() => setFocus(item.id)}
            onClick={(e) => onSelect?.(item.id, e.ctrlKey || e.metaKey || e.shiftKey)}
            style={{ paddingLeft: `calc(${level - 1} * 1rem + var(--space-1))` }}
            className={cn(
              'group flex min-h-(--density-row) items-center gap-1.5 rounded-md pr-2 select-none',
              'transition-colors duration-(--dur-fast) hover:bg-surface-hover',
              'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
              onSelect ? 'cursor-pointer' : 'cursor-default',
              isSelected && 'bg-primary-subtle text-fg hover:bg-primary-subtle',
              extra?.className
            )}
          >
            {hasChildren ? (
              <span
                aria-hidden
                onClick={(e) => {
                  e.stopPropagation()
                  toggle(item.id)
                }}
                className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm text-fg-muted hover:text-fg"
              >
                <ChevronRight
                  className={cn(
                    'size-3.5 transition-transform duration-(--dur-base)',
                    open && 'rotate-90'
                  )}
                />
              </span>
            ) : (
              <span aria-hidden className="size-5 shrink-0" />
            )}
            {Icon && (
              <Icon
                aria-hidden
                className={cn(
                  'size-3.5 shrink-0',
                  isSelected ? 'text-primary-text' : 'text-fg-muted'
                )}
              />
            )}
            {item.edit ? (
              <span className="min-w-0 flex-1" onClick={(e) => e.stopPropagation()}>
                {item.edit}
              </span>
            ) : (
              <span className="flex min-w-0 flex-1 flex-col py-1">
                <span className="truncate">{item.label}</span>
                {item.detail && (
                  <span className="truncate font-mono text-xs text-fg-muted">{item.detail}</span>
                )}
              </span>
            )}
            {item.meta !== undefined && (
              <span className="shrink-0 text-sm text-fg-muted tabular-nums">{item.meta}</span>
            )}
            {item.actions && (
              <span className="-mr-1 flex shrink-0" onClick={(e) => e.stopPropagation()}>
                {item.actions}
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}
