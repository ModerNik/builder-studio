import { z } from 'zod'
import { EFFORTS, MODES, ProviderSchema } from '@shared/api'
import { DELEGATE_ROLES, MAX_BATCH_THREADS, type OrchestratorService } from '../orchestrator'
import { defineTool, text, type McpDeps, type StudioTool } from '../studio-tool'

const THREAD_STATUSES = [
  'idle',
  'starting',
  'running',
  'waiting_for_user',
  'failed',
  'off'
] as const

const EffortSchema = z.enum(EFFORTS)
const ModeSchema = z.enum(MODES)
const RoleSchema = z.enum(DELEGATE_ROLES)

function requireOrchestrator(d: McpDeps): OrchestratorService {
  if (!d.orchestrator) {
    throw new Error('Thread and multi-agent orchestration is unavailable in this session.')
  }
  return d.orchestrator
}

const threadTargetFields = {
  provider: ProviderSchema.optional(),
  model: z.string().min(1).optional(),
  effort: EffortSchema.optional(),
  speed: z.string().min(1).max(64).optional(),
  mode: ModeSchema.optional()
}

export const orchestrationTools: StudioTool[] = [
  defineTool({
    name: 'orchestrator_capabilities',
    mcpName: 'orchestrator_capabilities',
    description:
      'List all configured AI providers, whether each is available, its capabilities, and its available models with ' +
      'supported reasoning efforts and speeds. Also returns the calling thread’s inherited build, provider, model, ' +
      'effort, speed, and permission mode. Call this before launch_thread, create_threads, delegate_task, or ' +
      'configure_thread when selecting a provider, model, or effort. Use search to filter models and refresh: true to re-probe.',
    shape: {
      search: z.string().optional(),
      refresh: z.boolean().optional()
    },
    async run(d, { search, refresh }, _signal, caller) {
      const orch = requireOrchestrator(d)
      return text(await orch.capabilities(caller, { search, refresh }))
    }
  }),
  defineTool({
    name: 'launch_thread',
    mcpName: 'launch_thread',
    description:
      'Spawn a new top-level thread on a build with any available provider, model, reasoning effort, speed, and permission ' +
      'mode (cannot exceed the caller’s mode). Omit build to inherit the calling thread’s or open build; pass build (folder ' +
      'name under builds/) to target another build. Pass message to start the first turn immediately, or omit message to ' +
      'create an idle configured thread. Check orchestrator_capabilities first for available providers, models, and efforts. ' +
      'Reuse clientRequestId when retrying to avoid duplicates.',
    shape: {
      build: z.string().min(1).optional(),
      title: z.string().trim().min(1).max(160).optional(),
      message: z.string().min(1).max(120_000).optional(),
      ...threadTargetFields,
      attachments: z.array(z.string().min(1)).max(10).optional(),
      clientRequestId: z.string().min(1).max(128).optional()
    },
    requiresApproval: true,
    async run(d, args, _signal, caller) {
      const orch = requireOrchestrator(d)
      return text(await orch.launchThread(args, caller))
    }
  }),
  defineTool({
    name: 'create_threads',
    mcpName: 'create_threads',
    description:
      'Create 1 to 20 new top-level threads in one call, each with its own build, title, prompt, provider, model, effort, ' +
      'speed, and mode. Not for child delegation (use delegate_task for subagents). Reuse clientRequestId when retrying.',
    shape: {
      threads: z
        .array(
          z.object({
            build: z.string().min(1).optional(),
            title: z.string().trim().min(1).max(160).optional(),
            prompt: z.string().min(1).max(120_000).optional(),
            ...threadTargetFields,
            attachments: z.array(z.string().min(1)).max(10).optional()
          })
        )
        .min(1)
        .max(MAX_BATCH_THREADS),
      clientRequestId: z.string().min(1).max(128).optional()
    },
    requiresApproval: true,
    async run(d, { threads, clientRequestId }, _signal, caller) {
      const orch = requireOrchestrator(d)
      return text(await orch.createThreads(threads, caller, clientRequestId))
    }
  }),
  defineTool({
    name: 'delegate_task',
    mcpName: 'delegate_task',
    description:
      'Start a delegated child agent with only `task` (no parent conversation history), using any available provider, model, ' +
      'reasoning effort, and speed. Keep the returned taskId for task_status and task_cancel. Use waitMode: "async" (default) ' +
      'to launch in parallel and continue, or waitMode: "wait" (with optional timeoutMs up to 300000) when this turn needs ' +
      'the result immediately. Never include secrets in task.',
    shape: {
      task: z.string().trim().min(1).max(120_000),
      build: z.string().min(1).optional(),
      title: z.string().trim().min(1).max(160).optional(),
      role: RoleSchema.optional(),
      ...threadTargetFields,
      waitMode: z.enum(['async', 'wait']).optional(),
      timeoutMs: z.number().int().min(100).max(300_000).optional(),
      clientRequestId: z.string().min(1).max(128).optional()
    },
    requiresApproval: true,
    async run(d, args, signal, caller) {
      const orch = requireOrchestrator(d)
      return text(await orch.delegateTask(args, caller, signal))
    }
  }),
  defineTool({
    name: 'task_status',
    mcpName: 'task_status',
    description:
      'Read the status, workState (working, waiting_for_user, completed, failed, cancelled), and final summary of a ' +
      'delegated task started with delegate_task. To block until it finishes, call wait_for_thread on its threadId.',
    shape: {
      taskId: z.string().min(1)
    },
    async run(d, { taskId }) {
      const orch = requireOrchestrator(d)
      return text(orch.taskStatus(taskId))
    }
  }),
  defineTool({
    name: 'task_cancel',
    mcpName: 'task_cancel',
    description:
      'Stop a delegated task by taskId. Interrupts its running turn and cancels any descendant tasks it spawned.',
    shape: {
      taskId: z.string().min(1)
    },
    requiresApproval: true,
    async run(d, { taskId }, _signal, caller) {
      const orch = requireOrchestrator(d)
      return text(await orch.cancelTask(taskId, caller))
    }
  }),
  defineTool({
    name: 'list_threads',
    mcpName: 'list_threads',
    description:
      'List threads newest first for a build (defaults to the calling or open build) or across all builds with ' +
      'allBuilds: true. Includes live threads and stored sessions across all providers. Use clientRequestId to locate ' +
      'a thread you launched.',
    shape: {
      build: z.string().min(1).optional(),
      allBuilds: z.boolean().optional(),
      statuses: z.array(z.enum(THREAD_STATUSES)).max(6).optional(),
      titleContains: z.string().optional(),
      includeDelegates: z.boolean().optional(),
      clientRequestId: z.string().optional(),
      cursor: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(100).optional()
    },
    async run(d, args, _signal, caller) {
      const orch = requireOrchestrator(d)
      return text(await orch.listThreads(args, caller))
    }
  }),
  defineTool({
    name: 'read_thread',
    mcpName: 'read_thread',
    description:
      'Read any thread’s status and transcript by threadId (live UUID or stored provider:sessionId). View "messages" ' +
      '(default) returns user/assistant messages and errors; "activity" returns all thoughts, tool calls, tool results, ' +
      'and notes. Newest first by default; pass beforePosition=earlierPosition for older items, afterPosition=-1 to read ' +
      'from the start, or itemId + textOffset=nextTextOffset to continue truncated text.',
    shape: {
      threadId: z.string().min(1),
      view: z.enum(['messages', 'activity']).optional(),
      afterPosition: z.number().int().min(-1).optional(),
      beforePosition: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      maxCharsPerItem: z.number().int().min(1).max(20_000).optional(),
      itemId: z.string().min(1).optional(),
      textOffset: z.number().int().min(0).optional()
    },
    async run(d, args, _signal, caller) {
      const orch = requireOrchestrator(d)
      return text(await orch.readThread(args, caller))
    }
  }),
  defineTool({
    name: 'send_to_thread',
    mcpName: 'send_to_thread',
    description:
      'Send a message to an existing thread whose permission mode does not exceed yours. delivery: "auto" (default) starts ' +
      'an idle/stored thread or steers a running one; "steer" injects into a running turn; "restart" interrupts a running ' +
      'turn and starts a fresh one. Works on finished delegated child threads too.',
    shape: {
      threadId: z.string().min(1),
      message: z.string().min(1).max(120_000),
      delivery: z.enum(['auto', 'steer', 'restart']).optional(),
      attachments: z.array(z.string().min(1)).max(10).optional(),
      clientRequestId: z.string().min(1).max(128).optional()
    },
    requiresApproval: true,
    async run(d, args, _signal, caller) {
      const orch = requireOrchestrator(d)
      return text(await orch.sendToThread(args, caller))
    }
  }),
  defineTool({
    name: 'wait_for_thread',
    mcpName: 'wait_for_thread',
    description:
      'Wait for a thread’s active turn to finish (or stop for a user question/approval). Returns immediately if idle. ' +
      'timeoutMs defaults to 30000 (max 300000). Call again if timedOut is true and the thread is still working.',
    shape: {
      threadId: z.string().min(1),
      timeoutMs: z.number().int().min(100).max(300_000).optional()
    },
    async run(d, { threadId, timeoutMs }, signal) {
      const orch = requireOrchestrator(d)
      return text(await orch.waitForThread(threadId, { timeoutMs }, signal))
    }
  }),
  defineTool({
    name: 'configure_thread',
    mcpName: 'configure_thread',
    description:
      'Read a thread’s current provider, model, effort, speed, and mode, or change its provider, model, effort, and/or ' +
      'speed. Omit threadId for the calling thread. Permission mode stays unchanged. Pass values from ' +
      'orchestrator_capabilities. Pass effort: null or speed: null to reset to default.',
    shape: {
      threadId: z.string().min(1).optional(),
      provider: ProviderSchema.optional(),
      model: z.string().min(1).nullable().optional(),
      effort: EffortSchema.nullable().optional(),
      speed: z.string().min(1).max(64).nullable().optional()
    },
    requiresApproval: async (_d, args) =>
      args.provider !== undefined ||
      args.model !== undefined ||
      args.effort !== undefined ||
      args.speed !== undefined,
    async run(d, args, _signal, caller) {
      const orch = requireOrchestrator(d)
      return text(await orch.configureThread(args, caller))
    }
  }),
  defineTool({
    name: 'interrupt_thread',
    mcpName: 'interrupt_thread',
    description:
      'Interrupt a running thread’s active turn. No effect when idle. For a delegated task, prefer task_cancel so ' +
      'descendant tasks stop too.',
    shape: {
      threadId: z.string().min(1)
    },
    requiresApproval: true,
    async run(d, { threadId }, _signal, caller) {
      const orch = requireOrchestrator(d)
      return text(await orch.interruptThread(threadId, caller))
    }
  }),
  defineTool({
    name: 'rename_thread',
    mcpName: 'rename_thread',
    description: 'Rename a thread. Omit threadId for the calling thread.',
    shape: {
      threadId: z.string().min(1).optional(),
      title: z.string().trim().min(1).max(160)
    },
    requiresApproval: true,
    async run(d, args, _signal, caller) {
      const orch = requireOrchestrator(d)
      return text(await orch.renameThread(args, caller))
    }
  })
]
