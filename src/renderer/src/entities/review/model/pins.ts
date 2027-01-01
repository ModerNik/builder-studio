// Undo and redo for dropping and removing review pins. Notes typed into a pin are not steps of their own.
import type { ReviewPin } from '@shared/api'

export interface PinEdit {
  pins: ReviewPin[]
  added: boolean
}
export interface PinHistory {
  pins: ReviewPin[]
  undo: PinEdit[]
  redo: PinEdit[]
}

const has = (pins: ReviewPin[], n: number): boolean => pins.some((p) => p.n === n)

const apply = (pins: ReviewPin[], changed: ReviewPin[], add: boolean): ReviewPin[] =>
  add ? [...pins, ...changed].sort((a, b) => a.n - b.n) : pins.filter((p) => !has(changed, p.n))

export const editPins = (h: PinHistory, edit: PinEdit): PinHistory => ({
  pins: apply(h.pins, edit.pins, edit.added),
  undo: [...h.undo, edit],
  redo: []
})

/** Moves the newest step of `from` to the other list. A pin it takes away keeps the note it has now. */
export function stepPins(h: PinHistory, from: 'undo' | 'redo'): PinHistory {
  const edit = h[from].at(-1)
  if (!edit) return h
  const add = from === 'redo' ? edit.added : !edit.added
  const pins = add ? edit.pins : h.pins.filter((p) => has(edit.pins, p.n))
  const to = from === 'undo' ? 'redo' : 'undo'
  const next = { pins: apply(h.pins, pins, add), undo: h.undo, redo: h.redo }
  next[from] = h[from].slice(0, -1)
  next[to] = [...h[to], { ...edit, pins }]
  return next
}
