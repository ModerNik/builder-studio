// A stand-in for the website, written from the API contract, for tests and for trying the app by hand
// (BS_SITE_URL). It keeps everything in memory and has no runtime imports from the app, so Node runs it as it is.
import { createHash, randomUUID } from 'crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'

type Status = 'draft' | 'pending' | 'published' | 'rejected' | 'hidden'
interface Fields {
  title: string
  description: string
  category: string | null
  style: string | null
  tags: string[]
  madeWithAi: boolean
  minecraftVersion: string
}
export interface FakeBuild extends Fields {
  id: string
  requestId: string
  replaces: string | null
  status: Status
  reviewReason: string | null
  url: string | null
  files: { format: string; size: number; sha256: string }[]
  images: { key: string; size: number }[]
  order: string[]
  colors: Record<string, string>
}

export interface FakeSite {
  origin: string
  /** Every call, as `METHOD /path`, in order. */
  calls: string[]
  builds: Map<string, FakeBuild>
  /** The files and pictures as they arrived, by `<build>/<format or key>`. */
  uploads: Map<string, Buffer>
  publishing: boolean
  blocked: boolean
  approval: 'none' | 'new'
  username: string
  storageUsed: number
  storageLimit: number
  tokens: Set<string>
  /** What the next question about the browser sign-in answers. */
  device: 'authorization_pending' | 'slow_down' | 'expired_token' | 'access_denied' | 'approved'
  signInAddress: (code: string) => string
  /**
   * Breaks a call: `drop` cuts the connection before the site does anything, `drop-answer` does the work and then
   * cuts it, and an object is sent as the answer.
   */
  fault: (
    call: string
  ) => 'drop' | 'drop-answer' | { status: number; code: string; after?: number } | undefined
  close: () => Promise<void>
}

const MB = 1024 * 1024
class Refusal extends Error {
  status: number
  code: string
  after?: number
  constructor(status: number, code: string, after?: number) {
    super(code)
    this.status = status
    this.code = code
    this.after = after
  }
}

export async function startFakeSite(port = 0): Promise<FakeSite> {
  const site: FakeSite = {
    origin: '',
    calls: [],
    builds: new Map(),
    uploads: new Map(),
    publishing: true,
    blocked: false,
    approval: 'new',
    username: 'mason',
    storageUsed: 214 * MB,
    storageLimit: 1024 * MB,
    tokens: new Set(),
    device: 'approved',
    signInAddress: (code) => `${site.origin}/device?user_code=${code}`,
    fault: () => undefined,
    close: () =>
      new Promise((done) => {
        server.close(() => done())
        server.closeAllConnections()
      })
  }

  const view = (b: FakeBuild): object => {
    const { images } = b
    return {
      ...b,
      requestId: undefined,
      order: undefined,
      colors: undefined,
      size: b.files.some((f) => f.format === 'schem') ? [16, 12, 16] : null,
      blockCount: null,
      images: images.map(({ key }) => ({
        key,
        url: `${site.origin}/media/${key}`,
        width: 1920,
        height: 1080
      })),
      updatedAt: new Date().toISOString()
    }
  }

  const answer = (method: string, path: string, req: IncomingMessage, body: Buffer): unknown => {
    const json = (): Record<string, never> => JSON.parse(body.toString() || '{}')
    if (path === '/api/v1/features')
      return {
        publishing: { enabled: site.publishing, beta: true },
        categories: ['House', 'Castle', 'City', 'Landmark'].map((label) => ({
          id: label.toLowerCase(),
          label
        })),
        styles: ['Medieval', 'Modern', 'Fantasy'].map((label) => ({
          id: label.toLowerCase(),
          label
        })),
        limits: {
          images: 10,
          imageBytes: 10 * MB,
          fileBytes: 10 * MB,
          tags: 10,
          title: 80,
          description: 4000
        }
      }
    if (path === '/api/auth/device/code')
      return {
        device_code: 'device',
        user_code: 'WXYZ2345',
        verification_uri: `${site.origin}/device`,
        verification_uri_complete: site.signInAddress('WXYZ2345'),
        interval: 1
      }
    if (path === '/api/auth/device/token') {
      if (site.device !== 'approved') throw new Refusal(400, site.device)
      const token = randomUUID()
      site.tokens.add(token)
      return { access_token: token }
    }

    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''
    if (!site.tokens.has(token)) throw new Refusal(401, 'signed_out')
    if (path === '/api/auth/sign-out') return void site.tokens.delete(token)
    if (path === '/api/v1/me')
      return {
        id: 'user',
        username: site.username,
        avatarUrl: null,
        approval: site.approval,
        storageUsed: site.storageUsed,
        storageLimit: site.storageLimit
      }
    if (path === '/api/v1/tags') return { tags: ['desert', 'market', 'temple'] }

    const [, id, part, name] = /^\/api\/v1\/builds(?:\/([^/]+)(?:\/([^/]+)(?:\/([^/]+))?)?)?$/.exec(
      path
    ) ?? [null]
    const reads = (method === 'GET' || method === 'DELETE') && !part
    if (!reads && !site.publishing) throw new Refusal(403, 'feature_disabled')
    if (!reads && site.blocked) throw new Refusal(403, 'account_blocked')

    if (method === 'POST' && !id) {
      const {
        requestId,
        replaces = null,
        ...fields
      } = json() as unknown as Fields & {
        requestId: string
        replaces?: string
      }
      const again = [...site.builds.values()].find((b) => b.requestId === requestId)
      if (again) return view(again)
      const original = replaces ? site.builds.get(replaces) : undefined
      if (replaces && !original) throw new Refusal(404, 'not_found')
      const build: FakeBuild = {
        ...fields,
        id: randomUUID(),
        requestId,
        replaces,
        status: 'draft',
        reviewReason: null,
        url: null,
        files: [],
        images: [...(original?.images ?? [])],
        order: [],
        colors: {}
      }
      site.builds.set(build.id, build)
      return view(build)
    }

    const build = site.builds.get(id ?? '')
    if (!build) throw new Refusal(404, 'not_found')
    if (method === 'GET' && !part) return view(build)
    if (method === 'DELETE' && !part) return void site.builds.delete(build.id)
    if (build.status !== 'draft') throw new Refusal(409, 'wrong_status')
    if (method === 'PATCH') return view(Object.assign(build, json()))
    if (method === 'PUT' && name) {
      if (site.storageUsed + body.length > site.storageLimit) throw new Refusal(429, 'storage_full')
      if (body.length > 10 * MB) throw new Refusal(413, 'too_large')
      site.uploads.set(`${build.id}/${name}`, body)
      if (part === 'files') {
        const sha256 = createHash('sha256').update(body).digest('hex')
        build.files = build.files.filter((f) => f.format !== name)
        build.files.push({ format: name, size: body.length, sha256 })
      } else if (!build.images.some((i) => i.key === name)) {
        if (build.images.length >= 20) throw new Refusal(400, 'invalid_field')
        build.images.push({ key: name, size: body.length })
      }
      return view(build)
    }
    if (method === 'DELETE' && part === 'images') {
      build.images = build.images.filter((i) => i.key !== name)
      return undefined
    }
    if (method === 'POST' && part === 'publish') {
      const {
        images,
        colors,
        schematic = true
      } = json() as unknown as {
        images: string[]
        colors: Record<string, string>
        schematic?: boolean
      }
      if (!schematic) build.files = []
      else if (!build.files.some((f) => f.format === 'schem'))
        throw new Refusal(400, 'missing_file')
      if (!images.length || images.some((key) => !build.images.some((i) => i.key === key)))
        throw new Refusal(400, 'missing_image')
      const original = build.replaces ? site.builds.get(build.replaces) : undefined
      const free = site.approval === 'none' || original?.status === 'published'
      const live: FakeBuild = {
        ...build,
        id: original?.id ?? build.id,
        replaces: null,
        status: free ? 'published' : 'pending',
        url: original?.url ?? `${site.origin}/builds/${slug(build.title)}`,
        order: images,
        colors
      }
      site.builds.delete(build.id)
      site.builds.set(live.id, live)
      return view(live)
    }
    throw new Refusal(404, 'not_found')
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('error', () => {})
    req.on('end', () => {
      const path = new URL(req.url ?? '/', 'http://site').pathname
      const call = `${req.method} ${path}`
      site.calls.push(call)
      const fault = site.fault(call)
      if (fault === 'drop') return void req.socket.destroy()
      const send = (status: number, body?: unknown, headers = {}): void => {
        if (fault === 'drop-answer') return void req.socket.destroy()
        const text = body === undefined ? '' : JSON.stringify(body)
        res.writeHead(text ? status : 204, { 'content-type': 'application/json', ...headers })
        res.end(text)
      }
      try {
        if (typeof fault === 'object') throw new Refusal(fault.status, fault.code, fault.after)
        send(200, answer(req.method ?? 'GET', path, req, Buffer.concat(chunks)))
      } catch (e) {
        if (!(e instanceof Refusal))
          return send(500, { error: { code: 'server', message: `${e}` } })
        const headers = e.after === undefined ? {} : { 'retry-after': String(e.after) }
        const { code, status } = e
        const oauth = path.startsWith('/api/auth/device/')
        send(status, { error: oauth ? code : { code, message: `The site says ${code}` } }, headers)
      }
    })
  })
  await new Promise<void>((ready) => server.listen(port, '127.0.0.1', ready))
  site.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return site
}

const slug = (title: string): string =>
  `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${randomUUID().slice(0, 4)}`
