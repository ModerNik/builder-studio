import { useId, useState, type ReactElement, type ReactNode } from 'react'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/shared/ui/primitives/alert-dialog'
import { Button } from '@/shared/ui/primitives/button'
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
  /** Return the promise of slow work: the dialog stays open, busy, until it settles. */
  onConfirm: () => void | Promise<unknown>
  onCloseAutoFocus?: React.ComponentProps<typeof AlertDialogContent>['onCloseAutoFocus']
}): ReactElement {
  const [typed, setTyped] = useState('')
  const id = useId()
  const [busy, setBusy] = useState(false)
  const locked = confirmText !== undefined && typed.trim() !== confirmText
  const setOpen = (o: boolean): void => {
    if (!o) setTyped('')
    onOpenChange(o)
  }
  const confirm = (): void => {
    if (locked || busy) return
    const result = onConfirm()
    if (!(result instanceof Promise)) return setOpen(false)
    setBusy(true)
    void result.finally(() => {
      setBusy(false)
      setOpen(false)
    })
  }
  return (
    <AlertDialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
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
              confirm()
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
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={locked} loading={busy} onClick={confirm}>
            {action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
