import * as THREE from 'three'
import type { ShaderPackFiles } from '@shared/api'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js'
import { N8AOPass } from 'n8ao'
import {
  CameraManager,
  pickBlock,
  SchematicObject,
  type CameraState,
  type Projection
} from '../render/renderer'
import { fitDirectionalShadow } from '../render/look'
import {
  buildGameLights,
  clearLights,
  clipPlane,
  sunDirection,
  viewDir
} from '../render/three-utils'
import { Mesher, type BlockColorMap } from '../render/mesher'
import { LIQUID, TRANSLUCENT, type Resources } from '../render/resources'
import type { Schematic, Vec3 } from '../render/schematic'
import {
  getDefaultSchematicParser,
  isAbortError,
  type SchematicParser
} from '../render/schematic-worker'
import { buildEmissiveLayer, type EmissiveLayer } from './emissive'
import {
  CinematicGradeShader,
  createSkyDome,
  createStudioBackdrop,
  createWaterNormalTexture,
  hexColor,
  skyPalette,
  type SkyDome,
  type StudioBackdrop
} from './shaders'
import {
  STUDIO_CAMERA_PRESETS,
  type Dimension,
  type LookPresetSettings,
  type StudioCameraPreset
} from './presets'
import { autoCropCanvas, downscaleCanvas } from './compose'
import { closestSun } from '../shaderpack/celestial'
import { ShaderPipeline } from '../shaderpack/pipeline'
import type { PackView } from '../shaderpack/uniforms'
import { buildPackWorldAsync } from '../shaderpack/world'

const K = Math.PI
/** Frames of an export: enough for a pack's exposure to settle and for clean edges without supersampling. */
const PACK_EXPORT_FRAMES = [24, 32] as const
/** A cut being dragged rebuilds the pack's world only once it rests. */
const PACK_CLIP_MS = 160

const SSAO_BASE = {
  perspective: { aoRadius: 1.0, distanceFalloff: 0.4, intensity: 4.5 },
  isometric: { aoRadius: 0.32, distanceFalloff: 0.12, intensity: 0.85 }
} as const

export class CinematicRenderer {
  readonly gl: THREE.WebGLRenderer
  readonly scene = new THREE.Scene()
  private readonly fog = new THREE.Fog(0) // reused: renderFrame sets it on every perspective frame
  readonly cameras: CameraManager
  private readonly lights = new THREE.Group()
  private readonly emissiveLights = new THREE.Group()
  private readonly skyDome: SkyDome
  private readonly studioBackdrop: StudioBackdrop
  private readonly waterNormal: THREE.DataTexture
  private readonly shadowCatcher: THREE.Mesh<THREE.PlaneGeometry, THREE.ShadowMaterial>
  private composer: EffectComposer
  private renderPass: RenderPass
  private aoPass: N8AOPass
  private bloomPass: UnrealBloomPass
  private gradePass: ShaderPass
  private smaaPass: SMAAPass
  private schematicObj: SchematicObject | null = null
  private baseWaterMaterial: THREE.MeshLambertMaterial | null = null
  private sheenWaterMaterial: THREE.MeshStandardMaterial | null = null
  private emissiveLayer: EmissiveLayer | null = null
  /** What the camera frames: the build. */
  private box = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(1, 1, 1))
  /** Everything on stage: the build, or the build with the world around it. */
  private sceneBox = this.box
  /** A cut at layer y of the build is at y + clipBase in the grid. */
  private clipBase = 0
  private center = new THREE.Vector3()
  private radius = 1
  private currentLook: LookPresetSettings | null = null
  private clipY: number | null = null
  private pack: ShaderPipeline | null = null
  private packKey = ''
  private packSun: { key: string; time: number; turn: number } | null = null
  private packLoad = 0
  private packWorldStale = true
  private packWorldGen = 0
  private packWorldTask: Promise<void> | null = null
  private packClipTimer = 0
  private dirty = true
  private paused = false
  private contextLost = false
  private raf = 0
  private resources: Resources | null
  private colors: BlockColorMap | null
  private parser: SchematicParser
  private loadController: AbortController | null = null
  private disposed = false
  private onContextChange?: (lost: boolean) => void
  private readonly handleContextLost: (e: Event) => void
  private readonly handleContextRestored: () => void

  constructor(
    readonly canvas: HTMLCanvasElement,
    opts: {
      resources: Resources | null
      colors?: BlockColorMap | null
      parser?: SchematicParser
      onContextChange?: (lost: boolean) => void
    }
  ) {
    this.resources = opts.resources
    this.colors = opts.colors ?? null
    this.parser = opts.parser ?? getDefaultSchematicParser()
    this.onContextChange = opts.onContextChange
    this.gl = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance'
    })
    this.handleContextLost = (e: Event): void => this.onContextLost(e)
    this.handleContextRestored = (): void => this.onContextRestored()
    canvas.addEventListener('webglcontextlost', this.handleContextLost)
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored)
    this.gl.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.gl.localClippingEnabled = true
    this.gl.outputColorSpace = THREE.LinearSRGBColorSpace
    this.gl.shadowMap.enabled = true
    this.gl.shadowMap.type = THREE.PCFShadowMap // three draws PCFSoftShadowMap as this anyway
    // the sun is fitted to the build, not the camera: redraw shadows only when the build, clip or look change
    this.gl.shadowMap.autoUpdate = false

    this.cameras = new CameraManager(canvas, (ray) => pickBlock(ray, [this.schematicObj]))
    this.cameras.addEventListener('change', () => this.invalidate())

    this.scene.add(this.lights)
    this.scene.add(this.emissiveLights)

    this.skyDome = createSkyDome()
    this.studioBackdrop = createStudioBackdrop()
    this.waterNormal = createWaterNormalTexture()
    this.scene.add(this.skyDome.mesh)
    this.scene.add(this.studioBackdrop.mesh)

    const catcherMat = new THREE.ShadowMaterial({
      opacity: 0.35,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1
    })
    this.shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), catcherMat)
    this.shadowCatcher.rotation.x = -Math.PI / 2
    this.shadowCatcher.receiveShadow = true
    this.shadowCatcher.visible = false
    this.scene.add(this.shadowCatcher)

    const w = Math.max(1, canvas.clientWidth || 640)
    const h = Math.max(1, canvas.clientHeight || 480)
    const rt = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      samples: 0
    })
    this.composer = new EffectComposer(this.gl, rt)
    this.composer.setPixelRatio(this.gl.getPixelRatio())
    this.composer.setSize(w, h)

    this.renderPass = new RenderPass(this.scene, this.cameras.active)
    this.composer.addPass(this.renderPass)

    this.aoPass = new N8AOPass(this.scene, this.cameras.active, w, h)
    this.aoPass.configuration.gammaCorrection = false
    this.composer.addPass(this.aoPass)

    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.35, 0.5, 1.02)
    this.composer.addPass(this.bloomPass)

    this.gradePass = new ShaderPass(CinematicGradeShader)
    this.composer.addPass(this.gradePass)

    this.smaaPass = new SMAAPass()
    this.composer.addPass(this.smaaPass)

    this.resize()
    this.schedule()
  }

  private onContextLost(e: Event): void {
    if (this.disposed) return
    e.preventDefault()
    this.contextLost = true
    this.loadController?.abort()
    this.loadController = null
    this.packLoad++
    this.packWorldGen++
    this.packWorldTask = null
    cancelAnimationFrame(this.raf)
    this.raf = 0
    clearTimeout(this.packClipTimer)
    this.pack?.dispose()
    this.pack = null
    this.packKey = ''
    this.onContextChange?.(true)
  }

  private onContextRestored(): void {
    if (this.disposed) return
    this.contextLost = false
    this.onContextChange?.(false)
  }

  // a frame is requested only when something changed, so an idle stage costs no wakeups
  private schedule(): void {
    if (this.raf || this.paused || this.contextLost || !this.dirty) return
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      if (!this.paused && !this.contextLost && this.dirty) this.renderFrame()
    })
  }

  get dims(): Vec3 | null {
    if (!this.schematicObj) return null
    const size = this.box.getSize(new THREE.Vector3())
    return [Math.round(size.x), Math.round(size.y), Math.round(size.z)]
  }

  /** The world staged around the build, so nothing needs a floor of its own. */
  private get inWorld(): boolean {
    return this.sceneBox !== this.box
  }

  private get clipAt(): number | null {
    return this.clipY === null ? null : this.clipY + this.clipBase
  }

  get emissiveCount(): number {
    return this.emissiveLayer?.blockCount ?? 0
  }

  invalidate(): void {
    this.pack?.restart()
    this.dirty = true
    this.schedule()
  }

  private applySize(w: number, h: number, ratio: number): void {
    this.gl.setPixelRatio(ratio)
    this.gl.setSize(w, h, false)
    this.composer.setPixelRatio(ratio)
    this.composer.setSize(w, h)
    this.bloomPass.resolution.set(w * ratio, h * ratio)
    this.gradePass.uniforms.uResolution.value.set(w * ratio, h * ratio)
    this.cameras.setAspect(w / Math.max(1, h))
  }

  resize(): void {
    if (this.contextLost || this.disposed) return
    const w = this.canvas.clientWidth || this.canvas.width
    const h = this.canvas.clientHeight || this.canvas.height
    if (!w || !h) return
    this.applySize(w, h, Math.min(window.devicePixelRatio || 1, 2))
    this.invalidate()
  }

  async loadSchematic(
    buf: ArrayBuffer | Uint8Array,
    opts: {
      edits?: [number, number, number, string][]
      onProgress?: (frac: number) => void
      stale?: () => boolean
      signal?: AbortSignal
      transfer?: boolean
      /** Stages the parsed build in a bigger grid, such as a world; `focus` is the build's cells in it. */
      place?: (
        build: Schematic,
        signal: AbortSignal
      ) => Promise<{ schematic: Schematic; focus: { min: Vec3; max: Vec3 } }>
    } = {}
  ): Promise<boolean> {
    if (this.disposed || this.contextLost || opts.stale?.() || opts.signal?.aborted) return false
    this.loadController?.abort()
    const ac = new AbortController()
    this.loadController = ac
    const onExternalAbort = (): void => ac.abort()
    opts.signal?.addEventListener('abort', onExternalAbort, { once: true })
    const isStale = (): boolean =>
      this.disposed ||
      this.contextLost ||
      ac.signal.aborted ||
      this.loadController !== ac ||
      Boolean(opts.stale?.())

    // Free previous build & shader-pack geometry before allocating the replacement grid/meshes so peak RAM/VRAM does not double.
    this.packWorldGen++
    this.packWorldTask = null
    this.pack?.dropWorld()
    this.packWorldStale = true
    this.clearBuild()

    try {
      let schematic: Schematic
      let focus: { min: Vec3; max: Vec3 } | null = null
      try {
        schematic = await this.parser.parse(buf, {
          signal: ac.signal,
          stale: isStale,
          transfer: opts.transfer ?? buf instanceof ArrayBuffer
        })
        if (opts.place && !isStale())
          ({ schematic, focus } = await opts.place(schematic, ac.signal))
      } catch (err) {
        if (isStale() && isAbortError(err)) return false
        throw err
      }
      if (isStale()) return false
      const obj = new SchematicObject('studio-build', schematic, this.resources)
      obj.mesher = new Mesher(schematic, this.resources, this.colors)
      const ok = await obj.mesher.build(obj.group, obj.materials, opts.onProgress, isStale, {
        signal: ac.signal,
        camera: this.cameras.active,
        tier: 1
      })
      if (!ok || isStale()) {
        obj.dispose()
        return false
      }
      if (opts.edits?.length) await obj.apply(opts.edits)
      if (isStale()) {
        obj.dispose()
        return false
      }

      const emissive = await buildEmissiveLayer(
        obj.schematic,
        this.resources,
        this.colors,
        6,
        isStale,
        ac.signal
      )
      if (isStale()) {
        obj.dispose()
        emissive.dispose()
        return false
      }

      this.clearBuild()
      this.schematicObj = obj
      this.baseWaterMaterial = obj.materials[LIQUID]
      this.sheenWaterMaterial = new THREE.MeshStandardMaterial({
        map: this.resources?.texture ?? null,
        vertexColors: true,
        normalMap: this.waterNormal,
        normalScale: new THREE.Vector2(0.18, 0.18),
        roughness: 0.12,
        metalness: 0.14,
        transparent: true,
        opacity: 0.86,
        depthWrite: false
      })
      this.emissiveLayer = emissive

      this.scene.add(obj.group)
      this.scene.add(emissive.group)

      const cells = (c: { min: Vec3; max: Vec3 }): THREE.Box3 =>
        new THREE.Box3(
          new THREE.Vector3(...c.min).subScalar(0.5),
          new THREE.Vector3(...c.max).addScalar(0.5)
        )
      this.sceneBox = cells(obj.box)
      this.box = focus ? cells(focus) : this.sceneBox
      this.clipBase = focus ? focus.min[1] : 0
      this.center = this.box.getCenter(new THREE.Vector3())
      this.radius = Math.max(this.box.getSize(new THREE.Vector3()).length() / 2, 1)
      this.cameras.setBounds(this.sceneBox)

      const span = Math.max(this.radius * 8, 64)
      this.shadowCatcher.scale.set(span, span, 1)
      this.shadowCatcher.position.set(this.center.x, this.box.min.y - 0.002, this.center.z)

      this.packWorldStale = true
      this.applyClip()
      if (this.currentLook) this.applyLook(this.currentLook)
      this.gl.shadowMap.needsUpdate = true
      this.invalidate()
      return true
    } finally {
      opts.signal?.removeEventListener('abort', onExternalAbort)
      if (this.loadController === ac) this.loadController = null
    }
  }

  private clearBuild(): void {
    this.schematicObj?.dispose()
    this.schematicObj = null
    this.baseWaterMaterial = null
    this.sheenWaterMaterial?.dispose()
    this.sheenWaterMaterial = null
    this.emissiveLayer?.dispose()
    this.emissiveLayer = null
  }

  setClipY(y: number | null): void {
    if (y !== this.clipY) {
      window.clearTimeout(this.packClipTimer)
      this.packClipTimer = window.setTimeout(() => {
        this.packWorldStale = true
        if (this.pack) this.invalidate()
      }, PACK_CLIP_MS)
    }
    this.clipY = y
    this.applyClip()
    this.gl.shadowMap.needsUpdate = true
    this.invalidate()
  }

  private applyClip(): void {
    const planes = clipPlane(this.clipAt)
    if (this.schematicObj) this.schematicObj.clippingPlanes = planes
    if (this.sheenWaterMaterial) this.sheenWaterMaterial.clippingPlanes = planes
    if (this.emissiveLayer) {
      this.emissiveLayer.materials.forEach((m) => (m.clippingPlanes = planes))
    }
  }

  framePreset(preset: StudioCameraPreset, projection?: Projection, fov?: number): void {
    const spec = STUDIO_CAMERA_PRESETS.find((v) => v.id === preset) ?? STUDIO_CAMERA_PRESETS[0]
    if (fov !== undefined) this.setFov(fov)
    this.frame(viewDir(spec), projection ?? spec.mode)
    this.invalidate()
  }

  setProjection(projection: Projection, fov?: number): void {
    if (fov !== undefined) this.setFov(fov)
    if (this.cameras.projection !== projection) {
      this.frame(this.cameras.active.getWorldDirection(new THREE.Vector3()).negate(), projection)
    }
    this.invalidate()
  }

  /** Aims at the build; the near and far planes still take in the whole stage. */
  private frame(dir: THREE.Vector3, projection: Projection): void {
    this.cameras.frame(this.box, dir, projection)
    if (this.inWorld) this.cameras.setBounds(this.sceneBox)
  }

  setFov(fov: number): void {
    this.cameras.perspective.fov = fov
    this.cameras.perspective.updateProjectionMatrix()
    this.invalidate()
  }

  setCameraState(state: CameraState): void {
    const size = this.gl.getSize(new THREE.Vector2())
    const aspect = size.x / Math.max(1, size.y)
    this.setFov(state.fov)
    this.cameras.setProjection(state.projection)
    this.cameras.lookAt(new THREE.Vector3(...state.position), new THREE.Vector3(...state.target))
    if (state.projection === 'isometric') {
      this.cameras.ortho.top = state.orthoTop
      this.cameras.ortho.bottom = -state.orthoTop
      this.cameras.ortho.near = state.orthoNear
      this.cameras.ortho.far = state.orthoFar
      this.cameras.ortho.zoom = state.zoom
    }
    this.cameras.setAspect(aspect)
    this.invalidate()
  }

  applyLook(look: LookPresetSettings): void {
    this.currentLook = look
    if (this.contextLost) return
    // A shader pack replaces Three's lights, shadow map and post-processing; keep them freed while it runs.
    if (this.pack) {
      this.invalidate()
      return
    }
    const dir = sunDirection(look.sunAzimuth, look.sunElevation)
    const palette = skyPalette(look.sunElevation, look.dimension)

    // Rebuild scene lights; dispose frees the old sun's shadow map, which clear() would leave on the GPU
    clearLights(this.lights)
    this.gl.shadowMap.needsUpdate = true
    this.gl.shadowMap.enabled = look.lightingMode === 'sun'

    const dirLight = (
      intensity: number,
      pos: THREE.Vector3,
      color = 0xffffff
    ): THREE.DirectionalLight => {
      const l = new THREE.DirectionalLight(color, intensity * K)
      l.position.copy(pos)
      l.target.position.copy(this.center)
      return l
    }

    // the brightest a white block gets from the sun and sky, so only light blocks bloom
    let bloomThreshold = 1.02
    if (look.lightingMode === 'flat') {
      this.lights.add(new THREE.AmbientLight(0xffffff, K))
    } else if (look.lightingMode === 'game') {
      this.lights.add(...buildGameLights(this.center))
    } else {
      const lightDir = dir.clone()
      if (lightDir.y < 0.08) lightDir.y = 0.25 // keep shadow-casting moonlight angled from above
      lightDir.normalize()
      const sunPos = this.center.clone().addScaledVector(lightDir, this.radius * 2.5)
      const sunLevel = 0.68 * look.sunIntensity * palette.sunStrength
      const { r, g, b } = palette.hemiSky
      bloomThreshold = sunLevel + 0.62 * Math.max(r, g, b)
      const sun = dirLight(sunLevel, sunPos, palette.sunColor.getHex())
      sun.castShadow = true
      const mapSize = Math.min(look.shadowMapSize, this.gl.capabilities.maxTextureSize)
      // in a world the terrain casts and catches shadows too
      fitDirectionalShadow(sun, this.sceneBox, lightDir, mapSize, look.groundShadow)
      const hemi = new THREE.HemisphereLight(
        palette.hemiSky.getHex(),
        palette.hemiGround.getHex(),
        0.62 * K
      )
      const rimPos = this.center
        .clone()
        .addScaledVector(lightDir.clone().negate().setY(0.35).normalize(), this.radius * 2)
      const rim = dirLight(0.16 * look.sunIntensity, rimPos, palette.hemiSky.getHex())
      this.lights.add(hemi, sun, rim)
    }
    for (const child of [...this.lights.children]) {
      if (child instanceof THREE.DirectionalLight) this.lights.add(child.target)
    }

    clearLights(this.emissiveLights)
    if (look.emissiveLights && look.emissiveGlow > 0.05 && this.emissiveLayer?.clusters.length) {
      const dist = Math.max(14, this.radius * 0.65)
      for (const c of this.emissiveLayer.clusters) {
        const pt = new THREE.PointLight(
          hexColor(c.color),
          c.intensity * look.emissiveGlow * 5,
          dist,
          1.4
        )
        pt.position.copy(c.position)
        this.emissiveLights.add(pt)
      }
    }

    this.skyDome.mesh.visible = look.backdrop === 'sky'
    this.studioBackdrop.mesh.visible = look.backdrop === 'studio'
    if (look.backdrop === 'sky') {
      this.skyDome.update(dir, palette)
      this.scene.background = palette.horizon.clone()
    } else if (look.backdrop === 'studio') {
      this.studioBackdrop.update(look.bgColor)
      this.scene.background = hexColor(look.bgColor)
    } else if (look.backdrop === 'solid') {
      this.scene.background = hexColor(look.bgColor)
    } else {
      this.scene.background = null
    }

    this.shadowCatcher.visible = !this.inWorld && look.groundShadow && look.lightingMode === 'sun'
    this.shadowCatcher.material.opacity = look.groundShadowOpacity

    this.updateMaterials(look)

    if (this.emissiveLayer) {
      const active = look.emissiveGlow > 0.01 && look.lightingMode !== 'flat'
      this.emissiveLayer.group.visible = active
      const boost = 1 + look.emissiveGlow * 0.85
      this.emissiveLayer.materials.forEach((m) => {
        m.color.setRGB(boost, boost, boost)
      })
    }

    this.bloomPass.enabled = look.bloomStrength > 0.005
    this.bloomPass.strength = look.bloomStrength
    this.bloomPass.radius = look.bloomRadius
    this.bloomPass.threshold = bloomThreshold

    const u = this.gradePass.uniforms
    u.uToneMapping.value = { linear: 0, aces: 1, neutral: 2 }[look.toneMapping]
    u.uExposure.value = look.exposure
    u.uContrast.value = look.contrast
    u.uSaturation.value = look.saturation
    u.uTemperature.value = look.temperature
    u.uVignette.value = look.backdrop === 'transparent' ? 0 : look.vignette
    u.uDofMode.value = look.dofMode === 'tilt-shift' ? 1 : look.dofMode === 'focus' ? 2 : 0
    u.uFocusPoint.value.set(look.dofFocusX, 1 - look.dofFocusY)
    u.uAperture.value = look.dofAperture

    this.invalidate()
  }

  private updateMaterials(look: LookPresetSettings): void {
    if (!this.schematicObj) return
    const glassMat = this.schematicObj.materials[TRANSLUCENT]
    glassMat.transparent = glassMat.opacity < 1 || look.glass !== 'opaque'
    glassMat.depthWrite = !glassMat.transparent
    glassMat.needsUpdate = true

    const useSheen =
      look.waterSheen > 0.05 && look.lightingMode === 'sun' && !!this.sheenWaterMaterial
    if (this.sheenWaterMaterial) {
      this.sheenWaterMaterial.roughness = THREE.MathUtils.lerp(0.45, 0.08, look.waterSheen)
      this.sheenWaterMaterial.metalness = THREE.MathUtils.lerp(0.02, 0.22, look.waterSheen)
      this.sheenWaterMaterial.normalScale.setScalar(0.06 + look.waterSheen * 0.24)
      this.sheenWaterMaterial.needsUpdate = true
    }
    const targetWater = useSheen ? this.sheenWaterMaterial! : this.baseWaterMaterial!
    this.schematicObj.group.traverse((o) => {
      if (
        o instanceof THREE.Mesh &&
        (o.material === this.baseWaterMaterial || o.material === this.sheenWaterMaterial)
      ) {
        o.material = targetWater
      }
    })
  }

  private configurePassesForCamera(): void {
    const cam = this.cameras.active
    const look = this.currentLook
    this.renderPass.camera = cam
    if (this.skyDome.mesh.visible) this.skyDome.setCamera(cam)
    if (this.studioBackdrop.mesh.visible) this.studioBackdrop.setCamera(cam)

    // Distance fog for perspective shots only (keeps iso clean)
    if (
      look &&
      look.fog &&
      look.fogDensity > 0.01 &&
      look.backdrop !== 'transparent' &&
      cam instanceof THREE.PerspectiveCamera
    ) {
      const dist = cam.position.distanceTo(this.center)
      const fogCol =
        look.backdrop === 'sky'
          ? skyPalette(look.sunElevation, look.dimension).fogColor
          : hexColor(look.bgColor)
      const far =
        dist + Math.max(this.radius * 1.4, (1.15 - look.fogDensity * 0.8) * this.radius * 4.5)
      this.fog.color.copy(fogCol)
      this.fog.near = Math.max(1, dist - this.radius * 0.4)
      this.fog.far = far
      this.scene.fog = this.fog
    } else {
      this.scene.fog = null
    }

    const aoOn = !!look && look.aoStrength > 0.01 && look.backdrop !== 'transparent'
    this.aoPass.enabled = aoOn
    this.renderPass.enabled = !aoOn
    if (aoOn) {
      if (this.aoPass.camera !== cam) {
        const [t, ortho] = [this.aoPass.configuration.depthBufferType, cam === this.cameras.ortho]
        this.aoPass.camera = cam
        this.aoPass.configureAOPass(t, ortho)
        this.aoPass.configureDenoisePass(t, ortho)
        this.aoPass.configureEffectCompositer(t, ortho)
      }
      const base = SSAO_BASE[this.cameras.projection]
      this.aoPass.configuration.intensity = base.intensity * look.aoStrength
      this.aoPass.configuration.aoRadius = Math.max(0.15, base.aoRadius * (look.aoRadius / 0.65))
      this.aoPass.configuration.distanceFalloff = base.distanceFalloff
    }
  }

  /** Whether a shader pack draws the frames. It always draws in perspective and fills the background. */
  get packActive(): boolean {
    return this.pack !== null
  }

  /**
   * Draw with a shader pack, or with the studio's own look for null. The current look stays on screen until the pack
   * is ready. Resolves to the passes the pack had to go without, or null when something newer replaced the call.
   */
  async setShaderPack(
    source: { key: string; dimension: Dimension; read: () => Promise<ShaderPackFiles> } | null,
    onProgress?: (done: number) => void
  ): Promise<{ program: string; reason: string }[] | null> {
    const load = ++this.packLoad
    const stale = (): boolean => this.disposed || this.contextLost || load !== this.packLoad
    const key = source ? `${source.dimension}|${source.key}` : ''
    if (key === this.packKey) return this.pack?.problems ?? []
    if (!source) {
      this.dropPack()
      return []
    }
    if (this.contextLost || this.gl.getContext().isContextLost()) {
      throw new Error('The graphics context was reset')
    }
    let next: ShaderPipeline | null = null
    try {
      const files = await source.read()
      if (stale()) return null
      next = await ShaderPipeline.create(this.gl, files, {
        dimension: source.dimension,
        atlas: this.resources?.texture ?? null,
        stale,
        onProgress: (done) => onProgress?.(done * 0.45)
      })
      if (!next || !this.schematicObj || stale()) return null
      // Release Three's 4K shadow map before allocating the shader pack's buffers and shadow maps.
      clearLights(this.lights)
      clearLights(this.emissiveLights)
      this.gl.shadowMap.enabled = false
      if (!(await this.buildPackWorld(next, stale))) return null
      onProgress?.(0.5)
      const camera = this.cameras.perspective.clone()
      camera.position
        .copy(this.center)
        .addScaledVector(viewDir({ pitch: 20, yaw: 30 }), this.radius * 2)
      camera.lookAt(this.center)
      if (
        !(await next.warm(this.packView(next, camera), stale, (done) =>
          onProgress?.(0.5 + done / 2)
        ))
      )
        return null
      if (stale()) return null
      this.pack?.dispose()
      this.pack = next
      this.packKey = key
      next = null
      this.invalidate()
      return this.pack.problems
    } catch (e) {
      if (stale()) return null
      this.dropPack()
      throw e
    } finally {
      if (!this.disposed) next?.dispose()
    }
  }

  private dropPack(): void {
    this.packWorldGen++
    this.packWorldTask = null
    this.pack?.dispose()
    this.pack = null
    this.packKey = ''
    if (this.currentLook && !this.contextLost) this.applyLook(this.currentLook)
    else this.invalidate()
  }

  private async buildPackWorld(pipeline: ShaderPipeline, stale: () => boolean): Promise<boolean> {
    if (!this.schematicObj || stale()) return false
    const { schematic, group } = this.schematicObj
    const meshes: THREE.Mesh[] = []
    group.traverse((o) => o instanceof THREE.Mesh && meshes.push(o))
    const { pack } = pipeline
    const world = await buildPackWorldAsync(
      {
        meshes,
        schematic,
        resources: this.resources,
        colors: this.colors,
        blockId: pack.blockIds(),
        clipY: this.clipAt,
        separateAo: pack.properties.get('separateAo') === 'true',
        aoLevel: pack.number('ambientOcclusionLevel', 1)
      },
      stale
    )
    if (!world || stale()) return false
    pipeline.setWorld(world)
    this.packWorldStale = false
    return true
  }

  private ensurePackWorld(pipeline: ShaderPipeline): Promise<void> {
    if (!this.packWorldStale) return Promise.resolve()
    if (this.packWorldTask) return this.packWorldTask
    const gen = ++this.packWorldGen
    const stale = (): boolean =>
      this.disposed || this.contextLost || this.pack !== pipeline || gen !== this.packWorldGen
    const task = this.buildPackWorld(pipeline, stale)
      .then((ok) => {
        if (ok && !stale()) this.invalidate()
      })
      .finally(() => {
        if (this.packWorldTask === task) this.packWorldTask = null
      })
    this.packWorldTask = task
    return task
  }

  private packView(pipeline: ShaderPipeline, camera = this.cameras.perspective): PackView {
    const { x: width, y: height } = this.gl.getDrawingBufferSize(new THREE.Vector2())
    const { sunAzimuth, sunElevation } = this.currentLook ?? { sunAzimuth: 135, sunElevation: 45 }
    const key = `${sunAzimuth} ${sunElevation} ${pipeline.pack.number('sunPathRotation', 0)}`
    if (this.packSun?.key !== key)
      this.packSun = {
        key,
        ...closestSun(
          sunDirection(sunAzimuth, sunElevation),
          pipeline.pack.number('sunPathRotation', 0)
        )
      }
    const { time, turn } = this.packSun
    const { center, radius } = this
    return { camera, center, radius, minY: this.box.min.y, time, turn, width, height }
  }

  private renderFrame(): void {
    this.dirty = false
    if (this.contextLost || this.disposed || this.gl.getContext().isContextLost()) return
    if (this.pack && this.schematicObj) {
      if (this.packWorldStale) {
        void this.ensurePackWorld(this.pack)
        return
      }
      if (this.pack.render(this.packView(this.pack))) {
        this.dirty = true
        this.schedule()
      }
      return
    }
    this.configurePassesForCamera()
    const transparent = this.currentLook?.backdrop === 'transparent'
    if (transparent) {
      this.gl.setClearColor(0x000000, 0)
      this.gl.clear(true, true, true)
      // Direct render preserves true WebGL alpha including soft ground shadows on live stage
      this.gl.render(this.scene, this.cameras.active)
      return
    }
    this.gl.setClearColor(0x000000, 1)
    this.composer.render()
  }

  async captureCanvas(opts: {
    width: number
    height: number
    ssaa?: 1 | 2
    autoCrop?: boolean
    stale?: () => boolean
  }): Promise<HTMLCanvasElement> {
    if (this.contextLost || this.disposed || this.gl.getContext().isContextLost()) {
      throw new Error('The graphics context is unavailable')
    }
    const { pack } = this
    const ssaa = pack ? 1 : (opts.ssaa ?? 1)
    const gpuMax = this.gl.capabilities.maxTextureSize || 4096
    const ssaaMax = Math.min(gpuMax, 4096)
    const rawScale =
      opts.width > gpuMax || opts.height > gpuMax
        ? Math.min(gpuMax / Math.max(opts.width, 1), gpuMax / Math.max(opts.height, 1))
        : Math.max(
            1,
            Math.min(ssaa, ssaaMax / Math.max(opts.width, 1), ssaaMax / Math.max(opts.height, 1))
          )
    const rw = Math.max(1, Math.round(opts.width * rawScale))
    const rh = Math.max(1, Math.round(opts.height * rawScale))

    const prevSize = this.gl.getSize(new THREE.Vector2())
    const prevRatio = this.gl.getPixelRatio()
    const transparent = !pack && this.currentLook?.backdrop === 'transparent'

    const raw = document.createElement('canvas')
    raw.width = rw
    raw.height = rh
    const ctx = raw.getContext('2d', { willReadFrequently: true })!

    const prevPaused = this.paused
    this.paused = true
    cancelAnimationFrame(this.raf)
    this.raf = 0
    try {
      if (pack && this.packWorldStale) await this.ensurePackWorld(pack)
      if (this.contextLost || this.disposed || this.gl.getContext().isContextLost()) {
        throw new Error('The graphics context was reset during export')
      }
      this.applySize(rw, rh, 1)

      this.configurePassesForCamera()
      if (pack) {
        const view = this.packView(pack)
        pack.restart()
        // Yield between frames so high-res shader-pack exports do not freeze the UI or trigger GPU TDR.
        while (pack.render(view, ...PACK_EXPORT_FRAMES)) {
          if (this.contextLost || this.disposed || this.gl.getContext().isContextLost()) {
            throw new Error('The graphics context was reset during export')
          }
          if (opts.stale?.()) throw new DOMException('Render canceled', 'AbortError')
          await new Promise((r) => setTimeout(r, 0))
        }
        ctx.drawImage(this.canvas, 0, 0, rw, rh)
      } else if (transparent) {
        // Pass 1: capture true alpha (build + soft shadow catcher)
        this.gl.setClearColor(0x000000, 0)
        this.gl.clear(true, true, true)
        this.gl.render(this.scene, this.cameras.active)
        const alphaCanvas = document.createElement('canvas')
        alphaCanvas.width = rw
        alphaCanvas.height = rh
        const aCtx = alphaCanvas.getContext('2d', { willReadFrequently: true })!
        aCtx.drawImage(this.canvas, 0, 0, rw, rh)
        const alphaPixels = aCtx.getImageData(0, 0, rw, rh).data

        // Pass 2: run post-processing (Bloom + ACES Grade + SMAA) for RGB, then restore true alpha
        this.smaaPass.enabled = ssaa === 1
        this.composer.render()
        ctx.drawImage(this.canvas, 0, 0, rw, rh)
        const rgbImg = ctx.getImageData(0, 0, rw, rh)
        for (let i = 3; i < rgbImg.data.length; i += 4) {
          rgbImg.data[i] = alphaPixels[i]
        }
        ctx.putImageData(rgbImg, 0, 0)
      } else {
        this.gl.setClearColor(0x000000, 1)
        this.smaaPass.enabled = ssaa === 1
        this.composer.render()
        ctx.drawImage(this.canvas, 0, 0, rw, rh)
      }
    } finally {
      this.paused = prevPaused
      if (!this.contextLost && !this.disposed && !this.gl.getContext().isContextLost()) {
        this.smaaPass.enabled = true
        this.applySize(prevSize.x, prevSize.y, prevRatio)
        this.invalidate()
      }
    }

    let out = downscaleCanvas(raw, opts.width, opts.height)
    // a pack's sky fills the frame: there is no plain margin to cut
    if (opts.autoCrop && !pack) out = autoCropCanvas(out, transparent)
    return out
  }

  async captureAngles(
    views: StudioCameraPreset[],
    opts: {
      tileWidth: number
      tileHeight: number
      ssaa: 1 | 2
      autoCrop: boolean
      fov: number
      stale?: () => boolean
    }
  ): Promise<{ id: StudioCameraPreset; label: string; canvas: HTMLCanvasElement }[]> {
    this.cameras.aim()
    const saved = this.cameras.state
    const results: { id: StudioCameraPreset; label: string; canvas: HTMLCanvasElement }[] = []
    const tileAspect = opts.tileWidth / Math.max(1, opts.tileHeight)
    try {
      for (const id of views) {
        if (opts.stale?.() || this.disposed || this.contextLost) {
          throw new DOMException('Render canceled', 'AbortError')
        }
        const spec = STUDIO_CAMERA_PRESETS.find((v) => v.id === id)
        if (!spec) continue
        // Frame each angle against the tile's aspect ratio so wide builds are never cropped on export
        this.cameras.setAspect(tileAspect)
        this.framePreset(id, this.pack ? 'perspective' : spec.mode, opts.fov)
        const canvas = await this.captureCanvas({
          width: opts.tileWidth,
          height: opts.tileHeight,
          ssaa: opts.ssaa,
          autoCrop: opts.autoCrop,
          stale: opts.stale
        })
        results.push({ id, label: spec.short, canvas })
        await new Promise((r) => setTimeout(r, 0))
      }
    } finally {
      if (!this.disposed && !this.contextLost) this.setCameraState(saved)
    }
    return results
  }

  dispose(): void {
    this.disposed = true
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost)
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored)
    this.loadController?.abort()
    this.loadController = null
    this.packLoad++
    this.packWorldGen++
    this.packWorldTask = null
    cancelAnimationFrame(this.raf)
    window.clearTimeout(this.packClipTimer)
    this.paused = true // nothing schedules a frame after this
    this.pack?.dispose()
    this.pack = null
    clearLights(this.lights)
    clearLights(this.emissiveLights)
    this.clearBuild()
    this.skyDome.dispose()
    this.studioBackdrop.dispose()
    this.waterNormal.dispose()
    this.shadowCatcher.geometry.dispose()
    this.shadowCatcher.material.dispose()
    this.cameras.dispose()
    this.aoPass.dispose()
    this.bloomPass.dispose()
    this.composer.dispose()
    this.gl.dispose()
    if (!this.contextLost) this.gl.forceContextLoss()
  }
}
