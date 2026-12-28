import { parentPort } from 'node:worker_threads'
import type { WorldDimension } from '@shared/api'
import { readHiresChunk, readLowresTile } from './world-reader'
import { toExactArrayBuffer } from './world-worker-pool'

export interface WorldWorkerRequest {
  id: number
  kind: 'lowres' | 'hires'
  worldPath: string
  dim: WorldDimension
  x: number
  z: number
  cacheRoot: string
  roof: boolean
}

export type WorldWorkerResponse =
  { id: number; ok: true; buffer: ArrayBuffer | null } | { id: number; ok: false; message: string }

if (parentPort) {
  const port = parentPort
  port.on('message', (req: WorldWorkerRequest) => {
    void (async () => {
      try {
        const bytes =
          req.kind === 'lowres'
            ? await readLowresTile(req.worldPath, req.dim, req.x, req.z, req.cacheRoot, req.roof)
            : await readHiresChunk(req.worldPath, req.dim, req.x, req.z, req.cacheRoot, req.roof)
        if (!bytes) {
          port.postMessage({ id: req.id, ok: true, buffer: null } satisfies WorldWorkerResponse)
          return
        }
        const buffer = toExactArrayBuffer(bytes)
        port.postMessage({ id: req.id, ok: true, buffer } satisfies WorldWorkerResponse, [buffer])
      } catch (err) {
        port.postMessage({
          id: req.id,
          ok: false,
          message: err instanceof Error ? err.message : String(err)
        } satisfies WorldWorkerResponse)
      }
    })()
  })
}
