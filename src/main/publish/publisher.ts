import { createHash, randomUUID } from 'crypto'
import { posix } from 'path'
import type {
  PublishForm,
  PublishInfo,
  PublishProblem,
  PublishRun,
  PublishStage,
  SiteState
} from '@shared/api'
import { supportedExportFormats, type ExportFormat } from '@shared/minecraft'
import { pictureKey } from './files'
import { readRecord, siteAddress, textsOf, withSiteEdits, writeRecord, type Texts } from './record'
import { SiteError, type BuildFields, type SiteBuild, type SiteClient } from './site-client'

type Bytes = Uint8Array<ArrayBuffer>

export interface PublishInput {
  build: string
  displayName: string
  version: string // path of the .litematic
  minecraftVersion: string
  form: PublishForm
  images: Bytes[] // the form's pictures as WebP, in the same order
}

export interface PublisherDeps {
  workspace: () => string
  client: SiteClient
  site: () => SiteState
  refreshSite: () => Promise<unknown>
  export: (input: PublishInput, format: ExportFormat, signal: AbortSignal) => Promise<Bytes>
  colors: () => Record<string, string>
  emit: (run: PublishRun) => void
  /** The build's page on the website changed. */
  changed: (build: string) => void
}

interface Upload {
  run: PublishRun
  input: PublishInput
  workspace: string
  requestId: string
  files: Map<ExportFormat, Bytes>
  abort: AbortController
  settled: Promise<void>
}

type Landed = NonNullable<PublishRun['result']>

class Problem extends Error {
  constructor(readonly problem: PublishProblem) {
    super(problem.kind)
  }
}

export class Publisher {
  private uploads = new Map<string, Upload>()

  constructor(private deps: PublisherDeps) {}

  runs(): PublishRun[] {
    const workspace = this.deps.workspace()
    return [...this.uploads.values()]
      .filter((u) => u.workspace === workspace)
      .map((u) => ({ ...u.run }))
  }

  busy(build?: string): boolean {
    return this.runs().some((r) => r.state === 'running' && (!build || r.build === build))
  }

  start(input: PublishInput): void {
    if (this.busy(input.build)) throw new Error('This build is already being published.')
    if (supportedExportFormats(input.minecraftVersion).includes('schematic'))
      throw new Error('The site only accepts builds for Minecraft 1.13 and newer.')
    const workspace = this.deps.workspace()
    writeRecord(workspace, input.build, { form: input.form })
    this.launch({
      run: {
        build: input.build,
        displayName: input.displayName,
        version: input.version,
        cover: input.form.pictures[0],
        schematic: input.form.schematic,
        update: !!readRecord(workspace, input.build).site,
        state: 'running',
        stage: firstStage(input.form),
        done: 0,
        total: 0,
        started: Date.now()
      },
      input,
      workspace,
      requestId: randomUUID(),
      files: new Map(),
      abort: new AbortController(),
      settled: Promise.resolve()
    })
  }

  /** Goes on with what is missing: the exported files are kept, and the site says what it already has. */
  retry(build: string): void {
    const upload = this.uploads.get(build)
    if (upload?.run.state !== 'failed' || upload.workspace !== this.deps.workspace()) return
    const fresh = {
      state: 'running',
      stage: firstStage(upload.input.form),
      done: 0,
      total: 0,
      started: Date.now()
    } as const
    const run = { ...upload.run, ...fresh, problem: undefined, ended: undefined }
    this.launch({ ...upload, run, abort: new AbortController() })
  }

  /** Stops an upload and deletes its draft. The last step can't be stopped: the site may already have done it. */
  async stop(build: string): Promise<void> {
    const upload = this.uploads.get(build)
    if (upload?.run.state !== 'running' || upload.run.stage === 'finish') return
    upload.abort.abort()
    await upload.settled
  }

  dispose(): void {
    // the drafts stay on the site, so the next upload of the build goes on from there
    for (const u of this.uploads.values()) u.abort.abort('quit')
  }

  /** `refresh` also asks the website how the published build is doing. */
  async read(build: string, refresh: boolean): Promise<PublishInfo> {
    const workspace = this.deps.workspace()
    const { form, site } = readRecord(workspace, build)
    if (!refresh || !site || this.busy(build)) return { form, site, problem: null }
    let answer: SiteBuild
    try {
      if (!this.deps.site().signedIn) throw new Problem({ kind: 'signed-out' })
      answer = await this.deps.client.build(site.id)
    } catch (e) {
      const problem = this.problemOf(e, workspace, build)
      return { ...readRecord(workspace, build), problem }
    }
    const now = readRecord(workspace, build)
    // an upload may have started or finished while the site answered
    if (now.site?.id === site.id && now.site.at === site.at && !this.busy(build)) {
      const sent = textsFrom(answer)
      writeRecord(workspace, build, {
        form: now.form && site.sent ? withSiteEdits(now.form, site.sent, sent) : now.form,
        site: { ...site, ...stateFrom(answer), sent }
      })
      if (siteAddress(answer.url) !== site.url) this.deps.changed(build)
    }
    return { ...readRecord(workspace, build), problem: null }
  }

  /** Takes the build's page off the website. */
  async remove(build: string): Promise<void> {
    if (this.busy(build)) throw new Error('Wait for the upload to finish, or stop it first.')
    const workspace = this.deps.workspace()
    const { site } = readRecord(workspace, build)
    if (!site) return
    try {
      await this.deps.client.remove(site.id)
    } catch (e) {
      const problem = this.problemOf(e, workspace, build)
      // already gone is what was asked for
      if (problem.kind !== 'gone')
        throw new Error(problem.kind === 'other' ? problem.message : messageOf(e), { cause: e })
    }
    writeRecord(workspace, build, { site: null, draft: null })
    this.uploads.delete(build)
    this.deps.changed(build)
    void this.deps.refreshSite()
  }

  private launch(upload: Upload): void {
    this.uploads.set(upload.run.build, upload)
    this.emit(upload)
    upload.settled = this.execute(upload)
  }

  private async execute(upload: Upload): Promise<void> {
    const { run, input, workspace, abort } = upload
    try {
      run.result = await this.upload(upload)
      run.state = 'done'
      void this.deps.refreshSite() // the space used changed
    } catch (e) {
      if (abort.signal.reason === 'quit') return
      if (abort.signal.aborted) {
        this.dropDraft(workspace, input.build)
        run.state = 'stopped'
      } else {
        // asks the site, so the upload counts as running until the reason is known
        run.problem = await this.explain(e, upload)
        run.state = 'failed'
      }
    }
    run.ended = Date.now()
    this.emit(upload)
  }

  private async upload(upload: Upload): Promise<Landed> {
    const { client } = this.deps
    const { input, workspace, files } = upload
    const { signal } = upload.abort
    const formats = input.form.schematic ? supportedExportFormats(input.minecraftVersion) : []
    this.stage(upload, firstStage(input.form), formats.length || input.images.length)
    const draft = await this.openDraft(upload)
    if (draft.status !== 'draft') return this.landed(upload, draft)

    const { limits } = this.deps.site().features ?? {}
    for (const format of formats) {
      const data = files.get(format) ?? (await this.deps.export(input, format, signal))
      files.set(format, data)
      if (limits && data.length > limits.fileBytes)
        throw new Problem({ kind: 'too-large', size: data.length, limit: limits.fileBytes })
      this.step(upload)
    }

    if (formats.length) this.stage(upload, 'upload', formats.length)
    for (const format of formats) {
      const data = files.get(format)!
      const there = draft.files.find((f) => f.format === format)
      if (there?.sha256.toLowerCase() !== sha256(data))
        await client.putFile(draft.id, format, data, signal)
      this.step(upload)
    }

    const pictures = input.images.map((data) => ({ key: pictureKey(data), data }))
    const keys = [...new Set(pictures.map((p) => p.key))]
    const there = new Set(draft.images.map((i) => i.key))
    this.stage(upload, 'pictures', pictures.length)
    // first, so the site's limit on pictures counts only the chosen ones
    for (const key of there)
      if (!keys.includes(key)) await client.deleteImage(draft.id, key, signal)
    await inPairs(pictures, async ({ key, data }) => {
      if (!there.has(key)) await client.putImage(draft.id, key, data, signal)
      this.step(upload)
    })

    signal.throwIfAborted()
    this.stage(upload, 'finish', 0)
    const { site } = readRecord(workspace, input.build)
    const answer = await this.finish(draft.id, site?.id ?? draft.id, keys, files, signal)
    return this.landed(upload, answer)
  }

  /** The site has the build: from now on that is the build's page. */
  private landed({ run, input, workspace }: Upload, answer: SiteBuild): Landed {
    const site = {
      id: answer.id,
      version: posix.basename(run.version, '.litematic'),
      at: new Date().toISOString(),
      by: this.deps.site().account?.username ?? readRecord(workspace, input.build).site?.by ?? null,
      sent: textsFrom(answer),
      ...stateFrom(answer)
    }
    writeRecord(workspace, input.build, { site, draft: null })
    this.deps.changed(input.build)
    return { id: site.id, ...stateFrom(answer), version: site.version, at: site.at }
  }

  /** Continues the draft an earlier upload left behind, or makes a new one. The answer is no longer a draft when
   *  this upload was already sent in and only the site's answer got lost. */
  private async openDraft(upload: Upload): Promise<SiteBuild> {
    const { input, workspace, requestId, abort } = upload
    const { client } = this.deps
    const { signal } = abort
    const { draft, site: known } = readRecord(workspace, input.build)
    let site = known && { id: known.id }
    const fields: BuildFields = {
      ...textsOf(input.form),
      title: input.form.title.trim(),
      description: input.form.description.trim(),
      minecraftVersion: input.minecraftVersion
    }
    if (draft) {
      try {
        const left = await client.build(draft, { signal, retry: true })
        if (left.status === 'draft' && (left.replaces ?? null) === (site?.id ?? null))
          return await client.change(draft, fields, signal)
        if (left.status !== 'draft' && !site) site = this.landed(upload, left)
      } catch (e) {
        if (!(e instanceof SiteError) || !['not_found', 'wrong_status'].includes(e.code)) throw e
      }
    }
    const made = await client.create(
      { requestId, ...fields, ...(site && { replaces: site.id }) },
      signal
    )
    writeRecord(workspace, input.build, { draft: made.id })
    return made
  }

  /** The last step. When its answer got lost and the repeat is refused, the site is asked whether it was done. */
  private async finish(
    draft: string,
    build: string,
    images: string[],
    files: Map<ExportFormat, Bytes>,
    signal: AbortSignal
  ): Promise<SiteBuild> {
    const { client, colors } = this.deps
    try {
      return await client.publish(draft, images, colors(), files.size > 0, signal)
    } catch (e) {
      if (!(e instanceof SiteError) || !['not_found', 'wrong_status'].includes(e.code)) throw e
      const now = await client.build(build, { signal, retry: true })
      const sent = files.size
        ? [...files].every(([format, data]) =>
            now.files.some((f) => f.format === format && f.sha256.toLowerCase() === sha256(data))
          )
        : !now.files.length && images.every((key) => now.images.some((i) => i.key === key))
      if (now.status === 'draft' || !sent) throw e
      return now
    }
  }

  private dropDraft(workspace: string, build: string): void {
    const { draft } = readRecord(workspace, build)
    if (!draft) return
    writeRecord(workspace, build, { draft: null })
    // when the site can't be reached it deletes the draft itself after 7 days
    void this.deps.client.remove(draft).catch(() => {})
  }

  private async explain(e: unknown, { input, workspace, files }: Upload): Promise<PublishProblem> {
    if (e instanceof SiteError && e.code === 'storage_full') {
      await this.deps.refreshSite()
      const { account } = this.deps.site()
      const needed = [...files.values(), ...input.images].reduce((sum, b) => sum + b.length, 0)
      const left = account ? Math.max(0, account.storageLimit - account.storageUsed) : 0
      return { kind: 'space', needed, left }
    }
    if (e instanceof SiteError && e.code === 'not_found') {
      // the draft is gone; only the published build itself can say that it is gone too
      writeRecord(workspace, input.build, { draft: null })
      const { site } = readRecord(workspace, input.build)
      try {
        if (site) await this.deps.client.build(site.id)
      } catch (gone) {
        return this.problemOf(gone, workspace, input.build)
      }
      return { kind: 'other', message: 'The site no longer has this upload. Try again.' }
    }
    return this.problemOf(e, workspace, input.build)
  }

  /** What went wrong in a call about the published build. A page that is gone is forgotten, so the build can be
   *  published as a new one. */
  private problemOf(e: unknown, workspace: string, build: string): PublishProblem {
    if (e instanceof Problem) return e.problem
    if (!(e instanceof SiteError)) return { kind: 'other', message: messageOf(e) }
    if (e.code === 'not_found') {
      const { site } = readRecord(workspace, build)
      const username = this.deps.site().account?.username
      // the site says "not found" for someone else's build too
      if (site?.by && username && site.by !== username)
        return {
          kind: 'other',
          message: `${site.by} published this build. Sign in with that account to change it.`
        }
      writeRecord(workspace, build, { site: null, draft: null })
      this.deps.changed(build)
      return { kind: 'gone' }
    }
    const kind = PROBLEMS[e.code]
    return kind ? { kind } : { kind: 'other', message: e.message }
  }

  private stage(upload: Upload, stage: PublishStage, total: number): void {
    Object.assign(upload.run, { stage, total, done: 0 })
    this.emit(upload)
  }
  private step(upload: Upload): void {
    upload.run.done++
    this.emit(upload)
  }
  private emit(upload: Upload): void {
    this.deps.emit({ ...upload.run })
  }
}

const PROBLEMS: Record<
  string,
  'offline' | 'signed-out' | 'paused' | 'blocked' | 'username' | 'busy' | undefined
> = {
  offline: 'offline',
  signed_out: 'signed-out',
  feature_disabled: 'paused',
  account_blocked: 'blocked',
  username_required: 'username',
  rate_limited: 'busy',
  server_error: 'busy'
}

const firstStage = (form: PublishForm): PublishStage => (form.schematic ? 'files' : 'pictures')
const sha256 = (data: Bytes): string => createHash('sha256').update(data).digest('hex')
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const textsFrom = (b: SiteBuild): Texts => ({
  title: b.title,
  description: b.description,
  category: b.category,
  style: b.style,
  tags: b.tags,
  madeWithAi: b.madeWithAi
})
const stateFrom = (
  b: SiteBuild
): Pick<NonNullable<PublishInfo['site']>, 'status' | 'url' | 'reviewReason'> => ({
  status: b.status,
  url: siteAddress(b.url),
  reviewReason: b.reviewReason
})

/** Two at a time; after a failure nothing new starts, and it is thrown once the other one has ended too. */
async function inPairs<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items]
  const worker = async (): Promise<void> => {
    try {
      for (let item = queue.shift(); item; item = queue.shift()) await work(item)
    } catch (e) {
      queue.length = 0
      throw e
    }
  }
  for (const r of await Promise.allSettled([worker(), worker()]))
    if (r.status === 'rejected') throw r.reason
}
