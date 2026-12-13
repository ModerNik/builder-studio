import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { SettingsSchema } from '@shared/api'
import { applyDevEnvSettings, loadDevEnv } from './dev-env'

let dir = ''
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

describe('loadDevEnv', () => {
  it('loads .env files in precedence order without overwriting shell variables', () => {
    dir = mkdtempSync(join(tmpdir(), 'studio-dev-env-'))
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
    dir = mkdtempSync(join(tmpdir(), 'studio-dev-env-win-'))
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
