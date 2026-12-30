import { lazy, Suspense, useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Download, FolderOpen, LayoutGrid, List, MoreHorizontal, Plus, Search } from 'lucide-react'
import { BetaBadge } from '@/shared/ui/primitives/badge'
import { Button } from '@/shared/ui/primitives/button'
import { Chip } from '@/shared/ui/primitives/chip'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuTrigger
} from '@/shared/ui/primitives/context-menu'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/shared/ui/primitives/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/shared/ui/primitives/dropdown-menu'
import { Field } from '@/shared/ui/primitives/field'
import { IconButton } from '@/shared/ui/primitives/icon-button'
import { Input } from '@/shared/ui/primitives/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/shared/ui/primitives/select'
import { LoadingText } from '@/shared/ui/primitives/spinner'
import { SegmentedControl, SegmentedControlItem } from '@/shared/ui/primitives/toggle-group'
import { Alert } from '@/shared/ui/feedback/Alert'
import { ConfirmDestructive } from '@/shared/ui/feedback/ConfirmDestructive'
import { EmptyState } from '@/shared/ui/feedback/EmptyState'
import { ErrorState } from '@/shared/ui/feedback/ErrorState'
import { LoadingState } from '@/shared/ui/feedback/LoadingState'
import { BuildCard } from '@/shared/ui/data/ImageCards'
import { CardGrid } from '@/shared/ui/layout/Grids'
import { PageHeader } from '@/shared/ui/layout/PageHeader'
import { StatusBadge } from '@/shared/ui/status/StatusBadge'
import { Tip } from '@/shared/ui/common/Tip'
import { buildUrl } from '@/shared/lib/urls'
import { usePublishOffered } from '@/entities/account/model/account'
import { useAvailability } from '@/entities/availability/model/availability'
import { useBuilds } from '@/entities/build/model/builds'
import { useJobs } from '@/entities/job/model/jobs'
import { useSettings } from '@/entities/settings/model/settings'
import { useReview } from '@/entities/review/model/review'
import {
  STATE_LABEL,
  buildMeta,
  buildState,
  shownBuilds,
  useGalleryDialog,
  type BuildState,
  type Sort
} from '@/entities/build/model/gallery'
import { type Availability, type BuildSummary } from '@shared/api'
import { PROJECT_NAME_MAX_LENGTH } from '@shared/constants'
import { plain } from '@/shared/lib/format'
import { STARTUP_MARKS, markStartupOnce, scheduleFirstUsableFrame } from '@/shared/lib/startup'
import { isEngineOutdated } from '@shared/availability'
import { useFixIssue } from '@/entities/availability/model/setupFix'
import {
  openSetup,
  useDeleteBuild,
  useGalleryLayout,
  useRenameBuild,
  type GalleryLayout
} from '../model/buildActions'
import { openPublish } from '@/features/publish-build/model/store'
import { openRenderStudio } from '@/features/render-studio/model/store'

// Loaded on first dialog open so project/schematic import features stay out of initial boot.
const NewBuildDialog = lazy(() =>
  import('./NewBuildDialog').then((m) => ({ default: m.NewBuildDialog }))
)
const ImportDialog = lazy(() =>
  import('@/features/import-projects/ui/ImportProjects').then((m) => ({ default: m.ImportDialog }))
)

const TONE: Record<Exclude<BuildState, 'running'>, 'warning' | 'neutral' | 'success'> = {
  review: 'warning',
  progress: 'neutral',
  exported: 'success'
}
const STATES = ['all', 'running', 'progress', 'review', 'exported'] as const

export function Gallery(): ReactElement {
  const settings = useSettings().data
  const builds = useBuilds()
  useEffect(() => void markStartupOnce(STARTUP_MARKS.initialRoute), [])
  useEffect(() => {
    if (!builds.isSuccess) return
    markStartupOnce(STARTUP_MARKS.galleryReady)
    return scheduleFirstUsableFrame()
  }, [builds.isSuccess])
  const navigate = useNavigate()
  const jobs = useJobs((s) => s.jobs)
  const drafts = useReview((s) => s.drafts)
  const dialog = useGalleryDialog((s) => s.open)
  const [openedNew, setOpenedNew] = useState(false)
  const [openedImport, setOpenedImport] = useState(false)
  if (dialog === 'new' && !openedNew) setOpenedNew(true)
  if (dialog === 'import' && !openedImport) setOpenedImport(true)
  const setDialog = (open: 'new' | 'import' | null): void => useGalleryDialog.setState({ open })
  const [query, setQuery] = useState('')
  const [state, setState] = useState<BuildState | 'all'>('all')
  const [sort, setSort] = useState<Sort>('changed')
  const workspace = settings?.workspace ?? ''
  const [layout, setLayout] = useGalleryLayout(workspace)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [doomed, setDoomed] = useState<string | null>(null)

  const running = new Set(jobs.filter((j) => j.state === 'running').map((j) => j.spec.build))
  const reviews = new Set(
    Object.entries(drafts)
      .filter(([, d]) => d.requestId)
      .map(([b]) => b)
  )
  const stateOf = (b: BuildSummary): BuildState => buildState(b, running, reviews)
  const all = builds.data ?? []
  const shown = shownBuilds(all, { query, state, sort, stateOf })
  const count = (s: BuildState | 'all'): number =>
    s === 'all' ? all.length : all.filter((b) => stateOf(b) === s).length
  const open = (name: string): void => void navigate({ to: '/build/$name', params: { name } })
  const renderCard = (b: BuildSummary, cardLayout?: 'card' | 'row'): ReactElement => (
    <Card
      key={b.name}
      layout={cardLayout}
      build={b}
      now={builds.dataUpdatedAt}
      state={stateOf(b)}
      onOpen={() => open(b.name)}
      onRender={() => openRenderStudio({ build: b.name })}
      onRename={() => setRenaming(b.name)}
      onDelete={() => setDoomed(b.name)}
    />
  )
  const path = <span className="font-mono">{workspace}</span>

  const header = (
    <PageHeader
      title="Builds"
      meta={
        workspace && (
          <span className="text-sm text-fg-secondary">
            {builds.isLoading ? (
              <LoadingText>Scanning builds in {path}</LoadingText>
            ) : all.length ? (
              <>
                {all.length} {all.length === 1 ? 'build' : 'builds'} in {path}
              </>
            ) : (
              <>No builds yet in {path}</>
            )}
          </span>
        )
      }
      actions={
        <span className="flex gap-2 max-sm:hidden">
          <Button variant="outline" onClick={() => setDialog('import')}>
            <Download aria-hidden />
            Import builds
          </Button>
          <NewBuildButton onClick={() => setDialog('new')} />
        </span>
      }
    />
  )

  let body: ReactNode
  if (settings && !workspace)
    body = (
      <EmptyState
        icon={FolderOpen}
        size="page"
        title="No workspace set yet"
        action={
          <Button variant="primary" onClick={openSetup}>
            Open setup
          </Button>
        }
      >
        Builder Studio keeps your builds in a workspace folder. Choose one to start.
      </EmptyState>
    )
  else if (builds.isError)
    body = (
      <ErrorState
        layout="centered"
        title="Can’t open the workspace folder"
        error={builds.error}
        onRetry={() => builds.refetch()}
        action={
          <Button
            variant="primary"
            onClick={() => void navigate({ to: '/settings', search: { section: 'general' } })}
          >
            Choose another folder…
          </Button>
        }
      >
        <span className="font-mono">{workspace}</span>. The folder was moved or renamed, or its
        drive isn’t connected. Your builds are not deleted.
      </ErrorState>
    )
  else if (builds.isLoading) body = <LoadingState label="Scanning builds" layout="cards" rows={8} />
  else if (!all.length)
    body = (
      <EmptyState
        icon={Plus}
        size="page"
        title="Start your first build"
        action={<NewBuildButton onClick={() => setDialog('new')} />}
        secondary={
          <Button variant="outline" onClick={() => setDialog('import')}>
            Import builds
          </Button>
        }
      >
        A build is a folder in builds\ with a generator script, a design log and a README. Name it,
        then describe it to the assistant or edit build.py.
      </EmptyState>
    )
  else
    body = (
      <>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Input
            aria-label="Search builds"
            placeholder="Search"
            leading={<Search aria-hidden />}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={query ? () => setQuery('') : undefined}
            className="w-full sm:w-70"
          />
          <div role="group" aria-label="Status" className="flex flex-wrap gap-1.5">
            {STATES.map((s) => (
              <Chip key={s} size="default" selected={state === s} onClick={() => setState(s)}>
                {s === 'all' ? 'All' : STATE_LABEL[s]} {count(s)}
              </Chip>
            ))}
          </div>
          <div className="flex-1" />
          <Select value={sort} onValueChange={(v) => setSort(v as Sort)}>
            <SelectTrigger aria-label="Sort builds" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="changed">Last changed</SelectItem>
              <SelectItem value="name">Name</SelectItem>
              <SelectItem value="status">Status</SelectItem>
            </SelectContent>
          </Select>
          <SegmentedControl
            aria-label="Layout"
            value={layout}
            onValueChange={(v) => v && setLayout(v as GalleryLayout)}
          >
            <SegmentedControlItem value="grid" aria-label="Grid">
              <LayoutGrid aria-hidden />
            </SegmentedControlItem>
            <SegmentedControlItem value="list" aria-label="List">
              <List aria-hidden />
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
        {!shown.length ? (
          <EmptyState
            icon={Search}
            variant="no-results"
            title={query ? `No builds match “${query}”` : 'No builds in this filter'}
            action={
              <Button
                variant="outline"
                onClick={() => {
                  setQuery('')
                  setState('all')
                }}
              >
                Clear filter
              </Button>
            }
          >
            Searching {all.length} builds by name. Status filter:{' '}
            {state === 'all' ? 'All' : STATE_LABEL[state]}.
          </EmptyState>
        ) : layout === 'grid' ? (
          <CardGrid min="15rem">{shown.map((b) => renderCard(b))}</CardGrid>
        ) : (
          <ul className="flex flex-col gap-3">
            {shown.map((b) => (
              <li key={b.name}>{renderCard(b, 'row')}</li>
            ))}
          </ul>
        )}
      </>
    )

  const renamingBuild = renaming ? (all.find((b) => b.name === renaming) ?? null) : null
  const doomedBuild = doomed ? (all.find((b) => b.name === doomed) ?? null) : null
  const takenDisplayNames = all.map((b) => b.displayName || b.name)
  const takenFolders = all.map((b) => b.name)

  return (
    <div className="flex min-h-full flex-col">
      <div className="mx-auto flex w-full max-w-wide flex-1 flex-col gap-4 px-4 pt-6 pb-8 sm:px-8">
        {header}
        <EngineBanner />
        {body}
      </div>
      {/* only beside a list: the empty and error states carry their own action */}
      {all.length > 0 && (
        <div className="sticky bottom-0 border-t border-border-default bg-surface px-4 py-3 sm:hidden">
          <NewBuildButton className="w-full" onClick={() => setDialog('new')} />
        </div>
      )}
      {openedNew && (
        <Suspense fallback={null}>
          <NewBuildDialog
            open={dialog === 'new'}
            onOpenChange={(o) => setDialog(o ? 'new' : null)}
            takenDisplayNames={takenDisplayNames}
            takenFolders={takenFolders}
          />
        </Suspense>
      )}
      {openedImport && (
        <Suspense fallback={null}>
          <ImportDialog
            open={dialog === 'import'}
            onOpenChange={(o) => setDialog(o ? 'import' : null)}
          />
        </Suspense>
      )}
      {renamingBuild && (
        <RenameDialog
          build={renamingBuild}
          takenDisplayNames={all
            .filter((b) => b.name !== renamingBuild.name)
            .map((b) => b.displayName || b.name)}
          onClose={() => setRenaming(null)}
        />
      )}
      <DeleteBuild build={doomedBuild} onClose={() => setDoomed(null)} />
    </div>
  )
}

const newBuildNeeds = (availability: Availability | undefined): string =>
  !isEngineOutdated(availability?.requirements.engine)
    ? 'New builds need the build engine and Git'
    : availability?.requirements.git.ok
      ? 'New builds need a build engine update'
      : 'New builds need a build engine update and Git'

function NewBuildButton({
  onClick,
  className
}: {
  onClick: () => void
  className?: string
}): ReactElement {
  const availability = useAvailability().data
  const ok = availability?.features.newBuild.ok
  const button = (
    <Button
      variant="primary"
      aria-disabled={!ok}
      className={className}
      onClick={() => ok && onClick()}
    >
      <Plus aria-hidden />
      New build
    </Button>
  )
  return ok ? button : <Tip label={newBuildNeeds(availability)}>{button}</Tip>
}

function EngineBanner(): ReactElement | null {
  const availability = useAvailability().data
  const fix = useFixIssue()
  const [hidden, setHidden] = useState(false)
  if (!availability || availability.features.newBuild.ok || hidden) return null
  const engine = !availability.requirements.engine.ok
  const git = !availability.requirements.git.ok
  return (
    <Alert
      variant="banner"
      tone="warning"
      onDismiss={() => setHidden(true)}
      action={
        <span className="flex flex-wrap gap-2">
          {engine && (
            <Button size="sm" variant="primary" onClick={() => fix('engine')}>
              {isEngineOutdated(availability.requirements.engine)
                ? 'Update build engine'
                : 'Install build engine'}
            </Button>
          )}
          {git && (
            <Button size="sm" variant="outline" onClick={() => fix('git')}>
              Install Git
            </Button>
          )}
        </span>
      }
    >
      {newBuildNeeds(availability)}. Opening and reviewing builds works now.
    </Alert>
  )
}

const busyReason = 'Stop the running draft to rename or delete.'

function Card({
  build: b,
  now,
  state,
  layout = 'card',
  onOpen,
  onRender,
  onRename,
  onDelete
}: {
  build: BuildSummary
  /** When the list was fetched: ages ("12 min ago") refresh with it, as the cards are memoized per build. */
  now: number
  state: BuildState
  layout?: 'card' | 'row'
  onOpen: () => void
  onRender: () => void
  onRename: () => void
  onDelete: () => void
}): ReactElement {
  const job = useJobs((s) => s.jobs.find((j) => j.spec.build === b.name && j.state === 'running'))
  const busy = !!job
  // jobs are newest first: the build's latest job, so a later success clears the mark
  const failed = useJobs((s) => s.jobs.find((j) => j.spec.build === b.name)?.state === 'failed')
  const publishOffered = usePublishOffered(b.published)
  const status =
    b.status.map(plain).find((s) => /^current/i.test(s)) ?? (b.status[0] && plain(b.status[0]))
  const items = (
    Item: typeof DropdownMenuItem | typeof ContextMenuItem,
    Label: typeof DropdownMenuLabel | typeof ContextMenuLabel
  ): ReactNode => (
    <>
      <Item onSelect={onOpen}>Open</Item>
      <Item disabled={!b.versions.length} onSelect={onRender}>
        Render images
      </Item>
      {b.published && <Item onSelect={() => window.open(b.published)}>View on site</Item>}
      {publishOffered && (
        <Item disabled={!b.versions.length} onSelect={() => openPublish(b.name)}>
          Publish <BetaBadge className="ms-auto" />
        </Item>
      )}
      <Item disabled={busy} onSelect={onRename}>
        Rename
      </Item>
      <Item variant="destructive" disabled={busy} onSelect={onDelete}>
        Delete
      </Item>
      {busy && <Label className="max-w-60 text-xs font-normal text-fg-muted">{busyReason}</Label>}
    </>
  )
  const displayName = b.displayName || b.name
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <BuildCard
          layout={layout}
          name={displayName}
          image={b.preview ? buildUrl(b.preview, Math.round(b.previewMtime ?? b.mtime)) : null}
          status={status ?? 'No status yet'}
          meta={buildMeta(b, now)}
          badge={
            (state !== 'progress' || failed) && (
              <span className="flex flex-wrap gap-1">
                {state === 'running' ? (
                  <StatusBadge state="running">{job?.stage ?? STATE_LABEL.running}</StatusBadge>
                ) : (
                  state !== 'progress' && (
                    <StatusBadge tone={TONE[state]}>{STATE_LABEL[state]}</StatusBadge>
                  )
                )}
                {failed && <StatusBadge state="failed">Last job failed</StatusBadge>}
              </span>
            )
          }
          progress={job ? null : undefined}
          progressLabel={`Working on ${displayName}`}
          onOpen={onOpen}
          menu={
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton label={`More actions for ${displayName}`} size="icon-sm">
                  <MoreHorizontal aria-hidden />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {items(DropdownMenuItem, DropdownMenuLabel)}
              </DropdownMenuContent>
            </DropdownMenu>
          }
        />
      </ContextMenuTrigger>
      <ContextMenuContent aria-label={displayName}>
        {items(ContextMenuItem, ContextMenuLabel)}
      </ContextMenuContent>
    </ContextMenu>
  )
}

function RenameDialog({
  build,
  takenDisplayNames,
  onClose
}: {
  build: Pick<BuildSummary, 'name' | 'displayName'>
  takenDisplayNames: string[]
  onClose: () => void
}): ReactElement {
  const displayName = build.displayName || build.name
  const { to, setTo, error, saving, submit } = useRenameBuild(
    { name: build.name, displayName },
    takenDisplayNames,
    onClose
  )
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename {displayName}</DialogTitle>
        </DialogHeader>
        <form
          id="rename-build"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <Field
            label="Project name"
            error={error || undefined}
            hint={
              <>
                Up to {PROJECT_NAME_MAX_LENGTH} characters. Keeps folder{' '}
                <span className="font-mono">builds\{build.name.replaceAll('/', '\\')}</span> intact.
              </>
            }
          >
            <Input autoFocus value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="rename-build"
            variant="primary"
            aria-disabled={!!error}
            loading={saving}
          >
            Rename
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DeleteBuild({
  build,
  onClose
}: {
  build: Pick<BuildSummary, 'name' | 'displayName'> | null
  onClose: () => void
}): ReactElement {
  const { size, archive } = useDeleteBuild(build?.name ?? null)
  const displayName = build ? build.displayName || build.name : ''
  const base = build?.name.split('/').pop()
  const mono = (s: string): ReactElement => <span className="font-mono">{s}</span>
  return (
    <ConfirmDestructive
      open={!!build}
      onOpenChange={(o) => !o && onClose()}
      title={`Delete ${displayName}?`}
      action="Delete build"
      onConfirm={archive}
    >
      <p>
        The scripts, {mono('DESIGN.md')} and {mono('data\\')} move to{' '}
        {mono(`builds\\_archive\\${base}\\`)}, so they stay in Git as reference.
      </p>
      <p>
        {mono('out\\')} (drafts and renders
        {size.data !== undefined ? `, ${(size.data / 1e6).toFixed(1)} MB` : ''}) goes to the Recycle
        Bin.
      </p>
      <p>Full builds already copied to the game’s schematics folder are not touched.</p>
    </ConfirmDestructive>
  )
}
