import { describe, expect, it } from 'vitest'
import { claudeEvents } from '../../../../../main/agent/claude-events'
import type { AgentMsg, PermissionAsk } from '@shared/api'
import { planRevisions } from './plans'
import { jobSummary, reduce, reduceLive, type Item } from './transcript'

type SdkMsg = Parameters<typeof claudeEvents>[0]

const CHECK = '.venv/Scripts/python builds/narkina5/build.py check --x0 40 --sx 30'
const MCB_OUT = [
  '@mcb {"v":1,"event":"stage","name":"lint"}',
  'lint: floating 0, dark 2',
  '@mcb {"v":1,"event":"lint","counts":{"floating":0,"dark":2}}',
  '@mcb {"v":1,"event":"done","seconds":3.4}'
].join('\n')

const delta = (uuid: string, text: string): SdkMsg => ({
  type: 'stream_event',
  parent_tool_use_id: null,
  uuid,
  event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }
})
const asst = (
  uuid: string,
  id: string,
  content: unknown[],
  parent: string | null = null
): SdkMsg => ({
  type: 'assistant',
  parent_tool_use_id: parent,
  uuid,
  message: { id, content }
})
const usr = (uuid: string, content: unknown): SdkMsg => ({
  type: 'user',
  parent_tool_use_id: null,
  uuid,
  message: { role: 'user', content }
})

// recorded shapes of SDK 0.3.311 messages, trimmed to the fields the reducer reads
const MSGS: SdkMsg[] = [
  {
    type: 'system',
    subtype: 'init',
    session_id: '0b5e1f3a-1111-2222-3333-444455556666',
    model: 'claude-haiku-5-5',
    apiKeySource: 'ANTHROPIC_API_KEY',
    uuid: 'u0'
  },
  delta('u1', 'Status says '),
  delta('u2', 'round 15.'),
  asst('u3', 'msg1', [{ type: 'text', text: 'Status says round 15.' }]),
  asst('u4', 'msg1', [
    { type: 'tool_use', id: 'toolu_bash', name: 'Bash', input: { command: CHECK } }
  ]),
  usr('u5', [
    { type: 'tool_result', tool_use_id: 'toolu_bash', content: [{ type: 'text', text: MCB_OUT }] }
  ]),
  asst('u6', 'msg2', [
    {
      type: 'tool_use',
      id: 'toolu_task',
      name: 'Agent',
      input: { subagent_type: 'render-critic', description: 'critique' }
    }
  ]),
  asst(
    'u7',
    'msg3',
    [
      { type: 'text', text: '1. east frame thin' },
      { type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: 'x.png' } }
    ],
    'toolu_task'
  ),
  usr('u8', [{ type: 'tool_result', tool_use_id: 'toolu_task', content: 'verdict: fix first' }]),
  {
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 12345,
    num_turns: 4,
    uuid: 'u9',
    total_cost_usd: 0.01
  }
]

const run = (msgs: SdkMsg[]): Item[] => msgs.flatMap(claudeEvents).reduce(reduce, [] as Item[])

describe('transcript', () => {
  it('streams text, then replaces it with the final message', () => {
    const live = run(MSGS.slice(0, 3))
    expect(live.at(-1)).toMatchObject({ kind: 'text', live: true, text: 'Status says round 15.' })
    const done = run(MSGS.slice(0, 4))
    expect(done.filter((i) => i.kind === 'text')).toEqual([
      { kind: 'text', id: 'u3:0', text: 'Status says round 15.', parent: null }
    ])
    expect(done[0]).toMatchObject({
      kind: 'note',
      text: expect.stringContaining('key from ANTHROPIC_API_KEY')
    })
  })

  it('turns a Bash run of build.py into a job card with its @mcb events', () => {
    const items = run(MSGS)
    const bash = items.find((i) => i.id === 'toolu_bash')
    expect(bash).toMatchObject({ kind: 'tool', name: 'Bash', error: false })
    const s = jobSummary(bash?.kind === 'tool' ? bash.events! : [])
    expect(s.lint?.counts).toEqual({ floating: 0, dark: 2 })
    expect(s.done?.seconds).toBe(3.4)
  })

  it('nests subagent items under their Agent call and fills its result', () => {
    const items = run(MSGS)
    const nested = items.filter(
      (i) => i.kind !== 'user' && i.kind !== 'note' && i.parent === 'toolu_task'
    )
    expect(nested.map((i) => i.id)).toEqual(['u7:0', 'toolu_read'])
    expect(items.find((i) => i.id === 'toolu_task')).toMatchObject({ result: 'verdict: fix first' })
    expect(items.at(-1)).toMatchObject({ kind: 'note', text: 'done in 12.3 s · 4 turns' })
  })

  it('shows stored user turns but not injected context', () => {
    const items = run([
      usr('a', 'crown B, thicker frames'),
      usr('b', '<system-reminder>x</system-reminder>')
    ])
    expect(items).toEqual([
      { kind: 'user', id: 'a:0', text: 'crown B, thicker frames', point: 'a' }
    ])
  })

  it('flags a plan proposal, replacing its streamed text', () => {
    const msgs: AgentMsg[] = [
      { type: 'text', id: 'p1', text: '1. Walls', parent: null, delta: true },
      { type: 'text', id: 'p1', text: '1. Walls, 2. Roof', parent: null, plan: true }
    ]
    expect(msgs.reduce(reduce, [] as Item[])).toEqual([
      { kind: 'text', id: 'p1', text: '1. Walls, 2. Roof', parent: null, plan: true }
    ])
  })

  it('ignores suggestion messages so they stay out of the transcript history', () => {
    const base: Item[] = [{ kind: 'user', id: 'u1', text: 'hi' }]
    expect(reduce(base, { type: 'suggestion', id: 's1', text: 'Next step' })).toBe(base)
  })

  it('stamps live events via reduceLive and preserves timestamps across streamed replacement', () => {
    const t0 = 1_700_000_000_000
    let items = reduceLive(
      [],
      { type: 'text', id: 'live:', parent: null, text: 'Hi ', delta: true },
      t0
    )
    items = reduceLive(
      items,
      { type: 'text', id: 'live:', parent: null, text: 'there', delta: true },
      t0 + 1000
    )
    expect(items).toEqual([
      { kind: 'text', id: 'live:', parent: null, text: 'Hi there', live: true, timestamp: t0 }
    ])
    items = reduce(items, {
      type: 'text',
      id: 'final:0',
      parent: null,
      text: 'Hi there',
      replaceLive: true
    })
    expect(items).toEqual([
      { kind: 'text', id: 'final:0', parent: null, text: 'Hi there', timestamp: t0 }
    ])
  })
})

describe('planRevisions', () => {
  it('tracks consecutive Codex plan revisions, pairs diffs, and marks only the latest active', () => {
    const items: Item[] = [
      { kind: 'user', id: 'u1', text: 'Plan the keep' },
      { kind: 'text', id: 'p1', parent: null, text: '1. Walls 18', plan: true },
      { kind: 'user', id: 'u2', text: 'Make them 22' },
      { kind: 'text', id: 'p2', parent: null, text: '1. Walls 22', plan: true }
    ]
    const res = planRevisions(items)
    expect(res.byId.get('p1')).toEqual({ revision: 1 })
    expect(res.byId.get('p2')).toEqual({ revision: 2, previousPlan: '1. Walls 18' })
    expect(res.activeCodexPlanId).toBe('p2')

    // Once the user follows up after p2, p2 is no longer active.
    const afterReply = planRevisions([...items, { kind: 'user', id: 'u3', text: 'Implement' }])
    expect(afterReply.activeCodexPlanId).toBeNull()
  })

  it('resets revision numbering after mutating tool work begins', () => {
    const items: Item[] = [
      { kind: 'text', id: 'p1', parent: null, text: 'Phase 1 plan', plan: true },
      { kind: 'tool', id: 'e1', name: 'Edit', input: { file_path: 'build.py' }, parent: null },
      { kind: 'text', id: 'p2', parent: null, text: 'Phase 2 plan', plan: true }
    ]
    const res = planRevisions(items)
    expect(res.byId.get('p2')).toEqual({ revision: 1 })
    expect(res.activeCodexPlanId).toBe('p2')
  })

  it('pairs Claude ExitPlanMode asks with prior ExitPlanMode tool items without double-counting self', () => {
    const activeAsk: PermissionAsk = {
      id: 'exit-2',
      build: 'tower',
      tool: 'ExitPlanMode',
      kind: 'plan',
      input: { plan: 'v2 plan' },
      title: null,
      reason: null,
      guard: null,
      rule: null,
      agent: null
    }
    const items: Item[] = [
      {
        kind: 'tool',
        id: 'exit-1',
        name: 'ExitPlanMode',
        input: { plan: 'v1 plan' },
        parent: null
      },
      { kind: 'tool', id: 'exit-2', name: 'ExitPlanMode', input: { plan: 'v2 plan' }, parent: null }
    ]
    const res = planRevisions(items, activeAsk)
    expect(res.activeAsk).toEqual({ revision: 2, previousPlan: 'v1 plan' })
  })
})
