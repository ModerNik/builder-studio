import { app, clipboard, ClipboardItem, dialog, nativeImage } from 'electron'
import { mkdir, readdir, stat, writeFile } from 'fs/promises'
import { dirname, join, posix } from 'path'
import { z } from 'zod'
import {
  RenderCopyImageSchema,
  RenderSaveBatchSchema,
  RenderSaveBuildPreviewSchema,
  RenderSaveImageSchema,
  RepoPath,
  VERSION_PATH,
  type RenderImageFormat,
  type ShaderPackInfo
} from '@shared/api'
import { resolved } from '../app/settings'
import { buildDir, createBuildDeltaEvent } from '../workspace/projects'
import { toolPath, under, writeAtomic } from '../workspace/paths'
import { noLinks } from '../workspace/workspace'
import { addShaderPack, listShaderPacks, readShaderPack } from '../workspace/shader-packs'
import type { IpcContext } from '../index'
import { none, pickPath, RecentPaths, revealPath, type Handle } from './guard'

const FORMAT_FILTER: Record<RenderImageFormat, { name: string; extensions: string[] }> = {
  png: { name: 'PNG Image', extensions: ['png'] },
  webp: { name: 'WebP Image', extensions: ['webp'] },
  jpeg: { name: 'JPEG Image', extensions: ['jpg', 'jpeg'] }
}

// shortcut: a run writes its views and sheet.png within this time of each other; a file list from the run would be exact
const RENDER_RUN_MS = 2 * 60_000

/** The single views tiled in a sheet.png, in the order they were rendered, then the sheet; any other image alone. */
async function sheetViews(repo: string, path: string): Promise<string[]> {
  if (posix.basename(path) !== 'sheet.png') return [path]
  const dir = dirname(toolPath(repo, path))
  const made = async (name: string): Promise<number> => (await stat(join(dir, name))).mtimeMs
  const sheet = await made('sheet.png')
  const names = (await readdir(dir)).filter(
    (n) => n.endsWith('.png') && n !== 'sheet.png' && n !== 'preview.png'
  )
  const views = await Promise.all(names.map(async (name) => ({ name, at: await made(name) })))
  return [
    ...views
      .filter((v) => Math.abs(sheet - v.at) < RENDER_RUN_MS)
      .sort((a, b) => a.at - b.at)
      .map((v) => posix.join(posix.dirname(path), v.name)),
    path
  ]
}

function ensureExtension(name: string, format: RenderImageFormat): string {
  const ext = format === 'jpeg' ? '.jpg' : `.${format}`
  const clean = name.replace(/[<>:"/\\|?*]+/g, '_').trim() || 'render'
  return clean.toLowerCase().endsWith(ext)
    ? clean
    : `${clean.replace(/\.(png|webp|jpe?g)$/i, '')}${ext}`
}

export function registerRender(ctx: IpcContext, handle: Handle): void {
  const { state, broadcast } = ctx
  const savedFiles = new RecentPaths()
  const savedDirs = new RecentPaths()

  handle('render:copyImage', RenderCopyImageSchema, async ({ data }) => {
    const buf = Buffer.from(data)
    const img = nativeImage.createFromBuffer(buf)
    if (img.isEmpty()) throw new Error('Rendered image could not be copied to clipboard')
    const png = img.toPNG()
    await clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })
    ])
  })

  handle('render:saveImage', RenderSaveImageSchema, async ({ defaultName, format, data }) => {
    const result = await dialog.showSaveDialog(state.win!, {
      title: 'Save render',
      defaultPath: ensureExtension(defaultName, format),
      filters: [FORMAT_FILTER[format]]
    })
    if (result.canceled || !result.filePath) return null
    await writeFile(result.filePath, Buffer.from(data))
    savedFiles.add(result.filePath)
    return result.filePath
  })

  handle('render:saveBatch', RenderSaveBatchSchema, async ({ files }) => {
    const dir = await pickPath(state.win, {
      title: 'Choose folder for rendered angles',
      properties: ['openDirectory', 'createDirectory']
    })
    if (!dir) return null
    await Promise.all(
      files.map((file) => {
        const clean = file.name.replace(/[<>:"/\\|?*]+/g, '_').trim()
        if (!clean || clean === '.' || clean === '..')
          throw new Error(`Invalid output file name: ${file.name}`)
        return writeFile(join(dir, clean), Buffer.from(file.data))
      })
    )
    savedDirs.add(dir)
    return { dir, count: files.length }
  })

  handle('render:views', RepoPath, (path) => sheetViews(resolved().workspace, path))

  handle('render:reveal', z.string().min(1), (path) =>
    revealPath(
      path,
      (full) => (savedFiles.has(full) ? 'file' : savedDirs.has(full) ? 'dir' : false),
      'Only exported render files can be revealed'
    )
  )

  const addedPacks = (): string => join(app.getPath('userData'), 'shaderpacks')
  const shaderPacks = (): Promise<ShaderPackInfo[]> =>
    listShaderPacks(resolved().schematics, app.getPath('appData'), addedPacks())

  handle('render:shaderPacks', none, shaderPacks)

  handle('render:readShaderPack', z.string().min(1), async (path) => {
    if (!(await shaderPacks()).some((p) => p.path === path))
      throw new Error('This shader pack is no longer there. Choose another one.')
    return readShaderPack(path)
  })

  handle('render:addShaderPack', none, async () => {
    const from = await pickPath(state.win, {
      title: 'Add a shader pack',
      properties: ['openFile'],
      filters: [{ name: 'Shader pack', extensions: ['zip'] }]
    })
    return from && addShaderPack(from, addedPacks())
  })

  handle(
    'render:saveBuildPreview',
    RenderSaveBuildPreviewSchema,
    async ({ build, versionPath, kind, data }) => {
      const repo = resolved().workspace
      if (!repo) throw new Error('Choose a workspace folder in Settings first')
      buildDir(repo, build)
      const match = VERSION_PATH.exec(versionPath)
      if (!match || match[1] !== build)
        throw new Error(`Version does not belong to ${build}: ${versionPath}`)
      const stem = match[2]
      const fileName = kind === 'sheet' ? 'sheet.png' : 'preview.png'
      const rel = posix.join('builds', build, 'out', `${stem}_3d`, fileName)
      const dest = under(repo, rel)
      if (!dest) throw new Error(`Invalid preview path: ${rel}`)
      await noLinks(join(repo, 'builds', build, 'out'))
      await mkdir(join(repo, 'builds', build, 'out', `${stem}_3d`), { recursive: true })
      await noLinks(dest)
      writeAtomic(dest, Buffer.from(data))
      broadcast('builds:changed', await createBuildDeltaEvent(repo, build, ['summary', 'out']))
      return rel
    }
  )
}
