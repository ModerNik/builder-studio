import type { RenderImageFormat } from '@shared/api'
import type { PackDimension } from '../shaderpack/pack'

export type PresetId =
  | 'golden-hour'
  | 'midday'
  | 'blue-hour'
  | 'dawn'
  | 'twilight'
  | 'desert'
  | 'frost'
  | 'overcast'
  | 'vanilla'
  | 'architectural'
  | 'gallery'
  | 'pastel'
  | 'neon'
  | 'noir'
  | 'blueprint'
  | 'cutout'
  | 'overworld'
  | 'nether'
  | 'end'
  | 'custom'
export type PresetGroup = 'daylight' | 'styled' | 'dimension'

/** Which world the build stands in: picks the sky and light, and the folder a shader pack is read from. */
export type Dimension = PackDimension

export type BackdropMode = 'sky' | 'studio' | 'solid' | 'transparent'
export type DofMode = 'off' | 'tilt-shift' | 'focus'
export type ShotMode = 'single' | 'sheet'
export type AspectRatio = 'free' | '16:9' | '4:3' | '1:1' | '9:16'
export type CompositionGuide = 'none' | 'thirds' | 'center'
export type NamedResolutionPreset =
  '1280x720' | '1920x1080' | '2560x1440' | '3840x2160' | '1600x1600' | '2048x2048' | '1080x1920'
export type ResolutionPreset = NamedResolutionPreset | 'custom'

export const MIN_RENDER_DIMENSION = 64
export const MAX_RENDER_DIMENSION = 8192

export type StudioCameraPreset =
  | 'iso_se'
  | 'iso_ne'
  | 'iso_nw'
  | 'iso_sw'
  | 'top'
  | 'eye_s'
  | 'elev_s'
  | 'elev_e'
  | 'elev_n'
  | 'elev_w'

export interface CameraPresetSpec {
  id: StudioCameraPreset
  label: string
  short: string
  mode: 'isometric' | 'perspective'
  pitch: number
  yaw: number
}

export const STUDIO_CAMERA_PRESETS: readonly CameraPresetSpec[] = [
  {
    id: 'iso_se',
    label: 'Southeast',
    short: 'SE',
    mode: 'isometric',
    pitch: 35.264,
    yaw: 45
  },
  {
    id: 'iso_ne',
    label: 'Northeast',
    short: 'NE',
    mode: 'isometric',
    pitch: 35.264,
    yaw: 135
  },
  {
    id: 'iso_nw',
    label: 'Northwest',
    short: 'NW',
    mode: 'isometric',
    pitch: 35.264,
    yaw: 225
  },
  {
    id: 'iso_sw',
    label: 'Southwest',
    short: 'SW',
    mode: 'isometric',
    pitch: 35.264,
    yaw: 315
  },
  { id: 'top', label: 'Top plan', short: 'Top', mode: 'isometric', pitch: 89.9, yaw: 0 },
  { id: 'eye_s', label: 'Eye level', short: 'Eye', mode: 'perspective', pitch: 10, yaw: 12 },
  { id: 'elev_s', label: 'Front (south)', short: 'Front', mode: 'isometric', pitch: 0.1, yaw: 0 },
  { id: 'elev_e', label: 'Right (east)', short: 'Right', mode: 'isometric', pitch: 0.1, yaw: 90 },
  { id: 'elev_n', label: 'Back (north)', short: 'Back', mode: 'isometric', pitch: 0.1, yaw: 180 },
  { id: 'elev_w', label: 'Left (west)', short: 'Left', mode: 'isometric', pitch: 0.1, yaw: 270 }
] as const

export const DEFAULT_SHEET_VIEWS: StudioCameraPreset[] = [
  'iso_ne',
  'iso_se',
  'iso_sw',
  'iso_nw',
  'top',
  'eye_s'
]

export interface LookPresetSettings {
  dimension: Dimension
  lightingMode: 'game' | 'sun' | 'flat'
  sunAzimuth: number
  sunElevation: number
  sunIntensity: number
  shadowMapSize: 2048 | 4096
  aoStrength: number
  aoRadius: number
  backdrop: BackdropMode
  bgColor: string
  groundShadow: boolean
  groundShadowOpacity: number
  fog: boolean
  fogDensity: number
  glass: 'blend' | 'opaque'
  waterSheen: number
  emissiveGlow: number
  emissiveLights: boolean
  bloomStrength: number
  bloomRadius: number
  dofMode: DofMode
  dofFocusX: number
  dofFocusY: number
  dofAperture: number
  toneMapping: 'linear' | 'aces' | 'neutral'
  exposure: number
  contrast: number
  saturation: number
  temperature: number
  vignette: number
}

export interface StudioSettings extends LookPresetSettings {
  preset: PresetId
  /** Path of the shader pack that draws the scene instead of the studio's own look. */
  shaderPack: string | null
  shotMode: ShotMode
  projection: 'isometric' | 'perspective'
  fov: number
  aspect: AspectRatio
  guides: CompositionGuide
  includeEdits: boolean
  format: RenderImageFormat
  quality: number
  resolution: ResolutionPreset
  customWidth: number
  customHeight: number
  ssaa: 1 | 2
  autoCrop: boolean
  sheetViews: StudioCameraPreset[]
  sheetLabels: boolean
  /** Exported images are also kept with the version, where the Publish dialog finds them. */
  saveToProject: boolean
}

export interface RenderPresetDefinition {
  id: Exclude<PresetId, 'custom'>
  name: string
  description: string
  group: PresetGroup
  /** CSS gradient tokens for the preset swatch card (kept out of JSX hex literals). */
  swatch: string
  look: LookPresetSettings
}

const BASE_LOOK: LookPresetSettings = {
  dimension: 'overworld',
  lightingMode: 'sun',
  sunAzimuth: 160,
  sunElevation: 45,
  sunIntensity: 0.95,
  shadowMapSize: 4096,
  aoStrength: 1.1,
  aoRadius: 0.65,
  backdrop: 'sky',
  bgColor: '#27272a',
  groundShadow: true,
  groundShadowOpacity: 0.24,
  fog: false,
  fogDensity: 0,
  glass: 'blend',
  waterSheen: 0.7,
  emissiveGlow: 0.5,
  emissiveLights: false,
  bloomStrength: 0.12,
  bloomRadius: 0.4,
  dofMode: 'off',
  dofFocusX: 0.5,
  dofFocusY: 0.5,
  dofAperture: 0,
  toneMapping: 'neutral',
  exposure: 1,
  contrast: 0.04,
  saturation: 0,
  temperature: 0,
  vignette: 0
}

const makeLook = (overrides: Partial<LookPresetSettings>): LookPresetSettings => ({
  ...BASE_LOOK,
  ...overrides
})

export const RENDER_PRESETS: readonly RenderPresetDefinition[] = [
  {
    id: 'golden-hour',
    group: 'daylight',
    name: 'Golden Hour',
    description: 'Low warm sun, cool shadows, a peach sky & softly lit lanterns',
    swatch: 'linear-gradient(155deg, #7f86ad 0%, #e0ab8c 55%, #f6d2ad 100%)',
    look: makeLook({
      sunAzimuth: 165,
      sunElevation: 20,
      sunIntensity: 1.05,
      groundShadowOpacity: 0.26,
      fog: true,
      fogDensity: 0.3,
      emissiveGlow: 0.6,
      emissiveLights: true,
      bloomStrength: 0.2,
      bloomRadius: 0.5,
      dofAperture: 0.35,
      exposure: 1.02,
      saturation: 0.06,
      temperature: 0.08,
      vignette: 0.12
    })
  },
  {
    id: 'midday',
    group: 'daylight',
    name: 'Midday',
    description: 'Clear high sun, soft blue sky, true block colors & reflective water',
    swatch: 'linear-gradient(155deg, #4b88de 0%, #9cc3ee 60%, #dcebf8 100%)',
    look: makeLook({
      sunElevation: 54,
      sunIntensity: 0.92,
      bgColor: '#9cc3ee',
      groundShadowOpacity: 0.22,
      fog: true,
      fogDensity: 0.2,
      waterSheen: 0.8,
      emissiveGlow: 0.35,
      dofAperture: 0.3,
      saturation: 0.05,
      vignette: 0.06
    })
  },
  {
    id: 'blue-hour',
    group: 'daylight',
    name: 'Blue Hour',
    description: 'Just after sunset: a calm lilac dusk with the first lanterns lit',
    swatch: 'linear-gradient(155deg, #33416d 0%, #7d82a8 58%, #d9b3a4 100%)',
    look: makeLook({
      sunAzimuth: 205,
      sunElevation: 1,
      sunIntensity: 0.55,
      aoStrength: 1.15,
      groundShadowOpacity: 0.16,
      fog: true,
      fogDensity: 0.4,
      emissiveGlow: 1.1,
      emissiveLights: true,
      bloomStrength: 0.26,
      bloomRadius: 0.6,
      exposure: 1.4,
      contrast: 0.02,
      temperature: -0.08,
      vignette: 0.14
    })
  },
  {
    id: 'twilight',
    group: 'daylight',
    name: 'Twilight Night',
    description: 'Moonlit indigo sky with faint stars & warm lantern light',
    swatch: 'linear-gradient(155deg, #0d1530 0%, #33446f 62%, #dba36a 100%)',
    look: makeLook({
      sunAzimuth: 205,
      sunElevation: -8,
      sunIntensity: 0.6,
      aoRadius: 0.8,
      bgColor: '#18213c',
      groundShadowOpacity: 0.28,
      fog: true,
      fogDensity: 0.3,
      emissiveGlow: 1.1,
      emissiveLights: true,
      bloomStrength: 0.3,
      bloomRadius: 0.6,
      dofAperture: 0.35,
      exposure: 1.4,
      contrast: 0.02,
      saturation: -0.06,
      vignette: 0.2
    })
  },
  {
    id: 'vanilla',
    group: 'styled',
    name: 'Vanilla Game',
    description: 'Minecraft’s own per-face shading on a soft plains sky, no cast shadows',
    swatch: 'linear-gradient(155deg, #8fb0e6 0%, #a3bde8 60%, #c3d5f2 100%)',
    look: makeLook({
      lightingMode: 'game',
      shadowMapSize: 2048,
      aoStrength: 0.8,
      aoRadius: 0.4,
      backdrop: 'studio',
      bgColor: '#a3bde8',
      groundShadow: false,
      waterSheen: 0,
      emissiveGlow: 0,
      bloomStrength: 0,
      toneMapping: 'linear',
      contrast: 0
    })
  },
  {
    id: 'architectural',
    group: 'styled',
    name: 'Architectural',
    description: 'Slate studio backdrop, soft side light & a hint of Tilt-Shift',
    swatch: 'linear-gradient(155deg, #4a5160 0%, #363c48 55%, #262a33 100%)',
    look: makeLook({
      sunElevation: 42,
      sunIntensity: 0.9,
      aoStrength: 1.2,
      backdrop: 'studio',
      bgColor: '#363c48',
      groundShadowOpacity: 0.3,
      waterSheen: 0.5,
      dofMode: 'tilt-shift',
      dofAperture: 0.18,
      saturation: -0.06,
      vignette: 0.1
    })
  },
  {
    id: 'gallery',
    group: 'styled',
    name: 'Gallery',
    description: 'Bright neutral studio with a light shadow, clean for portfolios & docs',
    swatch: 'linear-gradient(155deg, #f4f4f3 0%, #e4e4e2 55%, #cfd0d0 100%)',
    look: makeLook({
      sunElevation: 50,
      sunIntensity: 0.85,
      backdrop: 'studio',
      bgColor: '#dededc',
      groundShadowOpacity: 0.16,
      waterSheen: 0.5,
      emissiveGlow: 0.35,
      bloomStrength: 0.06
    })
  },
  {
    id: 'cutout',
    group: 'styled',
    name: 'Studio Cutout',
    description: 'Transparent PNG with a soft drop shadow, ready for docs & sharing',
    swatch: 'repeating-conic-gradient(#3b3f4a 0% 25%, #272a33 0% 50%) 50% / 12px 12px',
    look: makeLook({
      sunElevation: 48,
      sunIntensity: 0.92,
      backdrop: 'transparent',
      groundShadowOpacity: 0.28,
      waterSheen: 0.6,
      emissiveGlow: 0.35,
      bloomStrength: 0.06
    })
  },
  {
    id: 'dawn',
    group: 'daylight',
    name: 'Misty Dawn',
    description: 'First light through morning haze, long soft shadows & a pale rose sky',
    swatch: 'linear-gradient(155deg, #8d97b8 0%, #d8b9ae 60%, #f1dcc9 100%)',
    look: makeLook({
      sunAzimuth: 110,
      sunElevation: 12,
      sunIntensity: 0.95,
      aoStrength: 0.9,
      backdrop: 'studio',
      bgColor: '#d9c8c1',
      groundShadowOpacity: 0.18,
      fog: true,
      fogDensity: 0.7,
      emissiveGlow: 0.55,
      emissiveLights: true,
      bloomStrength: 0.2,
      bloomRadius: 0.7,
      exposure: 1.1,
      contrast: -0.06,
      saturation: -0.12,
      temperature: -0.04,
      vignette: 0.06
    })
  },
  {
    id: 'desert',
    group: 'daylight',
    name: 'Desert Heat',
    description: 'High sun, crisp shadows & sandy haze with a gentle warm grade',
    swatch: 'linear-gradient(155deg, #a9bfd0 0%, #e2cda6 62%, #cda679 100%)',
    look: makeLook({
      sunAzimuth: 168,
      sunElevation: 44,
      sunIntensity: 0.95,
      backdrop: 'studio',
      bgColor: '#d9cbb0',
      groundShadowOpacity: 0.28,
      fog: true,
      fogDensity: 0.35,
      emissiveGlow: 0.35,
      temperature: 0.08,
      vignette: 0.08
    })
  },
  {
    id: 'frost',
    group: 'daylight',
    name: 'Winter Frost',
    description: 'Low pale sun, icy blue shadows & a quiet, cool grade',
    swatch: 'linear-gradient(155deg, #8fabc9 0%, #cbdbe9 62%, #f1f6fa 100%)',
    look: makeLook({
      sunAzimuth: 195,
      sunElevation: 30,
      sunIntensity: 0.85,
      aoStrength: 1,
      backdrop: 'studio',
      bgColor: '#d0d9e1',
      groundShadowOpacity: 0.2,
      fog: true,
      fogDensity: 0.45,
      exposure: 1.02,
      saturation: -0.14,
      temperature: -0.08,
      vignette: 0.06
    })
  },
  {
    id: 'overcast',
    group: 'daylight',
    name: 'Overcast',
    description: 'Even light under a gray sky that shows form and texture',
    swatch: 'linear-gradient(155deg, #8c959e 0%, #a9b1b8 60%, #c7ccd1 100%)',
    look: makeLook({
      sunElevation: 62,
      sunIntensity: 0.5,
      aoStrength: 1.4,
      aoRadius: 0.9,
      backdrop: 'studio',
      bgColor: '#a9b1b8',
      groundShadowOpacity: 0.1,
      fog: true,
      fogDensity: 0.4,
      exposure: 1.06,
      saturation: -0.08,
      temperature: -0.03,
      vignette: 0.06
    })
  },
  {
    id: 'pastel',
    group: 'styled',
    name: 'Pastel Diorama',
    description: 'Toy-like miniature on a warm paper backdrop with light Tilt-Shift blur',
    swatch: 'linear-gradient(155deg, #f2e6dd 0%, #e6d3c8 55%, #d3d9e3 100%)',
    look: makeLook({
      sunElevation: 50,
      sunIntensity: 0.85,
      aoStrength: 0.9,
      backdrop: 'studio',
      bgColor: '#e0cec3',
      groundShadowOpacity: 0.14,
      waterSheen: 0.4,
      emissiveGlow: 0.35,
      dofMode: 'tilt-shift',
      dofAperture: 0.28,
      exposure: 1.1,
      contrast: -0.16,
      saturation: -0.04,
      temperature: 0.04
    })
  },
  {
    id: 'neon',
    group: 'styled',
    name: 'Neon Night',
    description: 'Deep violet night where light blocks glow against the dark',
    swatch: 'linear-gradient(155deg, #15102a 0%, #46336f 55%, #d77fae 100%)',
    look: makeLook({
      sunAzimuth: 205,
      sunElevation: -12,
      sunIntensity: 0.4,
      aoStrength: 1.25,
      backdrop: 'studio',
      bgColor: '#1f1836',
      groundShadowOpacity: 0.3,
      waterSheen: 0.9,
      emissiveGlow: 1.5,
      emissiveLights: true,
      bloomStrength: 0.45,
      bloomRadius: 0.7,
      exposure: 1.35,
      contrast: 0.08,
      saturation: 0.12,
      vignette: 0.22
    })
  },
  {
    id: 'noir',
    group: 'styled',
    name: 'Noir',
    description: 'Black and white with a strong side light & deep, readable shadows',
    swatch: 'linear-gradient(155deg, #1c1c1d 0%, #757577 58%, #e4e4e5 100%)',
    look: makeLook({
      sunAzimuth: 100,
      sunElevation: 32,
      sunIntensity: 1.0,
      aoStrength: 1.3,
      backdrop: 'studio',
      bgColor: '#39393b',
      groundShadowOpacity: 0.42,
      contrast: 0.18,
      saturation: -1,
      vignette: 0.24
    })
  },
  {
    id: 'blueprint',
    group: 'styled',
    name: 'Blueprint',
    description: 'Flat unlit blocks on drafting blue, for plans, elevations & contact sheets',
    swatch: 'linear-gradient(155deg, #2b4a78 0%, #37588a 60%, #4a6da1 100%)',
    look: makeLook({
      lightingMode: 'flat',
      shadowMapSize: 2048,
      aoStrength: 1.6,
      aoRadius: 0.5,
      backdrop: 'solid',
      bgColor: '#24549a',
      groundShadow: false,
      waterSheen: 0,
      emissiveGlow: 0,
      bloomStrength: 0,
      exposure: 0.94,
      contrast: 0,
      saturation: -0.4,
      temperature: -0.06
    })
  },
  {
    id: 'overworld',
    group: 'dimension',
    name: 'Overworld',
    description: 'Clear morning on the surface: blue sky, warm sun & light haze',
    swatch: 'linear-gradient(155deg, #4b88de 0%, #b7d5f3 58%, #86a46c 100%)',
    look: makeLook({
      sunAzimuth: 125,
      sunElevation: 38,
      sunIntensity: 0.95,
      fog: true,
      fogDensity: 0.3,
      saturation: 0.04,
      temperature: 0.04,
      vignette: 0.06
    })
  },
  {
    id: 'nether',
    group: 'dimension',
    name: 'The Nether',
    description: 'Warm light from below & red haze under a dark ceiling',
    swatch: 'linear-gradient(155deg, #2a100e 0%, #6b2c20 58%, #d98a55 100%)',
    look: makeLook({
      dimension: 'nether',
      sunElevation: 58,
      sunIntensity: 0.9,
      aoStrength: 1.25,
      aoRadius: 0.8,
      groundShadowOpacity: 0.28,
      fog: true,
      fogDensity: 0.55,
      emissiveGlow: 0.8,
      emissiveLights: true,
      bloomStrength: 0.24,
      bloomRadius: 0.6,
      exposure: 1.15,
      vignette: 0.18
    })
  },
  {
    id: 'end',
    group: 'dimension',
    name: 'The End',
    description: 'Pale even light in a quiet violet void with faint stars',
    swatch: 'linear-gradient(155deg, #14111f 0%, #3d3455 60%, #cfcfa6 100%)',
    look: makeLook({
      dimension: 'end',
      sunElevation: 52,
      aoStrength: 1.2,
      aoRadius: 0.8,
      groundShadow: false,
      fog: true,
      fogDensity: 0.3,
      emissiveGlow: 0.5,
      emissiveLights: true,
      bloomStrength: 0.2,
      bloomRadius: 0.5,
      exposure: 1.08,
      vignette: 0.14
    })
  }
] as const

export const PRESET_GROUPS: readonly (readonly [PresetGroup, string])[] = [
  ['daylight', 'Daylight'],
  ['styled', 'Styled'],
  ['dimension', 'Dimensions']
]

export function getPreset(id: Exclude<PresetId, 'custom'>): RenderPresetDefinition {
  return RENDER_PRESETS.find((p) => p.id === id) ?? RENDER_PRESETS[0]
}

export function defaultStudioSettings(): StudioSettings {
  return {
    preset: 'golden-hour',
    shaderPack: null,
    ...RENDER_PRESETS[0].look,
    shotMode: 'single',
    projection: 'isometric',
    fov: 50,
    aspect: '16:9',
    guides: 'none',
    includeEdits: true,
    format: 'png',
    quality: 0.92,
    resolution: '1920x1080',
    customWidth: 1920,
    customHeight: 1080,
    ssaa: 2,
    autoCrop: false,
    sheetViews: [...DEFAULT_SHEET_VIEWS],
    sheetLabels: true,
    saveToProject: true
  }
}

export interface ResolutionOption {
  id: NamedResolutionPreset
  label: string
  width: number
  height: number
  aspect: Exclude<AspectRatio, 'free'>
}

export const RESOLUTION_OPTIONS: readonly ResolutionOption[] = [
  { id: '1280x720', label: '720p (1280 × 720)', width: 1280, height: 720, aspect: '16:9' },
  { id: '1920x1080', label: '1080p HD (1920 × 1080)', width: 1920, height: 1080, aspect: '16:9' },
  { id: '2560x1440', label: '1440p QHD (2560 × 1440)', width: 2560, height: 1440, aspect: '16:9' },
  { id: '3840x2160', label: '4K UHD (3840 × 2160)', width: 3840, height: 2160, aspect: '16:9' },
  { id: '1600x1600', label: 'Square (1600 × 1600)', width: 1600, height: 1600, aspect: '1:1' },
  { id: '2048x2048', label: 'Square 2K (2048 × 2048)', width: 2048, height: 2048, aspect: '1:1' },
  { id: '1080x1920', label: 'Portrait (1080 × 1920)', width: 1080, height: 1920, aspect: '9:16' }
] as const

export function clampRenderDimension(value: number, fallback = 1080): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(MAX_RENDER_DIMENSION, Math.max(MIN_RENDER_DIMENSION, Math.round(value)))
}

export function resolveExportSize(
  resolution: ResolutionPreset,
  aspect: AspectRatio,
  stageAspect = 16 / 9,
  customSize?: { width: number; height: number }
): { width: number; height: number } {
  if (resolution === 'custom') {
    return {
      width: clampRenderDimension(customSize?.width ?? 1920, 1920),
      height: clampRenderDimension(customSize?.height ?? 1080, 1080)
    }
  }
  const base = RESOLUTION_OPTIONS.find((r) => r.id === resolution) ?? RESOLUTION_OPTIONS[1]
  const [aw, ah] = aspect === 'free' ? [0, 0] : aspect.split(':').map(Number)
  const ratio = aspect === 'free' ? Math.max(0.4, Math.min(2.6, stageAspect || 16 / 9)) : aw / ah
  const longEdge = Math.max(base.width, base.height)
  return ratio >= 1
    ? {
        width: longEdge,
        height: clampRenderDimension(Math.round(longEdge / ratio), MIN_RENDER_DIMENSION)
      }
    : {
        width: clampRenderDimension(Math.round(longEdge * ratio), MIN_RENDER_DIMENSION),
        height: longEdge
      }
}

export function studioExportSize(
  settings: Pick<StudioSettings, 'resolution' | 'aspect' | 'customWidth' | 'customHeight'>,
  stageAspect = 16 / 9
): { width: number; height: number } {
  return resolveExportSize(settings.resolution, settings.aspect, stageAspect, {
    width: settings.customWidth,
    height: settings.customHeight
  })
}

export function resolveStageAspect(
  settings: Pick<StudioSettings, 'resolution' | 'aspect' | 'customWidth' | 'customHeight'>
): number | null {
  if (settings.resolution === 'custom') {
    const w = clampRenderDimension(settings.customWidth, 1920)
    const h = clampRenderDimension(settings.customHeight, 1080)
    return w / h
  }
  if (settings.aspect === 'free') return null
  const [w, h] = settings.aspect.split(':').map(Number)
  return w && h ? w / h : null
}

const STANDARD_ASPECTS: readonly Exclude<AspectRatio, 'free'>[] = ['16:9', '4:3', '1:1', '9:16']

export function detectAspectRatio(
  width: number,
  height: number
): Exclude<AspectRatio, 'free'> | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  const ratio = width / height
  for (const id of STANDARD_ASPECTS) {
    const [aw, ah] = id.split(':').map(Number)
    if (Math.abs(ratio - aw / ah) < 0.01) return id
  }
  return null
}

export function patchResolutionPreset(
  preset: ResolutionPreset,
  currentSize: { width: number; height: number }
): Partial<StudioSettings> {
  if (preset === 'custom') {
    return {
      resolution: 'custom',
      customWidth: clampRenderDimension(currentSize.width, 1920),
      customHeight: clampRenderDimension(currentSize.height, 1080)
    }
  }
  const opt = RESOLUTION_OPTIONS.find((r) => r.id === preset) ?? RESOLUTION_OPTIONS[1]
  return {
    resolution: opt.id,
    aspect: opt.aspect,
    customWidth: opt.width,
    customHeight: opt.height
  }
}

export function patchCustomResolution(width: number, height: number): Partial<StudioSettings> {
  return {
    resolution: 'custom',
    customWidth: clampRenderDimension(width, 1920),
    customHeight: clampRenderDimension(height, 1080)
  }
}

export function patchAspectRatio(
  aspect: AspectRatio,
  settings: Pick<StudioSettings, 'resolution' | 'customWidth' | 'customHeight'>
): Partial<StudioSettings> {
  if (settings.resolution !== 'custom') return { aspect }
  const longEdge = Math.max(
    clampRenderDimension(settings.customWidth, 1920),
    clampRenderDimension(settings.customHeight, 1080)
  )
  if (aspect === 'free') {
    let closest = RESOLUTION_OPTIONS[1]
    let bestDiff = Infinity
    for (const opt of RESOLUTION_OPTIONS) {
      const diff = Math.abs(Math.max(opt.width, opt.height) - longEdge)
      if (diff < bestDiff) {
        bestDiff = diff
        closest = opt
      }
    }
    return { aspect: 'free', resolution: closest.id }
  }
  const [aw, ah] = aspect.split(':').map(Number)
  const ratio = aw / ah
  const width =
    ratio >= 1 ? longEdge : clampRenderDimension(Math.round(longEdge * ratio), MIN_RENDER_DIMENSION)
  const height =
    ratio >= 1 ? clampRenderDimension(Math.round(longEdge / ratio), MIN_RENDER_DIMENSION) : longEdge
  return { aspect, resolution: 'custom', customWidth: width, customHeight: height }
}
