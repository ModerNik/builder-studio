// Compact add popovers for the reference board: Add link (URL + optional note) and Add note (multi-line).
import { useState, type ReactElement, type ReactNode } from 'react'
import { Link2, StickyNote, type LucideIcon } from 'lucide-react'
import type { RefAdd } from '@shared/api'
import { Button } from '@/shared/ui/primitives/button'
import { Field } from '@/shared/ui/primitives/field'
import { Input } from '@/shared/ui/primitives/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/primitives/popover'
import { Textarea } from '@/shared/ui/primitives/textarea'
import { INVALID_LINK_MESSAGE, normalizeLinkUrl } from '../model/actions'

function AddRefPopoverFrame({
  icon: Icon,
  label,
  canSubmit,
  onClose,
  onSubmit,
  children
}: {
  icon: LucideIcon
  label: string
  canSubmit: boolean
  onClose?: () => void
  onSubmit: () => Promise<boolean>
  children: (submit: () => void) => ReactNode
}): ReactElement {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const handleOpenChange = (next: boolean): void => {
    setOpen(next)
    if (!next) onClose?.()
  }

  const run = async (): Promise<void> => {
    if (!canSubmit || busy) return
    setBusy(true)
    try {
      if (await onSubmit()) handleOpenChange(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button variant="outline">
          <Icon aria-hidden />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-84 p-3">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            void run()
          }}
        >
          {children(() => void run())}
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!canSubmit || busy}>
              {busy ? 'Adding…' : label}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

export function AddLinkPopover({ onAdd }: { onAdd: (ref: RefAdd) => Promise<void> }): ReactElement {
  const [url, setUrl] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)

  const submit = async (): Promise<boolean> => {
    const valid = normalizeLinkUrl(url)
    if (!valid) {
      setError(INVALID_LINK_MESSAGE)
      return false
    }
    await onAdd({ kind: 'link', url: valid, note: note.trim() })
    setUrl('')
    setNote('')
    setError(null)
    return true
  }

  return (
    <AddRefPopoverFrame
      icon={Link2}
      label="Add link"
      canSubmit={!!url.trim()}
      onClose={() => setError(null)}
      onSubmit={submit}
    >
      {() => (
        <>
          <Field label="Link URL" error={error ?? undefined}>
            <Input
              autoFocus
              placeholder="https://…"
              value={url}
              aria-invalid={!!error}
              onChange={(e) => {
                setUrl(e.target.value)
                if (error) setError(null)
              }}
            />
          </Field>
          <Field label="Note" hint="Optional">
            <Input
              placeholder="What to take from this link…"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
        </>
      )}
    </AddRefPopoverFrame>
  )
}

export function AddNotePopover({ onAdd }: { onAdd: (ref: RefAdd) => Promise<void> }): ReactElement {
  const [note, setNote] = useState('')

  const submit = async (): Promise<boolean> => {
    const trimmed = note.trim()
    if (!trimmed) return false
    await onAdd({ kind: 'note', note: trimmed })
    setNote('')
    return true
  }

  return (
    <AddRefPopoverFrame
      icon={StickyNote}
      label="Add note"
      canSubmit={!!note.trim()}
      onSubmit={submit}
    >
      {(runSubmit) => (
        <Field label="Reference note">
          <Textarea
            autoFocus
            rows={4}
            placeholder="Palette idea, proportions, architectural detail…"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault()
                runSubmit()
              }
            }}
          />
        </Field>
      )}
    </AddRefPopoverFrame>
  )
}
