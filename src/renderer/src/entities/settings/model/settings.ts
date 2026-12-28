import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { Settings } from '@shared/api'
import { queryClient, studio } from '@/shared/api/studio'
import { setShortcutOverrides } from '@/shared/lib/commands'

studio.settings.onChanged((s) => {
  queryClient.setQueryData(['settings'], s)
  setShortcutOverrides(s.shortcuts)
})

export const useSettings = (): UseQueryResult<Settings> =>
  useQuery({
    queryKey: ['settings'],
    queryFn: async () => {
      const s = await studio.settings.get()
      setShortcutOverrides(s.shortcuts)
      return s
    }
  })
/** Variants is an experimental feature: every trace of it is hidden while its switch is off. */
export const useVariantsEnabled = (): boolean => useSettings().data?.experimental.variants ?? false

export function reloadWorkspace(): void {
  localStorage.removeItem('run-options')
  for (const key of Object.keys(localStorage))
    if (key.startsWith('site:')) localStorage.removeItem(key)
  window.location.reload()
}

export function useMinecraftPack(version?: string): UseQueryResult<string> {
  return useQuery({
    queryKey: ['minecraft-pack', version],
    queryFn: async () => (await studio.minecraft.pack(version)).url,
    enabled: !!version,
    staleTime: 60_000
  })
}
