import { useQuery } from '@tanstack/react-query'
import type { ShaderPackFiles, ShaderPackInfo } from '@shared/api'
import { studio } from '@/shared/api/studio'

/** How the chosen pack is doing: it draws the stage once `active`. */
export interface ShaderPackStatus {
  active: boolean
  error: string | null
  /** Passes that could not run here. */
  skipped: number
}

export const NO_SHADER_PACK: ShaderPackStatus = { active: false, error: null, skipped: 0 }

export const readShaderPack = (path: string): Promise<ShaderPackFiles> =>
  studio.render.readShaderPack(path)

const NO_PACKS: ShaderPackInfo[] = []

/** The shader packs of the player's launchers. `add` asks for a .zip and keeps it with them. */
export function useShaderPacks(enabled: boolean): {
  packs: ShaderPackInfo[]
  add: () => Promise<ShaderPackInfo | null>
} {
  const query = useQuery({
    queryKey: ['shader-packs'],
    queryFn: () => studio.render.shaderPacks(),
    enabled,
    staleTime: 0
  })
  const add = async (): Promise<ShaderPackInfo | null> => {
    const pack = await studio.render.addShaderPack()
    if (pack) await query.refetch()
    return pack
  }
  return { packs: query.data ?? NO_PACKS, add }
}
