// What the Publish dialog shows and why, without React.
import type {
  ProjectPicture,
  PublishForm,
  PublishInfo,
  PublishProblem,
  PublishRun,
  SiteState
} from '@shared/api'
import { supportedExportFormats } from '@shared/minecraft'
import { isTag, toTag } from '@/shared/lib/tags'

/** The site takes builds for Minecraft 1.13 and newer. */
export const canPublish = (minecraftVersion: string): boolean =>
  !supportedExportFormats(minecraftVersion).includes('schematic')

export type ViewName =
  'loading' | 'sign-in' | 'form' | 'upload' | 'failed' | 'done' | 'published' | 'gone' | 'too-old'

/** Failures that the person can only retry; the others are fixed in the form or with the button above it. */
const RETRY: readonly PublishProblem['kind'][] = ['offline', 'busy', 'other']
export const canRetry = (problem?: PublishProblem): boolean =>
  !!problem && RETRY.includes(problem.kind)

/** A failed upload in one line, for where the dialog isn't open. */
export function problemText(problem?: PublishProblem): string {
  switch (problem?.kind) {
    case 'offline':
      return 'The connection was lost. Retry to continue where it stopped.'
    case 'busy':
      return 'The site is busy. Try again in a few minutes.'
    case 'signed-out':
      return 'You were signed out. Sign in again to continue.'
    case 'paused':
      return 'Publishing is paused. Please try again later.'
    case 'blocked':
      return 'A moderator has blocked your account from publishing.'
    case 'username':
      return 'Choose a username first.'
    case 'space':
      return 'There isn’t enough space left in your account.'
    case 'too-large':
      return 'This build is too large.'
    case 'gone':
      return 'The site no longer has this build.'
    default:
      return problem?.message || 'Something went wrong.'
  }
}

export function viewOf({
  site,
  info,
  checking,
  run,
  editing,
  supported
}: {
  site: SiteState | undefined
  info: PublishInfo | undefined
  /** The site is still being asked about the published build. */
  checking: boolean
  /** The upload that runs, or whose result hasn't been read yet. */
  run: PublishRun | undefined
  /** The person went from the published build to the form. */
  editing: boolean
  /** The build has a version the site accepts. */
  supported: boolean
}): ViewName {
  if (run?.state === 'running') return 'upload'
  if (run?.state === 'done') return 'done'
  if (run?.problem?.kind === 'gone') return 'gone'
  if (canRetry(run?.problem)) return 'failed'
  if (!site || !info) return 'loading'
  if (site.signIn) return 'sign-in'
  if (run || editing) return supported ? 'form' : 'too-old'
  if (info.problem?.kind === 'gone') return 'gone'
  if (info.site?.status === 'published' || info.site?.status === 'pending') return 'published'
  if (!supported) return 'too-old'
  if (info.site && checking) return 'loading'
  if (!site.signedIn && !info.form && !info.site) return 'sign-in'
  return 'form'
}

/** The one thing that keeps the form from being sent. */
export function problemOf({
  site,
  info,
  run,
  version,
  schematic
}: {
  site: SiteState
  info: PublishInfo
  run: PublishRun | undefined
  version: string
  /** The form includes the schematic. */
  schematic: boolean
}): PublishProblem | null {
  if (!site.reachable || !site.features) return { kind: 'offline' }
  if (!site.signedIn) return { kind: 'signed-out' }
  if (!site.features.publishing.enabled) return { kind: 'paused' }
  if (site.account && !site.account.username) return { kind: 'username' }
  const failed = run?.state === 'failed' ? run.problem : undefined
  switch (failed?.kind) {
    case 'space': {
      if (run?.schematic && !schematic) break // needs less now, and the site checks again
      const left = site.account ? site.account.storageLimit - site.account.storageUsed : failed.left
      if (left < failed.needed) return { ...failed, left: Math.max(0, left) }
      break
    }
    case 'too-large':
      if (schematic && version === run?.version) return failed
      break
    case 'blocked':
    case 'paused':
      return failed
  }
  return info.problem?.kind === 'blocked' || info.problem?.kind === 'other' ? info.problem : null
}

const nameIn = (path: string): string | undefined => /_((?:pictures|3d)\/[^/]+)$/.exec(path)?.[1]

/** The chosen pictures for another version: the same views of it, and the person's own. An automatic view it
 *  doesn't have is left out, as it would show the wrong version. */
export function picturesFor(
  chosen: readonly string[],
  version: string,
  pictures: readonly ProjectPicture[]
): string[] {
  const stem = version.replace(/\.litematica?$/i, '')
  const here = new Map(pictures.map((p) => [nameIn(p.path), p.path]))
  const next = chosen.flatMap((path) => {
    const same = here.get(nameIn(path))
    if (same) return [same]
    // one of this version that is not in its folder any more was deleted
    return nameIn(path)?.startsWith('3d/') || path.startsWith(`${stem}_pictures/`) ? [] : [path]
  })
  return [...new Set(next)]
}

const FIRST_VIEWS = ['iso_se', 'eye_s', 'iso_nw', 'iso_ne', 'iso_sw']

/** Up to five of the person's own pictures, else the engine's best views. */
export function firstPictures(pictures: readonly ProjectPicture[]): string[] {
  const own = pictures.filter((p) => p.kind === 'studio').map((p) => p.path)
  if (own.length) return own.slice(0, 5)
  return FIRST_VIEWS.flatMap(
    (view) => pictures.find((p) => p.path.endsWith(`/${view}.png`))?.path ?? []
  )
}

export interface FormErrors {
  title?: string
  pictures?: string
  tags?: string
}

/** What is wrong with the form. While it is being filled in, only text that can't become a tag is. */
export function errorsOf(form: PublishForm, tagText: string, sent: boolean): FormErrors {
  const tag = toTag(tagText)
  const errors: FormErrors = {}
  if (/[^\p{L}\d -]/u.test(tag) || /^-/.test(tag))
    errors.tags = 'Tags can only have letters, numbers, spaces and hyphens.'
  else if (tag.length > 24 || (sent && tag && !isTag(tag)))
    errors.tags = 'Tags need 2 to 24 characters.'
  if (!sent) return errors
  if (!form.title.trim()) errors.title = 'Give your build a title.'
  if (!form.pictures.length) errors.pictures = 'Add at least one picture.'
  return errors
}

/** The form as it is sent: text left in the tag field counts as a tag. */
export function withTypedTag(form: PublishForm, tagText: string, max: number): PublishForm {
  const tag = toTag(tagText)
  return isTag(tag) && !form.tags.includes(tag) && form.tags.length < max
    ? { ...form, tags: [...form.tags, tag] }
    : form
}
