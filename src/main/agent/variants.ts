// Parallel variant lanes must never edit the same files: laneGuard (lanes.ts) restricts each lane <L> to
// builds/<build>/<stem>_<L>.<ext> and --name <name>_<L> on every tool call or approval request.
import {
  CAPABILITIES,
  type AgentSend,
  type AgentState,
  type Permit,
  type PermissionAsk,
  type Provider,
  type VariantStart
} from '@shared/api'
import type { AgentDeps } from './agent'
import type { Service } from './provider-agent'

export class VariantService {
  private lanes = new Map<string, Service>()
  // each lane's state when the user stopped it: a stop can close the session, which clears it
  private stopped = new Map<string, AgentState>()

  constructor(
    private make: (lane: string, provider: Provider, emit: AgentDeps['emit']) => Service,
    private provider: () => Provider,
    private broadcast: (channel: string, payload: unknown) => void,
    private cap: () => number
  ) {}

  private lane(l: string, provider: Provider): Service {
    let a = this.lanes.get(l)
    if (!a || a.state.provider !== provider) {
      a?.close()
      const emit: AgentDeps['emit'] = (ch, data) =>
        this.broadcast(ch.replace('agent:', 'variant:'), { lane: l, data })
      a = this.make(l, provider, emit)
      this.lanes.set(l, a)
    }
    return a
  }

  private running(): string[] {
    return [...this.lanes]
      .filter(([, a]) => a.state.status === 'running' || a.state.status === 'starting')
      .map(([l]) => l)
  }

  private async submit(lane: string, a: Service, m: AgentSend): Promise<void> {
    this.stopped.delete(lane)
    try {
      await a.send(m)
    } catch (e) {
      if (!this.stopped.has(lane)) throw e // the user stopped it while it started
    }
  }

  async start(v: VariantStart): Promise<void> {
    const provider = this.provider()
    const capabilities = CAPABILITIES[provider]
    if (!capabilities.variants)
      throw new Error('The selected provider cannot isolate parallel variant edits.')
    if (v.from && !capabilities.fork)
      throw new Error('Forking conversations is unavailable for this provider.')
    if (v.effort && !capabilities.effort)
      throw new Error('Reasoning effort is unavailable for this provider.')
    const mode = v.mode === 'plan' ? 'default' : (v.mode ?? 'default')
    if (v.speed && !capabilities.speed) throw new Error('Speed is unavailable for this provider.')
    if (!capabilities.modes.includes(mode))
      throw new Error(`Permission mode "${mode}" is unavailable for this provider.`)
    const lanes: string[] = v.lanes.map((x) => x.lane)
    const busy = this.running()
    if (new Set(lanes).size !== lanes.length) throw new Error('each variant needs its own letter')
    for (const l of lanes) if (busy.includes(l)) throw new Error(`variant ${l} is still running`)
    if (busy.length + lanes.length > this.cap())
      throw new Error(
        `at most ${this.cap()} variants at once (Settings); ${busy.join(', ')} still running`
      )
    for (const { lane, text } of v.lanes) {
      const s = this.lane(lane, provider)
      s.close()
      // the lane forks for itself: a Codex fork stays write-locked in the app-server that made it
      const resume = v.from ? await s.fork(v.from, `${v.build}#${lane}`) : null
      await this.submit(lane, s, {
        provider,
        build: v.build,
        text,
        resume: resume ? { provider, id: resume } : null,
        model: v.model,
        effort: v.effort,
        speed: v.speed,
        title: `${v.build} · variant ${lane}`,
        mode: v.mode === 'plan' ? 'default' : v.mode
      })
    }
  }

  async send(lane: string, text: string): Promise<void> {
    const a = this.lanes.get(lane)
    const state = a?.state.build ? a.state : this.stopped.get(lane)
    if (!a || !state?.build) throw new Error(`no variant ${lane}`)
    if (!this.running().includes(lane) && this.running().length >= this.cap())
      throw new Error(`at most ${this.cap()} variants at once (Settings)`)
    const { provider, build, sessionId, model, effort, speed, mode } = state
    await this.submit(lane, a, {
      provider,
      build,
      text,
      resume: sessionId ? { provider, id: sessionId } : null,
      model,
      effort,
      speed,
      mode
    })
  }

  async interrupt(lane: string): Promise<void> {
    const a = this.lanes.get(lane)
    if (!a) return
    if (a.state.build) this.stopped.set(lane, a.state)
    await a.interrupt()
  }

  /** Ends every lane's live query (the sessions stay resumable). */
  closeAll(): void {
    for (const a of this.lanes.values()) a.close()
  }

  reset(): void {
    this.closeAll()
    this.lanes.clear()
    this.stopped.clear()
  }

  state(): Record<string, AgentState> {
    return Object.fromEntries([...this.lanes].map(([l, a]) => [l, a.state]))
  }

  pending(): { lane: string; ask: PermissionAsk }[] {
    return [...this.lanes].flatMap(([lane, a]) => a.pending().map((ask) => ({ lane, ask })))
  }

  permit(lane: string, p: Permit): void {
    this.lanes.get(lane)?.permit(p)
  }
}
