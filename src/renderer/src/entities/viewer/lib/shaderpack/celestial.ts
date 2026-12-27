// The game's sun: where it stands at a time of day, and which time puts it nearest to where the studio wants it.
import * as THREE from 'three'
import type { PackDimension } from './pack'

const DEG = Math.PI / 180

/** The game's celestial angle at `time` ticks: 0 at noon, 0.5 at midnight. */
export function celestialAngle(time: number): number {
  const d = (((time / 24000 - 0.25) % 1) + 1) % 1
  const eased = 0.5 - Math.cos(d * Math.PI) / 2
  return d + (eased - d) / 3
}

/** The sun stands still in the Nether (midnight) and the End (noon). */
export const dimensionTime = (dimension: PackDimension, time: number): number =>
  dimension === 'overworld' ? time : dimension === 'nether' ? 18000 : 6000

/** Unit direction to the sun; `tilt` is the pack's sunPathRotation in degrees. */
export function sunAt(time: number, tilt: number): THREE.Vector3 {
  const a = celestialAngle(time) * 2 * Math.PI
  return new THREE.Vector3(
    -Math.sin(a),
    Math.cos(a) * Math.cos(tilt * DEG),
    -Math.sin(tilt * DEG) * Math.cos(a)
  )
}

/** The game's sun keeps to one path, so the build turns in quarter turns under it. Returns the time of day and
 *  the turn (0-3, counterclockwise from above) that bring the sun closest to `wanted`. */
export function closestSun(wanted: THREE.Vector3, tilt: number): { time: number; turn: number } {
  let best = { time: 6000, turn: 0 }
  let score = -Infinity
  for (let time = 0; time < 24000; time += 50) {
    const sun = sunAt(time, tilt)
    // elevation decides day or night, so it counts more than the compass direction
    const height = -((sun.y - wanted.y) ** 2) * 6
    for (let turn = 0; turn < 4; turn++) {
      const near = sun.dot(
        wanted.clone().applyAxisAngle(THREE.Object3D.DEFAULT_UP, turn * 90 * DEG)
      )
      if (near + height > score + 1e-9) {
        score = near + height
        best = { time, turn }
      }
    }
  }
  return best
}

export function shadowModelView(time: number, tilt: number): THREE.Matrix4 {
  const sunAngle = (celestialAngle(time) + 0.25) % 1
  const shadowAngle = sunAngle <= 0.5 ? sunAngle : sunAngle - 0.5
  const sky = shadowAngle < 0.25 ? shadowAngle + 0.75 : shadowAngle - 0.25
  return new THREE.Matrix4()
    .makeTranslation(0, 0, -100)
    .multiply(new THREE.Matrix4().makeRotationX(90 * DEG))
    .multiply(new THREE.Matrix4().makeRotationZ(-sky * 360 * DEG))
    .multiply(new THREE.Matrix4().makeRotationX(tilt * DEG))
}
