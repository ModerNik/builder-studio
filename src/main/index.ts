import { app, BrowserWindow, nativeTheme, net, safeStorage, shell } from 'electron'
import { delimiter, join, relative, resolve } from 'path'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { type Settings, type AppState, type JobUpdate, UI_SCALES } from '@shared/api'
import { PythonBridge } from './engine/bridge'
import { JobService } from './engine/jobs'
import {
  createBuildDeltaEvent,
  draftMinecraftVersion,
  listBuilds,
  ProjectService
} from './workspace/projects'
import { disposeWorldPool, getWorldPool, handleProtocols, registerSchemes } from './app/protocols'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { ReviewQueue } from './workspace/review'
import { listWorlds, savesDirs, type World } from './workspace/site'
import { ReviewService } from './services/review-service'
import { validateExportDir } from './workspace/ship'
import {
  getSettings,
  projectSettings,
  pythonEnv,
  resolved,
  setDevBaseUserData,
  setSettings
} from './app/settings'
import { loadDevEnv } from './app/dev-env'
import { startMcp, type McpDeps } from './agent/mcp'
import { batchDeltas } from './agent/delta-batch'
import { agentResources } from './agent/agent-resources'
import { OrchestratorService } from './agent/orchestrator'
import { VariantService } from './agent/variants'
import { startUpdater } from './app/updater'
import { ProviderAgent } from './agent/provider-agent'
import { toolPath } from './workspace/paths'
import {
  browserCheck,
  command,
  compressTools,
  engineCheck,
  installedGit,
  packCheck,
  packagedSource,
  RuntimeService
} from './runtime/runtime'
import { validateWorkspace } from './workspace/workspace'
import { ImportService } from './workspace/imports'
import { SchematicImports } from './workspace/schematic-import'
import { AvailabilityService } from './runtime/availability'
import { removeRegionCopies } from './world/world-reader'
import { protectedStorage } from './runtime/setup'
import { createHandle, pickPath } from './ipc/guard'
import { registerSetup } from './ipc/setup'
import { registerWorkspace } from './ipc/workspace'
import { registerReview } from './ipc/review'
import { registerAgent } from './ipc/agent'
import { registerVariants } from './ipc/variants'
import { registerRefs } from './ipc/refs'
import { registerEditor } from './ipc/editor'
import { registerRender } from './ipc/render'
import { createPublishServices, registerPublish } from './ipc/publish'
import { website } from './publish/record'
import { TokenStore } from './publish/token-store'
import { perfMark } from './app/perf'

perfMark('main-entry')

registerSchemes()

if (!app.isPackaged && !process.env['VITEST']) {
  setDevBaseUserData(app.getPath('userData'))
  loadDevEnv(app.getAppPath())
  if (process.env['BS_SITE_URL']) website.origin = new URL(process.env['BS_SITE_URL']).origin
}

// BS_USER_DATA=out/test-profile runs on an isolated profile (cookies, cache, local writes) while inheriting
// the default profile's settings and `.env*` unless BS_CLEAN_PROFILE=1; set before anything below reads userData.
if (process.env['BS_USER_DATA']) app.setPath('userData', resolve(process.env['BS_USER_DATA']))

// One app per profile: a second launch exits here and the running app's window comes forward instead.
// Installed builds only, so a development run can start next to the installed app.
if (app.isPackaged && !app.requestSingleInstanceLock()) app.exit()

const state = {
  win: null as BrowserWindow | null,
  appState: null as AppState | null,
  workspaceBusy: false,
  buildOperations: 0,
  preparing: undefined as Promise<void> | undefined,
  preparation: undefined as AbortController | undefined
}
const broadcast = (channel: string, payload?: unknown): void =>
  state.win?.webContents.send(channel, payload)

const jobs = new JobService((u: JobUpdate) => {
  broadcast('jobs:update', u)
  if (u.kind === 'end') {
    const job = jobs.list().find((j) => j.id === u.id)
    if (job?.spec.build)
      void projects.notifyBuild(resolved().workspace, job.spec.build, ['summary', 'out'])
  }
})
const bridge = new PythonBridge()
const partsBridge = new PythonBridge()
const versionBridges = new Map<string, PythonBridge>()

function bridgeFor(method: string, version?: string): PythonBridge {
  const parts = ['parts', 'part_file', 'part_colors'].includes(method)
  if (!version) return parts ? partsBridge : bridge
  const key = `${version}:${parts}`
  const existing = versionBridges.get(key)
  if (existing) {
    versionBridges.delete(key)
    versionBridges.set(key, existing)
    return existing
  }
  for (const [id, worker] of versionBridges) {
    if (versionBridges.size < 4) break
    if (!worker.busy) {
      worker.dispose()
      versionBridges.delete(id)
    }
  }
  const worker = new PythonBridge(() => resolved(getSettings(), version))
  versionBridges.set(key, worker)
  return worker
}
const disposeBridges = (): void => {
  bridge.dispose()
  partsBridge.dispose()
  for (const worker of versionBridges.values()) worker.dispose()
  versionBridges.clear()
}
const front = (): void => {
  if (state.win?.isMinimized()) state.win.restore()
  state.win?.focus()
}
app.on('second-instance', front)
const projects = new ProjectService((event) => broadcast('builds:changed', event))
const reviews = new ReviewQueue(
  (req) => {
    broadcast('review:request', req)
    front()
  },
  (id) => broadcast('review:closed', id)
)
const reviewService = new ReviewService({
  workspace: () => resolved().workspace,
  queue: reviews,
  onBuildChanged: async (repo, build, areas) => {
    broadcast('builds:changed', await createBuildDeltaEvent(repo, build, areas))
  }
})
const toolDeps: McpDeps = {
  show: async (path, build) => {
    workspaceReady()
    await availability.requireFor(
      resolved(getSettings(), draftMinecraftVersion(resolved().workspace, path)),
      'viewer'
    )
    workspaceReady()
    toolPath(resolved().workspace, path)
    broadcast('app:show', { path, build })
  },
  sheet: async (paths, build) => {
    workspaceReady()
    await availability.require('browse')
    workspaceReady()
    for (const path of paths)
      if (!existsSync(toolPath(resolved().workspace, path)))
        throw new Error(`no such file: ${path}`)
    broadcast('app:sheet', { paths, build })
  },
  status: () => ({
    open: state.appState,
    jobs: jobs
      .list()
      .filter((j) => j.state === 'running')
      .map((j) => ({ id: j.id, build: j.spec.build, part: j.spec.part, stage: j.stage })),
    reviews: reviewService.pendingReviews()
  }),
  versions: async (build) => {
    workspaceReady()
    await availability.require('browse')
    workspaceReady()
    return reviewService.listVersions(build)
  },
  ask: (req, signal) => {
    workspaceReady()
    return availability.require('viewer').then(() => {
      workspaceReady()
      return reviewService.askReview(req, signal)
    })
  },
  requestReview: async (req, signal) => {
    workspaceReady()
    await availability.require('viewer')
    workspaceReady()
    return reviewService.requestReview(req, signal)
  },
  logRound: async (build, markdown) => {
    workspaceReady()
    await availability.require('browse')
    workspaceReady()
    await reviewService.logRound({ build, markdown })
  },
  get orchestrator() {
    return orchestrator
  },
  build: {
    settings: () => resolved(),
    ready: async (feature, settings) => {
      workspaceReady()
      await availability.requireFor(settings, feature)
      workspaceReady()
    },
    runtimeIdle: () => {
      if (runtime.state.busy || state.preparing)
        throw new Error('Wait for runtime installation to finish')
    },
    trash: (path) => trash(path),
    design: reviewService,
    versions: (build) => reviewService.listVersions(build),
    worlds: () => worlds(),
    get terrain() {
      return getWorldPool()
    },
    bridge: (build, method, params) =>
      bridgeFor(method, projectSettings(build).minecraftVersion).call(method, params) as never,
    get variants() {
      return variants
    },
    broadcast
  }
}
const agentDeps = {
  settings: () => resolved(),
  projectSettings,
  addRule: (build: string, rule: string) => {
    const s = getSettings()
    const rules = s.agentAllow[build] ?? []
    if (!rules.includes(rule))
      setSettings({ ...s, agentAllow: { ...s.agentAllow, [build]: [...rules, rule] } })
  },
  tools: toolDeps
}
const authStates = new Map<string, string>()
const streamed = batchDeltas(broadcast)
const agent = new ProviderAgent(
  {
    ...agentDeps,
    emit: (channel, payload) => {
      orchestrator.observe(channel, payload as { thread: string | null; data: unknown })
      streamed(channel, payload)
      const { thread, data } = payload as { thread: string | null; data: unknown }
      if (channel === 'agent:state' && thread === null) {
        const state = data as { provider: string; auth: string | null; error: string | null }
        const next = JSON.stringify([state.auth, state.error])
        const before = authStates.get(state.provider) ?? JSON.stringify([null, null])
        authStates.set(state.provider, next)
        if (before !== next) {
          availability.invalidateAi()
          orchestrator.invalidateCache()
        }
      }
    }
  },
  join(app.getPath('userData'), 'providers'),
  (url) => shell.openExternal(url),
  (origin) =>
    new TokenStore(join(app.getPath('userData'), 'opencode-password.bin'), safeStorage, origin)
)
const orchestrator = new OrchestratorService({
  settings: () => resolved(),
  ready: async (feature, settings) => {
    workspaceReady()
    await availability.requireFor(settings, feature)
    workspaceReady()
  },
  runtimeIdle: () => {
    if (runtime.state.busy || state.preparing)
      throw new Error('Wait for runtime installation to finish')
  },
  openBuild: () => state.appState?.build ?? null,
  listBuilds: async () => (await listBuilds(resolved().workspace)).map((b) => b.name),
  emit: (channel, payload) => streamed(channel, payload),
  agent
})
const variants = new VariantService(
  (build, lane, provider, emit) => agent.lane(build, lane, provider, emit),
  () => agent.selected,
  streamed,
  () => getSettings().variantCap
)

const publishing = createPublishServices(broadcast, (build) => {
  void projects.notifyBuild(resolved().workspace, build, ['summary'])
})

const servicesIdle = (): void => {
  workspaceReady()
  if (state.buildOperations) throw new Error('Wait for the build change in progress to finish')
  if (publishing.publisher.busy())
    throw new Error('Wait for the build to finish publishing, or stop it first')
  if (
    jobs.list().some((j) => j.state === 'running') ||
    agent.busy() ||
    variants.busy() ||
    reviews.list().length
  )
    throw new Error(
      'Stop running agents, variants and jobs, and finish reviews/sign-in before continuing'
    )
}
const workspaceReady = (): void => {
  if (state.workspaceBusy)
    throw new Error('Wait for the workspace operation to finish, or cancel the import')
}
const imports = new ImportService(
  (destination) => protectedStorage(resolved(), app.getPath('userData'), destination),
  (s) => broadcast('workspace:state', s)
)
const schematicImports = new SchematicImports({
  settings: resolved,
  env: pythonEnv,
  target: (build, version) => (build ? projectSettings(build) : resolved(getSettings(), version)),
  chooseFile: () =>
    pickPath(state.win, {
      title: 'Choose a schematic',
      properties: ['openFile'],
      filters: [
        { name: 'Minecraft schematics', extensions: ['litematic', 'schem', 'nbt', 'schematic'] }
      ]
    })
})
/** Moves or replaces the whole workspace, so nothing else may run. Work on one build uses buildOperation. */
const workspaceOperation = async <T>(fn: () => Promise<T>): Promise<T> => {
  servicesIdle()
  if (runtime.state.busy) throw new Error('Wait for runtime installation to finish')
  agent.closeAll()
  variants.park(() => true)
  state.workspaceBusy = true
  try {
    await projects.dispose()
    disposeBridges()
    return await fn()
  } finally {
    try {
      await projects.watch(resolved().workspace)
    } finally {
      state.workspaceBusy = false
      broadcast('builds:changed', { kind: 'full', reason: 'workspace-operation' })
    }
  }
}
let buildQueue: Promise<unknown> = Promise.resolve()
/** Creates or changes one build while the others keep working. Queued: names, folders and Git setup are shared. */
const buildOperation = async <T>(fn: () => Promise<T>): Promise<T> => {
  workspaceReady()
  if (runtime.state.busy) throw new Error('Wait for runtime installation to finish')
  const { workspace } = resolved()
  const watched = existsSync(join(workspace, 'builds'))
  state.buildOperations++
  const run = buildQueue.then(fn)
  buildQueue = run.catch(() => {})
  try {
    return await run
  } finally {
    state.buildOperations--
    // the watcher starts only once builds/ exists
    if (!watched) await projects.watch(workspace)
    broadcast('builds:changed', { kind: 'full', reason: 'workspace-operation' })
  }
}
const source = packagedSource(
  app.isPackaged
    ? join(process.resourcesPath, 'runtime-delivery')
    : join(app.getAppPath(), 'out/runtime/delivery'),
  app.getVersion(),
  (url, options) => net.fetch(url, options)
)
const managedHome = (): string => join(app.getPath('userData'), 'runtime')
const runtime = new RuntimeService({
  settings: () => resolved(),
  save: (s) => {
    const before = resolved()
    const next = { ...getSettings() }
    // Keep automatic folder and launcher detection automatic after installing tools.
    for (const key of ['runtime', 'python', 'previousRuntime', 'git', 'browser'] as const)
      if (s[key] !== before[key]) next[key] = s[key]
    setSettings(next)
    disposeBridges()
    agent.reset()
    variants.park(() => true)
    availability.invalidate(true, true)
  },
  idle: servicesIdle,
  home: managedHome,
  extractScript: app.isPackaged
    ? join(process.resourcesPath, 'runtime/extract.ps1')
    : join(app.getAppPath(), 'runtime/extract.ps1'),
  appVersion: app.getVersion(),
  ...source,
  emit: (s) => {
    broadcast('runtime:state', { ...s, busy: s.busy || !!state.preparing })
    if (!s.busy) availability.invalidate(true, true)
  }
})

const protectedPaths = (s: Settings): string[] => protectedStorage(s, app.getPath('userData'))
const diagnosticEnv = (s: Settings): NodeJS.ProcessEnv => {
  const env = pythonEnv(s)
  return {
    ...env,
    PYTHONPATH: env.PYTHONPATH?.split(delimiter)
      .filter((p) => p !== s.workspace)
      .join(delimiter)
  }
}
const fileStamp = (path: string): string => {
  try {
    const { size, mtimeMs } = statSync(path)
    return `${size}:${mtimeMs}`
  } catch {
    return '-'
  }
}
const passesFile = (): string => join(app.getPath('userData'), 'availability.json')
const availability = new AvailabilityService({
  settings: () => resolved(),
  changed: () => broadcast('availability:changed'),
  // Python, headless Chromium and the pack check cost seconds of CPU: a pass is reused on the next launch
  // while the app version and these files are unchanged.
  // shortcut: a development interpreter's pip installs don't touch python.exe; Settings → re-check covers it.
  fingerprint: (requirement, s) =>
    requirement === 'engine' || requirement === 'browser'
      ? [
          app.getVersion(),
          fileStamp(s.python),
          fileStamp(join(s.runtime, 'runtime.json')),
          fileStamp(s.browser)
        ].join()
      : requirement === 'pack'
        ? [app.getVersion(), fileStamp(s.pack)].join()
        : undefined,
  store: {
    read: () => JSON.parse(readFileSync(passesFile(), 'utf8')),
    write: (passes) => writeFileSync(passesFile(), JSON.stringify(passes))
  },
  probe: async (requirement, s) => {
    switch (requirement) {
      case 'workspace':
        return validateWorkspace(s.workspace, protectedPaths(s))
      case 'engine':
        return engineCheck(s, diagnosticEnv(s))
      case 'browser':
        return browserCheck(s, undefined, false, diagnosticEnv(s))
      case 'pack':
        return packCheck(s, diagnosticEnv(s))
      case 'export':
        return validateExportDir(s.schematics)
      case 'ai': {
        const [check] = await agent.diagnose(s.provider)
        if (!check.ok) throw new Error(check.detail)
        return check.detail
      }
      case 'git': {
        const git = installedGit(s.git)
        if (!git) throw new Error('Install portable Git in Runtime settings')
        return command(git, ['--version'], { timeout: 10000 })
      }
      case 'identity': {
        const git = installedGit(s.git)
        if (!git || !s.workspace) throw new Error('Select a workspace and install Git')
        const root = await command(git, ['rev-parse', '--show-toplevel'], {
          cwd: s.workspace,
          timeout: 10000
        })
        if (relative(s.workspace, root))
          throw new Error(
            'Initialize workspace Git in Settings before committing; a parent repository cannot own this workspace'
          )
        const name = await command(git, ['config', 'user.name'], {
          cwd: s.workspace,
          timeout: 10000
        })
        const email = await command(git, ['config', 'user.email'], {
          cwd: s.workspace,
          timeout: 10000
        })
        if (!name || !email) throw new Error('Save workspace commit identity in Runtime settings')
        return `${name} <${email}>`
      }
    }
  }
})

const saveSettings = (s: Settings, checked = false): Settings => {
  const old = resolved()
  const next = resolved(s)
  const changed =
    (
      [
        'workspace',
        'resources',
        'runtime',
        'runtimeHome',
        'browser',
        'git',
        'cache',
        'assets',
        'python',
        'pack',
        'jar',
        'schematics',
        'saves',
        'claude'
      ] as const
    ).some((key) => old[key] !== next[key]) ||
    old.minecraftVersion !== next.minecraftVersion ||
    JSON.stringify(old.minecraftFiles) !== JSON.stringify(next.minecraftFiles)
  if (changed && !checked) servicesIdle()
  // choosing another provider only decides where the next thread runs
  const providerChanged = old.provider !== next.provider
  const programChanged = (
    ['codex', 'opencode', 'opencodeUrl', 'gitBash', 'ollamaEndpoint', 'ollamaModel'] as const
  ).some((key) => old[key] !== next[key])
  const variantsOff = old.experimental.variants && !next.experimental.variants
  if (variantsOff && variants.busy())
    throw new Error('Stop the running variants before turning Variants off.')
  if (programChanged && (agent.busy() || variants.busy() || reviews.list().length))
    throw new Error(
      'Stop running agents and variants, and finish reviews/sign-in before changing provider programs.'
    )
  // the Always rules change while the form is open: the form never owns them
  const saved = setSettings({
    ...s,
    agentAllow: old.workspace === next.workspace ? getSettings().agentAllow : {}
  })
  applyTheme()
  // paths and the Minecraft version key every check; the provider settings key the AI check
  if (changed) availability.invalidate(true, true)
  else if (providerChanged || programChanged) broadcast('availability:changed')
  const now = resolved()
  if (programChanged || changed) {
    agent.reset()
    orchestrator.invalidateCache()
    variants.park(() => true)
  } else if (providerChanged) agent.select()
  if (variantsOff) variants.park(() => true)
  if (changed) disposeBridges()
  if (old.workspace !== now.workspace) {
    agent.closeAll()
    variants.reset()
    jobs.clear()
    state.appState = null
    if (!state.workspaceBusy) void projects.watch(now.workspace)
    broadcast('builds:changed', { kind: 'full', reason: 'workspace-switch' })
  }
  return saved
}

/** The saves the Location screen offers. */
const worlds = (): Promise<World[]> =>
  listWorlds([
    ...new Set(
      [resolved().saves, ...savesDirs(resolved().schematics, app.getPath('appData'))].filter(
        Boolean
      )
    )
  ])

const trash = (p: string): Promise<void> => shell.trashItem(p)
const idle = (build: string): void => {
  if (jobs.list().some((j) => j.state === 'running' && j.spec.build === build))
    throw new Error(`a job is running on ${build}`)
  if (publishing.publisher.busy(build))
    throw new Error(`Wait for ${build} to finish publishing, or stop it first`)
}
/** Nothing works on this build; other builds don't matter. */
const buildIdle = (build: string): void => {
  idle(build)
  if (
    agent.busyOn(build) ||
    variants.busy(build) ||
    reviews.list().some((review) => review.build === build)
  )
    throw new Error(`Wait for the agent, variants and reviews on ${build} to finish`)
}

const ctx = {
  state,
  broadcast,
  jobs,
  bridge,
  partsBridge,
  versionBridges,
  bridgeFor,
  projects,
  reviews,
  reviewService,
  agent,
  orchestrator,
  variants,
  servicesIdle,
  workspaceReady,
  imports,
  schematicImports,
  workspaceOperation,
  buildOperation,
  buildIdle,
  source,
  runtime,
  protectedPaths,
  diagnosticEnv,
  availability,
  saveSettings,
  idle,
  trash,
  worlds,
  publishing
}
export type IpcContext = typeof ctx

function registerIpc(): void {
  const handle = createHandle(ctx)
  for (const register of [
    registerSetup,
    registerWorkspace,
    registerReview,
    registerAgent,
    registerVariants,
    registerRefs,
    registerEditor,
    registerRender,
    registerPublish
  ])
    register(ctx, handle)
}

// Window background per theme: --surface-bg (renderer app/styles/main.css as sRGB)
const WINDOW_BG = {
  dark: '#121316',
  light: '#f2f2f3'
}
const windowBg = (): string => {
  const { theme } = getSettings().appearance
  const mode = theme === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : theme
  return WINDOW_BG[mode]
}
// themeSource also sets the renderer's prefers-color-scheme, which picks the CSS theme (renderer/public/theme.js)
function applyTheme(): void {
  if (nativeTheme.themeSource !== getSettings().appearance.theme)
    nativeTheme.themeSource = getSettings().appearance.theme
  paintChrome()
  state.win?.webContents.setZoomFactor(getSettings().appearance.scale)
}
// Ctrl - / + / 0 step the saved UI scale; before-input-event so focused editors and the 3D view can't swallow it
function zoomKeys(e: Electron.Event, input: Electron.Input): void {
  if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return
  const now = getSettings().appearance.scale
  const scale = ['=', '+'].includes(input.key)
    ? (UI_SCALES.find((s) => s > now + 0.001) ?? now)
    : ['-', '_'].includes(input.key)
      ? (UI_SCALES.findLast((s) => s < now - 0.001) ?? now)
      : input.key === '0'
        ? 1
        : undefined
  if (scale === undefined) return
  e.preventDefault()
  if (scale === now) return
  const s = getSettings()
  broadcast('settings:changed', setSettings({ ...s, appearance: { ...s.appearance, scale } }))
  applyTheme()
}
function paintChrome(): void {
  if (!state.win) return
  state.win.setBackgroundColor(windowBg())
}

function createWindow(): void {
  state.win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 360,
    minHeight: 480,
    show: false,
    backgroundColor: windowBg(),
    autoHideMenuBar: true,
    title: 'Builder Studio',
    // One bar: the Shell header is the title bar. Non-macOS renders caption buttons in the DOM so modals,
    // scrims and tooltips layer above them; macOS keeps native traffic lights with titleBarOverlay for env insets.
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? { titleBarOverlay: true, trafficLightPosition: { x: 14, y: 14 } }
      : {}),
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      zoomFactor: getSettings().appearance.scale
    }
  })
  const emitWindowState = (): void =>
    broadcast('window:state', { maximized: !!state.win?.isMaximized() })
  state.win.on('maximize', emitWindowState)
  state.win.on('unmaximize', emitWindowState)
  state.win.on('restore', emitWindowState)
  state.win.webContents.on('before-input-event', zoomKeys)
  perfMark('window-created')
  state.win.webContents.on('did-finish-load', () => perfMark('did-finish-load')) // perfMark keeps the first
  state.win.on('ready-to-show', () => {
    perfMark('ready-to-show')
    state.win?.show()
  })
  state.win.on('closed', () => (state.win = null))
  state.win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  state.win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(process.env['ELECTRON_RENDERER_URL'] ?? 'file:')) e.preventDefault()
  })
  perfMark('window-load')
  if (is.dev && process.env['ELECTRON_RENDERER_URL'])
    void state.win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else void state.win.loadFile(join(__dirname, '../renderer/index.html'))
}

async function reclaimDisk(): Promise<void> {
  const s = resolved()
  await removeRegionCopies(s.cache)
  await compressTools(s.runtimeHome || managedHome())
}

app.whenReady().then(() => {
  perfMark('app-ready')
  electronApp.setAppUserModelId('dev.builder-studio')
  app.on('browser-window-created', (_, w) => optimizer.watchWindowShortcuts(w))
  app.on('child-process-gone', (_event, details) => {
    if (details.type === 'GPU') {
      console.error('[gpu] child process gone:', details.reason, 'exitCode=', details.exitCode)
    }
  })
  handleProtocols()
  // versions up to 1.2.1 kept an Anthropic API key here; nothing can use or remove it any more
  rmSync(join(app.getPath('userData'), 'anthropic-key.bin'), { force: true })
  registerIpc()
  perfMark('ipc-ready')
  applyTheme()
  nativeTheme.on('updated', paintChrome)
  createWindow()
  // the watcher's first scan of builds/ waits for the window to paint; the renderer asks for the list itself
  state.win?.on('ready-to-show', () => void projects.watch(resolved().workspace))
  const mcp = startMcp(toolDeps, () => agentResources(resolved()).instructions)
  startUpdater((s) => broadcast('updater:state', s))
  void publishing.account.refresh()
  // a minute in, so it never competes with startup; development shares the installed app's folders
  if (app.isPackaged) setTimeout(() => void reclaimDisk(), 60_000)
  app.on('will-quit', () => {
    state.preparation?.abort()
    imports.cancel()
    runtime.cancel()
    disposeWorldPool()
    void agent.cancelLogin().catch(() => {})
    mcp.close()
    agent.dispose()
    variants.closeAll()
  })
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow())
})

app.on('window-all-closed', () => {
  jobs.dispose()
  publishing.publisher.dispose()
  disposeBridges()
  disposeWorldPool()
  void projects.dispose()
  if (process.platform !== 'darwin') app.quit()
})
