import { useEffect, useRef, useState, type DragEvent, type ReactElement } from 'react'
import { flushSync } from 'react-dom'
import { GripVertical, Pencil, Plus, RotateCcw, X } from 'lucide-react'
import { toast } from 'sonner'
import type { PartInfo } from '@shared/api'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/primitives/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from '@/shared/ui/primitives/context-menu'
import { IconButton } from '@/shared/ui/primitives/icon-button'
import { Input } from '@/shared/ui/primitives/input'
import { TreeList, type TreeItem } from '@/shared/ui/data/TreeList'
import { pickPart } from '@/entities/parts/model/parts'
import {
  moveParts,
  replaceSubregion,
  subregionsOf,
  UNASSIGNED,
  type Split
} from '../model/subregions'

const DRAG_TYPE = 'application/x-builder-studio-part' // private: other drop targets ignore it
const label = (name: string): string => (name === '-' ? 'Untagged blocks' : name)

/** Names a new or renamed subregion: Enter or leaving the field saves, Escape cancels. */
function NameInput({
  initial = '',
  taken,
  onClose
}: {
  initial?: string
  taken: string[]
  /** `name` is null when nothing changed; `byKey` is false when the pointer already moved focus elsewhere. */
  onClose: (name: string | null, byKey: boolean) => void
}): ReactElement {
  const [value, setValue] = useState(initial)
  const closed = useRef(false) // removing the focused input can blur it
  const name = value.trim()
  const duplicate = name !== initial && taken.includes(name)
  const close = (save: boolean, byKey: boolean): void => {
    if (closed.current) return
    closed.current = true
    onClose(save && name && name !== initial && !duplicate ? name : null, byKey)
  }
  return (
    <Input
      autoFocus
      aria-label="Subregion name"
      placeholder="Subregion name"
      aria-invalid={duplicate || undefined}
      value={value}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => close(true, false)}
      onKeyDown={(e) => {
        if ((e.key !== 'Escape' && e.key !== 'Enter') || e.nativeEvent.isComposing) return
        e.preventDefault() // closing moves focus, and the key would press whatever gets it
        if (e.key === 'Escape') close(false, true)
        else if (!duplicate) close(true, true)
      }}
      trailing={
        <span role="alert" className="text-danger-text">
          {duplicate && 'Name already used'}
        </span>
      }
    />
  )
}

/** The subregions an export will have. Parts are dragged between them, or moved from the row's context menu. */
export function Subregions({
  parts,
  split,
  onSplit,
  disabled
}: {
  parts: PartInfo[]
  split: Split
  onSplit: (split: Split) => void
  disabled: boolean
}): ReactElement {
  const root = useRef<HTMLDivElement>(null)
  const afterMenu = useRef<(() => void) | null>(null) // runs once the menu has given focus back
  const undo = useRef<string | number | null>(null) // the toast whose Undo restores an earlier split
  const [picks, setPicks] = useState<string[]>([]) // part names
  const [expanded, setExpanded] = useState<string[]>([])
  const [naming, setNaming] = useState<string | null>(null) // the subregion being renamed, '' for a new one
  const [menu, setMenu] = useState<string | null>(null) // tree id of the row the context menu is for
  const [drag, setDrag] = useState<{ names: string[]; group?: string } | null>(null)
  const [over, setOver] = useState<string | null>(null)

  const dismissUndo = (): void => {
    if (undo.current !== null) toast.dismiss(undo.current)
    undo.current = null
  }
  useEffect(() => dismissUndo, [])

  const selected = picks.filter((name) => parts.some((p) => p.name === name)) // a new draft can drop parts
  const all = subregionsOf(parts, split)
  const groups = all.filter((g) => g.name !== UNASSIGNED)
  const unassigned = all.find((g) => g.name === UNASSIGNED)
  const taken = [...groups.map((g) => g.name), UNASSIGNED]
  const groupOf = (part: string): string | undefined =>
    all.find((g) => g.parts.some((p) => p.name === part))?.name
  const picked = (part: string): string[] => (selected.includes(part) ? selected : [part])

  /** Applies `next` and moves focus to a subregion's row ('' for the New button): the focused element may be gone
   *  or sorted elsewhere. */
  const apply = (next: Split, focus?: string): void => {
    dismissUndo() // it would drop this change too
    flushSync(() => onSplit(next))
    if (focus === undefined) return
    const row = root.current?.querySelector<HTMLElement>(
      focus ? `[role=treeitem][data-drop="${CSS.escape(focus)}"]` : '[data-new]'
    )
    row?.focus()
  }
  const move = (names: string[], to: string): void => {
    apply(moveParts(parts, split, names, to), to)
    setPicks([])
  }
  /** Deletes a subregion, or merges it into `to`. Both are hard to redo by hand, so they offer Undo. */
  const remove = (name: string, to = UNASSIGNED): void => {
    const i = groups.findIndex((g) => g.name === name)
    const next = to === UNASSIGNED ? (groups[i + 1] ?? groups[i - 1])?.name : to
    apply(replaceSubregion(parts, split, name, to), next ?? '')
    undo.current = toast(to === UNASSIGNED ? `Deleted ${name}` : `Merged ${name} into ${to}`, {
      action: { label: 'Undo', onClick: () => onSplit(split) }
    })
  }
  const endNaming = (name: string | null, byKey: boolean): void => {
    const from = naming
    setNaming(null)
    const next =
      name === null
        ? split
        : from
          ? replaceSubregion(parts, split, from, name)
          : { ...split, empty: [...split.empty, name] }
    if (name && from)
      setExpanded((ids) => ids.map((id) => (id === `group:${from}` ? `group:${name}` : id)))
    if (name !== null || byKey) apply(next, byKey ? (name ?? from ?? '') : undefined)
  }

  const partItem = (p: PartInfo): TreeItem => ({
    id: `part:${p.name}`,
    label: label(p.name),
    icon: GripVertical,
    meta: p.blocks.toLocaleString()
  })
  const items = groups.map((g): TreeItem => ({
    id: `group:${g.name}`,
    label: g.name,
    icon: GripVertical,
    meta: g.parts.length ? g.blocks.toLocaleString() : 'Empty',
    edit: naming === g.name && <NameInput initial={g.name} taken={taken} onClose={endNaming} />,
    actions: (
      <>
        <IconButton
          label={`Rename ${g.name}`}
          shortcut="F2"
          size="icon-xs"
          tabIndex={-1}
          disabled={disabled}
          className="text-fg-muted hover:text-fg"
          onClick={() => setNaming(g.name)}
        >
          <Pencil aria-hidden="true" />
        </IconButton>
        <IconButton
          label={`Delete ${g.name}`}
          shortcut="Delete"
          size="icon-xs"
          tabIndex={-1}
          disabled={disabled}
          className="text-fg-muted hover:text-fg"
          onClick={() => remove(g.name)}
        >
          <X aria-hidden="true" />
        </IconButton>
      </>
    ),
    children: g.parts.map((p) => ({
      ...partItem(p),
      // lines the counts up with the subregions' two buttons
      actions: <span className="w-[calc(2*var(--density-control-xs))]" />
    }))
  }))

  const rowProps = (
    id: string
  ): ReturnType<NonNullable<Parameters<typeof TreeList>[0]['rowProps']>> => {
    const isGroup = id.startsWith('group:')
    const name = id.slice(id.indexOf(':') + 1)
    const group = isGroup ? name : groupOf(name)
    const names = isGroup
      ? (groups.find((g) => g.name === name)?.parts ?? []).map((p) => p.name)
      : picked(name)
    const canDrag = !disabled && names.length > 0 && !(isGroup && naming === name)
    return {
      'data-drop': group,
      draggable: canDrag,
      onDragStart: (e) => {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData(DRAG_TYPE, '')
        if (!isGroup && !selected.includes(name)) setPicks([name])
        setDrag({ names, group: isGroup ? name : undefined })
      },
      onDragEnd: endDrag,
      onContextMenu: () => setMenu(id),
      onKeyDown: (e) => {
        if (!isGroup || disabled || e.target !== e.currentTarget) return
        if (e.key === 'F2') setNaming(name)
        else if (e.key === 'Delete') remove(name)
        else return
        e.preventDefault()
      },
      className: cn(
        canDrag && 'cursor-grab',
        drag && (isGroup ? drag.group === name : drag.names.includes(name)) && 'opacity-50',
        isGroup &&
          over === name &&
          'bg-primary-subtle outline-2 -outline-offset-2 outline-dashed outline-primary-solid'
      )
    }
  }

  const dropTarget = (e: DragEvent): string | null => {
    if (disabled || !drag || !e.dataTransfer.types.includes(DRAG_TYPE)) return null
    const to = (e.target as Element).closest<HTMLElement>('[data-drop]')?.dataset.drop
    return to !== undefined && drag.names.some((n) => groupOf(n) !== to) ? to : null
  }
  function endDrag(): void {
    setDrag(null)
    setOver(null)
  }

  const select = (id: string, add: boolean): void => {
    if (id.startsWith('part:')) setPicks((s) => pickPart(s, id.slice(5), add))
    else setExpanded((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))
  }
  const treeProps = {
    selected: selected.map((name) => `part:${name}`),
    onSelect: select,
    rowProps
  }
  const menuGroup = menu?.startsWith('group:') ? menu.slice(6) : null
  const menuParts = menu?.startsWith('part:') ? picked(menu.slice(5)) : []
  const later = (action: () => void): void => {
    afterMenu.current = action
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild disabled={disabled}>
        <div
          ref={root}
          className="flex flex-col gap-3"
          onContextMenu={(e) => {
            // only rows have a menu, and not while their name is edited
            const target = e.target as Element
            if (!target.closest('[role=treeitem]') || target.closest('input')) e.preventDefault()
          }}
          onDragOver={(e) => {
            const to = dropTarget(e)
            if (to !== over) setOver(to)
            if (to !== null) e.preventDefault()
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null)
          }}
          onDrop={(e) => {
            const to = dropTarget(e)
            if (!drag || to === null) return
            e.preventDefault()
            if (drag.group !== undefined) remove(drag.group, to)
            else move(drag.names, to)
            endDrag()
          }}
        >
          <div className="flex min-h-(--density-control-xs) items-center justify-between gap-2">
            <p className="text-sm text-fg-muted">
              Drag parts between subregions. In game, Litematica lists them by name.
            </p>
            {(Object.keys(split.moved).length > 0 || split.empty.length > 0) && (
              <Button
                size="xs"
                variant="ghost"
                className="shrink-0"
                disabled={disabled}
                onClick={() => {
                  apply({ ...split, moved: {}, empty: [] }, '')
                  setPicks([])
                }}
              >
                <RotateCcw aria-hidden="true" /> Reset to automatic
              </Button>
            )}
          </div>

          <div className="rounded-lg border border-border-default p-1">
            <TreeList
              {...treeProps}
              items={items}
              label="Subregions"
              expanded={expanded}
              onExpandedChange={setExpanded}
              className="max-h-112 overflow-y-auto"
            />
            {naming === '' ? (
              <NameInput taken={taken} onClose={endNaming} />
            ) : (
              <Button
                data-new
                variant="ghost"
                className="w-full justify-start text-fg-secondary"
                disabled={disabled}
                onClick={() => setNaming('')}
              >
                <Plus aria-hidden="true" /> New subregion
              </Button>
            )}
          </div>

          <div
            data-drop={UNASSIGNED}
            className={cn(
              'flex flex-col rounded-lg border border-dashed border-border-strong p-1 transition-colors duration-fast',
              over === UNASSIGNED && 'border-primary-solid bg-primary-subtle'
            )}
          >
            <div className="px-2 py-1">
              <p className="text-sm font-medium text-fg-secondary">Unassigned parts</p>
              <p className={cn('text-sm', unassigned ? 'text-warning-text' : 'text-fg-muted')}>
                {unassigned
                  ? 'Drag these parts into a subregion before you export.'
                  : 'Drag parts here to set them aside while you sort them.'}
              </p>
            </div>
            {unassigned && (
              <TreeList
                {...treeProps}
                items={unassigned.parts.map(partItem)}
                label="Unassigned parts"
                className="max-h-60 overflow-y-auto"
              />
            )}
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        className="w-56"
        onCloseAutoFocus={(e) => {
          const action = afterMenu.current
          afterMenu.current = null
          if (!action) return
          e.preventDefault()
          action()
        }}
      >
        {menuGroup !== null && (
          <>
            <ContextMenuItem onSelect={() => later(() => setNaming(menuGroup))}>
              <Pencil aria-hidden="true" /> Rename
              <ContextMenuShortcut>F2</ContextMenuShortcut>
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => later(() => remove(menuGroup))}>
              <X aria-hidden="true" /> Delete
              <ContextMenuShortcut>Del</ContextMenuShortcut>
            </ContextMenuItem>
          </>
        )}
        {menuParts.length > 0 && (
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              {menuParts.length === 1 ? 'Move to' : `Move ${menuParts.length} parts to`}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {taken
                .filter((name) => menuParts.some((part) => groupOf(part) !== name))
                .map((name) => (
                  <ContextMenuItem key={name} onSelect={() => later(() => move(menuParts, name))}>
                    {name}
                  </ContextMenuItem>
                ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}
