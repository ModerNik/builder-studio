// The uniforms Iris gives a shader pack, for a still of the build: a clear sky, no player effects, time stopped.
import * as THREE from 'three'
import { evaluate, type ExprValue } from './expr'
import { constant, type ShaderPack } from './pack'
import { celestialAngle, dimensionTime, shadowModelView, sunAt } from './celestial'

/** What a frame shows, in the viewer's coordinates. */
export interface PackView {
  camera: THREE.PerspectiveCamera
  /** Bounds of the build. */
  center: THREE.Vector3
  radius: number
  /** Bottom face of the lowest layer. */
  minY: number
  /** Game time and quarter turns, from `closestSun`. */
  time: number
  turn: number
  width: number
  height: number
}

export interface Frame {
  values: Map<string, ExprValue>
  turn: THREE.Matrix3
  /** Moves turned viewer coordinates to camera-relative ones. */
  offset: THREE.Vector3
  modelView: THREE.Matrix4
  projection: THREE.Matrix4
  shadowModelView: THREE.Matrix4
  shadowProjection: THREE.Matrix4
  fogColor: readonly number[]
  skyColor: readonly number[]
  fogStart: number
  fogEnd: number
  day: number
}

/** World height the lowest layer of the build stands at: sea level, where packs expect the ground. */
const GROUND = 64
const LARGEST_RADIUS = 28

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export function buildFrame(
  pack: ShaderPack,
  view: PackView,
  opts: { frame: number; previous: Frame | null; atlas: readonly number[] }
): Frame {
  const { camera, width, height } = view
  const { dimension } = pack
  const time = dimensionTime(dimension, view.time)
  const overworld = dimension === 'overworld'
  const tilt = pack.number('sunPathRotation', 0)
  const turn = new THREE.Matrix4().makeRotationY((view.turn * Math.PI) / 2)
  // whole numbers, so blocks stay on the game's grid
  turn.elements.forEach((v, i) => (turn.elements[i] = Math.round(v)))
  // fog, clouds and shadows are tuned for what a player sees around them: a larger build is shown as a model
  const scale = Math.min(1, LARGEST_RADIUS / view.radius)
  const radius = view.radius * scale
  const world = new THREE.Vector3(0.5, GROUND - view.minY * scale, 0.5)
  const eye = camera.position.clone().applyMatrix4(turn).multiplyScalar(scale)
  const cameraPosition = eye.clone().add(world)

  camera.updateMatrixWorld()
  const modelView = new THREE.Matrix4()
    .extractRotation(camera.matrixWorldInverse)
    .multiply(turn.clone().transpose())
  const distance = camera.position.distanceTo(view.center) * scale
  const near = Math.min(2, Math.max(0.05, (distance - radius) * 0.05))
  const far = Math.max(256, (distance + radius) * 1.6)
  const projection = projectionMatrix(camera, width / height, near, far * 4)

  // shadows are centered on the build, so moving the camera leaves the shadow map as it is
  const half = pack.number('shadowDistance', 160)
  const reach = Math.max(100, radius + 16)
  const toBuild = view.center.clone().applyMatrix4(turn).multiplyScalar(scale).sub(eye)
  const shadowView = shadowModelView(time, tilt)
  shadowView.elements[14] = -reach
  shadowView.multiply(new THREE.Matrix4().makeTranslation(-toBuild.x, -toBuild.y, -toBuild.z))
  const depth = Math.max(256, reach * 2)
  const shadowProjection = new THREE.Matrix4().makeOrthographic(
    -half,
    half,
    half,
    -half,
    0.05,
    depth
  )

  const angle = celestialAngle(time)
  const sun = sunAt(time, tilt)
  const day = overworld ? Math.min(1, Math.max(0, Math.cos(angle * 2 * Math.PI) * 2 + 0.5)) : 0
  const sunAngle = (angle + 0.25) % 1
  const inView = (v: THREE.Vector3): number[] =>
    v.clone().multiplyScalar(100).transformDirection(modelView).multiplyScalar(100).toArray()
  const glow = overworld ? smooth(0.35, 0, Math.abs(sun.y)) : 0
  const fogColor = {
    overworld: [
      0.75 * (day * 0.94 + 0.06) + glow * 0.12,
      0.85 * (day * 0.94 + 0.06),
      1.0 * (day * 0.91 + 0.09) - glow * 0.12
    ],
    nether: [0.2, 0.03, 0.03],
    end: [0.094, 0.075, 0.094]
  }[dimension]
  const skyColor = overworld ? [0.47 * day, 0.65 * day, day] : [0, 0, 0]
  const block = cameraPosition.clone().floor()
  const biome = { overworld: 'PLAINS', nether: 'NETHER_WASTES', end: 'THE_END' }[dimension]
  const category = { overworld: 'PLAINS', nether: 'NETHER', end: 'THE_END' }[dimension]
  const skyLight = overworld ? 240 : 0
  const before = opts.previous?.values
  const matrix = (m: THREE.Matrix4): number[] => [...m.elements]
  const inverse = (m: THREE.Matrix4): number[] => [...m.clone().invert().elements]
  const position = cameraPosition.toArray()

  const values = new Map<string, ExprValue>(
    Object.entries({
      gbufferModelView: matrix(modelView),
      gbufferModelViewInverse: inverse(modelView),
      gbufferProjection: matrix(projection),
      gbufferProjectionInverse: inverse(projection),
      gbufferPreviousModelView: before?.get('gbufferModelView') ?? matrix(modelView),
      gbufferPreviousProjection: before?.get('gbufferProjection') ?? matrix(projection),
      shadowModelView: matrix(shadowView),
      shadowModelViewInverse: inverse(shadowView),
      shadowProjection: matrix(shadowProjection),
      shadowProjectionInverse: inverse(shadowProjection),
      cameraPosition: position,
      previousCameraPosition: before?.get('cameraPosition') ?? position,
      cameraPositionInt: block.toArray(),
      previousCameraPositionInt: before?.get('cameraPositionInt') ?? block.toArray(),
      cameraPositionFract: cameraPosition.clone().sub(block).toArray(),
      previousCameraPositionFract:
        before?.get('cameraPositionFract') ?? cameraPosition.clone().sub(block).toArray(),
      eyePosition: position,
      eyeAltitude: position[1],
      relativeEyePosition: [0, 0, 0],
      sunPosition: inView(sun),
      moonPosition: inView(sun.clone().negate()),
      shadowLightPosition: inView(sunAngle <= 0.5 ? sun : sun.clone().negate()),
      upPosition: inView(new THREE.Vector3(0, 1, 0)),
      sunAngle,
      shadowAngle: sunAngle <= 0.5 ? sunAngle : sunAngle - 0.5,
      skyAngle: angle,
      worldTime: time,
      worldDay: 4,
      moonPhase: 0,
      viewWidth: width,
      viewHeight: height,
      aspectRatio: width / height,
      near,
      far,
      dhNearPlane: near,
      dhFarPlane: far,
      dhRenderDistance: far,
      frameCounter: opts.frame,
      // frozen: waves and clouds must stand still while frames are averaged
      frameTimeCounter: 120,
      // long steps, so exposure that adapts over time settles in a few frames
      frameTime: 0.1,
      fogColor,
      skyColor,
      fogMode: 9729,
      fogShape: 1,
      fogStart: far * 0.75,
      fogEnd: far,
      eyeBrightness: [0, skyLight],
      eyeBrightnessSmooth: [0, skyLight],
      screenBrightness: 0.5,
      ambientLight: dimension === 'nether' ? 0.1 : 0,
      hasSkylight: +overworld,
      hasCeiling: +(dimension === 'nether'),
      bedrockLevel: overworld ? -64 : 0,
      heightLimit: overworld ? 384 : 256,
      logicalHeightLimit: overworld ? 384 : dimension === 'nether' ? 128 : 256,
      cloudHeight: overworld ? 192 : NaN,
      biome: constant(`BIOME_${biome}`)!,
      biome_category: constant(`CAT_${category}`)!,
      biome_precipitation: constant(overworld ? 'PPT_RAIN' : 'PPT_NONE')!,
      temperature: overworld ? 0.8 : dimension === 'nether' ? 2 : 0.5,
      rainfall: overworld ? 0.4 : dimension === 'nether' ? 0 : 0.5,
      atlasSize: [...opts.atlas],
      centerDepthSmooth: centerDepth(distance, near, far * 4),
      heldItemId: -1,
      heldItemId2: -1,
      entityId: -1,
      blockEntityId: -1,
      currentRenderedItemId: -1,
      currentPlayerHealth: 1,
      maxPlayerHealth: 20,
      currentPlayerHunger: 1,
      maxPlayerHunger: 20,
      currentPlayerAir: 1,
      maxPlayerAir: 300,
      alphaTestRef: 0.1,
      firstPersonCamera: 1,
      isSpectator: 1,
      hideGUI: 1,
      playerLookVector: camera.getWorldDirection(new THREE.Vector3()).applyMatrix4(turn).toArray()
    } satisfies Record<string, ExprValue>)
  )
  const scope = (name: string): ExprValue | undefined => values.get(name) ?? constant(name)
  for (const custom of pack.customs) values.set(custom.name, evaluate(custom.expr, scope))

  return {
    values,
    turn: new THREE.Matrix3().setFromMatrix4(turn).multiplyScalar(scale),
    offset: eye.negate(),
    modelView,
    projection,
    shadowModelView: shadowView,
    shadowProjection,
    fogColor,
    skyColor,
    fogStart: far * 0.75,
    fogEnd: far,
    day
  }
}

const centerDepth = (z: number, near: number, far: number): number =>
  (far + near - (2 * far * near) / Math.max(z, near)) / (far - near) / 2 + 0.5

function projectionMatrix(
  camera: THREE.PerspectiveCamera,
  aspect: number,
  near: number,
  far: number
): THREE.Matrix4 {
  const top = (near * Math.tan((camera.fov * Math.PI) / 360)) / camera.zoom
  return new THREE.Matrix4().makePerspective(-top * aspect, top * aspect, top, -top, near, far)
}

/** The least shadow distance that holds the build and a camera that frames it. */
export const LEAST_SHADOW_DISTANCE = 192
