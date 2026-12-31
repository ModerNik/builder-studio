import { afterEach, expect, it, vi } from 'vitest'
import { SettingsSchema, type Settings } from '@shared/api'
import type { OpenCodeApi } from './opencode-api'
import { OpenCodeHost, sseEvents, type RawEvent } from './opencode-server'

vi.mock('../app/settings', () => ({ pythonEnv: () => ({}) }))
afterEach(() => {
  vi.useRealTimers()
})

it('reads events however the network cuts them', async () => {
  const bytes = new TextEncoder().encode(
    ': hello\r\n\r\nid: 1\r\ndata: {"type":"ü"}\r\n\r\ndata: {"type":\ndata: "two"}\n\n'
  )
  for (const size of [1, 7, bytes.length]) {
    async function* chunks(): AsyncGenerator<Uint8Array> {
      for (let i = 0; i < bytes.length; i += size) yield bytes.slice(i, i + size)
    }
    const types: string[] = []
    for await (const e of sseEvents(chunks()) as AsyncIterable<RawEvent>) types.push(e.type)
    expect(types).toEqual(['ü', 'two'])
  }
})

const settings = (minecraftVersion: string, workspace = 'ws'): Settings =>
  SettingsSchema.parse({ workspace, minecraftVersion })
function setup(): { host: OpenCodeHost; opened: { closed: AbortController; stop: AbortSignal }[] } {
  const opened: { closed: AbortController; stop: AbortSignal }[] = []
  const host = new OpenCodeHost(
    'home',
    () => null,
    async (_s, _home, _password, stop) => {
      const closed = new AbortController()
      opened.push({ closed, stop })
      return { closed: closed.signal } as OpenCodeApi
    }
  )
  return { host, opened }
}

it('shares a server between chats and stops it when unused for a while', async () => {
  vi.useFakeTimers()
  const { host, opened } = setup()
  const [a, b] = await Promise.all([
    host.use(settings('26.3'), true),
    host.use(settings('26.3'), true)
  ])
  expect(a.api).toBe(b.api)
  // agents need the environment of their Minecraft version, a list of models does not
  const other = await host.use(settings('26.2'), true)
  const list = await host.use(settings('26.1'), false)
  expect(opened).toHaveLength(2)
  await host.use(settings('26.3', 'elsewhere'), false)
  expect(opened).toHaveLength(3)
  list.release()
  other.release()

  a.release()
  a.release() // counts once
  await vi.advanceTimersByTimeAsync(3600_000)
  expect(opened.map((s) => s.stop.aborted)).toEqual([false, true, false])
  b.release()
  await vi.advanceTimersByTimeAsync(60_000)
  const again = await host.use(settings('26.3'), true)
  await vi.advanceTimersByTimeAsync(3600_000)
  expect(again.api).toBe(b.api)
  again.release()
  await vi.advanceTimersByTimeAsync(3600_000)
  expect(opened[0].stop.aborted).toBe(true)
  host.dispose()
  expect(opened[2].stop.aborted).toBe(true)
})

it('starts a new server after one that failed or went away', async () => {
  const { host, opened } = setup()
  const { api } = await host.use(settings('26.3'), true)
  opened[0].closed.abort()
  expect((await host.use(settings('26.3'), true)).api).not.toBe(api)

  let tries = 0
  const broken = new OpenCodeHost(
    'home',
    () => null,
    async () => {
      throw new Error(`try ${++tries}`)
    }
  )
  await expect(broken.use(settings('26.3'), true)).rejects.toThrow('try 1')
  await expect(broken.use(settings('26.3'), true)).rejects.toThrow('try 2')
})
