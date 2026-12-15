import type { Settings } from '@shared/api'
import { MINECRAFT_VERSIONS } from '@shared/minecraft'

export type MinecraftFilesMap = NonNullable<Settings['minecraftFiles']>

export function visibleMinecraftVersions(
  target: string,
  configured: MinecraftFilesMap | undefined
): string[] {
  return [...new Set([target, ...Object.keys(configured ?? {})])].sort(
    (a, b) => MINECRAFT_VERSIONS.indexOf(b) - MINECRAFT_VERSIONS.indexOf(a)
  )
}

/** Chronological order because MinecraftVersionSelect reverses the list. */
export function addableMinecraftVersions(visible: readonly string[]): string[] {
  const shown = new Set(visible)
  return MINECRAFT_VERSIONS.filter((version) => !shown.has(version))
}

export function defaultAddVersion(
  addable: readonly string[],
  installed: readonly { version: string; jar: string }[]
): string {
  const detected = new Set(installed.map((item) => item.version))
  for (let i = addable.length - 1; i >= 0; i--) {
    if (detected.has(addable[i])) return addable[i]
  }
  return addable.at(-1) ?? ''
}

export function withVersionFiles(
  configured: MinecraftFilesMap | undefined,
  version: string,
  files: { jar?: string; pack?: string }
): MinecraftFilesMap {
  const jar = files.jar?.trim()
  const pack = files.pack?.trim()
  const entry: { jar?: string; pack?: string } = {}
  if (jar) entry.jar = jar
  if (pack) entry.pack = pack
  return { ...configured, [version]: entry }
}

export function withoutVersionFiles(
  configured: MinecraftFilesMap | undefined,
  version: string
): MinecraftFilesMap {
  const next: MinecraftFilesMap = { ...configured }
  delete next[version]
  return next
}
