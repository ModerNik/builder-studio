// What the reference board does to a saved ref: update note/url, copy image, delete it.
import { toast } from 'sonner'
import type { Ref, RefUpdate } from '@shared/api'
import { studio } from '@/shared/api/studio'
import { copyImageToClipboard, errorText } from '@/entities/build/model/workspace'
import { asLink, refreshRefs, useChatRefs } from '@/entities/ref/model/refs'

export const INVALID_LINK_MESSAGE = 'Enter a valid http:// or https:// web address.'

/** Normalizes user-entered URL input (prepending https:// when missing) and validates it. */
export function normalizeLinkUrl(input: string): string | null {
  const raw = input.trim()
  const normalized = raw && !/^https?:\/\//i.test(raw) ? `https://${raw}` : raw
  return asLink(normalized)
}

export async function saveNote(name: string, r: Ref, note: string): Promise<boolean> {
  const trimmed = note.trim()
  if (trimmed === r.note) return true
  return updateRefItem(name, r, { note: trimmed })
}

export async function updateRefItem(name: string, r: Ref, patch: RefUpdate): Promise<boolean> {
  try {
    await studio.refs.update(name, r.id, patch)
    await refreshRefs(name)
    return true
  } catch (e) {
    toast.error(errorText(e))
    return false
  }
}

export async function removeRef(name: string, r: Ref): Promise<boolean> {
  try {
    useChatRefs.getState().remove(name, r.id)
    await studio.refs.remove(name, r.id)
    await refreshRefs(name)
    return true
  } catch (e) {
    toast.error(errorText(e))
    return false
  }
}

export const copyRefImage = (src: string): Promise<void> =>
  copyImageToClipboard(src, 'Image copied to clipboard')
