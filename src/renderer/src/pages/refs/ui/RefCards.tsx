// Composed cards for link and note references on the References board.
import { useState, type ReactElement, type ReactNode } from 'react'
import { Check, Globe, MessageSquarePlus, Pencil, Trash2 } from 'lucide-react'
import type { Ref, RefUpdate } from '@shared/api'
import { cn } from '@/shared/lib/utils'
import { Badge } from '@/shared/ui/primitives/badge'
import { Button } from '@/shared/ui/primitives/button'
import { Field } from '@/shared/ui/primitives/field'
import { Input } from '@/shared/ui/primitives/input'
import { Link } from '@/shared/ui/primitives/link'
import { Textarea } from '@/shared/ui/primitives/textarea'
import { CopyButton } from '@/shared/ui/common/CopyButton'
import { IconAction } from '@/shared/ui/common/Tip'
import { formatLinkDisplay, formatShortDate } from '@/entities/ref/model/refs'
import { INVALID_LINK_MESSAGE, normalizeLinkUrl } from '../model/actions'

const refCardClass = (attached: boolean, extra: string): string =>
  cn(
    'group/ref flex rounded-2xl border bg-surface-raised transition-[border-color] duration-fast ease-standard',
    attached
      ? 'border-primary-solid ring-1 ring-primary-solid/30'
      : 'border-border-default can-hover:hover:border-border-strong',
    extra
  )

const IN_CHAT_BADGE = (
  <Badge variant="accent">
    <Check aria-hidden />
    In chat
  </Badge>
)

function EditCardFrame(p: {
  gap?: string
  saving: boolean
  canSave: boolean
  onCancel: () => void
  onSave: () => void
  children: ReactNode
}): ReactElement {
  return (
    <article
      className={cn(
        'flex flex-col rounded-2xl border border-border-strong bg-surface-raised p-3',
        p.gap ?? 'gap-3'
      )}
    >
      {p.children}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={p.onCancel}>
          Cancel
        </Button>
        <Button type="button" size="sm" disabled={p.saving || !p.canSave} onClick={p.onSave}>
          {p.saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </article>
  )
}

function RefCardActions(p: {
  attached: boolean
  subject: string
  copyText?: string
  onToggleAttach: () => void
  onEdit: () => void
  onDelete: () => void
  shrink?: boolean
}): ReactElement {
  return (
    <div
      className={cn(
        'flex items-center gap-0.5 opacity-0 transition-opacity duration-fast group-focus-within/ref:opacity-100 group-hover/ref:opacity-100 pointer-coarse:opacity-100',
        p.shrink && 'shrink-0'
      )}
    >
      <IconAction
        icon={p.attached ? Check : MessageSquarePlus}
        label={p.attached ? `Remove ${p.subject} from chat` : `Attach ${p.subject} to chat`}
        tip={p.attached ? 'Remove from chat' : 'Attach to chat'}
        size="xs"
        className={p.attached ? 'text-primary-text' : undefined}
        onClick={p.onToggleAttach}
      />
      {p.copyText && <CopyButton text={p.copyText} label={`Copy ${p.subject}`} size="xs" />}
      <IconAction
        icon={Pencil}
        label={`Edit ${p.subject}`}
        tip="Edit"
        size="xs"
        onClick={p.onEdit}
      />
      <IconAction
        icon={Trash2}
        label={`Delete ${p.subject}`}
        tip="Delete"
        size="xs"
        onClick={p.onDelete}
      />
    </div>
  )
}

export function LinkCard({
  refItem,
  attached,
  onToggleAttach,
  onUpdate,
  onDelete
}: {
  refItem: Ref
  attached: boolean
  onToggleAttach: () => void
  onUpdate: (patch: RefUpdate) => Promise<boolean>
  onDelete: () => void
}): ReactElement {
  const [editing, setEditing] = useState(false)
  const [url, setUrl] = useState(refItem.url ?? '')
  const [note, setNote] = useState(refItem.note)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const openEdit = (): void => {
    setUrl(refItem.url ?? '')
    setNote(refItem.note)
    setError(null)
    setEditing(true)
  }

  const save = async (): Promise<void> => {
    const valid = normalizeLinkUrl(url)
    if (!valid) {
      setError(INVALID_LINK_MESSAGE)
      return
    }
    setSaving(true)
    try {
      const ok = await onUpdate({ url: valid, note: note.trim() })
      if (ok) setEditing(false)
    } finally {
      setSaving(false)
    }
  }

  if (editing) {
    return (
      <EditCardFrame
        saving={saving}
        canSave={!!url.trim()}
        onCancel={() => setEditing(false)}
        onSave={() => void save()}
      >
        <Field label="Link URL" error={error ?? undefined}>
          <Input
            autoFocus
            value={url}
            aria-invalid={!!error}
            onChange={(e) => {
              setUrl(e.target.value)
              if (error) setError(null)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(false)
            }}
          />
        </Field>
        <Field label="Note">
          <Input
            placeholder="Optional note…"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(false)
              else if (e.key === 'Enter') void save()
            }}
          />
        </Field>
      </EditCardFrame>
    )
  }

  const { host, path } = formatLinkDisplay(refItem.url ?? '')
  return (
    <article className={refCardClass(attached, 'items-start gap-3 px-3.5 py-3')}>
      <span
        aria-hidden
        className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-sunken text-fg-muted"
      >
        <Globe className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            href={refItem.url}
            external
            className="min-w-0 max-w-full truncate text-base font-medium"
          >
            {host}
          </Link>
          {attached && IN_CHAT_BADGE}
        </div>
        {path && <p className="truncate font-mono text-xs text-fg-muted">{path}</p>}
        {refItem.note.trim() && <p className="text-sm text-fg-secondary">{refItem.note.trim()}</p>}
      </div>
      <RefCardActions
        attached={attached}
        subject={host}
        copyText={refItem.url}
        onToggleAttach={onToggleAttach}
        onEdit={openEdit}
        onDelete={onDelete}
        shrink
      />
    </article>
  )
}

export function NoteCard({
  refItem,
  attached,
  onToggleAttach,
  onSave,
  onDelete
}: {
  refItem: Ref
  attached: boolean
  onToggleAttach: () => void
  onSave: (note: string) => Promise<boolean>
  onDelete: () => void
}): ReactElement {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(refItem.note)
  const [saving, setSaving] = useState(false)

  const openEdit = (): void => {
    setDraft(refItem.note)
    setEditing(true)
  }

  const cancelEdit = (): void => {
    setDraft(refItem.note)
    setEditing(false)
  }

  const save = async (): Promise<void> => {
    const trimmed = draft.trim()
    if (!trimmed) {
      cancelEdit()
      return
    }
    if (trimmed === refItem.note.trim()) {
      setEditing(false)
      return
    }
    setSaving(true)
    try {
      const ok = await onSave(trimmed)
      if (ok) setEditing(false)
    } finally {
      setSaving(false)
    }
  }

  if (editing) {
    return (
      <EditCardFrame
        gap="gap-2.5"
        saving={saving}
        canSave={!!draft.trim()}
        onCancel={cancelEdit}
        onSave={() => void save()}
      >
        <Textarea
          autoFocus
          aria-label="Edit note"
          rows={Math.max(3, Math.min(10, draft.split('\n').length + 1))}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              cancelEdit()
            } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault()
              void save()
            }
          }}
        />
      </EditCardFrame>
    )
  }

  const dateLabel = formatShortDate(refItem.added)
  return (
    <article className={refCardClass(attached, 'flex-col justify-between gap-3 p-3.5')}>
      <button
        type="button"
        onClick={openEdit}
        aria-label="Edit note"
        className="focus-ring cursor-text rounded-xs text-start text-sm leading-5 whitespace-pre-wrap break-words text-fg"
      >
        {refItem.note}
      </button>
      <div className="flex items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-2">
          <span className="text-xs text-fg-muted">{dateLabel}</span>
          {attached && IN_CHAT_BADGE}
        </div>
        <RefCardActions
          attached={attached}
          subject="note"
          copyText={refItem.note}
          onToggleAttach={onToggleAttach}
          onEdit={openEdit}
          onDelete={onDelete}
        />
      </div>
    </article>
  )
}
