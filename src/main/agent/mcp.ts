import { createServer, type Server } from 'http'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { MCP_PORT, VERSION_PATH, type Settings } from '@shared/api'
import { assertRoundHeading, resolveReviewVariants } from '../services/review-service'
import { defineTool, text, type McpDeps, type StudioTool, type ToolCaller } from './studio-tool'
import { briefTools } from './tools/brief'
import { locationTools } from './tools/location'
import { orchestrationTools } from './tools/orchestration'
import { questionTools } from './tools/questions'
import { refTools } from './tools/refs'
import { variantTools } from './tools/variants'

export type { McpDeps } from './studio-tool'

export const LANE_TOOLS = new Set(['status', 'ask_questions'])

function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`])
}
const SHEET = /^builds\/((?:_[\w.-]+\/)?[\w.-]+)\/out\/(?:[\w.-]+\/)*[\w.-]+\.png$/

/** Single descriptor table shared by the companion MCP server, Claude embedded server and Codex dynamic tools. */
export const STUDIO_TOOLS: readonly StudioTool[] = [
  ...questionTools,
  defineTool({
    name: 'show_in_viewer',
    mcpName: 'show',
    description:
      'Show a .litematic in Builder Studio: the 3D view switches to it if the user has that build open there, otherwise ' +
      'they get a notice to open it. path: repo-relative, builds/<name>/out/<file>.litematic.',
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
      'Show finished renders to the user as pictures in the chat, without loading them into your context. paths: one PNG per ' +
      'view, best view first, all of one build, repo-relative (builds/<name>/out/…/<view>.png). The user pages through them ' +
      'full size, so pass the single views (iso_se.png, a close-up), never sheet.png or views tiled into one image.',
    shape: { paths: z.array(z.string()).min(1).max(8) },
    async run(d, { paths }) {
      const builds = paths.map((path) => {
        const m = SHEET.exec(path)
        if (!m || path.split('/').includes('..'))
          throw new Error(`not a render under builds/<name>/out/: ${path}`)
        return m[1]
      })
      if (new Set(builds).size > 1) throw new Error('show the renders of one build at a time')
      await d.sheet(paths, builds[0])
      return text(`showing ${paths.join(', ')}`)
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
      const saved = d.requestReview
        ? await d.requestReview({ build, question, variants, parts: parts ?? [] }, signal)
        : await d.ask(
            {
              build,
              question,
              variants: resolveReviewVariants(build, variants, await d.versions(build)),
              parts: parts ?? []
            },
            signal
          )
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
      const trimmed = assertRoundHeading(markdown)
      await d.logRound(build, trimmed)
      return text(`appended to builds/${build}/DESIGN.md`)
    }
  }),
  ...refTools,
  ...briefTools,
  ...locationTools,
  ...variantTools,
  ...orchestrationTools
]

/** The tools an agent is offered: none of a feature that is off in Settings → Experimental. */
export const offeredTools = (s: Settings): readonly StudioTool[] =>
  s.experimental.variants ? STUDIO_TOOLS : STUDIO_TOOLS.filter((t) => !variantTools.includes(t))

const instructions = (s: Settings): string =>
  'Builder Studio is the desktop app where the user designs Minecraft builds (Python drawings exported as ' +
  'schematics, checked by render sheets). Call guide first: it gives the workspace (use it as your cwd), the ' +
  'Python command and the build workflow. Then use show and sheet to put results in front of the user, status to ' +
  'see what they have open, and request_review to get their pick and notes on versions. Use orchestrator_capabilities ' +
  'to inspect available AI providers, models, and reasoning efforts, launch_thread or create_threads to open new threads ' +
  'with any available model and effort, delegate_task to run focused child agents, and list_threads/read_thread/send_to_thread/' +
  'wait_for_thread/configure_thread/interrupt_thread/rename_thread to coordinate threads. When the user asks for ' +
  (s.experimental.variants
    ? 'it, use the refs, brief, location and variants tools to manage the reference board, write the brief, place the ' +
      'build in a world and draft several directions at once.'
    : 'it, use the refs, brief and location tools to manage the reference board, write the brief and place the build in ' +
      'a world.')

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

function tools(
  McpServerClass: typeof McpServer,
  d: McpDeps,
  guide: () => string,
  signal?: AbortSignal,
  caller?: () => ToolCaller
): McpServer {
  const settings = d.build.settings()
  const s = new McpServerClass(
    { name: 'builder-studio', version: '0.3.0' },
    { instructions: instructions(settings) }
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
  for (const t of offeredTools(settings)) {
    if (!t.mcpName || (t.name === 'ask_questions' && !d.questions)) continue
    // always a schema, even an empty one: without it the SDK leaves out the args parameter
    const config = { description: t.description, inputSchema: t.shape }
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
      const combined =
        signal && extra.signal ? AbortSignal.any([signal, extra.signal]) : (signal ?? extra.signal)
      try {
        return await t.run(d, (args ?? {}) as Record<string, unknown>, combined, caller?.())
      } finally {
        clearInterval(ping)
      }
    })
  }
  return s
}

// Only an embedded ACP client has a chat to receive its questions and caller context. Other MCP clients
// (including other sessions on the same build) must not be routed to that chat.
const chatSessions = new Map<
  string,
  { questions: NonNullable<McpDeps['questions']>; caller?: () => ToolCaller }
>()
const sessionHeader = 'x-studio-chat'
export function bindChat(
  key: string,
  ask: NonNullable<McpDeps['questions']>,
  caller?: () => ToolCaller
): { name: string; value: string } {
  chatSessions.set(key, { questions: ask, caller })
  return { name: sessionHeader, value: key }
}
export function unbindChat(key: string): void {
  chatSessions.delete(key)
}

export function startMcp(d: McpDeps, guide: () => string, port = MCP_PORT): Server {
  const http = createServer((req, res) => {
    const addr = http.address()
    const boundPort = typeof addr === 'object' && addr ? addr.port : port
    // DNS rebinding and browser pages: our own host names only, and no Origin at all (the agent is not a browser)
    if (!allowedHosts(boundPort).has(req.headers.host ?? '') || req.headers.origin !== undefined) {
      res.writeHead(403).end('forbidden')
      return
    }
    if (req.url?.split('?')[0] !== '/mcp') {
      res.writeHead(404).end()
      return
    }
    loadSdk()
      .then(([{ McpServer }, { StreamableHTTPServerTransport }]) => {
        const ac = new AbortController()
        const key = req.headers[sessionHeader]
        const session = typeof key === 'string' ? chatSessions.get(key) : undefined
        const server = tools(
          McpServer,
          session ? { ...d, questions: session.questions } : d,
          guide,
          ac.signal,
          session?.caller
        )
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
        res.on('close', () => {
          if (!res.writableEnded) ac.abort()
          void transport.close()
          void server.close()
        })
        return server.connect(transport).then(() => transport.handleRequest(req, res))
      })
      .catch((e) => {
        if (!res.headersSent) res.writeHead(500).end(String(e))
      })
  })
  http.on('error', (e) => console.error(`MCP server on 127.0.0.1:${port}: ${e.message}`))
  http.listen(port, '127.0.0.1')
  return http
}
