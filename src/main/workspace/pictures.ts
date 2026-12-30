// The pictures of a saved version that can go on the website: those kept from Render Studio in
// out/<version>_pictures/, and the engine's single views in out/<version>_3d/. Never contact sheets, references or
// files from elsewhere.
import { mkdir, readdir, stat } from 'fs/promises'
import { existsSync } from 'fs'
import { join, posix } from 'path'
import { RepoPath, VERSION_PATH, type ProjectPicture, type RenderImageFormat } from '@shared/api'
import { ignoreMissing, toolPath, writeAtomic } from './paths'
import { noLinks } from './workspace'

const beside = (version: string, suffix: string): string => {
  const [, build, stem] = VERSION_PATH.exec(version)!
  return posix.join('builds', build, 'out', `${stem}_${suffix}`)
}

export async function listPictures(repo: string, version: string): Promise<ProjectPicture[]> {
  const read = async (
    dir: string,
    kind: (name: string) => ProjectPicture['kind']
  ): Promise<ProjectPicture[]> => {
    const full = toolPath(repo, dir)
    const entries = await readdir(full, { withFileTypes: true }).catch(ignoreMissing([]))
    const files = entries.filter(
      (e) => e.isFile() && /\.(png|webp|jpe?g)$/i.test(e.name) && e.name !== 'sheet.png'
    )
    const pictures = await Promise.all(
      files.map(async ({ name }) => ({
        path: posix.join(dir, name),
        mtime: (await stat(join(full, name))).mtimeMs,
        kind: kind(name)
      }))
    )
    return pictures.filter((p) => RepoPath.safeParse(p.path).success)
  }
  const pictures = [
    ...(await read(beside(version, 'pictures'), () => 'studio')),
    // preview.png is the project's thumbnail, which is made in Render Studio
    ...(await read(beside(version, '3d'), (name) => (name === 'preview.png' ? 'studio' : 'engine')))
  ]
  const order = (p: ProjectPicture): number => (p.kind === 'studio' ? 0 : 1)
  return pictures.sort((a, b) => order(a) - order(b) || b.mtime - a.mtime)
}

/** Keeps a picture with the version it shows. A name that is taken gets a number, so nothing is overwritten. */
export async function savePicture(
  repo: string,
  version: string,
  name: string,
  format: RenderImageFormat,
  data: Uint8Array
): Promise<string> {
  if (!existsSync(toolPath(repo, version)))
    throw new Error('This version no longer exists. Choose another one.')
  const dir = beside(version, 'pictures')
  await noLinks(toolPath(repo, dir))
  await mkdir(toolPath(repo, dir), { recursive: true })
  const stem = name.replace(/[^\w-]+/g, '_') || 'picture'
  const extension = format === 'jpeg' ? 'jpg' : format
  for (let n = 1; ; n++) {
    const path = posix.join(dir, `${stem}${n > 1 ? `-${n}` : ''}.${extension}`)
    const file = toolPath(repo, path)
    if (existsSync(file)) continue
    writeAtomic(file, data)
    return path
  }
}
