import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import type { ProjectPicture } from '@shared/api'
import { studio } from '@/shared/api/studio'
import { renderLabel } from './workspace'

/** The pictures a saved version has: the ones kept from Render Studio and the engine's views of it. */
export const usePictures = (
  build: string,
  version: string | null | undefined
): UseQueryResult<ProjectPicture[]> =>
  useQuery({
    queryKey: ['pictures', build, version],
    queryFn: () => studio.pictures.list(build, version!),
    enabled: !!build && !!version
  })

/** "golden-hour-2.png" from Render Studio is "Golden hour 2"; the engine's views keep their view names. */
export function pictureLabel(path: string): string {
  if (/_3d\/preview\.\w+$/.test(path)) return 'Gallery thumbnail'
  const name = /([^/]+?)(?:-(\d+))?\.\w+$/.exec(path)
  const label = renderLabel(name?.[1] ?? path).replaceAll('-', ' ')
  return name?.[2] ? `${label} ${name[2]}` : label
}
