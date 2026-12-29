import type { MaterialsFormat } from '@shared/api'
import { short } from '@/shared/lib/format'

/** Blocks placed with an item of another name. */
const ITEMS: Record<string, string> = {
  attached_melon_stem: 'melon_seeds',
  attached_pumpkin_stem: 'pumpkin_seeds',
  bamboo_sapling: 'bamboo',
  beetroots: 'beetroot_seeds',
  big_dripleaf_stem: 'big_dripleaf',
  carrots: 'carrot',
  cave_vines: 'glow_berries',
  cave_vines_plant: 'glow_berries',
  cocoa: 'cocoa_beans',
  kelp_plant: 'kelp',
  lava_cauldron: 'cauldron',
  melon_stem: 'melon_seeds',
  pitcher_crop: 'pitcher_pod',
  potatoes: 'potato',
  powder_snow: 'powder_snow_bucket',
  powder_snow_cauldron: 'cauldron',
  pumpkin_stem: 'pumpkin_seeds',
  redstone_wire: 'redstone',
  sweet_berry_bush: 'sweet_berries',
  tall_seagrass: 'seagrass',
  torchflower_crop: 'torchflower_seeds',
  tripwire: 'string',
  twisting_vines_plant: 'twisting_vines',
  water_cauldron: 'cauldron',
  weeping_vines_plant: 'weeping_vines',
  wheat: 'wheat_seeds'
}
// parts the game adds by itself
const NO_COST = /^(?:piston_head|moving_piston|bubble_column)$/
const PER_FACE = /^(?:vine|glow_lichen|sculk_vein|resin_clump)$/
const COUNTS = ['layers', 'candles', 'pickles', 'eggs', 'flower_amount', 'segment_amount']

/** The items it takes to place one block: a door is one item on two blocks, a double slab two on one. */
function itemsOf(state: string): [string, number][] {
  const [id, rest = ''] = short(state).split('[')
  const props: Record<string, string> = Object.fromEntries(
    rest
      .replace(/]$/, '')
      .split(',')
      .map((p) => p.split('='))
  )
  if (
    NO_COST.test(id) ||
    props.half === 'upper' ||
    props.part === 'head' ||
    (/^(?:water|lava)$/.test(id) && (props.level ?? '0') !== '0')
  )
    return []
  if (id.startsWith('potted_'))
    return [
      ['flower_pot', 1],
      [id.slice(7).replace('azalea_bush', 'azalea'), 1]
    ]
  if (/^(?:\w+_)?candle_cake$/.test(id))
    return [
      ['cake', 1],
      [id.slice(0, -5), 1]
    ]
  const faces = Object.entries(props).filter(([k, v]) => k !== 'waterlogged' && v === 'true')
  const n =
    props.type === 'double'
      ? 2
      : PER_FACE.test(id)
        ? faces.length
        : Number(props[COUNTS.find((k) => k in props) ?? ''])
  return [[ITEMS[id] ?? id.replace(/^(\w*?)wall_/, '$1'), n || 1]]
}

/** Items to gather for block-state counts, most first. */
export function groupMaterials(states: [string, number][]): [string, number][] {
  const items = new Map<string, number>()
  for (const [state, blocks] of states)
    for (const [id, n] of itemsOf(state)) items.set(id, (items.get(id) ?? 0) + n * blocks)
  return [...items].sort((a, b) => b[1] - a[1])
}

/** How many fit in a slot; null for what has no item, such as water. */
function stackSize(id: string): number | null {
  if (/^(?:water|lava|(?:soul_)?fire|nether_portal|end_portal|end_gateway|frosted_ice)$/.test(id))
    return null
  if (/^(?:\w+_)?(?:bed|shulker_box|cake|powder_snow_bucket)$/.test(id)) return 1
  return /_(?:sign|banner)$/.test(id) ? 16 : 64
}

// rounded up, so a small amount never reads as 0
const per = (n: number, size: number): string => (Math.ceil((n * 100) / size) / 100).toFixed(2)
// a shulker box holds 27 slots, but no other shulker box
const shulkersOf = (id: string, n: number, size: number): string =>
  id.endsWith('shulker_box') ? '' : per(n, size * 27)

/** The amount in stacks and shulkers for the list on screen; empty below one stack. */
export function packedAmount(id: string, n: number): string {
  const size = stackSize(id)
  if (!size || n < size) return ''
  const stacks = Math.floor(n / size)
  const rest = n % size
  const shulkers = shulkersOf(id, n, size)
  return [
    `${stacks.toLocaleString('en-US')} ${stacks === 1 ? 'stack' : 'stacks'}${rest ? ` + ${rest}` : ''}`,
    ...(shulkers
      ? [`${Number(shulkers).toLocaleString('en-US', { minimumFractionDigits: 2 })} shulkers`]
      : [])
  ].join(' · ')
}

const title = (id: string): string =>
  id
    .slice(id.indexOf(':') + 1)
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
// a leading = + - @ would run as a formula in a spreadsheet, and ids come from the schematic
const cell = (s: string): string => `"${s.replace(/^[=+@-]/, "'$&").replaceAll('"', '""')}"`

/** The material list as a file: CSV for spreadsheets, or a text checklist. `labels` are names by block id. */
export function materialsFile(
  format: MaterialsFormat,
  heading: string,
  items: [string, number][],
  labels: ReadonlyMap<string, string>
): string {
  const rows = items.map(([short, n]) => {
    const id = short.includes(':') ? short : `minecraft:${short}`
    const size = stackSize(short)
    return {
      id,
      name: labels.get(id) ?? title(short),
      n,
      size,
      shulkers: size ? shulkersOf(short, n, size) : ''
    }
  })
  if (format === 'csv')
    return [
      'Name,ID,Items,Stacks,Shulkers',
      ...rows.map((r) =>
        [cell(r.name), cell(r.id), r.n, r.size ? per(r.n, r.size) : '', r.shulkers].join()
      ),
      ''
    ].join('\n')
  const table = [
    ['Item', 'Items', 'Stacks', 'Shulkers'],
    ...rows.map((r) => [
      r.name,
      r.n.toLocaleString('en-US'),
      r.size ? `${Math.floor(r.n / r.size)}${r.n % r.size ? ` + ${r.n % r.size}` : ''}` : '',
      r.shulkers
    ])
  ]
  const widths = table[0].map((_, i) => Math.max(...table.map((row) => row[i].length)))
  const total = items.reduce((sum, [, n]) => sum + n, 0)
  return [
    heading,
    `${total.toLocaleString('en-US')} items`,
    '',
    ...table.map(([name, ...cells], i) =>
      [
        `${i ? '[ ]' : '   '} ${name.padEnd(widths[0])}`,
        ...cells.map((c, j) => c.padStart(widths[j + 1]))
      ]
        .join('   ')
        .trimEnd()
    ),
    ''
  ].join('\n')
}
