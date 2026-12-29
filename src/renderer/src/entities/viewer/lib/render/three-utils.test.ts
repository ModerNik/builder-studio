import * as THREE from 'three'
import { expect, it } from 'vitest'
import { preventAtlasSeams } from './three-utils'

it('samples the atlas at the centroid in both shader stages', () => {
  const mat = new THREE.MeshLambertMaterial()
  const { vertexShader, fragmentShader } = THREE.ShaderLib.lambert
  const shader = { vertexShader, fragmentShader } as THREE.WebGLProgramParametersWithUniforms
  preventAtlasSeams(mat)
  mat.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
  // a three.js update that renames the varying would bring the seams back without an error
  expect(shader.vertexShader).toContain('centroid varying vec2 vMapUv')
  expect(shader.fragmentShader).toContain('centroid varying vec2 vMapUv')
})
