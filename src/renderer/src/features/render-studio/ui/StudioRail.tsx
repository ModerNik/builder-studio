import type { ReactElement, ReactNode } from 'react'
import {
  Camera,
  ChevronDown,
  Copy,
  Download,
  FolderDown,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  RotateCcw,
  Sliders,
  Sparkles
} from 'lucide-react'
import type { RenderImageFormat, ShaderPackInfo } from '@shared/api'
import { Badge } from '@/shared/ui/primitives/badge'
import { Button } from '@/shared/ui/primitives/button'
import { Checkbox } from '@/shared/ui/primitives/checkbox'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger
} from '@/shared/ui/primitives/collapsible'
import { ColorField } from '@/shared/ui/primitives/color-field'
import { Field } from '@/shared/ui/primitives/field'
import { SegmentedControl, SegmentedControlItem } from '@/shared/ui/primitives/toggle-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/shared/ui/primitives/select'
import { Slider } from '@/shared/ui/primitives/slider'
import { Switch } from '@/shared/ui/primitives/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/primitives/tabs'
import {
  detectAspectRatio,
  patchAspectRatio,
  patchCustomResolution,
  patchResolutionPreset,
  STUDIO_CAMERA_PRESETS,
  studioExportSize,
  type AspectRatio,
  type BackdropMode,
  type CompositionGuide,
  type DofMode,
  type PresetId,
  type StudioCameraPreset,
  type StudioSettings
} from '@/entities/viewer/lib/cinematic/presets'
import { PresetGrid } from './PresetGrid'
import { ResolutionField } from './ResolutionField'
import type { ShaderPackStatus } from '../model/shader-packs'
import { ShaderPackField } from './ShaderPackField'

export type StudioRailTab = 'look' | 'camera' | 'export'

const pct = (v: number): string => `${Math.round(v * 100)}%`
const signedPct = (v: number): string => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}%`
const deg = (v: number): string => `${Math.round(v)}°`
const offOrPct =
  (threshold: number, offLabel = 'Off') =>
  (v: number): string =>
    v <= threshold ? offLabel : pct(v)

function SectionTitle({ title, badge }: { title: string; badge?: ReactNode }): ReactElement {
  return (
    <div className="flex items-center justify-between gap-2 pt-1">
      <h3 className="text-xs font-semibold tracking-wide text-fg-secondary uppercase">{title}</h3>
      {badge}
    </div>
  )
}

function SliderRow({
  label,
  value,
  display,
  format = pct,
  min,
  max,
  step,
  disabled,
  onChange
}: {
  label: string
  value: number
  display?: string
  format?: (value: number) => string
  min: number
  max: number
  step: number
  disabled?: boolean
  onChange: (value: number) => void
}): ReactElement {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-fg-secondary">{label}</span>
        <span className="font-mono text-fg-muted tabular-nums">{display ?? format(value)}</span>
      </div>
      <Slider
        aria-label={label}
        value={[value]}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onValueChange={([v]) => onChange(v)}
      />
    </div>
  )
}

function SegmentedField<T extends string>({
  label,
  ariaLabel = label,
  value,
  options,
  onChange
}: {
  label: string
  ariaLabel?: string
  value: T
  options: readonly (readonly [T, string])[]
  onChange: (value: T) => void
}): ReactElement {
  return (
    <Field label={label}>
      <SegmentedControl
        size="sm"
        aria-label={ariaLabel}
        value={value}
        onValueChange={(v) => v && onChange(v as T)}
        className="w-full"
      >
        {options.map(([opt, text]) => (
          <SegmentedControlItem key={opt} value={opt} className="flex-1">
            {text}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </Field>
  )
}

function SwitchField({
  label,
  checked,
  onChange
}: {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
}): ReactElement {
  return (
    <Field label={label} orientation="horizontal">
      <Switch checked={checked} onCheckedChange={onChange} />
    </Field>
  )
}

export function StudioRail({
  tab,
  onTabChange,
  settings,
  shaderPacks,
  shaderPackStatus,
  onAddShaderPack,
  onPreset,
  onPatch,
  onReset,
  clipY,
  height,
  onClipY,
  emissiveCount,
  hasEdits,
  stageAspect,
  busy,
  onCopy,
  onSave,
  onBatchSave,
  onSaveThumbnail,
  onSaveSheet,
  canSaveToBuild,
  pictureCount,
  onSavePicture
}: {
  tab: StudioRailTab
  onTabChange: (tab: StudioRailTab) => void
  settings: StudioSettings
  shaderPacks: readonly ShaderPackInfo[]
  shaderPackStatus: ShaderPackStatus
  onAddShaderPack: () => void
  onPreset: (preset: Exclude<PresetId, 'custom'>) => void
  onPatch: (partial: Partial<StudioSettings>, markCustom?: boolean) => void
  onReset: () => void
  clipY: number | null
  height: number
  onClipY: (y: number | null) => void
  emissiveCount: number
  hasEdits: boolean
  stageAspect: number
  busy: boolean
  onCopy: () => void
  onSave: () => void
  onBatchSave: () => void
  onSaveThumbnail: () => void
  onSaveSheet: () => void
  canSaveToBuild: boolean
  pictureCount: number
  onSavePicture: () => void
}): ReactElement {
  const exportSize = studioExportSize(settings, stageAspect)
  const aspectValue =
    settings.resolution === 'custom'
      ? (detectAspectRatio(exportSize.width, exportSize.height) ?? 'custom')
      : settings.aspect
  // the pack replaces these looks, so their controls would do nothing
  const packed = shaderPackStatus.active
  const topY = Math.max(height - 1, 0)
  const set =
    <K extends keyof StudioSettings>(key: K, custom?: boolean) =>
    (value: StudioSettings[K]): void =>
      onPatch({ [key]: value }, custom)
  const toggleAngle = (id: StudioCameraPreset, on: boolean): void => {
    const next = on ? [...settings.sheetViews, id] : settings.sheetViews.filter((v) => v !== id)
    if (next.length > 0) onPatch({ sheetViews: next })
  }

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => onTabChange(v as StudioRailTab)}
      className="flex h-full min-h-0 flex-col gap-0"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-border-subtle px-3 py-2">
        <TabsList variant="pill" className="grid w-full grid-cols-3">
          <TabsTrigger value="look">
            <Sparkles aria-hidden="true" className="size-3.5" />
            Look
          </TabsTrigger>
          <TabsTrigger value="camera">
            <Camera aria-hidden="true" className="size-3.5" />
            Camera
          </TabsTrigger>
          <TabsTrigger value="export">
            <Download aria-hidden="true" className="size-3.5" />
            Export
          </TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="look" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
        <div className="flex flex-col gap-2">
          <SectionTitle
            title="Presets"
            badge={
              settings.preset === 'custom' ? (
                <Badge variant="outline" className="text-2xs">
                  Custom
                </Badge>
              ) : null
            }
          />
          <PresetGrid value={settings.preset} onChange={onPreset} />
        </div>

        <div className="flex flex-col gap-3 border-t border-border-subtle pt-3">
          <SectionTitle title="Shader pack" />
          <ShaderPackField
            packs={shaderPacks}
            value={settings.shaderPack}
            status={shaderPackStatus}
            onChange={set('shaderPack')}
            onAdd={onAddShaderPack}
          />
        </div>

        <div className="flex flex-col gap-3 border-t border-border-subtle pt-3">
          <SectionTitle title="Lighting & Sky" />
          <SegmentedField<StudioSettings['dimension']>
            label="Dimension"
            value={settings.dimension}
            options={[
              ['overworld', 'Overworld'],
              ['nether', 'Nether'],
              ['end', 'End']
            ]}
            onChange={set('dimension', true)}
          />
          {!packed && (
            <SegmentedField<StudioSettings['lightingMode']>
              label="Shading"
              ariaLabel="Shading mode"
              value={settings.lightingMode}
              options={[
                ['sun', 'Sun'],
                ['game', 'Game'],
                ['flat', 'Flat']
              ]}
              onChange={set('lightingMode', true)}
            />
          )}

          {(packed ? settings.dimension === 'overworld' : settings.lightingMode === 'sun') && (
            <>
              <SliderRow
                label="Sun azimuth"
                value={settings.sunAzimuth}
                format={deg}
                min={0}
                max={360}
                step={1}
                onChange={set('sunAzimuth', true)}
              />
              <SliderRow
                label="Sun elevation"
                value={settings.sunElevation}
                format={deg}
                min={-15}
                max={85}
                step={1}
                onChange={set('sunElevation', true)}
              />
              {!packed && (
                <SliderRow
                  label="Sun intensity"
                  value={settings.sunIntensity}
                  min={0.2}
                  max={2}
                  step={0.05}
                  onChange={set('sunIntensity', true)}
                />
              )}
            </>
          )}

          {!packed && (
            <>
              <Field label="Backdrop">
                <Select
                  value={settings.backdrop}
                  onValueChange={(v) => onPatch({ backdrop: v as BackdropMode }, true)}
                >
                  <SelectTrigger size="sm" aria-label="Backdrop">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="sky">Physical sky dome</SelectItem>
                    <SelectItem value="studio">Studio gradient</SelectItem>
                    <SelectItem value="solid">Solid color</SelectItem>
                    <SelectItem value="transparent">Transparent PNG</SelectItem>
                  </SelectContent>
                </Select>
              </Field>

              {(settings.backdrop === 'studio' || settings.backdrop === 'solid') && (
                <Field label="Background color">
                  <ColorField value={settings.bgColor} onChange={set('bgColor', true)} />
                </Field>
              )}

              {settings.lightingMode === 'sun' && (
                <>
                  <SwitchField
                    label="Ground shadow catcher"
                    checked={settings.groundShadow}
                    onChange={set('groundShadow', true)}
                  />
                  {settings.groundShadow && (
                    <SliderRow
                      label="Shadow opacity"
                      value={settings.groundShadowOpacity}
                      min={0.05}
                      max={0.75}
                      step={0.05}
                      onChange={set('groundShadowOpacity', true)}
                    />
                  )}
                </>
              )}

              {settings.backdrop !== 'transparent' && (
                <>
                  <SwitchField
                    label="Atmospheric haze (perspective)"
                    checked={settings.fog}
                    onChange={set('fog', true)}
                  />
                  {settings.fog && (
                    <SliderRow
                      label="Haze density"
                      value={settings.fogDensity}
                      min={0.05}
                      max={1}
                      step={0.05}
                      onChange={set('fogDensity', true)}
                    />
                  )}
                </>
              )}
            </>
          )}
        </div>

        {!packed && (
          <div className="flex flex-col gap-3 border-t border-border-subtle pt-3">
            <SectionTitle
              title="Shaders & Post"
              badge={
                emissiveCount > 0 ? (
                  <Badge variant="outline" className="font-mono text-2xs tabular-nums">
                    {emissiveCount} light {emissiveCount === 1 ? 'block' : 'blocks'}
                  </Badge>
                ) : null
              }
            />

            <SliderRow
              label="Ambient occlusion (N8AO)"
              value={settings.aoStrength}
              format={offOrPct(0.01)}
              min={0}
              max={2}
              step={0.05}
              disabled={settings.backdrop === 'transparent'}
              onChange={set('aoStrength', true)}
            />

            <SliderRow
              label="Emissive glow"
              value={settings.emissiveGlow}
              format={offOrPct(0.01)}
              min={0}
              max={2.5}
              step={0.05}
              onChange={set('emissiveGlow', true)}
            />

            {settings.emissiveGlow > 0.01 && (
              <SwitchField
                label="Warm block light fill"
                checked={settings.emissiveLights}
                onChange={set('emissiveLights', true)}
              />
            )}

            <SliderRow
              label="Selective bloom"
              value={settings.bloomStrength}
              format={offOrPct(0.005)}
              min={0}
              max={1.4}
              step={0.02}
              onChange={set('bloomStrength', true)}
            />

            {settings.lightingMode === 'sun' && (
              <SliderRow
                label="Water sheen"
                value={settings.waterSheen}
                format={offOrPct(0.05, 'Vanilla')}
                min={0}
                max={1}
                step={0.05}
                onChange={set('waterSheen', true)}
              />
            )}

            <SegmentedField<DofMode>
              label="Depth of field"
              ariaLabel="Depth of field mode"
              value={settings.dofMode}
              options={[
                ['off', 'Off'],
                ['tilt-shift', 'Tilt-Shift'],
                ['focus', 'Radial']
              ]}
              onChange={set('dofMode', true)}
            />

            {settings.dofMode !== 'off' && (
              <>
                <SliderRow
                  label="Blur strength"
                  value={settings.dofAperture}
                  min={0}
                  max={1}
                  step={0.05}
                  onChange={set('dofAperture', true)}
                />
                <p className="text-xs text-fg-muted">
                  Click anywhere on the preview stage to move the focal point.
                </p>
              </>
            )}

            <SegmentedField<'blend' | 'opaque'>
              label="Stained glass"
              ariaLabel="Stained glass rendering"
              value={settings.glass}
              options={[
                ['blend', 'Translucent'],
                ['opaque', 'Solid tint']
              ]}
              onChange={set('glass', true)}
            />

            <Collapsible>
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  className="focus-ring flex w-full items-center justify-between rounded-md py-1 text-xs font-semibold tracking-wide text-fg-secondary uppercase can-hover:text-fg"
                >
                  <span className="flex items-center gap-1.5">
                    <Sliders aria-hidden="true" className="size-3.5" />
                    Color grading
                  </span>
                  <ChevronDown aria-hidden="true" className="size-3.5" />
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent className="flex flex-col gap-3 pt-2">
                <SegmentedField<StudioSettings['toneMapping']>
                  label="Tone mapping"
                  value={settings.toneMapping}
                  options={[
                    ['neutral', 'Neutral'],
                    ['aces', 'ACES'],
                    ['linear', 'Linear']
                  ]}
                  onChange={set('toneMapping', true)}
                />
                <SliderRow
                  label="Exposure"
                  value={settings.exposure}
                  format={(v) => v.toFixed(2)}
                  min={0.5}
                  max={1.8}
                  step={0.02}
                  onChange={set('exposure', true)}
                />
                <SliderRow
                  label="Contrast"
                  value={settings.contrast}
                  format={signedPct}
                  min={-0.4}
                  max={0.5}
                  step={0.02}
                  onChange={set('contrast', true)}
                />
                <SliderRow
                  label="Saturation"
                  value={settings.saturation}
                  format={signedPct}
                  min={-1}
                  max={0.6}
                  step={0.02}
                  onChange={set('saturation', true)}
                />
                <SliderRow
                  label="Temperature"
                  value={settings.temperature}
                  format={(v) =>
                    v === 0
                      ? 'Neutral'
                      : v > 0
                        ? `Warm +${Math.round(v * 100)}`
                        : `Cool ${Math.round(v * 100)}`
                  }
                  min={-0.5}
                  max={0.5}
                  step={0.02}
                  onChange={set('temperature', true)}
                />
                <SliderRow
                  label="Vignette"
                  value={settings.vignette}
                  min={0}
                  max={0.8}
                  step={0.02}
                  disabled={settings.backdrop === 'transparent'}
                  onChange={set('vignette', true)}
                />
              </CollapsibleContent>
            </Collapsible>
          </div>
        )}

        <Button size="sm" variant="ghost" className="w-full shrink-0" onClick={onReset}>
          <RotateCcw aria-hidden="true" />
          Reset look to defaults
        </Button>
      </TabsContent>

      <TabsContent
        value="camera"
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3"
      >
        <div className="flex flex-col gap-3">
          <SectionTitle title="Lens & Framing" />
          {!packed && (
            <SegmentedField<'isometric' | 'perspective'>
              label="Projection"
              ariaLabel="Camera projection"
              value={settings.projection}
              options={[
                ['isometric', 'Isometric'],
                ['perspective', 'Perspective']
              ]}
              onChange={set('projection')}
            />
          )}

          {(packed || settings.projection === 'perspective') && (
            <SliderRow
              label="Field of view"
              value={settings.fov}
              format={deg}
              min={20}
              max={90}
              step={1}
              onChange={set('fov')}
            />
          )}

          <Field label="Aspect crop frame">
            <Select
              value={aspectValue}
              onValueChange={(v) => {
                if (v !== 'custom') onPatch(patchAspectRatio(v as AspectRatio, settings))
              }}
            >
              <SelectTrigger size="sm" aria-label="Aspect ratio">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="16:9">16:9 Widescreen</SelectItem>
                <SelectItem value="4:3">4:3 Classic</SelectItem>
                <SelectItem value="1:1">1:1 Square</SelectItem>
                <SelectItem value="9:16">9:16 Vertical / Shorts</SelectItem>
                <SelectItem value="free">Free (match viewport)</SelectItem>
                {aspectValue === 'custom' && (
                  <SelectItem value="custom">
                    Custom ({exportSize.width} × {exportSize.height})
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
          </Field>

          <SegmentedField<CompositionGuide>
            label="Composition guide"
            value={settings.guides}
            options={[
              ['none', 'Off'],
              ['thirds', 'Thirds'],
              ['center', 'Center']
            ]}
            onChange={set('guides')}
          />
        </div>

        <div className="flex flex-col gap-3 border-t border-border-subtle pt-3">
          <SectionTitle title="Section & Layers" />
          {height > 1 && (
            <SliderRow
              label="Height cutaway"
              value={clipY ?? topY}
              display={clipY === null ? 'Full height' : `Y ≤ ${clipY}`}
              min={0}
              max={topY}
              step={1}
              onChange={(y) => onClipY(y >= topY ? null : y)}
            />
          )}
          {hasEdits && (
            <SwitchField
              label="Include hand edits"
              checked={settings.includeEdits}
              onChange={set('includeEdits')}
            />
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-border-subtle pt-3">
          <SectionTitle
            title="Contact sheet angles"
            badge={
              <span className="font-mono text-2xs text-fg-muted tabular-nums">
                {settings.sheetViews.length} selected
              </span>
            }
          />
          <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
            {STUDIO_CAMERA_PRESETS.map((angle) => (
              <Field key={angle.id} label={angle.short} orientation="horizontal">
                <Checkbox
                  checked={settings.sheetViews.includes(angle.id)}
                  onCheckedChange={(on) => toggleAngle(angle.id, on === true)}
                />
              </Field>
            ))}
          </div>
          <SwitchField
            label="Angle labels on sheet"
            checked={settings.sheetLabels}
            onChange={set('sheetLabels')}
          />
        </div>
      </TabsContent>

      <TabsContent
        value="export"
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3"
      >
        <div className="flex flex-col gap-3">
          <SectionTitle
            title="Output"
            badge={
              <span className="font-mono text-2xs text-fg-muted tabular-nums">
                {exportSize.width} × {exportSize.height}
              </span>
            }
          />

          <SegmentedField<RenderImageFormat>
            label="Image format"
            value={settings.format}
            options={[
              ['png', 'PNG'],
              ['webp', 'WebP'],
              ['jpeg', 'JPEG']
            ]}
            onChange={set('format')}
          />

          {settings.format !== 'png' && (
            <SliderRow
              label="Compression quality"
              value={settings.quality}
              min={0.6}
              max={1}
              step={0.02}
              onChange={set('quality')}
            />
          )}

          <ResolutionField
            resolution={settings.resolution}
            width={exportSize.width}
            height={exportSize.height}
            disabled={busy}
            onPresetChange={(preset) => onPatch(patchResolutionPreset(preset, exportSize))}
            onCustomSizeChange={(w, h) => onPatch(patchCustomResolution(w, h))}
          />

          {!packed && (
            <SegmentedField<'1' | '2'>
              label="Anti-aliasing (SSAA)"
              ariaLabel="Supersampling"
              value={String(settings.ssaa) as '1' | '2'}
              options={[
                ['1', '1× Fast'],
                ['2', '2× Crisp']
              ]}
              onChange={(v) => onPatch({ ssaa: v === '2' ? 2 : 1 })}
            />
          )}

          {!packed && (
            <SwitchField
              label="Tight auto-crop to build"
              checked={settings.autoCrop}
              onChange={set('autoCrop')}
            />
          )}
        </div>

        <div className="flex flex-col gap-2 border-t border-border-subtle pt-3">
          <SectionTitle title="Export actions" />
          <Button variant="primary" disabled={busy} onClick={onSave}>
            <Download aria-hidden="true" />
            {settings.shotMode === 'sheet' ? 'Save contact sheet' : 'Save image'}
          </Button>
          <Button variant="outline" disabled={busy} onClick={onCopy}>
            <Copy aria-hidden="true" />
            Copy PNG to clipboard
          </Button>
          {settings.shotMode === 'sheet' && (
            <Button variant="outline" disabled={busy} onClick={onBatchSave}>
              <FolderDown aria-hidden="true" />
              Export {settings.sheetViews.length} angles to folder
            </Button>
          )}
        </div>

        <div className="flex flex-col gap-2 border-t border-border-subtle pt-3">
          <SectionTitle
            title="Project pictures"
            badge={
              <span className="text-2xs text-fg-muted tabular-nums">{pictureCount} saved</span>
            }
          />
          <SwitchField
            label="Save exports here too"
            checked={settings.saveToProject}
            onChange={set('saveToProject')}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !canSaveToBuild}
            onClick={onSavePicture}
          >
            <ImagePlus aria-hidden="true" />
            Save here
          </Button>
          <p className="text-xs text-fg-muted">You can use these when you publish.</p>
        </div>

        <div className="flex flex-col gap-2 border-t border-border-subtle pt-3">
          <SectionTitle title="Build artwork" />
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !canSaveToBuild}
            onClick={onSaveThumbnail}
          >
            <ImageIcon aria-hidden="true" />
            Set as Gallery thumbnail
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !canSaveToBuild}
            onClick={onSaveSheet}
          >
            <Layers aria-hidden="true" />
            Save as version render sheet
          </Button>
          <p className="text-xs text-fg-muted">
            Updates this version’s preview in the Gallery and Review screens without re-running the
            build script.
          </p>
        </div>
      </TabsContent>
    </Tabs>
  )
}
