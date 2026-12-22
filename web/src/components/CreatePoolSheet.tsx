import { useEffect, useId, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import type { CreatePoolInput, PoolCategory } from '@/lib/types'

interface CreatePoolSheetProps {
  open: boolean
  inline?: boolean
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
  inline = false,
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
    <GlassDialog open={open} onOpenChange={onOpenChange} modal={inline ? 'trap-focus' : true}>
      <GlassDialogContent
        inline={inline}
        className="w-[min(24.5rem,calc(100%-1.5rem))] max-h-[84dvh] gap-3 rounded-[28px] px-4 pt-4 pb-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <GlassDialogTitle className="text-[17px] leading-tight font-semibold tracking-tight">
              New Pool
            </GlassDialogTitle>
            <GlassDialogDescription className="mt-0.5 text-[12px] leading-snug opacity-65">
              Crowdfund a large file together. 100% refundable if unmet.
            </GlassDialogDescription>
          </div>
          <button
            type="button"
            aria-label="Close new pool sheet"
            onClick={() => onOpenChange(false)}
            className="inline-flex min-h-[38px] min-w-[38px] shrink-0 items-center justify-center rounded-full bg-white/10 transition-colors hover:bg-white/16"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-0.5"
        >
          <div className="flex flex-col gap-1">
            <label htmlFor={titleId} className="text-[12px] font-medium text-white/75">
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
              className="min-h-[40px] w-full rounded-xl border border-white/12 bg-white/[0.04] px-3 text-[14px] text-white outline-none placeholder:text-white/35 focus:border-white/35"
            />
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <label htmlFor={descId} className="text-[12px] font-medium text-white/75">
                Description
              </label>
              <span className="text-[11px] text-white/45 tabular-nums">{description.length}/600</span>
            </div>
            <textarea
              id={descId}
              rows={3}
              minLength={10}
              maxLength={600}
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What is included in this file and why the community wants it..."
              className="w-full resize-none rounded-xl border border-white/12 bg-white/[0.04] px-3 py-2 text-[13.5px] leading-snug text-white outline-none placeholder:text-white/35 focus:border-white/35"
            />
          </div>

          {/* Category pills */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium text-white/75">Category</span>
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Pool category">
              {CATEGORIES.map((cat) => {
                const active = category === cat
                return (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setCategory(cat)}
                    className={`min-h-[34px] rounded-full text-[12px] font-semibold transition-colors ${
                      active
                        ? 'bg-white text-black'
                        : 'border border-white/12 bg-white/[0.04] text-white/80 hover:border-white/25 hover:text-white'
                    }`}
                  >
                    {cat}
                  </button>
                )
              })}
            </div>
          </div>

          {/* File Size + Live Target Quote */}
          <div className="flex flex-col gap-2 rounded-2xl border border-white/10 bg-white/[0.03] p-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={sizeId} className="text-[12px] font-medium text-white/75">
                File Size (10 - 2000 MB)
              </label>
              <span className="text-[13px] font-semibold text-white tabular-nums">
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
              className="w-full accent-white"
            />

            <div className="flex items-center justify-between gap-2 text-[12px]">
              <span className="text-[#8e8e98]">Estimated funding target</span>
              <span className="rounded-full bg-white/12 px-2.5 py-0.5 text-[12.5px] font-bold text-white tabular-nums">
                ${targetDollars}
              </span>
            </div>
          </div>

          {/* Deadline selector */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium text-white/75">Funding Window</span>
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Pool deadline">
              {DEADLINE_OPTIONS.map((opt) => {
                const active = deadlineHours === opt.hours
                return (
                  <button
                    key={opt.label}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setDeadlineHours(opt.hours)}
                    className={`min-h-[34px] rounded-full text-[12px] font-semibold tabular-nums transition-colors ${
                      active
                        ? 'bg-white text-black'
                        : 'border border-white/12 bg-white/[0.04] text-white/80 hover:border-white/25 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-xl bg-rose-500/15 px-3 py-2 text-[12px] font-medium text-rose-300"
            >
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="inline-flex min-h-[38px] items-center justify-center rounded-full border border-white/14 px-4 text-[13px] font-medium text-white/80 hover:bg-white/[0.06]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || title.trim().length < 3 || description.trim().length < 10}
              className="inline-flex min-h-[38px] items-center justify-center rounded-full bg-white px-5 text-[13px] font-semibold text-black transition-opacity hover:opacity-90 disabled:opacity-35"
            >
              {submitting ? 'Creating...' : `Create Pool ($${targetDollars})`}
            </button>
          </div>
        </form>
      </GlassDialogContent>
    </GlassDialog>
  )
}
