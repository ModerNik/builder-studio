import {
  dialog,
  ipcMain,
  shell,
  type BrowserWindow,
  type IpcMainInvokeEvent,
  type OpenDialogOptions
} from 'electron'
import { existsSync } from 'fs'
import { isAbsolute, resolve } from 'path'
import { z } from 'zod'
import type { Channel, Feature, JobSpec } from '@shared/api'
import { getSettings, projectSettings, resolved } from '../app/settings'
import { jobFeature } from '@shared/availability'
import { perfByteLength, perfEnabled, perfRecordIpc } from '../app/perf'
import type { IpcContext } from '../index'

export const none = z.undefined()

export async function pickPath(
  win: BrowserWindow | null,
  options: OpenDialogOptions
): Promise<string | null> {
  if (!win) return null
  const result = await dialog.showOpenDialog(win, options)
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

export class RecentPaths {
  private paths = new Set<string>()
  constructor(private limit = 50) {}
  add(path: string): void {
    const full = resolve(path)
    this.paths.delete(full)
    this.paths.add(full)
    if (this.paths.size > this.limit) this.paths.delete(this.paths.values().next().value!)
  }
  has(full: string): boolean {
    return this.paths.has(full)
  }
}

export async function revealPath(
  path: string,
  allow: (full: string) => 'file' | 'dir' | false,
  deniedMessage: string
): Promise<void> {
  if (!isAbsolute(path)) throw new Error('Reveal path must be absolute')
  const full = resolve(path)
  const kind = allow(full)
  if (!kind) throw new Error(deniedMessage)
  if (!existsSync(full)) throw new Error(`File not found: ${path}`)
  if (kind === 'file') {
    shell.showItemInFolder(full)
  } else {
    const err = await shell.openPath(full)
    if (err) throw new Error(err)
  }
}

const OPERATION_FEATURES: Partial<Record<Channel, Feature>> = {
  'agent:send': 'ai',
  'agent:fork': 'ai',
  'agent:rewind': 'ai',
  'agent:attach': 'browse',
  'variants:start': 'variants',
  'variants:send': 'variants',
  'builds:create': 'newBuild',
  'builds:upgrade': 'engine',
  'schematic:choose': 'engine',
  'schematic:inspect': 'engine',
  'schematic:commit': 'engine',
  'ship:commit': 'commit',
  'ship:finalize': 'export',
  'ship:reveal': 'browse',
  'builds:list': 'browse',
  'builds:deleteVersion': 'browse',
  'builds:rename': 'browse',
  'builds:archive': 'browse',
  'builds:outSize': 'browse',
  'review:list': 'browse',
  'review:save': 'browse',
  'design:read': 'browse',
  'design:write': 'browse',
  'ship:results': 'browse',
  'refs:list': 'browse',
  'refs:add': 'browse',
  'refs:update': 'browse',
  'refs:remove': 'browse',
  'blocks:list': 'browse',
  'edits:read': 'browse',
  'edits:save': 'browse',
  'render:saveBuildPreview': 'browse'
}
const RUNTIME_EXCLUSIVE_CHANNELS = new Set<Channel>([
  'settings:set',
  'jobs:run',
  'bridge:call',
  'agent:send',
  'agent:rewind',
  'agent:install',
  'agent:login',
  'variants:start',
  'variants:send',
  'ship:commit',
  'runtime:diagnose',
  'runtime:identity',
  'setup:progress',
  'workspace:preview',
  'workspace:import',
  'workspace:recover',
  'workspace:bootstrap',
  'builds:create',
  'builds:upgrade',
  'minecraft:pack',
  'schematic:choose',
  'schematic:inspect',
  'schematic:commit'
])

const WORKSPACE_BUSY_ALLOWED = new Set<Channel>([
  'window:state',
  'window:minimize',
  'window:toggleMaximize',
  'window:close',
  'workspace:state',
  'workspace:cancel',
  'workspace:open',
  'settings:get',
  'settings:detected',
  'runtime:state',
  'runtime:cancel',
  'setup:prepare',
  'app:report',
  'agent:state',
  'agent:pending',
  'agent:commands',
  'agent:mcp',
  'jobs:list',
  'variants:state',
  'variants:pending',
  'review:pending',
  'updater:get',
  'bridge:log',
  'perf:sample',
  'perf:reset'
])

export type Handle = <S extends z.ZodTypeAny>(
  channel: Channel,
  schema: S,
  fn: (arg: z.infer<S>) => unknown
) => void

export function createHandle(ctx: IpcContext): Handle {
  const { state, servicesIdle, workspaceReady, runtime, availability } = ctx
  return function handle(channel, schema, fn) {
    ipcMain.handle(channel, async (e: IpcMainInvokeEvent, arg: unknown) => {
      if (!state.win || e.sender !== state.win.webContents) throw new Error('unknown sender')
      if ((runtime.state.busy || state.preparing) && RUNTIME_EXCLUSIVE_CHANNELS.has(channel))
        throw new Error('Wait for runtime installation to finish, or cancel it first')
      if (state.workspaceBusy && !WORKSPACE_BUSY_ALLOWED.has(channel))
        throw new Error('Wait for the workspace operation to finish, or cancel the import')
      const parsed = schema.parse(arg)
      if (channel === 'builds:create') servicesIdle()
      let feature = OPERATION_FEATURES[channel]
      const jobSpec = channel === 'jobs:run' ? (parsed as JobSpec) : null
      if (jobSpec) feature = jobFeature(jobSpec)
      const bridgeSpec =
        channel === 'bridge:call' ? (parsed as { minecraftVersion?: string }) : null
      if (bridgeSpec) feature = 'engine'
      if (channel === 'ship:finalize' && (parsed as { targetDir?: string }).targetDir)
        feature = 'browse'
      if (feature) {
        const scoped =
          jobSpec && feature === 'render'
            ? projectSettings(jobSpec.build)
            : bridgeSpec?.minecraftVersion
              ? resolved(getSettings(), bridgeSpec.minecraftVersion)
              : undefined
        await availability.requireFor(
          scoped,
          feature,
          ...(jobSpec?.part === 'full' && !jobSpec.ship ? ['export' as const] : [])
        )
        workspaceReady()
        if ((runtime.state.busy || state.preparing) && RUNTIME_EXCLUSIVE_CHANNELS.has(channel))
          throw new Error('Wait for runtime installation to finish')
      }
      if (!perfEnabled || channel === 'perf:sample' || channel === 'perf:reset') {
        return fn(parsed)
      }
      const started = performance.now()
      const result = await fn(parsed)
      perfRecordIpc(channel, performance.now() - started, perfByteLength(result))
      return result
    })
  }
}
