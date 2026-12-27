import type { ReactElement } from 'react'
import { ChevronDown, Maximize2 } from 'lucide-react'
import { Button } from '@/shared/ui/primitives/button'
import { Field } from '@/shared/ui/primitives/field'
import { NumberField } from '@/shared/ui/primitives/number-field'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/primitives/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '@/shared/ui/primitives/select'
import {
  MAX_RENDER_DIMENSION,
  MIN_RENDER_DIMENSION,
  RESOLUTION_OPTIONS,
  type ResolutionPreset
} from '@/entities/viewer/lib/cinematic/presets'

export interface ResolutionFieldProps {
  resolution: ResolutionPreset
  width: number
  height: number
  disabled?: boolean
  /** Elevates the preset menu to `z-popover` when mounted inside a Popover. */
  inPopover?: boolean
  onPresetChange: (preset: ResolutionPreset) => void
  onCustomSizeChange: (width: number, height: number) => void
}

export function ResolutionField({
  resolution,
  width,
  height,
  disabled,
  inPopover,
  onPresetChange,
  onCustomSizeChange
}: ResolutionFieldProps): ReactElement {
  return (
    <div className="flex flex-col gap-2">
      <Field label="Resolution">
        <Select
          value={resolution}
          disabled={disabled}
          onValueChange={(v) => onPresetChange(v as ResolutionPreset)}
        >
          <SelectTrigger size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={inPopover ? 'z-popover' : undefined}>
            {RESOLUTION_OPTIONS.map((r) => (
              <SelectItem key={r.id} value={r.id}>
                {r.label}
              </SelectItem>
            ))}
            <SelectSeparator />
            <SelectItem value="custom">Custom</SelectItem>
          </SelectContent>
        </Select>
      </Field>

      <div className="grid grid-cols-2 gap-2">
        <Field label="Width">
          <NumberField
            size="sm"
            value={width}
            min={MIN_RENDER_DIMENSION}
            max={MAX_RENDER_DIMENSION}
            step={1}
            unit="px"
            hideStepper
            disabled={disabled}
            onValueChange={(next) => {
              if (next !== null) onCustomSizeChange(next, height)
            }}
          />
        </Field>
        <Field label="Height">
          <NumberField
            size="sm"
            value={height}
            min={MIN_RENDER_DIMENSION}
            max={MAX_RENDER_DIMENSION}
            step={1}
            unit="px"
            hideStepper
            disabled={disabled}
            onValueChange={(next) => {
              if (next !== null) onCustomSizeChange(width, next)
            }}
          />
        </Field>
      </div>
    </div>
  )
}

export function ResolutionPopover({
  resolution,
  width,
  height,
  disabled,
  onPresetChange,
  onCustomSizeChange
}: Omit<ResolutionFieldProps, 'inPopover'>): ReactElement {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          aria-label={`Resolution: ${width} by ${height} pixels`}
          className="gap-1.5 font-mono tabular-nums"
        >
          <Maximize2 aria-hidden="true" className="size-3.5 text-fg-muted" />
          <span>
            {width} × {height}
          </span>
          <ChevronDown aria-hidden="true" className="size-3.5 text-fg-muted" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3">
        <ResolutionField
          resolution={resolution}
          width={width}
          height={height}
          disabled={disabled}
          inPopover
          onPresetChange={onPresetChange}
          onCustomSizeChange={onCustomSizeChange}
        />
      </PopoverContent>
    </Popover>
  )
}
