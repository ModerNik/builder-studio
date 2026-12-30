import type { ReactNode } from 'react'
import { type LintRule, type LintRuleToggles } from '@shared/api'
import { DEFAULT_LINT_RULES, LINT_RULES } from '@shared/constants'

// palette is a count of distinct states, not a problem
export const INFO = new Set(['palette'])
export const LINT_LABELS: Record<string, string> = { gravity: 'falls (gravity)' }

export function isLintRuleEnabled(
  key: string,
  rules: Partial<LintRuleToggles> = DEFAULT_LINT_RULES
): boolean {
  if (INFO.has(key)) return false
  if (key in DEFAULT_LINT_RULES)
    return rules[key as LintRule] ?? DEFAULT_LINT_RULES[key as LintRule]
  return true
}

export function hasEnabledLintRule(rules: Partial<LintRuleToggles> = DEFAULT_LINT_RULES): boolean {
  return LINT_RULES.some((rule) => rules[rule] ?? DEFAULT_LINT_RULES[rule])
}

export function lintProblems(
  counts: Record<string, number>,
  rules: Partial<LintRuleToggles> = DEFAULT_LINT_RULES
): number {
  return Object.entries(counts).reduce((n, [k, v]) => (isLintRuleEnabled(k, rules) ? n + v : n), 0)
}

/** A size as people read it: "14.6 MB", "1 GB". */
export function fileSize(bytes: number): string {
  const mb = bytes / 1024 ** 2
  const n = mb >= 1024 ? mb / 1024 : mb
  const rounded = n > 0 && n < 0.1 ? 0.1 : n
  return `${rounded.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${mb >= 1024 ? 'GB' : 'MB'}`
}

export const short = (state: string): string => state.replace(/^minecraft:/, '')

export const plain = (md: string): string => md.replace(/\*\*|__|`/g, '')

export const text = (c: ReactNode): string =>
  typeof c === 'string' || typeof c === 'number'
    ? String(c)
    : Array.isArray(c)
      ? c.map(text).join('')
      : c && typeof c === 'object' && 'props' in c
        ? text((c.props as { children?: ReactNode }).children)
        : ''
