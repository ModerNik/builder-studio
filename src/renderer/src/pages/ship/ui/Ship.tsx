import { useState, type ReactElement } from 'react'
import { Link, useParams, useSearch } from '@tanstack/react-router'
import { Camera, ChevronDown, FolderOpen, Rocket, RotateCcw, Send } from 'lucide-react'
import { EXPORT_FORMAT_INFO, type ExportFormat } from '@shared/minecraft'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/primitives/button'
import { Badge, BetaBadge } from '@/shared/ui/primitives/badge'
import { Card } from '@/shared/ui/primitives/card'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger
} from '@/shared/ui/primitives/collapsible'
import { Field } from '@/shared/ui/primitives/field'
import { RadioCard, RadioGroup } from '@/shared/ui/primitives/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '@/shared/ui/primitives/select'
import { Skeleton } from '@/shared/ui/primitives/skeleton'
import { Switch } from '@/shared/ui/primitives/switch'
import { Alert } from '@/shared/ui/feedback/Alert'
import { PageHeader } from '@/shared/ui/layout/PageHeader'
import { LogViewer } from '@/shared/ui/code/LogViewer'
import { JobStageIndicator } from '@/shared/ui/status/JobStageIndicator'
import { EXPORT_STAGES, VERSION_STAGES, exceedsVanillaStructureLimit } from '../model/ship'
import { useExport } from '../model/useExport'
import { Subregions } from './Subregions'
import { usePublishOffered } from '@/entities/account/model/account'
import { errorText, versionName } from '@/entities/build/model/workspace'
import { openPublish } from '@/features/publish-build/model/store'
import { openRenderStudio } from '@/features/render-studio/model/store'

export function Ship(): ReactElement {
  const { name } = useParams({ from: '/build/$name/ship' })
  const { version } = useSearch({ from: '/build/$name/ship' })
  return <Export key={`${name}:${version}`} name={name} initialVersion={version} />
}

const FRESH = 'fresh' // a Select item can't have an empty value

function Export({ name, initialVersion }: { name: string; initialVersion?: string }): ReactElement {
  const {
    build,
    version,
    setVersion,
    minecraftVersion,
    supportedFormats,
    format,
    setFormat,
    split,
    setSplit,
    tagged,
    parts,
    unassigned,
    exportDir,
    isCustomDir,
    pickExportDir,
    resetExportDir,
    busy,
    running,
    job,
    log,
    error,
    outcome,
    exportBuild,
    cancelExport,
    revealExported
  } = useExport(name, initialVersion)
  const publishOffered = usePublishOffered(build?.published)
  const [optionsOpen, setOptionsOpen] = useState(false)

  if (!build) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-6" aria-busy="true">
        <Skeleton className="h-7 w-32" />
        <Skeleton className="h-48 w-full rounded-2xl" />
      </div>
    )
  }

  const displayName = build.displayName || name
  const saving = job?.state === 'done'
  const nbtOversize = outcome && exceedsVanillaStructureLimit(outcome.format, outcome.shape)

  return (
    <div className="flex h-full min-w-0 flex-col overflow-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-6 sm:px-6">
        <PageHeader
          title="Export"
          description={`${version ? `Saves ${versionName(version.path)} of ${displayName} to your folder ${version.path === build.mainVersion ? 'with your hand edits' : 'as it is'}, without building again.` : `Builds ${displayName} and saves the schematic to your folder.`} The export is also logged in DESIGN.md and committed to Git.`}
        />

        <Card className="gap-4 p-5">
          {running ? (
            <JobStageIndicator
              title="Export"
              stages={version ? VERSION_STAGES : EXPORT_STAGES}
              current={saving ? 'save' : job?.stage}
              state="running"
              onStop={saving ? undefined : () => void cancelExport()}
            />
          ) : (
            <Collapsible open={optionsOpen || !exportDir} onOpenChange={setOptionsOpen}>
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-[1_1_12rem]">
                  <p className="font-medium">
                    {EXPORT_FORMAT_INFO[format].label}{' '}
                    <span className="font-mono text-sm text-fg-secondary">
                      {EXPORT_FORMAT_INFO[format].extension}
                    </span>
                  </p>
                  <p className="font-mono text-sm wrap-anywhere text-fg-muted">
                    {exportDir || 'No destination folder configured'}
                  </p>
                </div>
                {build.versions.length > 0 && (
                  <Select
                    value={version?.path ?? FRESH}
                    disabled={busy}
                    onValueChange={(v) => setVersion(v === FRESH ? null : v)}
                  >
                    <SelectTrigger aria-label="Version to export" className="w-40">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={FRESH}>Fresh build</SelectItem>
                      <SelectSeparator />
                      {build.versions.map((v) => (
                        <SelectItem key={v.path} value={v.path} className="font-mono">
                          {versionName(v.path)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {exportDir && (
                  <CollapsibleTrigger asChild>
                    <Button variant="ghost">
                      Options
                      <ChevronDown
                        aria-hidden="true"
                        className={cn(
                          'transition-transform duration-fast',
                          optionsOpen && 'rotate-180'
                        )}
                      />
                    </Button>
                  </CollapsibleTrigger>
                )}
                <Button
                  variant={outcome && publishOffered ? 'outline' : 'primary'}
                  disabled={busy || !exportDir || unassigned > 0}
                  aria-describedby={unassigned ? 'export-blocked' : undefined}
                  onClick={() => void exportBuild()}
                >
                  <Rocket aria-hidden="true" />
                  {outcome ? 'Export again' : version ? 'Export version' : 'Export build'}
                </Button>
              </div>
              {unassigned > 0 && (
                <p id="export-blocked" className="mt-3 text-sm text-warning-text">
                  {unassigned === 1 ? '1 part has' : `${unassigned} parts have`} no subregion.
                  Assign every part under Options to export.
                </p>
              )}
              <CollapsibleContent className="mt-4 flex flex-col gap-4 border-t border-border-subtle pt-4">
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-fg-secondary">Export format</span>
                    <Badge variant="outline" className="font-mono">
                      Target: Minecraft {minecraftVersion}
                    </Badge>
                  </div>
                  <RadioGroup
                    aria-label="Export format"
                    value={format}
                    disabled={busy}
                    onValueChange={(v) => setFormat(v as ExportFormat)}
                    className="flex flex-wrap gap-2"
                  >
                    {supportedFormats.map((id) => {
                      const info = EXPORT_FORMAT_INFO[id]
                      return (
                        <RadioCard
                          key={id}
                          value={id}
                          disabled={busy}
                          className="min-w-44 flex-1"
                          title={
                            <span className="flex items-baseline gap-1.5 text-sm">
                              <span className="font-mono">{info.extension}</span>
                              <span>{info.label}</span>
                            </span>
                          }
                          description={info.description}
                        />
                      )
                    })}
                  </RadioGroup>
                  {format === 'nbt' && (
                    <p className="text-sm text-fg-muted">
                      Vanilla Structure Blocks cap loading at 48 × 48 × 48 in-game; WorldEdit,
                      Axiom, and datapacks load any size.
                    </p>
                  )}
                </div>

                {format === 'litematic' && (
                  <div className="flex flex-col gap-3 border-t border-border-subtle pt-4">
                    <Field
                      orientation="horizontal"
                      label="Split into subregions"
                      hint="Each group of parts becomes its own Litematica subregion that you can turn on and off in game."
                    >
                      <Switch
                        checked={split.on}
                        disabled={busy}
                        onCheckedChange={(on) => setSplit({ ...split, on })}
                      />
                    </Field>
                    {split.on &&
                      (!tagged || parts.data?.parts === null ? (
                        <p className="text-sm text-fg-muted">
                          {version
                            ? 'This version has no named parts, so it exports as one region.'
                            : 'Parts are grouped by their names. Build a draft with named parts to see and change the groups.'}
                        </p>
                      ) : parts.error ? (
                        <Alert tone="danger" title="Couldn’t read the parts">
                          {errorText(parts.error)}
                        </Alert>
                      ) : !parts.data?.parts ? (
                        <Skeleton className="h-40 w-full rounded-lg" />
                      ) : parts.data.parts.some((p) => p.group === undefined) ? (
                        <p className="text-sm text-warning-text">
                          Splitting into subregions requires a newer engine runtime.
                        </p>
                      ) : (
                        <Subregions
                          parts={parts.data.parts}
                          split={split}
                          onSplit={setSplit}
                          disabled={busy}
                        />
                      ))}
                  </div>
                )}

                <div className="flex flex-col gap-2 border-t border-border-subtle pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-fg-secondary">
                      Destination folder
                    </span>
                    {isCustomDir && (
                      <Button size="xs" variant="ghost" disabled={busy} onClick={resetExportDir}>
                        <RotateCcw aria-hidden="true" /> Reset to default
                      </Button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div
                      title={exportDir || undefined}
                      className="min-w-0 flex-1 truncate rounded-lg border border-border-default bg-surface-sunken h-(--density-control) px-3 font-mono text-sm leading-[calc(var(--density-control)-2px)] text-fg select-text"
                    >
                      {exportDir || 'No destination folder configured'}
                    </div>
                    <Button variant="outline" disabled={busy} onClick={() => pickExportDir()}>
                      Change…
                    </Button>
                  </div>
                  {!exportDir && (
                    <p className="text-sm text-warning-text">
                      Choose a destination folder above, or set a default in{' '}
                      <Link
                        to="/settings"
                        search={{ section: 'minecraft' }}
                        className="text-primary-text underline-offset-4 can-hover:hover:underline"
                      >
                        Settings › Minecraft
                      </Link>
                      .
                    </p>
                  )}
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}
        </Card>

        {error && (
          <>
            <Alert tone="danger" title="Export failed">
              {error}
            </Alert>
            {log.length > 0 && <LogViewer lines={log} label="Export log" height="h-72" />}
          </>
        )}

        {outcome && (
          <Alert
            tone={outcome.recordWarning ? 'warning' : 'success'}
            title={`Exported ${outcome.fileName}`}
            action={
              <>
                <Button size="sm" variant="outline" onClick={() => revealExported()}>
                  <FolderOpen aria-hidden="true" /> Show in folder
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <Link to="/build/$name/log" params={{ name }}>
                    Open Design log
                  </Link>
                </Button>
              </>
            }
          >
            <p className="font-mono text-sm tabular-nums">
              {outcome.shape.join(' × ')}
              {outcome.paste && ` · paste at ${outcome.paste.join(', ')}`}
            </p>
            {nbtOversize && (
              <p className="mt-1 text-sm text-warning-text">
                Dimensions exceed vanilla Structure Block’s 48 × 48 × 48 in-game limit (WorldEdit,
                Axiom, and datapacks can still load it).
              </p>
            )}
            {outcome.recordWarning && (
              <p className="mt-1 text-sm text-warning-text">
                Schematic saved, but DESIGN.md / Git step reported: {outcome.recordWarning}
              </p>
            )}
          </Alert>
        )}
        {outcome && publishOffered && (
          <Button
            variant="primary"
            size="lg"
            className="h-12 w-full"
            onClick={() => openPublish(name, version?.path)}
          >
            <Send aria-hidden="true" /> Publish <BetaBadge />
          </Button>
        )}

        <Card className="flex-row flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-medium text-fg">Showcase images</h2>
            <p className="text-sm text-fg-muted">
              {build.versions.length
                ? 'Export high-resolution PNG, WebP, or JPEG renders and multi-angle contact sheets.'
                : 'Generate a draft first to render showcase images.'}
            </p>
          </div>
          <Button
            variant="outline"
            disabled={!build.versions.length}
            onClick={() => openRenderStudio({ build: name })}
          >
            <Camera aria-hidden="true" /> Render images
          </Button>
        </Card>
      </div>
    </div>
  )
}
