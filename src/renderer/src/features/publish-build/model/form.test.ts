import { describe, expect, it } from 'vitest'
import type { ProjectPicture, PublishForm, PublishInfo, PublishRun, SiteState } from '@shared/api'
import { errorsOf, firstPictures, picturesFor, problemOf, viewOf, withTypedTag } from './form'

const site: SiteState = {
  origin: 'https://site.test',
  reachable: true,
  features: {
    publishing: { enabled: true, beta: true },
    categories: [],
    styles: [],
    limits: { images: 10, imageBytes: 1, fileBytes: 1, tags: 10, title: 80, description: 4000 }
  },
  signedIn: true,
  account: { id: 'u', username: 'mason', approval: 'new', storageUsed: 0, storageLimit: 100 },
  sessionOnly: false,
  signIn: null
}
const form: PublishForm = {
  title: 'Keep',
  description: '',
  category: null,
  style: null,
  tags: [],
  madeWithAi: false,
  schematic: true,
  pictures: ['builds/keep/out/v1_3d/iso_se.png']
}
const page = {
  id: 'b',
  url: null,
  status: 'published',
  reviewReason: null,
  version: 'v1',
  at: '2026-12-01'
} as const
const info: PublishInfo = { form: null, site: null, problem: null }
const run = (over: Partial<PublishRun>): PublishRun => ({
  build: 'keep',
  displayName: 'Keep',
  version: 'builds/keep/out/v1.litematic',
  cover: '',
  schematic: true,
  update: false,
  state: 'failed',
  stage: 'files',
  done: 0,
  total: 0,
  started: 1,
  ...over
})
const at = (over: Partial<Parameters<typeof viewOf>[0]>): string =>
  viewOf({
    site,
    info,
    checking: false,
    run: undefined,
    editing: false,
    supported: true,
    ...over
  })

describe('the view', () => {
  it('asks to sign in only when there is nothing to show yet', () => {
    const out = { ...site, signedIn: false, account: null }
    expect(at({ site: out })).toBe('sign-in')
    expect(at({ site: out, info: { ...info, form } })).toBe('form')
    expect(at({ site: out, info: { ...info, site: page } })).toBe('published')
    expect(at({ site: { ...out, signIn: { status: 'waiting' } }, info: { ...info, form } })).toBe(
      'sign-in'
    )
  })
  it('shows the page the build has, until it is edited', () => {
    expect(at({ info: { ...info, site: page } })).toBe('published')
    expect(at({ info: { ...info, site: { ...page, status: 'pending' } } })).toBe('published')
    expect(at({ info: { ...info, site: page }, editing: true })).toBe('form')
    expect(at({ info: { ...info, site: { ...page, status: 'rejected' } } })).toBe('form')
    // it may have been approved in the meantime
    expect(at({ info: { ...info, site: { ...page, status: 'rejected' } }, checking: true })).toBe(
      'loading'
    )
    expect(at({ info: { ...info, problem: { kind: 'gone' } } })).toBe('gone')
  })
  it('follows an upload to its result', () => {
    expect(at({ run: run({ state: 'running' }), site: undefined })).toBe('upload')
    expect(at({ run: run({ state: 'done' }) })).toBe('done')
    expect(at({ run: run({ state: 'stopped' }), info: { ...info, site: page } })).toBe('form')
    expect(at({ run: run({ problem: { kind: 'offline' } }) })).toBe('failed')
    expect(at({ run: run({ problem: { kind: 'gone' } }) })).toBe('gone')
    expect(at({ run: run({ problem: { kind: 'space', needed: 2, left: 1 } }) })).toBe('form')
  })
  it('refuses a build that only has old Minecraft versions', () =>
    expect([at({ supported: false }), at({ supported: false, editing: true })]).toEqual([
      'too-old',
      'too-old'
    ]))
})

describe('the problem above the form', () => {
  const version = run({}).version
  const of = (
    r?: PublishRun,
    over: Partial<SiteState> = {},
    v = version,
    schematic = true
  ): string | undefined =>
    problemOf({ site: { ...site, ...over }, info, run: r, version: v, schematic })?.kind
  it('names what has to be fixed first', () => {
    expect(of()).toBeUndefined()
    expect(of(undefined, { reachable: false, signedIn: false })).toBe('offline')
    expect(of(undefined, { signedIn: false })).toBe('signed-out')
    expect(of(undefined, { account: { ...site.account!, username: null } })).toBe('username')
    expect(of(run({ problem: { kind: 'blocked' } }))).toBe('blocked')
    // signed in again since
    expect(of(run({ problem: { kind: 'signed-out' } }))).toBeUndefined()
  })
  it('goes away once there is space, or with another version', () => {
    const full = run({ problem: { kind: 'space', needed: 60, left: 10 } })
    expect(of(full, { account: { ...site.account!, storageUsed: 90 } })).toBe('space')
    expect(of(full, { account: { ...site.account!, storageUsed: 20 } })).toBeUndefined()
    const large = run({ problem: { kind: 'too-large', size: 2, limit: 1 } })
    expect(of(large)).toBe('too-large')
    expect(of(large, {}, 'builds/keep/out/v2.litematic')).toBeUndefined()
  })
  it('goes away when the schematic that caused it is left out', () => {
    const full = run({ problem: { kind: 'space', needed: 60, left: 10 } })
    const large = run({ problem: { kind: 'too-large', size: 2, limit: 1 } })
    const over = { account: { ...site.account!, storageUsed: 90 } }
    expect(of(large, {}, version, false)).toBeUndefined()
    expect(of(full, over, version, false)).toBeUndefined()
    // the pictures alone didn't fit either
    expect(of({ ...full, schematic: false }, over, version, false)).toBe('space')
  })
})

const picture = (path: string, kind: ProjectPicture['kind']): ProjectPicture => ({
  path: `builds/keep/out/${path}`,
  mtime: 1,
  kind
})

it('chooses the person’s own pictures first, else the best views', () => {
  const views = ['v1_3d/top.png', 'v1_3d/eye_s.png', 'v1_3d/iso_se.png'].map((p) =>
    picture(p, 'engine')
  )
  expect(firstPictures(views)).toEqual([views[2].path, views[1].path])
  const own = Array.from({ length: 7 }, (_, i) => picture(`v1_pictures/${i}.png`, 'studio'))
  expect(firstPictures([...own, ...views])).toEqual(own.slice(0, 5).map((p) => p.path))
})

it('takes the same pictures of another version, and forgets deleted ones', () => {
  const list = [picture('v2_3d/iso_se.png', 'engine'), picture('v2_pictures/front.png', 'studio')]
  expect(
    picturesFor(
      [
        'builds/keep/out/v1_3d/iso_se.png',
        'builds/keep/out/v1_3d/iso_sw.png',
        'builds/keep/out/v1_pictures/tower.png',
        'builds/keep/out/v2_pictures/deleted.png',
        'builds/keep/out/v2_pictures/front.png'
      ],
      'builds/keep/out/v2.litematic',
      list
    )
  ).toEqual([list[0].path, 'builds/keep/out/v1_pictures/tower.png', list[1].path])
})

it('checks the form when it is sent, and the tag text while it is typed', () => {
  const empty = { ...form, title: ' ', pictures: [] }
  expect(errorsOf(empty, 'w', false)).toEqual({})
  expect(errorsOf(empty, 'water#feature', false).tags).toMatch(/only have letters/)
  expect(errorsOf(empty, 'w', true)).toEqual({
    title: expect.any(String),
    pictures: expect.any(String),
    tags: 'Tags need 2 to 24 characters.'
  })
  expect(errorsOf(form, 'Palm  trees', true)).toEqual({})
  expect(withTypedTag(form, 'Palm  trees', 10).tags).toEqual(['palm trees'])
  expect(withTypedTag({ ...form, tags: ['palm trees'] }, 'palm trees', 10).tags).toHaveLength(1)
})
