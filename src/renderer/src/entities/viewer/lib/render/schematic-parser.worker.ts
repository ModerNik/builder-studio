import { readSchematic, type Vec3 } from './schematic'

export type SchematicWorkerRequest =
  { type: 'parse'; id: number; buffer: ArrayBuffer } | { type: 'cancel'; id: number }

export type SchematicWorkerResponse =
  | {
      type: 'ok'
      id: number
      min: Vec3
      size: Vec3
      palette: string[]
      data: Uint16Array
    }
  | { type: 'cancelled'; id: number }
  | { type: 'error'; id: number; message: string }

export type WorkerPost = (message: SchematicWorkerResponse, transfer?: Transferable[]) => void

/** Pure worker message handler, exported so unit tests can exercise worker protocol directly. */
export async function handleSchematicWorkerRequest(
  req: SchematicWorkerRequest,
  post: WorkerPost,
  cancelled: Set<number>
): Promise<void> {
  if (req.type === 'cancel') {
    cancelled.add(req.id)
    return
  }
  if (cancelled.delete(req.id)) {
    post({ type: 'cancelled', id: req.id })
    return
  }
  try {
    const schematic = await readSchematic(req.buffer)
    if (cancelled.delete(req.id)) {
      post({ type: 'cancelled', id: req.id })
      return
    }
    post(
      {
        type: 'ok',
        id: req.id,
        min: schematic.min,
        size: schematic.size,
        palette: schematic.palette,
        data: schematic.data
      },
      [schematic.data.buffer]
    )
  } catch (err) {
    if (cancelled.delete(req.id)) {
      post({ type: 'cancelled', id: req.id })
      return
    }
    post({
      type: 'error',
      id: req.id,
      message: err instanceof Error ? err.message : String(err)
    })
  }
}

if (typeof self !== 'undefined' && typeof window === 'undefined') {
  const scope = self as unknown as {
    onmessage: ((e: MessageEvent<SchematicWorkerRequest>) => void) | null
    postMessage: WorkerPost
  }
  const cancelled = new Set<number>()
  scope.onmessage = (e: MessageEvent<SchematicWorkerRequest>) => {
    void handleSchematicWorkerRequest(
      e.data,
      (msg, transfer) => {
        scope.postMessage(msg, transfer)
      },
      cancelled
    )
  }
}
