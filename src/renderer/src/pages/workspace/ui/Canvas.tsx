import { type ReactElement, type ReactNode, type Ref } from 'react'
import { Link } from '@tanstack/react-router'
import { Box, FolderX, Play } from 'lucide-react'
import { Button } from '@/shared/ui/primitives/button'
import { Shortcut } from '@/shared/ui/primitives/kbd'
import { COMMAND_IDS, useCommandKeys } from '@/shared/lib/commands'
import { EmptyState } from '@/shared/ui/feedback/EmptyState'
import { ErrorState } from '@/shared/ui/feedback/ErrorState'
import { LoadingState } from '@/shared/ui/feedback/LoadingState'
import { ClipHeightControl, PartsToolbar } from '@/entities/viewer/ui/ViewerControls'
import { PackStatusCard } from '@/entities/viewer/ui/ViewerCards'
import { ViewerStage } from '@/entities/viewer/ui/ViewerOverlay'
import { setFps, type VersionAnalysis } from '@/pages/workspace/model/analysis'
import { DEFAULT_MINECRAFT_VERSION } from '@shared/minecraft'
import { setPartsProgress, usePartsProgress } from '@/entities/parts/model/parts-progress'
import { PartsProgress } from '@/entities/parts/ui/PartsProgress'
import {
  BuildViewer,
  type Cell,
  type ViewerCamera,
  type ViewerStats
} from '@/entities/viewer/ui/BuildViewer'
import type { ViewName } from '@/entities/viewer/model/look'
import type { Section } from '@/entities/availability/model/setupIssues'
import type { BlockEditor } from '@/widgets/block-editor/model/editor'
import { ToolHud } from '@/widgets/block-editor/ui/ToolHud'
import { ToolRail } from '@/widgets/block-editor/ui/ToolRail'

const settingsLink = (section: Section, label = 'Open Settings'): ReactNode => (
  <Button variant="outline" asChild>
    <Link to="/settings" search={{ section }}>
      {label}
    </Link>
  </Button>
)

export function CanvasState({
  name,
  error,
  loading,
  missing,
  empty,
  onRetry,
  canDraft,
  onDraft,
  onDraftSettings
}: {
  name: string
  error: unknown
  loading: boolean
  missing: boolean
  empty: boolean
  onRetry: () => void
  canDraft: boolean
  onDraft: () => void
  onDraftSettings: () => void
}): ReactElement | null {
  const draftKeys = useCommandKeys(COMMAND_IDS.buildDraft, 'Ctrl+Enter')
  if (error)
    return (
      <ErrorState
        layout="centered"
        title="Builds could not be loaded"
        error={error}
        onRetry={onRetry}
        action={settingsLink('general')}
      >
        Check your project folder in Settings, then try again.
      </ErrorState>
    )
  if (loading)
    return <LoadingState label={`Loading ${name}`} className="m-auto w-full max-w-md p-4" />
  if (missing)
    return (
      <EmptyState
        icon={FolderX}
        title="This build is no longer in your project folder"
        variant="error"
      >
        It was moved, renamed or deleted outside Builder Studio.
      </EmptyState>
    )
  if (empty)
    return (
      <EmptyState
        icon={Box}
        variant="first-run"
        title="No versions yet"
        action={
          <Button variant="primary" disabled={!canDraft} onClick={onDraft}>
            <Play aria-hidden="true" /> Generate draft {draftKeys && <Shortcut keys={draftKeys} />}
          </Button>
        }
        secondary={
          <Button variant="outline" onClick={onDraftSettings}>
            Draft settings…
          </Button>
        }
      >
        A draft builds a first version of {name} from its code.
      </EmptyState>
    )
  return null
}

export function Stage3D({
  a,
  view,
  onViewChange,
  clipY,
  onClip,
  height,
  focus,
  onStats,
  onAsk,
  edit,
  freeCamera,
  cameraRef,
  paused = false
}: {
  a: VersionAnalysis
  view: ViewName
  onViewChange: (view: ViewName) => void
  clipY: number | null
  onClip: (y: number | null) => void
  height: number
  focus: { cell: Cell; t: number } | null
  onStats: (stats: ViewerStats) => void
  onAsk: () => void
  edit: BlockEditor
  freeCamera: boolean
  cameraRef: Ref<ViewerCamera>
  paused?: boolean
}): ReactElement {
  const top = Math.max(height - 1, 0)
  const minecraftVersion = a.minecraftVersion ?? DEFAULT_MINECRAFT_VERSION
  const hint = a.partsView && !a.selected.length && !a.partsBusy
  return (
    <ViewerStage>
      {a.pack ? (
        <BuildViewer
          src={a.source}
          pack={a.pack}
          view={view}
          onViewChange={onViewChange}
          clipY={clipY}
          markers={a.markers}
          focus={focus}
          overlays={a.overlays}
          hideBuild={a.hideBuild}
          onPick={edit.view.onPick}
          onHover={edit.view.onHover}
          edits={edit.view.edits}
          origin={a.origin}
          editBoxes={edit.view.editBoxes}
          onStroke={edit.view.onStroke}
          ghost={edit.view.ghost}
          measure={edit.view.measure}
          transform={edit.view.transform}
          onReader={edit.view.onReader}
          onStats={onStats}
          onFps={setFps}
          shared
          freeCamera={freeCamera}
          cameraRef={cameraRef}
          paused={paused}
          onOverlayProgress={(key, progress) =>
            setPartsProgress(`view:${a.source}:${key}`, progress)
          }
        />
      ) : (
        <PackStatusCard version={minecraftVersion} loading={a.packLoading} error={a.packError} />
      )}
      {a.pack && edit.blocked === null && (
        <ToolRail
          tool={edit.tool}
          onTool={edit.setTool}
          canUndo={edit.history.cursor > 0}
          canRedo={edit.history.cursor < edit.history.edits.length}
          onUndo={edit.undo}
          onRedo={edit.redo}
        />
      )}
      {a.pack && edit.hud && <ToolHud {...edit.hud} />}
      {a.canParts && (!a.parts.isFetched || !!a.partList?.length || a.partsFailed) && (
        // pointer-events-none: clicks between the overlays reach the build
        <div className="pointer-events-none absolute top-(--viewer-inset) right-[calc(var(--viewer-gizmo-size)+2*var(--viewer-inset))] left-[calc(var(--viewer-inset)+var(--viewer-rail-size))] z-floating flex flex-wrap items-center gap-1.5 *:pointer-events-auto">
          <PartsToolbar
            colorBy={a.partsView ? 'parts' : 'blocks'}
            onColorBy={(v) => a.setPartsView(v === 'parts')}
            isolate={a.isolate}
            onIsolate={a.setIsolate}
            selected={a.names.length}
            onAttach={onAsk}
            onClear={() => a.setSelected([])}
          />
          {hint && (
            <span className="viewer-overlay px-2 py-1 text-xs text-fg-secondary">
              Click a part to select it · Shift-click to add
            </span>
          )}
          <PartsStatus a={a} />
          {a.partsFailed && (
            <span role="alert" className="viewer-overlay px-2 py-1 text-xs text-danger-text">
              Parts could not be shown.
            </span>
          )}
        </div>
      )}
      {/* hidden, not unmounted, while a version loads: the bar stays open across versions */}
      <div
        hidden={height <= 1}
        className="pointer-events-none absolute top-[calc(var(--viewer-gizmo-size)+2*var(--viewer-inset))] right-(--viewer-inset) bottom-(--viewer-inset) z-floating flex *:pointer-events-auto"
      >
        <ClipHeightControl
          orientation="vertical"
          value={clipY ?? top}
          min={0}
          max={Math.max(top, 1)}
          onChange={(y) => onClip(y >= top ? null : y)}
        />
      </div>
    </ViewerStage>
  )
}

function PartsStatus({ a }: { a: VersionAnalysis }): ReactElement | null {
  const viewKey = `view:${a.source}:${a.overlays.map((o) => o.src).join('\n')}`
  const progress = usePartsProgress(
    (s) => s.entries[viewKey] ?? a.progressKeys.map((key) => s.entries[key]).find(Boolean)
  )
  if (progress) return <PartsProgress progress={progress} />
  return a.partsBusy ? <PartsProgress progress={{ stage: 'waiting', fraction: null }} /> : null
}
