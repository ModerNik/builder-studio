import { useNavigate } from '@tanstack/react-router'
import { Bot, Box, Download, FolderOpen, GitBranch, Monitor } from 'lucide-react'
import type { SetupNotice } from '@/entities/availability/ui/SetupNotices'
import { useAvailability } from './availability'
import { installRuntime, useRuntime } from './runtime'
import { ISSUES, focusIssue, missingIssues, type Issue } from './setupIssues'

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
  const missing = missingIssues(useAvailability().data)
  const runtimeBusy = useRuntime((s) => s.status === 'running')
  const runtimeAction = useRuntime((s) => s.action)
  const fix = useFixIssue()
  return missing.map((id) => ({
    id,
    label: ISSUES[id].name,
    detail: ISSUES[id].why,
    icon: ICONS[id],
    action: ISSUES[id].action,
    busy:
      runtimeBusy && ISSUES[id].install && runtimeAction === ISSUES[id].install
        ? 'Installing…'
        : undefined,
    onFix: () => fix(id)
  }))
}
