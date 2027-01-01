import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Ban, Check, Flag, Link2 } from 'lucide-react'
import type { FeedPostView, ReportReason, ReportTargetType, UserProfile } from '@/lib/types'

export type ModerationMenuTarget =
  | { kind: 'post'; post: FeedPostView }
  | { kind: 'profile'; profile: UserProfile }

const REPORT_REASONS: readonly { id: ReportReason; label: string }[] = [
  { id: 'spam', label: 'Spam' },
  { id: 'harassment', label: 'Harassment or abuse' },
  { id: 'illegal', label: 'Illegal content' },
  { id: 'impersonation', label: 'Impersonation' },
  { id: 'other', label: 'Other' },
]

function isPointerOutsideDialog(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect()
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  )
}

export function ModerationMenuSheet({
  target,
  myHandle,
  blockedHandles,
  onClose,
  onCopyLink,
  onSubmitReport,
  onBlockHandle,
  onUnblockHandle,
}: {
  target: ModerationMenuTarget | null
  myHandle: string | null
  blockedHandles: string[]
  onClose: () => void
  onCopyLink: (target: ModerationMenuTarget) => void
  onSubmitReport: (params: {
    targetType: ReportTargetType
    targetId: string
    reason: ReportReason
    details?: string
  }) => Promise<void>
  onBlockHandle: (handle: string) => Promise<void>
  onUnblockHandle: (handle: string) => Promise<void>
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const [step, setStep] = useState<'actions' | 'report'>('actions')
  const [reason, setReason] = useState<ReportReason>('spam')
  const [details, setDetails] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (target) {
      setStep('actions')
      setReason('spam')
      setDetails('')
      setBusy(false)
      setError(null)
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
  }, [target])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleClose = () => {
      dialog.returnValue = ''
      onCloseRef.current()
    }

    dialog.addEventListener('close', handleClose)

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

  const targetHandle = target
    ? target.kind === 'post'
      ? target.post.authorHandle
      : target.profile.handle
    : ''
  const isOwnTarget = Boolean(
    target && myHandle && myHandle.toLowerCase() === targetHandle.toLowerCase(),
  )
  const isBlocked = Boolean(
    target && blockedHandles.some((h) => h.toLowerCase() === targetHandle.toLowerCase()),
  )

  const handleToggleBlock = async () => {
    if (!target || busy || isOwnTarget) return
    setBusy(true)
    setError(null)
    try {
      if (isBlocked) {
        await onUnblockHandle(targetHandle)
      } else {
        await onBlockHandle(targetHandle)
      }
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update block setting right now.')
    } finally {
      setBusy(false)
    }
  }

  const handleReportSubmit = async () => {
    if (!target || busy) return
    setBusy(true)
    setError(null)
    try {
      await onSubmitReport({
        targetType: target.kind === 'post' ? 'post' : 'user',
        targetId: target.kind === 'post' ? target.post.id : target.profile.handle,
        reason,
        ...(details.trim() ? { details: details.trim() } : {}),
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit report right now.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label={step === 'actions' ? 'More options' : 'Submit report'}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="mt-auto mb-0 mx-auto w-full max-w-[600px] flex-col overflow-hidden rounded-t-3xl border-t border-x border-[#2f3336] bg-black p-0 text-[#e7e9ea] open:flex md:m-auto md:w-[min(420px,calc(100dvw-2rem))] md:max-w-[420px] md:rounded-2xl md:border md:shadow-[0_24px_80px_-16px_rgb(0_0_0/0.92)]"
    >
      {target && (
        <div style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 0px))' }}>
          <div className="flex justify-center pt-2.5 pb-1 md:hidden">
            <span aria-hidden="true" className="h-1 w-9 rounded-full bg-[#2f3336]" />
          </div>

          {step === 'actions' ? (
            <div className="px-4 pt-2 pb-2">
              <div className="divide-y divide-[#2f3336]">
                <button
                  type="button"
                  onClick={() => {
                    onCopyLink(target)
                    onClose()
                  }}
                  className="flex min-h-[52px] w-full items-center gap-3.5 text-left text-[15px] font-semibold text-[#e7e9ea] transition-colors hover:text-white"
                >
                  <Link2 className="size-5 shrink-0 text-[#71767b]" aria-hidden="true" />
                  <span>Copy link</span>
                </button>

                {!isOwnTarget && (
                  <button
                    type="button"
                    onClick={() => {
                      setError(null)
                      setStep('report')
                    }}
                    className="flex min-h-[52px] w-full items-center gap-3.5 text-left text-[15px] font-semibold text-[#e7e9ea] transition-colors hover:text-white"
                  >
                    <Flag className="size-5 shrink-0 text-[#71767b]" aria-hidden="true" />
                    <span>{target.kind === 'post' ? 'Report post' : `Report ${targetHandle}`}</span>
                  </button>
                )}

                {!isOwnTarget && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleToggleBlock()}
                    className="flex min-h-[52px] w-full items-center gap-3.5 text-left text-[15px] font-semibold text-[#f4212e] transition-opacity hover:opacity-90 disabled:opacity-45"
                  >
                    <Ban className="size-5 shrink-0" aria-hidden="true" />
                    <span>
                      {busy
                        ? 'Updating...'
                        : isBlocked
                          ? `Unblock ${targetHandle}`
                          : `Block ${targetHandle}`}
                    </span>
                  </button>
                )}
              </div>

              {error && (
                <p role="alert" className="mt-2 text-[13px] font-medium text-[#f4212e]">
                  {error}
                </p>
              )}

              <button
                type="button"
                onClick={onClose}
                className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center rounded-full border border-[#2f3336] bg-black text-[15px] font-bold text-[#e7e9ea] transition-colors hover:bg-[#16181c]"
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="px-4 pt-2 pb-2">
              <div className="flex items-center gap-2 pb-2">
                <button
                  type="button"
                  aria-label="Back to options"
                  onClick={() => {
                    setError(null)
                    setStep('actions')
                  }}
                  className="inline-flex size-9 items-center justify-center rounded-full text-[#e7e9ea] transition-colors hover:bg-[#16181c]"
                >
                  <ArrowLeft className="size-5" aria-hidden="true" />
                </button>
                <h3 className="text-[16px] font-bold text-[#e7e9ea]">
                  {target.kind === 'post' ? 'Report post' : `Report ${targetHandle}`}
                </h3>
              </div>

              <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Report reason">
                {REPORT_REASONS.map((option) => {
                  const selected = reason === option.id
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setReason(option.id)}
                      className={`flex min-h-[44px] w-full items-center justify-between rounded-xl border px-3.5 text-left text-[14.5px] font-medium transition-colors ${
                        selected
                          ? 'border-[#1d9bf0] bg-[#16181c] text-[#e7e9ea]'
                          : 'border-[#2f3336] bg-black text-[#e7e9ea] hover:bg-[#16181c]/60'
                      }`}
                    >
                      <span>{option.label}</span>
                      {selected && <Check className="size-4 text-[#1d9bf0]" aria-hidden="true" />}
                    </button>
                  )
                })}
              </div>

              <textarea
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                maxLength={500}
                rows={2}
                placeholder="Optional details for reviewers"
                aria-label="Optional report details"
                className="mt-3 w-full resize-none rounded-xl border border-[#2f3336] bg-[#16181c] px-3.5 py-2.5 text-[14px] text-[#e7e9ea] outline-none placeholder:text-[#71767b] focus:border-[#1d9bf0]"
              />

              {error && (
                <p role="alert" className="mt-2 text-[13px] font-medium text-[#f4212e]">
                  {error}
                </p>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReportSubmit()}
                className="mt-3 inline-flex min-h-[46px] w-full items-center justify-center rounded-full bg-[#f4212e] text-[15px] font-bold text-white transition-opacity hover:opacity-95 disabled:opacity-45"
              >
                {busy ? 'Submitting...' : 'Submit Report'}
              </button>
            </div>
          )}
        </div>
      )}
    </dialog>
  )
}
