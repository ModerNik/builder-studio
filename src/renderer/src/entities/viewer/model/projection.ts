import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

export type Projection = 'perspective' | 'isometric'

interface ProjectionState {
  projection: Projection
  freeCamera: boolean
}

export const useProjection = create<ProjectionState>()(
  persist((): ProjectionState => ({ projection: 'isometric', freeCamera: false }), {
    name: 'viewer-projection',
    storage: createJSONStorage(() => sessionStorage)
  })
)

// The free camera flies in perspective only: isometric turns it off, and it turns perspective on.
export const setPerspective = (on: boolean): void =>
  void useProjection.setState(
    on ? { projection: 'perspective' } : { projection: 'isometric', freeCamera: false }
  )
export const setFreeCamera = (on: boolean): void =>
  void useProjection.setState(
    on ? { projection: 'perspective', freeCamera: true } : { freeCamera: false }
  )
