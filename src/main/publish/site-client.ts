// Calls to the website, from the main process only. The website's repository owns the contract (docs/06-api.md there).
import { setTimeout as sleep } from 'timers/promises'
import { z } from 'zod'
import {
  SiteAccountSchema,
  SiteBuildStatusSchema,
  SiteFeaturesSchema,
  type SiteAccount,
  type SiteFeatures
} from '@shared/api'
import type { ExportFormat } from '@shared/minecraft'

const CLIENT_ID = 'builder-studio-app'
const PAUSES_MS = [1000, 3000, 9000]
const LONGEST_PAUSE_MS = 60_000
const ANSWER_MS = 30_000
const UPLOAD_MS = 5 * 60_000

/** `code` is the contract's error code, or `offline` when the site gave no usable answer. */
export class SiteError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryAfter?: number // ms
  ) {
    super(message)
  }
}

/** Worth asking again: it says nothing about the request itself. */
export const isPassing = (e: SiteError): boolean =>
  ['offline', 'server_error', 'rate_limited'].includes(e.code)

const DeviceCodeSchema = z.object({
  device_code: z.string(),
  user_code: z.string(),
  verification_uri: z.string(),
  verification_uri_complete: z.string().optional(),
  interval: z.number().positive().catch(5),
  expires_in: z.number().positive().catch(600)
})
export type DeviceCode = z.infer<typeof DeviceCodeSchema>

const SiteBuildSchema = z.object({
  id: z.string().min(1),
  replaces: z.string().nullish(),
  status: SiteBuildStatusSchema.catch('pending'),
  reviewReason: z.string().nullable().catch(null),
  url: z.string().nullable(),
  title: z.string(),
  description: z.string(),
  category: z.string().nullable(),
  style: z.string().nullable(),
  tags: z.array(z.string()),
  madeWithAi: z.boolean(),
  files: z.array(z.object({ format: z.string(), sha256: z.string() })),
  images: z.array(z.object({ key: z.string() }))
})
export type SiteBuild = z.infer<typeof SiteBuildSchema>

export interface BuildFields {
  title: string
  description: string
  category: string | null
  style: string | null
  tags: string[]
  madeWithAi: boolean
  minecraftVersion: string
}

// the API's errors, and the sign-in's, which follow the OAuth standard
const ErrorSchema = z.union([
  z
    .object({ error: z.object({ code: z.string(), message: z.string() }) })
    .transform(({ error }) => error),
  z
    .object({ error: z.string(), error_description: z.string().optional() })
    .transform((e) => ({ code: e.error, message: e.error_description ?? e.error }))
])

interface Call {
  json?: unknown
  bytes?: Uint8Array<ArrayBuffer>
  type?: string
  signal?: AbortSignal
  retry?: boolean
}

function retryAfter(res: Response): number | undefined {
  const value = res.headers.get('retry-after')
  if (!value) return undefined
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined
}

export interface SiteClientDeps {
  origin: string
  fetch: (url: string, init: RequestInit) => Promise<Response>
  token: () => string | null
  /** The site no longer accepts the token that was sent. */
  signedOut?: (token: string) => void
  wait?: (ms: number, signal?: AbortSignal) => Promise<unknown>
}

export class SiteClient {
  constructor(private deps: SiteClientDeps) {}

  async features(): Promise<SiteFeatures> {
    return this.call(SiteFeaturesSchema, 'GET', '/api/v1/features')
  }
  async me(): Promise<SiteAccount> {
    return this.call(SiteAccountSchema, 'GET', '/api/v1/me')
  }
  async tags(query: string): Promise<string[]> {
    const path = `/api/v1/tags?q=${encodeURIComponent(query)}`
    return (await this.call(z.object({ tags: z.array(z.string()) }), 'GET', path)).tags
  }

  async deviceCode(signal: AbortSignal): Promise<DeviceCode> {
    const json = { client_id: CLIENT_ID }
    return this.call(DeviceCodeSchema, 'POST', '/api/auth/device/code', { json, signal })
  }
  async deviceToken(deviceCode: string, signal: AbortSignal): Promise<string> {
    const json = {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: deviceCode,
      client_id: CLIENT_ID
    }
    const answer = z.object({ access_token: z.string().min(1) })
    const path = '/api/auth/device/token'
    return (await this.call(answer, 'POST', path, { json, signal })).access_token
  }
  async signOut(): Promise<void> {
    await this.send('POST', '/api/auth/sign-out', { json: {} })
  }

  async build(id: string, options: Call = {}): Promise<SiteBuild> {
    return this.call(SiteBuildSchema, 'GET', this.path(id), options)
  }
  /** The same `requestId` returns the same build, also after it was sent in, so this can be repeated. */
  async create(
    fields: BuildFields & { requestId: string; replaces?: string },
    signal: AbortSignal
  ): Promise<SiteBuild> {
    const options = { json: fields, signal, retry: true }
    return this.call(SiteBuildSchema, 'POST', '/api/v1/builds', options)
  }
  async change(id: string, fields: BuildFields, signal: AbortSignal): Promise<SiteBuild> {
    const options = { json: fields, signal, retry: true }
    return this.call(SiteBuildSchema, 'PATCH', this.path(id), options)
  }
  async putFile(
    id: string,
    format: ExportFormat,
    bytes: Uint8Array<ArrayBuffer>,
    signal: AbortSignal
  ): Promise<void> {
    const options = { bytes, type: 'application/octet-stream', signal, retry: true }
    await this.send('PUT', `${this.path(id)}/files/${format}`, options)
  }
  async putImage(
    id: string,
    key: string,
    bytes: Uint8Array<ArrayBuffer>,
    signal: AbortSignal
  ): Promise<void> {
    const options = { bytes, type: 'image/webp', signal, retry: true }
    await this.send('PUT', `${this.path(id)}/images/${key}`, options)
  }
  async deleteImage(id: string, key: string, signal: AbortSignal): Promise<void> {
    const path = `${this.path(id)}/images/${encodeURIComponent(key)}`
    await this.send('DELETE', path, { signal, retry: true })
  }
  async publish(
    id: string,
    images: string[],
    colors: Record<string, string>,
    schematic: boolean,
    signal: AbortSignal
  ): Promise<SiteBuild> {
    const options = { json: { images, colors, schematic }, signal, retry: true }
    return this.call(SiteBuildSchema, 'POST', `${this.path(id)}/publish`, options)
  }
  async remove(id: string): Promise<void> {
    await this.send('DELETE', this.path(id))
  }

  private path(id: string): string {
    return `/api/v1/builds/${encodeURIComponent(id)}`
  }

  private async call<S extends z.ZodType>(
    schema: S,
    method: string,
    path: string,
    options?: Call
  ): Promise<z.output<S>> {
    const answer = schema.safeParse(await this.send(method, path, options))
    if (!answer.success)
      throw new SiteError('bad_answer', 'The site sent an answer this version doesn’t understand.')
    return answer.data
  }

  private async send(method: string, path: string, options: Call = {}): Promise<unknown> {
    const { signal, retry } = options
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.once(method, path, options)
      } catch (e) {
        signal?.throwIfAborted()
        if (!retry || !(e instanceof SiteError) || attempt >= PAUSES_MS.length) throw e
        if (!isPassing(e)) throw e
        const pause = Math.max(PAUSES_MS[attempt], e.retryAfter ?? 0)
        if (pause > LONGEST_PAUSE_MS) throw e
        await (this.deps.wait ?? pauseFor)(pause, signal)
        signal?.throwIfAborted()
      }
    }
  }

  private async once(method: string, path: string, call: Call): Promise<unknown> {
    const { json, bytes, type, signal } = call
    const token = this.deps.token()
    const timeout = AbortSignal.timeout(bytes ? UPLOAD_MS : ANSWER_MS)
    let res: Response
    let text: string
    try {
      res = await this.deps.fetch(this.deps.origin + path, {
        method,
        headers: {
          accept: 'application/json',
          ...(token && { authorization: `Bearer ${token}` }),
          ...(bytes
            ? { 'content-type': type! }
            : json
              ? { 'content-type': 'application/json' }
              : {})
        },
        body: bytes ?? (json ? JSON.stringify(json) : undefined),
        credentials: 'omit',
        redirect: 'error', // the token must never follow a redirect to another site
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      })
      text = await res.text()
    } catch (e) {
      signal?.throwIfAborted()
      throw new SiteError('offline', `The site can’t be reached: ${(e as Error).message}`)
    }
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch {
      body = undefined
    }
    if (res.ok) return body
    if (res.status >= 500)
      // only a 500 comes from the site itself; the others mean that nothing answers behind the address
      throw new SiteError(
        res.status === 500 ? 'server_error' : 'offline',
        `The site answered with error ${res.status}.`,
        retryAfter(res)
      )
    const error = ErrorSchema.safeParse(body)
    const code = error.success ? error.data.code : res.status === 401 ? 'signed_out' : 'unexpected'
    if (code === 'signed_out' && token) this.deps.signedOut?.(token)
    throw new SiteError(
      code,
      error.success ? error.data.message : `The site answered with error ${res.status}.`,
      retryAfter(res)
    )
  }
}

const pauseFor = (ms: number, signal?: AbortSignal): Promise<unknown> =>
  sleep(ms, undefined, { signal }).catch(() => {})
