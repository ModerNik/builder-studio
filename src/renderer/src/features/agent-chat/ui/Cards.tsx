import { useId, type ReactElement, type ReactNode } from 'react'
import { ShieldAlert, ShieldQuestion } from 'lucide-react'
import { Button } from '@/shared/ui/primitives/button'
import { cn } from '@/shared/lib/utils'
import { formatElapsed, useElapsed } from '@/shared/ui/common/time'
import { Tip } from '@/shared/ui/common/Tip'

export { PlanCard, type PlanCardProps } from './PlanCard'
export { QuestionCard, type QuestionCardProps } from './QuestionCard'

export type PermitDecision = 'allow' | 'allow-auto' | 'always' | 'deny'

export function PermissionCard({
  tool,
  title,
  subagent = false,
  children,
  rule,
  guard,
  canSwitchToAuto = false,
  onDecide,
  className
}: {
  tool: string
  title?: string
  subagent?: boolean
  children?: ReactNode
  rule?: string
  guard?: string
  canSwitchToAuto?: boolean
  onDecide: (d: PermitDecision) => void
  className?: string
}): ReactElement {
  const id = useId()
  const Icon = guard ? ShieldAlert : ShieldQuestion
  return (
    <section
      aria-labelledby={id}
      className={cn(
        'flex min-w-0 flex-col gap-2 rounded-2xl border border-warning-subtle-border bg-warning-subtle p-2',
        className
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3
          id={id}
          className="flex min-w-0 flex-wrap items-center gap-1.5 text-base font-medium wrap-anywhere text-fg"
        >
          <Icon aria-hidden className="size-4 shrink-0 text-warning-text" />
          Allow {tool}?
          {subagent && <span className="font-normal text-fg-secondary">· from a subagent</span>}
        </h3>
        {title && <p className="pl-5.5 text-sm wrap-anywhere text-fg-secondary">{title}</p>}
      </div>
      {children}
      {guard && (
        <p className="flex items-start gap-1.5 text-base text-danger-text">
          Always is off for this call: {guard}.
        </p>
      )}
      <div className="flex min-w-0 flex-wrap gap-1.5">
        <Button size="sm" className="h-(--density-control-sm)" onClick={() => onDecide('allow')}>
          Allow once
        </Button>
        {canSwitchToAuto && (
          <Tip label="Allow this, then let the assistant decide on its own; risky calls still ask">
            <Button
              size="sm"
              variant="outline"
              className="h-(--density-control-sm)"
              onClick={() => onDecide('allow-auto')}
            >
              Allow and switch to Auto
            </Button>
          </Tip>
        )}
        {rule && !guard && (
          <Tip
            label={
              <>
                Stores <code className="font-mono">{rule}</code> for this build in settings.json
              </>
            }
          >
            <Button
              size="sm"
              variant="outline"
              className="h-(--density-control-sm) max-w-full min-w-0"
              onClick={() => onDecide('always')}
            >
              Always <span className="truncate font-mono text-sm">{rule}</span>
            </Button>
          </Tip>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="h-(--density-control-sm)"
          onClick={() => onDecide('deny')}
        >
          Deny
        </Button>
      </div>
    </section>
  )
}

export function CommandPreview({ children }: { children: string }): ReactElement {
  return (
    <pre className="max-h-48 overflow-auto rounded-md border border-border-subtle bg-surface-sunken p-2 font-mono text-sm break-words whitespace-pre-wrap text-fg select-text">
      {children}
    </pre>
  )
}

export function WorkingIndicator({
  label,
  startedAt,
  className
}: {
  label: string
  startedAt: number
  className?: string
}): ReactElement {
  const s = useElapsed(startedAt)
  return (
    <div role="status" className={cn('flex items-center gap-2.5 px-1.5 py-0.5 text-sm', className)}>
      <span aria-hidden className="working-dot" />
      <span className="shimmer font-medium">{label}…</span>
      {s > 0 && (
        <span aria-hidden className="font-mono text-xs text-fg-muted tabular-nums">
          {formatElapsed(s)}
        </span>
      )}
    </div>
  )
}
