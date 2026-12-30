import { expect, it, vi } from 'vitest'

vi.mock('@/shared/api/studio', () => ({ studio: {}, queryClient: {} }))

import { pictureLabel } from './pictures'

it.each([
  ['builds/keep/out/v1_pictures/golden-hour.png', 'Golden hour'],
  ['builds/keep/out/v1_pictures/golden-hour-2.webp', 'Golden hour 2'],
  ['builds/keep/out/v1_pictures/iso_se-3.jpg', 'Southeast 3'],
  ['builds/keep/out/v1_3d/eye_s.png', 'Eye (south)'],
  ['builds/keep/out/v1_3d/preview.png', 'Gallery thumbnail']
])('names %s “%s”', (path, label) => expect(pictureLabel(path)).toBe(label))
