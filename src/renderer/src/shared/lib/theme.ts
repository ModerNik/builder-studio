// The theme on screen is the dark class on <html> (the app sets it from public/theme.js), and token colours
// for code that needs a JS colour (three.js, canvas). Nothing touches the DOM at import, so it renders on a server.
import { useSyncExternalStore } from 'react'

const subscribe = (onChange: () => void): (() => void) => {
  const watch = new MutationObserver(onChange)
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  return () => watch.disconnect()
}
const current = (): 'dark' | 'light' =>
  document.documentElement.classList.contains('dark') ? 'dark' : 'light'

/** The theme on screen; re-renders when it changes. Server renders assume dark, the default theme. */
export const useResolvedTheme = (): 'dark' | 'light' =>
  useSyncExternalStore(subscribe, current, () => 'dark')

let pixel: CanvasRenderingContext2D | null = null
/** A token's current value as `rgb(r,g,b)` (three.js cannot parse oklch); call again after a theme change. */
export function cssColor(token: string): string {
  pixel ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  pixel.clearRect(0, 0, 1, 1)
  pixel.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(token).trim()
  pixel.fillRect(0, 0, 1, 1)
  const [r, g, b] = pixel.getImageData(0, 0, 1, 1).data
  return `rgb(${r},${g},${b})`
}
