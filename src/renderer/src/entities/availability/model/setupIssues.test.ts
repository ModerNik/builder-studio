import { expect, it } from 'vitest'
import type { Availability } from '@shared/api'
import { NO_CLIENT_JAR } from '@shared/availability'
import { ISSUES, issueInfo, packProblem } from './setupIssues'

const withPack = (detail: string, engine = true): Availability =>
  ({ requirements: { pack: { ok: false, detail }, engine: { ok: engine } } }) as Availability

it('keeps the notice short and leaves the reason to the settings field', () => {
  const broken = 'Error: This is a folder.\nError: python.exe: ENOENT'
  expect(packProblem(withPack(broken))).toBe('This is a folder.')
  expect(issueInfo('pack', withPack(broken)).why).toContain('can’t be used')
  // nothing was selected, or no file could work yet
  expect(issueInfo('pack', withPack(`Error: ${NO_CLIENT_JAR} for Minecraft 26.3.`))).toEqual(
    ISSUES.pack
  )
  expect(issueInfo('pack', withPack(broken, false))).toEqual(ISSUES.pack)
})
