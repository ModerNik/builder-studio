import * as THREE from 'three'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FreeCamera } from './free-camera'
import { CameraManager } from './render/renderer'

let frame: ((now: number) => void) | null = null
const tick = (ms: number): void => {
  const run = frame!
  frame = null
  run(performance.now() + ms)
}
const view = (): HTMLElement =>
  Object.assign(new EventTarget(), {
    style: {},
    clientWidth: 800,
    clientHeight: 600,
    ownerDocument: new EventTarget(),
    getRootNode: () => new EventTarget(),
    focus: () => {}
  }) as unknown as HTMLElement
const send = (el: HTMLElement, type: string, init: object): Event => {
  const e = Object.assign(new Event(type, { cancelable: true }), init)
  el.dispatchEvent(e)
  return e
}

let el: HTMLElement
let cameras: CameraManager
let fly: FreeCamera
const speeds: number[] = []
const position = (): THREE.Vector3 => cameras.active.position.clone()
const direction = (): THREE.Vector3 => cameras.active.getWorldDirection(new THREE.Vector3())

beforeEach(() => {
  frame = null
  speeds.length = 0
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('requestAnimationFrame', (run: typeof frame) => ((frame = run), 1))
  vi.stubGlobal('cancelAnimationFrame', () => (frame = null))
  el = view()
  cameras = new CameraManager(el)
  cameras.setBounds(new THREE.Box3(new THREE.Vector3(-20, 0, -20), new THREE.Vector3(20, 20, 20)))
  cameras.lookAt(new THREE.Vector3(0, 10, 100), new THREE.Vector3(0, 10, 0)) // looks north
  fly = new FreeCamera(cameras, el, (speed) => speeds.push(speed))
})
afterEach(() => {
  fly.dispose()
  cameras.dispose()
  vi.unstubAllGlobals()
})

test('a held key flies where the camera looks until it is released', () => {
  expect(send(el, 'keydown', { code: 'KeyW' }).defaultPrevented).toBe(true)
  tick(20)
  expect(position().z).toBeLessThan(100)
  expect(position().y).toBeCloseTo(10)
  expect(direction().z).toBeCloseTo(-1)
  send(el, 'keyup', { code: 'KeyW' })
  const stopped = position()
  tick(20)
  expect(position()).toEqual(stopped)
  expect(frame).toBeNull()
})

test('D goes right, Space up and Shift down; losing focus stops', () => {
  for (const [code, axis, sign] of [
    ['KeyD', 'x', 1],
    ['Space', 'y', 1],
    ['ShiftLeft', 'y', -1]
  ] as const) {
    const before = position()
    send(el, 'keydown', { code })
    tick(20)
    expect(Math.sign(position().sub(before)[axis])).toBe(sign)
    send(el, 'blur', {})
    tick(20)
    expect(frame).toBeNull()
  }
})

test('leaves shortcuts with a modifier and other keys to the app', () => {
  expect(send(el, 'keydown', { code: 'KeyS', ctrlKey: true }).defaultPrevented).toBe(false)
  expect(send(el, 'keydown', { code: 'KeyB' }).defaultPrevented).toBe(false)
  expect(frame).toBeNull()
})

test('a right-drag looks around on the spot; a left-drag and a paused view do not', () => {
  const at = position()
  const drag = (button: number, buttons: number): void => {
    send(el, 'pointerdown', { button, pointerId: 1, clientX: 0, clientY: 0 })
    send(el, 'pointermove', { buttons, pointerId: 1, clientX: 60, clientY: 30 })
  }
  // orbit controls listen on the same element here, and this test is not about them
  cameras.controls.disconnect()
  drag(0, 1)
  cameras.controls.enabled = false
  drag(2, 2)
  expect(direction().z).toBeCloseTo(-1)
  cameras.controls.enabled = true
  drag(2, 2)
  expect(direction().x).toBeGreaterThan(0.1) // right
  expect(direction().y).toBeLessThan(-0.1) // down
  expect(position().distanceTo(at)).toBeLessThan(1e-6)
})

test('the wheel changes the speed within limits', () => {
  send(el, 'wheel', { deltaY: -100 })
  send(el, 'wheel', { deltaY: 100000 })
  expect(speeds[0]).toBeGreaterThan(cameras.radius / 2)
  expect(speeds[1]).toBeCloseTo(cameras.radius / 20)
})

test('the target stays ahead: at the build from outside, close by from inside', () => {
  cameras.fly(new THREE.Vector3())
  expect(cameras.target.z).toBeCloseTo(0)
  cameras.fly(new THREE.Vector3(0, 0, -95))
  expect(position().distanceTo(cameras.target)).toBeCloseTo(8)
  expect(cameras.perspective.near).toBeCloseTo(0.05)
})

test('dispose gives the orbit controls their buttons and zoom back', () => {
  expect(cameras.controls.mouseButtons.RIGHT).toBeNull()
  fly.dispose()
  expect(cameras.controls.mouseButtons.RIGHT).toBe(THREE.MOUSE.PAN)
  expect(cameras.controls.mouseButtons.MIDDLE).toBe(THREE.MOUSE.ROTATE)
  expect(cameras.controls.enableZoom).toBe(true)
  expect(send(el, 'keydown', { code: 'KeyW' }).defaultPrevented).toBe(false)
})
