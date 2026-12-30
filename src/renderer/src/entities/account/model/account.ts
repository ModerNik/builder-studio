import { useQuery } from '@tanstack/react-query'
import type { SiteState } from '@shared/api'
import { queryClient, studio } from '@/shared/api/studio'

const siteQuery = {
  queryKey: ['site'],
  queryFn: () => studio.account.state(),
  // the main process asks the website at most every few minutes
  staleTime: 60_000,
  refetchOnWindowFocus: true
}
studio?.account?.onState?.((s) => queryClient.setQueryData(siteQuery.queryKey, s))

/** What the website offers and who is signed in. Undefined until the main process answers. */
export const useSite = (): SiteState | undefined => useQuery(siteQuery).data

/** Publish shows while the website takes builds, and always for a build that has a page there. */
export function usePublishOffered(published?: string): boolean {
  const site = useSite()
  return published !== undefined || !!site?.features?.publishing.enabled
}

/** Settings has the Account section while the website takes builds or someone is signed in. */
export function useAccountOffered(): boolean {
  const site = useSite()
  return !!site?.signedIn || !!site?.features?.publishing.enabled
}

export const signIn = (action: 'start' | 'reopen' | 'cancel'): Promise<void> =>
  studio.account.signIn(action)
export const signOut = (): Promise<void> => studio.account.signOut()
export const askSite = (): Promise<SiteState> => studio.account.state(true)
