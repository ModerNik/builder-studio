import { useCallback, useEffect } from 'react'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { toast } from 'sonner'
import type { BuildSummary, ReviewRequest } from '@shared/api'
import { queryClient, studio } from '@/shared/api/studio'
import { buildDisplayName, useShow } from '@/entities/build/model/builds'
import { jobLabel, useJobs } from '@/entities/job/model/jobs'
import { useReview } from '@/entities/review/model/review'
import { RUNTIME_ACTION_LABEL, useRuntime } from '@/entities/availability/model/runtime'
import { useAgent } from '@/features/agent-chat/model/agent'
import { problemText } from '@/features/publish-build/model/form'
import { openPublish, usePublish } from '@/features/publish-build/model/store'
import { openSheetViewer } from '@/features/render-studio/model/store'
import { activityNotifier } from '@/widgets/activity-center/model/notifications'
import { useActivityCenter } from '@/widgets/activity-center/model/store'
import { BUILD_ROUTE, rendersInChat, routeBuild } from './screens'

const buildLabel = (id: string): string =>
  buildDisplayName(queryClient.getQueryData<BuildSummary[]>(['builds']), id)

export function useAppSubscriptions(pathname: string, current: string | null): void {
  const navigate = useNavigate()
  const router = useRouter()
  // several builds run at once: one in the background must not take the screen from the one in use
  const onOtherBuild = useCallback(
    (build: string): boolean => {
      const open = routeBuild(router.state.location.pathname)
      return !!open && open !== build
    },
    [router]
  )

  // the agent asked for a review (MCP request_review): open it, also for requests made before a reload
  useEffect(() => {
    let active = true
    const show = (r: ReviewRequest): void => {
      if (!active) return
      if (r.id && !activityNotifier.markReviewRequested(r.id)) return
      useReview.getState().open(r)
      const open = (): void =>
        void navigate({ to: '/build/$name/review', params: { name: r.build } })
      const elsewhere = onOtherBuild(r.build)
      if (!elsewhere) open()
      toast(`The agent asks for a review of ${buildLabel(r.build)}`, {
        ...(r.id ? { id: `review:${r.id}` } : {}),
        description: r.question,
        ...(elsewhere && { action: { label: 'Review', onClick: open } })
      })
    }
    const stopRequest = studio.review.onRequest(show)
    const stopClosed = studio.review.onClosed((id) => {
      activityNotifier.forgetReview(id)
      for (const [build, draft] of Object.entries(useReview.getState().drafts))
        if (draft.requestId === id) useReview.getState().set(build, { requestId: null })
    })
    void studio.review.pending().then((rs) => {
      if (!active) return
      rs.forEach(show)
    })
    return () => {
      active = false
      stopRequest()
      stopClosed()
    }
  }, [navigate, onOtherBuild])

  // the agent showed a version (MCP show) or renders (show_sheet): never open a screen or a dialog for it,
  // only switch the 3D view when it already shows this build
  useEffect(() => {
    const present = (build: string, what: string, open: () => void): void => {
      toast(`${buildLabel(build)}: ${what} ready`, {
        id: `show:${build}:${what}`,
        action: { label: 'Show', onClick: open }
      })
    }
    const offShow = studio.app.onShow(({ path, build }) => {
      const show = (): void => useShow.setState({ path, compare: null, t: Date.now() })
      const at = BUILD_ROUTE.exec(router.state.location.pathname)
      if (at && !at[2] && decodeURIComponent(at[1]) === build) return show()
      present(build, 'new version', () => {
        show()
        void navigate({ to: '/build/$name', params: { name: build } })
      })
    })
    const offSheet = studio.app.onSheet(({ paths, build }) => {
      const threads = Object.values(useAgent.getState().threads)
      if (rendersInChat(router.state.location.pathname, build, threads)) return
      present(build, 'renders', () =>
        openSheetViewer({ build, path: paths[0], group: paths, mtime: Date.now() })
      )
    })
    return () => {
      offShow()
      offSheet()
    }
  }, [navigate, router])

  // the agent saved a location: it replaces what the Location screen remembers, also when that is not loaded
  useEffect(
    () =>
      studio.site.onSaved(({ build, placement }) => {
        void import('@/pages/site/model/storage').then(({ resetSiteState }) => {
          queryClient.setQueryData(['site_meta', build], placement)
          resetSiteState(build)
        })
      }),
    []
  )

  // MCP status(): the workspace and review screens report their own state, every other screen just its route
  useEffect(() => {
    if (!/^\/build\/[^/]+(\/review)?$/.test(pathname))
      studio.app.report({
        build: current,
        version: null,
        tab: pathname,
        pick: null,
        parts: [],
        review: null
      })
  }, [pathname, current])

  useEffect(
    () =>
      studio.updater.onState((s) => {
        if (s.s === 'ready')
          toast(`Builder Studio ${s.version} is ready`, {
            id: 'update',
            duration: Infinity,
            action: { label: 'Restart to update', onClick: () => void studio.updater.install() }
          })
      }),
    []
  )

  // an upload to the site that ends while its dialog isn't open
  useEffect(
    () =>
      studio.publish.onRun((run) => {
        if (usePublish.getState().target?.build === run.build) return
        const name = buildLabel(run.build)
        const id = `publish:${run.build}:${run.started}`
        if (run.state === 'done') {
          const online = run.result?.status === 'published'
          const url = run.result?.url
          toast.success(online ? `${name} is online` : `${name} was sent for approval`, {
            id,
            ...(url && {
              action: {
                label: online ? 'View on site' : 'View page',
                onClick: () => void window.open(url)
              }
            })
          })
        } else if (run.state === 'failed')
          toast.error(`${name} wasn’t published`, {
            id,
            description: problemText(run.problem),
            action: { label: 'Open', onClick: () => openPublish(run.build) }
          })
      }),
    []
  )

  useEffect(() => {
    activityNotifier.seedTerminalJobs(
      useJobs
        .getState()
        .jobs.filter((j) => j.state !== 'running')
        .map((j) => j.id)
    )
    return studio.jobs.onUpdate((u) => {
      if (u.kind !== 'end') return
      if (!activityNotifier.markJobTerminal(u.id, u.state)) return
      const job = useJobs.getState().jobs.find((j) => j.id === u.id)
      const what = job ? `${jobLabel(job.spec)}: ${buildLabel(job.spec.build)}` : 'Build activity'
      if (u.state === 'done') toast.success(`${what} complete`, { id: `job:${u.id}` })
      else if (u.state === 'failed')
        toast.error(`${what} failed`, {
          id: `job:${u.id}`,
          description:
            'Open activity details in the build or Activity center to see what happened.',
          action: {
            label: 'Activity',
            onClick: () => useActivityCenter.getState().setOpen(true)
          }
        })
    })
  }, [])

  // Notify once when a runtime setup run completes or fails, regardless of which surface started it.
  useEffect(
    () =>
      useRuntime.subscribe((s) => {
        if (s.status !== 'done' && s.status !== 'failed') return
        if (!activityNotifier.markRuntimeTerminal(s.runId, s.status)) return
        const name = s.action ? RUNTIME_ACTION_LABEL[s.action] : 'Build tools'
        if (s.status === 'done') {
          toast.success(`${name} ${s.updating ? 'updated' : 'installed'}`, {
            id: `runtime:${s.runId}`
          })
        } else {
          toast.error(`${name} wasn’t ${s.updating ? 'updated' : 'installed'}`, {
            id: `runtime:${s.runId}`,
            description: s.error ?? 'Open Background activity or Tool settings to retry.',
            action: {
              label: 'Activity',
              onClick: () => useActivityCenter.getState().setOpen(true)
            }
          })
        }
      }),
    []
  )
}
