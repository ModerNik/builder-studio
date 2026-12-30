import { useEffect, useRef, type ReactElement, type ReactNode } from 'react'
import { Images, Info } from 'lucide-react'
import { Badge } from '@/shared/ui/primitives/badge'
import { Button } from '@/shared/ui/primitives/button'
import { Checkbox } from '@/shared/ui/primitives/checkbox'
import { Field } from '@/shared/ui/primitives/field'
import { Input } from '@/shared/ui/primitives/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '@/shared/ui/primitives/select'
import { TagInput } from '@/shared/ui/primitives/tag-input'
import { Textarea } from '@/shared/ui/primitives/textarea'
import { ImageMedia } from '@/shared/ui/data/ImageCards'
import type { Picture } from '@/shared/ui/data/Pictures'
import { InlineNotice } from '@/shared/ui/feedback/Alert'
import type { FormView } from '../model/view'

export const FormNote = ({ children }: { children: ReactNode }): ReactElement => (
  <span className="me-auto flex min-w-0 flex-1 items-start gap-2 text-sm text-fg-secondary max-sm:basis-full">
    <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-info-text" />
    {children}
  </span>
)

const WhatIsSent = ({
  schematic,
  className
}: {
  schematic: boolean
  className: string
}): ReactElement => (
  <p className={`text-sm text-fg-muted ${className}`}>
    {schematic
      ? 'Only the schematic, pictures and text are uploaded. Chats and other project files stay on your PC.'
      : 'Only the pictures and text are uploaded. The schematic, chats and other project files stay on your PC.'}
  </p>
)

function PicturesColumn({
  pictures,
  max,
  schematic,
  error,
  onChoose
}: {
  pictures: Picture[]
  max: number
  schematic: boolean
  error?: string
  onChoose: () => void
}): ReactElement {
  const [cover, ...rest] = pictures
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <section
        aria-label="Pictures"
        className="flex flex-col gap-2 max-sm:flex-row max-sm:items-center max-sm:gap-3"
      >
        <ImageMedia
          src={cover?.src}
          alt="Cover picture"
          aspect="16 / 10"
          className="rounded-xl border border-border-subtle max-sm:w-32"
          fallback={
            <>
              <Images aria-hidden className="size-5" />
              <span className="max-sm:text-xs">No pictures yet</span>
            </>
          }
        >
          {cover && <Badge className="absolute start-1.5 bottom-1.5">Cover</Badge>}
        </ImageMedia>
        {rest.length > 0 && (
          <ul className="grid grid-cols-4 gap-1.5 max-sm:hidden">
            {rest.slice(0, 4).map((p, i) => (
              <li key={p.id} className="relative">
                <ImageMedia
                  src={p.src}
                  alt={p.label}
                  aspect="16 / 10"
                  className="rounded-md border border-border-subtle"
                />
                {i === 3 && rest.length > 4 && (
                  <span className="absolute inset-0 grid place-items-center rounded-md bg-surface-scrim text-sm font-medium text-white">
                    +{rest.length - 4}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="flex min-w-0 flex-col gap-1.5 max-sm:flex-1">
          <span className="hidden text-sm text-fg-secondary max-sm:block">
            {pictures.length} of {max} pictures
          </span>
          <Button size="sm" variant="outline" className="w-full" onClick={onChoose}>
            <Images aria-hidden /> Choose pictures
            <span className="text-fg-muted tabular-nums max-sm:hidden">
              {pictures.length} of {max}
            </span>
          </Button>
        </div>
      </section>
      {error && (
        <InlineNotice tone="danger" className="text-sm">
          {error}
        </InlineNotice>
      )}
      <WhatIsSent schematic={schematic} className="max-sm:hidden" />
    </div>
  )
}

const NONE = 'none'

function OptionField({
  label,
  options,
  value,
  onChange
}: {
  label: string
  options: readonly { id: string; label: string }[]
  value: string | null
  onChange: (id: string | null) => void
}): ReactElement {
  // an option the site has since removed counts as none
  const known = options.some((o) => o.id === value) ? value! : NONE
  return (
    <Field label={label}>
      <Select value={known} onValueChange={(id) => onChange(id === NONE ? null : id)}>
        <SelectTrigger className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>No {label.toLowerCase()}</SelectItem>
          <SelectSeparator />
          {options.map((o) => (
            <SelectItem key={o.id} value={o.id}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}

export function PublishFormFields({
  form,
  errors,
  features,
  pictures,
  tagText,
  suggestions,
  versions,
  version,
  quiet,
  onChange,
  onTagText,
  onVersion,
  onPictures
}: FormView & {
  /** Something above the form has to be read first: the title doesn't take the focus. */
  quiet: boolean
}): ReactElement {
  const root = useRef<HTMLDivElement>(null)
  const limits = features?.limits
  const wrong = !!errors.title || !!errors.pictures
  // sent with something missing: go to the first field that needs it
  useEffect(() => {
    if (wrong) root.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()
  }, [wrong])
  return (
    <div ref={root} className="grid gap-x-5 gap-y-4 sm:grid-cols-[16rem_minmax(0,1fr)]">
      <PicturesColumn
        pictures={pictures}
        max={limits?.images ?? 10}
        schematic={form.schematic}
        error={errors.pictures}
        onChoose={onPictures}
      />
      <div className="flex min-w-0 flex-col gap-3.5">
        <Field label="Title" required error={errors.title}>
          <Input
            autoFocus={!quiet}
            value={form.title}
            maxLength={limits?.title ?? 80}
            onChange={(e) => onChange({ title: e.target.value })}
          />
        </Field>
        <Field label="Description">
          <Textarea
            value={form.description}
            maxLength={limits?.description ?? 4000}
            onChange={(e) => onChange({ description: e.target.value })}
            className="min-h-24 text-(length:--density-text)"
          />
        </Field>
        <div className="grid gap-3.5 sm:grid-cols-2">
          <OptionField
            label="Category"
            options={features?.categories ?? []}
            value={form.category}
            onChange={(category) => onChange({ category })}
          />
          <OptionField
            label="Style"
            options={features?.styles ?? []}
            value={form.style}
            onChange={(style) => onChange({ style })}
          />
        </div>
        <Field label="Tags" error={errors.tags}>
          <TagInput
            tags={form.tags}
            onTagsChange={(tags) => onChange({ tags })}
            text={tagText}
            onTextChange={onTagText}
            suggestions={suggestions}
            max={limits?.tags ?? 10}
          />
        </Field>
        <Field label="Version">
          <Select value={version} onValueChange={onVersion}>
            <SelectTrigger className="w-full font-mono">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {versions.map((v) => (
                <SelectItem
                  key={v.path}
                  value={v.path}
                  className="font-mono"
                  description={v.description}
                >
                  {v.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field
          label="Include the schematic"
          hint="People can download the build. Without it, the page also has no size or material list."
          orientation="horizontal"
        >
          <Checkbox
            checked={form.schematic}
            onCheckedChange={(on) => onChange({ schematic: on === true })}
          />
        </Field>
        <Field label="Made with AI" orientation="horizontal">
          <Checkbox
            checked={form.madeWithAi}
            onCheckedChange={(on) => onChange({ madeWithAi: on === true })}
          />
        </Field>
        <WhatIsSent schematic={form.schematic} className="sm:hidden" />
      </div>
    </div>
  )
}
