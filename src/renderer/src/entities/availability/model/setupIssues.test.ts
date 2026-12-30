import { expect, it } from 'vitest'
import type { Availability } from '@shared/api'
import { ISSUES, issueInfo, packProblem } from './setupIssues'

const withPack = (ok: boolean, detail: string): Availability =>
  ({ requirements: { pack: { ok, detail, repair: 'minecraft' } } }) as Availability

it('names the texture problem and leaves the tool output out', () => {
  const broken = withPack(false, 'Error: The path is a folder.\nError: python.exe: ENOENT')
  expect(issueInfo('pack', broken).why).toBe('The path is a folder.')
  expect(packProblem(withPack(true, 'pack.zip'))).toBeUndefined()
  expect(issueInfo('pack', undefined)).toEqual(ISSUES.pack)
})
