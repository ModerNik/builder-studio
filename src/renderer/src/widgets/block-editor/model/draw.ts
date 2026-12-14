import type { Cell } from '@/entities/viewer/model/inspection'
import type { ViewerHit } from '@/entities/viewer/ui/BuildViewer'
import type { Block, Change, Read, ToolId } from '@/entities/block-edit/model/edit'
import { brushAt } from '@/features/block-tools/brush/model/brush'
import { paintAt } from '@/features/block-tools/paint/model/paint'
import { cornerOf, shapeAt } from '@/features/block-tools/shape/model/shape'
import { terrainAt } from '@/features/block-tools/terrain/model/terrain'
import type { ToolOptions } from './options'

export const STROKES = new Set<ToolId>(['brush', 'paint', 'shape', 'terrain'])

export function anchorOf(tool: ToolId, o: ToolOptions, h: ViewerHit): Cell {
  if (tool === 'shape' && o.shape.kind !== 'line') return cornerOf(o.shape.size, h)
  return tool === 'paint' || tool === 'terrain' || (tool === 'brush' && o.brush.mode === 'erase')
    ? h.cell
    : h.adjacent
}

/** How far apart a drag's points are drawn, so a fast drag leaves no gaps. */
export const stepOf = (tool: ToolId, o: ToolOptions): number =>
  tool === 'brush' || tool === 'paint' || tool === 'terrain' ? Math.max(1, o[tool].size / 3) : 1

export function drawAt(
  tool: ToolId,
  o: ToolOptions,
  at: Cell,
  read: Read,
  block: Block | null,
  from?: Cell
): Change[] {
  if (tool === 'brush') return brushAt(o.brush, at, read, block)
  if (tool === 'paint') return paintAt(o.paint, at, read, block)
  if (tool === 'shape') return shapeAt(o.shape, at, read, block)
  if (tool === 'terrain') return terrainAt(o.terrain, at, read, from)
  return []
}
