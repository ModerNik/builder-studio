import { useMutation, useQuery, type UseMutationResult } from '@tanstack/react-query'
import { queryClient, studio } from '@/shared/api/studio'
import { setShortcutOverrides } from '@/shared/lib/commands'
import { reloadWorkspace } from './settings'
import { useDetected } from '@/entities/settings/model/detected'
import type { Settings } from '@shared/api'

const RELOAD_KEYS = [
  'codex',
  'opencode',
  'opencodeUrl',
  'gitBash',
  'ollamaEndpoint',
  'ollamaModel'
] as const
/** The hint of each of their fields. */
export const reloadHint = (s: Settings): string =>
  s.experimental.variants
    ? 'Changing it reloads the window, clears the variants’ transcripts and ends background work.'
    : 'Changing it reloads the window and ends background work.'
// saves run one after another, each on top of the last saved settings
let queue: Promise<unknown> = Promise.resolve()

export function useSaveSettings(): UseMutationResult<
  { prev: Settings; next: Settings },
  Error,
  Partial<Settings>
> {
  return useMutation({
    mutationKey: ['settings', 'save'],
    mutationFn: (patch: Partial<Settings>) => {
      const run = queue.then(async () => {
        const prev =
          queryClient.getQueryData<Settings>(['settings']) ?? (await studio.settings.get())
        const next = await studio.settings.set({ ...prev, ...patch })
        queryClient.setQueryData(['settings'], next)
        setShortcutOverrides(next.shortcuts)
        return { prev, next }
      })
      queue = run.catch(() => undefined)
      return run
    },
    onSuccess: ({ prev, next }, patch) => {
      // where the next thread runs; main announces what else depends on it
      if (Object.keys(patch).every((key) => key === 'provider')) return
      if (next.workspace !== prev.workspace) reloadWorkspace()
      else if (RELOAD_KEYS.some((key) => next[key] !== prev[key])) window.location.reload()
      else void queryClient.invalidateQueries()
    }
  })
}

export type PathKey = Exclude<
  keyof Settings,
  | 'agentAllow'
  | 'variantCap'
  | 'appearance'
  | 'linter'
  | 'experimental'
  | 'shortcuts'
  | 'version'
  | 'importSource'
  | 'setup'
  | 'provider'
  | 'previousRuntime'
  | 'browser'
  | 'git'
>

export function useLocations(): Partial<Record<PathKey, string>> {
  const paths = useQuery({ queryKey: ['paths'], queryFn: () => studio.settings.checkPaths() })
  const detected = useDetected().data ?? {}
  return Object.fromEntries([
    ...(paths.data ?? []).map((p) => [p.name, p.path]),
    ...Object.entries(detected).filter(([, path]) => path)
  ])
}

export function useMissingPaths(): Set<string> {
  const paths = useQuery({ queryKey: ['paths'], queryFn: () => studio.settings.checkPaths() })
  return new Set((paths.data ?? []).filter((p) => !p.ok).map((p) => p.name))
}
