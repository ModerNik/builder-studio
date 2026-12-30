// The website's sign-in. Encrypted with Electron safeStorage (DPAPI on Windows) in its own file, never in
// settings.json, and never sent to the renderer.
import { readFileSync, rmSync } from 'fs'
import { z } from 'zod'
import { writeAtomic } from '../workspace/paths'

export interface Codec {
  isEncryptionAvailable(): boolean
  encryptString(text: string): Buffer
  decryptString(data: Buffer): string
}

const SavedSchema = z.object({ origin: z.string(), token: z.string().min(1) })

export class TokenStore {
  private token: string | null | undefined // undefined: not read yet
  /** The sign-in lasts until the app closes, because it could not be saved. */
  sessionOnly = false

  constructor(
    private file: string,
    private codec: Codec,
    private origin: string // a development copy may use another site; the live sign-in stays out of it
  ) {}

  get(): string | null {
    if (this.token === undefined) {
      try {
        const saved = SavedSchema.parse(
          JSON.parse(this.codec.decryptString(readFileSync(this.file)))
        )
        this.token = saved.origin === this.origin ? saved.token : null
      } catch {
        this.token = null // missing, or written by another Windows account: signing in again replaces it
      }
    }
    return this.token
  }

  set(token: string): void {
    this.token = token
    try {
      if (!this.codec.isEncryptionAvailable()) throw new Error('no encryption')
      writeAtomic(
        this.file,
        this.codec.encryptString(JSON.stringify({ origin: this.origin, token }))
      )
      this.sessionOnly = false
    } catch {
      rmSync(this.file, { force: true })
      this.sessionOnly = true
    }
  }

  clear(): void {
    this.token = null
    this.sessionOnly = false
    rmSync(this.file, { force: true })
  }
}
