import { app, net, safeStorage, shell } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
import {
  PicturesListContract,
  PicturesSaveContract,
  PublishControlContract,
  PublishReadContract,
  PublishRemoveContract,
  PublishRunsContract,
  PublishSaveFormContract,
  PublishStartContract,
  SiteSignInContract,
  SiteSignOutContract,
  SiteStateContract,
  SiteTagsContract
} from '@shared/api'
import { getSettings, pythonEnv, resolved } from '../app/settings'
import { AccountService } from '../publish/account'
import { blockColors, exportVersion } from '../publish/files'
import { Publisher } from '../publish/publisher'
import { website, writeRecord } from '../publish/record'
import { TokenStore } from '../publish/token-store'
import { toolPath } from '../workspace/paths'
import { listPictures, savePicture } from '../workspace/pictures'
import { draftMinecraftVersion, readProjectDisplayName } from '../workspace/projects'
import { hasSchematicParts, requireSchematicEngine } from '../workspace/schematic-import'
import type { IpcContext } from '../index'
import type { Handle } from './guard'

export interface PublishServices {
  account: AccountService
  publisher: Publisher
}

export function createPublishServices(
  broadcast: IpcContext['broadcast'],
  changed: (build: string) => void
): PublishServices {
  const account = new AccountService({
    origin: website.origin,
    fetch: (url, init) => net.fetch(url, init),
    tokens: new TokenStore(
      join(app.getPath('userData'), 'site-token.bin'),
      safeStorage,
      website.origin
    ),
    open: (url) => shell.openExternal(url),
    emit: (state) => broadcast('account:changed', state)
  })
  const publisher = new Publisher({
    workspace: () => resolved().workspace,
    client: account.client,
    site: () => account.state,
    refreshSite: () => account.refresh(true),
    export: async ({ build, version, minecraftVersion }, format, signal) => {
      const settings = resolved(getSettings(), minecraftVersion)
      if (await hasSchematicParts(settings.workspace, build))
        await requireSchematicEngine(settings, pythonEnv(settings))
      return exportVersion(build, version, format, settings, signal)
    },
    colors: () => blockColors(resolved().resources),
    emit: (run) => broadcast('publish:run', run),
    changed
  })
  return { account, publisher }
}

export function registerPublish(ctx: IpcContext, handle: Handle): void {
  const { account, publisher } = ctx.publishing
  const { projects } = ctx
  const workspace = (): string => resolved().workspace

  handle.contract(SiteStateContract, ({ refresh }) => account.refresh(refresh))
  handle.contract(SiteSignInContract, async (action) => {
    if (action === 'start') account.startSignIn()
    else if (action === 'cancel') account.cancelSignIn()
    else await account.reopen()
  })
  handle.contract(SiteSignOutContract, () => account.signOut())
  // suggestions only: without them people still type their own tags
  handle.contract(SiteTagsContract, (query) => account.client.tags(query).catch(() => []))

  handle.contract(PublishReadContract, ({ build, refresh }) => publisher.read(build, refresh))
  handle.contract(PublishSaveFormContract, ({ build, form }) =>
    writeRecord(workspace(), build, { form })
  )
  handle.contract(PublishStartContract, ({ build, version, form, images }) => {
    if (!existsSync(toolPath(workspace(), version)))
      throw new Error('This version no longer exists. Choose another one.')
    publisher.start({
      build,
      displayName: readProjectDisplayName(workspace(), build),
      version,
      minecraftVersion: draftMinecraftVersion(workspace(), version),
      form,
      images
    })
  })
  handle.contract(PublishControlContract, ({ build, action }) =>
    action === 'stop' ? publisher.stop(build) : publisher.retry(build)
  )
  handle.contract(PublishRemoveContract, ({ build }) => publisher.remove(build))
  handle.contract(PublishRunsContract, () => publisher.runs())

  handle.contract(PicturesListContract, ({ version }) => listPictures(workspace(), version))
  handle.contract(PicturesSaveContract, async ({ build, version, name, format, data }) => {
    const path = await savePicture(workspace(), version, name, format, data)
    await projects.notifyBuild(workspace(), build, ['out'])
    return path
  })
}
