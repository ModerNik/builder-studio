import { readFileSync } from 'fs'
import { join } from 'path'
import type { Settings } from '@shared/api'

// Skill discovery metadata is redundant when injecting the selected workflow directly.
function instructionsOnly(text: string): string {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
}

// The pinned runtime predates the skill's dedicated detailing section.
const detailGuidance =
  'Design geometry for this brief. Do not reuse agent-made pre-builds. Reserve routes and sightlines. ' +
  'Connect interior activity to exterior openings and supports. Group related details and leave quiet surfaces. ' +
  'All style sheets, palettes and colour ratios are optional. Invent, mix or adapt materials to fit the brief.'
const detailReview =
  'Judge colour and density against the brief. Never require a preset. At player height check recognizable use, access, ' +
  'intentional repetition and alignment inside and out. Report up to three concrete fixes by location.'

export function agentResources(s: Settings): { instructions: string; critic: string } {
  const read = (path: string): string =>
    readFileSync(join(s.resources, path), 'utf8').replace(/\bdocs\/[\w./-]+/g, (path) =>
      join(s.resources, path).replace(/\\/g, '/')
    )
  const locations = `Builder Studio locations (absolute):
Workspace/cwd: ${s.workspace}
Installed resources (read only): ${s.resources}
Managed runtime (read only): ${s.runtime}
Application cache: ${s.cache}
Asset library: ${s.assets}
Python command in Bash: "${s.python.replace(/\\/g, '/')}"
Environment: MCB_WORKSPACE, MCB_RESOURCES, MCB_RUNTIME, MCB_CACHE, MCB_ASSETS, MCB_PYTHON, MCB_PACK.
Run Python from the workspace with the resolved interpreter; imports are provided by the runtime.
Use Python module commands, e.g. "$MCB_PYTHON" -m tools.new_build <name>.
Finals destination: ${s.schematics || 'not configured; set MCB_SCHEMATICS before finalizing'}.
Workspace instructions still apply. Bundled workflow docs belong to the resource directory.
Hand edits: builds/<name>/data/edits.json holds blocks the user placed, changed or erased in the Editor. Every draft applies it last, over build.py and imports. Never edit or delete it and never work around it in build.py; ask the user to change those blocks.
Main version: when builds/<name>/out/main.json exists, it names the version the user set as main, which may not be the newest. Never edit or delete it.
`
  const skill = instructionsOnly(read('.claude/skills/mc-build/SKILL.md'))
  const critic = instructionsOnly(read('.claude/agents/render-critic.md'))
  const legacy = !/^## Detailing\s*$/m.test(skill)
  const workflow = [locations, read('CLAUDE.md')]
  if (legacy) {
    // Drop the older brief's mandatory sheet and single-accent rule before adding the guidance.
    workflow.push(
      skill
        .replace(/style \(a sheet from `[^`]*docs\/styles\.md`\)/, 'style')
        .replace(
          /a value plan \(roof \/ walls \/ plinth \/ timber [^()\r\n]*one accent\)/,
          'a value plan'
        ),
      detailGuidance,
      'Use the render critic when available. Otherwise review the views yourself. ' + detailReview
    )
  } else {
    workflow.push(skill)
  }
  const review = legacy
    ? critic.replace(/ The user wants rich detail: flag flat, [^\r\n]*at every scale\./, '') +
      '\n' +
      detailReview
    : critic
  return {
    instructions: workflow.join('\n'),
    critic: locations + '\n' + review
  }
}
