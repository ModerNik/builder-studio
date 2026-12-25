import { describe, expect, it } from 'vitest'
import { claudeEvents } from '../../../../../main/agent/claude-events'
import { codexEvents, type CodexItem } from '../../../../../main/agent/codex-events'
import type { AgentMsg, PermissionAsk } from '@shared/api'
import { planRevisions } from './plans'
import {
  appendTranscriptItem,
  buildTranscript,
  findToolById,
  jobSummary,
  patchUserPoint,
  prependOlderItems,
  reduce,
  reduceLive,
  TranscriptBuilder,
  type Item
} from './transcript'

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
    // the session's own start says nothing to the reader
    expect(done).toHaveLength(1)
  })

  it('keeps a streamed thought apart from the reply that follows it', () => {
    const thinking = (thinking: string): SdkMsg => ({
      type: 'stream_event',
      parent_tool_use_id: null,
      uuid: 't',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking } }
    })
    const live = run([thinking(''), thinking('Check '), thinking('the roof.'), delta('d', 'Done')])
    expect(live).toMatchObject([
      { kind: 'text', thought: true, live: true, text: 'Check the roof.' },
      { kind: 'text', live: true, text: 'Done' }
    ])
    expect(live[1]).not.toHaveProperty('thought')
    const final = run([
      thinking('Check'),
      asst('a1', 'm', [{ type: 'thinking', thinking: 'Check the roof.' }]),
      asst('a2', 'm', [{ type: 'thinking', thinking: '' }]),
      delta('d', 'Do'),
      asst('a3', 'm', [{ type: 'text', text: 'Done' }])
    ])
    expect(final.map((i) => i.id)).toEqual(['a1:0', 'a3:0'])
    expect(final[0]).toMatchObject({ thought: true, text: 'Check the roof.' })
    // Codex names its thoughts itself, and leaves out the ones it keeps to itself
    const reasoning = { type: 'reasoning', id: 'r1', summary: ['Plan', 'Build'] }
    expect(codexEvents(reasoning, true)).toMatchObject([{ thought: true, text: 'Plan\n\nBuild' }])
    expect(codexEvents({ ...reasoning, summary: [] }, true)).toEqual([])
  })

  it('does not continue a cut-off text in the next turn', () => {
    const msgs: AgentMsg[] = [
      { type: 'text', id: 'live:', parent: null, text: 'Half a', delta: true },
      { type: 'turn-end', id: 'e1', text: 'Stopped' },
      { type: 'user', id: 'u2', text: 'Go on' },
      { type: 'text', id: 'live:', parent: null, text: 'Fresh', delta: true }
    ]
    const items = msgs.reduce(reduce, [] as Item[])
    expect(items).toMatchObject(['Half a', 'Stopped', 'Go on', 'Fresh'].map((text) => ({ text })))
    expect(buildTranscript(msgs)).toEqual(items)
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

describe('buildTranscript & TranscriptBuilder', () => {
  it('matches reduce exactly on the recorded Claude SDK fixture', () => {
    const msgs = MSGS.flatMap(claudeEvents)
    expect(buildTranscript(msgs)).toEqual(msgs.reduce(reduce, [] as Item[]))
    // Also verify intermediate streaming snapshots match step-by-step
    for (let i = 1; i <= MSGS.length; i++) {
      const slice = MSGS.slice(0, i).flatMap(claudeEvents)
      expect(buildTranscript(slice)).toEqual(slice.reduce(reduce, [] as Item[]))
    }
  })

  it('matches reduce exactly on recorded Codex items, streamed plans, tools and compaction', () => {
    const codexItems: [CodexItem, boolean][] = [
      [
        {
          type: 'userMessage',
          id: 'u-1',
          createdAt: 1_700_000_000,
          content: [{ type: 'text', text: 'Plan the keep walls' }]
        },
        true
      ],
      [{ type: 'commandExecution', id: 'cmd-1', command: CHECK, cwd: 'repo' }, false],
      [
        {
          type: 'commandExecution',
          id: 'cmd-1',
          command: CHECK,
          cwd: 'repo',
          aggregatedOutput: MCB_OUT,
          exitCode: 0,
          status: 'completed'
        },
        true
      ],
      [
        {
          type: 'mcpToolCall',
          id: 'mcp-1',
          server: 'studio',
          tool: 'show',
          arguments: { path: 'out/v1.litematic' },
          error: 'file missing',
          status: 'failed'
        },
        true
      ],
      [{ type: 'contextCompaction', id: 'cmp-1' }, true]
    ]
    const msgs: AgentMsg[] = [
      ...codexItems.flatMap(([item, done]) => codexEvents(item, done)),
      { type: 'text', id: 'plan-1', parent: null, text: '1. Stone ', delta: true, timestamp: 5000 },
      { type: 'text', id: 'plan-1', parent: null, text: 'walls', delta: true },
      ...codexEvents({ type: 'plan', id: 'plan-1', text: '1. Stone walls\n2. Timber roof' }, true),
      { type: 'turn-end', id: 'end-1', text: 'done', error: false }
    ]
    expect(buildTranscript(msgs)).toEqual(msgs.reduce(reduce, [] as Item[]))
  })

  it('matches reduceLive step-by-step including nested subagent streams and timestamps', () => {
    const stream: [AgentMsg, number][] = [
      [{ type: 'user', id: 'u1', text: 'Inspect tower' }, 1000],
      [{ type: 'text', id: 'live:', parent: null, text: 'Checking ', delta: true }, 1100],
      [
        { type: 'tool', id: 'ag1', name: 'Agent', input: { description: 'critic' }, parent: null },
        1150
      ],
      [{ type: 'text', id: 'live:ag1', parent: 'ag1', text: 'Sub ', delta: true }, 1200],
      [{ type: 'text', id: 'live:ag1', parent: 'ag1', text: 'note', delta: true }, 1250],
      [{ type: 'text', id: 'sub-final', parent: 'ag1', text: 'Sub note', replaceLive: true }, 1300],
      [{ type: 'tool-result', id: 'ag1', text: 'looks good', error: false }, 1350],
      [{ type: 'text', id: 'live:', parent: null, text: 'now.', delta: true }, 1400],
      [
        { type: 'text', id: 'root-final', parent: null, text: 'Checking now.', replaceLive: true },
        1500
      ],
      [{ type: 'text', id: 'live:', parent: null, text: 'Dangling live', delta: true }, 1600],
      [{ type: 'turn-end', id: 'end1', text: 'done', error: false }, 1700]
    ]
    const builder = new TranscriptBuilder()
    let reduced: Item[] = []
    for (const [msg, now] of stream) {
      builder.pushLive(msg, now)
      reduced = reduceLive(reduced, msg, now)
      expect(builder.toItems()).toEqual(reduced)
    }
  })

  it('handles duplicate ids from turn-end, self-replacing live ids, tool replacements and snapshots', () => {
    const msgs: AgentMsg[] = [
      { type: 'suggestion', id: 's0', text: 'ignored' },
      { type: 'tool-result', id: 'missing', text: 'orphan', error: true },
      { type: 'tool', id: 'dup', name: 'Read', input: { file_path: 'a.py' }, parent: null },
      { type: 'text', id: 'live:', parent: null, text: 'Part 1', delta: true, timestamp: 10 },
      { type: 'turn-end', id: 'dup', text: 'first turn', error: false },
      { type: 'tool-result', id: 'dup', text: 'contents', error: false },
      { type: 'text', id: 'live:', parent: null, text: 'Replaced self', replaceLive: true },
      { type: 'turn-end', id: 'live:', text: 'colliding note', error: false },
      { type: 'text', id: 'final', parent: null, text: 'Clears all live:', replaceLive: true },
      { type: 'user', id: 'dup', text: 'replaces tool at first slot', timestamp: 42 },
      {
        type: 'tool-result',
        id: 'dup',
        text: 'should be ignored after non-tool replacement',
        error: true
      },
      { type: 'user', id: 'dup', text: 'keeps prior user timestamp' }
    ]
    expect(buildTranscript(msgs)).toEqual(msgs.reduce(reduce, [] as Item[]))

    // Initial items + immutable snapshot isolation
    const initial: Item[] = [
      { kind: 'tool', id: 't1', name: 'Read', input: {}, parent: null },
      { kind: 'tool', id: 't1', name: 'Bash', input: { command: CHECK }, parent: null }
    ]
    const b = new TranscriptBuilder(initial)
    const snap1 = b.toItems()
    b.push({ type: 'note', id: 't1', text: 'replaces first t1' })
    b.push({ type: 'tool-result', id: 't1', text: MCB_OUT, error: false })
    const expected = [
      { type: 'note', id: 't1', text: 'replaces first t1' } as AgentMsg,
      { type: 'tool-result', id: 't1', text: MCB_OUT, error: false } as AgentMsg
    ].reduce(reduce, initial)
    expect(b.toItems()).toEqual(expected)
    expect(snap1).toEqual(initial)
    expect(buildTranscript([])).toEqual([])
  })

  it('retains pre-extracted build events and lazy output refs on compacted tool results', () => {
    const output = {
      id: 'out-build-1',
      bytes: 48_000,
      chars: 48_000,
      lines: 900,
      truncated: true as const
    }
    const msgs: AgentMsg[] = [
      { type: 'tool', id: 'b1', name: 'Bash', input: { command: CHECK }, parent: null },
      {
        type: 'tool-result',
        id: 'b1',
        text: '',
        error: false,
        events: [
          { v: 1, event: 'stage', name: 'lint' },
          {
            v: 1,
            event: 'wrote',
            path: 'builds/castle/out/v2.litematic',
            shape: [16, 20, 16],
            paste: [0, 0, 0]
          },
          { v: 1, event: 'done', seconds: 9.4 }
        ],
        output
      }
    ]
    const built = buildTranscript(msgs)
    expect(built).toEqual(msgs.reduce(reduce, [] as Item[]))
    expect(built).toHaveLength(1)
    const tool = built[0]
    expect(tool.kind).toBe('tool')
    if (tool.kind === 'tool') {
      expect(tool.result).toBe('')
      expect(tool.output).toEqual(output)
      expect(jobSummary(tool.events ?? []).done).toEqual({ v: 1, event: 'done', seconds: 9.4 })
      expect(jobSummary(tool.events ?? []).wrote).toEqual({
        v: 1,
        event: 'wrote',
        path: 'builds/castle/out/v2.litematic',
        shape: [16, 20, 16],
        paste: [0, 0, 0]
      })
    }
  })
  it('finds tools after a live reply in the middle of the list is replaced, also from an older snapshot', () => {
    const before = buildTranscript([
      { type: 'user', id: 'u1', text: 'Start' },
      { type: 'text', id: 'live:', parent: null, text: 'Draft', delta: true },
      { type: 'tool', id: 'ag1', name: 'Agent', input: {}, parent: null },
      { type: 'tool', id: 'after', name: 'Read', input: { file_path: 'a.py' }, parent: null }
    ])
    // drops the live item at index 1, so both tools move up by one
    const replaced = reduce(before, {
      type: 'text',
      id: 'final',
      parent: null,
      text: 'Done',
      replaceLive: true
    })
    const done = reduce(replaced, { type: 'tool-result', id: 'after', text: 'ok', error: false })
    expect(done.map((x) => x.id)).toEqual(['u1', 'ag1', 'after', 'final'])
    expect(findToolById(done, 'after')).toMatchObject({ id: 'after', result: 'ok' })
    expect(findToolById(done, 'missing')).toBeUndefined()

    const branch = reduce(before, { type: 'tool-result', id: 'after', text: 'alt', error: false })
    expect(branch.map((x) => x.id)).toEqual(['u1', 'live:', 'ag1', 'after'])
    expect(findToolById(branch, 'after')).toMatchObject({ id: 'after', result: 'alt' })

    expect(reduce(done, { type: 'tool-result', id: 'missing', text: '', error: true })).toBe(done)
    const unindexed: Item[] = [{ kind: 'tool', id: 'raw', name: 'Read', input: {}, parent: null }]
    expect(findToolById(unindexed, 'raw')).toBe(unindexed[0])
  })

  it('preserves warm index across appendTranscriptItem, patchUserPoint, and deduplicates prependOlderItems', () => {
    let items = buildTranscript([
      { type: 'user', id: 'u-2', text: 'Turn 2', timestamp: 200 },
      { type: 'tool', id: 't-2', name: 'Read', input: { file_path: 'b.py' }, parent: null }
    ])
    items = appendTranscriptItem(items, { kind: 'user', id: 'u-3', text: 'Turn 3', timestamp: 300 })
    items = patchUserPoint(items, 'u-3', 'cp-3')
    expect(items.at(-1)).toMatchObject({ kind: 'user', id: 'u-3', point: 'cp-3' })
    // Index stays warm for O(1) tool-result and findToolById
    items = reduceLive(items, { type: 'tool-result', id: 't-2', text: 'ok', error: false }, 310)
    expect(findToolById(items, 't-2')).toMatchObject({ id: 't-2', result: 'ok' })

    const older: Item[] = [
      { kind: 'user', id: 'u-1', text: 'Turn 1', timestamp: 100 },
      { kind: 'user', id: 'u-2', text: 'Turn 2 duplicate', timestamp: 200 }
    ]
    // Indexed current path
    const mergedIndexed = prependOlderItems(older, items)
    expect(mergedIndexed.map((x) => x.id)).toEqual(['u-1', 'u-2', 't-2', 'u-3'])

    // Unindexed current path (newly constructed array)
    const coldCurrent = items.slice()
    const mergedCold = prependOlderItems(older, coldCurrent)
    expect(mergedCold.map((x) => x.id)).toEqual(['u-1', 'u-2', 't-2', 'u-3'])

    // 100% overlapping older page returns exact current reference
    const allDup = [{ kind: 'user' as const, id: 'u-2', text: 'Turn 2' }]
    expect(prependOlderItems(allDup, items)).toBe(items)
    expect(prependOlderItems(allDup, coldCurrent)).toBe(coldCurrent)
    expect(prependOlderItems([], items)).toBe(items)
  })

  it('isolates TranscriptBuilder after finish(), handles tail replaceLive into an existing id, and patches duplicate user points', () => {
    // finish() consumes & resets builder so mutating returned items or pushing again never corrupts either
    const b = new TranscriptBuilder()
    b.push({ type: 'tool', id: 't1', name: 'Read', input: {}, parent: null })
    b.push({ type: 'text', id: 'live:', parent: null, text: 'draft', delta: true, timestamp: 10 })
    const built = b.finish()
    expect(b.toItems()).toEqual([])
    const afterLive = reduceLive(
      built,
      { type: 'text', id: 't1', parent: null, text: 'replaces earlier id', replaceLive: true },
      20
    )
    expect(afterLive).toEqual([
      { kind: 'text', id: 't1', parent: null, text: 'replaces earlier id', timestamp: 10 }
    ])
    expect(findToolById(afterLive, 't1')).toBeUndefined()

    b.push({ type: 'note', id: 'n1', text: 'fresh after finish' })
    expect(b.toItems()).toEqual([{ kind: 'note', id: 'n1', text: 'fresh after finish' }])
    expect(findToolById(built, 't1')).toMatchObject({ kind: 'tool', id: 't1' })

    // patchUserPoint handles missing id, non-user id, and duplicate ids cleanly
    const base = buildTranscript([
      { type: 'note', id: 'dup-u', text: 'colliding note' },
      { type: 'tool', id: 'only-tool', name: 'Read', input: {}, parent: null }
    ])
    expect(patchUserPoint(base, 'missing', 'cp-0')).toBe(base)
    expect(patchUserPoint(base, 'only-tool', 'cp-0')).toBe(base)
    const withDupUser = appendTranscriptItem(base, {
      kind: 'user',
      id: 'dup-u',
      text: 'second item with dup id'
    })
    const patched = patchUserPoint(withDupUser, 'dup-u', 'cp-dup')
    expect(patched[0]).toEqual({ kind: 'note', id: 'dup-u', text: 'colliding note' })
    expect(patched[2]).toEqual({
      kind: 'user',
      id: 'dup-u',
      text: 'second item with dup id',
      point: 'cp-dup'
    })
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
