import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import type { BuildChange, BuildsChangedEvent } from '@shared/api'
import {
  archiveBuild,
  buildDir,
  classifyWorkspacePath,
  coalesceWorkspaceEvents,
  deleteVersion,
  setMainVersion,
  isValidBuildName,
  listBuilds,
  outSize,
  parseDesign,
  ProjectService,
  readBuildSummary,
  renameBuild,
  resolveWorkspaceChanges
} from './projects'

const MD = `# Narkina5

Intro.

## Status
- Current version: pit_v1 approved (round 13: hull-corner whirlpools next).
- Open items: approve the block-out;
  then detail windows.

## 4. Process log
### Sketch v1 (2026-10-26)
- not a round
### Round 3: heptagon (2026-10-26)
### Round 12 — pit bottom
- Status: not this one
### Shipped pit_v1 (2026-10-30)
`

describe('parseDesign', () => {
  it('reads Status bullets and Round headings', () => {
    const d = parseDesign(MD)
    expect(d.status).toEqual([
      'Current version: pit_v1 approved (round 13: hull-corner whirlpools next).',
      'Open items: approve the block-out; then detail windows.'
    ])
    expect(d.rounds).toEqual([
      { n: 3, title: 'heptagon (2026-10-26)' },
      { n: 12, title: 'pit bottom' }
    ])
    expect(d.shipped).toEqual(['pit_v1'])
  })

  it('copes with no DESIGN.md and parses shipped stems with spaces', () => {
    expect(parseDesign('')).toEqual({ status: [], rounds: [], shipped: [] })
    expect(parseDesign('### Shipped Grand Keep v2 (2026-11-25)\n').shipped).toEqual([
      'Grand Keep v2'
    ])
  })
})

function repo(): { root: string; trashed: string[]; trash: (p: string) => Promise<void> } {
  const root = mkdtempSync(join(tmpdir(), 'studio-'))
  const put = (rel: string, text = 'x'): void => {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
  put('builds/ring/build.py')
  put('builds/ring/DESIGN.md', '## Status')
  put('builds/ring/out/v1.litematic', '12345')
  put('builds/ring/out/v1_3d/sheet.png')
  put('builds/ring/out/v1.parts.npz')
  put('builds/ring/out/.parts/v1/abc.litematic')
  put('builds/other/build.py')
  const trashed: string[] = []
  return { root, trashed, trash: async (p) => void trashed.push(p) }
}

describe('build file operations', () => {
  it('keeps draft versions independent of project upgrades and defaults older drafts to 26.3', async () => {
    const r = repo()
    writeFileSync(join(r.root, 'builds/ring/minecraft.json'), '{"minecraftVersion":"1.20.1"}')
    writeFileSync(
      join(r.root, 'builds/ring/out/v1.minecraft.json'),
      '{"minecraftVersion":"1.12.2"}'
    )
    writeFileSync(join(r.root, 'builds/ring/out/old.litematic'), 'x')
    const ring = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(ring.minecraftVersion).toBe('1.20.1')
    expect(Object.fromEntries(ring.versions.map((v) => [v.path, v.minecraftVersion]))).toEqual({
      'builds/ring/out/v1.litematic': '1.12.2',
      'builds/ring/out/old.litematic': '26.3'
    })
  })

  it('reads where a draft sits in the build from its sidecar', async () => {
    const r = repo()
    writeFileSync(
      join(r.root, 'builds/ring/out/v1.minecraft.json'),
      '{"minecraftVersion":"26.3","origin":[-4,60,12]}'
    )
    writeFileSync(join(r.root, 'builds/ring/out/old.litematic'), 'x')
    const ring = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(Object.fromEntries(ring.versions.map((v) => [v.path, v.origin]))).toEqual({
      'builds/ring/out/v1.litematic': [-4, 60, 12],
      'builds/ring/out/old.litematic': undefined
    })
  })

  it('still lists every project when one has an unsupported or corrupt version file', async () => {
    const r = repo()
    writeFileSync(join(r.root, 'builds/ring/minecraft.json'), '{"minecraftVersion":"99.0"}')
    writeFileSync(join(r.root, 'builds/ring/out/v1.minecraft.json'), '{')
    const builds = await listBuilds(r.root)
    expect(builds.map((b) => b.name).sort()).toEqual(['other', 'ring'])
    const ring = builds.find((b) => b.name === 'ring')!
    expect(ring.minecraftVersion).toBeUndefined()
    expect(ring.versions[0].minecraftVersion).toBeUndefined()
  })

  it('flags only versions with a parts sidecar', async () => {
    const r = repo()
    writeFileSync(join(r.root, 'builds/ring/out/legacy.litematic'), 'x')
    const ring = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(Object.fromEntries(ring.versions.map((v) => [v.path, !!v.parts]))).toEqual({
      'builds/ring/out/v1.litematic': true,
      'builds/ring/out/legacy.litematic': false
    })
  })

  it('keeps the version set as main when newer ones arrive, until it is unset or deleted', async () => {
    const r = repo()
    const v1 = 'builds/ring/out/v1.litematic'
    const main = async (): Promise<string | undefined> =>
      (await readBuildSummary(r.root, 'ring'))!.mainVersion
    expect(await main()).toBeUndefined()
    setMainVersion(r.root, 'ring', v1)
    writeFileSync(join(r.root, 'builds/ring/out/v2.litematic'), 'x')
    utimesSync(join(r.root, 'builds/ring/out/v2.litematic'), 4e9, 4e9)
    expect(await main()).toBe(v1)
    expect((await readBuildSummary(r.root, 'ring'))!.versions[0].path).toMatch(/v2/)
    await deleteVersion(r.root, 'builds/ring/out/v2.litematic', r.trash)
    expect(await main()).toBe(v1)
    setMainVersion(r.root, 'ring', null)
    expect(await main()).toBeUndefined()
    setMainVersion(r.root, 'ring', v1)
    await deleteVersion(r.root, v1, r.trash)
    expect(existsSync(join(r.root, 'builds/ring/out/main.json'))).toBe(false)
    writeFileSync(join(r.root, 'builds/ring/out/main.json'), '{')
    expect(await main()).toBeUndefined()
    for (const bad of ['builds/other/out/v1.litematic', 'builds/ring/out/gone.litematic'])
      expect(() => setMainVersion(r.root, 'ring', bad)).toThrow(/no version/)
  })

  it('trashes a version and its renders, and refuses paths outside out/', async () => {
    const r = repo()
    mkdirSync(join(r.root, 'builds/ring/out/v1_pictures'))
    await deleteVersion(r.root, 'builds/ring/out/v1.litematic', r.trash)
    expect(r.trashed).toEqual(
      ['v1.litematic', 'v1_3d', 'v1_pictures', 'v1.parts.npz', '.parts/v1'].map((p) =>
        join(r.root, 'builds/ring/out', p)
      )
    )
    await expect(deleteVersion(r.root, 'builds/ring/build.py', r.trash)).rejects.toThrow()
    await expect(deleteVersion(r.root, 'builds/../x/out/a.litematic', r.trash)).rejects.toThrow()
  })

  it('updates displayName in project.json while keeping the folder stable, and refuses collisions/bad names', async () => {
    const r = repo()
    await expect(renameBuild(r.root, 'ring', 'other')).rejects.toThrow('already exists')
    await expect(renameBuild(r.root, 'ring', 'OTHER')).rejects.toThrow('already exists')
    await expect(renameBuild(r.root, 'ring', '   ')).rejects.toThrow()
    await expect(renameBuild(r.root, 'ring', 'bad\nname')).rejects.toThrow()
    await expect(renameBuild(r.root, 'ring', 'a'.repeat(101))).rejects.toThrow()
    await expect(renameBuild(r.root, '../ring', 'Valid Name')).rejects.toThrow()
    expect(await renameBuild(r.root, 'ring', 'Ring #2: Gate & Tower!')).toBe('ring')
    expect(existsSync(join(r.root, 'builds/ring/DESIGN.md'))).toBe(true)
    const ring = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(ring.displayName).toBe('Ring #2: Gate & Tower!')
    expect(await renameBuild(r.root, 'ring', 'ring #2: gate & tower!')).toBe('ring')
  })

  it('picks full isometric preview of shipped/final build over contact sheets and random detail folders', async () => {
    const r = repo()
    const put = (rel: string, mtimeSec: number): void => {
      const p = join(r.root, rel)
      mkdirSync(join(p, '..'), { recursive: true })
      writeFileSync(p, 'png')
      utimesSync(p, mtimeSec, mtimeSec)
    }
    const initial = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(initial.preview).toBeUndefined()
    expect(initial.sheet).toBe('builds/ring/out/v1_3d/sheet.png')

    put('builds/ring/out/window_closeup/iso_se.png', 5000)
    put('builds/ring/out/v1_3d/camera.png', 4000)
    expect((await listBuilds(r.root)).find((b) => b.name === 'ring')!.preview).toBeUndefined()

    // a version rendered without isometric views shows its best other view
    for (const view of ['elev_s', 'front_e', 'oblique_e']) {
      put(`builds/ring/out/v1_3d/${view}.png`, 4000)
      expect((await listBuilds(r.root)).find((b) => b.name === 'ring')!.preview).toBe(
        `builds/ring/out/v1_3d/${view}.png`
      )
    }

    utimesSync(join(r.root, 'builds/ring/out/v1.litematic'), 1000, 1000)
    put('builds/ring/out/v1_3d/iso_sw.png', 1000)
    expect((await listBuilds(r.root)).find((b) => b.name === 'ring')!.preview).toBe(
      'builds/ring/out/v1_3d/iso_sw.png'
    )

    put('builds/ring/out/ring.litematic', 1500)
    put('builds/ring/out/ring_3d/iso_se.png', 1500)
    put('builds/ring/out/v2.litematic', 2500)
    put('builds/ring/out/v2_3d/iso_se.png', 2500)
    expect((await listBuilds(r.root)).find((b) => b.name === 'ring')!.preview).toBe(
      'builds/ring/out/v2_3d/iso_se.png'
    )

    writeFileSync(
      join(r.root, 'builds/ring/DESIGN.md'),
      '## Status\n### Shipped final_v3 (2026-11-25)\n'
    )
    put('builds/ring/out/final_v3_3d/iso_nw.png', 3000)
    put('builds/ring/out/final_v3_3d/iso_se.png', 3000)
    const finalBuild = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(finalBuild.preview).toBe('builds/ring/out/final_v3_3d/iso_se.png')
    expect(finalBuild.previewMtime).toBeGreaterThan(0)

    put('builds/ring/out/final_v3_3d/preview.png', 4000)
    const customThumb = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(customThumb.preview).toBe('builds/ring/out/final_v3_3d/preview.png')

    put('builds/ring/out/v2_3d/preview.png', 6000)
    const newerThumb = (await listBuilds(r.root)).find((b) => b.name === 'ring')!
    expect(newerThumb.preview).toBe('builds/ring/out/v2_3d/preview.png')
  })

  it('supports _ctx isometric fallback, custom iso_*.png views, and malformed project.json fallback', async () => {
    const r = repo()
    writeFileSync(join(r.root, 'builds/other/project.json'), '{not-json')
    mkdirSync(join(r.root, 'builds/other/out/v1_ctx'), { recursive: true })
    writeFileSync(join(r.root, 'builds/other/out/v1.litematic'), 'x')
    writeFileSync(join(r.root, 'builds/other/out/v1_ctx/iso_custom.png'), 'png')
    const other = (await listBuilds(r.root)).find((b) => b.name === 'other')!
    expect(other.displayName).toBe('other')
    expect(other.preview).toBe('builds/other/out/v1_ctx/iso_custom.png')
  })

  it('archives the sources, trashes out/, and hides _archive from the gallery', async () => {
    const r = repo()
    expect(await outSize(r.root, 'ring')).toBe(8)
    await archiveBuild(r.root, 'ring', r.trash)
    expect(r.trashed).toEqual([join(r.root, 'builds/_archive/ring/out')])
    expect(existsSync(join(r.root, 'builds/_archive/ring/build.py'))).toBe(true)
    expect((await listBuilds(r.root)).map((b) => b.name)).toEqual(['other'])
  })

  it('leaves the whole build in place when it cannot be moved or out/ cannot be trashed', async () => {
    const r = repo()
    const whole = (): boolean =>
      ['build.py', 'out/v1.litematic'].every((f) => existsSync(join(r.root, 'builds/ring', f)))
    expect(whole()).toBe(true)
    const denied = async (): Promise<void> => Promise.reject(new Error('trash denied'))
    await expect(archiveBuild(r.root, 'ring', denied)).rejects.toThrow('trash denied')
    expect(whole()).toBe(true)

    rmSync(join(r.root, 'builds/_archive'), { recursive: true })
    writeFileSync(join(r.root, 'builds/_archive'), '') // no folder to move into
    await expect(archiveBuild(r.root, 'ring', r.trash)).rejects.toThrow()
    expect(r.trashed).toEqual([])
    expect(whole()).toBe(true)
  })

  it('validates build names including grouped builds while rejecting traversal and _archive', () => {
    const r = repo()
    mkdirSync(join(r.root, 'builds/_archive_2025/tower'), { recursive: true })
    expect(isValidBuildName('ring')).toBe(true)
    expect(isValidBuildName('_examples/showcase')).toBe(true)
    expect(isValidBuildName('_archive_2025/tower')).toBe(true)
    expect(isValidBuildName('.')).toBe(false)
    expect(isValidBuildName('..')).toBe(false)
    expect(isValidBuildName('_examples/.')).toBe(false)
    expect(isValidBuildName('_examples/..')).toBe(false)
    expect(isValidBuildName('_archive')).toBe(false)
    expect(isValidBuildName('_archive/old')).toBe(false)
    expect(buildDir(r.root, '_archive_2025/tower')).toBe(
      join(r.root, 'builds', '_archive_2025', 'tower')
    )
  })
})

describe('incremental workspace refresh', () => {
  it('classifies top-level, grouped, ignored and ambiguous workspace paths', () => {
    const buildsRoot = join('D:/ws', 'builds')
    expect(
      classifyWorkspacePath(buildsRoot, 'change', join(buildsRoot, 'castle', 'DESIGN.md'))
    ).toEqual({
      kind: 'build',
      build: 'castle',
      areas: ['summary', 'design'],
      event: 'change'
    })
    expect(
      classifyWorkspacePath(
        buildsRoot,
        'add',
        join(buildsRoot, '_examples', 'showcase', 'out', 'v1_3d', 'sheet.png')
      )
    ).toEqual({
      kind: 'build',
      build: '_examples/showcase',
      areas: ['summary', 'out'],
      event: 'add'
    })
    expect(
      classifyWorkspacePath(
        buildsRoot,
        'change',
        join(buildsRoot, 'castle', 'review', 'round_2.json')
      )
    ).toEqual({
      kind: 'build',
      build: 'castle',
      areas: ['review'],
      event: 'change'
    })
    expect(
      classifyWorkspacePath(buildsRoot, 'change', join(buildsRoot, 'castle', 'refs', 'index.json'))
    ).toEqual({
      kind: 'build',
      build: 'castle',
      areas: ['refs'],
      event: 'change'
    })
    expect(
      classifyWorkspacePath(buildsRoot, 'change', join(buildsRoot, 'castle', 'data', 'site.json'))
    ).toEqual({
      kind: 'build',
      build: 'castle',
      areas: ['site'],
      event: 'change'
    })
    expect(
      classifyWorkspacePath(buildsRoot, 'change', join(buildsRoot, 'castle', 'project.json'))
    ).toEqual({
      kind: 'build',
      build: 'castle',
      areas: ['summary'],
      event: 'change'
    })
    expect(
      classifyWorkspacePath(buildsRoot, 'change', join(buildsRoot, 'castle', 'build_A.py'))
    ).toEqual({ kind: 'ignore' })
    expect(
      classifyWorkspacePath(buildsRoot, 'add', join(buildsRoot, '_archive', 'old', 'build.py'))
    ).toEqual({ kind: 'ignore' })
    expect(
      classifyWorkspacePath(
        buildsRoot,
        'add',
        join(buildsRoot, 'castle', 'out', '.parts', 'a.litematic')
      )
    ).toEqual({ kind: 'ignore' })
    expect(classifyWorkspacePath(buildsRoot, 'add', join(buildsRoot, 'README.md'))).toEqual({
      kind: 'ignore'
    })
    expect(classifyWorkspacePath(buildsRoot, 'unlinkDir', join(buildsRoot, '_examples'))).toEqual({
      kind: 'ambiguous'
    })
    expect(classifyWorkspacePath(buildsRoot, 'unlinkDir', buildsRoot)).toEqual({
      kind: 'ambiguous'
    })
  })

  it('coalesces concurrent variant runs into one summary read per build and counts reads in a large workspace', async () => {
    const root = mkdtempSync(join(tmpdir(), 'studio-inc-large-'))
    try {
      for (let i = 0; i < 120; i++) {
        const name = i % 10 === 0 ? `_group/build_${i}` : `build_${i}`
        const dir = join(root, 'builds', ...name.split('/'))
        mkdirSync(join(dir, 'out'), { recursive: true })
        writeFileSync(join(dir, 'build.py'), '# build\n')
        writeFileSync(join(dir, 'DESIGN.md'), `# ${name}\n\n## Status\n- ready\n`)
      }
      const target = '_group/build_0'
      const targetDir = join(root, 'builds', '_group', 'build_0')
      writeFileSync(join(targetDir, 'out', 'draft_A.litematic'), 'lane-a')
      writeFileSync(join(targetDir, 'out', 'draft_B.litematic'), 'lane-b')
      mkdirSync(join(targetDir, 'out', 'draft_A_3d'), { recursive: true })
      writeFileSync(join(targetDir, 'out', 'draft_A_3d', 'sheet.png'), 'png')

      const reads: string[] = []
      const event = await resolveWorkspaceChanges(
        root,
        [
          { event: 'change', path: join(targetDir, 'build_A.py') },
          { event: 'change', path: join(targetDir, 'build_B.py') },
          { event: 'add', path: join(targetDir, 'out', 'draft_A.litematic') },
          { event: 'add', path: join(targetDir, 'out', 'draft_B.litematic') },
          { event: 'add', path: join(targetDir, 'out', 'draft_A_3d', 'sheet.png') },
          { event: 'change', path: join(targetDir, 'DESIGN.md') }
        ],
        { onSummaryRead: (b) => reads.push(b) }
      )

      expect(reads).toEqual([target])
      expect(event).toMatchObject({
        kind: 'delta',
        changes: [
          {
            build: target,
            areas: expect.arrayContaining(['summary', 'out', 'design']),
            events: expect.arrayContaining(['add', 'change']),
            summary: expect.objectContaining({
              name: target,
              versions: expect.arrayContaining([
                expect.objectContaining({ path: `builds/${target}/out/draft_A.litematic` }),
                expect.objectContaining({ path: `builds/${target}/out/draft_B.litematic` })
              ])
            })
          }
        ]
      })

      // Refs/review-only edits read 0 summaries
      const refReads: string[] = []
      const refEvent = await resolveWorkspaceChanges(
        root,
        [
          { event: 'change', path: join(targetDir, 'refs', 'index.json') },
          { event: 'add', path: join(targetDir, 'review', 'round_1.json') }
        ],
        { onSummaryRead: (b) => refReads.push(b) }
      )
      expect(refReads).toEqual([])
      expect(refEvent).toEqual({
        kind: 'delta',
        changes: [
          {
            build: target,
            areas: ['refs', 'review'],
            events: ['change', 'add']
          }
        ]
      })

      // Burst exceeding maxDeltaBuilds falls back to full ambiguous refresh
      const burst = Array.from({ length: 5 }, (_, i) => ({
        event: 'change' as const,
        path: join(root, 'builds', `build_${i + 1}`, 'DESIGN.md')
      }))
      expect(coalesceWorkspaceEvents(join(root, 'builds'), burst, 3)).toEqual({
        kind: 'full',
        reason: 'ambiguous'
      })

      // External delete removes the build cleanly
      rmSync(targetDir, { recursive: true, force: true })
      expect(await readBuildSummary(root, target)).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('tracks add, rename, external edit, delete, grouped builds and watcher recovery in ProjectService', async () => {
    const r = repo()
    const events: BuildsChangedEvent[] = []
    const reads: string[] = []
    const service = new ProjectService((e) => events.push(e), {
      debounceMs: 60_000, // only the flush() calls below emit, never the real watcher's own events
      recoveryDelayMs: 40,
      onSummaryRead: (b) => reads.push(b)
    })
    try {
      mkdirSync(join(r.root, 'builds', '_examples')) // a new group folder means a full refresh
      await service.watch(r.root)

      // 1. Add grouped build (coalesced burst -> 1 summary read)
      const groupedDir = join(r.root, 'builds', '_examples', 'tower')
      mkdirSync(groupedDir, { recursive: true })
      writeFileSync(join(groupedDir, 'build.py'), '# tower\n')
      writeFileSync(join(groupedDir, 'DESIGN.md'), '# Tower\n\n## Status\n- drafted\n')
      service.record('addDir', groupedDir)
      service.record('add', join(groupedDir, 'build.py'))
      service.record('add', join(groupedDir, 'DESIGN.md'))
      await service.flush()

      expect(events.at(-1)).toMatchObject({
        kind: 'delta',
        changes: [
          {
            build: '_examples/tower',
            summary: expect.objectContaining({
              name: '_examples/tower',
              status: ['drafted']
            })
          }
        ]
      })
      expect(reads).toEqual(['_examples/tower'])

      // 2. Rename build via project.json -> notifyBuild reads only 1 build
      reads.length = 0
      await renameBuild(r.root, 'ring', 'Grand Ring')
      await service.notifyBuild(r.root, 'ring', ['summary'])
      expect(reads).toEqual(['ring'])
      expect(events.at(-1)).toMatchObject({
        kind: 'delta',
        changes: [
          {
            build: 'ring',
            areas: ['summary'],
            events: ['ipc'],
            summary: expect.objectContaining({ name: 'ring', displayName: 'Grand Ring' })
          }
        ]
      })

      // 3. Delete grouped build -> emits summary: null
      rmSync(groupedDir, { recursive: true, force: true })
      service.record('unlinkDir', groupedDir)
      await service.flush()
      expect(events.at(-1)).toMatchObject({
        kind: 'delta',
        changes: expect.arrayContaining([
          expect.objectContaining({ build: '_examples/tower', summary: null })
        ])
      })

      // 4. Watcher error recovery -> emits watcher-recovery and re-establishes watcher
      events.length = 0
      service.handleWatcherError()
      expect(events[0]).toEqual({ kind: 'full', reason: 'watcher-recovery' })
      await vi.waitFor(() => {
        expect(events.length).toBeGreaterThanOrEqual(2)
      })
      expect(events[1]).toEqual({ kind: 'full', reason: 'watcher-recovery' })
    } finally {
      await service.dispose()
      rmSync(r.root, { recursive: true, force: true })
    }
  })

  it('observes real filesystem external edits with one summary read', async () => {
    const r = repo()
    const events: BuildsChangedEvent[] = []
    const reads: string[] = []
    const service = new ProjectService((e) => events.push(e), {
      debounceMs: 40,
      stabilityThresholdMs: 50,
      onSummaryRead: (b) => reads.push(b)
    })
    try {
      await service.watch(r.root)
      writeFileSync(join(r.root, 'builds', 'ring', 'DESIGN.md'), '## Status\n- externally edited\n')
      await vi.waitFor(
        () => {
          const match = events.find(
            (e) =>
              e.kind === 'delta' &&
              e.changes.some(
                (c) =>
                  c.build === 'ring' &&
                  c.areas.includes('design') &&
                  c.summary?.status.includes('externally edited')
              )
          )
          expect(match).toBeDefined()
        },
        { timeout: 4000 }
      )
      expect(reads.every((b) => b === 'ring')).toBe(true)
      expect(reads.includes('other')).toBe(false)
    } finally {
      await service.dispose()
      rmSync(r.root, { recursive: true, force: true })
    }
  })

  it('waits for a growing file, ignores its own reads, and sees builds come and go', async () => {
    const r = repo()
    const out = join(r.root, 'builds', 'ring', 'out')
    mkdirSync(out, { recursive: true })
    const changes: BuildChange[] = []
    const service = new ProjectService(
      (e) => void (e.kind === 'delta' && changes.push(...e.changes)),
      { debounceMs: 20, stabilityThresholdMs: 150 }
    )
    const wait = (ms: number): Promise<void> => new Promise((res) => setTimeout(res, ms))
    const sizes = (): (number | undefined)[] =>
      changes.map((c) => c.summary?.versions.find((v) => v.path.endsWith('/big.litematic'))?.size)
    try {
      await service.watch(r.root)
      const file = join(out, 'big.litematic')
      for (let i = 0; i < 8; i++) {
        appendFileSync(file, 'x'.repeat(100))
        await wait(50)
      }
      await vi.waitFor(() => expect(sizes()).toContain(800), { timeout: 4000 })
      expect(sizes().filter((s) => s !== undefined && s !== 800)).toEqual([])

      // reading or touching only the access time is not a change (Windows reports it as one)
      const mtime = new Date(2026, 0, 1) // whole milliseconds, so setting it again changes nothing
      utimesSync(file, mtime, mtime)
      await vi.waitFor(
        () =>
          expect(
            changes.at(-1)?.summary?.versions.find((v) => v.path.endsWith('/big.litematic'))?.mtime
          ).toBe(mtime.getTime()),
        { timeout: 4000 }
      )
      changes.length = 0
      utimesSync(file, new Date(), mtime)
      readFileSync(file)
      await wait(500)
      expect(changes).toEqual([])

      const added = join(r.root, 'builds', 'keep')
      mkdirSync(added)
      writeFileSync(join(added, 'build.py'), '# keep\n')
      await vi.waitFor(
        () => expect(changes.some((c) => c.build === 'keep' && c.summary)).toBe(true),
        { timeout: 4000 }
      )
      rmSync(added, { recursive: true })
      await vi.waitFor(
        () => expect(changes.filter((c) => c.build === 'keep').at(-1)?.summary).toBeNull(),
        { timeout: 4000 }
      )
    } finally {
      await service.dispose()
      rmSync(r.root, { recursive: true, force: true })
    }
  })
})
