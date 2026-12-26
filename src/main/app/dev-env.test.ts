import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { SettingsSchema } from '@shared/api'
import {
  applyDevEnvSettings,
  devResourcesDir,
  isCleanProfile,
  loadDevEnv,
  readDevBaseSettings,
  resolveGitMainWorktree
} from './dev-env'

const dirs: string[] = []
function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('loadDevEnv', () => {
  it('loads .env files in precedence order without overwriting shell variables', () => {
    const dir = makeTemp('studio-dev-env-')
    writeFileSync(
      join(dir, '.env'),
      '\uFEFFBS_WORKSPACE=D:\\Files\\Games\\Minecraft\\new\\tab\nBS_PROVIDER=claude\nBS_SAVES=D:\\Saves\n'
    )
    writeFileSync(join(dir, '.env.local'), 'BS_PROVIDER=codex\nBS_CACHE=C:\\Cache\\local\n')
    writeFileSync(join(dir, '.env.development'), 'BS_CACHE=C:\\Cache\\dev\n')
    writeFileSync(join(dir, '.env.development.local'), 'BS_SAVES=D:\\Saves\\dev-local\n')

    const env: NodeJS.ProcessEnv = { BS_WORKSPACE: 'D:\\Shell\\Workspace' }
    expect(loadDevEnv(dir, env)).toHaveLength(4)
    expect(env).toMatchObject({
      BS_WORKSPACE: 'D:\\Shell\\Workspace',
      BS_PROVIDER: 'codex',
      BS_CACHE: 'C:\\Cache\\dev',
      BS_SAVES: 'D:\\Saves\\dev-local'
    })
  })

  it('preserves Windows backslashes and ignores missing files', () => {
    const dir = makeTemp('studio-dev-env-win-')
    writeFileSync(
      join(dir, '.env'),
      "BS_WORKSPACE=D:\\Files\\new\\test\\repo\nBS_PACK='C:\\Users\\name\\packs\\vanilla.zip'\n"
    )
    const env: NodeJS.ProcessEnv = {}
    expect(loadDevEnv(dir, env)).toEqual([join(dir, '.env')])
    expect(env).toMatchObject({
      BS_WORKSPACE: 'D:\\Files\\new\\test\\repo',
      BS_PACK: 'C:\\Users\\name\\packs\\vanilla.zip'
    })
  })

  it('falls back to the primary git checkout .env from a linked worktree while preferring worktree overrides', () => {
    const mainRepo = makeTemp('studio-main-repo-')
    const worktree = makeTemp('studio-worktree-')
    const wtGitDir = join(mainRepo, '.git', 'worktrees', 'feat-test')
    mkdirSync(wtGitDir, { recursive: true })
    writeFileSync(join(wtGitDir, 'commondir'), '../..\n')
    writeFileSync(join(worktree, '.git'), `gitdir: ${wtGitDir.replace(/\\/g, '/')}\n`)

    writeFileSync(
      join(mainRepo, '.env'),
      'BS_WORKSPACE=D:\\Main\\Workspace\nBS_PROVIDER=claude\nBS_CACHE=C:\\Main\\Cache\n'
    )
    writeFileSync(join(worktree, '.env.local'), 'BS_PROVIDER=codex\n')

    expect(resolveGitMainWorktree(worktree)).toBe(mainRepo)
    expect(resolveGitMainWorktree(mainRepo)).toBeNull()

    const env: NodeJS.ProcessEnv = { BS_CACHE: 'C:\\Shell\\Cache' }
    expect(loadDevEnv(worktree, env)).toEqual([
      join(worktree, '.env.local'),
      join(mainRepo, '.env')
    ])
    expect(env).toMatchObject({
      BS_WORKSPACE: 'D:\\Main\\Workspace',
      BS_PROVIDER: 'codex',
      BS_CACHE: 'C:\\Shell\\Cache'
    })
  })

  it('takes only the profile folder from .env files for a clean profile', () => {
    const dir = makeTemp('studio-dev-env-clean-')
    writeFileSync(
      join(dir, '.env'),
      'BS_USER_DATA=out/dev-profile\nBS_WORKSPACE=D:\\Ignored\\Workspace\n'
    )
    const env: NodeJS.ProcessEnv = { BS_CLEAN_PROFILE: '1' }
    loadDevEnv(dir, env)
    expect(env).toEqual({ BS_CLEAN_PROFILE: '1', BS_USER_DATA: 'out/dev-profile' })
  })

  it('honors BS_CLEAN_PROFILE set in a .env file', () => {
    const dir = makeTemp('studio-dev-env-clean-file-')
    writeFileSync(join(dir, '.env'), 'BS_CLEAN_PROFILE=1\n')
    writeFileSync(join(dir, '.env.local'), 'BS_WORKSPACE=D:\\Ignored\\Workspace\n')
    const env: NodeJS.ProcessEnv = {}
    loadDevEnv(dir, env)
    expect(isCleanProfile(env)).toBe(true)
    expect(env.BS_WORKSPACE).toBeUndefined()
  })
})

describe('readDevBaseSettings', () => {
  it('inherits the default profile settings and materializes implicit default folders', () => {
    const defaultUserData = makeTemp('studio-default-userdata-')
    const isolatedUserData = makeTemp('studio-isolated-userdata-')
    mkdirSync(join(defaultUserData, 'runtime', 'current'), { recursive: true })
    mkdirSync(join(defaultUserData, 'cache'))
    mkdirSync(join(defaultUserData, 'schematics'))
    writeFileSync(
      join(defaultUserData, 'settings.json'),
      JSON.stringify({
        version: 2,
        workspace: 'D:\\Real\\Workspace',
        setup: { step: 'verify', completed: true },
        runtimeHome: '',
        cache: '',
        schematics: ''
      })
    )

    const base = readDevBaseSettings(defaultUserData, isolatedUserData, { env: {} })
    expect(base).toMatchObject({
      workspace: 'D:\\Real\\Workspace',
      setup: { step: 'verify', completed: true },
      runtime: join(defaultUserData, 'runtime', 'current'),
      runtimeHome: '',
      cache: join(defaultUserData, 'cache'),
      schematics: join(defaultUserData, 'schematics')
    })
  })

  it('uses the runtime of a custom runtimeHome but never installs into it', () => {
    const defaultUserData = makeTemp('studio-default-userdata-')
    const isolatedUserData = makeTemp('studio-isolated-userdata-')
    const read = (settings: object): Record<string, unknown> | null => {
      writeFileSync(join(defaultUserData, 'settings.json'), JSON.stringify(settings))
      return readDevBaseSettings(defaultUserData, isolatedUserData, { env: {} })
    }
    expect(read({ runtimeHome: 'D:\\Tools' })).toMatchObject({
      runtime: join('D:\\Tools', 'current'),
      runtimeHome: ''
    })
    expect(read({ runtimeHome: 'D:\\Tools', runtime: 'D:\\Tools\\engine-1' })).toMatchObject({
      runtime: 'D:\\Tools\\engine-1',
      runtimeHome: ''
    })
  })

  it('returns null when userData is unchanged, missing, or BS_CLEAN_PROFILE is set', () => {
    const defaultUserData = makeTemp('studio-default-userdata-')
    const isolatedUserData = makeTemp('studio-isolated-userdata-')
    writeFileSync(join(defaultUserData, 'settings.json'), JSON.stringify({ workspace: 'D:\\W' }))

    expect(readDevBaseSettings(defaultUserData, defaultUserData, { env: {} })).toBeNull()
    expect(
      readDevBaseSettings(defaultUserData, isolatedUserData, { env: { BS_CLEAN_PROFILE: 'true' } })
    ).toBeNull()
    expect(
      readDevBaseSettings(join(defaultUserData, 'missing'), isolatedUserData, { env: {} })
    ).toBeNull()
  })
})

describe('devResourcesDir', () => {
  it('prefers local repo resources, falls back to installed resources, and respects BS_CLEAN_PROFILE', () => {
    const appPath = makeTemp('studio-app-')
    const localAppData = makeTemp('studio-localappdata-')
    const installed = join(localAppData, 'Programs', 'builder-studio', 'resources', 'engine')
    mkdirSync(installed, { recursive: true })

    expect(devResourcesDir(appPath, { LOCALAPPDATA: localAppData })).toBe(installed)
    expect(devResourcesDir(appPath, { LOCALAPPDATA: localAppData, BS_CLEAN_PROFILE: '1' })).toBe(
      join(appPath, 'out/runtime/engine/resources')
    )

    const local = join(appPath, 'out/runtime/engine/resources')
    mkdirSync(local, { recursive: true })
    expect(devResourcesDir(appPath, { LOCALAPPDATA: localAppData })).toBe(local)
  })
})

describe('applyDevEnvSettings', () => {
  const base = (): Record<string, unknown> => ({ ...SettingsSchema.parse({}) })

  it('applies supported settings, skips blank values, and populates non-default minecraftFiles', () => {
    const parsed = SettingsSchema.parse(
      applyDevEnvSettings(base(), {
        BS_SETUP_COMPLETED: 'true',
        BS_WORKSPACE: 'D:\\Files\\Games\\Minecraft\\builder-studio',
        BS_MINECRAFT_VERSION: '1.21.11',
        BS_JAR: 'C:\\Modrinth\\1.21.11\\client.jar',
        BS_PACK: 'C:\\Packs\\1.21.11.zip',
        BS_PROVIDER: 'codex',
        BS_CODEX: '',
        BS_VARIANT_CAP: '4',
        BS_THEME: 'light',
        BS_SCALE: '1.25'
      })
    )
    expect(parsed).toMatchObject({
      workspace: 'D:\\Files\\Games\\Minecraft\\builder-studio',
      minecraftVersion: '1.21.11',
      minecraftFiles: {
        '1.21.11': { jar: 'C:\\Modrinth\\1.21.11\\client.jar', pack: 'C:\\Packs\\1.21.11.zip' }
      },
      provider: 'codex',
      codex: '',
      variantCap: 4,
      setup: { step: 'verify', completed: true },
      appearance: { theme: 'light', scale: 1.25 }
    })
  })

  it('clears workspace-scoped assets and agentAllow when BS_WORKSPACE switches workspaces', () => {
    const inherited = {
      ...base(),
      workspace: 'D:\\Real\\Workspace',
      assets: 'D:\\Real\\Workspace\\assets',
      agentAllow: { tower: ['Read'] }
    }
    const parsed = SettingsSchema.parse(
      applyDevEnvSettings(inherited, { BS_WORKSPACE: 'D:\\Dev\\Workspace' })
    )
    expect(parsed.workspace).toBe('D:\\Dev\\Workspace')
    expect(parsed.assets).toBe('')
    expect(parsed.agentAllow).toEqual({})

    const keptCustomAssets = SettingsSchema.parse(
      applyDevEnvSettings(
        { ...inherited, assets: 'D:\\Shared\\Assets' },
        { BS_WORKSPACE: 'D:\\Dev\\Workspace' }
      )
    )
    expect(keptCustomAssets.assets).toBe('D:\\Shared\\Assets')
  })

  it('ignores invalid enum, boolean and numeric values instead of failing', () => {
    const parsed = SettingsSchema.parse(
      applyDevEnvSettings(base(), {
        BS_SETUP_COMPLETED: 'maybe',
        BS_SETUP_STEP: 'bogus',
        BS_MINECRAFT_VERSION: 'not-a-version',
        BS_PROVIDER: 'unknown',
        BS_VARIANT_CAP: '99',
        BS_THEME: 'neon',
        BS_SCALE: '9'
      })
    )
    expect(parsed).toMatchObject({
      setup: { step: 'welcome', completed: false },
      provider: 'claude',
      variantCap: 3,
      appearance: { theme: 'dark', scale: 1 }
    })
    expect(parsed.minecraftVersion).toBeUndefined()
  })
})
