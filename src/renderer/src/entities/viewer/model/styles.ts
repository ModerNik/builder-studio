import { cn } from '@/shared/lib/utils'
import { chromeButton } from '@/shared/ui/common/styles'

export const viewerToolButton = cn(
  chromeButton,
  'h-(--density-control-sm) min-w-(--density-control-sm) px-1.5 text-base'
)

/** The focus ring of a view that takes the free camera's keys, inside its edge. */
export const flyingView =
  'outline-none focus-visible:outline-(length:--focus-width) focus-visible:-outline-offset-2 focus-visible:outline-focus focus-visible:outline-solid'
