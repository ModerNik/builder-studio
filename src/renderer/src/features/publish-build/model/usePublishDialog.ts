import { useEffect, useRef, useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import type { PublishForm, PublishRun } from '@shared/api'
import { DEFAULT_MINECRAFT_VERSION } from '@shared/minecraft'
import { studio } from '@/shared/api/studio'
import { isTag, toTag } from '@/shared/lib/tags'
import { errorMessage } from '@/shared/ui/feedback/errors'
import type { Picture } from '@/shared/ui/data/Pictures'
import { askSite, signIn, useSite } from '@/entities/account/model/account'
import { useBuild } from '@/entities/build/model/builds'
import { pictureLabel, usePictures } from '@/entities/build/model/pictures'
import { mainVersionOf, versionName } from '@/entities/build/model/workspace'
import { useSettings } from '@/entities/settings/model/settings'
import { openRenderStudio, useRenderStudio } from '@/features/render-studio/model/store'
import {
  canPublish,
  errorsOf,
  firstPictures,
  picturesFor,
  problemOf,
  viewOf,
  withTypedTag
} from './form'
import { encodePicture, makePictures, pictureUrl } from './pictures'
import { closePublish, markSeen, usePublish } from './store'
import type { PublishView } from './view'

const FALLBACK_LIMITS = { images: 10, tags: 10, title: 80 }

/** Saves the form a moment after the last change, and at once when the dialog closes. */
function useSavedForm(build: string): (form: PublishForm) => void {
  const pending = useRef<{ form: PublishForm; timer: number }>(null)
  const [save] = useState(() => (form: PublishForm): void => {
    if (pending.current) window.clearTimeout(pending.current.timer)
    pending.current = { form, timer: window.setTimeout(flush, 500) }
  })
  function flush(): void {
    if (!pending.current) return
    const { form, timer } = pending.current
    window.clearTimeout(timer)
    pending.current = null
    studio.publish
      .saveForm(build, form)
      .catch((e) => toast.error('Couldn’t save your text', { description: errorMessage(e) }))
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- flush only reads the ref and the build this hook is for
  useEffect(() => flush, [])
  return save
}

function useTagSuggestions(text: string): readonly string[] {
  const typed = toTag(text)
  const [query, setQuery] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(typed), 200)
    return () => window.clearTimeout(timer)
  }, [typed])
  const tags = useQuery({
    queryKey: ['site-tags', query],
    queryFn: () => studio.publish.tags(query),
    enabled: !!query,
    placeholderData: keepPreviousData
  })
  return (query && tags.data) || []
}

/** The Publish dialog of one build, from opening to closing. */
export function usePublishDialog(
  build: string,
  asked?: string
): { open: boolean; title: string; view: PublishView; close: () => void } {
  const navigate = useNavigate()
  const queries = useQueryClient()
  const site = useSite()
  const { data: summary } = useBuild(build)
  const settings = useSettings().data
  const studioOpen = useRenderStudio((s) => s.open)
  const title = summary?.displayName || build

  /* the last upload, until its result has been read */
  const last = usePublish((s) => s.runs[build]) as PublishRun | undefined
  const seen = usePublish((s) => s.seen[build])
  const run = last && (last.state === 'running' || last.started !== seen) ? last : undefined

  /* what the project keeps, at once, then with what the site says */
  const local = useQuery({
    queryKey: ['publish', build, 'local'],
    queryFn: () => studio.publish.read(build),
    gcTime: 0
  })
  const checked = useQuery({
    queryKey: ['publish', build, 'checked'],
    queryFn: () => studio.publish.read(build, true),
    gcTime: 0
  })
  const info = checked.dataUpdatedAt >= local.dataUpdatedAt ? checked.data : local.data
  const reload = (): void => void queries.invalidateQueries({ queryKey: ['publish', build] })
  const ended = last?.ended
  useEffect(() => {
    if (!ended) return
    void queries.invalidateQueries({ queryKey: ['publish', build] })
    void askSite()
  }, [ended, build, queries])

  // a username or free space may come from the browser
  useEffect(() => {
    const ask = (): void => void askSite()
    ask()
    window.addEventListener('focus', ask)
    return () => window.removeEventListener('focus', ask)
  }, [])
  const signedIn = site?.signedIn
  const wasSignedIn = useRef(signedIn)
  useEffect(() => {
    if (signedIn && wasSignedIn.current === false)
      void queries.invalidateQueries({ queryKey: ['publish', build] })
    wasSignedIn.current = signedIn
  }, [signedIn, build, queries])

  /* the version */
  const minecraftOf = (v?: { minecraftVersion?: string } | null): string =>
    v?.minecraftVersion ??
    summary?.minecraftVersion ??
    settings?.minecraftVersion ??
    DEFAULT_MINECRAFT_VERSION
  const versions = (summary?.versions ?? []).filter((v) => canPublish(minecraftOf(v)))
  const main = mainVersionOf(summary)
  const [picked, setPicked] = useState(run?.version ?? asked)
  const version =
    versions.find((v) => v.path === picked) ??
    versions.find((v) => v.path === main?.path) ??
    versions[0]

  /* the form */
  const kept = usePictures(build, version?.path)
  const pictures = kept.data
  const sessions = useQuery({
    queryKey: ['agent-sessions', build],
    queryFn: () => studio.agent.sessions(build)
  })
  const [draft, setDraft] = useState<PublishForm | null>(null)
  const limits = site?.features?.limits ?? FALLBACK_LIMITS
  const ready = !!info && (!!draft || (!kept.isPending && !sessions.isPending))
  const saved: PublishForm = info?.form ?? {
    title: title.slice(0, limits.title),
    description: '',
    category: null,
    style: null,
    tags: [],
    madeWithAi: !!sessions.data?.length,
    schematic: true,
    pictures: firstPictures(pictures ?? [])
  }
  const current = draft ?? saved
  const form = {
    ...current,
    pictures:
      version && pictures ? picturesFor(current.pictures, version.path, pictures) : current.pictures
  }
  const save = useSavedForm(build)
  const change = (part: Partial<PublishForm>): void => {
    const next = { ...form, ...part }
    setDraft(next)
    save(next)
  }
  const [tagText, setTagText] = useState('')
  const suggestions = useTagSuggestions(tagText)
  const [sent, setSent] = useState(false)
  const [sending, setSending] = useState(false)
  const [editing, setEditing] = useState(false)
  const [chosen, setChosen] = useState<string[] | null>(null)
  const [making, setMaking] = useState(false)
  const leaving = useRef(new AbortController())
  useEffect(() => {
    const left = (leaving.current = new AbortController())
    return () => left.abort()
  }, [])

  const picture = (path: string): Picture => ({
    id: path,
    src: pictureUrl(path, pictures ?? []),
    label: pictureLabel(path)
  })
  const problem =
    site &&
    info &&
    version &&
    problemOf({ site, info, run, version: version.path, schematic: form.schematic })

  const close = (): void => {
    if (site?.signIn) void signIn('cancel')
    markSeen(build)
    closePublish()
  }
  const fix = (): void => {
    if (site && !site.signedIn && site.reachable) return void signIn('start')
    void askSite()
    reload()
  }
  const failed = (e: unknown): void => {
    toast.error('Couldn’t publish the build', { description: errorMessage(e) })
  }
  const submit = async (): Promise<void> => {
    setSent(true)
    const next = withTypedTag(form, tagText, limits.tags)
    if (!version || problem || sending || Object.keys(errorsOf(next, tagText, true)).length) return
    if (isTag(toTag(tagText))) setTagText('')
    change(next)
    setSending(true)
    const { signal } = leaving.current
    try {
      const images: Uint8Array<ArrayBuffer>[] = []
      for (const path of next.pictures) images.push(await encodePicture(path))
      if (signal.aborted) return
      await studio.publish.start(build, version.path, next, images)
      setEditing(true)
      setSent(false)
    } catch (e) {
      failed(e)
    } finally {
      setSending(false)
    }
  }
  const make = async (): Promise<void> => {
    if (!version) return
    setMaking(true)
    const { signal } = leaving.current
    try {
      const isMain = version.path === main?.path
      setChosen(await makePictures(build, version, minecraftOf(version), isMain, signal))
    } catch (e) {
      if (!signal.aborted)
        toast.error('Couldn’t make the pictures', { description: errorMessage(e) })
    } finally {
      setMaking(false)
    }
  }

  const name = viewOf({
    site,
    info: ready ? info : undefined,
    checking: checked.isPending,
    run,
    editing,
    supported: !!version
  })

  const view = ((): PublishView => {
    if (name === 'sign-in')
      return {
        name,
        signIn: site!.signIn,
        onSignIn: (action) => void signIn(action),
        onCancel: () => {
          // back to the form or the page that asked to sign in
          if (info?.form || info?.site || editing) return void signIn('cancel')
          close()
        }
      }
    if ((name === 'upload' || name === 'failed') && run)
      return {
        name,
        run,
        cover: pictureUrl(run.cover, pictures ?? []),
        onStop: () => void studio.publish.stop(build).catch(failed),
        onRetry: () => void studio.publish.retry(build).catch(failed),
        onBack: () => {
          setEditing(true)
          markSeen(build)
        }
      }
    if (name === 'done' && run?.result)
      return {
        name,
        result: run.result,
        update: run.update,
        cover: pictureUrl(run.cover, pictures ?? [])
      }
    if (name === 'gone')
      return {
        name,
        onPublish: () => {
          markSeen(build)
          setEditing(true)
        }
      }
    if (name === 'published' && info?.site) {
      const newer =
        main &&
        version?.path === main.path &&
        (versionName(main.path) !== info.site.version || main.mtime > Date.parse(info.site.at))
      return {
        name,
        site: info.site,
        origin: site!.origin,
        problem: info.problem,
        checking: checked.isFetching,
        newer: newer ? versionName(main.path) : undefined,
        cover: form.pictures[0] && pictureUrl(form.pictures[0], pictures ?? []),
        paused: site!.reachable && !site!.features?.publishing.enabled,
        onUpdate: () => setEditing(true),
        onFix: fix,
        onRemove: async () => {
          try {
            await studio.publish.remove(build)
            toast.success(`${title} was removed from the site`)
            close()
          } catch (e) {
            toast.error('Couldn’t remove the build', { description: errorMessage(e) })
          }
        }
      }
    }
    if (name === 'too-old')
      return {
        name,
        minecraftVersion: minecraftOf(main),
        onExport: () => {
          close()
          void navigate({ to: '/build/$name/ship', params: { name: build } })
        }
      }
    if (name !== 'form' || !site || !info || !version) return { name: 'loading' }

    if (chosen)
      return {
        name: 'pictures',
        max: limits.images,
        chosen: chosen.map(picture),
        own: (pictures ?? []).filter((p) => p.kind === 'studio').map((p) => picture(p.path)),
        views: (pictures ?? []).filter((p) => p.kind === 'engine').map((p) => picture(p.path)),
        making,
        onChange: setChosen,
        onStudio: () => openRenderStudio({ build, versionPath: version.path }),
        onMake: () => void make(),
        onBack: () => setChosen(null),
        onUse: () => {
          change({ pictures: chosen })
          setChosen(null)
        }
      }
    const page = info.site
    return {
      name: 'form',
      update: page?.status === 'published',
      atOnce: site.account?.approval === 'none' || page?.status === 'published',
      username: site.account?.username,
      site: new URL(site.origin).host,
      origin: site.origin,
      features: site.features,
      problem: problem ?? null,
      stopped: run?.state === 'stopped',
      refused:
        page?.status === 'hidden' || page?.status === 'rejected'
          ? { hidden: page.status === 'hidden', reason: page.reviewReason }
          : undefined,
      form,
      errors: errorsOf(form, tagText, sent),
      pictures: form.pictures.map(picture),
      tagText,
      suggestions,
      versions: versions.map((v) => ({
        path: v.path,
        label: versionName(v.path),
        description: v.path === main?.path ? 'Main version, with your edits' : undefined
      })),
      version: version.path,
      sending,
      onChange: change,
      onTagText: setTagText,
      onVersion: (path) => {
        setDraft(current)
        setPicked(path)
      },
      onPictures: () => setChosen(form.pictures),
      onFix: fix,
      onSubmit: () => void submit()
    }
  })()

  // Render Studio opens from here and comes back to here
  return { open: !studioOpen, title, view, close }
}
