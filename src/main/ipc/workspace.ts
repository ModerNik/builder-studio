import { app, shell } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
import { z } from 'zod'
import {
  BridgeCallSchema,
  JobSpecSchema,
  ProjectNameSchema,
  MinecraftVersionSchema,
  SchematicChooseSchema,
  SchematicCommitSchema,
  SchematicInspectSchema,
  SiteSaveMetaSchema,
  ImportRequestSchema,
  type Settings
} from '@shared/api'
import {
  ALL_BUILD_AREAS,
  archiveBuild,
  buildDir,
  deleteVersion,
  draftMinecraftVersion,
  listBuilds,
  outSize,
  projectMinecraftVersion,
  renameBuild,
  setMainVersion
} from '../workspace/projects'
import { toolPath, writeAtomic } from '../workspace/paths'
import { getSettings, projectSettings, pythonEnv, resolved } from '../app/settings'
import { MINECRAFT_VERSIONS } from '@shared/minecraft'
import { savesDirs } from '../workspace/site'
import { inspectWorld } from '../world/world-reader'
import { readSiteMeta, saveSiteMeta, updateBuildOrigin } from '../world/site-meta'
import { command, installedGit } from '../runtime/runtime'
import { bootstrapWorkspace, createBuild, noLinks } from '../workspace/workspace'
import { hasSchematicParts, requireSchematicEngine } from '../workspace/schematic-import'
import type { IpcContext } from '../index'
import { none, pickPath, type Handle } from './guard'

export function registerWorkspace(ctx: IpcContext, handle: Handle): void {
  const {
    state,
    broadcast,
    jobs,
    bridge,
    partsBridge,
    versionBridges,
    bridgeFor,
    projects,
    workspaceReady,
    imports,
    schematicImports,
    workspaceOperation,
    buildOperation,
    buildIdle,
    agent,
    variants,
    availability,
    saveSettings,
    idle,
    trash
  } = ctx
  handle('workspace:open', none, async () => {
    const error = await shell.openPath(resolved().workspace)
    if (error) throw new Error(error)
  })
  handle('workspace:pick', z.string(), (defaultPath) =>
    pickPath(state.win, {
      title: 'Select a folder',
      defaultPath: defaultPath || undefined,
      properties: ['openDirectory', 'createDirectory']
    })
  )
  handle('workspace:state', none, () => imports.state)
  handle('workspace:cancel', none, () => imports.cancel())
  handle('workspace:bootstrap', none, () =>
    workspaceOperation(async () => {
      if (!resolved().workspace) throw new Error('Select and save a workspace first')
      await bootstrapWorkspace(resolved().workspace, resolved().git)
    })
  )
  handle('workspace:preview', ImportRequestSchema, (request) =>
    workspaceOperation(() => imports.preview(request))
  )
  handle('workspace:recover', z.string().min(1), (destination) =>
    workspaceOperation(() => imports.recover(destination))
  )
  handle('workspace:import', z.uuid(), (id) =>
    workspaceOperation(async () => {
      if (!installedGit(resolved().git)) throw new Error('Install Git in Settings before importing')
      const destination = await imports.run(id)
      try {
        await bootstrapWorkspace(destination, resolved().git)
        saveSettings({ ...getSettings(), workspace: destination }, true)
      } catch (e) {
        throw new Error(
          `Files imported to ${destination}, but workspace activation failed. Files are preserved; select that workspace in Settings and retry Git initialization. ${e}`,
          { cause: e }
        )
      }
      return destination
    })
  )
  handle(
    'builds:create',
    z.union([
      ProjectNameSchema,
      z.object({ name: ProjectNameSchema, minecraftVersion: MinecraftVersionSchema.optional() })
    ]),
    (input) =>
      buildOperation(() => {
        const { name, minecraftVersion } = typeof input === 'string' ? { name: input } : input
        const s = resolved(getSettings(), minecraftVersion)
        return createBuild(s, name, pythonEnv(s))
      })
  )
  handle(
    'builds:upgrade',
    z.object({ name: z.string(), version: MinecraftVersionSchema }),
    ({ name, version }) =>
      buildOperation(async () => {
        buildIdle(name)
        const { workspace } = resolved()
        const previous = projectMinecraftVersion(workspace, name)
        if (MINECRAFT_VERSIONS.indexOf(version) <= MINECRAFT_VERSIONS.indexOf(previous))
          throw new Error(`Choose a Minecraft version newer than ${previous}`)
        const dir = buildDir(workspace, name)
        const file = join(dir, 'minecraft.json')
        await noLinks(file)
        const s = resolved(getSettings(), version)
        const result = await command(
          s.python,
          [join(dir, 'build.py'), 'check', '--validate-target'],
          {
            cwd: workspace,
            env: pythonEnv(s),
            timeout: 120000
          }
        )
        if (!result.includes('Minecraft target validated'))
          throw new Error(
            'This project needs the standard mcb.cli.run build entry point to upgrade'
          )
        if (projectMinecraftVersion(workspace, name) !== previous)
          throw new Error('The project target changed during validation. Try again.')
        await noLinks(file)
        buildIdle(name) // work may have started during validation
        writeAtomic(file, JSON.stringify({ minecraftVersion: version }) + '\n')
        // live sessions were started for the old version; they stay resumable
        agent.closeBuild(name)
        variants.park((build) => build === name)
      })
  )
  handle('schematic:choose', SchematicChooseSchema, ({ build, minecraftVersion }) =>
    schematicImports.choose(build, minecraftVersion)
  )
  handle('schematic:inspect', SchematicInspectSchema, (arg) => schematicImports.inspect(arg))
  handle('schematic:commit', SchematicCommitSchema, async (arg) => {
    if (arg.name) await availability.require('newBuild')
    return buildOperation(async () => {
      const target = schematicImports.buildOf(arg.id)
      if (target) buildIdle(target)
      const result = await schematicImports.commit(arg)
      if (result.part)
        jobs.run(
          { build: result.build, part: 'proto', name: result.part, noRender: true },
          projectSettings(result.build)
        )
      return result
    })
  })
  handle('schematic:cancel', z.uuid(), (id) => schematicImports.cancel(id))
  handle('builds:list', none, () => listBuilds(resolved().workspace))
  handle('builds:deleteVersion', z.string(), async (path) => {
    const build = path.split('/').slice(1, -2).join('/')
    idle(build)
    await deleteVersion(resolved().workspace, path, trash)
    await projects.notifyBuild(resolved().workspace, build, ['summary', 'out'])
  })
  handle(
    'builds:setMainVersion',
    z.object({ build: z.string(), path: z.string().nullable() }),
    async ({ build, path }) => {
      setMainVersion(resolved().workspace, build, path)
      await projects.notifyBuild(resolved().workspace, build, ['summary'])
    }
  )
  handle(
    'builds:rename',
    z.object({ name: z.string(), to: ProjectNameSchema }),
    async ({ name, to }) => {
      idle(name)
      const renamed = await renameBuild(resolved().workspace, name, to)
      await projects.notifyBuild(resolved().workspace, renamed, ['summary'])
      return renamed
    }
  )
  // the watcher holds handles on Windows, so folder moves pause it
  handle('builds:archive', z.string(), async (name) => {
    buildIdle(name)
    await projects.dispose()
    let archived = false
    try {
      const target = await archiveBuild(resolved().workspace, name, trash)
      archived = true
      return target
    } finally {
      void projects.watch(resolved().workspace)
      broadcast(
        'builds:changed',
        archived
          ? {
              kind: 'delta',
              changes: [
                {
                  build: name,
                  summary: null,
                  areas: [...ALL_BUILD_AREAS],
                  events: ['ipc']
                }
              ]
            }
          : { kind: 'full', reason: 'watcher-recovery' }
      )
    }
  })
  handle('builds:outSize', z.string(), (name) => outSize(resolved().workspace, name))
  handle('jobs:run', JobSpecSchema, async (spec) => {
    // a saved version keeps the Minecraft version it was made for, even after the project moved on
    const target = (): Settings =>
      spec.version
        ? resolved(getSettings(), draftMinecraftVersion(resolved().workspace, spec.version))
        : projectSettings(spec.build)
    const s = target()
    if (spec.version && !existsSync(toolPath(s.workspace, spec.version)))
      throw new Error('This version no longer exists. Choose another one.')
    if (await hasSchematicParts(s.workspace, spec.build))
      await requireSchematicEngine(s, pythonEnv(s))
    if (s.workspace !== resolved().workspace || s.python !== resolved().python)
      throw new Error('Settings changed. Start the job again.')
    if (s.minecraftVersion !== target().minecraftVersion)
      throw new Error('The project Minecraft version changed. Start the job again.')
    workspaceReady()
    return jobs.run(spec, s)
  })
  handle('jobs:cancel', z.number().int(), (id) => jobs.cancel(id))
  handle('jobs:list', none, () => jobs.list())
  handle('site:worlds', none, () => ctx.worlds())
  handle('site:pick', none, () =>
    pickPath(state.win, {
      title: 'Choose a Minecraft world save folder',
      defaultPath: savesDirs(resolved().schematics, app.getPath('appData'))[0],
      properties: ['openDirectory']
    })
  )
  handle('site:inspect', z.string().min(1), (worldPath) => inspectWorld(worldPath))
  handle('site:readMeta', z.string().min(1), (build) => readSiteMeta(resolved().workspace, build))
  handle(
    'site:saveMeta',
    SiteSaveMetaSchema,
    async ({ build, placement, updateBuildOrigin: sync }) => {
      const { workspace } = resolved()
      await saveSiteMeta(workspace, build, placement)
      const originUpdated = sync
        ? await updateBuildOrigin(workspace, build, placement.origin)
        : false
      return { originUpdated }
    }
  )
  handle('bridge:call', BridgeCallSchema, ({ method, params, requestId, minecraftVersion }) =>
    bridgeFor(method, minecraftVersion).call(
      method,
      params,
      requestId ? (progress) => broadcast('bridge:progress', { requestId, progress }) : undefined
    )
  )
  handle('bridge:log', none, () => [
    ...bridge.log.slice(-100),
    ...partsBridge.log.slice(-100),
    ...[...versionBridges.values()].flatMap((b) => b.log.slice(-100))
  ])
}
