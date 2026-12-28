import * as THREE from 'three'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import { closestSun, dimensionTime, sunAt } from './celestial'
import { evaluate } from './expr'
import { drawBuffers, ShaderPack, type PackDimension } from './pack'
import { ShaderPipeline } from './pipeline'
import { macro, parseFile, preprocess } from './preprocess'
import { buildPackWorld, buildPackWorldAsync, lightLevel } from './world'
import { Mesher } from '../render/mesher'
import type { Schematic } from '../render/schematic'

const files = (all: Record<string, string>): Record<string, Uint8Array> =>
  Object.fromEntries(Object.entries(all).map(([k, v]) => [`shaders/${k}`, strToU8(v)]))

const pack = (
  all: Record<string, string>,
  dimension: PackDimension = 'overworld',
  options = ''
): ShaderPack => new ShaderPack({ files: files(all), options }, dimension)

const squash = (s: string): string => s.replace(/\s+/g, '')

const VSH = `#version 120
varying vec2 uv;
void main() { gl_Position = ftransform(); uv = gl_MultiTexCoord0.xy; }`

describe('shader pack sources', () => {
  it('follows includes, nested conditions and function macros', () => {
    const sources: Record<string, string> = {
      'main.fsh': `#include "/lib/a.glsl"
#if defined FANCY && LEVEL >= 2 // comment
A TWICE(3)
#elif LEVEL == 1
B
#else
C
#endif`,
      'lib/a.glsl': '#define FANCY\n#define TWICE(x) (x * 2)\n/* DRAWBUFFERS:03 */'
    }
    const run = (level: string): ReturnType<typeof preprocess> =>
      preprocess(
        'main.fsh',
        (p) => (p in sources ? parseFile(sources[p], new Map()) : null),
        new Map([macro('LEVEL', level)])
      )
    expect(run('2').tokens.join(' ')).toBe('A ( 3 * 2 )')
    expect(run('1').tokens.join(' ')).toBe('B')
    expect(run('0').tokens.join(' ')).toBe('C')
    expect(drawBuffers(run('0').directives)).toEqual([0, 3])
  })

  it('writes the saved options into the pack', () => {
    const options = new Map([
      ['BLOOM', 'false'],
      ['RAYS', 'true'],
      ['QUALITY', '3'],
      ['shadowMapResolution', '4096']
    ])
    const source = `#define BLOOM
//#define RAYS
#define QUALITY 1 // [1 2 3]
const int shadowMapResolution = 2048; // [2048 4096]
#ifdef BLOOM
bloom
#endif
#ifdef RAYS
rays QUALITY
#endif`
    const out = preprocess('f', () => parseFile(source, options), new Map())
    expect(out.tokens.join(' ')).toBe('const int shadowMapResolution = 4096 ; rays 3')
  })

  it('evaluates the expressions of shaders.properties', () => {
    const scope = (name: string): number | number[] | undefined =>
      ({ worldTime: 6000, cameraPosition: [1, 2, 3] })[name]
    expect(evaluate('1 + 2 * 3 == 7 && !unknown', scope)).toBe(1)
    expect(evaluate('if(worldTime > 12000, 1, cameraPosition.y)', scope)).toBe(2)
    expect(evaluate('clamp(-5, 0, 1) - 0.5', scope)).toBe(-0.5)
  })
})

describe('shader pack programs', () => {
  it('translates desktop GLSL to WebGL', () => {
    const p = pack({
      'final.vsh': VSH,
      'final.fsh': `#version 120
uniform sampler2D colortex0;
varying vec2 uv;
/* DRAWBUFFERS:0 */
void main() { float half = 1; gl_FragData[0] = texture2D(colortex0, uv) * half; }`
    }).program(['final'])!
    expect(p.fragment.startsWith('#version 300 es')).toBe(true)
    expect(p.fragment).toContain('layout(location = 0) out')
    expect(p.fragment).not.toMatch(/texture2D|varying|gl_FragData/)
    // WebGL has no implicit int to float
    expect(squash(p.fragment)).toMatch(/floatXhalf=(1\.0|float\(1\))/)
    expect(squash(p.vertex)).toContain('outvec2Xuv')
  })

  it('reports a program it cannot translate instead of failing the pack', () => {
    const p = pack({ 'final.fsh': 'void main() { float a = ; ' })
    expect(p.program(['final'])).toBeNull()
    expect(p.problems.map((x) => x.program)).toEqual(['final'])
  })

  it('takes the programs of a dimension only from its own folder, when it has one', () => {
    const fsh = 'void main() { gl_FragColor = vec4(1.0); }'
    const all = { 'final.fsh': fsh, 'composite.fsh': fsh, 'world-1/final.fsh': fsh }
    expect(pack(all, 'nether').has('final')).toBe(true)
    expect(pack(all, 'nether').has('composite')).toBe(false)
    expect(pack(all, 'end').has('composite')).toBe(true)
  })

  it('reads block ids and switched-off programs under the chosen options', () => {
    const all = {
      'final.fsh': '#define GLOW\nvoid main() { gl_FragColor = vec4(1.0); }',
      'block.properties':
        'block.10=stone minecraft:oak_log:axis=y\n#ifdef GLOW\nblock.20=lantern\n#endif',
      'shaders.properties': 'program.final.enabled=GLOW'
    }
    const ids = pack(all).blockIds()
    expect(ids('stone', {})).toBe(10)
    expect(ids('oak_log', { axis: 'y' })).toBe(10)
    expect(ids('oak_log', { axis: 'x' })).toBe(-1)
    expect(ids('lantern', {})).toBe(20)
    expect(pack(all).program(['final'])).not.toBeNull()

    const off = pack(all, 'overworld', 'GLOW=false')
    expect(off.blockIds()('lantern', {})).toBe(-1)
    expect(off.program(['final'])).toBeNull()
  })

  it('opens a zip with the pack inside another folder, and refuses other zips', () => {
    const zip = zipSync({ 'My Pack/shaders/final.fsh': strToU8('void main() {}') })
    expect(new ShaderPack({ zip, options: '' }, 'overworld').has('final')).toBe(true)
    const other = zipSync({ 'readme.txt': strToU8('hi') })
    expect(() => new ShaderPack({ zip: other, options: '' }, 'overworld')).toThrow(
      'not a shader pack'
    )
  })
})

describe('shader pack world', () => {
  it('finds the time of day and turn that bring the sun where it is wanted', () => {
    const wanted = new THREE.Vector3(0.6, 0.5, 0.62).normalize()
    const { time, turn } = closestSun(wanted, -40)
    const back = sunAt(time, -40).applyAxisAngle(
      THREE.Object3D.DEFAULT_UP,
      -turn * THREE.MathUtils.degToRad(90)
    )
    expect(back.angleTo(wanted)).toBeLessThan(THREE.MathUtils.degToRad(40))
    expect(back.y).toBeCloseTo(wanted.y, 0)
    expect(sunAt(dimensionTime('nether', time), 0).y).toBeLessThan(0)
    expect(sunAt(dimensionTime('end', time), 0).y).toBeGreaterThan(0.9)
  })

  it('knows which blocks give off light', () => {
    expect(lightLevel('minecraft:lantern[hanging=true]')).toBeGreaterThan(10)
    expect(lightLevel('minecraft:stone')).toBe(0)
  })

  it('builds identical pack world geometry asynchronously and cancels cleanly when stale', async () => {
    const schematic: Schematic = {
      min: [0, 0, 0],
      size: [2, 2, 2],
      palette: ['minecraft:air', 'minecraft:stone', 'minecraft:lantern'],
      data: new Uint16Array([1, 2, 0, 0, 0, 0, 0, 0])
    }
    const group = new THREE.Group()
    const materials = [0, 1, 2, 3].map(() => new THREE.MeshLambertMaterial())
    const mesher = new Mesher(schematic, null, null)
    await mesher.build(group, materials)
    const meshes: THREE.Mesh[] = []
    group.traverse((o) => o instanceof THREE.Mesh && meshes.push(o))

    const opts = {
      meshes,
      schematic,
      resources: null,
      colors: null,
      blockId: () => 1,
      clipY: null,
      separateAo: false,
      aoLevel: 1
    }
    const sync = buildPackWorld(opts)
    const asyncRes = await buildPackWorldAsync(opts)
    expect(asyncRes).not.toBeNull()
    expect(asyncRes!.opaque).toBe(sync.opaque)
    expect(new Uint8Array(asyncRes!.vertices)).toEqual(new Uint8Array(sync.vertices))

    const aborted = await buildPackWorldAsync(opts, () => true)
    expect(aborted).toBeNull()

    materials.forEach((m) => m.dispose())
  })

  it('aborts ShaderPipeline.warm and render cleanly on WebGL context loss or fence timeout', async () => {
    let lost = false
    const deleteSync = vi.fn()
    const gl = {
      SYNC_GPU_COMMANDS_COMPLETE: 1,
      SYNC_STATUS: 2,
      UNSIGNALED: 3,
      isContextLost: () => lost,
      fenceSync: () => ({}),
      flush: vi.fn(),
      getSyncParameter: () => 3, // stays UNSIGNALED
      deleteSync
    }
    const makePipeline = (): ShaderPipeline => {
      const p = Object.create(ShaderPipeline.prototype) as ShaderPipeline & Record<string, unknown>
      Object.assign(p, {
        gl,
        build: {},
        geometry: new Map(),
        fullscreen: { prepare: [], deferred: [], composite: [] },
        still: 0,
        release: vi.fn(),
        restart: vi.fn(),
        draw: function* () {
          yield
        }
      })
      return p
    }

    // Context lost before/during warm rejects instead of activating a dead pipeline
    const p1 = makePipeline()
    lost = true
    await expect(p1.warm({} as never, () => false)).rejects.toThrow(/graphics card/i)
    expect(p1.render({} as never)).toBe(false)

    // Stalled GPU fence times out cleanly instead of hanging indefinitely
    lost = false
    const p2 = makePipeline()
    await expect(p2.warm({} as never, () => false, undefined, 15)).rejects.toThrow(/graphics card/i)
    expect(deleteSync).toHaveBeenCalled()
  })
})
