import { expect, it } from 'vitest'
import type { PartInfo } from '@shared/api'
import { partsContext, splitPartsContext } from './parts'

const part = (name: string, sources: PartInfo['sources'] = []): PartInfo => ({
  name,
  blocks: 12,
  box: [
    [0, 1, 2],
    [3, 4, 5]
  ],
  sources
})

it('takes the parts block back out of a sent message', () => {
  const version = 'builds/end/out/plate wet_v1.litematic'
  const context = partsContext(version, [
    part('rim', [['builds/end/island.py', 146, 'draw']]),
    part('a "quoted": name'),
    part('-')
  ])
  const parts = { version, names: ['rim', 'a "quoted": name', '-'], context }
  expect(splitPartsContext(`Fix the edges\n\n${context}`)).toEqual({ text: 'Fix the edges', parts })
  // main adds files after the block, and stored conversations keep them there
  const files = '\n\nAttached files (Read them):\n- a.md'
  expect(splitPartsContext(`Fix\n\n${context}${files}`)).toEqual({ text: `Fix${files}`, parts })
  expect(splitPartsContext('Selected parts of the roof')).toEqual({
    text: 'Selected parts of the roof',
    parts: null
  })
})
