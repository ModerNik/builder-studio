import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import {
  ArrowLeft,
  Camera,
  Check,
  ExternalLink,
  HardDrive,
  Images,
  RefreshCw,
  Rocket,
  RotateCcw,
  Send
} from 'lucide-react'
import type { Published, PublishProblem, PublishRun } from '@shared/api'
import { fileSize } from '@/shared/lib/format'
import { Alert, InlineNotice } from '@/shared/ui/feedback/Alert'
import { ConfirmDestructive } from '@/shared/ui/feedback/ConfirmDestructive'
import { EmptyState } from '@/shared/ui/feedback/EmptyState'
import { CopyButton } from '@/shared/ui/common/CopyButton'
import { useElapsed, useVisibleNow } from '@/shared/ui/common/time'
import { ImageMedia } from '@/shared/ui/data/ImageCards'
import { PictureOrder, PictureTile, type Picture } from '@/shared/ui/data/Pictures'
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
import { IconButton } from '@/shared/ui/primitives/icon-button'
import { LoadingText } from '@/shared/ui/primitives/spinner'
import { JobStageIndicator } from '@/shared/ui/status/JobStageIndicator'
import type { FormView, PicturesView, PublishedView, PublishView } from '../model/view'
import { FormNote, PublishFormFields } from './PublishForm'

interface Frame {
  title: ReactNode
  lead?: ReactNode
  /** The form and its pictures: wider, and a full-height sheet on a phone. */
  large?: boolean
  back?: { label: string; onClick: () => void }
  body?: ReactNode
  footer: ReactNode
}

const longDate = (iso: string): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(new Date(iso))

/* ---------- sign in ---------- */

function TimeLeft({ until }: { until: number }): ReactElement {
  const seconds = Math.max(0, Math.round((until - useVisibleNow('second')) / 1000))
  return (
    <span className="tabular-nums">
      Expires in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  )
}

function signInFrame({
  signIn,
  onSignIn,
  onCancel
}: Extract<PublishView, { name: 'sign-in' }>): Frame {
  const cancel = (
    <Button variant="ghost" onClick={onCancel}>
      Cancel
    </Button>
  )
  if (signIn?.status === 'waiting')
    return {
      title: 'Continue in your browser',
      lead: 'Check that you see the same code there, then confirm.',
      body: (
        <>
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-border-subtle bg-surface-sunken px-4 py-5">
            <span className="font-mono text-2xl font-semibold tracking-widest text-fg select-text">
              {signIn.code}
            </span>
            <CopyButton text={signIn.code ?? ''} label="Copy the code" />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-fg-secondary">
            <LoadingText>Waiting for you</LoadingText>
            {signIn.expires && <TimeLeft until={signIn.expires} />}
          </div>
        </>
      ),
      footer: (
        <>
          {cancel}
          <Button key="again" variant="outline" autoFocus onClick={() => onSignIn('reopen')}>
            <ExternalLink aria-hidden /> Open browser again
          </Button>
        </>
      )
    }
  const failed = signIn && signIn.status !== 'starting' ? signIn : null
  return {
    title: 'Sign in to publish',
    lead: failed ? undefined : 'Your browser will open so you can sign in or create an account.',
    body:
      failed?.status === 'denied' ? (
        <Alert tone="danger" title="Sign-in was cancelled">
          You declined it in the browser.
        </Alert>
      ) : failed?.status === 'expired' ? (
        <Alert tone="warning" title="The code expired">
          Try again to get a new one.
        </Alert>
      ) : failed ? (
        <Alert tone="danger" title="Sign-in didn’t work">
          {failed.message}
        </Alert>
      ) : undefined,
    footer: (
      <>
        {cancel}
        <Button
          key="start"
          variant="primary"
          autoFocus
          loading={signIn?.status === 'starting'}
          onClick={() => onSignIn('start')}
        >
          <ExternalLink aria-hidden /> {failed ? 'Try again' : 'Open browser'}
        </Button>
      </>
    )
  }
}

/* ---------- the form ---------- */

/** What keeps the person from publishing, with the action that fixes it. */
function ProblemAlert({
  problem,
  origin,
  editing = false,
  onFix
}: {
  problem: PublishProblem
  origin: string
  editing?: boolean
  onFix: () => void
}): ReactElement {
  const safe = editing && ' Your text is saved.'
  const fix = (children: ReactNode): ReactElement => (
    <Button size="sm" variant="outline" onClick={onFix}>
      {children}
    </Button>
  )
  const account = (label: string, path: string): ReactElement => (
    <ViewOnSite url={origin + path} size="sm">
      {label}
    </ViewOnSite>
  )
  switch (problem.kind) {
    case 'offline':
      return (
        <Alert
          tone="warning"
          title="Can’t connect to the site"
          action={fix(
            <>
              <RefreshCw aria-hidden /> Try again
            </>
          )}
        >
          Check your internet connection.{safe}
        </Alert>
      )
    case 'signed-out':
      return (
        <Alert tone="warning" title="You were signed out" action={fix('Sign in')}>
          Sign in again to continue.{safe}
        </Alert>
      )
    case 'paused':
      return (
        <Alert tone="info" title="Publishing is paused">
          Please try again later.{safe}
        </Alert>
      )
    case 'space':
      return (
        <Alert
          tone="warning"
          title="Not enough space"
          action={account('Your builds', '/account/builds')}
        >
          This build needs {fileSize(problem.needed)}, but you have {fileSize(problem.left)} left.
          Remove an old build, use fewer pictures or leave out the schematic.
        </Alert>
      )
    case 'too-large':
      return (
        <Alert tone="danger" title="This build is too large">
          Its schematic is {fileSize(problem.size)}. The limit is {fileSize(problem.limit)}. You can
          still publish the pictures and text without it.
        </Alert>
      )
    case 'username':
      return (
        <Alert
          tone="warning"
          title="Choose a username first"
          action={account('Choose username', '/account')}
        >
          People will see it next to your builds.
        </Alert>
      )
    case 'blocked':
      return (
        <Alert tone="danger" title="You can’t publish builds">
          A moderator has blocked your account from publishing.
        </Alert>
      )
    case 'busy':
      return (
        <Alert tone="warning" title="The site is busy">
          Try again in a few minutes.{safe}
        </Alert>
      )
    case 'gone':
    case 'other':
      return (
        <Alert tone="danger" title="Something went wrong">
          {problem.kind === 'other' ? problem.message : 'The site no longer has this build.'}
        </Alert>
      )
  }
}

function formFrame(name: string, view: FormView, onClose: () => void): Frame {
  const { problem, refused, stopped, username, atOnce, update } = view
  const known = !!username && problem?.kind !== 'signed-out'
  const failed = Object.keys(view.errors).length > 0
  return {
    title: `${update ? 'Update' : 'Publish'} ${name}`,
    lead: (
      <>
        Share it on <span className="whitespace-nowrap">{view.site}</span>
        {known && <> as {username}</>}.
      </>
    ),
    large: true,
    body: (
      <>
        {problem && (
          <ProblemAlert problem={problem} origin={view.origin} editing onFix={view.onFix} />
        )}
        {stopped && !problem && (
          <Alert tone="info" title="Upload stopped">
            Nothing was published.
          </Alert>
        )}
        {refused && (
          <Alert
            tone="danger"
            title={
              refused.hidden
                ? 'A moderator hid this build'
                : 'A moderator didn’t approve this build'
            }
          >
            {refused.reason && `“${refused.reason}”`}
          </Alert>
        )}
        <PublishFormFields {...view} quiet={!!problem || stopped || !!refused || failed} />
      </>
    ),
    footer: (
      <>
        {!atOnce && !problem && (
          <FormNote>
            {refused?.hidden
              ? 'A moderator will check it before it goes back online.'
              : 'A moderator checks every new build before it goes online.'}
          </FormNote>
        )}
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={!!problem}
          loading={view.sending}
          onClick={view.onSubmit}
        >
          <Send aria-hidden /> {atOnce ? 'Publish' : 'Send for approval'}
        </Button>
      </>
    )
  }
}

/* ---------- pictures ---------- */

function PictureGrid({
  title,
  pictures,
  view
}: {
  title: string
  pictures: Picture[]
  view: PicturesView
}): ReactElement | null {
  const ids = view.chosen.map((p) => p.id)
  if (!pictures.length) return null
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="text-xs font-medium text-fg-secondary">{title}</h3>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {pictures.map((p) => {
          const at = ids.indexOf(p.id)
          return (
            <PictureTile
              key={p.id}
              picture={p}
              place={at + 1}
              disabled={at < 0 && ids.length >= view.max}
              onToggle={() =>
                view.onChange(at < 0 ? [...ids, p.id] : ids.filter((id) => id !== p.id))
              }
            />
          )
        })}
      </div>
    </section>
  )
}

function picturesFrame(view: PicturesView): Frame {
  const { chosen, own, views, max, making } = view
  const frame = {
    title: 'Choose pictures',
    large: true,
    back: { label: 'Back to the form', onClick: view.onBack }
  }
  if (!chosen.length && !own.length && !views.length)
    return {
      ...frame,
      body: (
        <EmptyState
          icon={Images}
          title="No pictures yet"
          className="py-10"
          action={
            <Button variant="primary" autoFocus disabled={making} onClick={view.onStudio}>
              <Camera aria-hidden /> Open Render Studio
            </Button>
          }
          secondary={
            <Button variant="outline" loading={making} onClick={view.onMake}>
              Make 4 for me
            </Button>
          }
        >
          Take your own in Render Studio, or let the app make them.
        </EmptyState>
      ),
      footer: (
        <Button variant="outline" onClick={view.onBack}>
          Back
        </Button>
      )
    }
  return {
    ...frame,
    lead: 'The first picture is the cover.',
    body: (
      <>
        <section aria-label="Selected" className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h3 className="text-xs font-medium text-fg-secondary">
              Selected{' '}
              <span className="tabular-nums">
                · {chosen.length} of {max}
              </span>
            </h3>
            {chosen.length > 1 && (
              <span className="text-xs text-fg-muted">Drag to change the order</span>
            )}
          </div>
          <PictureOrder pictures={chosen} onChange={view.onChange} />
        </section>
        {chosen.length >= max && (
          <InlineNotice>That’s the most you can add. Remove one to pick another.</InlineNotice>
        )}
        <PictureGrid title="From Render Studio" pictures={own} view={view} />
        <PictureGrid title="Automatic views" pictures={views} view={view} />
      </>
    ),
    footer: (
      <>
        <Button variant="outline" className="me-auto" onClick={view.onStudio}>
          <Camera aria-hidden /> <span className="max-sm:sr-only">Open Render Studio</span>
        </Button>
        <Button variant="primary" autoFocus disabled={!chosen.length} onClick={view.onUse}>
          <Check aria-hidden /> Use {chosen.length} {chosen.length === 1 ? 'picture' : 'pictures'}
        </Button>
      </>
    )
  }
}

/* ---------- upload and result ---------- */

const STAGES = [
  { id: 'files', label: 'Preparing files' },
  { id: 'upload', label: 'Uploading files' },
  { id: 'pictures', label: 'Uploading pictures' },
  { id: 'finish', label: 'Finishing up' }
]

const Cover = ({ src, children }: { src?: string; children: ReactNode }): ReactElement => (
  <div className="flex min-w-0 items-center gap-3">
    <ImageMedia
      src={src}
      aspect="16 / 10"
      className="w-28 rounded-lg border border-border-subtle"
    />
    <div className="flex min-w-0 flex-col gap-1">{children}</div>
  </div>
)

function Stages({ run, onStop }: { run: PublishRun; onStop: () => void }): ReactElement {
  const running = run.state === 'running'
  const seconds = useElapsed(run.started, running)
  return (
    <JobStageIndicator
      title="Publish"
      stages={run.schematic ? STAGES : STAGES.slice(2)}
      current={run.stage}
      state={running ? 'running' : 'failed'}
      seconds={running ? seconds : undefined}
      onStop={run.stage === 'finish' ? undefined : onStop}
    />
  )
}

function uploadFrame(
  name: string,
  { run, cover, onStop, onRetry, onBack }: Extract<PublishView, { name: 'upload' | 'failed' }>,
  onClose: () => void
): Frame {
  const stages = <Stages run={run} onStop={onStop} />
  if (run.state !== 'running')
    return {
      title: 'The upload didn’t finish',
      body: (
        <>
          {stages}
          {run.problem?.kind === 'busy' ? (
            <Alert tone="danger" title="The site is busy">
              Try again in a few minutes.
            </Alert>
          ) : run.problem?.kind === 'other' ? (
            <Alert tone="danger" title="Something went wrong">
              {run.problem.message}
            </Alert>
          ) : (
            <Alert tone="danger" title="The connection was lost">
              Try again to continue where it stopped.
            </Alert>
          )}
        </>
      ),
      footer: (
        <>
          <Button variant="ghost" onClick={onBack}>
            Back to the form
          </Button>
          <Button variant="primary" autoFocus onClick={onRetry}>
            <RotateCcw aria-hidden /> Try again
          </Button>
        </>
      )
    }
  const what = run.stage === 'pictures' ? 'Picture' : 'File'
  return {
    title: `Uploading ${name}`,
    body: (
      <>
        {stages}
        <Cover src={cover}>
          {run.total > 0 && (
            <span className="font-medium tabular-nums">
              {what} {Math.min(run.done + 1, run.total)} of {run.total}
            </span>
          )}
        </Cover>
      </>
    ),
    footer: (
      <Button variant="outline" autoFocus onClick={onClose}>
        Continue in background
      </Button>
    )
  }
}

function LinkBox({ url }: { url: string }): ReactElement {
  const parts = url.replace(/^https?:\/\//, '').split('/')
  return (
    <div className="flex items-center gap-1 rounded-lg border border-border-default bg-surface-sunken ps-3 pe-1">
      <span className="min-w-0 flex-1 py-1.5 wrap-break-word text-fg select-text">
        {parts.map((part, i) => (
          <span key={i}>
            {i > 0 && (
              <>
                /<wbr />
              </>
            )}
            {part}
          </span>
        ))}
      </span>
      <CopyButton text={url} label="Copy the link" />
    </div>
  )
}

const ViewOnSite = ({
  url,
  primary,
  size,
  children = 'View on site'
}: {
  url: string
  primary?: boolean
  size?: 'sm'
  children?: ReactNode
}): ReactElement => (
  <Button asChild size={size} variant={primary ? 'primary' : 'outline'}>
    <a href={url} target="_blank" rel="noreferrer" autoFocus={primary}>
      <ExternalLink aria-hidden /> {children}
    </a>
  </Button>
)

function doneFrame(
  name: string,
  { result, update, cover }: { result: Published; update: boolean; cover: string },
  onClose: () => void
): Frame {
  const { url } = result
  if (result.status !== 'published')
    return {
      title: 'Sent for approval',
      lead: `A moderator will check ${name} before it goes online.`,
      body: (
        <Cover src={cover}>
          <span className="text-sm text-fg-secondary">
            Open Publish any time to see if it’s approved.
          </span>
        </Cover>
      ),
      footer: (
        <>
          {url && <ViewOnSite url={url}>View page</ViewOnSite>}
          <Button variant="primary" autoFocus onClick={onClose}>
            Done
          </Button>
        </>
      )
    }
  return {
    title: update ? 'Your update is online' : `${name} is online`,
    body: (
      <>
        <ImageMedia
          src={cover}
          alt="Cover picture"
          aspect="16 / 7"
          className="rounded-xl border border-border-subtle"
        />
        {url && <LinkBox url={url} />}
      </>
    ),
    footer: (
      <>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
        {url && <ViewOnSite url={url} primary />}
      </>
    )
  }
}

/* ---------- already published ---------- */

function RemoveButton({
  name,
  disabled,
  onRemove
}: {
  name: string
  disabled: boolean
  onRemove: () => Promise<void>
}): ReactElement {
  const [asking, setAsking] = useState(false)
  return (
    <>
      <Button
        variant="ghost"
        disabled={disabled}
        className="me-auto text-danger-text can-hover:bg-danger-subtle can-hover:text-danger-text"
        onClick={() => setAsking(true)}
      >
        Remove
      </Button>
      <ConfirmDestructive
        open={asking}
        onOpenChange={setAsking}
        title={`Remove ${name} from the site?`}
        action="Remove from site"
        onConfirm={onRemove}
      >
        <p>This deletes its page, pictures, likes and download count. You can’t undo it.</p>
        <p>Your project stays on this PC.</p>
      </ConfirmDestructive>
    </>
  )
}

function publishedFrame(name: string, view: PublishedView): Frame {
  const { site, problem, newer, paused } = view
  const waiting = site.status === 'pending'
  const cant = !!problem || view.checking
  const older = !!newer && !waiting && !paused && !problem
  return {
    title: waiting ? `${name} is waiting for approval` : `${name} is online`,
    lead: waiting ? 'A moderator will check it before it goes online.' : undefined,
    body: (
      <>
        {problem ? (
          <ProblemAlert problem={problem} origin={view.origin} onFix={view.onFix} />
        ) : paused ? (
          <Alert tone="info" title="Publishing is paused">
            Your build stays online, but you can’t update it right now.
          </Alert>
        ) : (
          older && (
            <Alert tone="info" title="You have a newer version">
              Publish to share <span className="font-mono text-sm">{newer}</span>.
            </Alert>
          )
        )}
        <Cover src={view.cover}>
          <span className="font-mono text-sm">{site.version}</span>
          <span className="text-sm text-fg-secondary">
            {waiting ? 'Sent' : 'Published'} {longDate(site.at)}
          </span>
        </Cover>
        {site.url && <LinkBox url={site.url} />}
      </>
    ),
    footer: (
      <>
        <RemoveButton name={name} disabled={cant} onRemove={view.onRemove} />
        {older && site.url && <ViewOnSite url={site.url} />}
        {!waiting && !paused && (
          <Button variant={older ? 'primary' : 'outline'} disabled={cant} onClick={view.onUpdate}>
            {older && <Send aria-hidden />} Publish
          </Button>
        )}
        {!older && site.url && <ViewOnSite url={site.url} primary />}
      </>
    )
  }
}

/* ---------- the dialog ---------- */

function frameOf(name: string, view: PublishView, onClose: () => void): Frame {
  const close = (
    <Button variant="ghost" onClick={onClose}>
      Close
    </Button>
  )
  switch (view.name) {
    case 'loading':
      return {
        title: `Publish ${name}`,
        body: <LoadingText className="py-6 text-fg-secondary">Loading</LoadingText>,
        footer: close
      }
    case 'sign-in':
      return signInFrame(view)
    case 'form':
      return formFrame(name, view, onClose)
    case 'pictures':
      return picturesFrame(view)
    case 'upload':
    case 'failed':
      return uploadFrame(name, view, onClose)
    case 'done':
      return doneFrame(name, view, onClose)
    case 'published':
      return publishedFrame(name, view)
    case 'gone':
      return {
        title: `${name} is no longer online`,
        lead: 'Your project is still on this PC, so you can publish it again.',
        footer: (
          <>
            {close}
            <Button variant="primary" autoFocus onClick={view.onPublish}>
              <Send aria-hidden /> Publish
            </Button>
          </>
        )
      }
    case 'too-old':
      return {
        title: 'This build can’t be published',
        body: (
          <EmptyState icon={HardDrive} title={`Minecraft ${view.minecraftVersion} isn’t supported`}>
            The site only accepts builds for Minecraft 1.13 and newer.
          </EmptyState>
        ),
        footer: (
          <>
            {close}
            <Button variant="primary" autoFocus onClick={view.onExport}>
              <Rocket aria-hidden /> Export instead
            </Button>
          </>
        )
      }
  }
}

/** One dialog whose content changes as the person moves on. `name` is the project's name. */
export function PublishDialog({
  name,
  view,
  open = true,
  onClose
}: {
  name: string
  view: PublishView
  open?: boolean
  onClose: () => void
}): ReactElement {
  const content = useRef<HTMLDivElement>(null)
  const { title, lead, large, back, body, footer } = frameOf(name, view, onClose)
  const step = view.name === 'sign-in' ? `sign-in ${view.signIn?.status}` : view.name
  // the button that had the focus went away with its step; one with autoFocus already has it
  useEffect(() => {
    const el = content.current
    if (el && !el.contains(document.activeElement)) el.focus()
  }, [step])
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        ref={content}
        size={large ? 'lg' : 'default'}
        phone={large ? 'sheet' : 'centered'}
        // the dialog itself, so a message on top isn't scrolled away on a small window
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          ;(e.currentTarget as HTMLElement).focus()
        }}
        {...(!lead && { 'aria-describedby': undefined })}
      >
        <DialogHeader key={`head ${step}`}>
          <DialogTitle className="flex items-center gap-2">
            {back && (
              <IconButton
                size="icon-sm"
                label={back.label}
                className="-ms-1.5"
                onClick={back.onClick}
              >
                <ArrowLeft aria-hidden />
              </IconButton>
            )}
            <span className="min-w-0">{title}</span>
          </DialogTitle>
          {lead && <DialogDescription>{lead}</DialogDescription>}
        </DialogHeader>
        {body && (
          <DialogBody key={`body ${step}`} className="flex flex-col gap-4">
            {body}
          </DialogBody>
        )}
        <DialogFooter key={`foot ${step}`} className="flex-row flex-wrap items-center justify-end">
          {footer}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
