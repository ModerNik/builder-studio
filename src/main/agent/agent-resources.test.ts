import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, expect, it } from 'vitest'
import { SettingsSchema } from '@shared/api'
import { agentResources } from './agent-resources'

let root: string

afterEach(() => {
  if (root) rmSync(root, { force: true, recursive: true })
})

function fixture(skill: string, review = ''): ReturnType<typeof agentResources> {
  root = mkdtempSync(join(tmpdir(), 'studio workflow '))
  const settings = SettingsSchema.parse({
    workspace: root,
    resources: root,
    python: '',
    claude: '',
    jar: '',
    pack: '',
    schematics: ''
  })
  for (const [file, text] of Object.entries({
    'CLAUDE.md': 'Build workflow',
    '.claude/skills/mc-build/SKILL.md': '---\r\nname: build-meta\r\n---\r\n' + skill,
    '.claude/agents/render-critic.md':
      '---\nname: critic-meta\n---\nInspect docs/design.md' + review
  })) {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  return agentResources(settings)
}

it('gives older engines original design guidance and a short self-review', () => {
  const { instructions, critic } = fixture('Build a window.')
  expect(instructions).toContain('Build a window.')
  expect(instructions).toContain('Reserve routes')
  expect(instructions).toContain('Do not reuse agent-made pre-builds')
  expect(instructions).toContain('All style sheets, palettes and colour ratios are optional')
  expect(instructions).toContain('review the views yourself')
  for (const text of [instructions, critic]) {
    expect(text).toContain('Never require a preset')
    expect(text).not.toContain('-meta')
  }
})

it('uses the installed detailing workflow once, without a second rubric', () => {
  const { instructions, critic } = fixture(
    '## Detailing\r\nDesign for this site. See docs/design.md'
  )
  expect(instructions.match(/## Detailing/g)).toHaveLength(1)
  expect(instructions).toContain(join(root, 'docs/design.md').replace(/\\/g, '/'))
  expect(critic).toContain(join(root, 'docs/design.md').replace(/\\/g, '/'))
  expect(instructions + critic).not.toContain('-meta')
  expect(instructions + critic).not.toContain('Never require a preset')
  expect(instructions).not.toContain('Reserve routes')
})

it('removes conflicting legacy requirements while retaining the surrounding instructions', () => {
  const { instructions, critic } = fixture(
    'Ask for style (a sheet from `docs/styles.md`), site and palette. ' +
      'Use a value plan (roof / walls / plinth / timber in bands, one accent) and check it.',
    ' The user wants rich detail: flag flat, single-tone faces at every scale. Check the pass.'
  )
  expect(instructions).toContain('Ask for style, site and palette. Use a value plan and check it.')
  expect(critic).not.toContain('user wants rich detail')
  expect(critic).toContain('Check the pass.')
})
