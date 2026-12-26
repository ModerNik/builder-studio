// The shader packs the player's launchers have. They are read where they are and never change.
import type { Dirent } from 'fs'
import { copyFile, mkdir, readdir, readFile, stat, utimes } from 'fs/promises'
import { homedir } from 'os'
import { basename, dirname, join, resolve } from 'path'
import type { ShaderPackFiles, ShaderPackInfo } from '@shared/api'

const MAX_BYTES = 256 * 1024 * 1024
const MAX_FILES = 10_000

const list = (dir: string): Promise<Dirent[]> =>
  readdir(dir, { withFileTypes: true }).catch(() => [])

/** Every folder packs are kept in: next to the Litematica schematics, each launcher's instances, and `added`. */
async function shaderPackDirs(
  schematics: string,
  appData: string,
  added: string
): Promise<string[]> {
  const instances = async (root: string, inner: string[] = ['']): Promise<string[]> =>
    (await list(root)).flatMap((e) => inner.map((dir) => join(root, e.name, dir, 'shaderpacks')))
  return [
    added,
    ...(schematics ? [join(dirname(schematics), 'shaderpacks')] : []),
    join(appData, '.minecraft', 'shaderpacks'),
    ...(await instances(join(appData, 'ModrinthApp', 'profiles'))),
    ...(await instances(join(appData, 'PrismLauncher', 'instances'), ['.minecraft', 'minecraft'])),
    ...(await instances(join(homedir(), 'curseforge', 'minecraft', 'Instances')))
  ]
}

/** The packs by name; of two with the same name the newer one. */
export async function listShaderPacks(
  schematics: string,
  appData: string,
  added: string
): Promise<ShaderPackInfo[]> {
  const found = new Map<string, ShaderPackInfo & { at: number }>()
  for (const dir of await shaderPackDirs(schematics, appData, added))
    for (const entry of await list(dir)) {
      const path = resolve(dir, entry.name)
      const zip = entry.isFile() && /\.zip$/i.test(entry.name)
      if (!zip && !(entry.isDirectory() && (await list(join(path, 'shaders'))).length)) continue
      const name = zip ? entry.name.slice(0, -4) : entry.name
      const at = (await stat(path)).mtimeMs
      if (at > (found.get(name)?.at ?? -1)) found.set(name, { name, path, at })
    }
  return [...found.values()]
    .map(({ name, path }) => ({ name, path }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export async function readShaderPack(path: string): Promise<ShaderPackFiles> {
  const options = await readFile(`${path}.txt`, 'utf8').catch(() => '')
  const tooLarge = (): Error => new Error(`${basename(path)} is too large to be a shader pack`)
  const info = await stat(path)
  if (info.isFile()) {
    if (info.size > MAX_BYTES) throw tooLarge()
    return { zip: new Uint8Array(await readFile(path)), options }
  }
  const files: Record<string, Uint8Array> = {}
  let [bytes, count] = [0, 0]
  const walk = async (at: string): Promise<void> => {
    for (const entry of await list(join(path, at))) {
      const rel = `${at}/${entry.name}`
      if (entry.isDirectory()) await walk(rel)
      if (!entry.isFile()) continue // links could lead out of the pack
      bytes += (await stat(join(path, rel))).size
      if (bytes > MAX_BYTES || ++count > MAX_FILES) throw tooLarge()
      files[rel] = new Uint8Array(await readFile(join(path, rel)))
    }
  }
  await walk('shaders')
  return { files, options }
}

/** Keep a pack from anywhere else on disk with the others, with its saved options. */
export async function addShaderPack(from: string, added: string): Promise<ShaderPackInfo> {
  const path = resolve(added, basename(from))
  await mkdir(added, { recursive: true })
  if (path !== resolve(from)) {
    await copyFile(from, path)
    await copyFile(`${from}.txt`, `${path}.txt`).catch(() => {})
  }
  // the newest of two packs with one name is listed: that is the one just added
  await utimes(path, new Date(), new Date())
  return { name: basename(path).replace(/\.zip$/i, ''), path }
}
