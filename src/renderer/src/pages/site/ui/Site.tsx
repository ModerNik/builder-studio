import { useState, type ReactElement, type ReactNode } from 'react'
import { useNavigate, useParams } from '@tanstack/react-router'
import {
  ArrowDownToLine,
  BrickWall,
  Camera,
  Compass,
  FolderOpen,
  Globe,
  Lock,
  LockOpen,
  MapPin,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Sun,
  User
} from 'lucide-react'
import type { WorldDimension } from '@shared/api'
import { DEFAULT_MINECRAFT_VERSION } from '@shared/minecraft'
import { useBuild } from '@/entities/build/model/builds'
import { errorText, mainVersionOf, versionName } from '@/entities/build/model/workspace'
import { useMinecraftPack, useSettings } from '@/entities/settings/model/settings'
import { ClipHeightControl } from '@/entities/viewer/ui/ViewerControls'
import { ViewerToolbar, ViewerToolbarSeparator } from '@/entities/viewer/ui/ViewerOverlay'
import { boxDimensions, formatOriginLine, normalizeBox } from '@/entities/world-map/model/placement'
import type { Box2D, CameraMode, PlacementMode, Vec3 } from '@/entities/world-map/model/types'
import { WorldMapViewport } from '@/entities/world-map/ui/WorldMapViewport'
import { openRenderStudio } from '@/features/render-studio/model/store'
import { buildUrl } from '@/shared/lib/urls'
import { CopyButton } from '@/shared/ui/common/CopyButton'
import { Tip } from '@/shared/ui/common/Tip'
import { ConfirmDestructive } from '@/shared/ui/feedback/ConfirmDestructive'
import { EmptyState } from '@/shared/ui/feedback/EmptyState'
import { LoadingState } from '@/shared/ui/feedback/LoadingState'
import { Button } from '@/shared/ui/primitives/button'
import { Field } from '@/shared/ui/primitives/field'
import { IconButton } from '@/shared/ui/primitives/icon-button'
import { Shortcut } from '@/shared/ui/primitives/kbd'
import { NumberField } from '@/shared/ui/primitives/number-field'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/primitives/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/shared/ui/primitives/select'
import { Skeleton } from '@/shared/ui/primitives/skeleton'
import { Toggle } from '@/shared/ui/primitives/toggle'
import { SegmentedControl, SegmentedControlItem } from '@/shared/ui/primitives/toggle-group'
import { usePortalPanel } from '@/widgets/workbench-shell/model/screenPanels'
import { useSiteLocation } from '../model/location'
import { useSiteResets } from '../model/storage'

const DIM_LABELS: Record<WorldDimension, string> = {
  overworld: 'Overworld',
  nether: 'Nether',
  end: 'End'
}

const AXES = [
  ['X', 'text-axis-x'],
  ['Y', 'text-axis-y'],
  ['Z', 'text-axis-z']
] as const

export function Site(): ReactElement {
  const { name } = useParams({ from: '/build/$name/site' })
  const resets = useSiteResets((s) => s[name] ?? 0)
  return <Location key={`${name}:${resets}`} name={name} />
}

function Location({ name }: { name: string }): ReactElement {
  const navigate = useNavigate()
  const build = useBuild(name).data
  const settings = useSettings().data
  const target = build?.minecraftVersion ?? settings?.minecraftVersion ?? DEFAULT_MINECRAFT_VERSION
  const pack = useMinecraftPack(target)
  const versions = build?.versions ?? []

  const loc = useSiteLocation(name, target, versions, mainVersionOf(build))
  const [jumpOpen, setJumpOpen] = useState(false)
  const [jumpX, setJumpX] = useState(0)
  const [jumpZ, setJumpZ] = useState(0)

  const railPortal = usePortalPanel({
    id: 'site-inspector',
    side: 'right',
    title: 'Inspector',
    icon: SlidersHorizontal,
    keys: 'Ctrl+I',
    scope: 'site',
    size: '--dock-editor',
    defaultOpen: true
  })

  const listed = loc.worlds.data ?? []
  const worldName =
    loc.worldInfo.data?.name ??
    listed.find((w) => w.path === loc.world)?.name ??
    loc.world.split(/[\\/]/).pop() ??
    ''
  const loadingWorlds = !loc.world && (loc.savedMetaPending || loc.worlds.isPending)
  const noWorlds = loc.worlds.isSuccess && !loc.savedMetaPending && !listed.length && !loc.world
  const needsWorldChoice =
    !loc.world && !loc.savedMetaPending && !loc.worlds.isPending && listed.length > 0
  const areaNorm = loc.areaBox ? normalizeBox(loc.areaBox) : null
  const areaDims = areaNorm ? boxDimensions(areaNorm) : null
  const originLine = formatOriginLine(loc.effectiveOrigin)
  const buildSrc =
    loc.mode === 'build' && loc.activeVersionPath ? buildUrl(loc.activeVersionPath) : null
  const topLayer = Math.max(loc.buildHeight - 1, 0)

  const groundBadge = loc.groundStats ? `Y ${loc.groundStats.min}–${loc.groundStats.max}` : null

  const renderInWorld = (): void => {
    if (!loc.source || !loc.activeVersionPath) return
    openRenderStudio({
      build: name,
      versionPath: loc.activeVersionPath,
      initialView: loc.cameraMode === 'top' ? 'top' : 'iso_se',
      initialProjection: loc.cameraMode === '3d' ? 'perspective' : 'isometric',
      initialClipY: loc.clipY,
      world: { source: loc.source, origin: loc.origin, rotation: loc.rotation, margin: loc.margin }
    })
  }

  const updateOriginAxis = (idx: 0 | 1 | 2, val: number | null): void => {
    if (val === null || !Number.isFinite(val)) return
    const next: Vec3 = [...loc.origin]
    next[idx] = Math.round(val)
    loc.setOrigin(next)
  }

  const updateAreaCorner = (idx: 0 | 1 | 2 | 3, val: number | null): void => {
    if (!areaNorm || val === null || !Number.isFinite(val)) return
    const next: Box2D = [...areaNorm]
    next[idx] = Math.round(val)
    loc.setAreaBox(next)
  }

  const rail = (
    <div className="@container flex h-full min-h-0 flex-col bg-surface-panel">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3.5">
        {!loc.world ? (
          <div className="flex flex-1 flex-col items-start justify-center gap-3 text-sm text-fg-secondary">
            <p>Choose a Minecraft world to inspect terrain and configure placement settings.</p>
            <Button size="sm" variant="outline" onClick={() => loc.pickWorldFolder()}>
              <FolderOpen /> Choose world folder
            </Button>
          </div>
        ) : (
          <>
            {loc.hasDrafts && (
              <SegmentedControl
                size="sm"
                aria-label="Placement mode"
                value={loc.mode}
                onValueChange={(v) => v && loc.setMode(v as PlacementMode)}
                className="grid w-full grid-cols-2"
              >
                <SegmentedControlItem value="area">Terrain area</SegmentedControlItem>
                <SegmentedControlItem value="build">Place build</SegmentedControlItem>
              </SegmentedControl>
            )}

            <div className="flex items-center gap-1.5">
              <Select
                value={loc.dimension}
                onValueChange={(v) => loc.setDimension(v as WorldDimension)}
                disabled={loc.availableDimensions.length <= 1}
              >
                <SelectTrigger size="sm" aria-label="Dimension" className="min-w-0 flex-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {loc.availableDimensions.map((d) => (
                    <SelectItem key={d} value={d}>
                      {DIM_LABELS[d]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <IconButton
                size="icon-sm"
                variant="outline"
                label="Choose world folder"
                onClick={() => loc.pickWorldFolder()}
              >
                <FolderOpen />
              </IconButton>
            </div>

            <hr className="border-border-subtle" />

            <div className="flex flex-col gap-3">
              {loc.mode === 'area' ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-fg-secondary">
                      Area{areaDims ? ` · ${areaDims[0]}×${areaDims[1]}` : ''}
                    </span>
                    {groundBadge && (
                      <span className="font-mono text-xs tabular-nums text-fg-muted">
                        {groundBadge}
                      </span>
                    )}
                  </div>
                  {areaNorm && (
                    <div className="grid grid-cols-1 gap-2 @[15rem]:grid-cols-2">
                      {(['x1', 'z1', 'x2', 'z2'] as const).map((key, i) => (
                        <NumberField
                          key={key}
                          size="sm"
                          aria-label={`Area ${key}`}
                          className="font-mono"
                          unit={key}
                          hideStepper
                          disabled={loc.locked}
                          value={areaNorm[i]}
                          onValueChange={(v) => updateAreaCorner(i as 0 | 1 | 2 | 3, v)}
                        />
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <>
                  {versions.length > 1 && loc.activeVersionPath && (
                    <Select value={loc.activeVersionPath} onValueChange={loc.setActiveVersionPath}>
                      <SelectTrigger
                        size="sm"
                        aria-label="Draft version"
                        className="w-full font-mono"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {versions.map((v) => (
                          <SelectItem key={v.path} value={v.path} className="font-mono">
                            {versionName(v.path)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-fg-secondary">Position</span>
                    {groundBadge && (
                      <span className="font-mono text-xs tabular-nums text-fg-muted">
                        {groundBadge}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-col gap-2">
                    {AXES.map(([axis, tone], i) => (
                      <div key={axis} className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className={`w-4 shrink-0 text-center font-mono text-xs font-semibold ${tone}`}
                        >
                          {axis}
                        </span>
                        <NumberField
                          size="sm"
                          aria-label={`Build ${axis}`}
                          className="min-w-0 flex-1 font-mono"
                          disabled={loc.locked}
                          value={loc.origin[i]}
                          onValueChange={(v) => updateOriginAxis(i as 0 | 1 | 2, v)}
                        />
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center justify-between gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      className="flex-1"
                      onClick={loc.snapToGround}
                      disabled={!loc.source || loc.locked}
                    >
                      <ArrowDownToLine /> Ground
                    </Button>
                    <div className="flex items-center gap-0.5">
                      <IconButton
                        size="icon-sm"
                        variant="outline"
                        label="Rotate counter-clockwise"
                        shortcut="Shift+R"
                        disabled={loc.locked}
                        onClick={() => loc.rotateBy(-90)}
                      >
                        <RotateCcw />
                      </IconButton>
                      <span className="w-9 text-center font-mono text-xs tabular-nums text-fg-secondary">
                        {loc.rotation}°
                      </span>
                      <IconButton
                        size="icon-sm"
                        variant="outline"
                        label="Rotate clockwise"
                        shortcut="R"
                        disabled={loc.locked}
                        onClick={() => loc.rotateBy(90)}
                      >
                        <RotateCw />
                      </IconButton>
                    </div>
                  </div>
                </>
              )}
              <Field label="Margin">
                <NumberField
                  aria-label="Terrain margin in blocks"
                  className="font-mono"
                  unit="blocks"
                  min={0}
                  value={loc.margin}
                  onValueChange={(v) => loc.setMargin(Math.max(0, Math.round(v ?? 0)))}
                />
              </Field>
            </div>

            <div className="flex items-center gap-1 rounded-lg border border-border-subtle bg-surface-sunken ps-2.5">
              <code className="min-w-0 flex-1 truncate font-mono text-xs tabular-nums text-fg">
                {originLine}
              </code>
              <CopyButton text={originLine} label="Copy ORIGIN" />
            </div>
          </>
        )}
      </div>

      <div className="border-t border-border-subtle p-3.5">
        <Button
          className="w-full"
          disabled={!loc.world || !loc.activeBox || !!loc.worldInfo.error}
          loading={loc.save.isPending}
          onClick={() => loc.save.mutate(false)}
        >
          {loc.save.isPending ? 'Saving' : 'Save location'}
        </Button>
      </div>
    </div>
  )

  return (
    <div className="relative flex h-full min-w-0 flex-1 bg-surface-viewer">
      <h1 className="sr-only">Location</h1>

      {loadingWorlds ? (
        <div className="grid size-full place-items-center p-6">
          <LoadingState label="Loading worlds" className="w-full max-w-md" />
        </div>
      ) : noWorlds ? (
        <WorldPickerState
          title="No Minecraft worlds found"
          primaryPick
          onPickFolder={() => loc.pickWorldFolder()}
          extra={
            <Button
              variant="outline"
              onClick={() => void navigate({ to: '/settings', search: { section: 'minecraft' } })}
            >
              Settings
            </Button>
          }
        />
      ) : needsWorldChoice ? (
        <WorldPickerState
          title="Choose a Minecraft world"
          message="Select a world save to explore terrain and place this build. Your choice and settings are remembered automatically."
          worlds={listed}
          selectLabel="Choose world"
          selectPlaceholder="Choose world"
          selectWidth="w-56"
          onSelectWorld={loc.setWorld}
          onPickFolder={() => loc.pickWorldFolder()}
        />
      ) : loc.worldInfo.error ? (
        <WorldPickerState
          title="Could not read world"
          message={errorText(loc.worldInfo.error)}
          worlds={listed}
          selectLabel="Switch world"
          selectPlaceholder="Switch to another save"
          selectWidth="w-48"
          onSelectWorld={loc.setWorld}
          onPickFolder={() => loc.pickWorldFolder()}
        />
      ) : (
        <WorldMapViewport
          source={loc.source}
          pack={pack.data ?? null}
          cameraMode={loc.cameraMode}
          onCameraModeChange={loc.setCameraMode}
          lighting={loc.lighting}
          mode={loc.mode}
          areaBox={loc.areaBox}
          onAreaBoxChange={loc.setAreaBox}
          origin={loc.origin}
          onOriginChange={loc.setOrigin}
          rotation={loc.rotation}
          onRotate={loc.rotateBy}
          margin={loc.margin}
          locked={loc.locked}
          buildSrc={buildSrc}
          clipY={loc.clipY}
          onBuildSize={loc.setBuildSize}
          flyTo={loc.flyTo}
          onGroundStats={loc.setGroundStats}
          onHeightLookup={loc.setHeightLookup}
        >
          <ViewerToolbar label="World map controls">
            {loc.worlds.isPending ? (
              <Skeleton className="h-7 w-36" />
            ) : (
              <Select
                value={loc.world}
                onValueChange={loc.setWorld}
                disabled={!listed.length && !loc.world}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="World"
                  className="h-7 w-40 border-0 bg-transparent shadow-none"
                >
                  <SelectValue placeholder="Choose world" />
                </SelectTrigger>
                <SelectContent>
                  {loc.world && !listed.some((w) => w.path === loc.world) && (
                    <SelectItem value={loc.world}>{worldName}</SelectItem>
                  )}
                  {listed.map((w) => (
                    <SelectItem key={w.path} value={w.path}>
                      {w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            <ViewerToolbarSeparator />

            <SegmentedControl
              size="sm"
              aria-label="Camera mode"
              value={loc.cameraMode}
              onValueChange={(v) => v && loc.setCameraMode(v as CameraMode)}
            >
              <Tip
                side="bottom"
                label={
                  <>
                    3D perspective <Shortcut keys="1" />
                  </>
                }
              >
                <SegmentedControlItem value="3d">3D</SegmentedControlItem>
              </Tip>
              <Tip
                side="bottom"
                label={
                  <>
                    Isometric <Shortcut keys="2" />
                  </>
                }
              >
                <SegmentedControlItem value="iso">Iso</SegmentedControlItem>
              </Tip>
              <Tip
                side="bottom"
                label={
                  <>
                    Top-down 2D <Shortcut keys="3" />
                  </>
                }
              >
                <SegmentedControlItem value="top">2D</SegmentedControlItem>
              </Tip>
            </SegmentedControl>

            <ViewerToolbarSeparator />

            {loc.worldInfo.data?.spawn && loc.dimension === 'overworld' && (
              <IconButton
                size="icon-sm"
                variant="ghost"
                label="Jump to world spawn"
                onClick={loc.jumpToSpawn}
              >
                <Compass />
              </IconButton>
            )}
            {loc.worldInfo.data?.player &&
              (!loc.worldInfo.data.playerDimension ||
                loc.worldInfo.data.playerDimension === loc.dimension) && (
                <IconButton
                  size="icon-sm"
                  variant="ghost"
                  label="Jump to player position"
                  onClick={loc.jumpToPlayer}
                >
                  <User />
                </IconButton>
              )}

            <Popover
              open={jumpOpen}
              onOpenChange={(open) => {
                if (open) {
                  setJumpX(loc.effectiveOrigin[0])
                  setJumpZ(loc.effectiveOrigin[2])
                }
                setJumpOpen(open)
              }}
            >
              <PopoverTrigger asChild>
                <IconButton size="icon-sm" variant="ghost" label="Jump to coordinates">
                  <MapPin />
                </IconButton>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-60 p-3">
                <form
                  className="flex flex-col gap-2.5"
                  onSubmit={(e) => {
                    e.preventDefault()
                    loc.jumpToCoords(jumpX, jumpZ)
                    setJumpOpen(false)
                  }}
                >
                  <div className="grid grid-cols-2 gap-2">
                    <NumberField
                      size="sm"
                      aria-label="Jump X"
                      unit="X"
                      hideStepper
                      className="font-mono"
                      value={jumpX}
                      onValueChange={(v) => setJumpX(Math.round(v ?? 0))}
                    />
                    <NumberField
                      size="sm"
                      aria-label="Jump Z"
                      unit="Z"
                      hideStepper
                      className="font-mono"
                      value={jumpZ}
                      onValueChange={(v) => setJumpZ(Math.round(v ?? 0))}
                    />
                  </div>
                  <Button type="submit" size="sm" className="w-full">
                    Go
                  </Button>
                </form>
              </PopoverContent>
            </Popover>

            <ViewerToolbarSeparator />

            <Tip side="bottom" label={loc.lighting === 'sun' ? 'Sun lighting' : 'Game lighting'}>
              <Toggle
                size="sm"
                aria-label="Sun lighting"
                pressed={loc.lighting === 'sun'}
                onPressedChange={(on) => loc.setLighting(on ? 'sun' : 'game')}
              >
                <Sun />
              </Toggle>
            </Tip>

            {loc.dimension === 'nether' && (
              <Tip
                side="bottom"
                label={
                  loc.netherRoof ? 'Hide bedrock roof and above' : 'Show bedrock roof and above'
                }
              >
                <Toggle
                  size="sm"
                  aria-label="Bedrock roof and above"
                  pressed={loc.netherRoof}
                  onPressedChange={loc.setNetherRoof}
                >
                  <BrickWall />
                </Toggle>
              </Tip>
            )}

            <Tip side="bottom" label={loc.locked ? 'Unlock position' : 'Lock position'}>
              <Toggle
                size="sm"
                aria-label="Lock position"
                pressed={loc.locked}
                onPressedChange={loc.setLocked}
              >
                {loc.locked ? <Lock /> : <LockOpen />}
              </Toggle>
            </Tip>

            {buildSrc && loc.source && (
              <>
                <ViewerToolbarSeparator />
                <IconButton
                  size="icon-sm"
                  variant="ghost"
                  label="Render in this world"
                  onClick={renderInWorld}
                >
                  <Camera />
                </IconButton>
              </>
            )}
          </ViewerToolbar>

          {loc.mode === 'build' && buildSrc && loc.buildHeight > 1 && (
            <div className="pointer-events-none absolute top-[calc(var(--viewer-gizmo-size)+2*var(--viewer-inset))] right-(--viewer-inset) bottom-(--viewer-inset) z-floating flex *:pointer-events-auto">
              <ClipHeightControl
                orientation="vertical"
                value={loc.clipY === null ? topLayer : Math.min(loc.clipY, topLayer)}
                min={0}
                max={topLayer}
                onChange={(y) => loc.setClipY(y >= topLayer ? null : y)}
              />
            </div>
          )}
        </WorldMapViewport>
      )}

      {railPortal(rail)}

      <ConfirmDestructive
        open={loc.confirmOverwrite}
        onOpenChange={loc.setConfirmOverwrite}
        title="Overwrite terrain.npz?"
        action="Overwrite"
        onConfirm={() => loc.save.mutate(true)}
      >
        <p>
          Replace builds/{name}/data/terrain.npz with the new selection (
          {loc.activeBox
            ? `${loc.activeBox[0]}, ${loc.activeBox[1]} to ${loc.activeBox[2]}, ${loc.activeBox[3]}`
            : ''}
          , margin {loc.margin})?
        </p>
      </ConfirmDestructive>
    </div>
  )
}

function WorldPickerState(p: {
  title: string
  message?: string
  worlds?: readonly { path: string; name: string }[]
  selectLabel?: string
  selectPlaceholder?: string
  selectWidth?: string
  primaryPick?: boolean
  onSelectWorld?: (path: string) => void
  onPickFolder: () => void
  extra?: ReactNode
}): ReactElement {
  return (
    <div className="grid size-full place-items-center p-6">
      <EmptyState icon={Globe} size="panel" title={p.title}>
        {p.message && <p className="text-sm text-fg-secondary">{p.message}</p>}
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          {p.worlds && p.worlds.length > 0 && p.onSelectWorld && (
            <Select value="" onValueChange={p.onSelectWorld}>
              <SelectTrigger aria-label={p.selectLabel} className={p.selectWidth}>
                <SelectValue placeholder={p.selectPlaceholder} />
              </SelectTrigger>
              <SelectContent>
                {p.worlds.map((w) => (
                  <SelectItem key={w.path} value={w.path}>
                    {w.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Button variant={p.primaryPick ? 'default' : 'outline'} onClick={p.onPickFolder}>
            <FolderOpen /> Choose world folder
          </Button>
          {p.extra}
        </div>
      </EmptyState>
    </div>
  )
}
