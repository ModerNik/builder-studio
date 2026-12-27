import { useState, type ReactElement } from 'react'
import { RotateCcw } from 'lucide-react'
import type { PartInfo } from '@shared/api'
import { Button } from '@/shared/ui/primitives/button'
import { Field } from '@/shared/ui/primitives/field'
import { Input } from '@/shared/ui/primitives/input'
import { TreeList, type TreeItem } from '@/shared/ui/data/TreeList'
import { pickPart } from '@/entities/parts/model/parts'
import { moveParts, subregionsOf, type Split } from '../model/subregions'

const label = (part: PartInfo): string => (part.name === '-' ? 'Untagged blocks' : part.name)

/** The subregions an export will have, and the form that moves the selected parts into another one. */
export function Subregions({
  parts,
  moved,
  onMoved,
  disabled
}: {
  parts: PartInfo[]
  moved: Split['moved']
  onMoved: (moved: Split['moved']) => void
  disabled: boolean
}): ReactElement {
  const [selected, setSelected] = useState<string[]>([]) // tree ids: "group:<name>" or "part:<name>"
  const [name, setName] = useState('')
  const groups = subregionsOf(parts, moved)
  const items: TreeItem[] = groups.map((g) => ({
    id: `group:${g.name}`,
    label: g.name,
    meta: g.blocks.toLocaleString(),
    children: g.parts.map((p) => ({
      id: `part:${p.name}`,
      label: label(p),
      meta: p.blocks.toLocaleString()
    }))
  }))
  const names = groups.flatMap((g) =>
    g.parts
      .filter((p) => selected.includes(`group:${g.name}`) || selected.includes(`part:${p.name}`))
      .map((p) => p.name)
  )
  const to = name.trim()

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-fg-muted tabular-nums">
          {groups.length} {groups.length === 1 ? 'subregion' : 'subregions'} from {parts.length}{' '}
          {parts.length === 1 ? 'part' : 'parts'}
        </p>
        {Object.keys(moved).length > 0 && (
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => {
              onMoved({})
              setSelected([])
            }}
          >
            <RotateCcw aria-hidden="true" /> Reset to automatic
          </Button>
        )}
      </div>
      <TreeList
        items={items}
        label="Subregions"
        selected={selected}
        onSelect={(id, add) => setSelected((s) => pickPart(s, id, add))}
        className="max-h-80 overflow-y-auto rounded-lg border border-border-default p-1"
      />
      <form
        className="flex flex-col gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          if (!names.length || !to) return
          onMoved(moveParts(parts, moved, names, to))
          setSelected([])
          setName('')
        }}
      >
        <Field
          label="Move selected to subregion"
          hint="Select subregions or parts (Ctrl+click for several), then enter a new name or an existing one."
        >
          <div className="flex gap-2">
            <Input
              value={name}
              disabled={disabled}
              onChange={(e) => setName(e.target.value)}
              placeholder="Subregion name"
            />
            <Button type="submit" variant="outline" disabled={disabled || !names.length || !to}>
              {names.length
                ? `Move ${names.length} ${names.length === 1 ? 'part' : 'parts'}`
                : 'Move'}
            </Button>
          </div>
        </Field>
      </form>
    </div>
  )
}
