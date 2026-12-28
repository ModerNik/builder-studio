import * as THREE from 'three'
import { isEditableTarget } from '@/shared/lib/keys'
import type { CameraManager } from './render/renderer'

export const FREE_CAMERA_HINT =
  'WASD to fly, Space and Shift for up and down, right-drag to look, wheel for speed'

export const flightSpeed = (speed: number): string =>
  `Flight speed: ${speed < 10 ? speed.toFixed(1) : Math.round(speed)} blocks/s`

/** Right, up and forward for each key, by position on the keyboard so every layout flies the same. */
const MOVES: Record<string, readonly [number, number, number]> = {
  KeyW: [0, 0, 1],
  KeyS: [0, 0, -1],
  KeyD: [1, 0, 0],
  KeyA: [-1, 0, 0],
  Space: [0, 1, 0],
  ShiftLeft: [0, -1, 0],
  ShiftRight: [0, -1, 0]
}
const LOOK_BUTTONS = 2 | 4 // `buttons` bits of the right and the middle button
const UP = new THREE.Vector3(0, 1, 0)

/** Flies a viewer's camera from the keyboard and mouse until disposed, which gives the orbit controls back, aimed at the block ahead. */
export class FreeCamera {
  private readonly held = new Set<string>()
  private readonly abort = new AbortController()
  private readonly orbit: CameraManager['controls']['mouseButtons']
  private rate = 1
  private last = 0
  private raf = 0
  private look: { x: number; y: number } | null = null

  constructor(
    private readonly cameras: CameraManager,
    private readonly el: HTMLElement,
    private readonly onSpeed: (blocksPerSecond: number) => void
  ) {
    const { controls } = cameras
    this.orbit = { ...controls.mouseButtons }
    controls.mouseButtons.MIDDLE = controls.mouseButtons.RIGHT = null
    controls.enableZoom = false
    const { signal } = this.abort
    el.addEventListener('keydown', this.onKeyDown, { signal })
    el.addEventListener('keyup', (e) => this.held.delete(e.code), { signal })
    el.addEventListener('blur', () => this.held.clear(), { signal })
    el.addEventListener('pointerdown', this.onPointerDown, { signal })
    el.addEventListener('pointermove', this.onPointerMove, { signal })
    el.addEventListener('wheel', this.onWheel, { signal, passive: false })
    if (!isEditableTarget(document.activeElement)) el.focus({ preventScroll: true })
  }

  /** Blocks per second: a bigger build starts faster. */
  private get speed(): number {
    return THREE.MathUtils.clamp(this.cameras.radius / 2, 6, 60) * this.rate
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey || !(e.code in MOVES)) return
    e.preventDefault() // the app's shortcuts skip it: S is also the Select tool
    this.held.add(e.code)
    if (this.raf) return
    this.last = performance.now()
    this.raf = requestAnimationFrame(this.tick)
  }

  private tick = (now: number): void => {
    this.raf = 0
    if (!this.held.size) return
    const step = this.speed * THREE.MathUtils.clamp((now - this.last) / 1000, 0, 0.05)
    this.last = now
    const forward = this.cameras.active.getWorldDirection(new THREE.Vector3())
    const right = new THREE.Vector3().crossVectors(forward, UP).normalize()
    const move = new THREE.Vector3()
    for (const code of this.held) {
      const [x, y, z] = MOVES[code]
      move.addScaledVector(right, x).addScaledVector(UP, y).addScaledVector(forward, z)
    }
    this.cameras.fly(move.normalize().multiplyScalar(step))
    this.raf = requestAnimationFrame(this.tick)
  }

  private onPointerDown = (e: PointerEvent): void => {
    this.el.focus({ preventScroll: true })
    // disabled orbit controls mean another drag (a stroke, a handle) has the pointer
    const looks = e.pointerType !== 'touch' && e.button !== 0 && this.cameras.controls.enabled
    this.look = looks ? { x: e.clientX, y: e.clientY } : null
    if (!looks && this.cameras.controls.enabled) this.cameras.aim() // a left-drag or a touch orbits
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.look) return
    if (!(e.buttons & LOOK_BUTTONS)) return void (this.look = null)
    const turn = Math.PI / this.el.clientHeight // dragging across the view's height turns half a circle
    const [dx, dy] = [e.clientX - this.look.x, e.clientY - this.look.y]
    this.look = { x: e.clientX, y: e.clientY }
    this.cameras.fly(new THREE.Vector3(), dx * turn, -dy * turn)
  }

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault()
    const delta = e.deltaY || e.deltaX // Shift, held to fly down, turns the wheel sideways
    this.rate = THREE.MathUtils.clamp(this.rate * Math.exp(-delta / 1000), 0.1, 10)
    this.onSpeed(this.speed)
  }

  dispose(): void {
    this.abort.abort()
    cancelAnimationFrame(this.raf)
    const { controls } = this.cameras
    Object.assign(controls.mouseButtons, this.orbit)
    controls.enableZoom = true
    this.cameras.aim()
  }
}
