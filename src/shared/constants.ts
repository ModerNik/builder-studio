// No zod here: the renderer imports this at boot.

export const PROJECT_NAME_MAX_LENGTH = 100

/** The companion MCP server for external agents (src/main/agent/mcp.ts), loopback only. */
export const MCP_PORT = 7341
export const MCP_URL = `http://127.0.0.1:${MCP_PORT}/mcp`

export const PROVIDERS = ['claude', 'codex', 'antigravity', 'ollama'] as const
export type Provider = (typeof PROVIDERS)[number]
// the Claude SDK's PermissionMode names: Manual, Accept edits, Auto (a classifier approves), Plan
export const MODES = ['default', 'acceptEdits', 'auto', 'plan'] as const
export type AgentMode = (typeof MODES)[number]
export interface AgentCapabilities {
  variants: boolean
  fork: boolean
  compact: boolean
  cost: boolean
  effort: boolean
  mcpToggle: boolean // MCP servers switch on and off in a live session
  modes: readonly AgentMode[]
}
const CLAUDE = {
  variants: true,
  fork: true,
  compact: true,
  cost: true,
  effort: true,
  mcpToggle: true,
  modes: ['default', 'acceptEdits', 'auto', 'plan'] as const
}
// no acceptEdits: Codex's workspace-write sandbox never asks for edits inside the workspace anyway
const CODEX = {
  variants: true,
  fork: true,
  compact: true,
  cost: false,
  effort: true,
  mcpToggle: true,
  modes: ['default', 'auto', 'plan'] as const
}
export const CAPABILITIES: Record<Provider, AgentCapabilities> = {
  claude: CLAUDE,
  codex: CODEX,
  antigravity: {
    ...CODEX,
    variants: false,
    fork: false,
    compact: false,
    effort: false,
    mcpToggle: false,
    modes: CLAUDE.modes
  },
  ollama: { ...CODEX, effort: false }
}
export const SETUP_STEPS = ['welcome', 'workspace', 'runtime', 'minecraft', 'ai', 'verify'] as const
export const UI_SCALES = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const

export const LINT_RULES = [
  'floating',
  'unattached',
  'gravity',
  'halves',
  'fire',
  'leaves',
  'invalid',
  'dark',
  'see_through',
  'groove'
] as const
export type LintRule = (typeof LINT_RULES)[number]
export type LintRuleToggles = Record<LintRule, boolean>
export interface LinterSettings {
  enabled: boolean
  rules: LintRuleToggles
}
export const DEFAULT_LINT_RULES: LintRuleToggles = {
  floating: false,
  unattached: true,
  gravity: true,
  halves: true,
  fire: true,
  leaves: true,
  invalid: true,
  dark: true,
  see_through: true,
  groove: true
}
export const DEFAULT_LINTER_SETTINGS: LinterSettings = {
  enabled: true,
  rules: { ...DEFAULT_LINT_RULES }
}
export const MAX_JOBS = 30 // jobs main and the renderer keep, newest first
export const MAX_JOB_LOG = 5000 // lines a job keeps: the tail, where a failure's traceback is
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
