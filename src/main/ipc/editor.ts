import { dialog } from 'electron'
import { writeFile } from 'fs/promises'
import { z } from 'zod'
import { EditsFileSchema, MaterialsSaveSchema } from '@shared/api'
import { resolved } from '../app/settings'
import { blocksOf, catalogPath, readCatalog } from '../runtime/blocks'
import { readEdits, saveEdits } from '../workspace/edits'
import type { IpcContext } from '../index'
import type { Handle } from './guard'

export function registerEditor({ state }: IpcContext, handle: Handle): void {
  // the parsed catalog of every version is ~19 MB of heap: keep only the blocks of the version last asked for
  let last: { key: string; blocks: ReturnType<typeof blocksOf> } | null = null
  handle('blocks:list', z.string(), (version) => {
    const path = catalogPath(resolved().python)
    if (!path) return null
    if (last?.key !== `${path}|${version}`)
      last = { key: `${path}|${version}`, blocks: blocksOf(readCatalog(path), version) }
    return last.blocks
  })
  handle('materials:save', MaterialsSaveSchema, async ({ defaultName, format, text }) => {
    const result = await dialog.showSaveDialog(state.win!, {
      title: 'Export material list',
      defaultPath: `${defaultName.replace(/[<>:"/\\|?*]+/g, '_')}.${format}`,
      filters: [{ name: format === 'csv' ? 'CSV spreadsheet' : 'Text file', extensions: [format] }]
    })
    if (result.canceled || !result.filePath) return null
    await writeFile(result.filePath, text, 'utf8')
    return result.filePath
  })
  handle('edits:read', z.string(), (build) => readEdits(resolved().workspace, build))
  handle('edits:save', z.object({ build: z.string(), edits: EditsFileSchema }), (a) =>
    saveEdits(resolved().workspace, a.build, a.edits)
  )
}
