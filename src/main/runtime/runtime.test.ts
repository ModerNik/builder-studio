import { createHash, randomUUID } from 'crypto'
import { existsSync } from 'fs'
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { basename, dirname, join, resolve } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SettingsSchema, type Settings } from '@shared/api'
import { isEngineOutdated } from '@shared/availability'
import runtimeSources from '../../../runtime/sources.json'
import {
  command,
  compressTools,
  downloadArtifact,
  engineCheck,
  extract,
  installedGit,
  packCheck,
  packagedSource,
  releaseSource,
  RuntimeService,
  type Manifest
} from './runtime'

vi.mock('../../../runtime/sources.json', async () => ({
  default: {
    git: {
      version: '2.0',
      url: 'https://example.test/MinGit.zip',
      sha256: (await import('node:crypto'))
        .createHash('sha256')
        .update('portable git')
        .digest('hex')
    }
  }
}))

// A tiny valid resource ZIP: pack.mcmeta and a one-pixel Minecraft texture.
const VALID_PACK_ZIP =
  'UEsDBBQAAAAIAE5kX11r8dvcLgAAADAAAAALAAAAcGFjay5tY21ldGGrVipITM5WsqoG0/Fp+UW5iSVKVpbmOkopqcXJRZkFJZn5eUpWSiWpxSVKtbUAUEsDBBQAAAAIAE5kX10zMwpxRAAAAEQAAAApAAAAYXNzZXRzL21pbmVjcmFmdC90ZXh0dXJlcy9ibG9jay9zdG9uZS5wbmfrDPBz5+WS4mJgYOD19HAJYmBgYARhDhYGBoatMjxMDAwM3J4ujiEVt5JTfvAzMLIyMqpLPE5jYGBg8HT1c1nnlNAEAFBLAQIUABQAAAAIAE5kX11r8dvcLgAAADAAAAALAAAAAAAAAAAAAACAAQAAAABwYWNrLm1jbWV0YVBLAQIUABQAAAAIAE5kX10zMwpxRAAAAEQAAAApAAAAAAAAAAAAAACAAVcAAABhc3NldHMvbWluZWNyYWZ0L3RleHR1cmVzL2Jsb2NrL3N0b25lLnBuZ1BLBQYAAAAAAgACAJAAAADiAAAAAAA='

const roots: string[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true })
})

function makeArtifact(
  text: string,
  asset = 'builder-runtime-test.zip'
): {
  content: Buffer<ArrayBuffer>
  info: { version: string; asset: string; bytes: number; sha256: string }
} {
  const content = Buffer.from(text)
  return {
    content,
    info: {
      version: '1',
      asset,
      bytes: content.length,
      sha256: createHash('sha256').update(content).digest('hex')
    }
  }
}

function mockReleaseFetch(
  manifest: Manifest,
  assetName: string,
  content: Buffer<ArrayBuffer>,
  manifestUrl = 'https://example.test/manifest',
  assetUrl = 'https://example.test/engine'
): ReturnType<typeof vi.fn<typeof fetch>> {
  return vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        assets: [
          { name: 'runtime-manifest.json', url: manifestUrl },
          { name: assetName, url: assetUrl }
        ]
      })
    )
    .mockResolvedValueOnce(Response.json(manifest))
    .mockResolvedValueOnce(new Response(content))
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- retain inferred mock signatures for failure injection
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'studio runtime среда '))
  roots.push(root)
  const home = join(root, 'managed')
  const old = join(home, 'old')
  await mkdir(old, { recursive: true })
  await writeFile(join(old, 'python.exe'), 'previous working version')
  let saved: Settings = SettingsSchema.parse({
    workspace: root,
    runtime: old,
    runtimeHome: home,
    cache: join(root, 'cache')
  })
  const artifact = { version: 'test-1', asset: 'test.zip', bytes: 5, sha256: 'a'.repeat(64) }
  const manifest: Manifest = {
    schema: 1,
    appVersion: '1.0.3',
    platform: 'win32-x64',
    engine: artifact,
    git: artifact
  }
  const deps = {
    settings: () => ({ ...saved, python: saved.python || join(saved.runtime, 'python.exe') }),
    save: vi.fn((s: Settings) => {
      saved = s
    }),
    idle: vi.fn(),
    home: () => home,
    extractScript: '',
    appVersion: '1.0.3',
    manifest: vi.fn(async () => manifest),
    asset: vi.fn(async (_info, path: string, _signal: AbortSignal) => {
      _signal.throwIfAborted()
      await writeFile(path, 'bytes')
    }),
    unpack: vi.fn(async (_archive, path: string) => {
      await writeFile(
        join(path, 'runtime.json'),
        JSON.stringify({ version: 'test-1', appVersion: '1.0.3' })
      )
      await writeFile(join(path, 'python.exe'), 'new working version')
    }),
    validate: vi.fn(async () => {}),
    emit: vi.fn()
  }
  return {
    root,
    home,
    old,
    deps,
    get saved() {
      return saved
    },
    service: new RuntimeService(deps)
  }
}

it.skipIf(process.platform !== 'win32')(
  'compresses only managed tool folders and keeps their files readable',
  async () => {
    // Release CI points TEMP at the runner's D: scratch drive, which on Windows Server lacks WOF
    // compression; LOCALAPPDATA\Temp stays on the OS volume where managed tools actually live.
    const tempBase = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Temp') : tmpdir()
    await mkdir(tempBase, { recursive: true })
    const root = await mkdtemp(join(tempBase, 'studio tools среда '))
    roots.push(root)
    const text = 'import numpy\n'.repeat(40_000)
    const files = [`engine-${randomUUID()}/Lib`, 'browser-aB3dE6', 'my-tools'].map((dir) =>
      join(root, dir, 'module.py')
    )
    for (const file of files) {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, text)
    }
    await compressTools(join(root, 'missing'))
    await compressTools(root)
    await compressTools(root)
    const onDisk = await Promise.all(files.map(async (file) => (await stat(file)).blocks * 512))
    expect(onDisk[0]).toBeLessThan(text.length / 4)
    expect(onDisk[1]).toBeLessThan(text.length / 4)
    expect(onDisk[2]).toBeGreaterThanOrEqual(text.length)
    for (const file of files) expect(await readFile(file, 'utf8')).toBe(text)
  }
)

describe('runtime activation', () => {
  it('activates only after validation, repairs into a new directory and rolls back without deleting either version', async () => {
    const f = await setup()
    f.deps.validate.mockImplementationOnce(async () => {
      expect(f.saved.runtime).toBe(f.old)
    })
    await f.service.install('engine')
    const first = f.saved.runtime
    expect(first).not.toBe(f.old)
    expect(f.saved.previousRuntime).toBe(f.old)
    await f.service.install('engine')
    const second = f.saved.runtime
    expect(second).not.toBe(first)
    expect(f.saved.previousRuntime).toBe(first)
    await f.service.install('rollback')
    expect(f.saved.runtime).toBe(first)
    expect(f.saved.previousRuntime).toBe(second)
    expect(await readFile(join(f.old, 'python.exe'), 'utf8')).toBe('previous working version')
    expect(await readdir(join(f.saved.cache, 'downloads'))).toEqual([])
    expect(f.service.state.busy).toBe(false)
  })

  it.each(['download', 'extract', 'validate', 'save', 'manifest'] as const)(
    'preserves the working version and cleans only its own staging on %s failure',
    async (failure) => {
      const f = await setup()
      const fn = {
        download: f.deps.asset,
        extract: f.deps.unpack,
        validate: f.deps.validate,
        save: f.deps.save,
        manifest: f.deps.manifest
      }[failure]
      fn.mockImplementationOnce(() => {
        throw new Error(`failed ${failure}`)
      })
      await expect(f.service.install('engine')).rejects.toThrow(`failed ${failure}`)
      expect(f.saved.runtime).toBe(f.old)
      expect(await readdir(f.home)).toEqual(['old'])
      expect(await readdir(join(f.saved.cache, 'downloads'))).toEqual([])
      expect(f.service.state).toMatchObject({ busy: false, stage: 'failed' })
      await f.service.install('engine')
      expect(f.saved.previousRuntime).toBe(f.old)
    }
  )

  it('cancels an interrupted download, rejects concurrent installs and retries safely', async () => {
    const f = await setup()
    let downloading!: () => void
    const started = new Promise<void>((r) => {
      downloading = r
    })
    f.deps.asset.mockImplementationOnce(async (_info, path: string, signal: AbortSignal) => {
      await writeFile(path, 'partial')
      downloading()
      await new Promise<void>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      )
    })
    const install = f.service.install('engine')
    const rejected = expect(install).rejects.toThrow('aborted')
    await started
    await expect(f.service.install('engine')).rejects.toThrow('already running')
    f.service.cancel()
    await rejected
    expect(f.saved.runtime).toBe(f.old)
    expect(await readdir(f.home)).toEqual(['old'])
    expect(f.service.state.stage).toBe('canceled')
    await f.service.install('engine')
  })

  it('refuses activation while services are active and rejects app-version mismatches', async () => {
    const f = await setup()
    f.deps.idle.mockImplementationOnce(() => {
      throw new Error('active jobs')
    })
    await expect(f.service.install('engine')).rejects.toThrow('active jobs')
    expect(f.deps.asset).not.toHaveBeenCalled()
    f.deps.manifest.mockResolvedValueOnce({ ...(await f.deps.manifest()), appVersion: 'other' })
    await expect(f.service.install('engine')).rejects.toThrow('does not match')
    expect(f.saved.runtime).toBe(f.old)
    f.deps.idle
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error('new session')
      })
    await expect(f.service.install('engine')).rejects.toThrow('new session')
    expect(f.saved.runtime).toBe(f.old)
    expect(await readdir(f.home)).toEqual(['old'])
  })

  it('deletes superseded engines and keeps only the active and fallback versions', async () => {
    const f = await setup()
    await f.service.install('engine')
    const first = f.saved.runtime
    await f.service.install('engine')
    await f.service.install('engine')
    expect((await readdir(f.home)).sort()).toEqual(
      ['old', basename(f.saved.runtime), basename(f.saved.previousRuntime)].sort()
    )
    expect(existsSync(first)).toBe(false)
  })

  it('rejects rollback when its smoke check fails and retains known working fallback on damaged current runtime', async () => {
    const f = await setup()
    await f.service.install('engine')
    const active = f.saved.runtime
    f.deps.validate.mockRejectedValueOnce(new Error('broken previous version'))
    await expect(f.service.install('rollback')).rejects.toThrow('broken previous')
    expect(f.saved.runtime).toBe(active)
    expect(f.saved.previousRuntime).toBe(f.old)

    f.deps.validate
      .mockImplementationOnce(async () => {})
      .mockRejectedValueOnce(new Error('current runtime is damaged'))
    await f.service.install('engine')
    expect(f.saved.previousRuntime).toBe(f.old)
  })
})

describe('engine check', () => {
  it('tells an outdated engine from a missing one', async () => {
    const f = await setup()
    const runtime = join(f.root, 'installed')
    const check = async (): Promise<boolean> =>
      isEngineOutdated(
        await engineCheck({ ...f.saved, runtime, python: join(runtime, 'python.exe') }).then(
          () => ({ ok: true, detail: '' }),
          (e) => ({ ok: false, detail: String(e) })
        )
      )
    expect(await check()).toBe(false)
    await mkdir(runtime)
    await writeFile(join(runtime, 'runtime.json'), '{"engine":{"identity":"older"}}')
    expect(await check()).toBe(true)
  })
})

describe('download integrity', () => {
  it('uses the exact public app release and API asset URLs without credentials', async () => {
    const f = await setup()
    const { content, info: engine } = makeArtifact('runtime archive', 'test.zip')
    const manifest = { ...(await f.deps.manifest()), engine }
    const request = mockReleaseFetch(
      manifest,
      engine.asset,
      content,
      'https://api.github.com/manifest',
      'https://api.github.com/archive'
    )
    const source = releaseSource('1.0.3', request)
    const signal = new AbortController().signal
    const loaded = await source.manifest(signal)
    await source.asset(loaded.engine, join(f.root, 'api.zip'), signal, vi.fn())
    expect(request.mock.calls[0][0]).toContain('/releases/tags/v1.0.3')
    expect(request.mock.calls[1][1]?.headers).toMatchObject({ Accept: 'application/octet-stream' })
    for (const [, options] of request.mock.calls)
      expect(new Headers(options?.headers).has('Authorization')).toBe(false)
    expect(request.mock.calls[2][0]).toBe('https://api.github.com/archive')
    expect(await readFile(join(f.root, 'api.zip'))).toEqual(content)
  })

  it('downloads only the pinned upstream Portable Git and rejects a substituted pin', async () => {
    const f = await setup()
    const content = Buffer.from('portable git')
    const info = { ...runtimeSources.git, asset: 'builder-git-win-x64.zip', bytes: content.length }
    const request = vi.fn<typeof fetch>(async () => new Response(content))
    const source = releaseSource('1.1.1', request)
    const target = join(f.root, 'git.zip')
    const signal = new AbortController().signal
    await source.asset(info, target, signal, vi.fn())
    expect(request.mock.calls[0][0]).toBe(runtimeSources.git.url)
    expect(new Headers(request.mock.calls[0][1]?.headers).has('Authorization')).toBe(false)
    expect(await readFile(target)).toEqual(content)
    for (const changed of [{ version: 'substitute' }, { sha256: '0'.repeat(64) }])
      await expect(source.asset({ ...info, ...changed }, target, signal, vi.fn())).rejects.toThrow(
        'approved upstream'
      )
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('reports releases without runtime assets and HTTP failures for retry', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(Response.json({ assets: [] }))
    const source = releaseSource('1.0.3', request)
    const signal = new AbortController().signal
    await expect(source.manifest(signal)).rejects.toThrow('HTTP 404')
    await expect(source.manifest(signal)).rejects.toThrow('no managed runtime')
  })

  it('stops a partial streaming download on cancellation', async () => {
    const f = await setup()
    const controller = new AbortController()
    const body = new ReadableStream({
      start(stream) {
        stream.enqueue(new Uint8Array([1, 2]))
      }
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body))
    )
    await expect(
      downloadArtifact(
        'https://example.test/runtime',
        { version: '1', asset: 'r.zip', bytes: 10, sha256: '0'.repeat(64) },
        join(f.root, 'partial.zip'),
        controller.signal,
        () => controller.abort()
      )
    ).rejects.toThrow(/abort/i)
  })

  it('verifies digest and exact byte count and rejects checksum, truncated and oversized downloads', async () => {
    const f = await setup()
    const { content, info: spec } = makeArtifact('runtime archive', 'r.zip')
    const progress = vi.fn()
    for (const [name, data, info, error] of [
      ['valid', content, spec, null],
      ['checksum', content, { ...spec, sha256: '0'.repeat(64) }, /checksum/],
      ['truncated', content.subarray(0, 2), spec, /size mismatch/],
      ['oversized', Buffer.concat([content, content]), spec, /exceeds/]
    ] as const) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(data))
      )
      const download = downloadArtifact(
        'https://example.test/runtime',
        info,
        join(f.root, `${name}.zip`),
        new AbortController().signal,
        progress
      )
      if (error) await expect(download).rejects.toThrow(error)
      else await download
    }
    expect(progress).toHaveBeenCalledWith(content.length, content.length)
  })
})

it('prefers installed Git and falls back to managed Git without changing global PATH', async () => {
  const f = await setup()
  const systemGit = join(f.root, process.platform === 'win32' ? 'git.exe' : 'git')
  await writeFile(systemGit, 'installed')
  vi.stubEnv('PATH', f.root)
  expect(installedGit(join(f.old, 'python.exe'))).toBe(systemGit)
  vi.stubEnv('PATH', '')
  expect(installedGit(join(f.old, 'python.exe'))).toBe(join(f.old, 'python.exe'))
  expect(installedGit(join(f.root, 'absent'))).toBe('')
})

it('terminates timed-out subprocesses and reports cancellation', async () => {
  await expect(
    command(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { timeout: 50 })
  ).rejects.toThrow('timed out')
  const controller = new AbortController()
  const run = command(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], {
    signal: controller.signal
  })
  const result = expect(run).rejects.toThrow('canceled')
  controller.abort()
  await result
})

describe.skipIf(process.platform !== 'win32')('Windows archive extraction & pack checks', () => {
  it('validates an existing pack without Python and rejects a damaged ZIP', async () => {
    const f = await setup()
    const pack = join(f.root, 'pack.zip')
    await writeFile(pack, Buffer.from(VALID_PACK_ZIP, 'base64'))
    const s = SettingsSchema.parse({
      workspace: f.root,
      resources: f.root,
      python: join(f.root, 'no-python.exe'),
      pack
    })
    await expect(packCheck(s)).resolves.toBe(pack)
    await writeFile(pack, 'damaged ZIP')
    await expect(packCheck(s)).rejects.toThrow()
  }, 15000)

  it('says in the first line why the client jar gives no textures', async () => {
    const f = await setup()
    const folder = join(f.root, '1.21.11')
    await mkdir(folder)
    await writeFile(join(folder, '1.21.11.json'), '{}')
    await writeFile(join(folder, '1.21.11.jar'), 'not a zip')
    const problem = (jar: string, python = process.execPath): Promise<string> =>
      packCheck(
        SettingsSchema.parse({
          workspace: f.root,
          resources: f.root,
          cache: f.root,
          python,
          jar,
          pack: join(f.root, 'packs', 'built.zip')
        })
      ).then(
        () => 'passed',
        (e: Error) => e.message.split('\n')[0]
      )
    const json = join(folder, '1.21.11.json')
    expect(await problem('')).toContain('No Minecraft 26.3 client jar was found')
    expect(await problem(join(folder, 'gone.jar'))).toContain('Nothing is at')
    expect(await problem(folder)).toContain('is a folder')
    expect(await problem(json)).toContain('a .json file. Choose 1.21.11.jar from the same folder')
    const jar = join(folder, '1.21.11.jar')
    expect(await problem(jar)).toContain('couldn’t read textures')
    expect(await problem(jar, join(f.root, 'no-python.exe'))).toContain('isn’t installed')
  }, 30000)

  it('extracts ordinary paths and rejects traversal, ADS, links, reserved names and case collisions before writing', async () => {
    const f = await setup()
    const fixtures = [
      ['valid', ['folder/file.txt']],
      ['parent', ['safe.txt', '../escape.txt']],
      ['absolute', ['/escape.txt']],
      ['drive', ['C:/escape.txt']],
      ['ads', ['file:stream']],
      ['symlink', ['link']],
      ['reserved', ['NUL.txt']],
      ['duplicate', ['a.txt', 'A.txt']],
      ['trailing', ['folder./file.txt']],
      ['backslash', ['..\\escape.txt']]
    ]
    await command(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Add-Type -AssemblyName System.IO.Compression.FileSystem; ' +
          'foreach($f in (ConvertFrom-Json $env:ZIP_FIXTURES)) { ' +
          '$z=[IO.Compression.ZipFile]::Open((Join-Path $env:ZIP_ROOT ($f[0]+".zip")),"Create"); ' +
          'foreach($n in $f[1]) { $e=$z.CreateEntry($n); if($f[0] -eq "symlink") {$e.ExternalAttributes=-1577123840}; ' +
          '$s=[IO.StreamWriter]::new($e.Open()); $s.Write("content"); $s.Dispose() }; $z.Dispose() }'
      ],
      { env: { ...process.env, ZIP_ROOT: f.root, ZIP_FIXTURES: JSON.stringify(fixtures) } }
    )
    for (const [name] of fixtures) {
      const target = join(f.root, String(name))
      await mkdir(target)
      const run = extract(join(f.root, `${name}.zip`), target, resolve('runtime/extract.ps1'))
      if (name === 'valid') {
        await run
        expect(await readFile(join(target, 'folder/file.txt'), 'utf8')).toBe('content')
      } else {
        await expect(run).rejects.toThrow(/Unsafe archive/)
        expect(await readdir(target)).toEqual([])
      }
    }
  }, 60000)
})

describe('installer delivery', () => {
  it('verifies included archives offline and never falls back to the network on corruption', async () => {
    const f = await setup()
    const { content, info } = makeArtifact('bundled engine')
    const manifest = { ...(await f.deps.manifest()), engine: info }
    await writeFile(join(f.root, 'runtime-manifest.json'), JSON.stringify(manifest))
    await writeFile(join(f.root, 'delivery.json'), JSON.stringify({ mode: 'bundled' }))
    await writeFile(join(f.root, info.asset), content)
    const request = vi.fn<typeof fetch>()
    const source = packagedSource(f.root, manifest.appVersion, request)
    const signal = new AbortController().signal
    expect(await source.manifest(signal)).toEqual(manifest)
    await source.asset(info, join(f.root, 'copied.zip'), signal, vi.fn())
    expect(await readFile(join(f.root, 'copied.zip'))).toEqual(content)
    await writeFile(join(f.root, info.asset), Buffer.alloc(content.length))
    await expect(source.asset(info, join(f.root, 'corrupt.zip'), signal, vi.fn())).rejects.toThrow(
      'checksum'
    )
    await rm(join(f.root, info.asset))
    await expect(source.asset(info, join(f.root, 'missing.zip'), signal, vi.fn())).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
    await expect(packagedSource(f.root, 'wrong').manifest(signal)).rejects.toThrow('match')
  })

  it('uses the installer pin for anonymous downloads and explains inaccessible releases', async () => {
    const f = await setup()
    const { content, info } = makeArtifact('downloaded engine')
    const manifest = { ...(await f.deps.manifest()), engine: info }
    await writeFile(join(f.root, 'delivery.json'), JSON.stringify({ mode: 'download' }))
    await writeFile(join(f.root, 'runtime-manifest.json'), JSON.stringify(manifest))
    const request = mockReleaseFetch(manifest, info.asset, content).mockResolvedValueOnce(
      new Response('', { status: 404 })
    )
    const source = packagedSource(f.root, manifest.appVersion, request)
    const signal = new AbortController().signal
    await source.asset(info, join(f.root, 'downloaded.zip'), signal, vi.fn())
    expect(await readFile(join(f.root, 'downloaded.zip'))).toEqual(content)
    await expect(source.asset(info, join(f.root, 'retry.zip'), signal, vi.fn())).rejects.toThrow(
      'private or unpublished'
    )
    for (const [, options] of request.mock.calls)
      expect(new Headers(options?.headers).has('Authorization')).toBe(false)
    request
      .mockResolvedValueOnce(
        Response.json({
          assets: [{ name: 'runtime-manifest.json', url: 'https://example.test/manifest' }]
        })
      )
      .mockResolvedValueOnce(
        Response.json({ ...manifest, engine: { ...info, sha256: '0'.repeat(64) } })
      )
    await expect(
      source.asset(info, join(f.root, 'substitute.zip'), signal, vi.fn())
    ).rejects.toThrow('does not match')
  })
})
