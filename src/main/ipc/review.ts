import { shell } from 'electron'
import { existsSync } from 'fs'
import { isAbsolute, join, relative, resolve } from 'path'
import { z } from 'zod'
import { ReviewSaveContract } from '@shared/api'
import { buildDir } from '../workspace/projects'
import { projectSettings, resolved } from '../app/settings'
import { DEFAULT_MINECRAFT_VERSION } from '@shared/minecraft'
import { commitBuild, finalizeStaged, validateExportDir } from '../workspace/ship'
import { under } from '../workspace/paths'
import { installedGit } from '../runtime/runtime'
import type { IpcContext } from '../index'
import { none, RecentPaths, revealPath, type Handle } from './guard'

export function registerReview(ctx: IpcContext, handle: Handle): void {
  const { jobs, reviewService, idle } = ctx
  const exportedPaths = new RecentPaths()
  handle('review:list', z.string(), (build) => reviewService.listRounds(build))
  handle.contract(ReviewSaveContract, ({ round, requestId }) =>
    reviewService.saveRound({ round, requestId })
  )
  handle('review:cancel', z.string(), (id) => reviewService.cancelReview(id))
  handle('review:pending', none, () => reviewService.pendingReviews())
  handle('design:read', z.string(), (build) => reviewService.readDesign(build))
  handle('design:write', z.object({ build: z.string(), base: z.string(), md: z.string() }), (a) =>
    reviewService.writeDesign(a)
  )
  handle('design:reveal', z.string(), (build) => {
    const dir = buildDir(resolved().workspace, build)
    const file = join(dir, 'DESIGN.md')
    if (existsSync(file)) shell.showItemInFolder(file)
    else void shell.openPath(dir)
  })
  handle(
    'ship:finalize',
    z.object({ job: z.number().int(), targetDir: z.string().min(1).optional() }),
    async ({ job, targetDir }) => {
      const j = jobs.list().find((j) => j.id === job)
      const copied = j?.events.find((e) => e.event === 'copied')
      if (!j?.staging || j.state !== 'done' || copied?.event !== 'copied')
        throw new Error(`job ${job} is not a finished ship build`)
      if (
        !j.spec.version &&
        (j.minecraftVersion ?? DEFAULT_MINECRAFT_VERSION) !==
          projectSettings(j.spec.build).minecraftVersion
      )
        throw new Error('Build again for the project’s current Minecraft version before exporting')
      const target = await validateExportDir(targetDir || resolved().schematics)
      const staged = isAbsolute(copied.path) ? copied.path : join(resolved().workspace, copied.path)
      const dest = finalizeStaged(staged, j.staging, target)
      exportedPaths.add(dest)
      return dest
    }
  )
  handle(
    'ship:results',
    z.object({
      build: z.string(),
      title: z.string().min(1),
      rows: z.array(z.tuple([z.string(), z.string()]))
    }),
    async (a) => {
      await reviewService.appendResults(a)
    }
  )
  handle('ship:commit', z.object({ build: z.string(), message: z.string().min(1) }), (a) => {
    idle(a.build)
    return commitBuild(
      resolved().workspace,
      a.build,
      a.message,
      installedGit(resolved().git) || 'git'
    )
  })
  handle('ship:reveal', z.string().min(1), (path) =>
    revealPath(
      path,
      (full) => {
        const schematics = resolved().schematics
        const inSchematics =
          !!schematics && !!under(schematics, relative(resolve(schematics), full))
        return exportedPaths.has(full) || inSchematics ? 'file' : false
      },
      'Only exported schematic files can be revealed'
    )
  )
}
