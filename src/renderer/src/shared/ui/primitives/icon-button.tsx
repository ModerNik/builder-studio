import * as React from 'react'
import { Button, type ButtonProps } from '@/shared/ui/primitives/button'
import { Shortcut } from '@/shared/ui/primitives/kbd'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/shared/ui/primitives/tooltip'

type IconButtonProps = Omit<ButtonProps, 'size' | 'aria-label' | 'title' | 'asChild'> & {
  label: string
  shortcut?: string
  size?: 'icon' | 'icon-xs' | 'icon-sm' | 'icon-lg'
  tooltipSide?: React.ComponentProps<typeof TooltipContent>['side']
}

function IconButton({
  label,
  shortcut,
  size = 'icon',
  variant = 'ghost',
  tooltipSide,
  ...props
}: IconButtonProps): React.ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button aria-label={label} size={size} variant={variant} {...props} />
      </TooltipTrigger>
      <TooltipContent side={tooltipSide}>
        {label}
        {shortcut && <Shortcut keys={shortcut} />}
      </TooltipContent>
    </Tooltip>
  )
}

export { IconButton, type IconButtonProps }
