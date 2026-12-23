import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { Check, ChevronDown, Globe, Image as ImageIcon, Lock, X } from 'lucide-react'
import type { AuthSessionView, CreatorSubscriptionPriceCents } from '@/lib/types'
import { CREATOR_SUBSCRIPTION_TIERS } from './EditProfileSheet'
import { OledSheet } from './OledSheet'
import { formatCentsUsd } from './PostCard'
import { UserAvatar } from './UserAvatar'

const MAX_MEDIA_BYTES = 5 * 1024 * 1024

interface ComposeSheetProps {
  open: boolean
  session: AuthSessionView | null
  isSubscribed: boolean
  creatorSubscriptionsEnabled?: boolean
  creatorSubscriptionPriceCents?: CreatorSubscriptionPriceCents
  onOpenChange: (open: boolean) => void
  onNeedSubscribe: () => void
  onPublish: (params: {
    body: string
    mediaFile?: File | null
    subscribersOnly?: boolean
    subscriptionPriceCents?: CreatorSubscriptionPriceCents
  }) => Promise<void>
}

export function ComposeSheet({
  open,
  session,
  isSubscribed,
  creatorSubscriptionsEnabled = false,
  creatorSubscriptionPriceCents = 499,
  onOpenChange,
  onNeedSubscribe,
  onPublish,
}: ComposeSheetProps) {
  const composerId = useId()
  const fileInputId = useId()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [draft, setDraft] = useState('')
  const [subscribersOnly, setSubscribersOnly] = useState(false)
  const [audienceMenuOpen, setAudienceMenuOpen] = useState(false)
  const [selectedTierCents, setSelectedTierCents] = useState<CreatorSubscriptionPriceCents>(
    creatorSubscriptionPriceCents,
  )
  const [attachedFile, setAttachedFile] = useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setError(null)
    setSubscribersOnly(false)
    setAudienceMenuOpen(false)
    setSelectedTierCents(creatorSubscriptionPriceCents)
    const raf = window.requestAnimationFrame(() => {
      textareaRef.current?.focus()
    })
    return () => window.cancelAnimationFrame(raf)
  }, [open, creatorSubscriptionPriceCents])

  useEffect(() => {
    if (!attachedFile) {
      setPreviewUrl(null)
      return
    }
    const objectUrl = URL.createObjectURL(attachedFile)
    setPreviewUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [attachedFile])

  const clearAttachment = () => {
    setAttachedFile(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null
    setError(null)
    if (!file) return
    if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
      setError('Choose a photo or video file.')
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    if (file.size > MAX_MEDIA_BYTES) {
      setError('Media attachments must be 5 MB or smaller.')
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    setAttachedFile(file)
  }

  const trimmedLength = draft.trim().length
  const canSubmit = trimmedLength > 0 && !saving

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const trimmed = draft.trim()
    if (!trimmed || !session || saving) return

    if (!isSubscribed) {
      onNeedSubscribe()
      return
    }

    setError(null)
    setSaving(true)
    try {
      await onPublish({
        body: trimmed,
        mediaFile: attachedFile,
        subscribersOnly,
        ...(subscribersOnly ? { subscriptionPriceCents: selectedTierCents } : {}),
      })
      setDraft('')
      setSubscribersOnly(false)
      setAudienceMenuOpen(false)
      clearAttachment()
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish your post right now.')
    } finally {
      setSaving(false)
    }
  }

  const remaining = 500 - draft.length
  const countColor =
    remaining <= 0
      ? 'text-[#f4212e]'
      : remaining <= 50
        ? 'text-amber-400'
        : 'text-[#71767b]'

  const isVideoAttachment = Boolean(attachedFile?.type.startsWith('video/'))

  return (
    <OledSheet open={open} ariaLabel="New post" onOpenChange={onOpenChange} zIndexClass="z-50">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="mx-auto flex h-full w-full max-w-[600px] flex-col bg-black"
      >
        {/* Top bar */}
        <header
          className="shrink-0 border-b border-[#2f3336] bg-black"
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
        >
          <div className="flex h-[52px] items-center justify-between px-4">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="inline-flex min-h-[44px] items-center px-1 text-[16px] font-normal text-[#e7e9ea] transition-colors hover:text-white"
            >
              Cancel
            </button>

            <button
              type="submit"
              disabled={!canSubmit}
              className="inline-flex min-h-[34px] items-center justify-center rounded-full bg-[#eff3f4] px-4 text-[14px] font-bold text-black transition-opacity hover:bg-white disabled:opacity-45"
            >
              {saving ? 'Posting...' : 'Post'}
            </button>
          </div>
        </header>

        {saving && (
          <div
            role="progressbar"
            aria-label="Publishing post"
            className="h-[2px] w-full shrink-0 overflow-hidden bg-[#2f3336]"
          >
            <div className="forever-progress-bar h-full w-2/5 bg-[#1d9bf0]" />
          </div>
        )}

        {/* Composer body */}
        <div className="forever-scroller min-h-0 flex-1 overflow-y-auto px-4 pt-3.5 pb-6">
          <div className="flex items-start gap-3">
            <UserAvatar
              src={session?.avatarUrl}
              name={session?.displayName ?? 'You'}
              size="md"
              className="mt-0.5 size-9 shrink-0 text-[13px]"
            />

            <div className="min-w-0 flex-1">
              {/* X-native audience selector pill */}
              <div className="relative mb-2.5">
                <button
                  type="button"
                  aria-expanded={audienceMenuOpen}
                  aria-label="Choose post audience"
                  onClick={() => setAudienceMenuOpen((prev) => !prev)}
                  className={`inline-flex min-h-[28px] items-center gap-1.5 rounded-full border px-3 text-[13px] font-bold transition-colors ${
                    subscribersOnly
                      ? 'border-[#1d9bf0]/50 bg-[#1d9bf0]/15 text-[#1d9bf0]'
                      : 'border-[#2f3336] bg-black text-[#1d9bf0] hover:bg-[#1d9bf0]/10'
                  }`}
                >
                  {subscribersOnly ? (
                    <Lock className="size-3.5" aria-hidden="true" />
                  ) : (
                    <Globe className="size-3.5" aria-hidden="true" />
                  )}
                  <span>{subscribersOnly ? 'Subscribers only' : 'Everyone'}</span>
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                </button>

                {audienceMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Audience options"
                    className="mt-2 w-full max-w-[280px] overflow-hidden rounded-2xl border border-[#2f3336] bg-[#16181c] shadow-2xl"
                  >
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={!subscribersOnly}
                      onClick={() => {
                        setSubscribersOnly(false)
                        setAudienceMenuOpen(false)
                      }}
                      className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-white/[0.04]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[#1d9bf0]/15 text-[#1d9bf0]">
                          <Globe className="size-4" aria-hidden="true" />
                        </span>
                        <div className="min-w-0">
                          <p className="text-[14px] font-bold text-[#e7e9ea]">Everyone</p>
                          <p className="text-[12px] text-[#71767b]">Visible to all readers</p>
                        </div>
                      </div>
                      {!subscribersOnly && (
                        <Check className="size-4 shrink-0 text-[#1d9bf0]" aria-hidden="true" />
                      )}
                    </button>

                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={subscribersOnly}
                      onClick={() => {
                        setSubscribersOnly(true)
                        setAudienceMenuOpen(false)
                      }}
                      className="flex w-full items-center justify-between gap-2.5 border-t border-[#2f3336] px-3.5 py-2.5 text-left transition-colors hover:bg-white/[0.04]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[#1d9bf0]/15 text-[#1d9bf0]">
                          <Lock className="size-4" aria-hidden="true" />
                        </span>
                        <div className="min-w-0">
                          <p className="text-[14px] font-bold text-[#e7e9ea]">Subscribers only</p>
                          <p className="text-[12px] text-[#71767b]">
                            Locked to {formatCentsUsd(selectedTierCents)}/mo subscribers
                          </p>
                        </div>
                      </div>
                      {subscribersOnly && (
                        <Check className="size-4 shrink-0 text-[#1d9bf0]" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                )}

                {subscribersOnly && !creatorSubscriptionsEnabled && (
                  <div className="mt-2.5 rounded-xl border border-[#2f3336] bg-[#16181c] p-3">
                    <p className="text-[12.5px] font-semibold text-[#e7e9ea]">
                      Creator Subscriptions will turn on when you post
                    </p>
                    <div className="mt-2 grid grid-cols-3 gap-1.5">
                      {CREATOR_SUBSCRIPTION_TIERS.map((tier) => {
                        const active = selectedTierCents === tier.cents
                        return (
                          <button
                            key={tier.cents}
                            type="button"
                            onClick={() => setSelectedTierCents(tier.cents)}
                            className={`min-h-[32px] rounded-lg border text-[12px] font-bold tabular-nums transition-colors ${
                              active
                                ? 'border-[#1d9bf0] bg-black text-white'
                                : 'border-[#2f3336] bg-black/40 text-[#71767b] hover:text-[#e7e9ea]'
                            }`}
                          >
                            {tier.label}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>

              <label htmlFor={composerId} className="visually-hidden">
                Write your post
              </label>
              <textarea
                ref={textareaRef}
                id={composerId}
                rows={7}
                maxLength={500}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="What's happening?"
                className="min-h-[180px] w-full resize-none border-0 bg-transparent p-0 text-[18px] leading-[1.45] text-[#e7e9ea] outline-none placeholder:text-[#71767b]"
              />

              {previewUrl && attachedFile && (
                <div className="relative mt-3 overflow-hidden rounded-2xl border border-[#2f3336] bg-[#16181c]">
                  {isVideoAttachment ? (
                    <video
                      src={previewUrl}
                      controls
                      playsInline
                      className="max-h-[300px] w-full bg-black object-contain"
                    />
                  ) : (
                    <img
                      src={previewUrl}
                      alt="Attached media preview"
                      className="max-h-[300px] w-full object-cover"
                    />
                  )}
                  <button
                    type="button"
                    onClick={clearAttachment}
                    aria-label="Remove attachment"
                    className="absolute top-2 right-2 inline-flex size-8 items-center justify-center rounded-full bg-black/80 text-white transition-colors hover:bg-black"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </button>
                </div>
              )}

              {error && (
                <p role="alert" className="mt-3 text-[13px] font-medium text-[#f4212e]">
                  {error}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Bottom toolbar */}
        <div
          className="shrink-0 border-t border-[#2f3336] bg-black px-3 py-2"
          style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom, 0px))' }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center">
              <input
                ref={fileInputRef}
                id={fileInputId}
                type="file"
                accept="image/*,video/*"
                onChange={handleFileChange}
                className="visually-hidden"
              />
              <label
                htmlFor={fileInputId}
                aria-label="Attach photo or video"
                title="Attach photo or video"
                className="inline-flex size-10 cursor-pointer items-center justify-center rounded-full text-[#1d9bf0] transition-colors hover:bg-[#1d9bf0]/10"
              >
                <ImageIcon className="size-5" aria-hidden="true" />
              </label>
            </div>

            <span className={`pr-1 text-[13px] tabular-nums ${countColor}`}>
              {draft.length}/500
            </span>
          </div>
        </div>
      </form>
    </OledSheet>
  )
}
