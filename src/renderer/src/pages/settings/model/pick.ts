import type { GameFile } from '@shared/api'
import { studio } from '@/shared/api/studio'

export const pickPath = (browse: GameFile | 'folder', start: string): Promise<string | null> =>
  browse === 'folder' ? studio.workspace.pick(start) : studio.setup.pickFile(browse, start)
