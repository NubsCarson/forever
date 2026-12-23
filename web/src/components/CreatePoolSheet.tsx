import { useEffect, useId, useState, type FormEvent } from 'react'
import type { CreatePoolInput, PoolCategory } from '@/lib/types'
import { OledSheet } from './OledSheet'

interface CreatePoolSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreatePool: (input: CreatePoolInput) => Promise<void>
}

const CATEGORIES: readonly PoolCategory[] = ['Video', 'Music', 'Model', 'Archive']

const DEADLINE_OPTIONS = [
  { label: '24h', hours: 24 },
  { label: '3d', hours: 72 },
  { label: '7d', hours: 168 },
  { label: '14d', hours: 336 },
] as const

function estimatePoolTargetCents(fileSizeMb: number): number {
  const safeMb = Math.min(2000, Math.max(10, Number.isFinite(fileSizeMb) ? fileSizeMb : 10))
  const rawCents = Math.round(safeMb * 38)
  return Math.max(500, Math.round(rawCents / 100) * 100)
}

export function CreatePoolSheet({
  open,
  onOpenChange,
  onCreatePool,
}: CreatePoolSheetProps) {
  const titleId = useId()
  const descId = useId()
  const sizeId = useId()

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [category, setCategory] = useState<PoolCategory>('Video')
  const [fileSizeMb, setFileSizeMb] = useState(120)
  const [deadlineHours, setDeadlineHours] = useState(72)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setError(null)
    }
  }, [open])

  const targetCents = estimatePoolTargetCents(fileSizeMb)
  const targetDollars = (targetCents / 100).toFixed(0)

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const cleanTitle = title.trim()
    const cleanDesc = description.trim()
    if (cleanTitle.length < 3) {
      setError('Title must be at least 3 characters.')
      return
    }
    if (cleanDesc.length < 10) {
      setError('Description must be at least 10 characters.')
      return
    }
    setError(null)
    setSubmitting(true)
    try {
      await onCreatePool({
        title: cleanTitle,
        description: cleanDesc,
        category,
        fileSizeMb: Math.min(2000, Math.max(10, Math.round(fileSizeMb))),
        deadlineHours,
      })
      setTitle('')
      setDescription('')
      setCategory('Video')
      setFileSizeMb(120)
      setDeadlineHours(72)
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create pool right now.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <OledSheet open={open} ariaLabel="New Pool" onOpenChange={onOpenChange} zIndexClass="z-50">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="mx-auto flex h-full w-full max-w-[600px] flex-col bg-black"
      >
        <header
          className="shrink-0 border-b border-[#2f3336] bg-black"
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
        >
          <div className="flex h-[52px] items-center justify-between gap-2 px-4">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="inline-flex min-h-[44px] items-center px-1 text-[16px] font-normal text-[#e7e9ea] transition-colors hover:text-white"
            >
              Cancel
            </button>

            <h2 className="truncate text-[17px] font-bold tracking-tight text-[#e7e9ea]">
              New Pool
            </h2>

            <button
              type="submit"
              disabled={submitting || title.trim().length < 3 || description.trim().length < 10}
              className="inline-flex min-h-[34px] items-center justify-center rounded-full bg-[#eff3f4] px-4 text-[14px] font-bold text-black transition-opacity hover:bg-white disabled:opacity-40"
            >
              {submitting ? 'Creating...' : 'Create'}
            </button>
          </div>
        </header>

        <div
          className="forever-scroller min-h-0 flex-1 overflow-y-auto px-4 pt-4"
          style={{ paddingBottom: 'max(2rem, env(safe-area-inset-bottom, 0px))' }}
        >
          <div className="flex flex-col gap-4">
            <p className="text-[13.5px] leading-snug text-[#71767b]">
              Crowdfund a large file together. Every pledge is 100% refundable if the goal is not met.
            </p>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={titleId} className="text-[13px] font-medium text-[#71767b]">
                Title
              </label>
              <input
                id={titleId}
                type="text"
                minLength={3}
                maxLength={120}
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Live Concert Cut, Lossless Pack, Dataset..."
                className="min-h-[46px] w-full rounded-xl border border-[#2f3336] bg-[#16181c] px-3.5 text-[15px] text-[#e7e9ea] outline-none placeholder:text-[#71767b] focus:border-[#1d9bf0]"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor={descId} className="text-[13px] font-medium text-[#71767b]">
                  Description
                </label>
                <span className="text-[12px] text-[#71767b] tabular-nums">
                  {description.length}/600
                </span>
              </div>
              <textarea
                id={descId}
                rows={4}
                minLength={10}
                maxLength={600}
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What is included in this file and why the community wants it..."
                className="w-full resize-none rounded-xl border border-[#2f3336] bg-[#16181c] px-3.5 py-2.5 text-[15px] leading-snug text-[#e7e9ea] outline-none placeholder:text-[#71767b] focus:border-[#1d9bf0]"
              />
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-[13px] font-medium text-[#71767b]">Category</span>
              <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Pool category">
                {CATEGORIES.map((cat) => {
                  const active = category === cat
                  return (
                    <button
                      key={cat}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setCategory(cat)}
                      className={`min-h-[36px] rounded-full text-[12.5px] font-semibold transition-colors ${
                        active
                          ? 'bg-[#eff3f4] text-black'
                          : 'border border-[#2f3336] bg-[#16181c] text-[#e7e9ea] hover:border-[#71767b]'
                      }`}
                    >
                      {cat}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="flex flex-col gap-2.5 rounded-2xl border border-[#2f3336] bg-[#16181c] p-4">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={sizeId} className="text-[13px] font-medium text-[#71767b]">
                  File size (10 to 2000 MB)
                </label>
                <span className="text-[14px] font-bold text-[#e7e9ea] tabular-nums">
                  {fileSizeMb} MB
                </span>
              </div>

              <input
                id={sizeId}
                type="range"
                min={10}
                max={2000}
                step={10}
                value={fileSizeMb}
                onChange={(e) => setFileSizeMb(Number(e.target.value))}
                className="w-full accent-[#1d9bf0]"
              />

              <div className="flex items-center justify-between gap-2 text-[13px]">
                <span className="text-[#71767b]">Estimated funding goal</span>
                <span className="font-bold text-[#e7e9ea] tabular-nums">${targetDollars}</span>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-[13px] font-medium text-[#71767b]">Funding window</span>
              <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Pool deadline">
                {DEADLINE_OPTIONS.map((opt) => {
                  const active = deadlineHours === opt.hours
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setDeadlineHours(opt.hours)}
                      className={`min-h-[36px] rounded-full text-[12.5px] font-semibold tabular-nums transition-colors ${
                        active
                          ? 'bg-[#eff3f4] text-black'
                          : 'border border-[#2f3336] bg-[#16181c] text-[#e7e9ea] hover:border-[#71767b]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
            </div>

            {error && (
              <p role="alert" className="text-[13px] font-medium text-[#f4212e]">
                {error}
              </p>
            )}
          </div>
        </div>
      </form>
    </OledSheet>
  )
}
