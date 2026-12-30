import { expect, it, vi } from 'vitest'
import { getPreset } from '@/entities/viewer/lib/cinematic/presets'

it('restores a named preset with its current look and keeps a custom one as saved', async () => {
  vi.stubGlobal('window', {
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  })
  const { useStudioSettings } = await import('./store')
  const restore = (settings: object): object =>
    useStudioSettings.persist.getOptions().merge!({ settings }, useStudioSettings.getState())
      .settings
  const saved = { emissiveGlow: 1.8, fov: 70 }
  expect(restore({ ...saved, preset: 'end' })).toMatchObject({ ...getPreset('end').look, fov: 70 })
  expect(restore({ ...saved, preset: 'custom' })).toMatchObject(saved)
  vi.unstubAllGlobals()
})
