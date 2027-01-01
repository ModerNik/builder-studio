import { useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { buildUrl } from '@/shared/lib/urls'
import { useMinecraftPack } from '@/entities/settings/model/settings'
import { DEFAULT_MINECRAFT_VERSION } from '@shared/minecraft'
import { useContainerWidth } from '@/shared/lib/layout'
import { cn } from '@/shared/lib/utils'
import { ViewerStage } from '@/entities/viewer/ui/ViewerOverlay'
import { PackStatusCard } from '@/entities/viewer/ui/ViewerCards'
import {
  BuildViewer,
  type Cell,
  type Marker,
  type ViewerHit,
  type ViewerPick,
  type ViewerPin
} from '@/entities/viewer/ui/BuildViewer'
import { createViewSync } from '@/entities/viewer/model/view-sync'
import type { ViewName } from '@/entities/viewer/model/look'

export interface GridFile {
  path: string // repo-relative .litematic
  mtime: number
  minecraftVersion?: string
}

const sameCell = (a: Cell, b: Cell): boolean => a.every((v, i) => v === b[i])

function GridCell({
  file,
  view,
  gizmoTarget,
  clipY,
  onViewChange,
  onPick,
  sync,
  markers,
  pins = [],
  ghost,
  overlay,
  gizmoCell
}: {
  file: GridFile
  view: ViewName
  gizmoTarget?: HTMLElement | null
  clipY: number | null
  onViewChange?: (view: ViewName) => void
  onPick?: (p: ViewerPick) => void
  sync: ReturnType<typeof createViewSync>
  markers?: Marker[]
  pins?: ViewerPin[]
  ghost?: ReactNode
  overlay?: ReactNode
  gizmoCell: boolean
}): ReactElement {
  const minecraftVersion = file.minecraftVersion ?? DEFAULT_MINECRAFT_VERSION
  const pack = useMinecraftPack(minecraftVersion)
  const [hovered, setHovered] = useState<Cell | null>(null)
  const onHover = (hit: ViewerHit | null): void =>
    setHovered((old) => (hit && old && sameCell(hit.cell, old) ? old : (hit?.cell ?? null)))
  const over = ghost ? hovered : null
  const box = useMemo(() => over && [{ min: over, max: over, tone: 'hover' as const }], [over])
  return (
    <ViewerStage key={file.path} className="min-h-0 min-w-0">
      {pack.data ? (
        <BuildViewer
          src={buildUrl(file.path, Math.round(file.mtime))}
          pack={pack.data}
          view={view}
          onViewChange={onViewChange}
          gizmoTarget={gizmoTarget}
          clipY={clipY}
          markers={markers}
          pins={
            over && !pins.some((p) => sameCell(p.cell, over))
              ? [...pins, { key: 'ghost', cell: over, node: ghost }]
              : pins
          }
          editBoxes={box ?? undefined}
          onPick={onPick}
          onHover={onPick && onHover}
          shared
          sync={sync}
        />
      ) : (
        <PackStatusCard version={minecraftVersion} loading={pack.isLoading} error={pack.error} />
      )}
      <div
        className={cn(
          'pointer-events-none absolute top-(--viewer-inset) right-(--viewer-inset) left-(--viewer-inset) z-floating flex flex-wrap items-start gap-2 *:pointer-events-auto',
          gizmoCell && 'right-[calc(var(--viewer-gizmo-size)+2*var(--viewer-inset))]'
        )}
      >
        {overlay}
      </div>
    </ViewerStage>
  )
}

export function ViewerGrid({
  files,
  view,
  clipY = null,
  markers,
  pins,
  ghost,
  onPick,
  onViewChange,
  gizmoTarget,
  overlay
}: {
  files: GridFile[]
  view: ViewName
  clipY?: number | null
  markers?: (path: string) => Marker[]
  pins?: (path: string) => ViewerPin[]
  /** Follows the hovered block, which is outlined, to show what a click would add there. */
  ghost?: ReactNode
  /** A left click on a block. */
  onPick?: (path: string, p: { cell: Cell; state: string | undefined }) => void
  onViewChange?: (view: ViewName) => void
  /** One axis gizmo for the grid, drawn into this element; without it the last viewer draws its own. */
  gizmoTarget?: HTMLElement | null
  overlay?: (path: string) => ReactNode
}): ReactElement {
  const sync = useMemo(() => createViewSync(), [])
  const box = useRef<HTMLDivElement>(null)
  const width = useContainerWidth(box)
  const n = files.length
  const columns = n <= 2 ? n || 1 : width > 1600 ? n : 2
  // the cell under the axis gizmo keeps its overlay clear of it
  const gizmoCell = !onViewChange ? -1 : gizmoTarget === undefined ? n - 1 : columns - 1
  return (
    <div
      ref={box}
      className="grid h-full auto-rows-fr gap-px bg-border-subtle"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {files.map((f, i) => (
        <GridCell
          key={f.path}
          file={f}
          view={view}
          onViewChange={i === n - 1 ? onViewChange : undefined}
          gizmoTarget={gizmoTarget}
          clipY={clipY}
          markers={markers?.(f.path)}
          pins={pins?.(f.path)}
          ghost={ghost}
          onPick={onPick && ((p) => p.button === 0 && onPick(f.path, p))}
          sync={sync}
          overlay={overlay?.(f.path)}
          gizmoCell={i === gizmoCell}
        />
      ))}
    </div>
  )
}
