import { cn } from '@/shared/lib/utils'
import { chromeButton } from '@/shared/ui/common/styles'

export const viewerToolButton = cn(
  chromeButton,
  'h-(--density-control-sm) min-w-(--density-control-sm) px-1.5 text-base'
)
