import type { ReactElement } from 'react'
import { FolderPlus } from 'lucide-react'
import type { ShaderPackInfo } from '@shared/api'
import { Tip } from '@/shared/ui/common/Tip'
import { Button } from '@/shared/ui/primitives/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/shared/ui/primitives/select'
import type { ShaderPackStatus } from '../model/shader-packs'

const NONE = 'none'

export function ShaderPackField({
  packs,
  value,
  status,
  onChange,
  onAdd
}: {
  packs: readonly ShaderPackInfo[]
  value: string | null
  status: ShaderPackStatus
  onChange: (path: string | null) => void
  onAdd: () => void
}): ReactElement {
  // a pack that is gone stays named, so its error makes sense
  const gone = value && !packs.some((p) => p.path === value)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <Select value={value ?? NONE} onValueChange={(v) => onChange(v === NONE ? null : v)}>
          <SelectTrigger size="sm" aria-label="Shader pack" className="min-w-0 flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>None (studio look)</SelectItem>
            {packs.map((pack) => (
              <SelectItem key={pack.path} value={pack.path}>
                {pack.name}
              </SelectItem>
            ))}
            {gone && <SelectItem value={value}>{value.split(/[\\/]/).pop()}</SelectItem>}
          </SelectContent>
        </Select>
        <Tip label="Add a shader pack (.zip)">
          <Button size="icon-sm" variant="outline" aria-label="Add a shader pack" onClick={onAdd}>
            <FolderPlus aria-hidden="true" />
          </Button>
        </Tip>
      </div>
      {status.error ? (
        <p role="alert" className="text-xs break-words text-danger-text">
          {status.error}
        </p>
      ) : (
        <p className="text-xs text-fg-muted">
          {!value
            ? packs.length
              ? 'Iris and OptiFine packs from your launchers.'
              : 'No packs found in your launchers. Add an Iris or OptiFine pack (.zip).'
            : `The pack draws the sky, light, shadows and colors, always in perspective.${
                status.skipped
                  ? ` ${status.skipped} of its effects ${status.skipped === 1 ? 'needs a feature' : 'need features'} this app cannot run.`
                  : ''
              }`}
        </p>
      )}
    </div>
  )
}
