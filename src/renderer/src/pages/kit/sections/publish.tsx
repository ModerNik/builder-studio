import { useState, type ReactElement } from 'react'
import type { Published, PublishRun } from '@shared/api'
import type { Picture } from '@/shared/ui/data/Pictures'
import { Button } from '@/shared/ui/primitives/button'
import type { FormView, PublishedView, PublishView } from '@/features/publish-build/model/view'
import { PublishDialog } from '@/features/publish-build/ui/PublishDialog'
import { sprite, towerSketch } from '../samples'
import { Guidance, Specimens } from '../specimen'

export const meta = { group: 'Overlays', title: 'Publish dialog' }

const NAME = 'Harbor Lighthouse'
const VERSION = 'builds/harbor/out/harbor_v4.litematic'
const NOW = Date.now()
const none = (): void => {}

const COLORS = [
  ['#6f7178', '#85878d', '#5d5f66', '#9a9b9f'],
  ['#6c9f8a', '#5e8c7c', '#b4694c', '#8a5a44'],
  ['#c9b27c', '#b89d62', '#9a7f4a', '#ddc994']
]
const PICTURES: Picture[] = [
  'Front noon',
  'Front sunset',
  'Top terrace',
  'Back night',
  'South east',
  'North west'
].map((label, i) => ({ id: label, label, src: sprite(COLORS[i % 3], i + 1) }))
const COVER = towerSketch('#2b3a4a', ['#d9d4c7', '#a33f36'])

const SITE: Published = {
  id: '1',
  url: 'https://builder-studio.example/builds/harbor-lighthouse',
  status: 'published',
  reviewReason: null,
  version: 'harbor_v4',
  at: '2026-12-12T10:00:00.000Z'
}
const RUN: PublishRun = {
  build: 'harbor',
  displayName: NAME,
  version: VERSION,
  cover: PICTURES[0].id,
  schematic: true,
  update: false,
  state: 'running',
  stage: 'pictures',
  done: 2,
  total: 5,
  started: NOW - 14_000
}
const FORM: FormView = {
  name: 'form',
  update: false,
  atOnce: false,
  username: 'mason',
  site: 'builder-studio.example',
  origin: 'https://builder-studio.example',
  features: {
    publishing: { enabled: true, beta: true },
    categories: [
      { id: 'house', label: 'House' },
      { id: 'landmark', label: 'Landmark' }
    ],
    styles: [
      { id: 'medieval', label: 'Medieval' },
      { id: 'modern', label: 'Modern' }
    ],
    limits: {
      images: 10,
      imageBytes: 10_485_760,
      fileBytes: 10_485_760,
      tags: 10,
      title: 80,
      description: 4000
    }
  },
  problem: null,
  stopped: false,
  form: {
    title: NAME,
    description: 'A lighthouse on a rocky pier, with a spiral stair and a small keeper’s room.',
    category: 'landmark',
    style: null,
    tags: ['lighthouse', 'harbor'],
    madeWithAi: true,
    schematic: true,
    pictures: PICTURES.slice(0, 5).map((p) => p.id)
  },
  errors: {},
  pictures: PICTURES.slice(0, 5),
  tagText: '',
  suggestions: [],
  versions: [
    { path: VERSION, label: 'harbor_v4', description: 'Main version, with your edits' },
    { path: 'builds/harbor/out/harbor_v3.litematic', label: 'harbor_v3' }
  ],
  version: VERSION,
  sending: false,
  onChange: none,
  onTagText: none,
  onVersion: none,
  onPictures: none,
  onFix: none,
  onSubmit: none
}
const PAGE: PublishedView = {
  name: 'published',
  site: SITE,
  origin: FORM.origin,
  problem: null,
  checking: false,
  cover: COVER,
  paused: false,
  onUpdate: none,
  onFix: none,
  onRemove: () => Promise.resolve()
}
const signIn = (signIn: Extract<PublishView, { name: 'sign-in' }>['signIn']): PublishView => ({
  name: 'sign-in',
  signIn,
  onSignIn: none,
  onCancel: none
})
const upload = (run: Partial<PublishRun>): PublishView => ({
  name: run.state === 'failed' ? 'failed' : 'upload',
  run: { ...RUN, ...run },
  cover: COVER,
  onStop: none,
  onRetry: none,
  onBack: none
})
const pictures = (chosen: Picture[], own: Picture[]): PublishView => ({
  name: 'pictures',
  max: 10,
  chosen,
  own,
  views: own.length ? PICTURES.slice(4) : [],
  making: false,
  onChange: none,
  onStudio: none,
  onMake: none,
  onBack: none,
  onUse: none
})

const GROUPS: { title: string; states: Record<string, PublishView> }[] = [
  {
    title: 'Sign in',
    states: {
      'Signed out': signIn(null),
      Waiting: signIn({ status: 'waiting', code: 'WDJB-MJHT', expires: NOW + 14 * 60_000 }),
      Declined: signIn({ status: 'denied' }),
      Expired: signIn({ status: 'expired' })
    }
  },
  {
    title: 'Form',
    states: {
      'New build': FORM,
      Update: { ...FORM, update: true, atOnce: true },
      'Without the schematic': { ...FORM, form: { ...FORM.form, schematic: false } },
      'Missing fields': {
        ...FORM,
        form: { ...FORM.form, title: '', pictures: [] },
        pictures: [],
        errors: { title: 'Give your build a title.', pictures: 'Add at least one picture.' }
      },
      'Not approved': {
        ...FORM,
        refused: { hidden: false, reason: 'Please add a picture of the whole build.' }
      },
      Offline: { ...FORM, problem: { kind: 'offline' } },
      'No space': { ...FORM, problem: { kind: 'space', needed: 14_600_000, left: 3_200_000 } },
      'Too large': { ...FORM, problem: { kind: 'too-large', size: 14_600_000, limit: 10_485_760 } },
      'No username': { ...FORM, problem: { kind: 'username' }, username: null },
      Paused: { ...FORM, problem: { kind: 'paused' } },
      Blocked: { ...FORM, problem: { kind: 'blocked' } }
    }
  },
  {
    title: 'Pictures',
    states: {
      Choosing: pictures(PICTURES.slice(0, 3), PICTURES.slice(0, 4)),
      'None yet': pictures([], [])
    }
  },
  {
    title: 'Upload and result',
    states: {
      Uploading: upload({}),
      'Uploading without the schematic': upload({ schematic: false }),
      'Connection lost': upload({ state: 'failed', problem: { kind: 'offline' } }),
      Online: { name: 'done', result: SITE, update: false, cover: COVER },
      'Sent for approval': {
        name: 'done',
        result: { ...SITE, status: 'pending' },
        update: false,
        cover: COVER
      }
    }
  },
  {
    title: 'Published build',
    states: {
      Published: PAGE,
      'Newer version': { ...PAGE, newer: 'harbor_v5' },
      'Waiting for approval': { ...PAGE, site: { ...SITE, status: 'pending' } },
      'Removed on the site': { name: 'gone', onPublish: none },
      'Old Minecraft version': { name: 'too-old', minecraftVersion: '1.12.2', onExport: none }
    }
  }
]

export default function PublishSection(): ReactElement {
  const [view, setView] = useState<PublishView>(FORM)
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col gap-6">
      {GROUPS.map(({ title, states }) => (
        <Specimens key={title} title={title} className="gap-x-2 gap-y-2">
          {Object.entries(states).map(([label, state]) => (
            <Button
              key={label}
              variant="outline"
              onClick={() => {
                setView(state)
                setOpen(true)
              }}
            >
              {label}
            </Button>
          ))}
        </Specimens>
      ))}
      <Guidance>
        One dialog from signing in to the finished page. It says only what the person has to decide
        or fix, and one button is primary in every state.
      </Guidance>
      <PublishDialog name={NAME} view={view} open={open} onClose={() => setOpen(false)} />
    </div>
  )
}
