import { useNavigate } from '@tanstack/react-router'
import { Bot, Box, Download, FolderOpen, GitBranch, Monitor } from 'lucide-react'
import type { SetupNotice } from '@/entities/availability/ui/SetupNotices'
import { useAvailability } from './availability'
import { installRuntime, useRuntime } from './runtime'
import { ISSUES, focusIssue, issueInfo, missingIssues, type Issue } from './setupIssues'

const ICONS: Record<Issue, typeof Box> = {
  workspace: FolderOpen,
  engine: Box,
  pack: Box,
  browser: Monitor,
  export: Download,
  ai: Bot,
  git: GitBranch,
  identity: GitBranch
}

export function useFixIssue(): (id: Issue) => void {
  const navigate = useNavigate()
  return (id) => {
    const { install, section } = ISSUES[id]
    void navigate({ to: '/settings', search: { section } }).then(() => focusIssue(id))
    if (install) void installRuntime(install)
  }
}

export function useSetupNotices(): SetupNotice[] {
  const availability = useAvailability().data
  const runtimeBusy = useRuntime((s) => s.status === 'running')
  const runtimeAction = useRuntime((s) => s.action)
  const updating = useRuntime((s) => s.updating)
  const fix = useFixIssue()
  return missingIssues(availability).map((id) => {
    const { name, why, action, install } = issueInfo(id, availability)
    return {
      id,
      label: name,
      detail: why,
      icon: ICONS[id],
      action,
      busy:
        runtimeBusy && install && runtimeAction === install
          ? updating
            ? 'Updating…'
            : 'Installing…'
          : undefined,
      onFix: () => fix(id)
    }
  })
}
