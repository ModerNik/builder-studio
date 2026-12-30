import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Job, JobSpec, JobUpdate, Settings } from '@shared/api'

const engine = vi.hoisted(() => ({
  root: '',
  run: (() => {}) as (job: Job) => void,
  canceled: 0
}))
vi.mock('../engine/jobs', () => ({
  JobService: class {
    job!: Job
    constructor(private send: (u: JobUpdate) => void) {}
    list = (): Job[] => [this.job]
    run(spec: JobSpec): number {
      const staging = join(engine.root, 'ship')
      mkdirSync(join(staging, 'sub'), { recursive: true })
      this.job = { id: 1, spec, state: 'running', started: 0, staging, events: [], log: [] }
      setTimeout(() => {
        engine.run(this.job)
        if (this.job.state !== 'running') this.end()
      })
      return 1
    }
    cancel(): void {
      engine.canceled++
      this.job.state = 'canceled'
      this.end()
    }
    end(): void {
      this.send({ id: 1, kind: 'end', state: this.job.state, code: 0 })
    }
  }
}))

import { blockColors, exportVersion, pictureKey } from './files'

const settings = { workspace: 'unused' } as Settings
const version = 'builds/castle/out/v1.litematic'
const run = (signal = new AbortController().signal): Promise<Uint8Array> =>
  exportVersion('castle', version, 'schem', settings, signal)

beforeEach(() => {
  engine.root = mkdtempSync(join(tmpdir(), 'studio-publish-files-'))
  engine.canceled = 0
})
afterEach(() => rmSync(engine.root, { recursive: true, force: true }))

it('returns the exported file and leaves nothing behind', async () => {
  engine.run = (job) => {
    expect(job.spec).toMatchObject({ part: 'full', ship: true, version, format: 'schem' })
    const path = join(job.staging!, 'sub', 'v1.schem')
    writeFileSync(path, 'schem')
    job.events.push({ v: 1, event: 'copied', path })
    job.state = 'done'
  }
  expect(Buffer.from(await run()).toString()).toBe('schem')
  expect(existsSync(join(engine.root, 'ship'))).toBe(false)
})

it('says why an export failed, and never reads a file from another folder', async () => {
  engine.run = (job) => {
    job.log.push('Traceback', 'ValueError: too tall', '')
    job.state = 'failed'
  }
  await expect(run()).rejects.toThrow('couldn’t be exported: ValueError: too tall')
  engine.run = (job) => {
    writeFileSync(join(engine.root, 'secret'), 'x')
    job.events.push({ v: 1, event: 'copied', path: join(engine.root, 'secret') })
    job.state = 'done'
  }
  await expect(run()).rejects.toThrow('another folder')
  expect(existsSync(join(engine.root, 'ship'))).toBe(false)
})

it('ends the export when the upload is stopped', async () => {
  const abort = new AbortController()
  engine.run = () => abort.abort()
  await expect(run(abort.signal)).rejects.toThrow('abort')
  expect(engine.canceled).toBe(1)
  expect(existsSync(join(engine.root, 'ship'))).toBe(false)
})

it('names a picture by its content, as a UUID', () => {
  const key = pictureKey(Buffer.from('a'))
  expect(key).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-a[\da-f]{3}-[\da-f]{12}$/)
  expect(pictureKey(Buffer.from('a'))).toBe(key)
  expect(pictureKey(Buffer.from('b'))).not.toBe(key)
})

it('sends block colours as hex by item id', () => {
  const dir = join(engine.root, 'lib/mcb/data')
  mkdirSync(dir, { recursive: true })
  const colors = { 'minecraft:stone': [0.5, 0, 1], 'minecraft:oak_door': [0.02, 1.2, 0] }
  writeFileSync(join(dir, 'block_colors.json'), JSON.stringify({ version: 1, colors }))
  expect(blockColors(engine.root)).toEqual({ stone: '#8000ff', oak_door: '#05ff00' })
})
