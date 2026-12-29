// One Python subprocess per build job because builds clash in a shared interpreter.
import { spawn, type ChildProcess } from 'child_process'
import { MAX_JOB_LOG, type Job, type JobSpec, type JobUpdate, type Settings } from '@shared/api'
import { recentJobs } from '@shared/constants'
import { lineSplitter, parseEvent } from '@shared/events'
import { pythonEnv, resolved } from '../app/settings'
import { stagingDir } from '../workspace/ship'
import { killTree } from './kill-tree'

export { killTree }

const LOG_BATCH_MS = 100 // one IPC message per batch: a chatty build sent thousands per second

/** Exports a saved version without running build.py. The version set as main (out/main.json) gets the hand edits,
 *  which the Editor makes on it and no draft has written into its file. It reports `copied` but not `wrote`: no version was written.
 *  The app pins the exact engine, so the bridge's private readers are safe to use here. */
const EXPORT_VERSION = String.raw`
import json, re, sys, tempfile
from pathlib import Path
from mcb import ROOT, schematic_import
from mcb.bridge import _load, _tags
from mcb.canvas import Canvas
from mcb.config import MC_VERSION
from mcb.events import emit
from mcb.export import default_format, finalize, write_for_game

path, fmt, groups = sys.argv[1], sys.argv[2] or default_format(), json.loads(sys.argv[3])
source = ROOT / path
build = source.parent.parent
# the folder a full build exports to
code = build / "build.py"
sub = re.search(r"""^FINAL_SUB\s*=\s*["']([^"'\n]+)["']""", code.read_text("utf-8") if code.exists() else "", re.M)
sub = sub[1] if sub else build.name
emit("stage", name="write")
data, states = _load(path)
main, sidecar = source.parent / "main.json", source.with_suffix(".minecraft.json")
edits = None
if main.exists() and json.loads(main.read_text("utf-8")).get("version") == source.stem:
    edits = schematic_import.edits(build)
if edits is None and fmt == "litematic" and groups is None and MC_VERSION == "26.3":
    dest = finalize(source, sub)
else:
    found = _tags(path)[2] if groups is not None else None
    if found:
        canvas = Canvas(data.shape)
        canvas.data[:], canvas.tags[:], canvas.ops[:] = data, found[0], found[1]
        data = canvas.data
    if edits is not None:
        origin = json.loads(sidecar.read_text("utf-8")).get("origin") if sidecar.exists() else None
        edits["xyz"] = edits["xyz"] - (origin or [0, 0, 0])
        size, base = data.shape, data
        start, end = schematic_import.bounds(size, [], edits=edits)
        canvas, _ = schematic_import.compose(lambda *_: (base, states), size, [], start, end, 0, edits)
        data, states = canvas.data, canvas.states
    with tempfile.TemporaryDirectory() as temporary:
        dest = finalize(write_for_game(data, states, Path(temporary) / source.name, fmt=fmt, subregions=groups), sub)
print("copied to", dest)
emit("copied", path=dest, shape=data.shape)
`

export function jobArgs(spec: JobSpec): string[] {
  if (spec.version)
    return [
      '-c',
      EXPORT_VERSION,
      spec.version,
      spec.format ?? '',
      JSON.stringify(spec.subregions ?? null)
    ]
  const args = [`builds/${spec.build}/build.py`, spec.part]
  if (spec.noRender) args.push('--no-render')
  if (spec.part === 'full' && spec.format) args.push('--format', spec.format)
  if (spec.part === 'full' && spec.subregions)
    args.push('--subregions', JSON.stringify(spec.subregions))
  const flags = {
    name: spec.name,
    x0: spec.x0,
    z0: spec.z0,
    sx: spec.sx,
    sz: spec.sz,
    seed: spec.seed,
    views: spec.views,
    look: spec.look
  }
  for (const [k, v] of Object.entries(flags))
    if (v !== undefined && v !== '') args.push(`--${k}`, String(v))
  return args
}

export class JobService {
  private jobs: Job[] = []
  private procs = new Map<number, ChildProcess>()
  private next = 1

  constructor(private send: (u: JobUpdate) => void) {}

  list(): Job[] {
    return this.jobs
  }

  run(spec: JobSpec, s: Settings = resolved()): number {
    const job: Job = {
      minecraftVersion: s.minecraftVersion,
      id: this.next++,
      spec,
      state: 'running',
      started: Date.now(),
      events: [],
      log: []
    }
    this.jobs = recentJobs([job, ...this.jobs])
    this.send({ id: job.id, kind: 'start', job })

    let lines: string[] = []
    let timer: NodeJS.Timeout | undefined
    const flush = (): void => {
      clearTimeout(timer)
      timer = undefined
      if (!lines.length) return
      if (job.log.length > MAX_JOB_LOG) job.log.splice(0, job.log.length - MAX_JOB_LOG)
      this.send({ id: job.id, kind: 'log', lines })
      lines = []
    }
    const log = (line: string): void => {
      job.log.push(line)
      lines.push(line)
      timer ??= setTimeout(flush, LOG_BATCH_MS)
    }
    const env = pythonEnv(s)
    if (spec.part === 'full' && spec.ship)
      env.MCB_SCHEMATICS = job.staging = stagingDir(s.cache, spec.build)
    const child = spawn(s.python, jobArgs(spec), { cwd: s.workspace, env, windowsHide: true })
    this.procs.set(job.id, child)
    const out = lineSplitter()
    const err = lineSplitter()
    const onOut = (line: string): void => {
      const event = parseEvent(line)
      if (!event) return log(line)
      job.events.push(event)
      if (event.event === 'stage') job.stage = event.name
      flush()
      this.send({ id: job.id, kind: 'event', event })
    }
    child.stdout.setEncoding('utf8').on('data', (c: string) => out.feed(c).forEach(onOut))
    child.stderr.setEncoding('utf8').on('data', (c: string) => err.feed(c).forEach(log))
    child.on('error', (e) => log(`spawn failed: ${e.message} (${s.python})`))
    child.on('close', (code) => {
      out.flush().forEach(onOut)
      err.flush().forEach(log)
      flush()
      this.procs.delete(job.id)
      if (job.state === 'running') job.state = code === 0 ? 'done' : 'failed'
      job.code = code
      job.ended = Date.now()
      this.send({ id: job.id, kind: 'end', state: job.state, code })
    })
    return job.id
  }

  cancel(id: number): void {
    const child = this.procs.get(id)
    const job = this.jobs.find((j) => j.id === id)
    if (!child || !job) return
    job.state = 'canceled'
    killTree(child)
  }

  clear(): void {
    this.jobs = []
  }

  dispose(): void {
    for (const id of this.procs.keys()) this.cancel(id)
  }
}
