import { create } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'
import type { Availability, Repair, Requirement, RuntimeAction } from '@shared/api'
import { isEngineOutdated, NO_CLIENT_JAR } from '@shared/availability'
import { errorMessage } from '@/shared/ui/feedback/errors'

export const SECTIONS = [
  'general',
  'account',
  'shortcuts',
  'minecraft',
  'linter',
  'ai',
  'agents',
  'tools',
  'experimental',
  'advanced'
] as const
export type Section = (typeof SECTIONS)[number]
export const REPAIR_SECTION: Record<Repair, Section> = {
  workspace: 'general',
  runtime: 'tools',
  minecraft: 'minecraft',
  ai: 'ai'
}

export type Issue = Requirement
interface IssueInfo {
  name: string
  why: string
  effect: string
  action: string
  section: Section
  install?: RuntimeAction
}
export const ISSUES: Record<Issue, IssueInfo> = {
  workspace: {
    name: 'Workspace folder',
    why: 'Choose where your builds are kept.',
    effect: 'Builds have nowhere to go yet',
    action: 'Set up',
    section: 'general'
  },
  engine: {
    name: 'Build engine',
    why: 'Generates and checks builds.',
    effect: 'Builds can’t be generated yet',
    action: 'Install',
    section: 'tools',
    install: 'engine'
  },
  pack: {
    name: '3D view textures (optional)',
    why: 'Add your Minecraft files to see blocks with their textures.',
    effect: 'The 3D view has no textures',
    action: 'Set up',
    section: 'minecraft'
  },
  browser: {
    name: 'Preview browser',
    why: 'Needed for preview images and site pages.',
    effect: 'Preview images are off',
    action: 'Install',
    section: 'tools',
    install: 'browser'
  },
  export: {
    name: 'Exported schematics folder',
    why: 'Choose where Export copies finished builds.',
    effect: 'Export has no destination',
    action: 'Set up',
    section: 'minecraft'
  },
  ai: {
    name: 'Provider',
    why: 'Not connected. Builds work without it.',
    effect: 'The AI provider isn’t connected',
    action: 'Set up',
    section: 'ai'
  },
  git: {
    name: 'Git',
    why: 'Keeps a history of every build version.',
    effect: 'Build history is off',
    action: 'Install',
    section: 'tools',
    install: 'git'
  },
  identity: {
    name: 'Your name for build history',
    why: 'Each saved build version is signed with a name and email.',
    effect: 'Build versions can’t be saved yet',
    action: 'Set up',
    section: 'tools'
  }
}

const ENGINE_UPDATE: IssueInfo = {
  ...ISSUES.engine,
  name: 'Build engine update',
  why: 'This app version needs a matching build engine.',
  effect: 'The build engine needs an update',
  action: 'Update'
}

/** What is wrong with the default version's game files; undefined while they work or are unchecked. */
export function packProblem(availability: Availability | undefined): string | undefined {
  const pack = availability?.requirements.pack
  // only the first line is for the user; the rest is the tool's own output
  return pack && !pack.ok ? errorMessage(pack.detail.split('\n', 1)[0]) : undefined
}

// without the build engine no file works, so the file is not to blame
const pickedFileFailed = (availability: Availability | undefined): boolean =>
  !!availability?.requirements.engine?.ok && !packProblem(availability)?.startsWith(NO_CLIENT_JAR)

/** The issue's texts; a picked game file that failed is named, and an installed engine from another app version reads as an update. */
export const issueInfo = (id: Issue, availability: Availability | undefined): IssueInfo =>
  id === 'engine' && isEngineOutdated(availability?.requirements.engine)
    ? ENGINE_UPDATE
    : id === 'pack' && pickedFileFailed(availability)
      ? { ...ISSUES.pack, why: 'The game file you picked didn’t work. Let’s try another one.' }
      : ISSUES[id]

export function missingIssues(availability: Availability | undefined): Issue[] {
  if (!availability) return []
  return (Object.keys(ISSUES) as Issue[]).filter((id) => !availability.requirements[id]?.ok)
}

// localStorage can throw (blocked or full storage); a lost dismissal only means one more toast
const safeStorage: StateStorage = {
  getItem: (name) => {
    try {
      return localStorage.getItem(name)
    } catch {
      return null
    }
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, value)
    } catch {
      /* not remembered */
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name)
    } catch {
      /* not remembered */
    }
  }
}

export const useDismissed = create<{ ids: Issue[] }>()(
  persist(() => ({ ids: [] as Issue[] }), {
    name: 'setup-notices',
    storage: createJSONStorage(() => safeStorage)
  })
)

/** Dismissals of issues that are fixed now are forgotten, so they toast again if they come back. */
export const keepDismissed = (dismissed: Issue[], missing: Issue[]): Issue[] =>
  dismissed.filter((id) => missing.includes(id))
export const toastIssues = (missing: Issue[], dismissed: Issue[]): Issue[] =>
  missing.filter((id) => !dismissed.includes(id))

export function focusIssue(issue: Requirement, tries = 20): void {
  const el = document.querySelector<HTMLElement>(`[data-issue~="${issue}"]`)
  if (el) {
    el.scrollIntoView({ block: 'center' })
    el.focus()
  } else if (tries > 0) requestAnimationFrame(() => focusIssue(issue, tries - 1))
}
