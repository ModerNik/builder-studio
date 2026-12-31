import { z } from 'zod'
import {
  defineIpcContract,
  type IpcContract,
  type IpcContractRequest,
  type IpcContractResponse,
  type IpcPathPolicy
} from './ipc-contract'
import { EXPORT_FORMATS, isMinecraftVersion } from './minecraft'
import { projectNameIssue } from './project-name'
import {
  CAPABILITIES,
  DEFAULT_LINT_RULES,
  DEFAULT_LINTER_SETTINGS,
  EFFORTS,
  LINT_RULES,
  MAX_JOB_LOG,
  MAX_JOBS,
  MCP_PORT,
  MODES,
  PROVIDERS,
  SETUP_STEPS,
  UI_SCALES,
  type AgentCapabilities,
  type AgentMode,
  type LinterSettings,
  type LintRule,
  type LintRuleToggles,
  type Provider
} from './constants'

const rule =
  (issue: (s: string) => string) =>
  (s: string, ctx: z.RefinementCtx): void => {
    const message = issue(s)
    if (message) ctx.addIssue({ code: 'custom', message })
  }
export const ProjectNameSchema = z.string().trim().superRefine(rule(projectNameIssue))
export const ProjectMetaSchema = z.object({ name: ProjectNameSchema })
// plain constants and types live in ./constants so the renderer can use them without loading zod
export {
  CAPABILITIES,
  DEFAULT_LINTER_SETTINGS,
  EFFORTS,
  MAX_JOB_LOG,
  MAX_JOBS,
  MCP_PORT,
  MODES,
  SETUP_STEPS,
  UI_SCALES,
  type AgentCapabilities,
  type AgentMode,
  type LinterSettings,
  type LintRule,
  type LintRuleToggles,
  type Provider
}

export const ProviderSchema = z.enum(PROVIDERS)
export const SessionRefSchema = z.object({ provider: ProviderSchema, id: z.uuid() })
export type SessionRef = z.infer<typeof SessionRefSchema>
export const HistoryPageRequestSchema = z.object({
  ref: SessionRefSchema,
  cursor: z.string().min(1).max(512).nullable().optional(),
  limit: z.number().int().min(1).max(500).optional()
})
export interface HistoryPage {
  messages: AgentMsg[]
  /** Opaque cursor to request the previous (older) page, or null when at the beginning. */
  cursor: string | null
  hasMore: boolean
}
export interface ToolOutputRef {
  /** Opaque handle registered in main's ToolOutputStore. */
  id: string
  /** Full UTF-8 byte length of the stored output. */
  bytes: number
  /** Full UTF-16 character length of the stored output. */
  chars: number
  /** Total line count of the stored output. */
  lines: number
  /** True when the wire message's `text` was omitted/truncated and full output is fetched on demand. */
  truncated: true
}
export const ToolOutputReadRequestSchema = z.object({
  id: z.string().min(1).max(256),
  offset: z.number().int().min(0).optional(),
  limit: z
    .number()
    .int()
    .min(1)
    .max(512 * 1024)
    .optional()
})
export interface ToolOutputChunk {
  text: string
  offset: number
  totalChars: number
  totalBytes: number
  totalLines: number
  hasMore: boolean
}
export const ToolOutputExportRequestSchema = z
  .object({
    id: z.string().min(1).max(256).optional(),
    text: z
      .string()
      .max(1024 * 1024)
      .optional(),
    defaultName: z.string().min(1).max(160).optional()
  })
  .refine((v) => v.id !== undefined || v.text !== undefined, {
    message: 'Provide either a tool output id or inline text.'
  })
export type ToolOutputExportRequest = z.infer<typeof ToolOutputExportRequestSchema>
export type ProviderInstall = 'claude' | 'codex' | 'antigravity' | 'opencode' | 'gitBash'
export interface ProviderDiagnostic {
  install?: ProviderInstall
  signIn?: boolean
  provider: Provider
  ok: boolean
  detail: string
}

export const SetupProgressSchema = z.object({
  step: z.enum(SETUP_STEPS).default('welcome'),
  completed: z.boolean().default(false)
})
export type SetupProgress = z.infer<typeof SetupProgressSchema>
export type Requirement =
  'workspace' | 'engine' | 'pack' | 'browser' | 'export' | 'ai' | 'git' | 'identity'
export type Feature =
  | 'browse'
  | 'engine'
  | 'viewer'
  | 'render'
  | 'proto'
  | 'export'
  | 'ai'
  | 'variants'
  | 'newBuild'
  | 'commit'
export type Repair = 'workspace' | 'runtime' | 'minecraft' | 'ai'
export interface RequirementDiagnostic {
  ok: boolean
  detail: string
  repair: Repair
}
export interface FeatureAvailability {
  ok: boolean
  missing: Requirement[]
}
export interface Availability {
  checkedAt: number
  requirements: Record<Requirement, RequirementDiagnostic>
  features: Record<Feature, FeatureAvailability>
}

const LinterSettingsSchema: z.ZodType<LinterSettings> = z.object({
  enabled: z.boolean().default(true),
  rules: z
    .object(
      Object.fromEntries(
        LINT_RULES.map((r) => [r, z.boolean().default(DEFAULT_LINT_RULES[r])])
      ) as {
        [K in LintRule]: z.ZodDefault<z.ZodBoolean>
      }
    )
    .default(DEFAULT_LINT_RULES)
})

export const MinecraftVersionSchema = z
  .string()
  .refine(isMinecraftVersion, 'Unsupported Minecraft version')

/** Windows "Copy as path" wraps a path in quotes. */
const FilePathSchema = z.string().overwrite((path) =>
  path
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .trim()
)
export const GameFileSchema = z.enum(['jar', 'pack'])
export type GameFile = z.infer<typeof GameFileSchema>

export const SettingsSchema = z.object({
  version: z.literal(2).default(2),
  workspace: z.string().default(''),
  setup: SetupProgressSchema.default({ step: 'welcome', completed: false }),
  saves: FilePathSchema.default(''),
  resources: z.string().default(''),
  runtime: z.string().default(''),
  runtimeHome: z.string().default(''), // empty = userData/runtime
  previousRuntime: z.string().default(''),
  browser: z.string().default(''), // managed Playwright browser directory
  git: z.string().default(''), // managed Git executable; installed Git takes precedence
  cache: z.string().default(''),
  assets: z.string().default(''), // empty = <workspace>/assets
  importSource: z.string().default(''), // legacy repo suggestion; never activated automatically
  python: z.string().default(''), // empty = <runtime>/python.exe; explicit development interpreter supported
  schematics: FilePathSchema.default(''), // the game's Litematica folder for finals (MCB_SCHEMATICS)
  jar: FilePathSchema.default(''), // Minecraft client jar (MCB_MC_JAR); empty = mcb's own search
  minecraftVersion: MinecraftVersionSchema.optional(),
  minecraftFiles: z
    .record(
      MinecraftVersionSchema,
      z.object({ jar: FilePathSchema.optional(), pack: FilePathSchema.optional() })
    )
    .optional(),
  claude: z.string().default(''), // claude.exe; empty = detected (main/detect.ts)
  provider: ProviderSchema.default('claude'),
  codex: z.string().default(''), // codex.exe; empty = detected (main/detect.ts)
  opencode: z.string().default(''), // opencode.exe; empty = detected (main/detect.ts)
  opencodeUrl: z.string().trim().default(''), // a server the user runs; empty = the app starts its own
  gitBash: z.string().default(''), // Claude's separate Windows prerequisite, never MinGit
  ollamaEndpoint: z.string().default('http://127.0.0.1:11434'),
  ollamaModel: z.string().trim().default(''), // already installed; never downloaded by the app
  pack: FilePathSchema.default(''), // jar-built texture pack; empty = <cache>/DEFAULT_PACK (main/locations.ts)
  // the embedded agent's "Always" rules per build: `Tool` or `Tool(prefix)` (main/permissions.ts)
  agentAllow: z.record(z.string(), z.array(z.string())).default({}),
  variantCap: z.number().int().min(2).max(6).default(3),
  appearance: z
    .object({
      theme: z.enum(['dark', 'light', 'system']).default('dark'),
      scale: z.number().min(UI_SCALES[0]).max(UI_SCALES.at(-1)!).default(1)
    })
    .default({ theme: 'dark', scale: 1 }),
  linter: LinterSettingsSchema.default(DEFAULT_LINTER_SETTINGS),
  // unfinished features, each off until the user turns it on; a flag goes when its feature ships or is dropped
  experimental: z.object({ variants: z.boolean().default(false) }).default({ variants: false }),
  shortcuts: z.record(z.string().min(1).max(128), z.string().min(1).max(64).nullable()).default({})
})
export type Settings = z.infer<typeof SettingsSchema>

export const ImportRequestSchema = z.object({
  source: z.string().min(1),
  destination: z.string().min(1),
  assets: z.boolean()
})
export type ImportRequest = z.infer<typeof ImportRequestSchema>
export interface ImportPreview extends ImportRequest {
  id: string
  builds: number // folders the Gallery will list: a build.py or DESIGN.md, _group/ one level down, no _archive
  files: number
  bytes: number
  required: number
  available: number
  warnings: string[]
}
export interface ImportState {
  busy: boolean
  stage: string
  copied: number
  total: number
  error?: string
}

export type RuntimeAction = 'engine' | 'browser' | 'git' | 'rollback'
export interface RuntimeDelivery {
  mode: 'bundled' | 'download'
}
export interface RuntimeState {
  busy: boolean
  action?: RuntimeAction
  stage: string
  received?: number
  total?: number
  error?: string
}
export interface RuntimeDiagnostics {
  engine: { ok: boolean; detail: string }
  browser: { ok: boolean; detail: string }
  git: { ok: boolean; detail: string }
  identity: { ok: boolean; detail: string }
  previousRuntime: string
}

const Int3Schema = z.tuple([z.int32(), z.int32(), z.int32()])
const Int4Schema = z.tuple([z.int32(), z.int32(), z.int32(), z.int32()])
export type BlockCoordinates = z.infer<typeof Int3Schema>
export const SchematicChooseSchema = z.object({
  build: z.string().optional(),
  minecraftVersion: MinecraftVersionSchema.optional()
})
export const SchematicInspectSchema = z.object({ id: z.uuid(), position: Int3Schema })
export const SchematicCommitSchema = SchematicInspectSchema.partial({ position: true }).extend({
  name: ProjectNameSchema.optional(),
  revision: z.string().optional(),
  replace: z.array(z.string()).optional(),
  acceptWarnings: z.boolean().optional()
})
export const SchematicInfoSchema = z.object({
  size: z.tuple([z.int32().positive(), z.int32().positive(), z.int32().positive()]),
  blocks: z.int().positive(),
  warnings: z.array(z.string()),
  sourceDataVersion: z.int().positive().optional()
})
export type SchematicSession = z.infer<typeof SchematicInfoSchema> & {
  id: string
  name: string
  sourceUrl: string
  minecraftVersion?: string
}
export const SchematicInspectionSchema = z.object({
  revision: z.string(),
  overlaps: z.array(z.object({ owner: z.string(), label: z.string(), count: z.int().positive() })),
  blocks: z.int().positive()
})
export type SchematicInspection = z.infer<typeof SchematicInspectionSchema> & { baseUrl: string }
export type SchematicCommit = z.infer<typeof SchematicCommitSchema>

/** Repo-relative `.litematic` draft/version path; captures [build, stem]. The stem is any Windows file name,
 *  because the app lists every .litematic in out/ and build scripts name them freely ("Island & Rims.litematic"). */
export const VERSION_PATH =
  /^builds\/((?:_[\w.-]+\/)?[\w.-]+)\/out\/([^\\/<>:"|?*\p{Cc}]+)\.litematic$/u

export const JobSpecSchema = z
  .object({
    part: z.enum(['proto', 'check', 'full']),
    build: z.string().min(1),
    name: z
      .string()
      .regex(/^[\w.-]*$/)
      .optional(),
    x0: z.number().int().optional(),
    z0: z.number().int().optional(),
    sx: z.number().int().positive().optional(),
    sz: z.number().int().positive().optional(),
    seed: z.number().int().optional(),
    views: z
      .string()
      .regex(/^[\w,]*$/)
      .optional(),
    look: z.enum(['game', 'sun', 'flat']).optional(),
    format: z.enum(EXPORT_FORMATS).optional(), // full only
    // full .litematic: one subregion per group of parts; {part: subregion} moves parts out of their automatic group
    subregions: z.record(z.string(), z.string().trim().min(1)).optional(),
    ship: z.boolean().optional(), // full: finalize into a staging folder, not the game's (ship:finalize copies it)
    // ship: export this saved out/<stem>.litematic as it is instead of running build.py
    version: z.string().regex(VERSION_PATH).optional(),
    noRender: z.boolean().optional()
  })
  .refine((s) => !s.noRender || s.part !== 'check', 'Only draft and full builds support no preview')
  .refine(
    (s) => !s.version || (s.ship && VERSION_PATH.exec(s.version)?.[1] === s.build),
    'Only a saved version of this build can be exported'
  )
export type JobSpec = z.infer<typeof JobSpecSchema>

const Xyz = Int3Schema
export const RepoPath = z
  .string()
  .regex(/^builds\/[^\\<>:"|?*\p{Cc}]+$/u)
  .refine((p) => !p.split('/').includes('..'))

/** builds/<name>/review/round_N.json: one review round as the user left it (engine docs/pipeline.md §6).
 *  Pins on blocks name a cell in the file's own coordinates (the bridge's numpy indices, `build.py dump`);
 *  pins on sheets only a pixel of that PNG. */
export const ReviewRoundSchema = z.object({
  round: z.number().int().positive(),
  build: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  question: z.string(),
  files: z
    .array(
      z.object({
        name: z.string().min(1), // the file's stem, as Claude named it
        path: RepoPath, // builds/<name>/out/<stem>.litematic
        paste: Xyz.nullable(), // world position of the file's min corner, null if unknown
        sheet: RepoPath.nullable()
      })
    )
    .min(1),
  pick: z.string().nullable(), // a files[].name, or null: none of them
  approved: z.array(z.string()),
  notes: z.string(),
  pins: z.array(
    z.union([
      z.object({
        n: z.number().int().positive(),
        file: z.string(),
        block: Xyz,
        state: z.string(), // minecraft:air when the pin is on an empty cell
        view: z.string(), // the camera preset it was dropped in (iso_se, top, orbit…)
        text: z.string()
      }),
      z.object({
        n: z.number().int().positive(),
        file: z.string(),
        sheet: RepoPath,
        px: z.tuple([z.number().int(), z.number().int()]), // pixel of the sheet PNG, from its top left
        text: z.string()
      })
    ])
  )
})
export type ReviewRound = z.infer<typeof ReviewRoundSchema>
export type ReviewPin = ReviewRound['pins'][number]

export interface ReviewRequest {
  id: string | null // the MCP request waiting for the answer, null when the user opened it
  build: string
  question: string
  variants: string[] // repo-relative .litematic paths
  parts: string[]
}

export {
  defineIpcContract,
  type IpcContract,
  type IpcContractRequest,
  type IpcContractResponse,
  type IpcPathPolicy
}

export const ReviewSaveRequestSchema = z.object({
  round: ReviewRoundSchema,
  requestId: z.string().min(1).nullable()
})

export const SavedRoundSchema = z.object({
  round: ReviewRoundSchema,
  path: RepoPath
})

/** Pilot contract-driven IPC operation: derives request/response types, Zod validation, and auth/path checks. */
export const ReviewSaveContract = defineIpcContract<
  'review:save',
  typeof ReviewSaveRequestSchema,
  typeof SavedRoundSchema,
  Feature
>({
  channel: 'review:save',
  request: ReviewSaveRequestSchema,
  response: SavedRoundSchema,
  auth: {
    sender: 'main-window',
    feature: 'browse',
    requireWorkspace: true,
    allowDuringWorkspaceBusy: false,
    blockDuringRuntimeBusy: false,
    paths: {
      build: ({ round }) => round.build,
      repoPaths: ({ round }) => [
        ...round.files.flatMap((f) => [f.path, f.sheet]),
        ...round.pins.map((p) => ('sheet' in p ? p.sheet : null))
      ]
    }
  }
})

export const RENDER_IMAGE_FORMATS = ['png', 'webp', 'jpeg'] as const
export const RenderImageFormatSchema = z.enum(RENDER_IMAGE_FORMATS)
export type RenderImageFormat = z.infer<typeof RenderImageFormatSchema>

const NonEmptyBytes = z.instanceof(Uint8Array).refine((b) => b.byteLength > 0, 'Empty image data')

/* Publishing a build to the website: the main process makes every call, the renderer only sees these. */

const SiteOptionSchema = z.object({ id: z.string(), label: z.string() })
/** What the website has switched on, and the options of the publish form. */
export const SiteFeaturesSchema = z.object({
  publishing: z.object({ enabled: z.boolean(), beta: z.boolean() }),
  categories: z.array(SiteOptionSchema),
  styles: z.array(SiteOptionSchema),
  limits: z.object({
    images: z.number(),
    imageBytes: z.number(),
    fileBytes: z.number(),
    tags: z.number(),
    title: z.number(),
    description: z.number()
  })
})
export type SiteFeatures = z.infer<typeof SiteFeaturesSchema>

export const SiteAccountSchema = z.object({
  id: z.string(),
  username: z.string().nullable(),
  approval: z.enum(['none', 'new']).catch('new'), // 'none': a new build by this person doesn't wait for a moderator
  storageUsed: z.number(),
  storageLimit: z.number()
})
export type SiteAccount = z.infer<typeof SiteAccountSchema>

export const SiteStateSchema = z.object({
  origin: z.string(),
  reachable: z.boolean(), // the last call got an answer
  features: SiteFeaturesSchema.nullable(),
  signedIn: z.boolean(),
  account: SiteAccountSchema.nullable(), // null while signed in but not asked yet
  sessionOnly: z.boolean(), // Windows can't encrypt the sign-in, so it isn't saved
  signIn: z
    .object({
      status: z.enum(['starting', 'waiting', 'denied', 'expired', 'failed']),
      code: z.string().optional(),
      expires: z.number().optional(),
      message: z.string().optional()
    })
    .nullable()
})
export type SiteState = z.infer<typeof SiteStateSchema>

export const PublishFormSchema = z.object({
  title: z.string().max(500),
  description: z.string().max(20_000),
  category: z.string().max(100).nullable(),
  style: z.string().max(100).nullable(),
  tags: z.array(z.string().max(100)).max(50),
  madeWithAi: z.boolean(),
  schematic: z.boolean().default(true), // people can download the build; forms saved before the option had it
  pictures: z.array(RepoPath).max(50) // the first one is the cover
})
export type PublishForm = z.infer<typeof PublishFormSchema>

export const SiteBuildStatusSchema = z.enum(['draft', 'pending', 'published', 'rejected', 'hidden'])

/** The page this project has on the website, as builds/<build>/publish.json keeps it. */
export const PublishedSchema = z.object({
  id: z.string(),
  url: z.string().nullable(),
  status: SiteBuildStatusSchema,
  reviewReason: z.string().nullable(),
  version: z.string(), // the stem last published
  at: z.string() // when it was last published, ISO
})
export type Published = z.infer<typeof PublishedSchema>

/** Why publishing can't go on. The renderer has the words. */
export const PublishProblemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.enum(['offline', 'signed-out', 'paused', 'blocked', 'username', 'gone', 'busy'])
  }),
  z.object({ kind: z.literal('space'), needed: z.number(), left: z.number() }),
  z.object({ kind: z.literal('too-large'), size: z.number(), limit: z.number() }),
  z.object({ kind: z.literal('other'), message: z.string() })
])
export type PublishProblem = z.infer<typeof PublishProblemSchema>

export const PublishInfoSchema = z.object({
  form: PublishFormSchema.nullable(),
  site: PublishedSchema.nullable(),
  problem: PublishProblemSchema.nullable() // from asking the website about the published build
})
export type PublishInfo = z.infer<typeof PublishInfoSchema>

export type PublishStage = 'files' | 'upload' | 'pictures' | 'finish'

/** One upload to the website: at most one per build, kept until the next one starts. */
export interface PublishRun {
  build: string
  displayName: string
  version: string // path of the .litematic
  cover: string
  schematic: boolean // its files are sent too
  update: boolean
  state: 'running' | 'done' | 'failed' | 'stopped'
  stage: PublishStage
  done: number // files or pictures sent in this stage
  total: number
  started: number
  ended?: number
  problem?: PublishProblem
  result?: Published
}

export const ProjectPictureSchema = z.object({
  path: RepoPath,
  mtime: z.number(),
  kind: z.enum(['studio', 'engine']) // saved in Render Studio, or a view the build engine made
})
export type ProjectPicture = z.infer<typeof ProjectPictureSchema>

const siteAuth = {
  sender: 'main-window',
  feature: null as Feature | null,
  requireWorkspace: false,
  allowDuringWorkspaceBusy: true,
  blockDuringRuntimeBusy: false
} as const
/** A call about one build of the open workspace. */
const buildAuth = {
  sender: 'main-window',
  feature: 'browse',
  requireWorkspace: true,
  allowDuringWorkspaceBusy: false,
  blockDuringRuntimeBusy: false,
  paths: { build: (r: { build: string }) => r.build }
} as const
const BuildRequestSchema = z.object({ build: z.string().min(1) })
const ownVersion = (r: { build: string; version: string }): boolean =>
  VERSION_PATH.exec(r.version)?.[1] === r.build
const VersionRequestSchema = BuildRequestSchema.extend({
  version: z.string().regex(VERSION_PATH)
})

/** The website's state; `refresh` asks the site again, however recent the last answer is. */
export const SiteStateContract = defineIpcContract({
  channel: 'account:state',
  request: z.object({ refresh: z.boolean() }),
  response: SiteStateSchema,
  auth: siteAuth
})
export const SiteSignInContract = defineIpcContract({
  channel: 'account:signIn',
  request: z.enum(['start', 'reopen', 'cancel']),
  response: z.void(),
  auth: siteAuth
})
export const SiteSignOutContract = defineIpcContract({
  channel: 'account:signOut',
  request: z.void(),
  response: z.void(),
  auth: siteAuth
})
export const SiteTagsContract = defineIpcContract({
  channel: 'publish:tags',
  request: z.string().max(100),
  response: z.array(z.string()),
  auth: siteAuth
})
export const PublishReadContract = defineIpcContract({
  channel: 'publish:read',
  request: BuildRequestSchema.extend({ refresh: z.boolean() }),
  response: PublishInfoSchema,
  auth: buildAuth
})
export const PublishSaveFormContract = defineIpcContract({
  channel: 'publish:saveForm',
  request: BuildRequestSchema.extend({ form: PublishFormSchema }),
  response: z.void(),
  auth: buildAuth
})
export const PublishStartContract = defineIpcContract({
  channel: 'publish:start',
  request: VersionRequestSchema.extend({
    form: PublishFormSchema,
    images: z.array(NonEmptyBytes).min(1).max(50) // the form's pictures as WebP, in the same order
  })
    .refine(ownVersion, 'Choose a version of this build')
    .refine((r) => r.images.length === r.form.pictures.length, 'A picture is missing'),
  response: z.void(),
  auth: { ...buildAuth, feature: 'engine', blockDuringRuntimeBusy: true }
})
export const PublishControlContract = defineIpcContract({
  channel: 'publish:control',
  request: BuildRequestSchema.extend({ action: z.enum(['stop', 'retry']) }),
  response: z.void(),
  auth: buildAuth
})
export const PublishRemoveContract = defineIpcContract({
  channel: 'publish:remove',
  request: BuildRequestSchema,
  response: z.void(),
  auth: buildAuth
})
export const PublishRunsContract = defineIpcContract({
  channel: 'publish:runs',
  request: z.void(),
  response: z.array(z.custom<PublishRun>()),
  auth: siteAuth
})
export const PicturesListContract = defineIpcContract({
  channel: 'pictures:list',
  request: VersionRequestSchema.refine(ownVersion, 'Choose a version of this build'),
  response: z.array(ProjectPictureSchema),
  auth: buildAuth
})
export const PicturesSaveContract = defineIpcContract({
  channel: 'pictures:save',
  request: VersionRequestSchema.extend({
    name: z.string().min(1).max(100),
    format: RenderImageFormatSchema,
    data: NonEmptyBytes
  }).refine(ownVersion, 'Choose a version of this build'),
  response: RepoPath,
  auth: buildAuth
})

export const IPC_CONTRACTS = {
  'review:save': ReviewSaveContract,
  'account:state': SiteStateContract,
  'account:signIn': SiteSignInContract,
  'account:signOut': SiteSignOutContract,
  'publish:tags': SiteTagsContract,
  'publish:read': PublishReadContract,
  'publish:saveForm': PublishSaveFormContract,
  'publish:start': PublishStartContract,
  'publish:control': PublishControlContract,
  'publish:remove': PublishRemoveContract,
  'publish:runs': PublishRunsContract,
  'pictures:list': PicturesListContract,
  'pictures:save': PicturesSaveContract
} as const

export type IpcContracts = typeof IPC_CONTRACTS
export type ContractChannel = keyof IpcContracts
export type ContractRequest<C extends ContractChannel> = IpcContractRequest<IpcContracts[C]>
export type ContractResponse<C extends ContractChannel> = IpcContractResponse<IpcContracts[C]>

export type ReviewSaveRequest = ContractRequest<'review:save'>
export type SavedRound = ContractResponse<'review:save'>

/** What the renderer reports to main for the MCP status() tool. */
export const AppStateSchema = z.object({
  build: z.string().nullable(),
  version: z.string().nullable(),
  tab: z.string(),
  pick: z.object({ cell: Xyz, state: z.string().optional() }).nullable(),
  parts: z.array(z.string()), // the Parts tab selection, op names
  review: z.object({ build: z.string(), question: z.string() }).nullable()
})
export type AppState = z.infer<typeof AppStateSchema>

/** One `@mcb {json}` line from a build job (docs/tools/mcb.md, "Contract for other processes"). */
export type McbEvent =
  | { v: number; event: 'stage'; name: string }
  | { v: number; event: 'lint'; counts: Record<string, number> }
  | { v: number; event: 'blocks'; total: number; hidden_removed?: number }
  | {
      v: number
      event: 'wrote'
      path: string
      shape: [number, number, number]
      paste: [number, number, number]
    }
  | { v: number; event: 'sheet'; path: string }
  | { v: number; event: 'bill'; total: number; top: [string, number][] }
  | { v: number; event: 'copied'; path: string; shape?: [number, number, number] } // shape: `version` exports only
  | { v: number; event: 'done'; seconds: number }

export type JobState = 'running' | 'done' | 'failed' | 'canceled'

export interface Job {
  minecraftVersion?: string
  id: number
  spec: JobSpec
  state: JobState
  started: number
  ended?: number
  code?: number | null
  stage?: string
  staging?: string // ship jobs: the MCB_SCHEMATICS folder `full` finalized into
  events: McbEvent[]
  log: string[] // human lines, stdout and stderr
}

export type JobUpdate =
  | { id: number; kind: 'start'; job: Job }
  | { id: number; kind: 'log'; lines: string[] }
  | { id: number; kind: 'event'; event: McbEvent }
  | { id: number; kind: 'end'; state: JobState; code: number | null }

export interface Round {
  n: number
  title: string
}

export interface BuildSummary {
  name: string // relative to builds/, posix (e.g. castle, _examples/showcase)
  displayName: string // user-facing project name from project.json, or `name` when absent
  minecraftVersion?: string
  status: string[] // bullet lines of the DESIGN.md "## Status" block
  rounds: Round[]
  preview?: string // repo-relative posix path of the final/latest build's full isometric render PNG
  previewMtime?: number // mtime of `preview` for cache busting
  sheet?: string // repo-relative posix path of the newest out/**/sheet.png
  // out/*.litematic, newest first; sheet: its <stem>_3d (or _ctx) sheet.png; parts: a <stem>.parts.npz beside it
  versions: {
    path: string
    mtime: number
    size: number
    sheet?: string
    parts?: boolean
    minecraftVersion?: string
    /** Where the file's (0, 0, 0) sits in build coordinates, from <stem>.minecraft.json; [0, 0, 0] when absent. */
    origin?: [number, number, number]
  }[]
  mainVersion?: string // path of the version set as main in out/main.json; absent while the newest one is
  shipped: string[] // stems of exported versions, from the DESIGN.md "### Shipped <stem>" headings
  published?: string // address of the build's page on the website, from publish.json; '' before it has one
  mtime: number
}

export type BuildChangeArea = 'summary' | 'design' | 'review' | 'refs' | 'out' | 'site'
export type BuildChangeEventKind = 'add' | 'change' | 'unlink' | 'addDir' | 'unlinkDir' | 'ipc'
export type BuildsFullRefreshReason =
  'workspace-switch' | 'workspace-operation' | 'ambiguous' | 'watcher-recovery'

export interface BuildChange {
  /** Build id relative to builds/ (e.g. `castle`, `_examples/showcase`). */
  build: string
  /**
   * Updated summary on disk, `null` when the build was removed/archived/invalidated,
   * or `undefined` when summary fields were unaffected (e.g. only `refs/` or `review/` changed).
   */
  summary?: BuildSummary | null
  /** Affected areas within the build, used for targeted query invalidation. */
  areas: BuildChangeArea[]
  /** Coalesced filesystem or IPC event kinds observed for this build. */
  events: BuildChangeEventKind[]
}

export type BuildsChangedEvent =
  { kind: 'full'; reason: BuildsFullRefreshReason } | { kind: 'delta'; changes: BuildChange[] }

export type LintWhere = [string, number, [number, number, number]][]
interface LintResult {
  counts: Record<string, number>
  where: Record<string, LintWhere>
}
export interface BillResult {
  total: number
  top: [string, number][]
}

export interface BridgeMethods {
  lint: {
    params: { path: string; anchor?: string; dark?: boolean; n?: number; rules?: LintRule[] }
    result: LintResult
  }
  bill: { params: { path: string; top?: number }; result: BillResult }
  layer: {
    params: { path: string; y: number }
    result: { shape: [number, number, number]; y: number; states: string[]; cells: number[][] } // cells[x][z]
  }
  diff: {
    params: { a: string; b: string; out?: string; tint?: boolean }
    result: {
      added: number
      removed: number
      changed: number
      path: string // tint: the folder of the three files
      paths: Record<'added' | 'removed' | 'changed', string | null> // tint only; null when that kind is empty
    }
  }
  parts: {
    params: { path: string; cell?: number[] }
    result: { parts: PartInfo[] | null; at: string | null } // parts null: no .parts.npz, or stale; at: the op of cell
  }
  part_file: {
    params: { path: string; names: string[]; output?: 'both' | 'isolated'; crop?: boolean }
    result: { isolated: string; highlight?: string; blocks: number }
  }
  part_colors: {
    params: { path: string; names?: string[]; crop?: boolean } // cropped files retain their original region position
    result: { path: string; colors: Record<string, string> } // under out/.parts/<stem>/; op name -> block
  }
  site_terrain: {
    params: { world: string; box: number[]; build: string; margin?: number; overwrite?: boolean }
    result: {
      exists: boolean // true: nothing written, ask before overwrite
      path: string
      shape?: [number, number]
      missing?: number
      inside?: [number, number, number] | null // min, max, median top-block y
      rim?: [number, number, number] | null
    }
  }
  palette_blocks: { params: Record<string, never>; result: { blocks: string[] } }
  palette_ramp: {
    params: { blocks: string[]; light_first?: boolean }
    result: { blocks: string[]; check: PaletteCheck }
  }
  palette_nearest: {
    params: { target: string | number[]; k?: number }
    result: { blocks: string[] }
  }
  palette_blend: {
    params: { a: string; b: string; n?: number }
    result: { blocks: string[]; check: PaletteCheck }
  }
  styles: {
    params: Record<string, never>
    // mcb.styles sheets: blocks are strings, mixes are [block, weight][]; swatch is a repo path or null
    result: Record<
      string,
      Record<string, string | [string, number][] | string[] | null> & { swatch: string | null }
    >
  }
  catalog: { params: Record<string, never>; result: { doc: string; sheets: string[] } }
}
/** One op of a Canvas build: its name, kept blocks, inclusive cell box, and where build code opened it. */
export interface PartInfo {
  name: string // "-": cells written outside any op
  blocks: number
  box: [[number, number, number], [number, number, number]]
  sources: [string, number, string][] // [workspace-relative file, line, function]
  group?: string // the subregion an export puts it in by default; absent from engines that can't split
}
/** mcb.palette.check: lightness per block, value range, hue swing in degrees, texture busyness, problems. */
export type PaletteCheck = {
  L: number[]
  range: number
  hue_swing: number
  busy: number[]
  problems: string[]
}
export type BridgeMethod = keyof BridgeMethods
export const BridgeProgressSchema = z.object({
  stage: z.enum([
    'waiting',
    'reading',
    'selecting',
    'colors',
    'encoding',
    'saving',
    'loading',
    'meshing'
  ]),
  fraction: z.number().min(0).max(1).nullable()
})
export type BridgeProgress = z.infer<typeof BridgeProgressSchema>

const BRIDGE_METHODS = [
  'lint',
  'bill',
  'layer',
  'diff',
  'parts',
  'part_file',
  'part_colors',
  'site_terrain',
  'palette_blocks',
  'palette_ramp',
  'palette_nearest',
  'palette_blend',
  'styles',
  'catalog'
] as const satisfies readonly BridgeMethod[]

export const BridgeCallSchema = z.object({
  requestId: z.string().uuid().optional(),
  minecraftVersion: MinecraftVersionSchema.optional(),
  method: z.enum(BRIDGE_METHODS),
  params: z.record(z.string(), z.unknown()).default({})
})

/** builds/<b>/data/edits.json: blocks set by hand in the Editor, in build coordinates. The engine sets them
 *  last on every draft and export. `cells` holds x, y, z, s for each cell: s is 1 + an index into `states`,
 *  or 0 where the block was removed. */
export const EditsFileSchema = z.object({
  version: z.literal(1),
  states: z.array(
    z
      .string()
      .regex(/^[a-z0-9_.-]+:[a-z0-9_/.-]+(\[[a-z0-9_]+=[a-z0-9_]+(,[a-z0-9_]+=[a-z0-9_]+)*\])?$/)
  ),
  cells: z.array(z.number().int()).refine((c) => c.length % 4 === 0, 'cells come in fours')
})
export type EditsFile = z.infer<typeof EditsFileSchema>

/** One property of a block: its values in the game's order. */
export interface BlockProp {
  name: string
  type: 'enum' | 'bool' | 'int'
  values: string[]
}
export interface BlockInfo {
  id: string // minecraft:oak_stairs
  label: string
  props: BlockProp[]
  defaults: Record<string, string>
}

/** builds/<name>/refs/index.json: the build's reference board (main/refs.ts). */
export const RefSchema = z.object({
  id: z.string(),
  kind: z.enum(['image', 'link', 'note']),
  added: z.string(),
  note: z.string(),
  file: z
    .string()
    .regex(/^[\w-]+\.\w+$/)
    .optional(), // image, beside index.json
  title: z.string().optional(), // image: its original file name
  url: z.string().optional(),
  missing: z.boolean().optional() // runtime-only: true when an image file is absent from refs/
})
export type Ref = z.infer<typeof RefSchema>
// Agents write index.json by hand: often a bare array, without `id` or `added`.
const StoredRefSchema = RefSchema.extend({
  id: z.string().optional(),
  added: z.string().default('')
}).transform((r): Ref => ({ ...r, id: r.id ?? r.file ?? r.url ?? r.note }))
export const RefsIndexSchema = z.preprocess(
  (v) => (Array.isArray(v) ? { refs: v } : v),
  z.object({ refs: z.array(StoredRefSchema) })
)
export const RefAddSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('image'),
    name: z.string(),
    data: z.instanceof(Uint8Array),
    note: z.string()
  }),
  z.object({ kind: z.literal('link'), url: z.string(), note: z.string() }),
  z.object({ kind: z.literal('note'), note: z.string() })
])
export type RefAdd = z.infer<typeof RefAddSchema>
export const RefUpdateSchema = z.object({
  note: z.string().optional(),
  url: z.string().optional(),
  title: z.string().optional()
})
export type RefUpdate = z.infer<typeof RefUpdateSchema>

export type Effort = (typeof EFFORTS)[number]

export type AgentModel = {
  value: string
  name: string
  isDefault?: boolean
  efforts?: Effort[]
  defaultEffort?: Effort
  speeds?: { value: string; name: string; description?: string }[] // tiers besides standard speed
}

// one of the model's speeds; null = standard
const SpeedSchema = z.string().min(1).max(64).nullable().optional()

/** A different build or session than the live one restarts the query. */
export const AgentSendSchema = z.object({
  provider: ProviderSchema.default('claude'),
  build: z.string().min(1),
  text: z.string().min(1),
  resume: SessionRefSchema.nullable(),
  handoff: SessionRefSchema.optional(), // the session, usually another provider's, that a new one takes over from
  model: z.string().nullable(), // null = the CLI's default
  effort: z.enum(EFFORTS).nullable(),
  speed: SpeedSchema,
  title: z.string().optional(),
  mode: z.enum(MODES).optional(),
  attachments: z.array(z.string().min(1)).max(10).optional(), // workspace-relative, from agent.attach
  steer: z.uuid().optional() // the message's id: joins the running turn, or starts one if that turn just ended
})
export type AgentSend = z.infer<typeof AgentSendSchema>
/** The Agent panel runs several threads at once; each send names its thread (a renderer-made uuid). */
export const ThreadSendSchema = z.object({ thread: z.uuid(), send: AgentSendSchema })
/** An agent event and the thread it belongs to; null is the provider's own state (login, provider switch). */
export interface ThreadEvent<T> {
  thread: string | null
  data: T
}
/** One window of a provider's plan, such as its 5-hour or weekly limit. */
export interface UsageLimit {
  name: string
  used: number // percent
  resetsAt: number | null // ms since the epoch
}
export interface ProviderUsage {
  plan: string | null
  limits: UsageLimit[] // [] = the provider reports none
}
/** A skill or slash command the composer offers after / (Claude) or $ (Codex). */
export interface AgentCommand {
  name: string
  description: string
  hint: string
  skill?: boolean
}
export interface AgentRewindPointCheckpoint {
  status: 'available' | 'unavailable'
  /** Number of build source files changed in this turn when status is 'available'. */
  changedFiles?: number
  /** Human-readable reason when status is 'unavailable'. */
  reason?: string
}
export interface AgentRewindPoint {
  id: string
  text: string
  checkpoint?: AgentRewindPointCheckpoint
}
export interface AgentRewindPreview {
  files: string[]
  unavailable: string | null
}
export interface McpStatus {
  name: string
  status: string // connected, failed, needs-auth, pending, disabled, …
  scope: string | null // project, user, sdk, …
  error: string | null
}

export interface AgentState {
  provider: Provider
  capabilities: AgentCapabilities
  build: string | null
  sessionId: string | null
  status: 'off' | 'starting' | 'idle' | 'running'
  background: boolean // a background task still runs; its end can wake an idle session. Only Claude reports it
  mode: AgentMode
  model: string | null
  effort: Effort | null
  speed: string | null // null = standard
  context: { tokens: number; max: number; categories?: { name: string; tokens: number }[] } | null
  cost: number | null // provider-reported USD; unavailable stays null
  usage: {
    input: number
    output: number
    cacheRead: number | null
    cacheWrite: number | null
    reasoning: number | null
  } | null
  auth: string | null // Claude: the sign-in Claude Code reports; Codex: the account type
  error: string | null
}

export interface QuestionOption {
  label: string
  description: string
  preview?: string
}

export interface AgentQuestion {
  id: string // Claude: question text; Codex: question.id
  header: string
  question: string
  context?: string
  recommended?: string
  options: QuestionOption[] // empty => free-text question
  multiSelect: boolean
  allowOther: boolean
  secret?: boolean
}

/** A tool call or interactive prompt the CLI asks the app about (canUseTool / requestUserInput). */
export interface PermissionAsk {
  id: string // the tool_use id
  build: string
  tool: string
  kind?: 'permission' | 'plan' | 'question'
  input: Record<string, unknown>
  questions?: AgentQuestion[]
  title: string | null // the CLI's own sentence, when it gives one
  reason: string | null
  guard: string | null // why it can never be allowed "Always"
  rule: string | null // what "Always" would store
  agent: string | null // the subagent asking, if any
}

export const PermitSchema = z.object({
  id: z.string(),
  decision: z.enum(['allow', 'always', 'deny']),
  mode: z.enum(MODES).optional(), // an approved plan continues in this mode
  feedback: z.string().max(50_000).optional(), // plan revision feedback when denying ExitPlanMode
  editedPlan: z.string().max(200_000).optional(), // user-edited plan text when approving ExitPlanMode
  answers: z.record(z.string(), z.array(z.string())).optional(), // question answers keyed by AgentQuestion.id
  annotations: z
    .record(z.string(), z.object({ preview: z.string().optional(), notes: z.string().optional() }))
    .optional()
})
export type Permit = z.infer<typeof PermitSchema>

export const LaneIdSchema = z.enum(['A', 'B', 'C', 'D', 'E', 'F'])
export const VariantStartSchema = z.object({
  build: z.string().min(1),
  lanes: z
    .array(z.object({ lane: LaneIdSchema, text: z.string().min(1) }))
    .min(1)
    .max(6),
  from: z.uuid().nullable(), // the Agent panel's session to fork per lane; null = fresh sessions
  model: z.string().nullable(),
  effort: z.enum(EFFORTS).nullable(),
  speed: SpeedSchema,
  mode: z.enum(MODES).optional()
})
export type VariantStart = z.infer<typeof VariantStartSchema>
/** Every build drafts its own variants, so a lane letter means something only with its build. */
export const LaneRefSchema = z.object({ build: z.string().min(1), lane: LaneIdSchema })
export interface LaneEvent<T> {
  build: string
  lane: string
  data: T
}
/** What a round was started with, for its header and each lane's "Tries:" line. */
export interface VariantRound {
  part: string
  brief: string
  forked: boolean
  tries: Record<string, string>
}
/** What an agent did to the variants, so the Variants screen shows it like the user's own actions. */
export type VariantAct = { build: string } & (
  | { act: 'start'; prompts: Record<string, string>; round: VariantRound }
  | { act: 'send'; lane: string; text: string }
  | { act: 'stop'; lane: string }
  | { act: 'error'; lane: string; error: string } // the start or the message failed
)

export interface AgentSession {
  provider: Provider
  id: string
  title: string
  tag: string | null
  modified: number
}

/** The id a streamed text or thought keeps until its final version (`replaceLive`) takes its place. */
export const liveId = (m: { parent: string | null; thought?: boolean }): string =>
  `live:${m.parent ?? ''}${m.thought ? ':thought' : ''}`

/** Provider-independent events. Native SDK/protocol payloads stay in main. */
export type AgentMsg =
  | { type: 'user'; id: string; text: string; point?: string; timestamp?: number; steer?: boolean }
  /** What became of a steer: read mid-turn, never read, or answered as a turn of its own (`point`). */
  | { type: 'steer'; id: string; state: 'read' | 'dropped' | 'turn'; point?: string }
  | {
      type: 'text'
      id: string
      text: string
      parent: string | null
      delta?: boolean
      replaceLive?: boolean
      plan?: boolean // a Codex plan-mode proposal
      thought?: boolean // the model's reasoning, not a reply
      timestamp?: number
    }
  | {
      type: 'tool'
      id: string
      name: string
      input: Record<string, unknown>
      parent: string | null
      timestamp?: number
    }
  | {
      type: 'tool-result'
      id: string
      text: string
      error: boolean
      events?: McbEvent[]
      output?: ToolOutputRef
    }
  | { type: 'note' | 'turn-end'; id: string; text: string; error?: boolean; timestamp?: number }
  | { type: 'suggestion'; id: string; text: string | null }
  /** The chat's name, made from its topic. */
  | { type: 'title'; id: string; text: string }

export const WORLD_DIMENSIONS = ['overworld', 'nether', 'end'] as const
export const WorldDimensionSchema = z.enum(WORLD_DIMENSIONS)
export type WorldDimension = z.infer<typeof WorldDimensionSchema>

export interface WorldInfo {
  name: string
  path: string
  dataVersion: number | null
  spawn: [number, number, number] | null
  player: [number, number, number] | null
  playerDimension: WorldDimension | null
  dimensions: WorldDimension[]
  regions: Record<WorldDimension, [number, number][]>
}

export const SitePlacementSchema = z.object({
  version: z.literal(1),
  world: z.string().min(1),
  dimension: WorldDimensionSchema.default('overworld'),
  mode: z.enum(['area', 'build']),
  box: Int4Schema,
  areaBox: Int4Schema.optional(),
  origin: Int3Schema,
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
  margin: z.int32().min(0).default(48),
  versionPath: z.string().optional(),
  cameraMode: z.enum(['3d', 'iso', 'top']).optional(),
  lighting: z.enum(['sun', 'game']).optional(),
  netherRoof: z.boolean().optional(),
  clipY: z.int32().min(0).nullable().optional(),
  ground: z
    .object({
      min: z.int32(),
      max: z.int32(),
      median: z.int32()
    })
    .optional()
})
export type SitePlacement = z.infer<typeof SitePlacementSchema>
export const SiteSaveMetaSchema = z.object({
  build: z.string().min(1),
  placement: SitePlacementSchema,
  updateBuildOrigin: z.boolean().optional()
})

/** What each empty settings path field resolves to on this machine; null when nothing is found. */
export type Detected = {
  claude: string | null
  codex: string | null
  opencode: string | null
  gitBash: string | null
  jar: string | null
  saves: string | null
  schematics: string | null
  python: string | null
  runtimeHome: string | null
  cache: string | null
  assets: string | null
}

export interface PathCheck {
  name: Exclude<
    keyof Settings,
    'agentAllow' | 'variantCap' | 'experimental' | 'version' | 'importSource' | 'setup'
  >
  path: string
  ok: boolean
}

export type UpdateState =
  | { s: 'off'; why: string } // development build
  | { s: 'idle' } // up to date
  | { s: 'checking' }
  | { s: 'downloading'; version: string; percent: number }
  | { s: 'ready'; version: string } // downloaded: restart to install
  | { s: 'error' }

export interface ShipCommitResult {
  committed: boolean
  output: string
}

export interface ShaderPackInfo {
  name: string
  path: string
}

/** A shader pack's files as main reads them: the zip itself, or the files of a folder by path in it. */
export interface ShaderPackFiles {
  zip?: Uint8Array
  files?: Record<string, Uint8Array>
  /** The player's saved choices for the pack: the text of `<pack>.txt`, or ''. */
  options: string
}

export const RenderCopyImageSchema = z.object({
  data: NonEmptyBytes
})
export const RenderSaveImageSchema = z.object({
  defaultName: z.string().min(1).max(200),
  format: RenderImageFormatSchema,
  data: NonEmptyBytes
})
export const MaterialsSaveSchema = z.object({
  defaultName: z.string().min(1).max(200),
  format: z.enum(['csv', 'txt']),
  text: z.string()
})
export type MaterialsFormat = z.infer<typeof MaterialsSaveSchema>['format']
export const RenderSaveBatchSchema = z.object({
  files: z
    .array(
      z.object({
        name: z
          .string()
          .min(1)
          .max(200)
          .refine(
            (n) => !n.includes('/') && !n.includes('\\') && !n.includes('..'),
            'Invalid filename'
          ),
        data: NonEmptyBytes
      })
    )
    .min(1)
    .max(32)
})
export const RenderSaveBuildPreviewSchema = z.object({
  build: z.string().min(1),
  versionPath: RepoPath,
  kind: z.enum(['thumbnail', 'sheet']),
  data: NonEmptyBytes
})

export interface WindowState {
  maximized: boolean
}

export interface StudioApi {
  window: {
    /** True on Windows and Linux where the renderer draws caption buttons in the title bar; false on macOS. */
    controls: boolean
    state(): Promise<WindowState>
    minimize(): Promise<void>
    toggleMaximize(): Promise<void>
    close(): Promise<void>
    onState(cb: (s: WindowState) => void): () => void
  }
  setup: {
    suggestion(): Promise<string>
    prepare(): Promise<void>
    progress(progress: SetupProgress): Promise<Settings>
    pickFile(kind: GameFile, defaultPath: string): Promise<string | null>
  }
  availability: {
    get(refresh?: boolean): Promise<Availability>
    onChanged(cb: () => void): () => void
  }
  workspace: {
    pick(defaultPath: string): Promise<string | null>
    open(): Promise<void> // the workspace folder in Explorer
    bootstrap(): Promise<void>
    preview(request: ImportRequest): Promise<ImportPreview>
    import(id: string): Promise<string>
    cancel(): Promise<void>
    recover(destination: string): Promise<void>
    state(): Promise<ImportState>
    onState(cb: (s: ImportState) => void): () => void
  }
  runtime: {
    delivery(): Promise<RuntimeDelivery>
    state(): Promise<RuntimeState>
    diagnose(): Promise<RuntimeDiagnostics>
    install(action: RuntimeAction): Promise<void>
    cancel(): Promise<void>
    identity(name: string, email: string): Promise<void>
    onState(cb: (s: RuntimeState) => void): () => void
  }
  settings: {
    get(): Promise<Settings>
    set(s: Settings): Promise<Settings>
    checkPaths(): Promise<PathCheck[]>
    detected(): Promise<Detected>
    onChanged(cb: (s: Settings) => void): () => void // saved outside the renderer (UI scale keys)
  }
  builds: {
    create(name: string, minecraftVersion?: string): Promise<string>
    upgrade(name: string, version: string): Promise<void>
    list(): Promise<BuildSummary[]>
    onChanged(cb: (event: BuildsChangedEvent) => void): () => void
    deleteVersion(path: string): Promise<void> // the .litematic and its _3d/ renders, to the Recycle Bin
    setMainVersion(build: string, path: string | null): Promise<void> // null: the newest version again
    rename(name: string, to: string): Promise<string>
    archive(name: string): Promise<string> // out/ to the Recycle Bin, the sources to builds/_archive/
    outSize(name: string): Promise<number>
  }
  minecraft: {
    installations(): Promise<{ version: string; jar: string }[]>
    pack(version?: string): Promise<{ url: string }>
  }
  schematic: {
    choose(build?: string, minecraftVersion?: string): Promise<SchematicSession | null>
    inspect(id: string, position: BlockCoordinates): Promise<SchematicInspection>
    commit(input: SchematicCommit): Promise<{ build: string; part?: string }>
    cancel(id: string): Promise<void>
  }
  jobs: {
    run(spec: JobSpec): Promise<number>
    cancel(id: number): Promise<void>
    list(): Promise<Job[]>
    onUpdate(cb: (u: JobUpdate) => void): () => void
  }
  review: {
    list(build: string): Promise<ReviewRound[]>
    save(
      round: ContractRequest<'review:save'>['round'],
      requestId: ContractRequest<'review:save'>['requestId']
    ): Promise<ContractResponse<'review:save'>> // main numbers the round
    cancel(requestId: string): Promise<void> // the agent's request_review returns without a round
    pending(): Promise<ReviewRequest[]>
    onRequest(cb: (r: ReviewRequest) => void): () => void
    onClosed(cb: (id: string) => void): () => void
  }
  design: {
    read(build: string): Promise<string> // DESIGN.md, '' when there is none
    write(build: string, base: string, md: string): Promise<void> // refused if Status changed or base is stale
    reveal(build: string): Promise<void> // reveals DESIGN.md (or the build folder) in the OS file manager
  }
  ship: {
    finalize(job: number, targetDir?: string): Promise<string> // copies the ship job's staged final into targetDir or the schematics folder
    results(build: string, title: string, rows: [string, string][]): Promise<void> // a table in the DESIGN.md log
    commit(build: string, message: string): Promise<ShipCommitResult> // git, builds/<name> only; succeeds cleanly if nothing changed
    reveal(path: string): Promise<void>
  }
  render: {
    copyImage(data: Uint8Array): Promise<void>
    saveImage(
      defaultName: string,
      format: RenderImageFormat,
      data: Uint8Array
    ): Promise<string | null>
    saveBatch(
      files: { name: string; data: Uint8Array }[]
    ): Promise<{ dir: string; count: number } | null>
    saveBuildPreview(
      build: string,
      versionPath: string,
      kind: 'thumbnail' | 'sheet',
      data: Uint8Array
    ): Promise<string>
    views(path: string): Promise<string[]> // the single views of a sheet.png, then the sheet itself
    reveal(path: string): Promise<void>
    shaderPacks(): Promise<ShaderPackInfo[]> // the packs in the player's launchers, and those added here
    readShaderPack(path: string): Promise<ShaderPackFiles>
    addShaderPack(): Promise<ShaderPackInfo | null> // asks for a .zip; null when canceled
  }
  pictures: {
    list(build: string, version: string): Promise<ProjectPicture[]> // newest first, Render Studio's before the engine's
    save(
      build: string,
      version: string,
      name: string,
      format: RenderImageFormat,
      data: Uint8Array<ArrayBuffer>
    ): Promise<string>
  }
  account: {
    state(refresh?: boolean): Promise<SiteState>
    signIn(action: 'start' | 'reopen' | 'cancel'): Promise<void>
    signOut(): Promise<void>
    onState(cb: (s: SiteState) => void): () => void
  }
  publish: {
    tags(query: string): Promise<string[]>
    read(build: string, refresh?: boolean): Promise<PublishInfo> // refresh: ask the website about the published build
    saveForm(build: string, form: PublishForm): Promise<void>
    start(
      build: string,
      version: string,
      form: PublishForm,
      images: Uint8Array<ArrayBuffer>[]
    ): Promise<void>
    stop(build: string): Promise<void>
    retry(build: string): Promise<void>
    remove(build: string): Promise<void> // takes the page off the website
    runs(): Promise<PublishRun[]>
    onRun(cb: (run: PublishRun) => void): () => void
  }
  app: {
    report(s: AppState): void
    onShow(cb: (v: { path: string; build: string }) => void): () => void // MCP show(path)
    onSheet(cb: (v: { paths: string[]; build: string }) => void): () => void // the agent's show_sheet(paths)
  }
  updater: {
    get(): Promise<{ version: string; state: UpdateState }> // version: the running app's
    check(): Promise<void>
    install(): Promise<void> // quits, installs the downloaded version, relaunches
    notices(): Promise<void> // opens THIRD_PARTY_NOTICES.txt
    onState(cb: (s: UpdateState) => void): () => void
  }
  agent: {
    diagnose(): Promise<ProviderDiagnostic[]>
    install(tool: ProviderInstall): Promise<void>
    login(): Promise<void>
    cancelLogin(): Promise<void>
    /** For the server in `opencodeUrl`; kept encrypted, so only whether there is one comes back. Empty forgets it. */
    setOpencodePassword(password: string): Promise<void>
    hasOpencodePassword(): Promise<boolean>
    send(thread: string, a: AgentSend): Promise<string | undefined>
    interrupt(thread: string): Promise<void>
    close(thread: string): Promise<void> // ends the thread's live session; it stays resumable
    // changes the live session too
    configure(
      thread: string,
      model: string | null,
      effort: Effort | null,
      speed: string | null
    ): Promise<void>
    setMode(thread: string, mode: AgentMode): Promise<void>
    state(): Promise<{ primary: AgentState; threads: Record<string, AgentState> }>
    pending(): Promise<{ thread: string; ask: PermissionAsk }[]>
    permit(thread: string, p: Permit): Promise<void>
    sessions(build: string): Promise<AgentSession[]> // every provider's, tagged with the build, newest first
    history(ref: SessionRef): Promise<AgentMsg[]>
    historyPage(
      ref: SessionRef,
      opts?: { cursor?: string | null; limit?: number }
    ): Promise<HistoryPage>
    toolOutput(id: string, opts?: { offset?: number; limit?: number }): Promise<ToolOutputChunk>
    copyToolOutput(id: string): Promise<void>
    exportToolOutput(req: ToolOutputExportRequest): Promise<string | null>
    fork(ref: SessionRef, build: string, point?: string): Promise<SessionRef>
    rewindPoints(ref: SessionRef, build?: string): Promise<AgentRewindPoint[]>
    rewindPreview(ref: SessionRef, build: string, point: string): Promise<AgentRewindPreview>
    rewind(
      ref: SessionRef,
      build: string,
      point: string,
      files: string[] | null
    ): Promise<SessionRef | null>
    rename(ref: SessionRef, title: string): Promise<void>
    remove(ref: SessionRef): Promise<void> // Claude deletes the transcript, Codex archives the thread
    models(provider: Provider): Promise<AgentModel[]>
    limits(provider: Provider): Promise<ProviderUsage>
    commands(provider: Provider, thread: string | null): Promise<AgentCommand[]>
    mcp(thread: string): Promise<McpStatus[]> // [] until the thread has a live session
    mcpToggle(thread: string, name: string, enabled: boolean): Promise<void>
    attach(build: string, name: string, file: File): Promise<string> // builds/<b>/attachments/…
    onMsg(cb: (e: ThreadEvent<AgentMsg>) => void): () => void
    onState(cb: (e: ThreadEvent<AgentState>) => void): () => void
    onAsk(cb: (e: ThreadEvent<PermissionAsk | { done: string }>) => void): () => void
  }
  variants: {
    start(v: VariantStart): Promise<void>
    send(build: string, lane: string, text: string): Promise<void>
    interrupt(build: string, lane: string): Promise<void>
    close(build: string): Promise<void>
    state(): Promise<LaneEvent<AgentState>[]>
    pending(): Promise<LaneEvent<PermissionAsk>[]>
    permit(build: string, lane: string, p: Permit): Promise<void>
    onMsg(cb: (e: LaneEvent<AgentMsg>) => void): () => void
    onState(cb: (e: LaneEvent<AgentState>) => void): () => void
    onAsk(cb: (e: LaneEvent<PermissionAsk | { done: string }>) => void): () => void
    onAct(cb: (e: VariantAct) => void): () => void
  }
  refs: {
    list(build: string): Promise<Ref[]>
    add(build: string, ref: RefAdd): Promise<Ref>
    update(build: string, id: string, patch: RefUpdate): Promise<Ref>
    remove(build: string, id: string): Promise<void> // its image to the Recycle Bin
  }
  blocks: {
    /** Every block of a Minecraft version; null without build tools or for a version they do not know. */
    list(minecraftVersion: string): Promise<BlockInfo[] | null>
  }
  materials: {
    /** Asks where to save; the saved path, or null when canceled. */
    save(defaultName: string, format: MaterialsFormat, text: string): Promise<string | null>
  }
  edits: {
    read(build: string): Promise<EditsFile | null>
    save(build: string, edits: EditsFile): Promise<void> // no cells removes the file
  }
  site: {
    worlds(): Promise<{ name: string; path: string }[]> // saves folders with a level.dat
    pick(): Promise<string | null>
    inspect(world: string): Promise<WorldInfo>
    readMeta(build: string): Promise<SitePlacement | null>
    saveMeta(
      build: string,
      placement: SitePlacement,
      updateBuildOrigin?: boolean
    ): Promise<{ originUpdated: boolean }>
    onSaved(cb: (v: { build: string; placement: SitePlacement }) => void): () => void // the agent's save_location
  }
  bridge: {
    call<M extends BridgeMethod>(
      method: M,
      params?: BridgeMethods[M]['params'],
      onProgress?: (progress: BridgeProgress) => void,
      minecraftVersion?: string
    ): Promise<BridgeMethods[M]['result']>
    log(): Promise<string[]>
  }
  /** Dev performance numbers; main answers only in development. */
  perf: {
    sample(): Promise<PerfSample>
    /** Preload script evaluation timing in the renderer process timeline. */
    preload?: PreloadPerfTiming
  }
}

export interface PreloadPerfTiming {
  startMs: number
  endMs: number
  durationMs: number
}

export interface PerfIpcChannel {
  count: number
  totalMs: number
  maxMs: number
  bytes: number
}

export interface PerfProcess {
  /** Electron's process type: Browser (main), Tab (renderer), GPU, Utility, ... */
  type: string
  name?: string
  pid: number
  /** CPU % since the previous sample (one core = 100). */
  cpu: number
  /** Working set and private bytes, KB. */
  workingSetKB: number
  privateKB?: number
}

export interface PerfSample {
  /** ms since the main process started. */
  uptime: number
  /** Boot milestones, ms since the main process started. */
  marks: Record<string, number>
  processes: PerfProcess[]
  /** Main process heap, bytes. */
  mainHeapUsed: number
  /** Per-channel IPC call count, timing and serialized response bytes since launch. */
  ipc?: Record<string, PerfIpcChannel>
}

export type Channel =
  | ContractChannel
  | 'window:state'
  | 'window:minimize'
  | 'window:toggleMaximize'
  | 'window:close'
  | 'setup:suggestion'
  | 'setup:prepare'
  | 'runtime:delivery'
  | 'setup:progress'
  | 'setup:pickFile'
  | 'availability:get'
  | 'workspace:pick'
  | 'workspace:open'
  | 'workspace:bootstrap'
  | 'workspace:preview'
  | 'workspace:import'
  | 'workspace:cancel'
  | 'workspace:recover'
  | 'workspace:state'
  | 'builds:create'
  | 'builds:upgrade'
  | 'minecraft:installations'
  | 'minecraft:pack'
  | 'schematic:choose'
  | 'schematic:inspect'
  | 'schematic:commit'
  | 'schematic:cancel'
  | 'settings:get'
  | 'runtime:state'
  | 'runtime:diagnose'
  | 'runtime:install'
  | 'runtime:cancel'
  | 'runtime:identity'
  | 'settings:set'
  | 'settings:checkPaths'
  | 'settings:detected'
  | 'builds:list'
  | 'builds:deleteVersion'
  | 'builds:setMainVersion'
  | 'builds:rename'
  | 'builds:archive'
  | 'builds:outSize'
  | 'jobs:run'
  | 'jobs:cancel'
  | 'jobs:list'
  | 'review:list'
  | 'review:cancel'
  | 'review:pending'
  | 'design:read'
  | 'design:write'
  | 'design:reveal'
  | 'ship:finalize'
  | 'ship:results'
  | 'ship:commit'
  | 'ship:reveal'
  | 'render:copyImage'
  | 'render:saveImage'
  | 'render:saveBatch'
  | 'render:saveBuildPreview'
  | 'render:views'
  | 'render:reveal'
  | 'render:shaderPacks'
  | 'render:readShaderPack'
  | 'render:addShaderPack'
  | 'app:report'
  | 'updater:get'
  | 'updater:check'
  | 'updater:notices'
  | 'updater:install'
  | 'refs:list'
  | 'refs:add'
  | 'refs:update'
  | 'refs:remove'
  | 'blocks:list'
  | 'materials:save'
  | 'edits:read'
  | 'edits:save'
  | 'site:worlds'
  | 'site:pick'
  | 'site:inspect'
  | 'site:readMeta'
  | 'site:saveMeta'
  | 'bridge:call'
  | 'bridge:log'
  | 'agent:send'
  | 'agent:diagnose'
  | 'agent:install'
  | 'agent:login'
  | 'agent:cancelLogin'
  | 'agent:setOpencodePassword'
  | 'agent:hasOpencodePassword'
  | 'agent:interrupt'
  | 'agent:close'
  | 'agent:configure'
  | 'agent:state'
  | 'agent:pending'
  | 'agent:permit'
  | 'agent:sessions'
  | 'agent:history'
  | 'agent:historyPage'
  | 'agent:toolOutput'
  | 'agent:copyToolOutput'
  | 'agent:exportToolOutput'
  | 'agent:fork'
  | 'agent:rewindPoints'
  | 'agent:rewindPreview'
  | 'agent:rewind'
  | 'agent:rename'
  | 'agent:models'
  | 'agent:limits'
  | 'agent:setMode'
  | 'agent:remove'
  | 'agent:commands'
  | 'agent:mcp'
  | 'agent:mcpToggle'
  | 'agent:attach'
  | 'variants:start'
  | 'variants:send'
  | 'variants:interrupt'
  | 'variants:close'
  | 'variants:state'
  | 'variants:pending'
  | 'variants:permit'
  | 'perf:sample'
