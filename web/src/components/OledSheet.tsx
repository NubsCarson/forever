import { useEffect, type ReactNode } from 'react'

interface OledSheetProps {
  open: boolean
  ariaLabel: string
  onOpenChange: (open: boolean) => void
  zIndexClass?: string
  children: ReactNode
}

export function OledSheet({
  open,
  ariaLabel,
  onOpenChange,
  zIndexClass = 'z-50',
  children,
}: OledSheetProps) {
  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onOpenChange(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, onOpenChange])

  if (!open) return null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      className={`absolute inset-0 ${zIndexClass} flex flex-col overflow-hidden bg-black text-[#e7e9ea]`}
    >
      {children}
    </div>
  )
}
