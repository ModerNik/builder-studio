// Starts and shares OpenCode servers the way T3 Code does: `opencode serve` on loopback with a random password,
// or the server set in Settings. The chats on one server share its event stream.
import { execFile, spawn, type ChildProcess } from 'child_process'
import { randomBytes } from 'crypto'
import { mkdirSync } from 'fs'
import { createServer } from 'net'
import type { Settings } from '@shared/api'
import { pythonEnv } from '../app/settings'
import { killTree } from '../engine/kill-tree'
import { opencodeExecutable, opencodeOrigin } from './provider-config'
import type { OpenCodeApi } from './opencode-api'
import { OpenCodeV1 } from './opencode-v1'
import { OpenCodeV2 } from './opencode-v2'

const STARTUP_MS = 30_000
const REQUEST_MS = 30_000
const IDLE_MS = 5 * 60_000

export interface RawEvent {
  type: string
  properties?: Record<string, unknown> // OpenCode 1
  data?: Record<string, unknown> // OpenCode 2
}

export class OpenCodeError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message)
  }
}

function errorText(body: string): string {
  try {
    const e = JSON.parse(body)
    const text = e?.data?.message ?? e?.message ?? e?.error?.message
    if (typeof text === 'string' && text) return text
  } catch {
    // not JSON
  }
  return body.slice(0, 300)
}

/** The messages of a server-sent event stream that hold JSON. */
export async function* sseEvents(body: AsyncIterable<Uint8Array>): AsyncGenerator<RawEvent> {
  const decoder = new TextDecoder()
  let text = ''
  for await (const chunk of body) {
    const from = Math.max(0, text.length - 1)
    text += decoder.decode(chunk, { stream: true }).replace(/\r/g, '')
    let start = 0
    for (let at = text.indexOf('\n\n', from); at >= 0; at = text.indexOf('\n\n', start)) {
      const data = text
        .slice(start, at)
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n')
      start = at + 2
      if (data) yield JSON.parse(data)
    }
    text = text.slice(start)
  }
}

export class OpenCodeConnection {
  private ended = new AbortController()
  private listeners = new Set<(e: RawEvent) => void>()
  readonly closed = this.ended.signal

  constructor(
    private url: string,
    private headers: Record<string, string>
  ) {}

  /** ms: 0 for calls that answer only when the model is done. */
  async call<T>(method: string, path: string, body?: unknown, ms = REQUEST_MS): Promise<T> {
    const response = await fetch(this.url + path, {
      method,
      headers: { ...this.headers, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: ms ? AbortSignal.any([this.closed, AbortSignal.timeout(ms)]) : this.closed
    }).catch((e) => {
      if (this.closed.aborted) throw new OpenCodeError('The OpenCode server stopped.')
      if (e?.name === 'TimeoutError') throw new OpenCodeError('OpenCode took too long to answer.')
      throw e
    })
    const text = await response.text()
    if (!response.ok)
      throw new OpenCodeError(
        errorText(text) || `OpenCode answered with HTTP ${response.status}.`,
        response.status
      )
    return (text ? JSON.parse(text) : undefined) as T
  }

  on(listener: (e: RawEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Opens the event stream; the connection ends with it, because events missed in between are gone. */
  async listen(path: string): Promise<void> {
    const timer = setTimeout(() => this.end(), STARTUP_MS)
    await new Promise<void>((resolve, reject) => {
      const read = async (): Promise<void> => {
        const response = await fetch(this.url + path, {
          headers: { ...this.headers, accept: 'text/event-stream' },
          redirect: 'error',
          signal: this.closed
        })
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
        for await (const event of sseEvents(response.body)) {
          clearTimeout(timer) // the first one says the stream is live
          resolve()
          for (const listener of [...this.listeners])
            try {
              listener(event)
            } catch (e) {
              console.error(`OpenCode event ${event.type}: ${e}`)
            }
        }
      }
      const ended = (why: string): void => {
        clearTimeout(timer)
        this.end()
        reject(new OpenCodeError(`OpenCode's event stream ended: ${why}.`))
      }
      read().then(
        () => ended('the server closed it'),
        (e) => ended(e instanceof Error ? e.message : String(e))
      )
    })
  }

  end(): void {
    this.ended.abort()
  }
}

/** The version the server reports. A page or a proxy on that address does not count. */
async function probe(url: string, headers: Record<string, string>): Promise<string> {
  for (const path of ['/api/info', '/global/health']) {
    const response = await fetch(url + path, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    }).catch((e) => {
      throw new Error(
        `OpenCode is not reachable at ${url}. Start it with opencode serve, or check the server URL in Settings.`,
        { cause: e }
      )
    })
    if (response.status === 401)
      throw new Error(
        'The OpenCode server refused the password. Set the one it was started with in Settings.'
      )
    const json = /\bjson\b/.test(response.headers.get('content-type') ?? '')
    const info = response.ok && json ? await response.json().catch(() => null) : null
    if (typeof info?.version === 'string') return info.version
    await response.body?.cancel().catch(() => undefined)
  }
  throw new Error(`No OpenCode server answers at ${url}. Check the server URL in Settings.`)
}

const majorOf = (version: string): 1 | 2 => {
  const major = Number(/(\d+)\.\d+/.exec(version)?.[1])
  if (!major) throw new Error(`OpenCode reported an unknown version: ${version.slice(0, 80)}`)
  return major >= 2 ? 2 : 1
}

const installedVersion = (file: string, env: NodeJS.ProcessEnv): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(file, ['--version'], { env, windowsHide: true, timeout: 10_000 }, (error, stdout) => {
      if (error) reject(new Error(`OpenCode did not start (${file}): ${error.message}`))
      else resolve(stdout.trim())
    })
  })

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0))
    })
  })

/** Resolves with the address the server prints once it listens. */
function listening(child: ChildProcess, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = ''
    const fail = (why: string): void => {
      done()
      const tail = output.trim().split('\n').slice(-5).join('\n')
      reject(new Error(`OpenCode ${why}.${tail ? `\n${tail}` : ''}`))
    }
    const timer = setTimeout(() => fail('took too long to start'), STARTUP_MS)
    const aborted = (): void => fail('was stopped')
    const exited = (code: number | null): void => fail(`exited while starting (code ${code})`)
    const failed = (e: Error): void => fail(`did not start: ${e.message}`)
    const read = (chunk: Buffer): void => {
      output = (output + chunk).slice(-20_000)
      // OpenCode 1 prints a sentence, OpenCode 2 one line of JSON
      const url = /(?:listening on\s+|"url":\s*")(http:\/\/[^\s"]+)/i.exec(output)?.[1]
      if (!url) return
      done()
      resolve(url.replace(/\/$/, ''))
    }
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', aborted)
      child.off('exit', exited).off('error', failed)
      for (const stream of [child.stdout, child.stderr]) stream?.off('data', read).resume()
    }
    child.once('exit', exited).once('error', failed)
    child.stdout?.on('data', read)
    child.stderr?.on('data', read)
    signal.addEventListener('abort', aborted, { once: true })
  })
}

const basicAuth = (password: string): Record<string, string> => ({
  authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`
})

/** Connects to the server in Settings, or starts one that lives until `signal` aborts. */
async function openServer(
  s: Settings,
  home: string,
  password: (origin: string) => string | null,
  signal: AbortSignal
): Promise<OpenCodeApi> {
  let url: string
  let major: 1 | 2
  let headers: Record<string, string>
  let child: ChildProcess | undefined
  if (s.opencodeUrl) {
    url = opencodeOrigin(s.opencodeUrl)
    const secret = password(url)
    headers = secret ? basicAuth(secret) : {}
    major = majorOf(await probe(url, headers))
  } else {
    const file = opencodeExecutable(s)
    const env: NodeJS.ProcessEnv = { ...pythonEnv(s), MCB_EVENTS: '1' }
    delete env.OPENCODE_SERVER_USERNAME
    delete env.OPENCODE_SERVER_PASSWORD // OpenCode 2 has its own name for it
    major = majorOf(await installedVersion(file, env))
    const secret = randomBytes(32).toString('base64url')
    env[major === 2 ? 'OPENCODE_PASSWORD' : 'OPENCODE_SERVER_PASSWORD'] = secret
    headers = basicAuth(secret)
    mkdirSync(home, { recursive: true }) // its working folder
    signal.throwIfAborted()
    // shortcut: OpenCode 1 cannot tell that the app crashed and keeps running then, drop this with 1.x support
    const args =
      major === 2
        ? ['serve', '--stdio', '--port=0'] // exits when its stdin closes
        : ['serve', '--hostname=127.0.0.1', `--port=${await freePort()}`]
    const server = spawn(file, args, { cwd: home, env, windowsHide: true })
    child = server
    server.on('error', () => undefined)
    server.stdin.on('error', () => undefined)
    signal.addEventListener('abort', () => {
      server.stdin.end()
      if (major === 1) killTree(server)
      else setTimeout(() => killTree(server), 3000).unref()
    })
    url = await listening(server, signal)
  }
  if (major === 1) headers['x-opencode-directory'] = encodeURIComponent(s.workspace)
  const connection = new OpenCodeConnection(url, headers)
  const api = major === 1 ? new OpenCodeV1(connection) : new OpenCodeV2(connection, s.workspace)
  signal.addEventListener('abort', () => {
    if (child) connection.end()
    // the user's own server goes on without this app, so its tools leave it
    else
      void api
        .disconnectStudio()
        .catch(() => undefined)
        .finally(() => connection.end())
  })
  child?.once('exit', () => connection.end())
  await connection.listen(major === 1 ? '/event' : '/api/event')
  signal.throwIfAborted()
  return api
}

interface Shared {
  key: string
  workspace: string
  ready: Promise<OpenCodeApi>
  users: number
  stop: AbortController
  idle?: NodeJS.Timeout
}
export interface Lease {
  api: OpenCodeApi
  release(): void
}

export class OpenCodeHost {
  private servers = new Map<string, Shared>()

  constructor(
    private home: string,
    private password: (origin: string) => string | null,
    private open: typeof openServer = openServer
  ) {}

  /** A running server, started when needed; it stops a while after the last lease is released.
   *  turns: agents will work on it, so it needs the environment of the build's Minecraft version. */
  async use(s: Settings, turns: boolean): Promise<Lease> {
    const key = JSON.stringify([s.workspace, s.minecraftVersion])
    const server =
      this.servers.get(key) ??
      (turns ? undefined : [...this.servers.values()].find((x) => x.workspace === s.workspace)) ??
      this.start(key, s)
    server.users++
    clearTimeout(server.idle)
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      if (--server.users === 0) server.idle = setTimeout(() => this.drop(server), IDLE_MS).unref()
    }
    try {
      return { api: await server.ready, release }
    } catch (e) {
      release()
      throw e
    }
  }

  private start(key: string, s: Settings): Shared {
    const stop = new AbortController()
    const ready = this.open(s, this.home, this.password, stop.signal)
    const server: Shared = { key, workspace: s.workspace, ready, users: 0, stop }
    this.servers.set(key, server)
    const drop = (): void => this.drop(server)
    ready.then((api) => {
      if (api.closed.aborted) drop()
      else api.closed.addEventListener('abort', drop)
    }, drop)
    return server
  }

  private drop(server: Shared): void {
    clearTimeout(server.idle)
    if (this.servers.get(server.key) === server) this.servers.delete(server.key)
    server.stop.abort()
  }

  dispose(): void {
    for (const server of [...this.servers.values()]) this.drop(server)
  }
}
