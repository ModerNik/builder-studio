import type { Feature, JobSpec, Repair, Requirement } from './api'

export const SETUP_REQUIREMENTS: Requirement[] = [
  'workspace',
  'engine',
  'git',
  'browser',
  'export',
  'identity'
]

export const FEATURE_REQUIREMENTS: Record<Feature, Requirement[]> = {
  browse: ['workspace'],
  engine: ['workspace', 'engine'],
  viewer: ['workspace', 'pack'],
  render: ['workspace', 'engine', 'pack', 'browser'],
  proto: ['workspace', 'engine'],
  export: ['workspace', 'export'],
  ai: ['workspace', 'ai'],
  variants: ['workspace', 'ai'],
  newBuild: ['workspace', 'engine', 'git'],
  commit: ['workspace', 'git', 'identity']
}
export const REQUIREMENT_REPAIR: Record<Requirement, Repair> = {
  workspace: 'workspace',
  engine: 'runtime',
  pack: 'minecraft',
  browser: 'runtime',
  export: 'minecraft',
  ai: 'ai',
  git: 'runtime',
  identity: 'runtime'
}
/** Starts the texture check's message when no client jar is set or found, so no selected file is wrong. */
export const NO_CLIENT_JAR = 'No client jar found'
/** The engine check's message when an engine is installed but it is not the one this app version pins. */
export const ENGINE_OUTDATED = 'The installed build engine does not match this app version'
export const isEngineOutdated = (check?: { ok: boolean; detail: string }): boolean =>
  !!check && !check.ok && check.detail.includes(ENGINE_OUTDATED)

export function jobFeature(spec: JobSpec): Feature {
  if (spec.part === 'proto') return spec.noRender ? 'proto' : 'render'
  return spec.part === 'full' && !spec.noRender ? 'render' : 'engine'
}
