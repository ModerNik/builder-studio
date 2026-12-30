import type { SiteAccount, SiteFeatures, SiteState } from '@shared/api'
import { SiteClient, SiteError, isPassing, type SiteClientDeps } from './site-client'
import type { TokenStore } from './token-store'

const FRESH_MS = 3 * 60_000
const RETRY_MS = 30_000

/** As the website's page shows it. */
const readable = (code: string): string => code.replace(/^(\w{4})(\w{4})$/, '$1-$2')

export interface AccountDeps {
  origin: string
  fetch: SiteClientDeps['fetch']
  tokens: TokenStore
  open: (url: string) => Promise<void>
  emit: (state: SiteState) => void
  wait?: SiteClientDeps['wait']
}

/** What the website offers, who is signed in, and signing in through the browser (OAuth device flow). */
export class AccountService {
  readonly client: SiteClient
  private features: SiteFeatures | null = null
  private account: SiteAccount | null = null
  private reachable = false
  private askAgain = 0
  private asking: Promise<void> | undefined
  private signIn: SiteState['signIn'] = null
  private flow: AbortController | undefined
  private address = ''

  constructor(private deps: AccountDeps) {
    this.client = new SiteClient({
      origin: deps.origin,
      fetch: deps.fetch,
      wait: deps.wait,
      token: () => deps.tokens.get(),
      signedOut: (token) => {
        if (deps.tokens.get() === token) this.forget()
      }
    })
  }

  get state(): SiteState {
    const { origin, tokens } = this.deps
    const signedIn = !!tokens.get()
    return {
      origin,
      reachable: this.reachable,
      features: this.features,
      signedIn,
      account: this.account,
      sessionOnly: tokens.sessionOnly,
      signIn: this.signIn
    }
  }

  /** Asks the site at most every few minutes, or now when forced. */
  async refresh(force = false): Promise<SiteState> {
    if (force || Date.now() >= this.askAgain)
      await (this.asking ??= this.ask().finally(() => (this.asking = undefined)))
    return this.state
  }

  private async ask(): Promise<void> {
    try {
      this.features = await this.client.features()
      this.reachable = true
    } catch {
      this.reachable = false
    }
    const token = this.deps.tokens.get()
    if (token && this.reachable) {
      const account = await this.client.me().catch(() => null)
      if (account && this.deps.tokens.get() === token) this.account = account
    }
    this.askAgain = Date.now() + (this.reachable ? FRESH_MS : RETRY_MS)
    this.emit()
  }

  startSignIn(): void {
    this.flow?.abort()
    this.flow = new AbortController()
    this.setSignIn({ status: 'starting' })
    void this.runSignIn(this.flow.signal)
  }

  cancelSignIn(): void {
    this.flow?.abort()
    this.flow = undefined
    this.setSignIn(null)
  }

  async reopen(): Promise<void> {
    if (this.address) await this.deps.open(this.address)
  }

  async signOut(): Promise<void> {
    // a sign-out the site never hears about still removes the sign-in from this PC
    await this.client.signOut().catch(() => {})
    this.forget()
  }

  private async runSignIn(signal: AbortSignal): Promise<void> {
    const wait = this.deps.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)))
    try {
      const device = await this.client.deviceCode(signal)
      const address = device.verification_uri_complete ?? device.verification_uri
      if (!URL.canParse(address) || new URL(address).origin !== this.deps.origin)
        throw new Error('The site sent an unexpected sign-in address.')
      const expires = Date.now() + device.expires_in * 1000
      signal.throwIfAborted()
      this.address = address
      this.setSignIn({ status: 'waiting', code: readable(device.user_code), expires })
      await this.deps.open(address)
      let interval = device.interval
      for (;;) {
        await wait(interval * 1000, signal)
        signal.throwIfAborted()
        try {
          const token = await this.client.deviceToken(device.device_code, signal)
          signal.throwIfAborted()
          this.account = null
          this.deps.tokens.set(token)
          await this.asking // one that started signed out
          await this.refresh(true)
          signal.throwIfAborted()
          return this.setSignIn(null)
        } catch (e) {
          if (!(e instanceof SiteError)) throw e
          if (e.code === 'slow_down') interval += 5
          else if (e.code === 'expired_token') return this.setSignIn({ status: 'expired' })
          else if (e.code === 'access_denied') return this.setSignIn({ status: 'denied' })
          else if (e.code !== 'authorization_pending' && !isPassing(e)) throw e
        }
        if (Date.now() >= expires) return this.setSignIn({ status: 'expired' })
      }
    } catch (e) {
      if (signal.aborted) return
      const offline = e instanceof SiteError && e.code === 'offline'
      const message = offline ? 'Check your internet connection.' : (e as Error).message
      this.setSignIn({ status: 'failed', message })
    }
  }

  private forget(): void {
    this.deps.tokens.clear()
    this.account = null
    this.emit()
  }

  private setSignIn(signIn: SiteState['signIn']): void {
    this.signIn = signIn
    if (signIn?.status !== 'waiting') this.address = ''
    this.emit()
  }

  private emit(): void {
    this.deps.emit(this.state)
  }
}
