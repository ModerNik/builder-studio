import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { listPictures, savePicture } from './pictures'

const version = 'builds/castle/out/v1.litematic'
const out = 'builds/castle/out'
let repo: string
const put = (path: string, seconds = 1): void => {
  mkdirSync(join(repo, path, '..'), { recursive: true })
  writeFileSync(join(repo, path), 'png')
  utimesSync(join(repo, path), seconds, seconds)
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'studio-pictures-'))
  put(version)
})
afterEach(() => rmSync(repo, { recursive: true, force: true }))

it('lists the pictures of one version: saved ones first, without sheets and other files', async () => {
  expect(await listPictures(repo, version)).toEqual([])
  put(`${out}/v1_pictures/old.png`, 10)
  put(`${out}/v1_pictures/new.webp`, 20)
  put(`${out}/v1_pictures/notes.txt`, 30)
  put(`${out}/v1_3d/iso_se.png`, 40)
  put(`${out}/v1_3d/sheet.png`, 50)
  put(`${out}/v1_3d/preview.png`, 15)
  put(`${out}/v2_pictures/other.png`, 60)
  put('builds/castle/refs/photo.png', 70)
  expect((await listPictures(repo, version)).map((p) => `${p.kind} ${p.path}`)).toEqual([
    `studio ${out}/v1_pictures/new.webp`,
    `studio ${out}/v1_3d/preview.png`,
    `studio ${out}/v1_pictures/old.png`,
    `engine ${out}/v1_3d/iso_se.png`
  ])
})

it('saves a picture under a clean name and never overwrites one', async () => {
  const save = (name: string, text: string): Promise<string> =>
    savePicture(repo, version, name, 'jpeg', Buffer.from(text))
  expect(await save('../golden hour', 'a')).toBe(`${out}/v1_pictures/_golden_hour.jpg`)
  expect(await save('../golden hour', 'b')).toBe(`${out}/v1_pictures/_golden_hour-2.jpg`)
  expect(readFileSync(join(repo, out, 'v1_pictures/_golden_hour.jpg'), 'utf8')).toBe('a')
  await expect(
    savePicture(repo, `${out}/v9.litematic`, 'x', 'png', Buffer.from('a'))
  ).rejects.toThrow('no longer exists')
})
