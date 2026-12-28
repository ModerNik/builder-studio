import type { ReactElement } from 'react'
import { NumberField } from '@/shared/ui/primitives/number-field'
import { Switch } from '@/shared/ui/primitives/switch'
import { SettingsPanel, SettingsRow } from '@/entities/settings/ui/Settings'
import { clampCap } from '@/entities/settings/model/cap'
import { useSaveSettings } from '@/entities/settings/model/save'
import type { Settings } from '@shared/api'
import { ErrorNotice } from './bits'

export function Experimental({ settings }: { settings: Settings }): ReactElement {
  const save = useSaveSettings()
  const { experimental } = settings
  return (
    <div className="flex flex-col gap-6">
      <SettingsPanel>
        <SettingsRow
          title="Variants"
          detail="Draft several directions of a build side by side, each by its own agent. Adds the Variants tab to your builds and lets the assistant start variants in new chats."
          htmlFor="setting-experimental-variants"
        >
          <Switch
            id="setting-experimental-variants"
            checked={experimental.variants}
            disabled={save.isPending}
            onCheckedChange={(variants) =>
              save.mutate({ experimental: { ...experimental, variants } })
            }
          />
        </SettingsRow>
        {experimental.variants && (
          <SettingsRow
            title="Variants drafted at once"
            htmlFor="variant-cap"
            detail="When you ask for options, this many are drafted side by side for each build, 2 to 6. More is faster but uses more of your AI plan."
          >
            <NumberField
              id="variant-cap"
              className="w-32"
              min={2}
              max={6}
              value={clampCap(settings.variantCap)}
              disabled={save.isPending}
              onValueChange={(v) => v != null && save.mutate({ variantCap: clampCap(v) })}
            />
          </SettingsRow>
        )}
      </SettingsPanel>
      <ErrorNotice error={save.error} />
    </div>
  )
}
