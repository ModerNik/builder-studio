import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs'
import * as fs from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, expect, it, vi } from 'vitest'
import { ImportService } from './imports'
import { validateWorkspace } from './workspace'
import type { ImportRequest, ImportState } from '@shared/api'

vi.mock('fs/promises', async (original) => {
  const actual = await original<typeof import('fs/promises')>()
  return {
    ...actual,
    statfs: vi.fn(actual.statfs),
    open: vi.fn(actual.open),
    link: vi.fn(actual.link)
  }
})

const roots: string[] = []
afterEach(() => {
  vi.resetAllMocks()
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true })
})
const put = (root: string, path: string, content = path): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}
const linkDir = (target: string, path: string): void =>
  symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir')
const fsErr = (msg: string, code: string): Error => Object.assign(new Error(msg), { code })

const INCLUDED = [
  'builds/alpha/DESIGN.md',
  'builds/alpha/data/site.json',
  'builds/alpha/review/round_1.json',
  'builds/alpha/refs/image.png',
  'builds/alpha/out/proto.litematic',
  'builds/beta/helper.py',
  'builds/_archive/old/build.py',
  'assets/library/item.schem',
  'root_helper.py'
]
const EXCLUDED_ROOT = [
  '.git/config',
  '.venv/python.exe',
  'engine/lib/mcb.py',
  '.claude/history.json',
  'mcb.toml'
]
const EXCLUDED_BUILD = [
  '.git/config',
  '.venv/python.exe',
  'engine/code.py',
  '.codex/history',
  '.env',
  '.env.local',
  'credentials.json',
  'auth.json',
  'private.key',
  '__pycache__/x.pyc',
  'mcb.toml'
]

function fixture(emit: (s: ImportState) => void = () => {}): {
  base: string
  source: string
  destination: string
  service: ImportService
  request: ImportRequest
} {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'studio import сборка ')))
  roots.push(base)
  const source = join(base, 'source checkout')
  const destination = join(base, 'destination workspace')
  mkdirSync(destination)
  put(
    source,
    'builds/alpha/build.py',
    'from builds.beta import helper\nOLD = "C:/outside/file"\nUNIX = "/home/me/data"'
  )
  for (const p of [...INCLUDED, ...EXCLUDED_ROOT]) put(source, p)
  for (const p of EXCLUDED_BUILD) put(source, `builds/alpha/${p}`)
  return {
    base,
    source,
    destination,
    service: new ImportService(() => [], emit),
    request: { source, destination, assets: true }
  }
}

function tree(root: string): Record<string, string> {
  const result: Record<string, string> = {}
  const walk = (path: string): void => {
    for (const entry of readdirSync(join(root, path), { withFileTypes: true })) {
      const p = path ? `${path}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(p)
      else result[p] = readFileSync(join(root, p)).toString('hex')
    }
  }
  walk('')
  return result
}

it('previews and imports archives, dependencies, support files and optional assets without changing source', async () => {
  const f = fixture()
  const before = tree(f.source)
  put(f.destination, 'keep.txt', 'existing')
  const preview = await f.service.preview(f.request)
  expect(preview).toMatchObject({
    source: f.source,
    destination: f.destination,
    builds: 1,
    files: 9,
    assets: true
  })
  expect(preview.required).toBeGreaterThan(preview.bytes)
  expect(preview.warnings).toEqual([
    'builds/alpha/build.py:2: C:/outside/file',
    'builds/alpha/build.py:3: /home/me/data'
  ])
  expect(tree(f.destination)).toEqual({ 'keep.txt': Buffer.from('existing').toString('hex') })
  expect(await f.service.run(preview.id)).toBe(f.destination)
  expect(Object.keys(tree(f.destination)).sort()).toEqual([
    'assets/library/item.schem',
    'builds/_archive/old/build.py',
    'builds/alpha/DESIGN.md',
    'builds/alpha/build.py',
    'builds/alpha/data/site.json',
    'builds/alpha/out/proto.litematic',
    'builds/alpha/refs/image.png',
    'builds/alpha/review/round_1.json',
    'builds/beta/helper.py',
    'keep.txt'
  ])
  expect(tree(f.source)).toEqual(before)
  expect(readFileSync(join(f.destination, 'builds/alpha/build.py'), 'utf8')).toContain(
    'from builds.beta import helper'
  )
  expect(lstatSync(join(f.destination, 'builds/alpha/build.py')).ino).not.toBe(
    lstatSync(join(f.source, 'builds/alpha/build.py')).ino
  )
  expect(f.service.state).toMatchObject({ busy: false, stage: 'done', copied: preview.bytes })

  const noAssetsDest = join(f.base, 'no-assets')
  const preview2 = await f.service.preview({
    ...f.request,
    destination: noAssetsDest,
    assets: false
  })
  expect(preview2.files).toBe(8)
  await f.service.run(preview2.id)
  expect(existsSync(join(noAssetsDest, 'assets'))).toBe(false)
})

it('refuses collisions at preview and rechecks before copying', async () => {
  const f = fixture()
  put(f.destination, 'builds/alpha/build.py', 'keep')
  await expect(f.service.preview(f.request)).rejects.toThrow('already exists')
  expect(readFileSync(join(f.destination, 'builds/alpha/build.py'), 'utf8')).toBe('keep')
  rmSync(join(f.destination, 'builds'), { recursive: true })
  const preview = await f.service.preview(f.request)
  put(f.destination, 'builds/beta/helper.py', 'new destination file')
  await expect(f.service.run(preview.id)).rejects.toThrow('already exists')
  expect(Object.keys(tree(f.destination))).toEqual(['builds/beta/helper.py'])
})

it('rejects overlap, relative paths, app storage, missing sources and keeps state.error clean', async () => {
  const f = fixture()
  for (const destination of [f.source, join(f.source, 'builds'), f.base])
    await expect(f.service.preview({ ...f.request, destination })).rejects.toThrow('overlap')
  await expect(f.service.preview({ ...f.request, source: '.' })).rejects.toThrow('absolute')
  await expect(
    new ImportService(
      () => [f.destination],
      () => {}
    ).preview(f.request)
  ).rejects.toThrow('application storage')
  await expect(
    f.service.preview({ ...f.request, source: f.destination, destination: f.source })
  ).rejects.toThrow()
  await expect(
    f.service.preview({ ...f.request, source: join(f.base, 'does-not-exist') })
  ).rejects.toThrow('Source folder does not exist')
  expect(f.service.state).toMatchObject({ busy: false, stage: 'idle', error: undefined })
  const emptySource = join(f.base, 'no-builds-here')
  mkdirSync(emptySource)
  await expect(f.service.preview({ ...f.request, source: emptySource })).rejects.toThrow(
    'No builds folder found'
  )
  expect(f.service.state.error).toBeUndefined()
})

it('rejects junctions in selected trees, ancestors and protected storage aliases, while ignoring unselected assets', async () => {
  const f = fixture()
  const linked = join(f.base, 'linked')
  linkDir(f.source, linked)
  await expect(f.service.preview({ ...f.request, source: linked })).rejects.toThrow('Links')
  await expect(f.service.preview({ ...f.request, source: join(linked, 'builds') })).rejects.toThrow(
    'Links'
  )
  linkDir(f.source, join(f.destination, 'builds'))
  await expect(f.service.preview(f.request)).rejects.toThrow('Links')
  rmSync(join(f.destination, 'builds'))
  linkDir(f.destination, join(f.source, 'builds/alpha/link'))
  await expect(f.service.preview(f.request)).rejects.toThrow('Links')
  rmSync(join(f.source, 'builds/alpha/link'))

  const alias = join(f.base, 'protected storage alias')
  linkDir(f.destination, alias)
  await expect(
    new ImportService(
      () => [alias],
      () => {}
    ).preview(f.request)
  ).rejects.toThrow('application storage')
  const workspace = join(f.destination, 'new workspace')
  await expect(validateWorkspace(workspace, [alias], true)).rejects.toThrow('separate')
  expect(existsSync(workspace)).toBe(false)

  rmSync(join(f.source, 'assets'), { recursive: true })
  linkDir(f.destination, join(f.source, 'assets'))
  const preview = await f.service.preview({ ...f.request, assets: false })
  await f.service.run(preview.id)
  expect(existsSync(join(f.destination, 'assets'))).toBe(false)
})

it('detects source changes, low disk space and ENOSPC without corrupting either tree', async () => {
  const f = fixture()
  const before = tree(f.source)
  const preview = await f.service.preview(f.request)
  put(f.source, 'builds/alpha/build.py', 'changed')
  await expect(f.service.run(preview.id)).rejects.toThrow('Source changed')
  await expect(f.service.run(preview.id)).rejects.toThrow('Preview')

  const preview2 = await f.service.preview(f.request)
  const disk = await fs.statfs(f.destination)
  vi.mocked(fs.statfs).mockResolvedValueOnce({ ...disk, bavail: 0 })
  await expect(f.service.run(preview2.id)).rejects.toThrow('disk space')

  const preview3 = await f.service.preview(f.request)
  vi.mocked(fs.open).mockRejectedValueOnce(fsErr('disk full', 'ENOSPC'))
  await expect(f.service.run(preview3.id)).rejects.toThrow('disk full')
  expect(readdirSync(f.destination)).toEqual([])
  expect(Object.keys(tree(f.source)).sort()).toEqual(Object.keys(before).sort())
})

it('cancels during scanning, staging and activation, rejecting concurrent ops and rolling back links', async () => {
  const f1 = fixture((s) => {
    if (s.stage === 'scanning') f1.service.cancel()
  })
  const scanning = f1.service.preview(f1.request)
  await Promise.all([
    expect(f1.service.preview(f1.request)).rejects.toThrow('already running'),
    expect(f1.service.recover(f1.destination)).rejects.toThrow('already running'),
    expect(scanning).rejects.toThrow(/cancel/i)
  ])
  expect(readdirSync(f1.destination)).toEqual([])

  const f2 = fixture((s) => {
    if (s.stage === 'copying' && s.copied > 0) f2.service.cancel()
  })
  const before = tree(f2.source)
  put(f2.destination, 'keep.txt')
  const p2 = await f2.service.preview(f2.request)
  await expect(f2.service.run(p2.id)).rejects.toThrow(/cancel|abort/i)
  expect(readdirSync(f2.destination)).toEqual(['keep.txt'])
  expect(tree(f2.source)).toEqual(before)
  expect(f2.service.state).toMatchObject({ busy: false, stage: 'cancelled' })

  const f3 = fixture()
  const p3 = await f3.service.preview(f3.request)
  vi.mocked(fs.link).mockImplementationOnce(async (from, to) => {
    linkSync(from, to)
    f3.service.cancel()
  })
  await expect(f3.service.run(p3.id)).rejects.toThrow(/cancel|abort/i)
  expect(readdirSync(f3.destination)).toEqual([])
})

it('rolls back partially activated files and keeps a racing collision and existing directories', async () => {
  const f = fixture((s) => {
    if (s.stage === 'activating') put(f.destination, 'builds/beta/helper.py', 'racing file')
  })
  mkdirSync(join(f.destination, 'builds/alpha'), { recursive: true })
  const before = tree(f.source)
  const preview = await f.service.preview(f.request)
  await expect(f.service.run(preview.id)).rejects.toThrow(/exist/i)
  expect(tree(f.destination)).toEqual({
    'builds/beta/helper.py': Buffer.from('racing file').toString('hex')
  })
  expect(existsSync(join(f.destination, 'builds/alpha'))).toBe(true)
  expect(existsSync(join(f.destination, 'assets'))).toBe(false)
  expect(tree(f.source)).toEqual(before)
})

it('probes hard-link support at preview and when destination is created externally before run', async () => {
  const f = fixture()
  vi.mocked(fs.link).mockRejectedValueOnce(fsErr('operation not permitted', 'EPERM'))
  await expect(f.service.preview(f.request)).rejects.toThrow("can't hold hard links")
  expect(readdirSync(f.destination)).toEqual([])
  await expect(f.service.run('any')).rejects.toThrow('Preview the import again')

  const freshDest = join(f.base, 'created-between-preview-and-run')
  const preview = await f.service.preview({ ...f.request, destination: freshDest })
  mkdirSync(freshDest, { recursive: true })
  vi.mocked(fs.link).mockRejectedValueOnce(fsErr('operation not permitted', 'EPERM'))
  await expect(f.service.run(preview.id)).rejects.toThrow("can't hold hard links")
})

function interrupted(destination: string, committed = false): string {
  const stage = join(destination, '.builder-import-ABC123')
  put(stage, 'data/builds/partial/build.py', 'imported')
  put(stage, 'data/builds/partial/replaced.py', 'old imported')
  mkdirSync(join(destination, 'builds/partial'), { recursive: true })
  linkSync(
    join(stage, 'data/builds/partial/build.py'),
    join(destination, 'builds/partial/build.py')
  )
  put(destination, 'builds/partial/replaced.py', 'user replacement')
  const info = lstatSync(join(destination, 'builds/partial'), { bigint: true })
  put(
    stage,
    'journal.json',
    JSON.stringify({
      version: 1,
      committed,
      files: ['builds/partial/build.py', 'builds/partial/replaced.py'],
      directories: [{ path: 'builds/partial', identity: `${info.dev}:${info.ino}` }]
    })
  )
  return stage
}

it('recovers empty, interrupted, committed and missing-destination stages and refuses corrupt journal paths', async () => {
  const f = fixture()
  mkdirSync(join(f.destination, '.builder-import-EMPTY'))
  await f.service.recover(f.destination)
  expect(readdirSync(f.destination)).toEqual([])
  await expect(f.service.recover(join(f.base, 'not-created-yet'))).resolves.toBeUndefined()
  expect(f.service.state).toMatchObject({ busy: false, stage: 'recovered', error: undefined })

  const stage = interrupted(f.destination)
  await expect(f.service.preview(f.request)).rejects.toThrow('Interrupted import')
  await f.service.recover(f.destination)
  expect(existsSync(stage)).toBe(false)
  expect(tree(f.destination)).toEqual({
    'builds/partial/replaced.py': Buffer.from('user replacement').toString('hex')
  })

  const f2 = fixture()
  interrupted(f2.destination, true)
  await f2.service.recover(f2.destination)
  expect(Object.keys(tree(f2.destination))).toEqual([
    'builds/partial/build.py',
    'builds/partial/replaced.py'
  ])

  const f3 = fixture()
  const badStage = interrupted(f3.destination)
  const file = join(badStage, 'journal.json')
  const journal = JSON.parse(readFileSync(file, 'utf8'))
  journal.files.push('builds/../../keep.txt')
  put(f3.destination, 'keep.txt', 'keep')
  writeFileSync(file, JSON.stringify(journal))
  await expect(f3.service.recover(f3.destination)).rejects.toThrow()
  expect(readFileSync(join(f3.destination, 'keep.txt'), 'utf8')).toBe('keep')
  expect(existsSync(badStage)).toBe(true)
})

it('creates missing destinations on run, rolls back nested folders on failure, and rejects non-directory parents', async () => {
  const f = fixture()
  const blocker = join(f.base, 'not-a-dir')
  writeFileSync(blocker, 'file')
  await expect(
    f.service.preview({ ...f.request, destination: join(blocker, 'child') })
  ).rejects.toThrow('Destination parent must be a directory')
  const freshDest = join(f.base, 'brand-new-workspace')
  const preview = await f.service.preview({ ...f.request, destination: freshDest })
  expect(preview).toMatchObject({ builds: 1, files: 9 })
  expect(existsSync(freshDest)).toBe(false)
  expect(await f.service.run(preview.id)).toBe(freshDest)
  expect(existsSync(join(freshDest, 'builds/alpha/build.py'))).toBe(true)

  const nestedDest = join(f.base, 'a', 'b', 'c')
  const preview2 = await f.service.preview({ ...f.request, destination: nestedDest })
  vi.mocked(fs.open).mockRejectedValueOnce(fsErr('disk full', 'ENOSPC'))
  await expect(f.service.run(preview2.id)).rejects.toThrow('disk full')
  expect(existsSync(join(f.base, 'a'))).toBe(false)
  expect(f.service.state.error).toBe('disk full')
})
