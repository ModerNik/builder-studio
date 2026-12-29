import { describe, expect, it } from 'vitest'
import { groupMaterials, materialsFile, packedAmount } from './materials'

describe('groupMaterials', () => {
  it.each<[string, [string, number][], [string, number][]]>([
    [
      'direction',
      [
        ['minecraft:basalt[axis=y]', 3],
        ['basalt[axis=x]', 2]
      ],
      [['basalt', 5]]
    ],
    [
      'a door',
      [
        ['oak_door[half=lower]', 2],
        ['oak_door[half=upper]', 2]
      ],
      [['oak_door', 2]]
    ],
    [
      'a bed',
      [
        ['red_bed[part=foot]', 1],
        ['red_bed[part=head]', 1]
      ],
      [['red_bed', 1]]
    ],
    [
      'slabs',
      [
        ['oak_slab[type=double]', 3],
        ['oak_slab[type=top]', 1]
      ],
      [['oak_slab', 7]]
    ],
    ['top stairs', [['oak_stairs[half=top,waterlogged=true]', 4]], [['oak_stairs', 4]]],
    ['candles', [['candle[candles=3,lit=true]', 2]], [['candle', 6]]],
    [
      'vines',
      [
        ['vine[east=true,north=true,up=false]', 2],
        ['vine', 1]
      ],
      [['vine', 5]]
    ],
    ['lichen', [['glow_lichen[down=true,waterlogged=true]', 2]], [['glow_lichen', 2]]],
    [
      'wall torches',
      [
        ['wall_torch[facing=east]', 2],
        ['torch', 1]
      ],
      [['torch', 3]]
    ],
    ['wall signs', [['oak_wall_hanging_sign[facing=east]', 1]], [['oak_hanging_sign', 1]]],
    ['walls', [['brick_wall[up=true]', 2]], [['brick_wall', 2]]],
    [
      'pots',
      [['potted_azalea_bush', 2]],
      [
        ['flower_pot', 2],
        ['azalea', 2]
      ]
    ],
    [
      'candle cakes',
      [['red_candle_cake', 1]],
      [
        ['cake', 1],
        ['red_candle', 1]
      ]
    ],
    ['wire', [['redstone_wire[power=0]', 9]], [['redstone', 9]]],
    [
      'flowing water',
      [
        ['water[level=0]', 2],
        ['water[level=8]', 5]
      ],
      [['water', 2]]
    ],
    [
      'pistons',
      [
        ['piston[extended=true]', 1],
        ['piston_head', 1]
      ],
      [['piston', 1]]
    ]
  ])('counts items for %s', (_, states, items) => {
    expect(groupMaterials(states)).toEqual(items)
  })
})

describe('packedAmount', () => {
  it.each([
    ['blackstone', 77946, '1,217 stacks + 58 · 45.11 shulkers'],
    ['yellow_stained_glass', 2220550, '34,696 stacks + 6 · 1,285.05 shulkers'],
    ['basalt', 64, '1 stack · 0.04 shulkers'],
    ['oak_sign', 20, '1 stack + 4 · 0.05 shulkers'],
    ['white_shulker_box', 2, '2 stacks'],
    ['red_wool', 46, ''],
    ['water', 500, '']
  ])('packs %s x %i', (id, n, text) => {
    expect(packedAmount(id, n)).toBe(text)
  })
})

describe('materialsFile', () => {
  const items: [string, number][] = [
    ['basalt', 16920],
    ['oak_sign', 20],
    ['white_shulker_box', 2],
    ['water', 1]
  ]
  const labels = new Map([['minecraft:basalt', 'Basalt']])

  it('writes a checklist with items, stacks and shulkers', () => {
    expect(materialsFile('txt', 'Tower - v14', items, labels)).toBe(
      [
        'Tower - v14',
        '16,943 items',
        '',
        '    Item                 Items     Stacks   Shulkers',
        '[ ] Basalt              16,920   264 + 24       9.80',
        '[ ] Oak Sign                20      1 + 4       0.05',
        '[ ] White Shulker Box        2          2',
        '[ ] Water                    1',
        ''
      ].join('\n')
    )
  })

  it('writes CSV and keeps names from running as formulas', () => {
    expect(materialsFile('csv', '', [...items, ['=x"', 64]], labels)).toBe(
      [
        'Name,ID,Items,Stacks,Shulkers',
        '"Basalt","minecraft:basalt",16920,264.38,9.80',
        '"Oak Sign","minecraft:oak_sign",20,1.25,0.05',
        '"White Shulker Box","minecraft:white_shulker_box",2,2.00,',
        '"Water","minecraft:water",1,,',
        '"\'=x""","minecraft:=x""",64,1.00,0.04',
        ''
      ].join('\n')
    )
  })
})
