import { useState, type FormEvent, type ReactElement } from 'react'
import { CircleCheck, CircleDashed, LoaderCircle, Plus, Trash2, TriangleAlert } from 'lucide-react'
import { Badge } from '@/shared/ui/primitives/badge'
import { Button } from '@/shared/ui/primitives/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/shared/ui/primitives/dialog'
import { Field } from '@/shared/ui/primitives/field'
import { Input } from '@/shared/ui/primitives/input'
import { StatusBadge } from '@/shared/ui/status/StatusBadge'
import { SettingsPanel, SettingsRow } from '@/entities/settings/ui/Settings'
import { MinecraftVersionSelect } from '@/entities/settings/ui/MinecraftVersionSelect'
import { useAvailability } from '@/entities/availability/model/availability'
import { packProblem } from '@/entities/availability/model/setupIssues'
import type { GameFile, Settings } from '@shared/api'
import { NO_CLIENT_JAR } from '@shared/availability'
import { DEFAULT_MINECRAFT_VERSION } from '@shared/minecraft'
import { SettingInput } from './bits'
import { useLocations, useMissingPaths, useSaveSettings } from '@/entities/settings/model/save'
import { jarHint, useInstallations } from '@/entities/settings/model/detected'
import { refreshAvailability } from '../model/minecraft'
import {
  addableMinecraftVersions,
  defaultAddVersion,
  visibleMinecraftVersions,
  withVersionFiles,
  withoutVersionFiles
} from '../model/minecraftVersions'
import { pickPath } from '../model/pick'

type StatusTone = 'ready' | 'optional' | 'needed'
const BADGE: Record<StatusTone, [tone: 'success' | 'warning' | 'neutral', text: string]> = {
  ready: ['success', 'Ready'],
  optional: ['neutral', 'Optional'],
  needed: ['warning', 'Needed for Export']
}
const ICON = { success: CircleCheck, warning: TriangleAlert, neutral: CircleDashed }

function BrowsePathField(p: {
  kind: GameFile
  issue?: string
  label: string
  hint: string
  error?: string
  value: string
  placeholder: string
  browseLabel: string
  /** The jar found on this PC, offered while another path is set. */
  onUseFound?: () => void
  startPath?: string
  onChange: (next: string) => void
  onPick?: (picked: string) => void
  onBlur?: () => void
  onEnter?: () => void
}): ReactElement {
  return (
    <Field label={p.label} hint={p.hint} error={p.error}>
      <div className="flex min-w-0 gap-2">
        <Input
          data-issue={p.issue}
          value={p.value}
          placeholder={p.placeholder}
          className="min-w-0 flex-1 font-mono text-sm"
          spellCheck={false}
          onChange={(e) => p.onChange(e.target.value)}
          onBlur={p.onBlur}
          onKeyDown={p.onEnter ? (e) => e.key === 'Enter' && p.onEnter!() : undefined}
        />
        <Button
          type="button"
          variant="outline"
          aria-label={p.browseLabel}
          onClick={() =>
            pickPath(p.kind, p.startPath ?? p.value).then(
              (picked) => picked && (p.onPick ?? p.onChange)(picked)
            )
          }
        >
          Browse
        </Button>
        {p.onUseFound && (
          <Button type="button" variant="outline" onClick={p.onUseFound}>
            Use found jar
          </Button>
        )}
      </div>
    </Field>
  )
}

function VersionPath({
  version,
  kind,
  saved,
  detected,
  settings,
  hint,
  problem,
  issue
}: {
  version: string
  kind: GameFile
  saved: string
  detected: string
  settings: Settings
  hint: string
  problem?: string
  issue?: string
}): ReactElement {
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? saved
  const save = useSaveSettings()
  const label = kind === 'jar' ? 'Client jar' : 'Texture pack'
  const write = (next: string): void => {
    if (next.trim() === saved) return setDraft(null)
    setDraft(next)
    const files = {
      ...settings.minecraftFiles,
      [version]: { ...settings.minecraftFiles?.[version], [kind]: next }
    }
    // the saved path replaces the draft: main cleans it up (surrounding quotes)
    save.mutate(
      { minecraftFiles: files },
      { onSuccess: () => setDraft((d) => (d === next ? null : d)) }
    )
  }
  return (
    <BrowsePathField
      kind={kind}
      issue={issue}
      label={label}
      hint={hint}
      error={save.error ? String(save.error) : draft === null ? problem : undefined}
      value={value}
      placeholder={detected || (kind === 'jar' ? 'Not found automatically' : 'Not set')}
      browseLabel={`Browse for ${version} ${label.toLowerCase()}`}
      startPath={value || detected}
      onChange={setDraft}
      onPick={write}
      onUseFound={detected && value && value !== detected ? () => write('') : undefined}
      onBlur={() => draft !== null && write(draft)}
      onEnter={() => draft !== null && write(draft)}
    />
  )
}

function AddVersionForm({
  addable,
  installed,
  onCancel,
  onAdd
}: {
  addable: readonly string[]
  installed: readonly { version: string; jar: string }[]
  onCancel: () => void
  onAdd: (version: string, files: { jar?: string; pack?: string }) => void
}): ReactElement {
  const [version, setVersion] = useState(() => defaultAddVersion(addable, installed))
  const [jar, setJar] = useState('')
  const [pack, setPack] = useState('')
  const detectedJar = installed.find((item) => item.version === version)?.jar ?? ''

  const submit = (e: FormEvent): void => {
    e.preventDefault()
    if (!version) return
    onAdd(version, { jar, pack })
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Add Minecraft version</DialogTitle>
        <DialogDescription>
          Choose a version to override its client jar or texture pack. Leave a field empty to use
          what Builder Studio finds.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-4">
        <Field label="Minecraft version">
          <MinecraftVersionSelect
            value={version}
            onChange={setVersion}
            versions={addable}
            label="Minecraft version to add"
            className="w-full"
          />
        </Field>
        <BrowsePathField
          kind="jar"
          label="Client jar"
          hint={version ? jarHint(version, detectedJar, jar) : 'Optional.'}
          value={jar}
          placeholder={detectedJar || 'Not found automatically'}
          browseLabel={`Browse for ${version || 'selected version'} client jar`}
          startPath={jar || detectedJar}
          onChange={setJar}
        />
        <BrowsePathField
          kind="pack"
          label="Texture pack"
          hint="Optional. Overrides the client jar textures."
          value={pack}
          placeholder="Not set"
          browseLabel={`Browse for ${version || 'selected version'} texture pack`}
          onChange={setPack}
        />
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!version}>
          Add version
        </Button>
      </DialogFooter>
    </form>
  )
}

function TexturesBadge({
  ok,
  checking
}: {
  ok: boolean | undefined
  checking: boolean
}): ReactElement | null {
  if (checking)
    return (
      <StatusBadge tone="neutral" icon={LoaderCircle}>
        Checking textures
      </StatusBadge>
    )
  if (ok === undefined) return null
  return ok ? (
    <StatusBadge tone="success" icon={CircleCheck}>
      Textures ready
    </StatusBadge>
  ) : (
    <StatusBadge tone="warning" icon={TriangleAlert}>
      No textures
    </StatusBadge>
  )
}

export function Minecraft({ settings }: { settings: Settings }): ReactElement {
  const availability = useAvailability()
  const requirements = availability.data?.requirements
  const problem = packProblem(availability.data)
  // an empty field is not an error: the badge and the hint say what to do
  const noJar = problem?.startsWith(NO_CLIENT_JAR)
  const found = useLocations()
  const missing = useMissingPaths()
  const save = useSaveSettings()
  const installations = useInstallations()
  const target = settings.minecraftVersion ?? DEFAULT_MINECRAFT_VERSION
  const installed = installations.data ?? []
  const configured = settings.minecraftFiles ?? {}
  const versions = visibleMinecraftVersions(target, configured)
  const addable = addableMinecraftVersions(versions)
  const [addOpen, setAddOpen] = useState(false)
  const checking = availability.isFetching
  const fields: {
    key: 'schematics' | 'saves'
    label: string
    help: string
    browse: 'folder'
    badge: StatusTone
    empty?: string
  }[] = [
    {
      key: 'schematics',
      label: 'Exported schematics folder',
      help: 'Where Export copies finished builds. Defaults to your user data; choose a Litematica folder if you prefer.',
      browse: 'folder',
      badge: requirements?.export.ok ? 'ready' : 'needed',
      empty: 'Use the default export folder'
    },
    {
      key: 'saves',
      label: 'Worlds folder',
      help: 'Lets you place a build straight into a world.',
      browse: 'folder',
      badge: 'optional'
    }
  ]
  return (
    <div className="flex flex-col gap-6">
      <SettingsPanel title="Minecraft target and files">
        <SettingsRow
          title="Default Minecraft target"
          detail="Used for new builds and Labs. Existing builds keep their own target."
        >
          <MinecraftVersionSelect
            value={target}
            onChange={(minecraftVersion) => {
              save.mutate({ minecraftVersion })
              refreshAvailability()
            }}
          />
        </SettingsRow>
        {versions.map((version) => {
          const auto = installed.find((item) => item.version === version)?.jar ?? ''
          // the single legacy jar/pack belongs to 26.3, as in resolveLocations (src/main/app/locations.ts)
          const legacy = version === DEFAULT_MINECRAFT_VERSION
          const savedJar = configured[version]?.jar ?? (legacy ? settings.jar : '')
          const savedPack = configured[version]?.pack ?? (legacy ? settings.pack : '')
          const isTarget = version === target
          // the check covers only the default version; a texture pack replaces the jar
          const broken = isTarget && problem && !noJar ? (savedPack ? 'pack' : 'jar') : undefined
          return (
            <div key={version} className="flex flex-col gap-4 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="font-medium text-fg">Minecraft {version}</h3>
                  {isTarget && <Badge variant="outline">Default</Badge>}
                  {isTarget && <TexturesBadge ok={requirements?.pack.ok} checking={checking} />}
                </div>
                {!isTarget && (
                  <Button
                    variant="ghost"
                    aria-label={`Remove Minecraft ${version}`}
                    onClick={() =>
                      save.mutate({ minecraftFiles: withoutVersionFiles(configured, version) })
                    }
                  >
                    <Trash2 aria-hidden />
                    Remove
                  </Button>
                )}
              </div>
              <VersionPath
                version={version}
                kind="jar"
                saved={savedJar}
                detected={auto}
                settings={settings}
                hint={`${isTarget ? 'Source of block textures.' : `Only for builds that target Minecraft ${version}.`} ${jarHint(version, auto, savedJar)}`}
                problem={broken === 'jar' ? problem : undefined}
                issue={isTarget && !savedPack ? 'pack' : undefined}
              />
              <VersionPath
                version={version}
                kind="pack"
                saved={savedPack}
                detected=""
                settings={settings}
                hint="Optional. A resource pack ZIP used instead of the client jar’s textures."
                problem={broken === 'pack' ? problem : undefined}
                issue={isTarget && savedPack ? 'pack' : undefined}
              />
            </div>
          )
        })}
        {addable.length > 0 && (
          <SettingsRow
            title="Other versions"
            detail="Configure a client jar or texture pack for another Minecraft version."
          >
            <Button variant="outline" onClick={() => setAddOpen(true)}>
              <Plus aria-hidden />
              Add version
            </Button>
          </SettingsRow>
        )}
      </SettingsPanel>
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          {addOpen && (
            <AddVersionForm
              addable={addable}
              installed={installed}
              onCancel={() => setAddOpen(false)}
              onAdd={(version, files) => {
                save.mutate({ minecraftFiles: withVersionFiles(configured, version, files) })
                setAddOpen(false)
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      <SettingsPanel title="Game folders">
        {fields.map((f) => {
          const [tone, text] = BADGE[f.badge]
          return (
            <div key={f.key} className="p-4">
              <Field
                id={`setting-${f.key}`}
                label={
                  <span className="flex flex-wrap items-center gap-2">
                    {f.label}
                    <StatusBadge tone={tone} icon={ICON[tone]}>
                      {text}
                    </StatusBadge>
                  </span>
                }
                hint={f.help}
                error={
                  settings[f.key] && missing.has(f.key)
                    ? 'Nothing is at this path. Check it, or empty the field to use what Builder Studio finds.'
                    : undefined
                }
              >
                <SettingInput
                  setting={f.key}
                  value={settings[f.key]}
                  placeholder={found[f.key] || f.empty}
                  browse={f.browse}
                  label={f.label}
                />
              </Field>
            </div>
          )
        })}
      </SettingsPanel>
    </div>
  )
}
