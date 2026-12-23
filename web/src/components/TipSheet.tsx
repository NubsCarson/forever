import { useEffect, useId, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import type { TipAmountCents, UserProfile } from '@/lib/types'
import { OledSheet } from './OledSheet'
import { formatCentsUsd } from './PostCard'
import { UserAvatar } from './UserAvatar'

const TIP_OPTIONS: readonly { label: string; cents: TipAmountCents }[] = [
  { label: '$2', cents: 200 },
  { label: '$5', cents: 500 },
  { label: '$10', cents: 1000 },
  { label: '$25', cents: 2500 },
]

interface TipSheetProps {
  open: boolean
  creator: UserProfile | null
  extraCreditsDisplay: string
  onOpenChange: (open: boolean) => void
  onSendTip: (handle: string, amountCents: TipAmountCents, note?: string) => Promise<void>
}

export function TipSheet({
  open,
  creator,
  extraCreditsDisplay,
  onOpenChange,
  onSendTip,
}: TipSheetProps) {
  const noteId = useId()
  const [selectedCents, setSelectedCents] = useState<TipAmountCents>(500)
  const [note, setNote] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setSelectedCents(500)
      setNote('')
      setError(null)
    }
  }, [open, creator?.handle])

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!creator || submitting) return
    setError(null)
    setSubmitting(true)
    try {
      await onSendTip(creator.handle, selectedCents, note.trim() || undefined)
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send tip right now.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <OledSheet open={open} ariaLabel="Send a tip" onOpenChange={onOpenChange} zIndexClass="z-[55]">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="mx-auto flex h-full w-full max-w-[600px] flex-col bg-black"
      >
        <header
          className="shrink-0 border-b border-[#2f3336] bg-black"
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
        >
          <div className="flex h-[52px] items-center justify-between px-2">
            <button
              type="button"
              aria-label="Close tip sheet"
              onClick={() => onOpenChange(false)}
              className="inline-flex size-11 items-center justify-center rounded-full text-[#e7e9ea] transition-colors hover:bg-[#16181c]"
            >
              <X className="size-5" aria-hidden="true" />
            </button>

            <h2 className="text-[17px] font-bold tracking-tight text-[#e7e9ea]">Tip</h2>

            <span className="size-11 shrink-0" aria-hidden="true" />
          </div>
        </header>

        <div className="forever-scroller min-h-0 flex-1 overflow-y-auto px-4 pt-5 pb-6">
          {creator && (
            <div className="flex items-center gap-3 rounded-2xl border border-[#2f3336] bg-[#16181c] p-4">
              <UserAvatar src={creator.avatarUrl} name={creator.displayName} size="lg" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[16px] font-bold text-[#e7e9ea]">
                  {creator.displayName}
                </p>
                <p className="truncate text-[13.5px] text-[#71767b]">{creator.handle}</p>
                <p className="mt-1 text-[12.5px] text-[#71767b]">
                  90% goes directly to {creator.displayName}. Available credits:{' '}
                  <strong className="font-semibold text-[#e7e9ea] tabular-nums">
                    {extraCreditsDisplay}
                  </strong>
                </p>
              </div>
            </div>
          )}

          <div className="mt-5">
            <p className="text-[13px] font-medium text-[#71767b]">Choose amount</p>
            <div
              role="radiogroup"
              aria-label="Tip amount"
              className="mt-2 grid grid-cols-4 gap-2"
            >
              {TIP_OPTIONS.map((opt) => {
                const selected = opt.cents === selectedCents
                return (
                  <button
                    key={opt.cents}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => {
                      setSelectedCents(opt.cents)
                      setError(null)
                    }}
                    className={`flex min-h-[48px] items-center justify-center rounded-xl border text-[16px] font-bold tabular-nums transition-colors ${
                      selected
                        ? 'border-[#1d9bf0] bg-[#16181c] text-white'
                        : 'border-[#2f3336] bg-black text-[#e7e9ea] hover:bg-[#16181c]'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="mt-5 flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor={noteId} className="text-[13px] font-medium text-[#71767b]">
                Add a note (optional)
              </label>
              <span className="text-[12px] text-[#71767b] tabular-nums">{note.length}/140</span>
            </div>
            <textarea
              id={noteId}
              rows={3}
              maxLength={140}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Say thanks..."
              className="w-full resize-none rounded-xl border border-[#2f3336] bg-[#16181c] px-3.5 py-2.5 text-[15px] leading-snug text-[#e7e9ea] outline-none placeholder:text-[#71767b] focus:border-[#1d9bf0]"
            />
          </div>

          {error && (
            <p role="alert" className="mt-4 text-[13px] font-medium text-[#f4212e]">
              {error}
            </p>
          )}
        </div>

        <footer
          className="shrink-0 border-t border-[#2f3336] bg-black px-4 pt-3"
          style={{ paddingBottom: 'max(0.875rem, env(safe-area-inset-bottom, 0px))' }}
        >
          <button
            type="submit"
            disabled={!creator || submitting}
            className="inline-flex min-h-[48px] w-full items-center justify-center rounded-full bg-[#eff3f4] px-5 text-[15px] font-bold text-black transition-opacity hover:bg-white disabled:opacity-40"
          >
            {submitting ? 'Sending...' : `Send ${formatCentsUsd(selectedCents)} Tip`}
          </button>
        </footer>
      </form>
    </OledSheet>
  )
}
