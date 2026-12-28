import { describe, expect, it, vi } from 'vitest'
import { LINT_RULES } from '@shared/constants'

vi.mock('@/shared/api/studio', () => ({ studio: {}, queryClient: {} }))
vi.mock('@/shared/lib/theme', () => ({ cssColor: () => '#fff' }))
vi.mock('@/entities/settings/model/settings', () => ({ useMinecraftPack: () => ({}) }))
vi.mock('@/entities/parts/model/parts-progress', () => ({ partsCall: vi.fn() }))

import {
  AUTO_LINT_BYTES,
  AUTO_LINT_CELLS,
  shouldAutoAnalyze,
  type BuildVersion
} from '@/entities/build/model/workspace'
import { analysisTriggers, callLint } from './analysis'

const version: BuildVersion = {
  path: 'builds/hub/out/fallen_v2.litematic',
  mtime: 1000,
  size: 200_000,
  parts: true
}

describe('shouldAutoAnalyze', () => {
  it('gates by unpacked voxel volume when dimensions are known, falling back to bytes otherwise', () => {
    expect(shouldAutoAnalyze(AUTO_LINT_BYTES + 1, [100, 100, 100])).toBe(true)
    expect(shouldAutoAnalyze(100_000, [448, 232, 432])).toBe(false)
    expect(shouldAutoAnalyze(100_000, [100, 100, AUTO_LINT_CELLS / 10_000])).toBe(true)
    expect(shouldAutoAnalyze(AUTO_LINT_BYTES - 1, null)).toBe(true)
    expect(shouldAutoAnalyze(AUTO_LINT_BYTES, null)).toBe(false)
  })
})

describe('analysisTriggers', () => {
  const base = {
    version,
    engine: true,
    editorTab: 'edit' as const,
    viewerMounted: true,
    hasPack: true,
    viewerFailed: false,
    dims: null as [number, number, number] | null,
    viewerBill: null,
    forced: false,
    partsView: false,
    hasSelection: false
  }

  it('waits for 3D viewer dimensions before auto-linting and skips bridge bill & eager parts', () => {
    expect(analysisTriggers(base)).toEqual({
      expectViewer: true,
      waitingForDims: true,
      auto: false,
      wantParts: false,
      wantBridgeBill: false
    })
  })

  it('keeps huge sparse builds gated once dims arrive, and skips bridge bill when viewerBill is ready', () => {
    expect(
      analysisTriggers({
        ...base,
        editorTab: 'materials',
        dims: [448, 232, 432],
        viewerBill: { total: 42, top: [['stone', 42]] }
      })
    ).toEqual({
      expectViewer: true,
      waitingForDims: false,
      auto: false,
      wantParts: false,
      wantBridgeBill: false
    })
  })

  it('loads parts lazily when Parts tab, partsView, or selection is active', () => {
    expect(analysisTriggers({ ...base, editorTab: 'parts' }).wantParts).toBe(true)
    expect(analysisTriggers({ ...base, partsView: true }).wantParts).toBe(true)
    expect(analysisTriggers({ ...base, hasSelection: true }).wantParts).toBe(true)
  })

  it('falls back to bridge bill when viewer is unmounted or fails', () => {
    expect(
      analysisTriggers({ ...base, viewerMounted: false, editorTab: 'materials' }).wantBridgeBill
    ).toBe(true)
    expect(
      analysisTriggers({ ...base, viewerMounted: false, editorTab: 'checks' }).wantBridgeBill
    ).toBe(false)
    expect(
      analysisTriggers({ ...base, viewerFailed: true, editorTab: 'materials' }).wantBridgeBill
    ).toBe(true)
  })
})

describe('callLint', () => {
  it('omits rules when every lint rule is enabled', async () => {
    const call = vi.fn().mockResolvedValue({ counts: { palette: 2 }, where: {} })
    await callLint(call as never, {
      path: version.path,
      dark: true,
      enabledRules: LINT_RULES,
      minecraftVersion: '26.3'
    })
    expect(call).toHaveBeenCalledExactlyOnceWith(
      'lint',
      { path: version.path, n: 25, anchor: undefined, dark: true },
      undefined,
      '26.3'
    )
  })

  it('passes rules when narrowed and falls back once on older engines rejecting rules', async () => {
    const lintResult = { counts: { palette: 3 }, where: {} }
    const call = vi
      .fn()
      .mockRejectedValueOnce(new Error("bad_params:\ngot an unexpected keyword argument 'rules'"))
      .mockResolvedValueOnce(lintResult)
    const enabled = LINT_RULES.filter((r) => r !== 'floating')
    await expect(
      callLint(call as never, { path: version.path, dark: true, enabledRules: enabled })
    ).resolves.toEqual(lintResult)
    expect(call).toHaveBeenCalledTimes(2)
    expect(call.mock.calls[0][1]).toHaveProperty('rules', enabled)
    expect(call.mock.calls[1][1]).not.toHaveProperty('rules')
  })

  it('rethrows non-bad_params errors without retrying', async () => {
    const call = vi.fn().mockRejectedValueOnce(new Error('failed: MemoryError'))
    await expect(
      callLint(call as never, {
        path: version.path,
        dark: true,
        enabledRules: ['gravity']
      })
    ).rejects.toThrow('MemoryError')
    expect(call).toHaveBeenCalledTimes(1)
  })
})
