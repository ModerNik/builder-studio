import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SettingsSchema } from '@shared/api'
import {
  detected,
  findAntigravity,
  findClaude,
  findCodex,
  findJar,
  findOpenCode,
  shimPackage
} from './detect'
import { resolveLocations } from '../app/locations'

let root = ''
const file = (p: string, size = 0): string => {
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, Buffer.alloc(size))
  return p
}
// Shims as npm and pnpm write them on Windows (checked against this PC's global installs).
const npmShim = (target: string): string =>
  `@ECHO off\r\nGOTO start\r\n:start\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`
const pnpmShim = (target: string): string =>
  `@SETLOCAL\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\${target}" %*\r\n)\r\n`
const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name)
const platform = `${process.platform}-${process.arch}`
const triple = `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc`

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'studio detect '))
  for (const [key, dir] of [
    ['PATH', 'path'],
    ['APPDATA', 'roaming'],
    ['LOCALAPPDATA', 'local'],
    ['USERPROFILE', 'home'],
    ['HOME', 'home'],
    ['ProgramFiles', 'programs'],
    ['CLAUDE_CODE_GIT_BASH_PATH', '']
  ])
    vi.stubEnv(key, dir && join(root, dir))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('finds the package an npm or pnpm shim launches', () => {
  const npm = file(join(root, 'npm', 'claude.cmd'))
  writeFileSync(npm, npmShim('node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'))
  expect(shimPackage(npm, '@anthropic-ai/claude-code')).toBe(
    join(root, 'npm', 'node_modules', '@anthropic-ai', 'claude-code')
  )
  const pnpm = file(join(root, 'pnpm', 'codex.CMD'))
  writeFileSync(pnpm, pnpmShim('global\\5\\node_modules\\@openai\\codex\\bin\\codex.js'))
  expect(shimPackage(pnpm, '@openai/codex')).toBe(
    join(root, 'pnpm', 'global', '5', 'node_modules', '@openai', 'codex')
  )
  expect(shimPackage(pnpm, '@anthropic-ai/claude-code')).toBeNull()
})

it('resolves an npm claude.cmd on PATH to the native binary, skipping the install placeholder', () => {
  const prefix = join(root, 'path')
  writeFileSync(
    file(join(prefix, 'claude.cmd')),
    npmShim('node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe')
  )
  const pkg = join(prefix, 'node_modules', '@anthropic-ai', 'claude-code')
  file(join(pkg, 'bin', exe('claude')), 500)
  const native = file(
    join(pkg, 'node_modules', '@anthropic-ai', `claude-code-${platform}`, exe('claude')),
    1_000_001
  )
  expect(findClaude()).toBe(native)
})

it('falls back to the native installer location instead of a guessed path', () => {
  expect(findClaude()).toBeNull()
  const installed = file(join(root, 'home', '.local', 'bin', exe('claude')))
  expect(findClaude()).toBe(installed)
})

it('finds Codex through an npm shim, then the newest Codex app install', () => {
  expect(findCodex()).toBeNull()
  const bin = join(root, 'local', 'OpenAI', 'Codex', 'bin')
  const older = file(join(bin, 'a', exe('codex')))
  const newer = file(join(bin, 'b', exe('codex')))
  file(join(bin, 'c', 'rg.exe'))
  utimesSync(older, new Date(2026, 0, 1), new Date(2026, 0, 1))
  expect(findCodex()).toBe(newer)
  const prefix = join(root, 'path')
  writeFileSync(
    file(join(prefix, 'codex.cmd')),
    npmShim('node_modules\\@openai\\codex\\bin\\codex.js')
  )
  const pkg = join(prefix, 'node_modules', '@openai', 'codex')
  const vendor = join(pkg, 'node_modules', '@openai', `codex-${platform}`, 'vendor', triple)
  const vendored = file(join(vendor, 'bin', exe('codex')))
  expect(findCodex()).toBe(vendored)
})

it('finds OpenCode 1 and 2 behind their npm shims, then the install script', () => {
  expect(findOpenCode()).toBeNull()
  const script = file(join(root, 'home', '.opencode', 'bin', exe('opencode')))
  expect(findOpenCode()).toBe(script)

  // OpenCode 1 copies its binary into the package, a global install without a PATH entry
  const old = join(root, 'roaming', 'npm', 'node_modules', 'opencode-ai', 'bin', exe('opencode'))
  file(old, 500)
  expect(findOpenCode()).toBe(script)
  file(old, 1_000_001)
  expect(findOpenCode()).toBe(old)

  const prefix = join(root, 'path')
  writeFileSync(
    file(join(prefix, 'opencode.cmd')),
    npmShim('node_modules\\@opencode\\cli\\bin\\opencode.exe')
  )
  const os = process.platform === 'win32' ? 'windows' : process.platform
  const native = file(
    join(
      prefix,
      'node_modules/@opencode/cli/node_modules/@opencode',
      `cli-${os}-${process.arch}`,
      'bin',
      exe('opencode')
    ),
    1_000_001
  )
  expect(findOpenCode()).toBe(native)
})

it('picks the client jar the engine would, and reports only what empty fields resolve to', () => {
  const appData = join(root, 'roaming')
  expect(findJar(appData)).toBeNull()
  const vanilla = file(join(appData, '.minecraft', 'versions', '26.3', '26.3.jar'))
  expect(findJar(appData)).toBe(vanilla)
  file(join(appData, 'ModrinthApp', 'meta', 'versions', '26.3-0.19.5', '26.3-0.19.5.jar'))
  const modrinth = file(
    join(appData, 'ModrinthApp', 'meta', 'versions', '26.3-0.20.1', '26.3-0.20.1.jar')
  )
  file(join(appData, 'ModrinthApp', 'meta', 'versions', '26.2-0.19.5', '26.2-0.19.5.jar'))
  expect(findJar(appData)).toBe(modrinth)

  const saves = file(join(appData, '.minecraft', 'saves', 'world', 'level.dat'))
  const defaults = {
    resources: join(root, 'res'),
    runtime: join(root, 'rt', 'current'),
    cache: join(root, 'cache'),
    claude: ''
  }
  const s = SettingsSchema.parse({
    workspace: join(root, 'ws'),
    python: 'C:/custom/python.exe',
    pack: '',
    jar: '',
    schematics: '',
    claude: ''
  })
  const python = file(join(defaults.runtime, 'python.exe'))
  expect(detected(s, (x) => resolveLocations(x, defaults), appData)).toEqual({
    claude: null,
    codex: null,
    opencode: null,
    gitBash: null,
    jar: modrinth,
    saves: dirname(dirname(saves)),
    schematics: null,
    python,
    runtimeHome: join(root, 'rt'),
    cache: defaults.cache,
    assets: join(root, 'ws', 'assets')
  })
})

it('detects native and WinGet CLIs without restarting or running command shims', () => {
  file(join(root, 'path', 'agy.cmd'))
  expect(findAntigravity()).toBeNull()
  const links = join(root, 'local', 'Microsoft', 'WinGet', 'Links')
  for (const [name, find] of [
    ['agy', findAntigravity],
    ['claude', findClaude],
    ['codex', findCodex]
  ] as const) {
    const path = file(join(links, exe(name)))
    expect(find()).toBe(path)
  }
  const native = file(join(root, 'path', exe('agy')))
  expect(findAntigravity()).toBe(native)
})

it('resolves WinGet native packages when the link is a command shim', () => {
  const dir = join(root, 'local', 'Microsoft', 'WinGet')
  file(join(dir, 'Links', 'claude.cmd'))
  const native = file(
    join(
      dir,
      'Packages',
      'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe',
      exe('claude')
    )
  )
  expect(findClaude()).toBe(native)
})
