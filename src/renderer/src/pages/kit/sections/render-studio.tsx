import { useState, type ReactElement } from 'react'
import {
  defaultStudioSettings,
  getPreset,
  patchCustomResolution,
  patchResolutionPreset,
  studioExportSize,
  type PresetId,
  type StudioSettings
} from '@/entities/viewer/lib/cinematic/presets'
import { PresetGrid } from '@/features/render-studio/ui/PresetGrid'
import { ResolutionField, ResolutionPopover } from '@/features/render-studio/ui/ResolutionField'
import { NO_SHADER_PACK, type ShaderPackStatus } from '@/features/render-studio/model/shader-packs'
import { ShaderPackField } from '@/features/render-studio/ui/ShaderPackField'
import { StudioRail, type StudioRailTab } from '@/features/render-studio/ui/StudioRail'

const PACKS = [
  { name: 'ComplementaryReimagined_r5.9.3', path: 'complementary' },
  { name: 'BSL_v10.0', path: 'bsl' }
]
const PACK_STATES: [string, string | null, ShaderPackStatus][] = [
  ['None', null, NO_SHADER_PACK],
  ['Drawing, with effects left out', 'bsl', { active: true, error: null, skipped: 2 }],
  [
    'Not running',
    'complementary',
    { ...NO_SHADER_PACK, error: 'This shader pack has no program that draws blocks' }
  ]
]

export const meta = { group: 'Viewer', title: 'Render Studio' }

export default function RenderStudioSection(): ReactElement {
  const [settings, setSettings] = useState<StudioSettings>(() => defaultStudioSettings())
  const [tab, setTab] = useState<StudioRailTab>('look')
  const [clipY, setClipY] = useState<number | null>(null)

  const onPreset = (id: Exclude<PresetId, 'custom'>): void =>
    setSettings((s) => ({ ...s, ...getPreset(id).look, preset: id }))
  const onPatch = (partial: Partial<StudioSettings>, markCustom = false): void =>
    setSettings((s) => ({ ...s, ...partial, ...(markCustom ? { preset: 'custom' as const } : {}) }))
  const exportSize = studioExportSize(settings, 16 / 9)

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium text-fg-secondary">Resolution field & popover</h3>
        <div className="flex flex-wrap items-start gap-6">
          <div className="flex w-72 flex-col gap-2">
            <span className="text-xs text-fg-muted">Interactive (synced with rail)</span>
            <ResolutionField
              resolution={settings.resolution}
              width={exportSize.width}
              height={exportSize.height}
              onPresetChange={(preset) => onPatch(patchResolutionPreset(preset, exportSize))}
              onCustomSizeChange={(w, h) => onPatch(patchCustomResolution(w, h))}
            />
          </div>
          <div className="flex w-72 flex-col gap-2">
            <span className="text-xs text-fg-muted">Custom dimensions</span>
            <ResolutionField
              resolution="custom"
              width={2400}
              height={1350}
              onPresetChange={() => {}}
              onCustomSizeChange={() => {}}
            />
          </div>
          <div className="flex w-72 flex-col gap-2">
            <span className="text-xs text-fg-muted">Disabled</span>
            <ResolutionField
              resolution="3840x2160"
              width={3840}
              height={2160}
              disabled
              onPresetChange={() => {}}
              onCustomSizeChange={() => {}}
            />
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-xs text-fg-muted">Top-bar popover</span>
            <ResolutionPopover
              resolution={settings.resolution}
              width={exportSize.width}
              height={exportSize.height}
              onPresetChange={(preset) => onPatch(patchResolutionPreset(preset, exportSize))}
              onCustomSizeChange={(w, h) => onPatch(patchCustomResolution(w, h))}
            />
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium text-fg-secondary">Preset swatch grid</h3>
        <div className="max-w-xs">
          <PresetGrid value={settings.preset} onChange={onPreset} />
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium text-fg-secondary">Shader pack field</h3>
        <div className="flex flex-wrap gap-6">
          {PACK_STATES.map(([label, value, status]) => (
            <div key={label} className="flex w-72 flex-col gap-2">
              <span className="text-xs text-fg-muted">{label}</span>
              <ShaderPackField
                packs={PACKS}
                value={value}
                status={status}
                onChange={() => {}}
                onAdd={() => {}}
              />
            </div>
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium text-fg-secondary">Studio inspector rail</h3>
        <div className="h-[36rem] w-80 overflow-hidden rounded-lg border border-border-default bg-surface-panel">
          <StudioRail
            tab={tab}
            onTabChange={setTab}
            settings={settings}
            shaderPacks={PACKS}
            shaderPackStatus={{ ...NO_SHADER_PACK, active: settings.shaderPack !== null }}
            onAddShaderPack={() => {}}
            onPreset={onPreset}
            onPatch={onPatch}
            onReset={() => setSettings(defaultStudioSettings())}
            clipY={clipY}
            height={32}
            onClipY={setClipY}
            emissiveCount={24}
            hasEdits
            stageAspect={16 / 9}
            busy={false}
            onCopy={() => {}}
            onSave={() => {}}
            onBatchSave={() => {}}
            onSaveThumbnail={() => {}}
            onSaveSheet={() => {}}
            pictureCount={6}
            onSavePicture={() => {}}
            canSaveToBuild
          />
        </div>
      </section>
    </div>
  )
}
