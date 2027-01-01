import { readFileSync } from 'fs'
import { join } from 'path'
import type { Settings } from '@shared/api'
import { DEFAULT_MINECRAFT_VERSION } from '@shared/minecraft'
import { newBlocksText } from '../runtime/blocks'

// Skill discovery metadata is redundant when injecting the workflow directly.
function instructionsOnly(text: string): string {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
}

export function agentResources(s: Settings): { instructions: string; critic: string } {
  const read = (path: string): string =>
    instructionsOnly(readFileSync(join(s.resources, path), 'utf8')).replace(
      /(?:\bdocs|\.claude)\/[\w./-]+/g,
      (path) => join(s.resources, path).replace(/\\/g, '/')
    )
  const locations = `Builder Studio locations (absolute):
Workspace/cwd: ${s.workspace}
Installed resources (read only): ${s.resources}
Managed runtime (read only): ${s.runtime}
Application cache: ${s.cache}
Asset library: ${s.assets}
Python in Bash: "${s.python.replace(/\\/g, '/')}", also in MCB_PYTHON; run it from the workspace.
Environment: MCB_WORKSPACE, MCB_RESOURCES, MCB_RUNTIME, MCB_CACHE, MCB_ASSETS, MCB_PYTHON, MCB_PACK.
Finals destination: ${s.schematics || 'not configured; set MCB_SCHEMATICS before finalizing'}.
`
  // Users keep coding rules in their global settings; agents took "write less" as a rule for the build.
  const brief = `You decide how the build looks and how you get there. Rules from user settings or plugins about minimal or simple code apply to code only: they never limit the size, detail or ambition of a build.
Hand edits: builds/<name>/data/edits.json holds blocks the user placed, changed or erased in the Editor. It is applied last. Never change it or work around it in build.py; ask the user to change those blocks.
Main version: builds/<name>/out/main.json, when present, names the version the user set as main, which may not be the newest. Never change it.
`
  return {
    instructions: [
      locations,
      brief,
      newBlocksText(s.python, s.minecraftVersion ?? DEFAULT_MINECRAFT_VERSION),
      read('.claude/skills/mc-build/SKILL.md')
    ]
      .filter(Boolean)
      .join('\n'),
    critic: locations + '\n' + read('.claude/agents/render-critic.md')
  }
}
