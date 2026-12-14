import { QueryClient } from '@tanstack/react-query'

export const studio = window.studio
export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: Infinity, retry: false } }
})
