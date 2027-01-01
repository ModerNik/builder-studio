import { existsSync, readFileSync } from 'fs'
import { dirname, join } from 'path'
import { inflateSync } from 'zlib'
import type { BlockInfo, BlockProp } from '@shared/api'

const CATALOG = 'Lib/site-packages/schematica/blocks/data/release_catalog.json.z'

interface RawState {
  name: string
  type: string
  num_values?: number
  values?: string[]
  default?: unknown
}
interface RawBlock {
  name: string
  displayName?: string
  defaultState?: number
  minStateId?: number
  states?: RawState[]
}
export interface Catalog {
  versions: Record<string, { registry: string }>
  registries: Record<string, number[]>
  definitions: RawBlock[]
}

/** The catalog of the Python at `python`: an installed runtime (python.exe beside Lib) or a venv (Scripts). */
export function catalogPath(python: string): string | null {
  const dir = dirname(python)
  return [join(dir, CATALOG), join(dir, '..', CATALOG)].find((p) => existsSync(p)) ?? null
}

export function readCatalog(path: string): Catalog {
  return JSON.parse(inflateSync(readFileSync(path)).toString('utf8'))
}

const valuesOf = (s: RawState): string[] =>
  s.type === 'bool'
    ? ['true', 'false'] // the order the game numbers them in
    : (s.values ?? Array.from({ length: s.num_values ?? 1 }, (_, i) => String(i)))

/** A block's default state: its own defaults, else the default state id read as a mixed-radix number over its
 *  properties, last property fastest (the engine's BlockRegistry.resolve does the same). */
function defaultsOf(b: RawBlock, props: BlockProp[]): Record<string, string> {
  const out: Record<string, string> = {}
  let offset = (b.defaultState ?? 0) - (b.minStateId ?? 0)
  for (const [i, p] of [...props.entries()].reverse()) {
    const own = b.states![i].default
    out[p.name] =
      own === undefined || own === null ? p.values[offset % p.values.length] : String(own)
    offset = Math.floor(offset / p.values.length)
  }
  // the engine keeps generated leaves from decaying
  if (b.name.endsWith('_leaves') && 'persistent' in out) out.persistent = 'true'
  return out
}

export function blocksOf(catalog: Catalog, version: string): BlockInfo[] | null {
  const entry = catalog.versions[version]
  if (!entry) return null
  return catalog.registries[entry.registry].map((i) => {
    const b = catalog.definitions[i]
    const props: BlockProp[] = (b.states ?? []).map((s) => ({
      name: s.name,
      type: s.type === 'bool' || s.type === 'int' ? s.type : 'enum',
      values: valuesOf(s)
    }))
    const id = b.name.includes(':') ? b.name : `minecraft:${b.name}`
    return { id, label: b.displayName ?? b.name, props, defaults: defaultsOf(b, props) }
  })
}

/** Agents get a list of the blocks newer than this: they know the older ones and rarely think of the rest. */
const WELL_KNOWN = '1.21.4'

const SHAPES =
  'stairs slab wall fence_gate fence trapdoor door pane button pressure_plate wall_hanging_sign hanging_sign wall_sign sign shelf'.split(
    ' '
  )
const AGES = ['exposed', 'weathered', 'oxidized']
// names that differ only in one of these words share a line
const FAMILIES: [string, string[]][] = [
  [
    '<dye>',
    'white light_gray gray black brown red orange yellow lime green cyan light_blue blue purple magenta pink'.split(
      ' '
    )
  ],
  [
    '<wood>',
    'oak spruce birch jungle acacia dark_oak mangrove cherry pale_oak bamboo crimson warped'.split(
      ' '
    )
  ],
  ['<age>', ['waxed', ...AGES, ...AGES.map((a) => `waxed_${a}`)]]
]

/** The blocks `version` has and WELL_KNOWN does not, as prompt text: '<dye>_concrete [stairs slab]' for new
 *  shapes of a block. Empty for versions that are not newer. */
export function newBlocks(catalog: Catalog, version: string): string {
  const namesOf = (v: string): Set<string> =>
    new Set(
      catalog.registries[catalog.versions[v]?.registry]?.map((i) => catalog.definitions[i].name)
    )
  const names = namesOf(version)
  const known = namesOf(WELL_KNOWN)
  const newer = version.localeCompare(WELL_KNOWN, 'en', { numeric: true }) > 0
  if (!newer || !names.size || !known.size) return ''

  const shapes = new Map<string, string[]>()
  for (const name of names) {
    if (known.has(name) || /^test_(instance_)?block$/.test(name)) continue // operator blocks
    const shape = SHAPES.find((s) => name.endsWith(`_${s}`))
    const stem = shape ? name.slice(0, -shape.length - 1) : name
    // planks first: bamboo is also a plant
    const full = shape && [`${stem}_planks`, stem, `${stem}s`].find((n) => names.has(n))
    const key = full || name
    shapes.set(key, [...(shapes.get(key) ?? []), ...(full ? [shape!] : [])])
  }
  const lines = new Map<string, string>()
  for (const [name, own] of shapes) {
    const list = SHAPES.filter((s) => own.includes(s)).join(' ')
    const shared = FAMILIES.flatMap(([label, members]) =>
      members
        .filter((m) => name.startsWith(`${m}_`))
        .map((m) => ({ label, members, rest: name.slice(m.length) }))
    ).find(({ members, rest }) => members.every((m) => shapes.get(m + rest)?.length === own.length))
    const key = shared ? shared.label + shared.rest : name
    lines.set(key, list ? `${key} [${list}]` : key)
  }
  const gone = [...known].filter((n) => !names.has(n))
  const text = [...lines.values()].sort().join(', ')
  const age = text.includes('<age>')
    ? '; <age> is waxed, exposed, weathered, oxidized, waxed_exposed, waxed_weathered or waxed_oxidized'
    : ''
  return (
    `Blocks Minecraft ${version} has and ${WELL_KNOWN} did not (in brackets: new shapes of that block${age}): ${text}.\n` +
    (gone.length ? `Names it no longer has: ${gone.join(', ')}.\n` : '')
  )
}

let lastNew = { key: '', text: '' }

/** newBlocks for the engine at `python`, read once per version; empty when it has no catalog. */
export function newBlocksText(python: string, version: string): string {
  const path = catalogPath(python)
  if (!path) return ''
  const key = `${path}|${version}`
  if (lastNew.key !== key) lastNew = { key, text: newBlocks(readCatalog(path), version) }
  return lastNew.text
}
