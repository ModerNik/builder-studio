import * as THREE from 'three'
import { BUCKETS, Mesher, disposeChunkGeometry } from '@/entities/viewer/lib/render/mesher'
import {
  CUTOUT,
  OPAQUE,
  loadResources,
  type Resources
} from '@/entities/viewer/lib/render/resources'

/** The texture pack's zip once, and block states to draw, in any order. */
export type IconRequest = ArrayBuffer | string
/** Drawn icons as PNG data URLs; '' for a block that draws nothing. */
export type IconBatch = [state: string, url: string][]

const SIZE = 64
const STRIDE = 11 // the mesher's vertex layout: position, normal, uv, color
const BATCH_MS = 16 // about a frame's worth of icons per message
// the game shades faces by direction: top, bottom, north and south, east and west
const shade = (ny: number, nz: number): number =>
  ny > 0.5 ? 1 : ny < -0.5 ? 0.5 : Math.abs(nz) > 0.5 ? 0.8 : 0.6

const scene = new THREE.Scene()
// the game's inventory angle: 30° down, from the south-east, so south shows left and east right
const camera = new THREE.OrthographicCamera(-0.85, 0.85, 0.85, -0.85, 0.1, 10)
camera.position.set(Math.SQRT1_2 * Math.cos(Math.PI / 6), 0.5, Math.SQRT1_2 * Math.cos(Math.PI / 6))
camera.position.multiplyScalar(4)
camera.lookAt(0, 0, 0)

function painter(res: Resources): (state: string) => Promise<string> {
  const canvas = new OffscreenCanvas(SIZE, SIZE)
  const gl = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true })
  gl.outputColorSpace = THREE.LinearSRGBColorSpace // the viewer's look: raw texels times the shade
  gl.setClearColor(0x000000, 0)
  const materials = BUCKETS.map(
    (k) =>
      new THREE.MeshBasicMaterial({
        map: res.texture,
        vertexColors: true,
        alphaTest: k === CUTOUT ? 0.5 : k === OPAQUE ? 0 : 0.01,
        transparent: k !== OPAQUE && k !== CUTOUT
      })
  )
  return async (state) => {
    const group = new THREE.Group()
    new Mesher(
      {
        min: [0, 0, 0],
        size: [1, 1, 1],
        palette: ['minecraft:air', state],
        data: Uint16Array.of(1)
      },
      res,
      null
    ).rebuild(group, materials, [[0, 0, 0]])
    if (!group.children.length) return '' // nothing to draw (air, light, barrier)
    for (const m of group.children as THREE.Mesh[]) {
      const d = (m.geometry.getAttribute('color') as THREE.InterleavedBufferAttribute).data
        .array as Float32Array
      for (let i = 0; i < d.length; i += STRIDE) {
        const k = shade(d[i + 4], d[i + 5])
        d[i + 8] *= k
        d[i + 9] *= k
        d[i + 10] *= k
      }
    }
    scene.add(group)
    gl.render(scene, camera)
    scene.remove(group)
    for (const m of group.children as THREE.Mesh[]) disposeChunkGeometry(m.geometry)
    // called in the same task as the render, so the drawing buffer needs no preserving
    return new FileReaderSync().readAsDataURL(await canvas.convertToBlob())
  }
}

// the web tsconfig has the DOM types, not the worker ones
declare const FileReaderSync: new () => { readAsDataURL(blob: Blob): string }

const post = self.postMessage as (batch: IconBatch) => void
const queue = new Set<string>()
let paint: ReturnType<typeof painter> | null = null
let running = false

async function run(): Promise<void> {
  if (running || !paint) return
  running = true
  let batch: IconBatch = []
  let sent = performance.now()
  for (const state of queue) {
    queue.delete(state)
    let url = ''
    try {
      url = await paint(state)
    } catch (e) {
      console.warn(`block icon: ${state}`, e)
    }
    batch.push([state, url])
    if (queue.size && performance.now() - sent < BATCH_MS) continue
    post(batch)
    batch = []
    sent = performance.now()
  }
  running = false
}

self.onmessage = async ({ data }: MessageEvent<IconRequest>) => {
  try {
    if (typeof data === 'string') queue.add(data)
    else paint = painter(await loadResources(data))
    await run()
  } catch (e) {
    reportError(e) // reaches the page's `worker.onerror`, which a rejected promise doesn't
  }
}
