import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { PublishForm, PublishRun, SiteState } from '@shared/api'
import type { ExportFormat } from '@shared/minecraft'
import { startFakeSite, type FakeBuild, type FakeSite } from '../testing/fake-site'
import { AccountService } from './account'
import { pictureKey } from './files'
import { Publisher, type PublishInput } from './publisher'
import { readRecord, website, writeRecord } from './record'
import { SiteClient, SiteError } from './site-client'
import { TokenStore, type Codec } from './token-store'

vi.mock('../engine/jobs', () => ({ JobService: class {} }))

const bytes = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(text))
// reversed text stands in for Windows' encryption
const reverse = (text: string): string => [...text].reverse().join('')
const codec: Codec = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(reverse(text)),
  decryptString: (data) => reverse(data.toString())
}
const form: PublishForm = {
  title: 'Desert Citadel',
  description: 'A trading town.',
  category: 'castle',
  style: null,
  tags: ['desert'],
  madeWithAi: true,
  schematic: true,
  pictures: ['builds/citadel/out/v4_pictures/a.png', 'builds/citadel/out/v4_pictures/b.png']
}
const input: PublishInput = {
  build: 'citadel',
  displayName: 'Desert Citadel',
  version: 'builds/citadel/out/v4.litematic',
  minecraftVersion: '26.3',
  form,
  images: [bytes('picture a'), bytes('picture b')]
}

let site: FakeSite
let root: string
let tokens: TokenStore
let account: AccountService
let publisher: Publisher
let waits: number[]
let opened: string[]
let states: SiteState[]
let runs: PublishRun[]
let changed: string[]
const exportFile = vi.fn(async (_: PublishInput, format: ExportFormat) => bytes(`file ${format}`))

const service = (): AccountService =>
  new AccountService({
    origin: site.origin,
    fetch,
    tokens,
    open: async (url) => void opened.push(url),
    emit: (state) => states.push(state),
    wait: async (ms) => void waits.push(ms)
  })
const signIn = async (): Promise<void> => {
  account.startSignIn()
  await vi.waitFor(() => expect(account.state.account).not.toBeNull())
  await vi.waitFor(() => expect(account.state.signIn).toBeNull())
}
const ended = async (state: PublishRun['state'] = 'done'): Promise<PublishRun> => {
  await vi.waitFor(() => expect(publisher.busy()).toBe(false))
  const run = runs.at(-1)!
  expect([run.state, run.problem]).toEqual([
    state,
    state === 'failed' ? expect.anything() : undefined
  ])
  return run
}
const only = (): FakeBuild => {
  expect(site.builds.size).toBe(1)
  return [...site.builds.values()][0]
}

beforeEach(async () => {
  site = await startFakeSite()
  website.origin = site.origin
  root = mkdtempSync(join(tmpdir(), 'studio-publish-'))
  mkdirSync(join(root, 'builds', 'citadel', 'out'), { recursive: true })
  tokens = new TokenStore(join(root, 'token.bin'), codec, site.origin)
  waits = []
  opened = []
  states = []
  runs = []
  changed = []
  exportFile.mockClear()
  account = service()
  publisher = new Publisher({
    workspace: () => root,
    client: account.client,
    site: () => account.state,
    refreshSite: () => account.refresh(true),
    export: exportFile,
    colors: () => ({ stone: '#7f7f7f' }),
    emit: (run) => runs.push(run),
    changed: (build) => changed.push(build)
  })
  await account.refresh()
})
afterEach(async () => {
  await site.close()
  rmSync(root, { recursive: true, force: true })
})

describe('site client', () => {
  const client = (): SiteClient =>
    new SiteClient({
      origin: site.origin,
      fetch,
      token: () => null,
      wait: async (ms) => void waits.push(ms)
    })
  const read = (): Promise<unknown> => client().build('x', { retry: true })
  const answers = (...faults: ReturnType<FakeSite['fault']>[]): void => {
    site.fault = () => faults.shift()
  }

  it.each([
    [400, 'invalid_field'],
    [401, 'signed_out'],
    [403, 'account_blocked'],
    [404, 'not_found'],
    [409, 'wrong_status'],
    [413, 'too_large'],
    [422, 'bad_schematic'],
    [429, 'storage_full']
  ])('reports %i %s at once, without repeating the call', async (status, code) => {
    site.calls = []
    answers({ status, code })
    const error = await read().then(
      () => expect.unreachable(),
      (e: SiteError) => e
    )
    expect(error).toBeInstanceOf(SiteError)
    expect([error.code, error.message]).toEqual([code, `The site says ${code}`])
    expect(site.calls).toHaveLength(1)
  })

  it('repeats a dropped connection and a server error with growing pauses, then gives up', async () => {
    site.calls = []
    site.fault = () => (site.calls.length % 2 ? 'drop' : { status: 502, code: 'server' })
    await expect(read()).rejects.toMatchObject({ code: 'offline' })
    expect(site.calls).toHaveLength(4)
    expect(waits).toEqual([1000, 3000, 9000])
  })

  it('waits as long as the site asks, but not for minutes', async () => {
    answers({ status: 429, code: 'rate_limited', after: 20 }, { status: 404, code: 'not_found' })
    await expect(read()).rejects.toMatchObject({ code: 'not_found' })
    expect(waits).toEqual([20_000])
    answers({ status: 429, code: 'rate_limited', after: 600 })
    await expect(read()).rejects.toMatchObject({ code: 'rate_limited' })
    expect(waits).toHaveLength(1)
  })

  it('stops while a call is running and while it waits', async () => {
    const abort = new AbortController()
    site.fault = () => {
      abort.abort()
      return 'drop'
    }
    await expect(client().build('x', { signal: abort.signal, retry: true })).rejects.toThrow(
      'abort'
    )
    expect(waits).toEqual([])
  })

  it('refuses an answer it does not understand', async () => {
    const odd = new SiteClient({
      origin: site.origin,
      fetch: async () => Response.json({ publishing: 'yes' }),
      token: () => null
    })
    await expect(odd.features()).rejects.toMatchObject({ code: 'bad_answer' })
  })
})

describe('sign-in', () => {
  it('opens the browser, waits for the approval and keeps the sign-in encrypted', async () => {
    const pending = ['authorization_pending', 'slow_down', 'approved'] as const
    let asked = 0
    site.fault = (call) => {
      if (call.endsWith('/device/token')) site.device = pending[asked++]
      return undefined
    }
    await signIn()
    expect(opened).toEqual([`${site.origin}/device?user_code=WXYZ2345`])
    expect(waits).toEqual([1000, 1000, 6000])
    expect(states.find((s) => s.signIn?.status === 'waiting')?.signIn?.code).toBe('WXYZ-2345')
    expect(account.state).toMatchObject({ signedIn: true, account: { username: 'mason' } })

    const [token] = site.tokens
    expect(readFileSync(join(root, 'token.bin'), 'utf8')).not.toContain(token)
    expect(JSON.stringify(states)).not.toContain(token)
    const restarted = new TokenStore(join(root, 'token.bin'), codec, site.origin)
    expect(restarted.get()).toBe(token)
    expect(new TokenStore(join(root, 'token.bin'), codec, 'https://other.site').get()).toBeNull()
  })

  it.each([
    ['access_denied', 'denied'],
    ['expired_token', 'expired']
  ] as const)('ends when the site answers %s', async (device, status) => {
    site.device = device
    account.startSignIn()
    await vi.waitFor(() => expect(account.state.signIn?.status).toBe(status))
    expect(account.state.signedIn).toBe(false)
  })

  it('never opens an address outside the website', async () => {
    site.signInAddress = () => 'https://evil.example/device'
    account.startSignIn()
    await vi.waitFor(() => expect(account.state.signIn?.status).toBe('failed'))
    expect(opened).toEqual([])
  })

  it('cancels, and a late approval changes nothing', async () => {
    site.device = 'authorization_pending'
    account.startSignIn()
    await vi.waitFor(() => expect(account.state.signIn?.status).toBe('waiting'))
    account.cancelSignIn()
    site.device = 'approved'
    await new Promise((done) => setTimeout(done, 50))
    expect(account.state).toMatchObject({ signIn: null, signedIn: false })
  })

  it('lasts for this session when Windows cannot encrypt it', async () => {
    tokens = new TokenStore(
      join(root, 'token.bin'),
      { ...codec, isEncryptionAvailable: () => false },
      site.origin
    )
    account = service()
    await signIn()
    expect(account.state).toMatchObject({ signedIn: true, sessionOnly: true })
    expect(existsSync(join(root, 'token.bin'))).toBe(false)
  })

  it('forgets a sign-in the site has ended, and signs out', async () => {
    await signIn()
    site.tokens.clear()
    await account.refresh(true)
    expect(account.state).toMatchObject({ signedIn: false, account: null })
    expect(existsSync(join(root, 'token.bin'))).toBe(false)

    await signIn()
    await account.signOut()
    expect(account.state.signedIn).toBe(false)
    expect(site.tokens.size).toBe(0)
  })

  it('asks the site at most every few minutes', async () => {
    site.calls = []
    await account.refresh()
    expect(site.calls).toEqual([])
    await account.refresh(true)
    expect(site.calls).toEqual(['GET /api/v1/features'])
  })
})

describe('publish.json', () => {
  const file = (): string => join(root, 'builds', 'citadel', 'publish.json')
  const none = { form: null, site: null, draft: null }

  it('is empty when missing or damaged, and keeps the readable parts of an older one', () => {
    expect(readRecord(root, 'citadel')).toEqual(none)
    writeFileSync(file(), '{"origin":')
    expect(readRecord(root, 'citadel')).toEqual(none)
    writeFileSync(file(), JSON.stringify({ origin: site.origin, form, site: { old: true } }))
    expect(readRecord(root, 'citadel')).toEqual({ ...none, form })
    // saved before the schematic was optional
    const older = { ...form, schematic: undefined }
    writeFileSync(file(), JSON.stringify({ origin: site.origin, form: older }))
    expect(readRecord(root, 'citadel').form).toEqual(form)
  })

  it('never hands out an address of another site', () => {
    const page = { id: '1', status: 'published', reviewReason: null, version: 'v4', at: '' }
    const write = (origin: string, url: string): void =>
      writeFileSync(file(), JSON.stringify({ origin, site: { ...page, url } }))
    write(site.origin, 'https://evil.example/builds/x')
    expect(readRecord(root, 'citadel').site?.url).toBeNull()
    write('https://other.site', 'https://other.site/builds/x')
    expect(readRecord(root, 'citadel').site).toBeNull()
  })
})

describe('publishing', () => {
  beforeEach(signIn)

  it('sends every format and the pictures, then waits for a moderator', async () => {
    publisher.start(input)
    expect(() => publisher.start(input)).toThrow('already being published')
    const run = await ended()
    const build = only()
    expect(build).toMatchObject({ status: 'pending', title: 'Desert Citadel', tags: ['desert'] })
    expect(build.files.map((f) => f.format)).toEqual(['litematic', 'schem', 'nbt'])
    expect(build.order).toEqual(input.images.map(pictureKey))
    expect(build.colors).toEqual({ stone: '#7f7f7f' })
    expect(site.uploads.get(`${build.id}/schem`)?.toString()).toBe('file schem')
    expect(run).toMatchObject({ update: false, stage: 'finish', result: { url: build.url } })
    expect([...new Set(runs.map((r) => r.stage))]).toEqual([
      'files',
      'upload',
      'pictures',
      'finish'
    ])

    const record = readRecord(root, 'citadel')
    expect(record).toMatchObject({
      draft: null,
      form,
      site: { id: build.id, version: 'v4', by: 'mason' }
    })
    expect(changed).toContain('citadel')
    // nothing about this PC leaves it
    expect(JSON.stringify([...site.builds.values()])).not.toContain('builds/citadel')
  })

  it('keeps the schematic on this PC when the form leaves it out', async () => {
    // files of an upload that began with it are in the draft
    site.fault = (call) => (call.includes('/images/') ? 'drop' : undefined)
    publisher.start(input)
    await ended('failed')
    expect(only().files).toHaveLength(3)

    site.fault = () => undefined
    site.calls = []
    exportFile.mockClear()
    runs = []
    publisher.start({ ...input, form: { ...form, schematic: false } })
    await ended()
    expect(only()).toMatchObject({ status: 'pending', files: [] })
    expect(only().order).toEqual(input.images.map(pictureKey))
    expect(exportFile).not.toHaveBeenCalled()
    expect(site.calls.filter((c) => c.includes('/files/'))).toEqual([])
    expect([...new Set(runs.map((r) => r.stage))]).toEqual(['pictures', 'finish'])
  })

  it('goes on where a lost connection stopped it, without sending anything twice', async () => {
    let pictures = 0
    site.fault = (call) => (call.includes('/images/') && pictures++ > 0 ? 'drop' : undefined)
    publisher.start(input)
    expect((await ended('failed')).problem).toEqual({ kind: 'offline' })
    expect(readRecord(root, 'citadel').draft).toBe(only().id)

    site.fault = () => undefined
    site.calls = []
    publisher.retry('citadel')
    await ended()
    expect(only().status).toBe('pending')
    expect(site.calls.filter((c) => c.startsWith('PUT'))).toHaveLength(1)
    expect(exportFile).toHaveBeenCalledTimes(3)
  })

  it('goes on with the draft after the app was closed', async () => {
    site.fault = (call) => (call.includes('/images/') ? 'drop' : undefined)
    publisher.start(input)
    await ended('failed')
    const { id } = only()
    site.fault = () => undefined
    publisher.start({ ...input, form: { ...form, title: 'New title' } })
    await ended()
    expect(only()).toMatchObject({ id, title: 'New title' })
  })

  it.each(['new', 'update'])(
    'knows a %s went through when only the last answer was lost',
    async (kind) => {
      if (kind === 'update') {
        publisher.start(input)
        await ended()
        only().status = 'published'
      }
      exportFile.mockImplementation(async (_, format) => bytes(`${kind} ${format}`))
      let lost = 0
      site.fault = (call) => (call.endsWith('/publish') && !lost++ ? 'drop-answer' : undefined)
      publisher.start(input)
      expect((await ended()).result?.status).toBe(kind === 'new' ? 'pending' : 'published')
      exportFile.mockImplementation(async (_, format) => bytes(`file ${format}`))
    }
  )

  it.each([
    ['new', 'retry'],
    ['new', 'start'],
    ['update', 'retry'],
    ['update', 'start']
  ])(
    'makes no second page when the site went away after a %s was sent in (%s)',
    async (kind, how) => {
      if (kind === 'update') {
        publisher.start(input)
        await ended()
      }
      const page = kind === 'update' ? only().id : undefined
      let sent = false
      site.fault = (call) => {
        if (sent) return 'drop'
        sent = call.endsWith('/publish')
        return sent ? 'drop-answer' : undefined
      }
      publisher.start(input)
      expect((await ended('failed')).problem).toEqual({ kind: 'offline' })
      const { id } = only()
      if (page) expect(id).toBe(page)

      site.fault = () => undefined
      site.calls = []
      if (how === 'retry') publisher.retry('citadel')
      else publisher.start(input)
      expect((await ended()).result?.id).toBe(id)
      expect(only().id).toBe(id)
      expect(readRecord(root, 'citadel')).toMatchObject({ site: { id }, draft: null })
      if (how === 'retry') expect(site.calls.filter((c) => c.includes('/files/'))).toEqual([])
    }
  )

  it('stops, deletes the draft and keeps the form', async () => {
    const gate = Promise.withResolvers<void>()
    exportFile.mockImplementationOnce(async (_a, _b, ...rest) => {
      const signal = rest[0 as never] as unknown as AbortSignal
      gate.resolve()
      await new Promise((_, stop) => signal.addEventListener('abort', () => stop(signal.reason)))
      return bytes('')
    })
    publisher.start(input)
    await gate.promise
    await publisher.stop('citadel')
    await ended('stopped')
    await vi.waitFor(() => expect(site.builds.size).toBe(0))
    expect(readRecord(root, 'citadel')).toMatchObject({ form, site: null, draft: null })
  })

  it.each([
    ['feature_disabled', { kind: 'paused' }],
    ['account_blocked', { kind: 'blocked' }],
    ['username_required', { kind: 'username' }],
    ['signed_out', { kind: 'signed-out' }],
    ['rate_limited', { kind: 'busy' }],
    ['invalid_field', { kind: 'other', message: 'The site says invalid_field' }]
  ])('explains %s', async (code, problem) => {
    site.fault = (call) => (call === 'POST /api/v1/builds' ? { status: 403, code } : undefined)
    publisher.start(input)
    expect((await ended('failed')).problem).toEqual(problem)
  })

  it('says how much space is missing, and when a file is too large', async () => {
    site.storageUsed = site.storageLimit - 5
    publisher.start(input)
    const needed = 'file litematic'.length + 'file schem'.length + 'file nbt'.length + 18
    expect((await ended('failed')).problem).toEqual({ kind: 'space', needed, left: 5 })

    site.storageUsed = 0
    const size = 10 * 1024 * 1024 + 1
    exportFile.mockResolvedValueOnce(new Uint8Array(size))
    publisher.start(input)
    const limit = size - 1
    expect((await ended('failed')).problem).toEqual({ kind: 'too-large', size, limit })
  })

  it('refuses a build for Minecraft 1.12', () => {
    expect(() => publisher.start({ ...input, minecraftVersion: '1.12.2' })).toThrow(
      '1.13 and newer'
    )
  })
})

describe('a published build', () => {
  beforeEach(async () => {
    await signIn()
    publisher.start(input)
    await ended()
    only().status = 'published'
    site.calls = []
  })

  it('keeps its address when updated, and replaces only what changed', async () => {
    const { id, url } = only()
    const images = [bytes('picture c'), input.images[0]]
    publisher.start({ ...input, version: 'builds/citadel/out/v5.litematic', images })
    const run = await ended()
    expect(run).toMatchObject({
      update: true,
      result: { id, url, status: 'published', version: 'v5' }
    })
    expect(only().order).toEqual(images.map(pictureKey))
    expect(only().images).toHaveLength(2)
    expect(site.calls.filter((c) => /^(PUT|DELETE) .*images/.test(c))).toHaveLength(2)
  })

  it('reads its status and takes over texts that were edited on the website', async () => {
    writeRecord(root, 'citadel', { form: { ...form, description: 'Edited in the app.' } })
    Object.assign(only(), { status: 'hidden', reviewReason: 'Spam', title: 'Edited on the site' })
    const info = await publisher.read('citadel', true)
    expect(info).toMatchObject({
      problem: null,
      site: { status: 'hidden', reviewReason: 'Spam' },
      form: { title: 'Edited on the site', description: 'Edited in the app.' }
    })
  })

  it.each([true, false])(
    'loses its schematic in an update without one, also when the answer is lost (%s)',
    async (lost) => {
      const { id } = only()
      let calls = 0
      site.fault = (call) =>
        lost && call.endsWith('/publish') && !calls++ ? 'drop-answer' : undefined
      publisher.start({ ...input, form: { ...form, schematic: false } })
      expect((await ended()).result).toMatchObject({ id, status: 'published' })
      expect(only().files).toEqual([])
      expect(readRecord(root, 'citadel').form?.schematic).toBe(false)
    }
  )

  it('can be published again when the website no longer has it', async () => {
    site.builds.clear()
    expect(await publisher.read('citadel', true)).toMatchObject({
      site: null,
      problem: { kind: 'gone' }
    })
    publisher.start(input)
    expect((await ended()).update).toBe(false)
    expect(only().status).toBe('pending')
  })

  it('is not forgotten when only the draft of its update is gone', async () => {
    const { id } = only()
    site.fault = (call) => {
      if (!call.includes('/files/')) return undefined
      for (const b of site.builds.values()) if (b.status === 'draft') site.builds.delete(b.id)
      return undefined
    }
    publisher.start(input)
    expect((await ended('failed')).problem?.kind).toBe('other')
    expect(readRecord(root, 'citadel')).toMatchObject({ draft: null, site: { id } })
  })

  it('is not forgotten when someone else is signed in', async () => {
    const { id } = only()
    site.username = 'visitor'
    await account.refresh(true)
    site.fault = (call) =>
      call.includes('/builds/') ? { status: 404, code: 'not_found' } : undefined
    const info = await publisher.read('citadel', true)
    expect(info.site?.id).toBe(id)
    expect(info.problem).toMatchObject({ message: expect.stringContaining('mason') })
    await expect(publisher.remove('citadel')).rejects.toThrow('mason')
  })

  it('is taken off the website', async () => {
    await publisher.remove('citadel')
    expect(site.builds.size).toBe(0)
    expect(readRecord(root, 'citadel')).toMatchObject({ site: null, form })
  })

  it('stays readable and removable while publishing is paused', async () => {
    site.publishing = false
    expect((await publisher.read('citadel', true)).problem).toBeNull()
    await publisher.remove('citadel')
    expect(site.builds.size).toBe(0)
  })

  it('asks to sign in first when signed out', async () => {
    await account.signOut()
    expect((await publisher.read('citadel', true)).problem).toEqual({ kind: 'signed-out' })
  })
})
