// Kept outside lib/render/ so `npm run build:renderer-lib` stays free of app-specific imports.
import * as THREE from 'three'
import type { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { cssColor } from '@/shared/lib/theme'
import { resourceUrl } from '@/shared/lib/urls'
import {
  acquireResources,
  loadResources,
  releaseResources,
  type BlockColorMap,
  type Resources
} from './render'

export async function loadPack(url: string): Promise<Resources> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`texture pack: ${res.status}`)
  return loadResources(await res.arrayBuffer())
}

export function acquirePack(url: string): Promise<Resources> {
  return acquireResources(`pack:${url}`, () => loadPack(url))
}

export function releasePack(url: string): void {
  releaseResources(`pack:${url}`)
}

export async function fetchBlockColors(): Promise<BlockColorMap | null> {
  try {
    const r = await fetch(resourceUrl('lib/mcb/data/block_colors.json'))
    return r.ok ? ((await r.json()) as { colors: BlockColorMap }).colors : null
  } catch {
    return null
  }
}

export function applyAxisColors(controls: TransformControls): void {
  const color = (token: string): THREE.Color =>
    new THREE.Color().setStyle(cssColor(token), THREE.LinearSRGBColorSpace)
  controls.setColors(color('--axis-x'), color('--axis-y'), color('--axis-z'), color('--focus-ring'))
}
