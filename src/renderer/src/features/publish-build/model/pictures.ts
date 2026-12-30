// Pictures for the website: sent as WebP no larger than people need, or made by the app when there are none.
import type { ProjectPicture } from '@shared/api'
import { studio } from '@/shared/api/studio'
import { buildUrl } from '@/shared/lib/urls'
import { versionName, type BuildVersion } from '@/entities/build/model/workspace'
import { decodeLayer } from '@/entities/block-edit/model/history'
import { useEdits } from '@/entities/block-edit/model/store'
import { downscaleCanvas, encodeCanvas } from '@/entities/viewer/lib/cinematic/compose'
import {
  defaultStudioSettings,
  type StudioCameraPreset
} from '@/entities/viewer/lib/cinematic/presets'
import { acquirePack, fetchBlockColors, releasePack } from '@/entities/viewer/lib/pack'
import { layerToCells } from '@/features/render-studio/model/useRenderExport'

// the site keeps no more than 1920 pixels of width; the height only stops extreme shapes
const MAX_WIDTH = 1920
const MAX_HEIGHT = 2560

/** A picture of the project as it is sent: always encoded again, so no data hidden in the file goes with it. */
export async function encodePicture(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const res = await fetch(buildUrl(path, Date.now()))
  if (!res.ok) throw new Error(`Couldn’t open ${path.split('/').pop()}. Choose another picture.`)
  const image = await createImageBitmap(await res.blob())
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  canvas.getContext('2d')!.drawImage(image, 0, 0)
  image.close()
  const scale = Math.min(1, MAX_WIDTH / canvas.width, MAX_HEIGHT / canvas.height)
  return encodeCanvas(
    downscaleCanvas(canvas, Math.round(canvas.width * scale), Math.round(canvas.height * scale)),
    'webp',
    0.9
  )
}

const VIEWS: StudioCameraPreset[] = ['iso_se', 'eye_s', 'iso_nw', 'iso_ne']

/** Four pictures of a version in Render Studio's default look, kept with it. Returns their paths. */
export async function makePictures(
  build: string,
  version: BuildVersion,
  minecraftVersion: string,
  isMain: boolean,
  signal: AbortSignal
): Promise<string[]> {
  const { url } = await studio.minecraft.pack(minecraftVersion)
  const canvas = document.createElement('canvas')
  const settings = defaultStudioSettings()
  let renderer
  try {
    const resources = await acquirePack(url).catch(() => null)
    const colors = resources ? null : await fetchBlockColors()
    const { CinematicRenderer } = await import('@/entities/viewer/lib/cinematic/CinematicRenderer')
    signal.throwIfAborted()
    renderer = new CinematicRenderer(canvas, { resources, colors })
    const res = await fetch(buildUrl(version.path, Math.round(version.mtime)), { signal })
    if (!res.ok) throw new Error(`Couldn’t open ${versionName(version.path)}.`)
    const live = useEdits.getState()
    const layer = !isMain
      ? null
      : live.build === build
        ? live.history.layer
        : decodeLayer(await studio.edits.read(build))
    const loaded = await renderer.loadSchematic(await res.arrayBuffer(), {
      edits: layer ? layerToCells(layer, version.origin) : [],
      signal
    })
    signal.throwIfAborted()
    if (!loaded) throw new Error('The graphics context is unavailable')
    renderer.applyLook(settings)
    const shots = await renderer.captureAngles(VIEWS, {
      tileWidth: 1920,
      tileHeight: 1200,
      ssaa: settings.ssaa,
      autoCrop: false,
      fov: settings.fov,
      stale: () => signal.aborted
    })
    const paths: string[] = []
    for (const { id, canvas: shot } of shots) {
      signal.throwIfAborted()
      const data = await encodeCanvas(shot, 'webp', settings.quality)
      paths.push(await studio.pictures.save(build, version.path, id, 'webp', data))
    }
    return paths
  } finally {
    renderer?.dispose()
    releasePack(url)
  }
}

export const pictureUrl = (path: string, pictures: readonly ProjectPicture[]): string =>
  buildUrl(path, Math.round(pictures.find((p) => p.path === path)?.mtime ?? 0))
