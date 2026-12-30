import type {
  Published,
  PublishForm,
  PublishProblem,
  PublishRun,
  SiteFeatures,
  SiteState
} from '@shared/api'
import type { Picture } from '@/shared/ui/data/Pictures'
import type { FormErrors } from './form'

export interface FormView {
  name: 'form'
  /** "Update X": the build is online, and its new version replaces it at once. */
  update: boolean
  /** Goes online without a moderator. */
  atOnce: boolean
  username?: string | null
  site: string
  origin: string
  features: SiteFeatures | null
  problem: PublishProblem | null
  /** The last upload was stopped. */
  stopped: boolean
  /** A moderator turned the build down or hid it, and why. */
  refused?: { hidden: boolean; reason: string | null }
  form: PublishForm
  errors: FormErrors
  pictures: Picture[]
  tagText: string
  suggestions: readonly string[]
  versions: { path: string; label: string; description?: string }[]
  version: string
  /** The pictures are being prepared. */
  sending: boolean
  onChange: (change: Partial<PublishForm>) => void
  onTagText: (text: string) => void
  onVersion: (path: string) => void
  onPictures: () => void
  onFix: () => void
  onSubmit: () => void
}

export interface PicturesView {
  name: 'pictures'
  max: number
  chosen: Picture[]
  own: Picture[]
  views: Picture[]
  making: boolean
  onChange: (ids: string[]) => void
  onStudio: () => void
  onMake: () => void
  onBack: () => void
  onUse: () => void
}

export interface PublishedView {
  name: 'published'
  site: Published
  origin: string
  problem: PublishProblem | null
  checking: boolean
  /** A version the site doesn't have yet. */
  newer?: string
  cover?: string
  paused: boolean
  onUpdate: () => void
  onFix: () => void
  onRemove: () => Promise<void>
}

/** What the Publish dialog shows. */
export type PublishView =
  | { name: 'loading' }
  | {
      name: 'sign-in'
      signIn: SiteState['signIn']
      onSignIn: (action: 'start' | 'reopen') => void
      onCancel: () => void
    }
  | FormView
  | PicturesView
  | {
      name: 'upload' | 'failed'
      run: PublishRun
      cover: string
      onStop: () => void
      onRetry: () => void
      onBack: () => void
    }
  | { name: 'done'; result: Published; update: boolean; cover: string }
  | PublishedView
  | { name: 'gone'; onPublish: () => void }
  | { name: 'too-old'; minecraftVersion: string; onExport: () => void }
