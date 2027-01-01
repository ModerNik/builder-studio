import * as THREE from 'three'
import type { Dimension } from './presets'

export interface SkyPalette {
  zenith: THREE.Color
  horizon: THREE.Color
  ground: THREE.Color
  sunColor: THREE.Color
  hemiSky: THREE.Color
  hemiGround: THREE.Color
  fogColor: THREE.Color
  stars: number
  sunStrength: number
  /** Whether the sun shows in the sky: only the Overworld has one. */
  disc: boolean
}

/** The color as written: the studio draws without an sRGB encode, so three must not decode it either. */
export const hexColor = (hex: THREE.ColorRepresentation): THREE.Color =>
  new THREE.Color(hex).convertLinearToSRGB()

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))
const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}
const mixColor = (a: number, b: number, t: number): THREE.Color =>
  hexColor(a).lerp(hexColor(b), clamp01(t))

// no sun crosses these skies, so their colors hold at any light angle
const DIMENSION_SKY: Record<Exclude<Dimension, 'overworld'>, () => SkyPalette> = {
  nether: () => ({
    zenith: hexColor(0x1f0d0d),
    horizon: hexColor(0x562a21),
    ground: hexColor(0x391c18),
    sunColor: hexColor(0xffc7a0),
    hemiSky: hexColor(0x9a7064),
    hemiGround: hexColor(0xcf8a62),
    fogColor: hexColor(0x562a21),
    stars: 0,
    sunStrength: 0.62,
    disc: false
  }),
  end: () => ({
    zenith: hexColor(0x171228),
    horizon: hexColor(0x3b3159),
    ground: hexColor(0x171228),
    sunColor: hexColor(0xf1edff),
    hemiSky: hexColor(0xada5c6),
    hemiGround: hexColor(0x767089),
    fogColor: hexColor(0x3b3159),
    stars: 0.85,
    sunStrength: 0.8,
    disc: false
  })
}

export function skyPalette(elevationDeg: number, dimension: Dimension = 'overworld'): SkyPalette {
  if (dimension !== 'overworld') return DIMENSION_SKY[dimension]()
  const day = smoothstep(5, 34, elevationDeg)
  const golden = smoothstep(-6, 10, elevationDeg) * (1 - smoothstep(14, 34, elevationDeg))
  const night = 1 - smoothstep(-10, 6, elevationDeg)

  const zenith = mixColor(0x1a2444, 0x4b88de, day)
    .lerp(hexColor(0x5d6fa3), golden * 0.6)
    .lerp(hexColor(0x0d1530), night * 0.85)

  const horizon = mixColor(0x3a4a78, 0xb7d5f3, day)
    .lerp(hexColor(0xf5c594), golden * 0.9)
    .lerp(hexColor(0x26355e), night * 0.85)

  const ground = mixColor(0x222a42, 0x92aac4, day)
    .lerp(hexColor(0xd2ab88), golden * 0.85)
    .lerp(hexColor(0x121a30), night * 0.9)

  const sunColor = mixColor(0xa9c2f0, 0xfff6e8, day)
    .lerp(hexColor(0xffc283), golden * 0.95)
    .lerp(hexColor(0xa9c2f0), night)

  // a low sun keeps a cool sky fill, so shadows read blue against the warm light
  const hemiSky = mixColor(0x5a6c9c, 0xdceaf8, day)
    .lerp(hexColor(0xd3cee2), golden * 0.7)
    .lerp(hexColor(0x5f74a6), night * 0.85)

  const hemiGround = mixColor(0x343b52, 0x9b938a, day)
    .lerp(hexColor(0x8c7068), golden * 0.6)
    .lerp(hexColor(0x333d5e), night * 0.85)

  const fogColor = horizon.clone().lerp(zenith, 0.12)
  const stars = smoothstep(4, -8, elevationDeg)
  const sunStrength = night > 0.5 ? 0.6 : 0.72 + day * 0.35

  return {
    zenith,
    horizon,
    ground,
    sunColor,
    hemiSky,
    hemiGround,
    fogColor,
    stars,
    sunStrength,
    disc: true
  }
}

interface BackdropCameraUniforms {
  uCamForward: { value: THREE.Vector3 }
  uCamRight: { value: THREE.Vector3 }
  uCamUp: { value: THREE.Vector3 }
  uTanHalfFov: { value: number }
  uAspect: { value: number }
}

function makeBackdropCameraUniforms(): BackdropCameraUniforms {
  return {
    uCamForward: { value: new THREE.Vector3(0, 0, -1) },
    uCamRight: { value: new THREE.Vector3(1, 0, 0) },
    uCamUp: { value: new THREE.Vector3(0, 1, 0) },
    uTanHalfFov: { value: 0.5 },
    uAspect: { value: 16 / 9 }
  }
}

function syncBackdropCamera(uniforms: BackdropCameraUniforms, cam: THREE.Camera): void {
  cam.updateMatrixWorld()
  const m = cam.matrixWorld
  uniforms.uCamRight.value.setFromMatrixColumn(m, 0).normalize()
  uniforms.uCamUp.value.setFromMatrixColumn(m, 1).normalize()
  uniforms.uCamForward.value.setFromMatrixColumn(m, 2).negate().normalize()
  if (cam instanceof THREE.PerspectiveCamera) {
    uniforms.uTanHalfFov.value = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))
    uniforms.uAspect.value = cam.aspect
  } else if (cam instanceof THREE.OrthographicCamera) {
    uniforms.uTanHalfFov.value = 0.45
    const h = Math.max(1e-4, cam.top - cam.bottom)
    uniforms.uAspect.value = (cam.right - cam.left) / h
  }
}

const BACKDROP_VERTEX = /* glsl */ `
  varying vec2 vNdc;
  void main() {
    vNdc = position.xy;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

const BACKDROP_CAM_GLSL = /* glsl */ `
  uniform vec3 uCamForward;
  uniform vec3 uCamRight;
  uniform vec3 uCamUp;
  uniform float uTanHalfFov;
  uniform float uAspect;
  varying vec2 vNdc;
  vec3 backdropRay() {
    return normalize(
      uCamForward +
      uCamRight * (vNdc.x * uTanHalfFov * uAspect) +
      uCamUp * (vNdc.y * uTanHalfFov)
    );
  }
`

function createClipSpaceBackdrop(opts: {
  name: string
  renderOrder: number
  uniforms: Record<string, THREE.IUniform>
  fragmentShader: string
}): {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  mat: THREE.ShaderMaterial
  setCamera: (cam: THREE.Camera) => void
  dispose: () => void
} {
  const geo = new THREE.PlaneGeometry(2, 2)
  const camUniforms = makeBackdropCameraUniforms()
  const mat = new THREE.ShaderMaterial({
    depthWrite: false,
    depthTest: false,
    fog: false,
    uniforms: { ...camUniforms, ...opts.uniforms },
    vertexShader: BACKDROP_VERTEX,
    fragmentShader: BACKDROP_CAM_GLSL + opts.fragmentShader
  })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.name = opts.name
  mesh.frustumCulled = false
  mesh.renderOrder = opts.renderOrder
  return {
    mesh,
    mat,
    setCamera: (cam) => syncBackdropCamera(camUniforms, cam),
    dispose: () => {
      geo.dispose()
      mat.dispose()
    }
  }
}

export interface SkyDome {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  update: (sunDir: THREE.Vector3, palette: SkyPalette) => void
  setCamera: (cam: THREE.Camera) => void
  dispose: () => void
}

/** Atmospheric sky dome rendered in clip space so it never clips at any zoom, projection, or build size. */
export function createSkyDome(): SkyDome {
  const { mesh, mat, setCamera, dispose } = createClipSpaceBackdrop({
    name: 'cinematic-sky-dome',
    renderOrder: -100,
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.4, 0.6, 0.5).normalize() },
      uZenith: { value: hexColor(0x2b6fe8) },
      uHorizon: { value: hexColor(0x9ecbff) },
      uGround: { value: hexColor(0x6f839c) },
      uSunColor: { value: hexColor(0xfff8eb) },
      uStars: { value: 0 },
      uDisc: { value: 1 }
    },
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uGround;
      uniform vec3 uSunColor;
      uniform float uStars;
      uniform float uDisc;

      float hash(vec3 p) {
        p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
        p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }

      void main() {
        vec3 d = backdropRay();
        float up = clamp(d.y, 0.0, 1.0);
        float down = clamp(-d.y, 0.0, 1.0);

        // both blends start flat, so no seam shows along the horizon
        vec3 sky = mix(uHorizon, uZenith, smoothstep(0.0, 0.75, up));
        sky = mix(sky, uGround, smoothstep(0.0, 0.6, down));

        float sunCos = max(dot(d, normalize(uSunDir)), 0.0);
        float mieHalo = pow(sunCos, 10.0) * 0.32 + pow(sunCos, 96.0) * 0.55;
        float sunDisc = smoothstep(0.9982, 0.9994, sunCos) * (1.0 - uStars * 0.65);
        sky += uDisc * uSunColor * (mieHalo * (1.0 - uStars * 0.75) + sunDisc * 2.4);

        // stars fade at the ground, which a sky without a sun does not have
        float above = uDisc > 0.5 ? smoothstep(0.02, 0.25, d.y) : 1.0;
        if (uStars > 0.01 && above > 0.0) {
          vec3 cell = d * 130.0;
          float h = hash(floor(cell));
          float disc = 1.0 - smoothstep(0.1, 0.5, length(fract(cell) - 0.5));
          float star = step(0.9955, h) * disc * above;
          float size = 0.35 + 0.65 * fract(h * 7919.0);
          sky += vec3(0.88, 0.92, 1.0) * star * size * uStars;
        }

        gl_FragColor = vec4(sky, 1.0);
      }
    `
  })
  return {
    mesh,
    update: (sunDir, palette) => {
      mat.uniforms.uSunDir.value.copy(sunDir).normalize()
      mat.uniforms.uZenith.value.copy(palette.zenith)
      mat.uniforms.uHorizon.value.copy(palette.horizon)
      mat.uniforms.uGround.value.copy(palette.ground)
      mat.uniforms.uSunColor.value.copy(palette.sunColor)
      mat.uniforms.uStars.value = palette.stars
      mat.uniforms.uDisc.value = +palette.disc
    },
    setCamera,
    dispose
  }
}

export interface StudioBackdrop {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  update: (baseHex: string) => void
  setCamera: (cam: THREE.Camera) => void
  dispose: () => void
}

/** Smooth studio gradient rendered in clip space so it works identically in perspective and isometric views. */
export function createStudioBackdrop(): StudioBackdrop {
  const { mesh, mat, setCamera, dispose } = createClipSpaceBackdrop({
    name: 'cinematic-studio-backdrop',
    renderOrder: -99,
    uniforms: {
      uTop: { value: hexColor(0x2a2f3a) },
      uMid: { value: hexColor(0x1c2028) },
      uBottom: { value: hexColor(0x13161c) }
    },
    fragmentShader: /* glsl */ `
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uBottom;
      void main() {
        float y = clamp(backdropRay().y, -1.0, 1.0);
        vec3 col = mix(uBottom, uTop, smoothstep(-0.9, 0.9, y));
        col = mix(uMid, col, smoothstep(0.0, 0.5, abs(y)));
        gl_FragColor = vec4(col, 1.0);
      }
    `
  })
  return {
    mesh,
    update: (baseHex) => {
      const base = hexColor(baseHex)
      const hsl = { h: 0, s: 0, l: 0 }
      base.getHSL(hsl)
      const top = new THREE.Color().setHSL(hsl.h, hsl.s * 0.9, Math.min(0.96, hsl.l + 0.1))
      const bottom = new THREE.Color().setHSL(
        hsl.h,
        Math.min(1, hsl.s * 1.1),
        Math.max(0.03, hsl.l - 0.08)
      )
      mat.uniforms.uMid.value.copy(base)
      mat.uniforms.uTop.value.copy(top)
      mat.uniforms.uBottom.value.copy(bottom)
    },
    setCamera,
    dispose
  }
}

export function createWaterNormalTexture(): THREE.DataTexture {
  const size = 64
  const data = new Uint8Array(size * size * 4)
  const height = (x: number, y: number): number => {
    const u = (x / size) * Math.PI * 2
    const v = (y / size) * Math.PI * 2
    return (
      Math.sin(u * 2 + v) * 0.35 +
      Math.cos(v * 3 - u * 2) * 0.28 +
      Math.sin((u + v) * 4) * 0.18 +
      Math.cos((u - v * 2) * 5) * 0.12
    )
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = height(x + 1, y) - height(x - 1, y)
      const dy = height(x, y + 1) - height(x, y - 1)
      const nx = -dx * 0.65
      const ny = -dy * 0.65
      const nz = 1
      const len = Math.hypot(nx, ny, nz)
      const i = (y * size + x) * 4
      data[i] = Math.round(((nx / len) * 0.5 + 0.5) * 255)
      data[i + 1] = Math.round(((ny / len) * 0.5 + 0.5) * 255)
      data[i + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255)
      data[i + 3] = 255
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.needsUpdate = true
  return tex
}

export const CinematicGradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uToneMapping: { value: 2 }, // 0 = linear, 1 = ACES Filmic, 2 = neutral
    uExposure: { value: 1.0 },
    uContrast: { value: 0.0 },
    uSaturation: { value: 0.0 },
    uTemperature: { value: 0.0 },
    uVignette: { value: 0.15 },
    uDofMode: { value: 0 }, // 0 = off, 1 = tilt-shift band, 2 = radial focus
    uFocusPoint: { value: new THREE.Vector2(0.5, 0.5) },
    uAperture: { value: 0.0 }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform int uToneMapping;
    uniform float uExposure;
    uniform float uContrast;
    uniform float uSaturation;
    uniform float uTemperature;
    uniform float uVignette;
    uniform int uDofMode;
    uniform vec2 uFocusPoint;
    uniform float uAperture;
    varying vec2 vUv;

    vec3 acesFilm(vec3 x) {
      const float a = 2.51;
      const float b = 0.03;
      const float c = 2.43;
      const float d = 0.59;
      const float e = 0.14;
      return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
    }

    // The shoulder of Khronos PBR Neutral: block colors stay as drawn and only highlights roll off, keeping their hue.
    vec3 neutralTone(vec3 c) {
      const float start = 0.8;
      const float d = 1.0 - start;
      float peak = max(c.r, max(c.g, c.b));
      if (peak <= start) return c;
      float newPeak = 1.0 - d * d / (peak + d - start);
      return mix(vec3(newPeak), c * newPeak / peak, 1.0 / (0.15 * (peak - newPeak) + 1.0));
    }

    vec4 sampleBlur(vec2 uv, float radiusPx) {
      if (radiusPx <= 0.25) return texture2D(tDiffuse, uv);
      vec2 texel = radiusPx / max(uResolution, vec2(1.0));
      vec4 acc = texture2D(tDiffuse, uv) * 0.20;
      acc += texture2D(tDiffuse, uv + vec2( 1.0,  0.0) * texel) * 0.10;
      acc += texture2D(tDiffuse, uv + vec2(-1.0,  0.0) * texel) * 0.10;
      acc += texture2D(tDiffuse, uv + vec2( 0.0,  1.0) * texel) * 0.10;
      acc += texture2D(tDiffuse, uv + vec2( 0.0, -1.0) * texel) * 0.10;
      acc += texture2D(tDiffuse, uv + vec2( 0.707,  0.707) * texel) * 0.075;
      acc += texture2D(tDiffuse, uv + vec2(-0.707,  0.707) * texel) * 0.075;
      acc += texture2D(tDiffuse, uv + vec2( 0.707, -0.707) * texel) * 0.075;
      acc += texture2D(tDiffuse, uv + vec2(-0.707, -0.707) * texel) * 0.075;
      acc += texture2D(tDiffuse, uv + vec2( 1.6,  0.6) * texel) * 0.025;
      acc += texture2D(tDiffuse, uv + vec2(-1.6, -0.6) * texel) * 0.025;
      acc += texture2D(tDiffuse, uv + vec2(-0.6,  1.6) * texel) * 0.025;
      acc += texture2D(tDiffuse, uv + vec2( 0.6, -1.6) * texel) * 0.025;
      return acc;
    }

    void main() {
      float blur = 0.0;
      if (uDofMode == 1 && uAperture > 0.001) {
        float dist = abs(vUv.y - uFocusPoint.y);
        blur = smoothstep(0.10, 0.45, dist) * uAperture * 8.5;
      } else if (uDofMode == 2 && uAperture > 0.001) {
        float aspect = uResolution.x / max(uResolution.y, 1.0);
        vec2 delta = (vUv - uFocusPoint) * vec2(aspect, 1.0);
        blur = smoothstep(0.14, 0.62, length(delta)) * uAperture * 8.5;
      }

      vec4 tex = sampleBlur(vUv, blur);
      vec3 col = tex.rgb * uExposure;

      // Subtle warm/cool color temperature shift
      col.r *= 1.0 + uTemperature * 0.22;
      col.b *= 1.0 - uTemperature * 0.22;

      if (uToneMapping == 1) {
        col = acesFilm(col);
      } else if (uToneMapping == 2) {
        col = neutralTone(col);
      } else {
        col = clamp(col, 0.0, 1.0);
      }

      // Contrast (keep pure black shadow pixels pure black even at negative contrast)
      float hasLight = step(0.0001, max(col.r, max(col.g, col.b)));
      col = mix(vec3(0.0), clamp((col - 0.5) * (1.0 + uContrast) + 0.5, 0.0, 1.0), hasLight);

      // Saturation
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = clamp(mix(vec3(luma), col, 1.0 + uSaturation), 0.0, 1.0);

      // Vignette
      if (uVignette > 0.001) {
        vec2 centered = vUv - 0.5;
        float vig = smoothstep(0.32, 0.88, length(centered));
        col *= 1.0 - vig * uVignette * 0.75;
      }

      gl_FragColor = vec4(col, tex.a);
    }
  `
}
