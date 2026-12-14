import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { Detected } from '@shared/api'
import { studio } from '@/shared/api/studio'

export const useDetected = (): UseQueryResult<Detected> =>
  useQuery({ queryKey: ['detected'], queryFn: () => studio.settings.detected() })

export const useInstallations = (
  enabled = true
): UseQueryResult<{ version: string; jar: string }[]> =>
  useQuery({
    queryKey: ['minecraft-installations'],
    queryFn: () => studio.minecraft.installations(),
    enabled
  })
