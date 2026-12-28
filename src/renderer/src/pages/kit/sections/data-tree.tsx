import { useState, type ReactElement } from 'react'
import { Bot, Box, FileCode, GripVertical, Pencil, X } from 'lucide-react'
import { IconButton } from '@/shared/ui/primitives/icon-button'
import { Input } from '@/shared/ui/primitives/input'
import { TreeList, type TreeItem } from '@/shared/ui/data/TreeList'
import { StatusDot } from '@/shared/ui/status/StatusDot'
import { Cell, Grid, Sub, Touch } from '../composites-demo'

export const meta = { group: 'Data display', title: 'Tree list' }

const PARTS: TreeItem[] = [
  {
    id: 'keep',
    label: 'keep',
    icon: Box,
    meta: '2,940',
    detail: 'build.py:41  c.op("keep")',
    children: [
      { id: 'keep/walls', label: 'walls', icon: Box, meta: '1,612', detail: 'build.py:48' },
      {
        id: 'keep/roof',
        label: 'roof',
        icon: Box,
        meta: '688',
        detail: 'build.py:88',
        children: [
          { id: 'keep/roof/ridge', label: 'ridge', icon: Box, meta: '52', detail: 'build.py:97' },
          {
            id: 'keep/roof/dormers',
            label: 'dormers',
            icon: Box,
            meta: '144',
            detail: 'build.py:104'
          }
        ]
      },
      { id: 'keep/stair', label: 'spiral stair', icon: Box, meta: '640', detail: 'build.py:120' }
    ]
  },
  {
    id: 'gatehouse',
    label: 'gatehouse',
    icon: Box,
    meta: '1,204',
    detail: 'build.py:150',
    children: [
      {
        id: 'gatehouse/portcullis',
        label: 'portcullis',
        icon: Box,
        meta: '36',
        detail: 'build.py:171'
      }
    ]
  },
  { id: '-', label: 'Untagged blocks', icon: FileCode, meta: '17' }
]

const SUBAGENTS: TreeItem[] = [
  {
    id: 'critic',
    label: 'render-critic: judge v3 against the brief',
    icon: Bot,
    meta: <StatusDot state="done" />,
    children: [
      { id: 'critic/1', label: 'Read out/v3_3d/sheet.png', meta: <StatusDot state="done" /> },
      { id: 'critic/2', label: 'Searched build.py for "roof"', meta: <StatusDot state="done" /> }
    ]
  },
  {
    id: 'explore',
    label: 'Explore: find the gatehouse helpers',
    icon: Bot,
    meta: <StatusDot state="running" />,
    children: [
      { id: 'explore/1', label: 'Searched lib/ for "gate"', meta: <StatusDot state="running" /> }
    ]
  }
]

const rowActions = (name: string): ReactElement => (
  <>
    <IconButton label={`Rename ${name}`} size="icon-xs" tabIndex={-1} className="text-fg-muted">
      <Pencil aria-hidden />
    </IconButton>
    <IconButton label={`Delete ${name}`} size="icon-xs" tabIndex={-1} className="text-fg-muted">
      <X aria-hidden />
    </IconButton>
  </>
)

const EDITABLE: TreeItem[] = [
  { id: 'rest', label: 'inner ring', icon: GripVertical, meta: '59,023' },
  { id: 'dragged', label: 'rim (dragged)', icon: GripVertical, meta: '13,948' },
  { id: 'target', label: 'outer ring (drop target)', icon: GripVertical, meta: '71,111' },
  { id: 'edit', label: 'middle ring', icon: GripVertical, meta: '64,788' },
  { id: 'taken', label: 'east landing', icon: GripVertical, meta: '371' }
].map((item) => ({
  ...item,
  actions: rowActions(item.label),
  edit:
    item.id === 'edit' ? (
      <Input aria-label="Subregion name" defaultValue={item.label} />
    ) : item.id === 'taken' ? (
      <Input
        aria-label="Subregion name, taken"
        aria-invalid
        defaultValue="rim"
        trailing={<span className="text-danger-text">Name already used</span>}
      />
    ) : undefined
}))

export default function DataTree(): ReactElement {
  const [selected, setSelected] = useState<string[]>(['keep/roof'])
  const select = (id: string, add: boolean): void =>
    setSelected((s) => (add ? (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]) : [id]))
  return (
    <Sub
      title="TreeList"
      note="Parts and subagents. Arrows move and open, Home/End jump, Enter selects, Space or Ctrl/Shift-click adds to the selection."
    >
      <Grid min="20rem">
        <Cell label={`Parts of v3 (${selected.length} selected)`}>
          <TreeList
            items={PARTS}
            label="Parts of v3"
            selected={selected}
            onSelect={select}
            defaultExpanded={['keep', 'keep/roof']}
          />
        </Cell>
        <Cell label="Subagents, read-only">
          <TreeList items={SUBAGENTS} label="Subagents" defaultExpanded={['critic', 'explore']} />
        </Cell>
        <Cell label="Row actions, inline name, drag and drop states">
          <TreeList
            items={EDITABLE}
            label="Subregions"
            rowProps={(id) => ({
              draggable: id !== 'edit' && id !== 'taken',
              className:
                id === 'dragged'
                  ? 'cursor-grab opacity-50'
                  : id === 'target'
                    ? 'cursor-grab bg-primary-subtle outline-2 -outline-offset-2 outline-dashed outline-primary-solid'
                    : 'cursor-grab'
            })}
          />
        </Cell>
        <Cell label="Touch density">
          <Touch>
            <TreeList
              items={PARTS}
              label="Parts of v3, touch"
              selected={selected}
              onSelect={select}
            />
          </Touch>
        </Cell>
      </Grid>
    </Sub>
  )
}
