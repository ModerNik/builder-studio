import type { ReactElement } from 'react'
import { usePublish } from '../model/store'
import { usePublishDialog } from '../model/usePublishDialog'
import { PublishDialog } from './PublishDialog'

function OpenDialog({ build, version }: { build: string; version?: string }): ReactElement {
  const { open, title, view, close } = usePublishDialog(build, version)
  return <PublishDialog name={title} view={view} open={open} onClose={close} />
}

export function PublishHost(): ReactElement | null {
  const target = usePublish((s) => s.target)
  return target && <OpenDialog key={target.build} {...target} />
}
