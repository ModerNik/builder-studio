import { PROJECT_NAME_MAX_LENGTH } from '@shared/constants'
import { normalizeProjectName, projectNameIssue } from '@shared/project-name'

export function nameFromFile(file: string, taken: string[]): string {
  const clean = file
    .replace(/\.[^.]*$/, '')
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PROJECT_NAME_MAX_LENGTH)
    .trim()
  const takenSet = new Set(taken.map(normalizeProjectName))
  return !projectNameIssue(clean) && !takenSet.has(normalizeProjectName(clean)) ? clean : ''
}
