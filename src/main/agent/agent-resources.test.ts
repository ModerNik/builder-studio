import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { deflateSync } from 'zlib'
import { afterEach, expect, it } from 'vitest'
import { SettingsSchema } from '@shared/api'
import { agentResources } from './agent-resources'

let root: string

afterEach(() => {
  if (root) rmSync(root, { force: true, recursive: true })
})

function fixture(skill: string, python = ''): ReturnType<typeof agentResources> {
  root = mkdtempSync(join(tmpdir(), 'studio workflow '))
  const settings = SettingsSchema.parse({
    workspace: root,
    resources: root,
    python: python && join(root, python),
    claude: '',
    jar: '',
    pack: '',
    schematics: ''
  })
  for (const [file, text] of Object.entries({
    'CLAUDE.md': 'Repository rules',
    '.claude/skills/mc-build/SKILL.md': '---\r\nname: build-meta\r\n---\r\n' + skill,
    '.claude/agents/render-critic.md': '---\nname: critic-meta\n---\nInspect docs/design.md'
  })) {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  const data = join(root, 'Lib/site-packages/schematica/blocks/data')
  mkdirSync(data, { recursive: true })
  writeFileSync(
    join(data, 'release_catalog.json.z'),
    deflateSync(
      JSON.stringify({
        versions: { '1.21.4': { registry: 'a' }, '26.3': { registry: 'b' } },
        registries: { a: [0], b: [0, 1] },
        definitions: [{ name: 'stone' }, { name: 'cinnabar' }]
      })
    )
  )
  return agentResources(settings)
}

it('injects the build skill and critic with absolute resource paths', () => {
  const { instructions, critic } = fixture(
    'Design for this site. See docs/design.md and `.claude/skills/schematica/SKILL.md`'
  )
  const at = (path: string): string => join(root, path).replace(/\\/g, '/')
  expect(instructions).toContain('Design for this site. See ' + at('docs/design.md'))
  expect(instructions).toContain('`' + at('.claude/skills/schematica/SKILL.md') + '`')
  expect(critic).toContain('Inspect ' + at('docs/design.md'))
  expect(instructions + critic).not.toContain('-meta')
})

it('leaves out the engine repository rules and frees the build from coding minimalism', () => {
  const { instructions } = fixture('Build a window.')
  expect(instructions).not.toContain('Repository rules')
  expect(instructions).toContain('never limit the size, detail or ambition of a build')
  expect(instructions).toContain('data/edits.json')
  expect(instructions).toContain('out/main.json')
})

it('names the blocks the target version added when the engine has a catalog', () => {
  expect(fixture('Build.', 'python.exe').instructions).toMatch(/26\.3 has .*: cinnabar\.\n/)
  rmSync(root, { force: true, recursive: true })
  expect(fixture('Build.').instructions).not.toContain('cinnabar')
})
