import { expect, it } from 'vitest'
import type { ReviewPin } from '@shared/api'
import { editPins, stepPins, type PinHistory } from './pins'

const pin = (n: number, text = ''): ReviewPin => ({
  n,
  file: 'v1',
  block: [n, 0, 0],
  state: 'minecraft:stone',
  view: 'iso_se',
  text
})
const start: PinHistory = { pins: [], undo: [], redo: [] }
const drop = (h: PinHistory, n: number): PinHistory => editPins(h, { pins: [pin(n)], added: true })
const numbers = (h: PinHistory): number[] => h.pins.map((p) => p.n)

it('takes back dropped pins one at a time and brings them back', () => {
  let h = drop(drop(start, 1), 2)
  h = stepPins(h, 'undo')
  expect(numbers(h)).toEqual([1])
  h = stepPins(h, 'undo')
  expect(numbers(h)).toEqual([])
  expect(stepPins(h, 'undo')).toBe(h)
  expect(numbers(stepPins(stepPins(h, 'redo'), 'redo'))).toEqual([1, 2])
})

it('puts a removed pin back in its place, and all of them after Remove all', () => {
  const three = drop(drop(drop(start, 1), 2), 3)
  const one = editPins(three, { pins: [three.pins[1]], added: false })
  expect(numbers(one)).toEqual([1, 3])
  expect(numbers(stepPins(one, 'undo'))).toEqual([1, 2, 3])
  const none = editPins(three, { pins: three.pins, added: false })
  expect(numbers(none)).toEqual([])
  expect(numbers(stepPins(none, 'undo'))).toEqual([1, 2, 3])
})

it('keeps the note written after the drop through undo and redo', () => {
  const h = drop(start, 1)
  const noted = { ...h, pins: [pin(1, 'taller')] }
  expect(stepPins(stepPins(noted, 'undo'), 'redo').pins).toEqual([pin(1, 'taller')])
})

it('drops the redo steps on a new edit', () => {
  expect(drop(stepPins(drop(start, 1), 'undo'), 1).redo).toEqual([])
})
