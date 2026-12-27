import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import { useBuilds, useShow } from '@/entities/build/model/builds'

/** Opens a version in the 3D view with these parts selected. */
export function useShowParts(): (version: string, names: string[]) => void {
  const navigate = useNavigate()
  const builds = useBuilds().data
  return (version, names) => {
    const build = builds?.find((b) => b.versions.some((v) => v.path === version))
    if (!build) {
      toast.info('This version is no longer in the build.')
      return
    }
    useShow.setState({ path: version, compare: null, parts: names, t: Date.now() })
    void navigate({ to: '/build/$name', params: { name: build.name } })
  }
}
