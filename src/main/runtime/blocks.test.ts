import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { deflateSync } from 'zlib'
import { describe, expect, it } from 'vitest'
import { blocksOf, catalogPath, newBlocks, readCatalog, type Catalog } from './blocks'

const catalog: Catalog = {
  versions: { '1.21.4': { registry: 'r' } },
  registries: { r: [0, 1, 2, 3] },
  definitions: [
    { name: 'stone', displayName: 'Stone', defaultState: 1, minStateId: 1, states: [] },
    {
      name: 'oak_stairs',
      displayName: 'Oak Stairs',
      defaultState: 2940,
      minStateId: 2929,
      states: [
        { name: 'facing', type: 'enum', values: ['north', 'south', 'west', 'east'] },
        { name: 'half', type: 'enum', values: ['top', 'bottom'] },
        {
          name: 'shape',
          type: 'enum',
          values: ['straight', 'inner_left', 'inner_right', 'outer_left', 'outer_right']
        },
        { name: 'waterlogged', type: 'bool', num_values: 2 }
      ]
    },
    {
      name: 'water',
      displayName: 'Water',
      defaultState: 86,
      minStateId: 86,
      states: [{ name: 'level', type: 'int', num_values: 16 }]
    },
    {
      name: 'oak_leaves',
      displayName: 'Oak Leaves',
      defaultState: 279,
      minStateId: 252,
      states: [
        { name: 'distance', type: 'int', values: ['1', '2', '3', '4', '5', '6', '7'] },
        { name: 'persistent', type: 'bool', num_values: 2 },
        { name: 'waterlogged', type: 'bool', num_values: 2 }
      ]
    }
  ]
}

describe('blocksOf', () => {
  it('reads default states as the game numbers them', () => {
    const blocks = blocksOf(catalog, '1.21.4')!
    const stairs = blocks.find((b) => b.id === 'minecraft:oak_stairs')!
    expect(stairs.defaults).toEqual({
      facing: 'north',
      half: 'bottom',
      shape: 'straight',
      waterlogged: 'false'
    })
    expect(stairs.props.map((p) => p.type)).toEqual(['enum', 'enum', 'enum', 'bool'])
    expect(blocks[0]).toEqual({ id: 'minecraft:stone', label: 'Stone', props: [], defaults: {} })
    const water = blocks.find((b) => b.id === 'minecraft:water')!
    expect(water.props[0].values).toHaveLength(16)
    expect(water.defaults).toEqual({ level: '0' })
    // distance=7 persistent=false waterlogged=false by number; the engine keeps leaves persistent
    expect(blocks.find((b) => b.id === 'minecraft:oak_leaves')!.defaults).toEqual({
      distance: '7',
      persistent: 'true',
      waterlogged: 'false'
    })
  })

  it('knows only the versions in the catalog', () => {
    expect(blocksOf(catalog, '1.7.10')).toBeNull()
  })

  it('finds and reads the catalog beside an installed runtime or a venv', () => {
    const root = mkdtempSync(join(tmpdir(), 'bs-blocks-'))
    const data = join(root, 'Lib/site-packages/schematica/blocks/data')
    mkdirSync(data, { recursive: true })
    writeFileSync(join(data, 'release_catalog.json.z'), deflateSync(JSON.stringify(catalog)))
    const path = catalogPath(join(root, 'python.exe'))!
    expect(catalogPath(join(root, 'Scripts', 'python.exe'))).toBe(path)
    expect(readCatalog(path).versions['1.21.4']).toBeTruthy()
    expect(catalogPath(join(tmpdir(), 'nowhere', 'python.exe'))).toBeNull()
  })
})

describe('newBlocks', () => {
  const DYES =
    'white light_gray gray black brown red orange yellow lime green cyan light_blue blue purple magenta pink'
  const old = ['stone', 'chain', ...DYES.split(' ').map((d) => `${d}_concrete`)]
  const concrete = DYES.split(' ').flatMap((d) => [`${d}_concrete_stairs`, `${d}_concrete_slab`])
  const added = ['iron_chain', 'test_block', 'cinnabar', 'cinnabar_wall', 'red_shrub', ...concrete]
  const names = [...old, ...added]
  const at = (list: string[]): number[] => list.map((n) => names.indexOf(n))
  const made: Catalog = {
    versions: {
      '1.20.1': { registry: 'old' },
      '1.21.4': { registry: 'old' },
      '1.21.11': { registry: 'new' },
      '26.3': { registry: 'new' }
    },
    registries: { old: at(old), new: at(names.filter((n) => n !== 'chain')) },
    definitions: names.map((name) => ({ name }))
  }

  it('groups new shapes by block and shares a line between the colours', () => {
    expect(newBlocks(made, '26.3')).toBe(
      'Blocks Minecraft 26.3 has and 1.21.4 did not (in brackets: new shapes of that block): ' +
        '<dye>_concrete [stairs slab], cinnabar [wall], iron_chain, red_shrub.\n' +
        'Names it no longer has: chain.\n'
    )
  })

  it('says nothing for versions that are not newer or not in the catalog', () => {
    expect(newBlocks(made, '1.21.11')).toContain('1.21.11 has') // 11 is after 4
    for (const v of ['1.20.1', '1.21.4', '99.1']) expect(newBlocks(made, v)).toBe('')
  })
})
