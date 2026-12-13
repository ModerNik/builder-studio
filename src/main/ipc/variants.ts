import { z } from 'zod'
import { LaneIdSchema, PermitSchema, VariantStartSchema } from '@shared/api'
import type { IpcContext } from '../index'
import { none, type Handle } from './guard'

/** Variant lanes. */
export function registerVariants(ctx: IpcContext, handle: Handle): void {
  const { variants } = ctx
  handle('variants:start', VariantStartSchema, (v) => variants.start(v))
  handle('variants:send', z.object({ lane: LaneIdSchema, text: z.string().min(1) }), (a) =>
    variants.send(a.lane, a.text)
  )
  handle('variants:interrupt', LaneIdSchema, (l) => variants.interrupt(l))
  handle('variants:close', none, () => variants.closeAll())
  handle('variants:state', none, () => variants.state())
  handle('variants:pending', none, () => variants.pending())
  handle('variants:permit', z.object({ lane: LaneIdSchema, permit: PermitSchema }), (a) =>
    variants.permit(a.lane, a.permit)
  )
}
