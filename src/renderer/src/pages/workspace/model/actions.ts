import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { AppState, BlockInfo, MaterialsFormat } from '@shared/api'
import { studio } from '@/shared/api/studio'
import { materialsFile } from '@/entities/build/model/materials'
import { errorText } from '@/entities/build/model/workspace'

/** MCP status(): what the workspace shows right now. */
export function useReportWorkspace(
  build: string,
  version: string | null,
  tab: AppState['tab'],
  pick: AppState['pick'],
  parts: AppState['parts']
): void {
  useEffect(() => {
    studio.app.report({ build, version, tab, pick, parts, review: null })
  }, [build, version, tab, pick, parts])
}

export const deleteVersion = (path: string, onDeleted: () => void): Promise<unknown> =>
  studio.builds.deleteVersion(path).then(onDeleted, (error) => toast.error(errorText(error)))

export const setMainVersion = (build: string, path: string | null): Promise<unknown> =>
  studio.builds.setMainVersion(build, path).catch((error) => toast.error(errorText(error)))

export async function exportMaterials(
  format: MaterialsFormat,
  build: string,
  version: string,
  items: [string, number][],
  blocks: BlockInfo[] | null | undefined
): Promise<void> {
  try {
    const labels = new Map(blocks?.map((b) => [b.id, b.label]))
    const text = materialsFile(format, `${build} - ${version}`, items, labels)
    const saved = await studio.materials.save(`${version}_materials`, format, text)
    if (saved) toast.success(`Saved ${saved.split(/[\\/]/).pop()}`)
  } catch (error) {
    toast.error(errorText(error))
  }
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the dialog reads all of it
export function useUpgradeTarget(
  name: string,
  current: string,
  onOpenChange: (open: boolean) => void
) {
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null)
  const version = selectedVersion ?? current
  const [busy, setBusy] = useState(false)
  const close = (): void => {
    setSelectedVersion(null)
    onOpenChange(false)
  }
  const upgrade = async (): Promise<void> => {
    if (busy || version === current) return
    setBusy(true)
    try {
      await studio.builds.upgrade(name, version)
      close()
    } catch (error) {
      toast.error(`Couldn’t upgrade the Minecraft target: ${String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return { version, setSelectedVersion, busy, close, upgrade }
}
