// Kept free of app-specific imports so `npm run build:renderer-lib` can bundle lib/render/ standalone.
import * as THREE from 'three'

const K = Math.PI

export function disposeObject(
  root: THREE.Object3D,
  { materials = true, remove = false }: { materials?: boolean; remove?: boolean } = {}
): void {
  const disposeMat = (m: THREE.Material): void => {
    const map = (m as { map?: THREE.Texture | null }).map
    if (map) map.dispose()
    m.dispose()
  }
  root.traverse((o) => {
    if (o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.Points) {
      if (o.geometry.userData?.sharedIndex) o.geometry.setIndex(null)
      o.geometry.dispose()
      if (materials) {
        if (Array.isArray(o.material)) o.material.forEach(disposeMat)
        else disposeMat(o.material)
      }
    } else if (o instanceof THREE.Sprite && materials) {
      disposeMat(o.material)
    }
  })
  if (remove) root.removeFromParent()
}

const centroidMapUv = (chunk: string): string =>
  chunk.replace('varying vec2 vMapUv', 'centroid varying vec2 vMapUv')

/** Keep MSAA edge pixels inside their own atlas tile: at the pixel center, which can lie outside the
 *  triangle, they pick up the neighbor tile's color and draw a colored seam between blocks. */
export function preventAtlasSeams(mat: THREE.Material): void {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <uv_pars_vertex>',
      centroidMapUv(THREE.ShaderChunk.uv_pars_vertex)
    )
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <uv_pars_fragment>',
      centroidMapUv(THREE.ShaderChunk.uv_pars_fragment)
    )
  }
  mat.customProgramCacheKey = () => 'centroid-map-uv'
}

/** Dispose every Light in `group` (freeing GPU shadow maps) and empty the group. */
export function clearLights(group: THREE.Group): void {
  for (const l of group.children) if (l instanceof THREE.Light) l.dispose()
  group.clear()
}

/** Per-face Minecraft shading: ambient base + one directional light per axis side. */
export function buildGameLights(
  center?: THREE.Vector3,
  opts?: { ambient?: number; top?: number; ns?: number; ew?: number; staticMatrix?: boolean }
): THREE.Light[] {
  const ambient = opts?.ambient ?? 0.5
  const top = opts?.top ?? 0.5
  const ns = opts?.ns ?? 0.3
  const ew = opts?.ew ?? 0.1
  const cx = center?.x ?? 0
  const cy = center?.y ?? 0
  const cz = center?.z ?? 0
  const dirs: readonly [number, number, number, number][] = [
    [top, 0, 1, 0],
    [ns, 0, 0, 1],
    [ns, 0, 0, -1],
    [ew, 1, 0, 0],
    [ew, -1, 0, 0]
  ]
  const lights: THREE.Light[] = [
    new THREE.AmbientLight(0xffffff, ambient * K),
    ...dirs.map(([intensity, x, y, z]) => {
      const l = new THREE.DirectionalLight(0xffffff, intensity * K)
      l.position.set(cx + x, cy + y, cz + z)
      if (center) l.target.position.copy(center)
      return l
    })
  ]
  if (opts?.staticMatrix) {
    for (const l of lights) {
      l.matrixAutoUpdate = false
      l.updateMatrix()
    }
  }
  return lights
}

export function pointerToNdc(
  el: HTMLElement,
  clientX: number,
  clientY: number,
  target = new THREE.Vector2()
): THREE.Vector2 | null {
  const rect = el.getBoundingClientRect()
  if (!rect.width || !rect.height) return null
  return target.set(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1
  )
}

/** Direction from a target to a camera at pitch/yaw degrees (yaw 0 = +z, 90 = +x). */
export function viewDir(angles: { pitch: number; yaw: number }): THREE.Vector3 {
  const p = THREE.MathUtils.degToRad(Math.min(angles.pitch, 89.95))
  const y = THREE.MathUtils.degToRad(angles.yaw)
  return new THREE.Vector3(Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p))
}

/** Unit sun direction vector from compass azimuth (0 = north, 90 = east) and elevation degrees. */
export function sunDirection(azimuthDeg: number, elevationDeg: number): THREE.Vector3 {
  const az = THREE.MathUtils.degToRad(azimuthDeg)
  const el = THREE.MathUtils.degToRad(elevationDeg)
  return new THREE.Vector3(
    Math.sin(az) * Math.cos(el),
    Math.sin(el),
    -Math.cos(az) * Math.cos(el)
  ).normalize()
}

/** Horizontal Y-cutaway clipping plane sitting a hair above integer cell `clipY`, or empty when unclipped. */
export function clipPlane(clipY: number | null): THREE.Plane[] {
  return clipY !== null ? [new THREE.Plane(new THREE.Vector3(0, -1, 0), clipY + 0.501)] : []
}
