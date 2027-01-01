import { useIsMutating, useMutation, useQuery } from '@tanstack/react-query'
import type { ProviderInstall } from '@shared/api'
import { queryClient, studio } from '@/shared/api/studio'

export function useProviderBusy(): boolean {
  return useIsMutating({ mutationKey: ['provider-action'] }) > 0
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the screen reads all of it
export function useProviderActions(before?: () => Promise<void>) {
  const action = useMutation({
    mutationKey: ['provider-action'],
    mutationFn: async (tool: ProviderInstall | 'login' | 'check') => {
      await before?.()
      if (tool === 'login') await studio.agent.login()
      else if (tool !== 'check') await studio.agent.install(tool)
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ['provider-checks'] })
      void queryClient.invalidateQueries({ queryKey: ['agent-models'] })
      void queryClient.invalidateQueries({ queryKey: ['agent-limits'] })
      void queryClient.invalidateQueries({ queryKey: ['detected'] })
    }
  })
  const cancel = useMutation({ mutationFn: () => studio.agent.cancelLogin() })
  return { action, cancel }
}

/** The password of the OpenCode server in Settings; an empty one forgets it. */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the screen reads all of it
export function useOpenCodePassword() {
  const saved = useQuery({
    queryKey: ['opencode-password'],
    queryFn: () => studio.agent.hasOpencodePassword()
  }).data
  const save = useMutation({
    mutationFn: (password: string) => studio.agent.setOpencodePassword(password),
    onSuccess: () => {
      for (const key of ['opencode-password', 'provider-checks', 'agent-models'])
        void queryClient.invalidateQueries({ queryKey: [key] })
    }
  })
  return { saved, save }
}
