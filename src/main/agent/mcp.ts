// The app's agent tools, one set of handlers for two hosts:
// - the companion MCP server for external agents (Claude Code, Codex, Claude Desktop): Streamable HTTP on 127.0.0.1
//   only, stateless (a fresh server per request), tools guide, show, sheet, status, request_review;
// - the embedded agent's in-process server (agent.ts): show_in_viewer, show_sheet, status, request_review, log_round.
// request_review waits until the user saves or declines the round.
import { createServer, type Server } from 'http'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { MCP_PORT, type ReviewRequest, type SavedRound } from '@shared/api'
import { VERSION_PATH } from '../workspace/paths'

const HOSTS = new Set([`127.0.0.1:${MCP_PORT}`, `localhost:${MCP_PORT}`])
const SHEET = /^builds\/((?:_[\w.-]+\/)?[\w.-]+)\/out\/(?:[\w.-]+\/)*[\w.-]+\.png$/

export interface McpDeps {
  show(path: string, build: string): void | Promise<void>
  sheet(path: string, build: string): void | Promise<void> // throws if the file is missing
  status(): unknown
  versions(build: string): Promise<string[]> // repo-relative .litematic paths; throws for an unknown build
  ask(req: Omit<ReviewRequest, 'id'>, signal?: AbortSignal): Promise<SavedRound | null>
  logRound(build: string, markdown: string): Promise<void>
}

type Result = { content: { type: 'text'; text: string }[] }
const text = (v: unknown): Result => ({
  content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }]
})

export interface StudioTool {
  name: string
  mcpName?: string
  description: string
  shape: z.ZodRawShape
  requiresApproval?: boolean
  run(d: McpDeps, args: Record<string, unknown>, signal?: AbortSignal): Promise<Result>
}

function defineTool<S extends z.ZodRawShape>(def: {
  name: string
  mcpName?: string
  description: string
  shape: S
  requiresApproval?: boolean
  run(d: McpDeps, args: z.infer<z.ZodObject<S>>, signal?: AbortSignal): Promise<Result>
}): StudioTool {
  return def as unknown as StudioTool
}

/** Single descriptor table shared by the companion MCP server, Claude embedded server and Codex dynamic tools. */
export const STUDIO_TOOLS: readonly StudioTool[] = [
  defineTool({
    name: 'show_in_viewer',
    mcpName: 'show',
    description:
      'Open a .litematic in Builder Studio (the 3D view of its build). path: repo-relative, builds/<name>/out/<file>.litematic.',
    shape: { path: z.string() },
    async run(d, { path }) {
      const m = VERSION_PATH.exec(path)
      if (!m || !(await d.versions(m[1])).includes(path))
        throw new Error(`no such version: ${path}`)
      await d.show(path, m[1])
      return text(`showing ${path}`)
    }
  }),
  defineTool({
    name: 'show_sheet',
    mcpName: 'sheet',
    description:
      'Show a render sheet PNG to the user in Builder Studio, without loading it into your context. path: repo-relative, builds/<name>/out/…/<file>.png.',
    shape: { path: z.string() },
    async run(d, { path }) {
      const m = SHEET.exec(path)
      if (!m || path.split('/').includes('..'))
        throw new Error(`not a sheet under builds/<name>/out/: ${path}`)
      await d.sheet(path, m[1])
      return text(`showing ${path}`)
    }
  }),
  defineTool({
    name: 'status',
    mcpName: 'status',
    description:
      'What the user has open in Builder Studio: build, version, tab, picked block, selected parts (op names from the Parts tab), ' +
      'the review in progress, running jobs and reviews waiting.',
    shape: {},
    async run(d) {
      return text(d.status())
    }
  }),
  defineTool({
    name: 'request_review',
    mcpName: 'request_review',
    description:
      'Ask the user to review variants in Builder Studio. Blocks until they press Save and send (returns the saved ' +
      'builds/<build>/review/round_N.json: pick, approved parts, notes, pins on blocks and sheets) or Decline (returns "declined"). ' +
      'variants: file stems in builds/<build>/out/ (tower_A) or repo-relative .litematic paths. parts: names offered as "approve" chips.',
    shape: {
      build: z.string(),
      question: z.string(),
      variants: z.array(z.string()).min(1).max(4),
      parts: z.array(z.string()).optional()
    },
    async run(d, { build, question, variants, parts }, signal) {
      const have = await d.versions(build)
      const paths = variants.map((v) =>
        v.includes('/') ? v : `builds/${build}/out/${v}.litematic`
      )
      const missing = paths.filter((p) => !have.includes(p))
      if (missing.length) throw new Error(`not in builds/${build}/out: ${missing.join(', ')}`)
      const saved = await d.ask({ build, question, variants: paths, parts: parts ?? [] }, signal)
      return text(saved ? { path: saved.path, round: saved.round } : 'declined')
    }
  }),
  defineTool({
    name: 'log_round',
    description:
      'Append a round gist to the end of the process log in builds/<build>/DESIGN.md. markdown starts with a "### " heading. ' +
      'Refused if it would change the Status block.',
    shape: { build: z.string(), markdown: z.string() },
    requiresApproval: true,
    async run(d, { build, markdown }) {
      if (!/^###\s/.test(markdown.trimStart()))
        throw new Error('markdown must start with a "### " heading')
      await d.logRound(build, markdown.trim())
      return text(`appended to builds/${build}/DESIGN.md`)
    }
  })
]

const INSTRUCTIONS =
  'Builder Studio is the desktop app where the user designs Minecraft builds (Python drawings exported as ' +
  'schematics, checked by render sheets). Call guide first: it gives the workspace (use it as your cwd), the ' +
  'Python command and the build workflow. Then use show and sheet to put results in front of the user, status to ' +
  'see what they have open, and request_review to get their pick and notes on variants.'

// The MCP SDK (and express, hono, ajv under it) loads on the first client request, not at app start
let sdk:
  | Promise<
      [
        typeof import('@modelcontextprotocol/sdk/server/mcp.js'),
        typeof import('@modelcontextprotocol/sdk/server/streamableHttp.js')
      ]
    >
  | undefined
const loadSdk = (): NonNullable<typeof sdk> =>
  (sdk ??= Promise.all([
    import('@modelcontextprotocol/sdk/server/mcp.js'),
    import('@modelcontextprotocol/sdk/server/streamableHttp.js')
  ]))

function tools(McpServerClass: typeof McpServer, d: McpDeps, guide: () => string): McpServer {
  const s = new McpServerClass(
    { name: 'builder-studio', version: '0.3.0' },
    { instructions: INSTRUCTIONS }
  )
  s.registerTool(
    'guide',
    {
      description:
        'How to work in Builder Studio: absolute workspace and runtime paths, the Python command, and the ' +
        'build workflow and its rules. Read it before you start a build.'
    },
    async () => text(guide())
  )
  for (const t of STUDIO_TOOLS) {
    if (!t.mcpName) continue
    const config = Object.keys(t.shape).length
      ? { description: t.description, inputSchema: t.shape }
      : { description: t.description }
    if (t.name !== 'request_review') {
      s.registerTool(t.mcpName, config, (args) => t.run(d, (args ?? {}) as Record<string, unknown>))
      continue
    }
    s.registerTool(t.mcpName, config, async (args, extra) => {
      // progress pings keep clients that reset their timeout on progress waiting for the user
      const token = extra._meta?.progressToken
      let n = 0
      const ping =
        token !== undefined
          ? setInterval(
              () =>
                void extra
                  .sendNotification({
                    method: 'notifications/progress',
                    params: { progressToken: token, progress: ++n, message: 'waiting for the user' }
                  })
                  .catch(() => {}),
              20_000
            )
          : undefined
      try {
        // shortcut: a client that hangs up leaves the request open in the app until the user answers it
        return await t.run(d, (args ?? {}) as Record<string, unknown>)
      } finally {
        clearInterval(ping)
      }
    })
  }
  return s
}

export function startMcp(d: McpDeps, guide: () => string): Server {
  const http = createServer((req, res) => {
    // DNS rebinding and browser pages: our own host names only, and no Origin at all (the agent is not a browser)
    if (!HOSTS.has(req.headers.host ?? '') || req.headers.origin !== undefined) {
      res.writeHead(403).end('forbidden')
      return
    }
    if (req.url?.split('?')[0] !== '/mcp') {
      res.writeHead(404).end()
      return
    }
    loadSdk()
      .then(([{ McpServer }, { StreamableHTTPServerTransport }]) => {
        const server = tools(McpServer, d, guide)
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
        res.on('close', () => {
          void transport.close()
          void server.close()
        })
        return server.connect(transport).then(() => transport.handleRequest(req, res))
      })
      .catch((e) => {
        if (!res.headersSent) res.writeHead(500).end(String(e))
      })
  })
  http.on('error', (e) => console.error(`MCP server on 127.0.0.1:${MCP_PORT}: ${e.message}`))
  http.listen(MCP_PORT, '127.0.0.1')
  return http
}
