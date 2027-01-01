import { useEffect, useRef, type ReactNode } from 'react'

interface OledSheetProps {
  open: boolean
  ariaLabel: string
  onOpenChange: (open: boolean) => void
  zIndexClass?: string
  size?: 'default' | 'compact'
  children: ReactNode
}

function isPointerOutsideDialog(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect()
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  )
}

export function OledSheet({
  open,
  ariaLabel,
  onOpenChange,
  size = 'default',
  children,
}: OledSheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleClose = () => {
      dialog.returnValue = ''
      onOpenChangeRef.current(false)
    }

    dialog.addEventListener('close', handleClose)

    // Light-dismiss fallback for browsers without native <dialog closedby="any">
    let removePointerListeners: (() => void) | null = null
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false
      const handlePointerDown = (event: PointerEvent) => {
        pressedOutside = isPointerOutsideDialog(event, dialog)
      }
      const handlePointerUp = (event: PointerEvent) => {
        if (pressedOutside && isPointerOutsideDialog(event, dialog) && dialog.open) {
          dialog.close()
        }
        pressedOutside = false
      }
      dialog.addEventListener('pointerdown', handlePointerDown)
      dialog.addEventListener('pointerup', handlePointerUp)
      removePointerListeners = () => {
        dialog.removeEventListener('pointerdown', handlePointerDown)
        dialog.removeEventListener('pointerup', handlePointerUp)
      }
    }

    return () => {
      dialog.removeEventListener('close', handleClose)
      removePointerListeners?.()
    }
  }, [])

  const desktopSizeClasses =
    size === 'compact'
      ? 'md:h-auto md:max-h-[min(84dvh,640px)] md:w-[min(460px,calc(100dvw-2rem))] md:max-w-[460px]'
      : 'md:h-[min(86dvh,740px)] md:max-h-[min(86dvh,740px)] md:w-[min(580px,calc(100dvw-2rem))] md:max-w-[580px]'

  return (
    <dialog
      ref={dialogRef}
      aria-label={ariaLabel}
      {...({ closedby: 'any' } as Record<string, string>)}
      className={`m-0 h-dvh max-h-dvh w-full max-w-none flex-col overflow-hidden border-0 bg-black p-0 text-[#e7e9ea] open:flex md:m-auto ${desktopSizeClasses} md:rounded-2xl md:border md:border-[#2f3336] md:shadow-[0_24px_80px_-16px_rgb(0_0_0/0.92)]`}
    >
      {open ? children : null}
    </dialog>
  )
}
