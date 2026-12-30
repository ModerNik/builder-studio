import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { Detected } from '@shared/api'
import { studio } from '@/shared/api/studio'

export const useDetected = (): UseQueryResult<Detected> =>
  useQuery({ queryKey: ['detected'], queryFn: () => studio.settings.detected() })

/** Where the client jar is: the one found on this PC, or where the launchers keep it. */
export const jarHint = (version: string, found: string | undefined): string =>
  found
    ? `Found on this PC: ${found}`
    : `Start Minecraft ${version} once and it shows up here. Or look in .minecraft\\versions, or ModrinthApp\\meta\\versions.`

export const useInstallations = (
  enabled = true
): UseQueryResult<{ version: string; jar: string }[]> =>
  useQuery({
    queryKey: ['minecraft-installations'],
    queryFn: () => studio.minecraft.installations(),
    enabled
  })
