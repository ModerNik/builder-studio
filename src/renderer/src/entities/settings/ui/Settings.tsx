import type { ReactElement, ReactNode } from 'react'
import { cn } from '@/shared/lib/utils'
import { CopyButton } from '@/shared/ui/common/CopyButton'

export function SettingsSection({
  id,
  title,
  lead,
  children,
  className
}: {
  id: string
  title: string
  lead?: ReactNode
  children: ReactNode
  className?: string
}): ReactElement {
  return (
    <section aria-labelledby={id} className={cn('flex flex-col gap-4', className)}>
      <header className="flex flex-col gap-1">
        <h2 id={id} className="scroll-mt-6 text-xl text-fg">
          {title}
        </h2>
        {lead && <p className="max-w-prose text-pretty text-fg-secondary">{lead}</p>}
      </header>
      {children}
    </section>
  )
}

export function SettingsPanel({
  title,
  children,
  className
}: {
  title?: string
  children: ReactNode
  className?: string
}): ReactElement {
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {title && <h3 className="text-sm font-medium text-fg-secondary">{title}</h3>}
      <div className="@container divide-y divide-border-subtle rounded-2xl border border-border-default/80 bg-surface-raised">
        {children}
      </div>
    </div>
  )
}

export function SettingsRow({
  title,
  detail,
  mono = false,
  htmlFor,
  children,
  below,
  disabled = false
}: {
  title: ReactNode
  detail?: ReactNode
  mono?: boolean
  htmlFor?: string
  children?: ReactNode
  below?: ReactNode
  disabled?: boolean
}): ReactElement {
  const Title = htmlFor ? 'label' : 'span'
  return (
    <div className={cn('flex flex-col gap-3 p-4', disabled && 'text-fg-disabled')}>
      <div className="flex flex-col gap-3 @lg:flex-row @lg:items-center @lg:gap-6">
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <Title
            htmlFor={htmlFor}
            className={cn('font-medium wrap-anywhere', disabled ? 'text-fg-disabled' : 'text-fg')}
          >
            {title}
          </Title>
          {detail && (
            <span
              className={cn(
                disabled ? 'text-fg-disabled' : 'text-fg-secondary',
                mono ? 'font-mono text-sm wrap-anywhere select-text' : 'text-pretty wrap-anywhere'
              )}
            >
              {detail}
            </span>
          )}
        </span>
        {children && <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>}
      </div>
      {below}
    </div>
  )
}

export function CopySnippet({
  code,
  label,
  className
}: {
  code: string
  label: string
  className?: string
}): ReactElement {
  const multi = code.includes('\n')
  return (
    <div
      className={cn(
        'relative flex min-w-0 rounded-lg border border-border-subtle bg-surface-sunken',
        multi ? 'items-start' : 'items-center',
        className
      )}
    >
      <pre
        aria-label={label}
        tabIndex={0}
        className={cn(
          'min-w-0 flex-1 overflow-x-auto px-3 py-2 font-mono text-sm text-fg select-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
          multi ? 'max-h-60' : 'whitespace-pre'
        )}
      >
        {code}
      </pre>
      <CopyButton
        text={code}
        label={`Copy ${label.charAt(0).toLowerCase()}${label.slice(1)}`}
        size="xs"
        className="m-1 rounded-sm"
      />
    </div>
  )
}
