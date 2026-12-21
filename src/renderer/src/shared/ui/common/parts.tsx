import { forwardRef, type ComponentProps, type ReactElement } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { executeCommand, useCommand, useCommandKeys } from '@/shared/lib/commands'
import { ariaKeyShortcuts, formatKeys } from '@/shared/lib/shortcuts'
import { Tip } from './Tip'
import { chromeButton } from './styles'

export type TabBadgeTone = 'neutral' | 'attention' | 'running' | 'danger'

export function TabBadge({
  badge,
  label,
  tone = 'neutral'
}: {
  badge: number | 'dot'
  label?: string
  tone?: TabBadgeTone
}): ReactElement {
  return badge === 'dot' ? (
    <span
      className={cn(
        tone === 'running'
          ? 'working-dot'
          : cn(
              'size-1.5 shrink-0 rounded-full',
              tone === 'attention'
                ? 'bg-warning-solid'
                : tone === 'danger'
                  ? 'bg-danger-solid'
                  : 'bg-primary-solid'
            )
      )}
      role="img"
      aria-label={label ?? 'Needs attention'}
    />
  ) : (
    <span
      className={cn(
        'min-w-4 rounded-full px-1 text-center text-2xs tabular-nums',
        tone === 'attention'
          ? 'bg-warning-solid font-semibold text-warning-on-solid'
          : tone === 'danger'
            ? 'bg-danger-solid font-semibold text-danger-on-solid'
            : 'bg-surface-active text-fg-secondary'
      )}
    >
      <span aria-hidden="true">{badge > 99 ? '99+' : badge}</span>
      <span className="sr-only">{label ?? badge}</span>
    </span>
  )
}

type IconButtonProps = Omit<ComponentProps<'button'>, 'children'> & {
  icon: LucideIcon
  label: string
  keys?: string
  /** Optional command ID from the unified registry: synchronizes shortcut hints, disabled state, and click handler. */
  commandId?: string
  showLabel?: boolean
  /** Compact `sm` fits 44px chrome bars (32px fine, 40px touch); `default` is `--density-icon-button`. */
  size?: 'default' | 'sm'
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    icon: Icon,
    label,
    keys,
    commandId,
    showLabel,
    size = 'default',
    className,
    disabled,
    onClick,
    ...rest
  },
  ref
) {
  const cmd = useCommand(commandId)
  const resolvedKeys = useCommandKeys(commandId, keys)
  const resolvedDisabled = disabled ?? (cmd ? !cmd.enabled : undefined)
  const handleClick =
    onClick ?? (commandId ? () => void executeCommand(commandId, 'button') : undefined)
  return (
    <Tip label={resolvedKeys ? `${label} (${formatKeys(resolvedKeys).join(' ')})` : label}>
      <button
        ref={ref}
        type="button"
        aria-label={showLabel ? undefined : label}
        aria-keyshortcuts={ariaKeyShortcuts(resolvedKeys)}
        disabled={resolvedDisabled}
        onClick={handleClick}
        className={cn(
          chromeButton,
          size === 'sm'
            ? 'h-[max(2rem,var(--density-control-sm))] min-w-[max(2rem,var(--density-control-sm))]'
            : 'h-(--density-icon-button) min-w-(--density-icon-button)',
          showLabel && 'px-2',
          className
        )}
        {...rest}
      >
        <Icon aria-hidden="true" />
        {showLabel && <span>{label}</span>}
      </button>
    </Tip>
  )
})

export function Kbd({ keys, className }: { keys: string; className?: string }): ReactElement {
  return (
    <span className={cn('inline-flex gap-0.5 pointer-coarse:hidden', className)}>
      {formatKeys(keys).map((k) => (
        <kbd
          key={k}
          className="rounded-sm border border-border-default bg-surface-sunken px-1 font-mono text-2xs text-fg-muted"
        >
          {k}
        </kbd>
      ))}
    </span>
  )
}
