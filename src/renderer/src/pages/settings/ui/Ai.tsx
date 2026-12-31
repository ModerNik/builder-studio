import { useState, type ReactElement } from 'react'
import { CircleCheck, CircleDashed, CircleX, TriangleAlert } from 'lucide-react'
import { Button } from '@/shared/ui/primitives/button'
import { Field } from '@/shared/ui/primitives/field'
import { Input } from '@/shared/ui/primitives/input'
import { RadioCard, RadioGroup } from '@/shared/ui/primitives/radio-group'
import { LoadingText } from '@/shared/ui/primitives/spinner'
import { StatusBadge } from '@/shared/ui/status/StatusBadge'
import { PROVIDER_TEXT } from '@/features/agent-chat/model/providers'
import { type Provider, type ProviderDiagnostic, type Settings } from '@shared/api'
import { PROVIDERS } from '@shared/constants'
import { ErrorNotice, SettingInput } from './bits'
import { reloadHint, useSaveSettings } from '@/entities/settings/model/save'
import { useProviderChecks } from '@/features/agent-chat/model/composer'
import { useOpenCodePassword, useProviderActions, useProviderBusy } from '../model/ai'

export function ProviderBadge({
  provider,
  check,
  checking
}: {
  provider: Provider
  check: ProviderDiagnostic | undefined
  checking: boolean
}): ReactElement {
  if (!check)
    return checking ? (
      <StatusBadge state="running">Checking</StatusBadge>
    ) : (
      <StatusBadge tone="neutral" icon={CircleDashed}>
        Not checked
      </StatusBadge>
    )
  if (check.install)
    return (
      <StatusBadge tone="neutral" icon={CircleDashed}>
        {check.install === 'gitBash' ? 'Git Bash needed' : 'Not installed'}
      </StatusBadge>
    )
  if (check.ok)
    return (
      <StatusBadge tone="success" icon={CircleCheck}>
        {provider === 'ollama' || provider === 'opencode' ? 'Ready' : 'Signed in'}
      </StatusBadge>
    )
  if (check.signIn)
    return (
      <StatusBadge tone="warning" icon={TriangleAlert}>
        Sign-in needed
      </StatusBadge>
    )
  return check.detail.includes('not reachable') ||
    (provider === 'ollama' && /refused|reach|connect|ECONN|fetch/i.test(check.detail)) ? (
    <StatusBadge tone="danger" icon={CircleX}>
      Not reachable
    </StatusBadge>
  ) : (
    <StatusBadge tone="neutral" icon={CircleDashed}>
      Not connected
    </StatusBadge>
  )
}

export function Ai({ settings }: { settings: Settings }): ReactElement {
  const save = useSaveSettings()
  const checks = useProviderChecks()
  const active = useProviderBusy()
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <RadioGroup
          aria-label="Providers"
          data-issue="ai claude"
          value={settings.provider}
          disabled={save.isPending || active}
          onValueChange={(id) => save.mutate({ provider: id as Provider })}
        >
          {PROVIDERS.map((id) => {
            const check = checks.data?.find((p) => p.provider === id)
            return (
              <RadioCard
                key={id}
                value={id}
                title={PROVIDER_TEXT[id].name}
                description={PROVIDER_TEXT[id].meta}
                badge={<ProviderBadge provider={id} check={check} checking={checks.isFetching} />}
              >
                {id === 'ollama' && <OllamaFields settings={settings} />}
                {id === 'opencode' && <OpenCodeFields settings={settings} />}
                <ProviderDetail provider={id} check={check} checking={checks.isFetching} />
              </RadioCard>
            )
          })}
        </RadioGroup>
        <p className="text-sm text-fg-secondary">
          {settings.experimental.variants ? 'New threads and variants' : 'New threads'} use this
          provider. You can pick another one, its model and reasoning in the message box at any
          time.
        </p>
        <ErrorNotice error={save.error ?? checks.error} />
      </div>
    </div>
  )
}

const tools = {
  claude: 'Claude Code',
  codex: 'Codex CLI',
  antigravity: 'Antigravity CLI',
  opencode: 'OpenCode',
  gitBash: 'Git for Windows'
}
export function ProviderDetail({
  provider,
  check,
  checking,
  before
}: {
  provider: Provider
  check?: ProviderDiagnostic
  checking: boolean
  before?: () => Promise<void>
}): ReactElement {
  const { action, cancel } = useProviderActions(before)
  const busy = action.isPending
  const login = action.isPending && action.variables === 'login'
  const install = check?.install
  const installing = busy && action.variables === install
  const rechecking = checking || (busy && action.variables === 'check')
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span
          role="status"
          className="min-w-0 flex-[1_1_12rem] text-sm break-words text-fg-secondary"
        >
          {login ? (
            <LoadingText>
              {provider === 'codex'
                ? 'Finish signing in in your browser.'
                : provider === 'opencode'
                  ? 'Pick a provider and sign in in the OpenCode window.'
                  : 'Finish signing in in the provider window.'}
            </LoadingText>
          ) : (
            (check?.detail ?? (checking && <LoadingText>Checking</LoadingText>))
          )}
        </span>
        {install && (
          <Button
            disabled={!installing && (busy || checking)}
            loading={installing}
            onClick={() => action.mutate(install)}
          >
            {installing ? 'Installing' : 'Install ' + tools[install]}
          </Button>
        )}
        {login ? (
          <Button variant="outline" loading={cancel.isPending} onClick={() => cancel.mutate()}>
            Cancel sign-in
          </Button>
        ) : (
          check?.signIn && (
            <Button
              variant={check.ok ? 'outline' : 'default'}
              disabled={busy || checking}
              onClick={() => action.mutate('login')}
            >
              {provider === 'codex'
                ? 'Sign in with ChatGPT'
                : provider === 'claude'
                  ? 'Sign in to Claude Code'
                  : provider === 'opencode'
                    ? 'Connect a model provider'
                    : 'Sign in with Google'}
            </Button>
          )
        )}
        {!login && (
          <Button
            variant="outline"
            disabled={busy && !rechecking}
            loading={rechecking}
            onClick={() => action.mutate('check')}
          >
            Check again
          </Button>
        )}
      </div>
      <ErrorNotice error={action.error ?? cancel.error} />
    </>
  )
}

function OpenCodeFields({ settings }: { settings: Settings }): ReactElement {
  return (
    <div className="grid gap-3 @md:grid-cols-2">
      <Field
        id="setting-opencodeUrl"
        label="Server address"
        hint={`Only for an OpenCode server you run on this PC yourself. ${reloadHint(settings)}`}
      >
        <SettingInput
          setting="opencodeUrl"
          value={settings.opencodeUrl}
          placeholder="Started by Builder Studio"
          onBlurOnly
        />
      </Field>
      {settings.opencodeUrl && <OpenCodePassword />}
    </div>
  )
}
function OpenCodePassword(): ReactElement {
  const [draft, setDraft] = useState('')
  const { saved, save } = useOpenCodePassword()
  const commit = (): void => {
    if (draft && !save.isPending) save.mutate(draft, { onSuccess: () => setDraft('') })
  }
  return (
    <Field
      id="setting-opencodePassword"
      label="Server password"
      hint="Saves encrypted on this PC when you leave it."
    >
      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="flex min-w-0 gap-2">
          <Input
            type="password"
            autoComplete="off"
            className="min-w-0 flex-1 font-mono text-sm"
            value={draft}
            placeholder={saved ? 'Saved' : 'None'}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === 'Enter' && commit()}
          />
          {saved && (
            <Button variant="outline" loading={save.isPending} onClick={() => save.mutate('')}>
              Forget
            </Button>
          )}
        </span>
        <ErrorNotice error={save.error} />
      </div>
    </Field>
  )
}

function OllamaFields({ settings }: { settings: Settings }): ReactElement {
  return (
    <div className="grid gap-3 @md:grid-cols-2">
      <Field
        id="setting-ollamaEndpoint"
        label="Server address"
        hint={`Saves when you leave it. ${reloadHint(settings)}`}
      >
        <SettingInput
          setting="ollamaEndpoint"
          value={settings.ollamaEndpoint}
          placeholder="http://127.0.0.1:11434"
          onBlurOnly
        />
      </Field>
      <Field id="setting-ollamaModel" label="Model" hint={reloadHint(settings)}>
        <SettingInput
          setting="ollamaModel"
          value={settings.ollamaModel}
          placeholder="An installed model, e.g. qwen3-coder"
          mono={false}
          onBlurOnly
        />
      </Field>
    </div>
  )
}
