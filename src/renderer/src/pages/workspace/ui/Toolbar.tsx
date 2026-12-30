import type { ReactElement, Ref } from 'react'
import { Link } from '@tanstack/react-router'
import {
  Box,
  Camera,
  Columns2,
  Diff as ChangesIcon,
  Drone,
  MoreHorizontal,
  Pyramid,
  Rocket
} from 'lucide-react'
import { BetaBadge } from '@/shared/ui/primitives/badge'
import { Button } from '@/shared/ui/primitives/button'
import { IconButton } from '@/shared/ui/primitives/icon-button'
import { Shortcut } from '@/shared/ui/primitives/kbd'
import { Toggle } from '@/shared/ui/primitives/toggle'
import { Tip } from '@/shared/ui/common/Tip'
import { SegmentedControl, SegmentedControlItem } from '@/shared/ui/primitives/toggle-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/shared/ui/primitives/select'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/shared/ui/primitives/dropdown-menu'
import { COMMAND_IDS, useCommandKeys } from '@/shared/lib/commands'
import { ariaKeyShortcuts, formatKeysText } from '@/shared/lib/keys'
import { versionName, type BuildVersion } from '@/entities/build/model/workspace'
import { FREE_CAMERA_HINT } from '@/entities/viewer/lib/free-camera'
import { setFreeCamera, setPerspective, useProjection } from '@/entities/viewer/model/projection'
import type { ComparisonMode } from '@/widgets/version-compare/ui/Compare'

export type WorkspaceView = '3d' | 'compare'

const VIEW_ITEMS = [
  { id: '3d', label: '3D', icon: Box, commandId: COMMAND_IDS.workspaceView3d, keys: '1' },
  {
    id: 'compare',
    label: 'Compare',
    icon: Columns2,
    commandId: COMMAND_IDS.workspaceCompare,
    keys: '2'
  }
] as const
const MODE_ITEMS = [
  {
    id: 'side-by-side',
    label: 'Side by side',
    icon: Columns2,
    commandId: COMMAND_IDS.workspaceCompare,
    keys: '2'
  },
  {
    id: 'changes',
    label: 'Highlight changes',
    icon: ChangesIcon,
    commandId: COMMAND_IDS.workspaceCompareChanges,
    keys: '3'
  }
] as const
const fold = '@max-[68.75rem]:sr-only'

function IconSegment({
  item
}: {
  item: (typeof VIEW_ITEMS)[number] | (typeof MODE_ITEMS)[number]
}): ReactElement {
  const keys = useCommandKeys(item.commandId, item.keys)
  return (
    <Tip
      side="bottom"
      label={
        <>
          {item.label}
          {keys && <Shortcut keys={keys} />}
        </>
      }
    >
      <SegmentedControlItem
        value={item.id}
        aria-label={item.label}
        aria-keyshortcuts={ariaKeyShortcuts(keys)}
        className="flex-none"
      >
        <item.icon aria-hidden="true" />
      </SegmentedControlItem>
    </Tip>
  )
}

function VersionSelect({
  label,
  value,
  versions,
  pinned,
  empty,
  onChange
}: {
  label: string
  value: string
  versions: BuildVersion[]
  /** The version set as main, marked in the menu. */
  pinned?: string
  empty: string
  onChange: (path: string) => void
}): ReactElement {
  return (
    <Select value={value} onValueChange={onChange} disabled={!versions.length}>
      <SelectTrigger size="sm" aria-label={label} className="w-40 font-mono @max-[30rem]:w-32">
        <SelectValue placeholder={empty} />
      </SelectTrigger>
      <SelectContent>
        {versions.map((v) => (
          <SelectItem
            key={v.path}
            value={v.path}
            description={v.path === pinned && 'Main version'}
            className="font-mono"
          >
            {versionName(v.path)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function WorkspaceToolbar({
  buildId,
  name,
  onUpgradeTarget,
  canUpgradeTarget,
  versions,
  version,
  onVersion,
  main,
  pinned,
  onSetMain,
  view,
  onView,
  mode,
  onMode,
  base,
  onBase,
  canRender,
  onRender,
  canLatestRender,
  onLatestRender,
  canDraft,
  onDraft,
  onDraftSettings,
  canImport,
  onImport,
  onPublish,
  canDelete,
  onDelete,
  moreRef,
  onMenuCloseFocus
}: {
  buildId: string
  name: string
  onUpgradeTarget: () => void
  canUpgradeTarget: boolean
  versions: BuildVersion[]
  version: BuildVersion | null
  onVersion: (path: string) => void
  main: BuildVersion | null
  /** Path of the version set as main; undefined while it is just the newest. */
  pinned?: string
  onSetMain: () => void
  view: WorkspaceView
  onView: (view: WorkspaceView) => void
  mode: ComparisonMode
  onMode: (mode: ComparisonMode) => void
  base: { path: string } | null
  onBase: (path: string) => void
  canRender: boolean
  onRender: () => void
  canLatestRender: boolean
  onLatestRender: () => void
  canDraft: boolean
  onDraft: () => void
  onDraftSettings: () => void
  canImport: boolean
  onImport: () => void
  /** Absent while the site takes no builds. */
  onPublish?: () => void
  canDelete: boolean
  onDelete: () => void
  moreRef: Ref<HTMLButtonElement>
  /** True when a dialog opened from the menu takes focus instead of the More button. */
  onMenuCloseFocus: () => boolean
}): ReactElement {
  const others = versions.filter((v) => v.path !== version?.path)
  const perspective = useProjection((s) => s.projection === 'perspective')
  const freeCamera = useProjection((s) => s.freeCamera)
  const renderKeys = useCommandKeys(COMMAND_IDS.buildRender, 'Ctrl+Shift+E')
  const latestRenderKeys = useCommandKeys(COMMAND_IDS.buildLatestRender, 'Ctrl+Shift+L')
  const draftKeys = useCommandKeys(COMMAND_IDS.buildDraft, 'Ctrl+Enter')
  return (
    <div className="@container shrink-0 border-b border-border-subtle bg-surface-panel">
      <div className="flex min-h-12 flex-wrap items-center gap-2 px-3 py-1.5">
        <h1 className="sr-only">{name}</h1>
        <VersionSelect
          label="Version"
          value={version?.path ?? ''}
          versions={versions}
          pinned={pinned}
          empty="No versions yet"
          onChange={onVersion}
        />
        <SegmentedControl
          size="sm"
          aria-label="Build view"
          value={view}
          onValueChange={(v) => onView(v as WorkspaceView)}
        >
          {VIEW_ITEMS.map((item) => (
            <IconSegment key={item.id} item={item} />
          ))}
        </SegmentedControl>
        {view === '3d' && (
          <>
            <Tip label="Perspective">
              <Toggle
                size="sm"
                aria-label="Perspective"
                pressed={perspective}
                onPressedChange={setPerspective}
              >
                <Pyramid aria-hidden="true" />
              </Toggle>
            </Tip>
            <Tip label={`Free camera: ${FREE_CAMERA_HINT}`}>
              <Toggle
                size="sm"
                aria-label="Free camera"
                pressed={freeCamera}
                onPressedChange={setFreeCamera}
              >
                <Drone aria-hidden="true" />
              </Toggle>
            </Tip>
          </>
        )}
        {view === 'compare' && (
          <SegmentedControl
            size="sm"
            aria-label="Comparison mode"
            value={mode}
            onValueChange={(v) => onMode(v as ComparisonMode)}
          >
            {MODE_ITEMS.map((item) => (
              <IconSegment key={item.id} item={item} />
            ))}
          </SegmentedControl>
        )}
        {view === 'compare' && mode === 'changes' && (
          <>
            <span className={`text-sm text-fg-secondary ${fold}`} aria-hidden="true">
              Compare with
            </span>
            <VersionSelect
              label="Compare with"
              value={base?.path ?? ''}
              versions={others}
              pinned={pinned}
              empty="No other versions"
              onChange={onBase}
            />
          </>
        )}
        <span className="flex-1" />
        <Tip
          side="bottom"
          label={
            <>
              Render &amp; export images
              {renderKeys && <Shortcut keys={renderKeys} />}
            </>
          }
        >
          <Button
            size="sm"
            variant="outline"
            disabled={!canRender}
            aria-keyshortcuts={ariaKeyShortcuts(renderKeys)}
            onClick={onRender}
          >
            <Camera aria-hidden="true" />
            <span className={fold}>Render</span>
          </Button>
        </Tip>
        <Button size="sm" variant="primary" asChild>
          <Link
            to="/build/$name/ship"
            params={{ name: buildId }}
            search={{ version: version?.path === main?.path ? undefined : version?.path }}
          >
            <Rocket aria-hidden="true" /> Export
          </Link>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton ref={moreRef} size="icon-sm" label="More build actions">
              <MoreHorizontal aria-hidden="true" />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="min-w-56"
            onCloseAutoFocus={(event) => {
              if (onMenuCloseFocus()) event.preventDefault()
            }}
          >
            {onPublish && (
              <>
                <DropdownMenuItem disabled={!version} onSelect={onPublish}>
                  Publish <BetaBadge className="ms-auto" />
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem disabled={!canDraft} onSelect={onDraft}>
              Generate draft
              {draftKeys && (
                <DropdownMenuShortcut>{formatKeysText(draftKeys)}</DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!canLatestRender} onSelect={onLatestRender}>
              Open latest render
              {latestRenderKeys && (
                <DropdownMenuShortcut>{formatKeysText(latestRenderKeys)}</DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onDraftSettings}>Draft settings</DropdownMenuItem>
            <DropdownMenuItem disabled={!canImport} onSelect={onImport}>
              Import schematic
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!canUpgradeTarget} onSelect={onUpgradeTarget}>
              Change version
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={!version} onSelect={onSetMain}>
              {version && version.path === pinned ? 'Unset main version' : 'Set as main version'}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" disabled={!canDelete} onSelect={onDelete}>
              Delete selected version
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}
