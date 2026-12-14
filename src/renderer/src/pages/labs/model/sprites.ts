// Matches tools/prefab_index.py (6 cols × 180 px cells). build:// sends CORS headers so toDataURL() stays untainted.
import { useQuery } from '@tanstack/react-query'

const sheets = new Map<string, Promise<HTMLImageElement>>()

function load(src: string): Promise<HTMLImageElement> {
  let p = sheets.get(src)
  if (!p) {
    p = new Promise((resolve, reject) => {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => resolve(img)
      img.onerror = () => {
        sheets.delete(src)
        reject(new Error(`Can’t load ${src}`))
      }
      img.src = src
    })
    sheets.set(src, p)
  }
  return p
}

export const cellOrigin = (index: number, cell: number, cols: number): [number, number] => [
  (index % cols) * cell,
  Math.floor(index / cols) * cell
]

async function crop(src: string, index: number, cell: number, cols: number): Promise<string> {
  const img = await load(src)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = cell
  const [x, y] = cellOrigin(index, cell, cols)
  canvas.getContext('2d')!.drawImage(img, x, y, cell, cell, 0, 0, cell, cell)
  return canvas.toDataURL('image/png')
}

export function useSpriteCell(src: string, index: number, cell = 180, cols = 6): string | null {
  return (
    useQuery({
      queryKey: ['sprite', src, index, cell, cols],
      queryFn: () => crop(src, index, cell, cols),
      staleTime: Infinity
    }).data ?? null
  )
}
