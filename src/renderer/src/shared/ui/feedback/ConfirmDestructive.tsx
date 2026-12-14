import { useId, useState, type ReactElement, type ReactNode } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/shared/ui/primitives/alert-dialog'
import { Input } from '@/shared/ui/primitives/input'

export function ConfirmDestructive({
  open,
  onOpenChange,
  title,
  children,
  action = 'Delete',
  confirmText,
  onConfirm,
  onCloseAutoFocus
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  children: ReactNode
  action?: string
  confirmText?: string
  onConfirm: () => void
  onCloseAutoFocus?: React.ComponentProps<typeof AlertDialogContent>['onCloseAutoFocus']
}): ReactElement {
  const [typed, setTyped] = useState('')
  const id = useId()
  const locked = confirmText !== undefined && typed.trim() !== confirmText
  return (
    <AlertDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) setTyped('')
        onOpenChange(o)
      }}
    >
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-balance">{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-base text-fg-secondary">{children}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {confirmText !== undefined && (
          <form
            className="flex flex-col gap-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              if (locked) return
              onConfirm()
              onOpenChange(false)
              setTyped('')
            }}
          >
            <label htmlFor={id} className="text-base text-fg-secondary">
              Type <span className="font-mono text-fg select-text">{confirmText}</span> to confirm
            </label>
            <Input
              id={id}
              value={typed}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setTyped(e.target.value)}
              className="h-(--density-control) font-mono"
            />
          </form>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={locked}
            onClick={() => {
              onConfirm()
              setTyped('')
            }}
          >
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
