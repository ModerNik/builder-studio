import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement
} from 'react'
import { Drone, Pyramid, RefreshCw, RotateCcw } from 'lucide-react'
import { acquirePack, fetchBlockColors, releasePack } from '@/entities/viewer/lib/pack'
import { flightSpeed, FREE_CAMERA_HINT, FreeCamera } from '@/entities/viewer/lib/free-camera'
import type { CameraState } from '@/entities/viewer/lib/render/renderer'
import { flyingView } from '@/entities/viewer/model/styles'
import { CinematicRenderer } from '@/entities/viewer/lib/cinematic/CinematicRenderer'
import {
  resolveStageAspect,
  STUDIO_CAMERA_PRESETS,
  studioExportSize,
  type StudioCameraPreset,
  type StudioSettings
} from '@/entities/viewer/lib/cinematic/presets'
import { composeContactSheet, contactSheetLayout } from '@/entities/viewer/lib/cinematic/compose'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/primitives/button'
import { Tip } from '@/shared/ui/common/Tip'
import {
  PackStatusCard,
  ViewerErrorCard,
  ViewerLoadingCard
} from '@/entities/viewer/ui/ViewerCards'
import { ViewerOverlay, ViewerStatusToast } from '@/entities/viewer/ui/ViewerOverlay'
import { errorMessage } from '@/shared/ui/feedback/errors'
import { NO_SHADER_PACK, readShaderPack, type ShaderPackStatus } from '../model/shader-packs'
import { composeWorldScene, type StudioWorld } from '../model/world-scene'
import './render-studio.css'

export interface CaptureSheetOptions {
  views: StudioCameraPreset[]
  width: number
  height?: number
  tileWidth?: number
  ssaa: 1 | 2
  autoCrop: boolean
  labels: boolean
  fov: number
  transparent: boolean
  bgColor: string
}

export interface RenderStageHandle {
  captureSingle: (
    width: number,
    height: number,
    ssaa: 1 | 2,
    autoCrop: boolean
  ) => Promise<HTMLCanvasElement | null>
  captureSheet: (opts: CaptureSheetOptions) => Promise<{
    sheet: HTMLCanvasElement
    tiles: { id: StudioCameraPreset; label: string; canvas: HTMLCanvasElement }[]
  } | null>
}

async function renderContactSheet(
  renderer: CinematicRenderer,
  opts: CaptureSheetOptions,
  stale?: () => boolean
): Promise<{
  sheet: HTMLCanvasElement
  tiles: { id: StudioCameraPreset; label: string; canvas: HTMLCanvasElement }[]
}> {
  const layout = contactSheetLayout(opts.views.length, opts.width, opts.height)
  const tileW = opts.tileWidth ?? layout.cellW
  const tileH = opts.tileWidth ? Math.max(16, Math.round((opts.tileWidth * 3) / 4)) : layout.cellH
  const tiles = await renderer.captureAngles(opts.views, {
    tileWidth: tileW,
    tileHeight: tileH,
    ssaa: opts.ssaa,
    autoCrop: opts.autoCrop,
    fov: opts.fov,
    stale
  })
  const sheet = composeContactSheet(tiles, {
    width: opts.width,
    height: opts.height,
    background: opts.transparent ? null : opts.bgColor,
    labels: opts.labels
  })
  return { sheet, tiles }
}

const QUICK_VIEWS: StudioCameraPreset[] = ['iso_se', 'iso_ne', 'iso_nw', 'iso_sw', 'top', 'eye_s']
const EMPTY_EDITS: [number, number, number, string][] = []

export const RenderStage = forwardRef<
  RenderStageHandle,
  {
    sourceUrl: string | null
    packUrl: string | null
    packLoading: boolean
    packError: unknown
    minecraftVersion: string
    edits: [number, number, number, string][]
    settings: StudioSettings
    clipY: number | null
    initialView?: StudioCameraPreset
    initialCamera?: CameraState
    /** Stage the build in this world. */
    world?: StudioWorld
    /** A shader pack draws the stage. */
    packed: boolean
    onShaderPack: (status: ShaderPackStatus) => void
    onShaderPackFallback?: (reason: string) => void
    onFocusPoint: (x: number, y: number) => void
    onProjectionChange: (p: 'isometric' | 'perspective') => void
    onStageInfo: (info: {
      dims: [number, number, number] | null
      emissiveCount: number
      stageAspect: number
    }) => void
  }
>(function RenderStage(
  {
    sourceUrl,
    packUrl,
    packLoading,
    packError,
    minecraftVersion,
    edits,
    settings,
    clipY,
    initialView = 'iso_se',
    initialCamera,
    world,
    packed,
    onShaderPack,
    onShaderPackFallback,
    onFocusPoint,
    onProjectionChange,
    onStageInfo
  },
  ref
): ReactElement {
  const stageRef = useRef<HTMLDivElement>(null)
  const holderRef = useRef<HTMLDivElement>(null)
  const rendererRef = useRef<CinematicRenderer | null>(null)
  const sheetRafRef = useRef<number | null>(null)
  const sheetGenRef = useRef(0)
  // packs are written for the game's camera, which has no isometric view
  const projection = packed ? 'perspective' : settings.projection
  const latest = useRef({
    settings,
    projection,
    clipY,
    initialView,
    initialCamera,
    onStageInfo,
    onShaderPack,
    onShaderPackFallback
  })
  useLayoutEffect(() => {
    latest.current = {
      settings,
      projection,
      clipY,
      initialView,
      initialCamera,
      onStageInfo,
      onShaderPack,
      onShaderPackFallback
    }
  })

  const [ready, setReady] = useState(false)
  const [loaded, setLoaded] = useState(0)
  const [loadingLabel, setLoadingLabel] = useState<string | null>(null)
  const [loadError, setLoadError] = useState('')
  const [packLabel, setPackLabel] = useState<string | null>(null)
  const [contextLost, setContextLost] = useState(false)
  const [contextStuck, setContextStuck] = useState(false)
  const [rendererEpoch, setRendererEpoch] = useState(0)
  const [activePreset, setActivePreset] = useState<StudioCameraPreset>(initialView)
  const [stageSize, setStageSize] = useState({ width: 960, height: 540 })
  const [sheetPreviewUrl, setSheetPreviewUrl] = useState<string | null>(null)
  const [sheetBusy, setSheetBusy] = useState(false)
  const [freeCamera, setFreeCamera] = useState(false)
  if (freeCamera && projection === 'isometric') setFreeCamera(false)
  const flying = freeCamera && settings.shotMode === 'single'
  const [said, setSaid] = useState({ text: null as string | null, at: 0 })
  const pointerStart = useRef<{ x: number; y: number } | null>(null)

  const recoverRenderer = (): void => {
    setContextLost(false)
    setContextStuck(false)
    setLoadError('')
    setRendererEpoch((n) => n + 1)
  }

  useEffect(() => {
    if (!contextLost) return
    const timer = window.setTimeout(() => setContextStuck(true), 3000)
    return () => window.clearTimeout(timer)
  }, [contextLost])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const update = (): void => {
      const w = stage.clientWidth
      const h = stage.clientHeight
      if (!w || !h) return
      setStageSize((prev) =>
        prev.width === w && prev.height === h ? prev : { width: w, height: h }
      )
      const renderer = rendererRef.current
      if (renderer) {
        latest.current.onStageInfo({
          dims: renderer.dims,
          emissiveCount: renderer.emissiveCount,
          stageAspect: w / h
        })
      }
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(stage)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    if (!packUrl || !holderRef.current) return
    const holder = holderRef.current
    const canvas = document.createElement('canvas')
    canvas.className = 'block h-full w-full'
    holder.appendChild(canvas)
    let disposed = false
    let cleanup = (): void => {}

    void acquirePack(packUrl)
      .catch(() => null)
      .then(async (res) => {
        const colors = res ? null : await fetchBlockColors()
        if (disposed) return
        const renderer = new CinematicRenderer(canvas, {
          resources: res,
          colors,
          onContextChange: (lost) => {
            if (disposed) return
            if (lost) {
              setContextLost(true)
              setContextStuck(false)
              setLoadingLabel(null)
              setPackLabel(null)
              if (latest.current.settings.shaderPack) {
                latest.current.onShaderPack(NO_SHADER_PACK)
                latest.current.onShaderPackFallback?.(
                  'Graphics reset while running this shader pack. Switched back to the studio look.'
                )
              }
            } else {
              setContextLost(false)
              setContextStuck(false)
              setRendererEpoch((n) => n + 1)
            }
          }
        })
        rendererRef.current = renderer
        setReady(true)
        const ro = new ResizeObserver(() => {
          if (!holder.clientWidth || !holder.clientHeight) return
          renderer.resize()
        })
        ro.observe(holder)
        cleanup = () => {
          ro.disconnect()
          rendererRef.current = null
          setReady(false)
          setLoaded(0)
          setPackLabel(null)
          latest.current.onShaderPack(NO_SHADER_PACK)
          renderer.dispose()
        }
      })

    return () => {
      disposed = true
      // eslint-disable-next-line react-hooks/exhaustive-deps -- generation counter, not a DOM ref
      sheetGenRef.current++
      if (sheetRafRef.current !== null) {
        cancelAnimationFrame(sheetRafRef.current)
        sheetRafRef.current = null
      }
      cleanup()
      releasePack(packUrl)
      canvas.remove()
    }
  }, [packUrl, rendererEpoch])

  // the Location tab places the file as saved, so a world scene shows it the same way
  const activeEdits = settings.includeEdits && !world ? edits : EMPTY_EDITS
  useEffect(() => {
    const renderer = rendererRef.current
    if (!ready || !renderer || !sourceUrl) return
    let stale = false
    const ac = new AbortController()
    setLoaded(0)
    setSheetPreviewUrl(null)
    setLoadError('')
    setLoadingLabel(world ? 'Reading the world around the build' : 'Preparing cinematic scene')
    void (async () => {
      const res = await fetch(sourceUrl, { signal: ac.signal })
      if (!res.ok) throw new Error(`Could not load schematic (${res.status})`)
      const buf = await res.arrayBuffer()
      if (stale) return
      const ok = await renderer.loadSchematic(buf, {
        edits: activeEdits,
        onProgress: (frac) =>
          !stale && setLoadingLabel(`Meshing build, ${Math.round(frac * 100)}%`),
        stale: () => stale,
        signal: ac.signal,
        place: world && ((build, signal) => composeWorldScene(build, world, signal))
      })
      if (!ok || stale) return
      const cur = latest.current
      renderer.resize()
      renderer.setClipY(cur.clipY)
      renderer.applyLook(cur.settings)
      if (cur.initialCamera) renderer.setCameraState(cur.initialCamera)
      else renderer.framePreset(cur.initialView, cur.projection, cur.settings.fov)
      setActivePreset(cur.initialView)
      setLoadingLabel(null)
      const w = stageRef.current?.clientWidth || 960
      const h = stageRef.current?.clientHeight || 540
      cur.onStageInfo({
        dims: renderer.dims,
        emissiveCount: renderer.emissiveCount,
        stageAspect: w / h
      })
      setLoaded((n) => n + 1)
    })().catch((e) => {
      if (stale) return
      setLoadingLabel(null)
      setLoadError(String(e))
    })
    return () => {
      stale = true
      ac.abort()
    }
  }, [ready, sourceUrl, activeEdits, world])

  useEffect(() => {
    const renderer = rendererRef.current
    if (!ready || !renderer || !loaded) return
    renderer.applyLook(settings)
  }, [ready, loaded, settings])

  useEffect(() => {
    const renderer = rendererRef.current
    if (!ready || !renderer || !loaded) return
    renderer.setProjection(projection, settings.fov)
  }, [ready, loaded, projection, settings.fov])

  useEffect(() => {
    const renderer = rendererRef.current
    if (!ready || !renderer || !flying) return
    const fly = new FreeCamera(renderer.cameras, holderRef.current!, (speed) =>
      setSaid({ text: flightSpeed(speed), at: performance.now() })
    )
    return () => fly.dispose()
  }, [ready, flying])

  const { shaderPack, dimension } = settings
  const hasBuild = loaded > 0
  useEffect(() => {
    const renderer = rendererRef.current
    if (!ready || !renderer || !hasBuild) return
    let stale = false
    const status = (s: ShaderPackStatus): void => {
      if (stale) return
      setPackLabel(null)
      latest.current.onShaderPack(s)
    }
    if (shaderPack) setPackLabel('Reading shader pack')
    void renderer
      .setShaderPack(
        shaderPack
          ? {
              key: shaderPack,
              dimension,
              read: () => readShaderPack(shaderPack)
            }
          : null,
        (done) => !stale && setPackLabel(`Compiling shader pack, ${Math.round(done * 100)}%`)
      )
      .then(
        (problems) =>
          problems &&
          status({ active: renderer.packActive, error: null, skipped: problems.length }),
        (e) => status({ ...NO_SHADER_PACK, error: errorMessage(e) })
      )
    return () => {
      stale = true
    }
  }, [ready, hasBuild, shaderPack, dimension])

  useEffect(() => {
    const renderer = rendererRef.current
    if (!ready || !renderer || !loaded) return
    renderer.setClipY(clipY)
  }, [ready, loaded, clipY])

  const refreshSheetPreview = (): void => {
    const renderer = rendererRef.current
    if (!renderer || !loaded || !settings.sheetViews.length) return
    if (sheetRafRef.current !== null) cancelAnimationFrame(sheetRafRef.current)
    const gen = ++sheetGenRef.current
    setSheetBusy(true)
    sheetRafRef.current = requestAnimationFrame(() => {
      sheetRafRef.current = null
      if (rendererRef.current !== renderer || sheetGenRef.current !== gen) return
      const cur = latest.current.settings
      const stage = stageRef.current
      const stageAspect =
        stage && stage.clientHeight > 0 ? stage.clientWidth / stage.clientHeight : 16 / 9
      const target = studioExportSize(cur, stageAspect)
      const previewScale = Math.min(1, 1440 / Math.max(target.width, target.height, 1))
      const previewW = Math.max(64, Math.round(target.width * previewScale))
      const previewH = Math.max(64, Math.round(target.height * previewScale))
      void renderContactSheet(
        renderer,
        {
          views: cur.sheetViews,
          width: previewW,
          height: previewH,
          ssaa: 1,
          autoCrop: cur.autoCrop,
          labels: cur.sheetLabels,
          fov: cur.fov,
          transparent: cur.backdrop === 'transparent' && !renderer.packActive,
          bgColor: cur.bgColor
        },
        () => sheetGenRef.current !== gen || rendererRef.current !== renderer
      )
        .then(({ sheet }) => {
          if (sheetGenRef.current === gen && rendererRef.current === renderer) {
            setSheetPreviewUrl(sheet.toDataURL('image/png'))
          }
        })
        .catch(() => {})
        .finally(() => {
          if (sheetGenRef.current === gen) setSheetBusy(false)
        })
    })
  }

  useEffect(() => {
    if (settings.shotMode !== 'sheet' || !ready || !loaded) return
    const timer = window.setTimeout(refreshSheetPreview, 120)
    return () => {
      window.clearTimeout(timer)
      // eslint-disable-next-line react-hooks/exhaustive-deps -- generation counter, not a DOM ref
      sheetGenRef.current++
      if (sheetRafRef.current !== null) {
        cancelAnimationFrame(sheetRafRef.current)
        sheetRafRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.shotMode, ready, loaded, settings, clipY, packed])

  useImperativeHandle(
    ref,
    () => ({
      captureSingle: async (width, height, ssaa, autoCrop) => {
        const renderer = rendererRef.current
        if (!renderer || !loaded) return null
        return renderer.captureCanvas({ width, height, ssaa, autoCrop })
      },
      captureSheet: async (opts) => {
        const renderer = rendererRef.current
        if (!renderer || !loaded || !opts.views.length) return null
        return renderContactSheet(renderer, opts)
      }
    }),
    [loaded]
  )

  const targetRatio = resolveStageAspect(settings)
  let frameBox: { width: number; height: number } | null = null
  if (targetRatio && settings.shotMode === 'single') {
    const pad = 16
    const availW = Math.max(120, stageSize.width - pad * 2)
    const availH = Math.max(120, stageSize.height - pad * 2)
    if (availW / availH > targetRatio) {
      frameBox = { width: Math.round(availH * targetRatio), height: Math.round(availH) }
    } else {
      frameBox = { width: Math.round(availW), height: Math.round(availW / targetRatio) }
    }
  }

  const onStageMouseDown = (e: MouseEvent<HTMLDivElement>): void => {
    pointerStart.current = { x: e.clientX, y: e.clientY }
  }
  const onStageMouseUp = (e: MouseEvent<HTMLDivElement>): void => {
    if (
      packed ||
      settings.dofMode === 'off' ||
      settings.shotMode !== 'single' ||
      !pointerStart.current
    )
      return
    const dist = Math.hypot(e.clientX - pointerStart.current.x, e.clientY - pointerStart.current.y)
    pointerStart.current = null
    if (dist > 4 || e.button !== 0) return
    const rect = holderRef.current?.getBoundingClientRect()
    if (!rect || !rect.width || !rect.height) return
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height))
    onFocusPoint(x, y)
  }

  const transparent = !packed && settings.backdrop === 'transparent'

  return (
    <div
      ref={stageRef}
      className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-surface-viewer select-none"
    >
      {/* Stays mounted in Sheet mode so WebGL stays alive for contact-sheet captures */}
      <div
        style={frameBox ? { width: frameBox.width, height: frameBox.height } : undefined}
        className={cn(
          'relative overflow-hidden',
          frameBox ? 'rounded-xs border border-border-default shadow-md' : 'size-full',
          transparent && 'render-checkerboard',
          settings.shotMode === 'sheet' && 'pointer-events-none opacity-0'
        )}
      >
        <div
          ref={holderRef}
          onMouseDown={onStageMouseDown}
          onMouseUp={onStageMouseUp}
          tabIndex={flying ? 0 : undefined}
          role={flying ? 'application' : undefined}
          aria-label={flying ? `Render preview, free camera: ${FREE_CAMERA_HINT}` : undefined}
          className={cn(
            'size-full',
            !packed && settings.dofMode !== 'off' && 'cursor-crosshair',
            flying && flyingView
          )}
        />
        <ViewerStatusToast message={said.text} at={said.at} />

        {settings.shotMode === 'single' && loaded > 0 && settings.guides !== 'none' && (
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 size-full text-fg/25"
            viewBox="0 0 3 3"
            preserveAspectRatio="none"
          >
            {settings.guides === 'thirds' ? (
              <>
                <line x1="1" y1="0" x2="1" y2="3" stroke="currentColor" strokeWidth="0.008" />
                <line x1="2" y1="0" x2="2" y2="3" stroke="currentColor" strokeWidth="0.008" />
                <line x1="0" y1="1" x2="3" y2="1" stroke="currentColor" strokeWidth="0.008" />
                <line x1="0" y1="2" x2="3" y2="2" stroke="currentColor" strokeWidth="0.008" />
              </>
            ) : (
              <>
                <line x1="1.5" y1="0" x2="1.5" y2="3" stroke="currentColor" strokeWidth="0.006" />
                <line x1="0" y1="1.5" x2="3" y2="1.5" stroke="currentColor" strokeWidth="0.006" />
              </>
            )}
          </svg>
        )}
      </div>

      {!packUrl && (
        <PackStatusCard
          version={minecraftVersion}
          loading={packLoading}
          error={packError}
          showSettingsLink={false}
        />
      )}
      {contextLost && !contextStuck && <ViewerLoadingCard label="Restoring 3D graphics" />}
      {contextLost && contextStuck && (
        <ViewerErrorCard
          title="3D graphics were reset"
          details="The graphics process restarted while rendering this preview."
          actions={
            <Button variant="outline" onClick={recoverRenderer}>
              Reload preview
            </Button>
          }
        />
      )}
      {!contextLost && (loadingLabel ?? packLabel) && (
        <ViewerLoadingCard label={(loadingLabel ?? packLabel)!} />
      )}
      {!contextLost && loadError && (
        <ViewerErrorCard title="Build could not be loaded" details={loadError} />
      )}

      {settings.shotMode === 'sheet' && (
        <div className="absolute inset-0 z-10 flex size-full flex-col items-center justify-center overflow-auto p-4">
          {sheetPreviewUrl ? (
            <img
              src={sheetPreviewUrl}
              alt="Multi-angle contact sheet preview"
              className="max-h-full max-w-full rounded-lg border border-border-subtle object-contain shadow-md"
              draggable={false}
            />
          ) : (
            <ViewerLoadingCard label="Composing contact sheet" />
          )}
          <div className="absolute end-3 bottom-3">
            <ViewerOverlay className="p-1">
              <Button size="xs" variant="ghost" disabled={sheetBusy} onClick={refreshSheetPreview}>
                <RefreshCw
                  aria-hidden="true"
                  className={cn(sheetBusy && 'motion-safe:animate-spin')}
                />
                {sheetBusy ? 'Updating' : 'Refresh sheet'}
              </Button>
            </ViewerOverlay>
          </div>
        </div>
      )}

      {settings.shotMode === 'single' && loaded > 0 && (
        <div className="pointer-events-none absolute inset-x-3 bottom-3 z-floating flex flex-wrap items-center justify-center gap-1.5 *:pointer-events-auto">
          <ViewerOverlay className="flex flex-wrap items-center gap-1 px-1.5 py-1">
            {QUICK_VIEWS.map((id) => {
              const spec = STUDIO_CAMERA_PRESETS.find((v) => v.id === id)!
              const selected = activePreset === id
              return (
                <Button
                  key={id}
                  size="xs"
                  variant={selected ? 'secondary' : 'ghost'}
                  onClick={() => {
                    setActivePreset(id)
                    rendererRef.current?.framePreset(id, projection, settings.fov)
                  }}
                >
                  {spec.short}
                </Button>
              )
            })}
            <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border-default" />
            {!packed && (
              <Tip
                label={
                  settings.projection === 'perspective' ? 'Switch to isometric' : 'Switch to 3D'
                }
              >
                <Button
                  size="xs"
                  variant={settings.projection === 'perspective' ? 'secondary' : 'ghost'}
                  aria-pressed={settings.projection === 'perspective'}
                  onClick={() =>
                    onProjectionChange(
                      settings.projection === 'perspective' ? 'isometric' : 'perspective'
                    )
                  }
                >
                  <Pyramid aria-hidden="true" />
                  {settings.projection === 'perspective' ? '3D' : 'Iso'}
                </Button>
              </Tip>
            )}
            <Tip label={`Free camera: ${FREE_CAMERA_HINT}`}>
              <Button
                size="xs"
                variant={freeCamera ? 'secondary' : 'ghost'}
                aria-label="Free camera"
                aria-pressed={freeCamera}
                onClick={() => {
                  if (projection === 'isometric') onProjectionChange('perspective')
                  setFreeCamera(!freeCamera)
                }}
              >
                <Drone aria-hidden="true" />
              </Button>
            </Tip>
            <Tip label="Reframe build">
              <Button
                size="xs"
                variant="ghost"
                aria-label="Reframe build"
                onClick={() =>
                  rendererRef.current?.framePreset(activePreset, projection, settings.fov)
                }
              >
                <RotateCcw aria-hidden="true" />
              </Button>
            </Tip>
          </ViewerOverlay>
        </div>
      )}
    </div>
  )
})
