import { describe, expect, it } from 'vitest'
import { emissiveInfo } from './emissive'
import { skyPalette } from './shaders'
import {
  defaultStudioSettings,
  detectAspectRatio,
  MAX_RENDER_DIMENSION,
  MIN_RENDER_DIMENSION,
  patchAspectRatio,
  patchCustomResolution,
  patchResolutionPreset,
  PRESET_GROUPS,
  RENDER_PRESETS,
  resolveExportSize,
  resolveStageAspect,
  studioExportSize
} from './presets'
import { contactSheetLayout, findCropRect } from './compose'

describe('cinematic render helpers', () => {
  it('classifies always-emissive and state-conditional light blocks', () => {
    expect(emissiveInfo('minecraft:lantern[hanging=true]')).not.toBeNull()
    expect(emissiveInfo('minecraft:soul_lantern')).not.toBeNull()
    expect(emissiveInfo('minecraft:glowstone')).not.toBeNull()
    expect(emissiveInfo('minecraft:redstone_lamp[lit=true]')).not.toBeNull()
    expect(emissiveInfo('minecraft:redstone_lamp[lit=false]')).toBeNull()
    expect(emissiveInfo('minecraft:red_candle[candles=3,lit=true]')).not.toBeNull()
    expect(emissiveInfo('minecraft:red_candle[candles=3,lit=false]')).toBeNull()
    expect(emissiveInfo('minecraft:cave_vines[berries=true]')).not.toBeNull()
    expect(emissiveInfo('minecraft:respawn_anchor[charges=2]')).not.toBeNull()
    expect(emissiveInfo('minecraft:respawn_anchor[charges=0]')).toBeNull()
    expect(emissiveInfo('minecraft:stone_bricks')).toBeNull()
  })

  it('transitions sky palette cleanly from midday through golden hour to night', () => {
    const noon = skyPalette(60)
    const sunset = skyPalette(12)
    const night = skyPalette(-10)
    expect(noon.stars).toBe(0)
    expect(night.stars).toBeGreaterThan(0.8)
    expect(sunset.horizon.r).toBeGreaterThan(sunset.horizon.b)
    expect(noon.zenith.b).toBeGreaterThan(noon.zenith.r)
  })

  it('keeps the Nether and End skies the same at any sun height', () => {
    for (const dimension of ['nether', 'end'] as const)
      expect(skyPalette(60, dimension)).toEqual(skyPalette(-10, dimension))
    expect(skyPalette(60, 'nether').horizon).not.toEqual(skyPalette(60, 'end').horizon)
  })

  it('shows every preset under exactly one group', () => {
    const groups = PRESET_GROUPS.map(([id]) => id)
    expect(RENDER_PRESETS.every((p) => groups.includes(p.group))).toBe(true)
    expect(new Set(RENDER_PRESETS.map((p) => p.id)).size).toBe(RENDER_PRESETS.length)
    expect(
      RENDER_PRESETS.filter((p) => p.group === 'dimension').map((p) => p.look.dimension)
    ).toEqual(['overworld', 'nether', 'end'])
  })

  it('resolves export pixel dimensions for fixed, free, and custom resolutions', () => {
    expect(resolveExportSize('1920x1080', '16:9')).toEqual({ width: 1920, height: 1080 })
    expect(resolveExportSize('1920x1080', '1:1')).toEqual({ width: 1920, height: 1920 })
    expect(resolveExportSize('1920x1080', '9:16')).toEqual({ width: 1080, height: 1920 })
    expect(resolveExportSize('3840x2160', '4:3')).toEqual({ width: 3840, height: 2880 })
    expect(resolveExportSize('1920x1080', 'free', 2)).toEqual({ width: 1920, height: 960 })
    expect(resolveExportSize('custom', '16:9', 16 / 9, { width: 2400, height: 1500 })).toEqual({
      width: 2400,
      height: 1500
    })
    expect(resolveExportSize('custom', '16:9', 16 / 9, { width: 10, height: 99999 })).toEqual({
      width: MIN_RENDER_DIMENSION,
      height: MAX_RENDER_DIMENSION
    })
  })

  it('syncs resolution presets, custom dimensions, and aspect ratios cleanly', () => {
    const base = defaultStudioSettings()
    const square = { ...base, ...patchResolutionPreset('1600x1600', { width: 1920, height: 1080 }) }
    expect(studioExportSize(square)).toEqual({ width: 1600, height: 1600 })
    expect(resolveStageAspect(square)).toBe(1)

    const portrait = {
      ...base,
      ...patchResolutionPreset('1080x1920', { width: 1600, height: 1600 })
    }
    expect(studioExportSize(portrait)).toEqual({ width: 1080, height: 1920 })
    expect(resolveStageAspect(portrait)).toBeCloseTo(9 / 16)

    const custom = { ...base, ...patchCustomResolution(2400, 1200) }
    expect(studioExportSize(custom)).toEqual({ width: 2400, height: 1200 })
    expect(resolveStageAspect(custom)).toBe(2)
    expect(detectAspectRatio(2400, 1200)).toBeNull()
    expect(detectAspectRatio(1920, 1080)).toBe('16:9')

    const keepCustom = patchResolutionPreset('custom', { width: 2560, height: 1440 })
    expect(keepCustom).toEqual({ resolution: 'custom', customWidth: 2560, customHeight: 1440 })

    const customTo43 = { ...custom, ...patchAspectRatio('4:3', custom) }
    expect(studioExportSize(customTo43)).toEqual({ width: 2400, height: 1800 })

    const customToFree = { ...custom, ...patchAspectRatio('free', custom) }
    expect(customToFree.aspect).toBe('free')
    expect(customToFree.resolution).not.toBe('custom')
    expect(resolveStageAspect(customToFree)).toBeNull()
  })

  it('lays out contact sheets to exact requested dimensions when height is given', () => {
    const widescreen = contactSheetLayout(6, 3840, 2160)
    expect(widescreen.totalW).toBe(3840)
    expect(widescreen.totalH).toBe(2160)
    expect(widescreen.cols).toBe(3)
    expect(widescreen.rows).toBe(2)

    const portrait = contactSheetLayout(6, 1080, 1920)
    expect(portrait.totalW).toBe(1080)
    expect(portrait.totalH).toBe(1920)
    expect(portrait.cols).toBe(2)
    expect(portrait.rows).toBe(3)

    const tiny = contactSheetLayout(6, 64, 64)
    expect(tiny.totalW).toBe(64)
    expect(tiny.totalH).toBe(64)
    expect(tiny.cellW).toBeGreaterThanOrEqual(16)
    expect(tiny.cellH).toBeGreaterThanOrEqual(16)
  })

  it('crops transparent and solid margins cleanly with padding', () => {
    const w = 10
    const h = 10
    const rgba = new Uint8ClampedArray(w * h * 4)
    // Put one opaque pixel at (5, 4)
    const i = (4 * w + 5) * 4
    rgba[i] = 255
    rgba[i + 1] = 128
    rgba[i + 2] = 64
    rgba[i + 3] = 255
    expect(findCropRect(rgba, w, h, true, 1)).toEqual({ x: 4, y: 3, width: 3, height: 3 })
    expect(findCropRect(rgba, w, h, false, 1)).toEqual({ x: 4, y: 3, width: 3, height: 3 })
  })
})
