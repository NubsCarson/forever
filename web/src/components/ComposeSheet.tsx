import { useEffect, useId, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import type { AuthSessionView, FeedTag } from '@/lib/types'

interface ComposeSheetProps {
  open: boolean
  inline?: boolean
  session: AuthSessionView | null
  isSubscribed: boolean
  usageCaption?: string
  onOpenChange: (open: boolean) => void
  onPublish: (params: { body: string; tag: FeedTag }) => Promise<void>
  onNeedAuth: () => void
}

const COMPOSE_TAGS: FeedTag[] = ['Community', 'Music', 'Video', 'Photo', 'Note']

export function ComposeSheet({
  open,
  inline = false,
  session,
  isSubscribed,
  usageCaption,
  onOpenChange,
  onPublish,
  onNeedAuth,
}: ComposeSheetProps) {
  const composerId = useId()
  const [draft, setDraft] = useState('')
  const [selectedTag, setSelectedTag] = useState<FeedTag>('Community')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setError(null)
    }
  }, [open])

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const trimmed = draft.trim()
    if (!trimmed) return
    if (!session) {
      onOpenChange(false)
      onNeedAuth()
      return
    }

    setError(null)
    setSaving(true)
    try {
      await onPublish({ body: trimmed, tag: selectedTag })
      setDraft('')
      onOpenChange(false)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save your post right now.'
      setError(msg)
    } finally {
      setSaving(false)
    }
  }

  return (
    <GlassDialog open={open} onOpenChange={onOpenChange} modal={inline ? 'trap-focus' : true}>
      <GlassDialogContent
        inline={inline}
        className="w-[min(24.5rem,calc(100%-1.5rem))] gap-3 rounded-[28px] px-4 pt-4 pb-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-neutral-950 text-[12px] font-semibold text-white dark:bg-white dark:text-neutral-950"
            >
              {session ? session.handle.replace('@', '').slice(0, 1).toUpperCase() : 'F'}
            </span>
            <div className="min-w-0">
              <GlassDialogTitle className="text-[16px] leading-tight font-semibold tracking-tight">
                New Post
              </GlassDialogTitle>
              <GlassDialogDescription className="mt-0 text-[12px] leading-tight opacity-65">
                {usageCaption ?? (isSubscribed ? 'Saved permanently' : 'Monthly pass required to post')}
              </GlassDialogDescription>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close composer"
            onClick={() => onOpenChange(false)}
            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-full bg-current/8 transition-colors hover:bg-current/14"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <div>
            <label htmlFor={composerId} className="visually-hidden">
              Write a permanent post
            </label>
            <textarea
              id={composerId}
              rows={4}
              maxLength={500}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Write something worth keeping..."
              className="w-full resize-none rounded-2xl border border-current/12 bg-current/[0.04] px-3.5 py-3 text-[15px] leading-relaxed outline-none placeholder:opacity-55 focus:border-current/30"
            />
            <div className="mt-1 flex justify-end text-[11px] tabular-nums opacity-55">
              {draft.length}/500
            </div>
          </div>

          {saving && (
            <div
              role="progressbar"
              aria-label="Saving your post"
              className="h-1 w-full overflow-hidden rounded-full bg-current/10"
            >
              <div className="forever-progress-bar h-full w-2/5 rounded-full bg-current" />
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-xl bg-rose-500/12 px-3 py-2 text-[12px] font-medium text-rose-600 dark:text-rose-300"
            >
              {error}
            </p>
          )}

          <div className="flex items-center justify-between gap-2">
            <div
              className="no-scrollbar flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto"
              role="group"
              aria-label="Post topic"
            >
              {COMPOSE_TAGS.map((tag) => {
                const active = selectedTag === tag
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedTag(tag)}
                    className={`shrink-0 rounded-full px-3 py-1.5 text-[12px] font-medium transition-colors ${
                      active
                        ? 'bg-neutral-950 text-white dark:bg-white dark:text-neutral-950'
                        : 'bg-current/8 opacity-75 hover:opacity-100'
                    }`}
                  >
                    {tag}
                  </button>
                )
              })}
            </div>

            <button
              type="submit"
              disabled={saving || draft.trim().length === 0}
              className="inline-flex min-h-[38px] shrink-0 items-center justify-center rounded-full bg-neutral-950 px-5 text-[13px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-35 dark:bg-white dark:text-neutral-950"
            >
              {saving ? 'Posting...' : 'Post'}
            </button>
          </div>
        </form>
      </GlassDialogContent>
    </GlassDialog>
  )
}
