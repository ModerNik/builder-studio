import { useEffect, useMemo, useState } from 'react'
import { useQuery, type UseQueryOptions } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { RenderImageFormat } from '@shared/api'
import { DEFAULT_MINECRAFT_VERSION } from '@shared/minecraft'
import { studio } from '@/shared/api/studio'
import { buildUrl } from '@/shared/lib/urls'
import { useBuild } from '@/entities/build/model/builds'
import { useMinecraftPack, useSettings } from '@/entities/settings/model/settings'
import { mainVersionOf, versionName, type BuildVersion } from '@/entities/build/model/workspace'
import { decodeLayer, viewLayer, type Layer } from '@/entities/block-edit/model/history'
import { useEdits } from '@/entities/block-edit/model/store'
import { AIR, keyCell } from '@/entities/viewer/model/edits'
import { encodeCanvas } from '@/entities/viewer/lib/cinematic/compose'
import type { PresetId, StudioSettings } from '@/entities/viewer/lib/cinematic/presets'
import { errorMessage } from '@/shared/ui/feedback/errors'
import {
  cancelRenderExport,
  failRenderExport,
  finishRenderExport,
  isAbortError,
  startRenderExport,
  updateRenderExport
} from './exports'
import {
  useRenderStudio,
  useSheetViewer,
  useStudioSettings,
  type RenderStudioLaunch,
  type SheetViewerItem
} from './store'

const EMPTY_EDITS: [number, number, number, string][] = []
const EMPTY_LAYER: Layer = new Map()

export function layerToCells(
  layer: Layer,
  origin?: readonly [number, number, number]
): [number, number, number, string][] {
  if (layer.size === 0) return EMPTY_EDITS
  const shifted = origin ? viewLayer(layer, origin) : layer
  return [...shifted.entries()].map(([key, state]) => {
    const [x, y, z] = keyCell(key)
    return [x, y, z, state ?? AIR]
  })
}

function useLayerCells(
  layer: Layer | null,
  origin?: readonly [number, number, number]
): [number, number, number, string][] {
  const ox = origin?.[0]
  const oy = origin?.[1]
  const oz = origin?.[2]
  return useMemo(
    () =>
      layer
        ? layerToCells(
            layer,
            ox !== undefined && oy !== undefined && oz !== undefined ? [ox, oy, oz] : undefined
          )
        : EMPTY_EDITS,
    [layer, ox, oy, oz]
  )
}

export interface RenderTargetData {
  launch: RenderStudioLaunch | null
  sessionId: number
  open: boolean
  close: () => void
  setVersionPath: (path: string) => void
  displayName: string
  versions: BuildVersion[]
  version: BuildVersion | null
  sourceUrl: string | null
  packUrl: string | null
  packLoading: boolean
  packError: unknown
  minecraftVersion: string
  edits: [number, number, number, string][]
}

export interface PinnedRenderVersion {
  sessionId: number
  path: string
  mtime: number
}

/**
 * Resolves the active version for a Render Studio session while keeping path + mtime pinned
 * so background agent builds do not rip out and re-mesh the stage mid-edit.
 */
export function resolvePinnedRenderVersion(
  versions: readonly BuildVersion[],
  requestedPath: string | null,
  sessionId: number,
  pinned: PinnedRenderVersion | null,
  main: BuildVersion | null = versions[0] ?? null
): {
  version: BuildVersion | null
  nextPinned: PinnedRenderVersion | null
  sourceMtime: number
} {
  const pinnedVersion =
    pinned && pinned.sessionId === sessionId
      ? (versions.find((v) => v.path === pinned.path) ?? null)
      : null
  const requestedVersion = requestedPath
    ? (versions.find((v) => v.path === requestedPath) ?? null)
    : null
  const version =
    requestedPath && pinnedVersion?.path !== requestedPath
      ? (requestedVersion ?? main)
      : (pinnedVersion ?? requestedVersion ?? main)

  let nextPinned = pinned
  if (version) {
    if (!pinned || pinned.sessionId !== sessionId || pinned.path !== version.path) {
      nextPinned = { sessionId, path: version.path, mtime: version.mtime }
    }
  } else {
    nextPinned = null
  }

  const sourceMtime =
    nextPinned && nextPinned.sessionId === sessionId && version && nextPinned.path === version.path
      ? nextPinned.mtime
      : (version?.mtime ?? 0)

  return { version, nextPinned, sourceMtime }
}

export function useRenderTarget(): RenderTargetData {
  const open = useRenderStudio((s) => s.open)
  const sessionId = useRenderStudio((s) => s.sessionId)
  const launch = useRenderStudio((s) => s.launch)
  const close = useRenderStudio((s) => s.closeStudio)
  const setVersionPath = useRenderStudio((s) => s.setVersionPath)

  const buildName = launch?.build ?? ''
  const { data: build } = useBuild(buildName)
  const settings = useSettings().data
  const versions = build?.versions ?? []
  const main = mainVersionOf(build)
  const requestedPath = launch?.versionPath ?? null

  const [pinned, setPinned] = useState<PinnedRenderVersion | null>(null)
  const { version, nextPinned, sourceMtime } = resolvePinnedRenderVersion(
    versions,
    requestedPath,
    sessionId,
    pinned,
    main
  )
  if (nextPinned !== pinned) setPinned(nextPinned)
  const isMain = !!version && version.path === main?.path

  const minecraftVersion =
    version?.minecraftVersion ??
    build?.minecraftVersion ??
    settings?.minecraftVersion ??
    DEFAULT_MINECRAFT_VERSION
  const pack = useMinecraftPack(open && build ? minecraftVersion : undefined)

  // Read live unsaved hand edits from the block-editor store when viewing this build, else fall back to disk
  const liveEditsBuild = useEdits((s) => s.build)
  const liveLayer = useEdits((s) => s.history.layer)
  const [diskEdits, setDiskEdits] = useState<{ build: string; layer: Layer }>({
    build: '',
    layer: EMPTY_LAYER
  })

  useEffect(() => {
    if (!open || !buildName || !isMain || liveEditsBuild === buildName) return
    let stale = false
    void studio.edits
      .read(buildName)
      .then((file) => {
        if (stale) return
        setDiskEdits({ build: buildName, layer: decodeLayer(file) })
      })
      .catch(() => {
        if (!stale) setDiskEdits({ build: buildName, layer: EMPTY_LAYER })
      })
    return () => {
      stale = true
    }
  }, [open, buildName, isMain, liveEditsBuild])

  const activeLayer = !isMain
    ? null
    : liveEditsBuild === buildName
      ? liveLayer
      : diskEdits.build === buildName
        ? diskEdits.layer
        : null
  const edits = useLayerCells(activeLayer, version?.origin)

  const sourceUrl = version ? buildUrl(version.path, Math.round(sourceMtime)) : null

  return {
    launch,
    sessionId,
    open,
    close,
    setVersionPath,
    displayName: build?.displayName || buildName,
    versions,
    version,
    sourceUrl,
    packUrl: pack.data ?? null,
    packLoading: pack.isLoading,
    packError: pack.error,
    minecraftVersion,
    edits
  }
}

export function useRenderStudioControls(): {
  settings: StudioSettings
  applyPreset: (id: Exclude<PresetId, 'custom'>) => void
  patch: (partial: Partial<StudioSettings>, markCustom?: boolean) => void
  reset: () => void
} {
  const settings = useStudioSettings((s) => s.settings)
  const applyPreset = useStudioSettings((s) => s.applyPreset)
  const patch = useStudioSettings((s) => s.patch)
  const reset = useStudioSettings((s) => s.reset)
  return { settings, applyPreset, patch, reset }
}

/** The single views of a sheet.png. Off while the viewer is closed, so opening it reads them again. */
export const sheetViewsQuery = (
  item: SheetViewerItem | null,
  open: boolean
): UseQueryOptions<string[]> => ({
  queryKey: ['render-views', item?.path],
  queryFn: () => studio.render.views(item!.path),
  enabled: open && !!item && !(item.group && item.group.length > 1),
  staleTime: 0
})

/** The renders open in the viewer: the ones shown together, or a sheet.png as its single views. */
export function useSheetViewerPaths(): readonly string[] {
  const open = useSheetViewer((s) => s.open)
  const item = useSheetViewer((s) => s.item)
  const group = item?.group && item.group.length > 1 ? item.group : null
  const views = useQuery(sheetViewsQuery(item, open))
  return group ?? views.data ?? (item && views.isError ? [item.path] : [])
}

export async function copyCanvasToClipboard(
  canvas: HTMLCanvasElement,
  build?: string,
  versionPath: string | null = null
): Promise<void> {
  const track = build
    ? startRenderExport({
        build,
        versionPath,
        kind: 'clipboard',
        label: 'Copy render',
        stage: 'Encoding PNG…'
      })
    : null
  try {
    const bytes = await encodeCanvas(canvas, 'png', 1)
    await studio.render.copyImage(bytes)
    if (track) finishRenderExport(track.id, { stage: 'Copied to clipboard' })
    toast.success('Render copied to clipboard', track ? { id: track.id } : undefined)
  } catch (e) {
    if (track) failRenderExport(track.id, errorMessage(e))
    throw e
  }
}

const IN_PROJECT = 'Also saved in the project.'

/** Keeps exported images with the version. They are already saved where the user asked, so a failure is only told. */
async function keepPictures(
  build: string,
  versionPath: string | null,
  format: RenderImageFormat,
  images: { name: string; data: Uint8Array<ArrayBuffer> }[]
): Promise<string | undefined> {
  if (!versionPath) return
  try {
    for (const { name, data } of images)
      await studio.pictures.save(build, versionPath, name, format, data)
    return IN_PROJECT
  } catch (e) {
    toast.error('Couldn’t save the images in the project', { description: errorMessage(e) })
    return
  }
}

/** Saves a shot with the version without exporting it. */
export async function saveCanvasToProject(
  canvas: HTMLCanvasElement,
  build: string,
  versionPath: string,
  name: string,
  format: RenderImageFormat,
  quality: number
): Promise<void> {
  await studio.pictures.save(
    build,
    versionPath,
    name,
    format,
    await encodeCanvas(canvas, format, quality)
  )
  toast.success('Saved in the project')
}

export async function saveCanvasToFile(
  canvas: HTMLCanvasElement,
  build: string,
  versionPath: string | null,
  preset: string,
  format: RenderImageFormat,
  quality: number,
  suffix?: string,
  keep = false
): Promise<string | null> {
  const isSheet = suffix === 'sheet'
  const track = startRenderExport({
    build,
    versionPath,
    kind: isSheet ? 'sheet' : 'image',
    label: isSheet ? 'Export contact sheet' : 'Export render image',
    stage: `Encoding ${format.toUpperCase()}…`
  })
  try {
    const bytes = await encodeCanvas(canvas, format, quality)
    updateRenderExport(track.id, { stage: 'Waiting for destination…' })
    const stem = versionPath ? versionName(versionPath) : build
    const defaultName = [stem, preset, suffix].filter(Boolean).join('_')
    const saved = await studio.render.saveImage(defaultName, format, bytes)
    if (saved) {
      finishRenderExport(track.id, {
        stage: saved.split(/[\\/]/).pop() ?? 'Saved',
        outputPath: saved
      })
      const name = [preset, suffix].filter(Boolean).join('_')
      const kept = keep && (await keepPictures(build, versionPath, format, [{ name, data: bytes }]))
      toast.success(`Saved ${saved.split(/[\\/]/).pop()}`, {
        id: track.id,
        description: kept || undefined,
        action: {
          label: 'Show in folder',
          onClick: () => void studio.render.reveal(saved).catch((e) => toast.error(String(e)))
        }
      })
    } else {
      cancelRenderExport(track.id)
    }
    return saved
  } catch (e) {
    failRenderExport(track.id, errorMessage(e))
    throw e
  }
}

export async function saveBatchCanvases(
  tiles: { id: string; canvas: HTMLCanvasElement }[],
  sheetCanvas: HTMLCanvasElement | null,
  versionPath: string | null,
  build: string,
  format: RenderImageFormat,
  quality: number,
  keep = false
): Promise<void> {
  const total = tiles.length + (sheetCanvas ? 1 : 0)
  const track = startRenderExport({
    build,
    versionPath,
    kind: 'batch',
    label: `Batch export (${total} images)`,
    stage: `Encoding 0/${total}…`,
    total,
    cancelable: true
  })
  try {
    const ext = format === 'jpeg' ? 'jpg' : format
    const stem = versionPath ? versionName(versionPath) : build
    const files: { name: string; data: Uint8Array }[] = []
    const pictures: { name: string; data: Uint8Array<ArrayBuffer> }[] = []
    let done = 0
    for (const tile of tiles) {
      if (track.signal.aborted) throw new DOMException('Render export canceled', 'AbortError')
      updateRenderExport(track.id, {
        completed: done,
        stage: `Encoding ${done + 1}/${total} (${tile.id})…`
      })
      const data = await encodeCanvas(tile.canvas, format, quality)
      files.push({ name: `${stem}_${tile.id}.${ext}`, data })
      pictures.push({ name: tile.id, data })
      done += 1
      updateRenderExport(track.id, { completed: done })
    }
    if (sheetCanvas) {
      if (track.signal.aborted) throw new DOMException('Render export canceled', 'AbortError')
      updateRenderExport(track.id, {
        completed: done,
        stage: `Encoding ${done + 1}/${total} (sheet)…`
      })
      files.push({
        name: `${stem}_sheet.${ext}`,
        data: await encodeCanvas(sheetCanvas, format, quality)
      })
      done += 1
      updateRenderExport(track.id, { completed: done })
    }
    if (track.signal.aborted) throw new DOMException('Render export canceled', 'AbortError')
    updateRenderExport(track.id, { stage: 'Saving folder…' })
    const result = await studio.render.saveBatch(files)
    if (result) {
      finishRenderExport(track.id, {
        stage: `Saved ${result.count} images`,
        outputPath: result.dir
      })
      const kept = keep && (await keepPictures(build, versionPath, format, pictures))
      toast.success(`Saved ${result.count} images to folder`, {
        id: track.id,
        description: kept || undefined,
        action: {
          label: 'Show in folder',
          onClick: () => void studio.render.reveal(result.dir).catch((e) => toast.error(String(e)))
        }
      })
    } else {
      cancelRenderExport(track.id)
    }
  } catch (e) {
    if (isAbortError(e)) {
      cancelRenderExport(track.id)
      return
    }
    failRenderExport(track.id, errorMessage(e))
    throw e
  }
}

export async function saveCanvasAsBuildPreview(
  canvas: HTMLCanvasElement,
  build: string,
  versionPath: string,
  kind: 'thumbnail' | 'sheet'
): Promise<void> {
  const track = startRenderExport({
    build,
    versionPath,
    kind: kind === 'sheet' ? 'build-sheet' : 'thumbnail',
    label: kind === 'sheet' ? 'Save version render sheet' : 'Update build thumbnail',
    stage: 'Encoding PNG…'
  })
  try {
    const bytes = await encodeCanvas(canvas, 'png', 1)
    updateRenderExport(track.id, { stage: 'Saving to build…' })
    await studio.render.saveBuildPreview(build, versionPath, kind, bytes)
    const msg =
      kind === 'sheet' ? 'Saved as version render sheet' : 'Updated build thumbnail in Gallery'
    finishRenderExport(track.id, { stage: msg })
    toast.success(msg, { id: track.id })
  } catch (e) {
    failRenderExport(track.id, errorMessage(e))
    throw e
  }
}

export async function copyUrlImageToClipboard(src: string): Promise<void> {
  const response = await fetch(src)
  if (!response.ok) throw new Error(`Could not read image (${response.status})`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  await studio.render.copyImage(bytes)
  toast.success('Image copied to clipboard')
}
