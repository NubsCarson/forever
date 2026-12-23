import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { Camera, RotateCcw } from 'lucide-react'
import type {
  CreatorSubscriptionPriceCents,
  ProfileUpdateRequest,
  UserProfile,
} from '@/lib/types'
import { OledSheet } from './OledSheet'
import { UserAvatar } from './UserAvatar'

export const CREATOR_SUBSCRIPTION_TIERS: readonly {
  label: string
  cents: CreatorSubscriptionPriceCents
}[] = [
  { label: '$2.99/mo', cents: 299 },
  { label: '$4.99/mo', cents: 499 },
  { label: '$9.99/mo', cents: 999 },
]

const MAX_AVATAR_BYTES = 80 * 1024

function dataUrlByteLength(dataUrl: string): number {
  const comma = dataUrl.indexOf(',')
  if (comma === -1) return dataUrl.length
  const b64 = dataUrl.slice(comma + 1)
  return Math.floor((b64.length * 3) / 4)
}

async function cropAndResizeImageToJpegDataUrl(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('Could not read the selected image.'))
      el.src = objectUrl
    })

    const size = 256
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      throw new Error('Image processing is unavailable in this browser.')
    }

    const srcW = img.naturalWidth || img.width
    const srcH = img.naturalHeight || img.height
    const side = Math.min(srcW, srcH)
    const sx = Math.max(0, Math.floor((srcW - side) / 2))
    const sy = Math.max(0, Math.floor((srcH - side) / 2))

    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, size, size)
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size)

    const qualities = [0.85, 0.72, 0.58, 0.45]
    for (const quality of qualities) {
      const url = canvas.toDataURL('image/jpeg', quality)
      if (dataUrlByteLength(url) <= MAX_AVATAR_BYTES) {
        return url
      }
    }
    return canvas.toDataURL('image/jpeg', 0.38)
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

interface EditProfileSheetProps {
  open: boolean
  profile: UserProfile | null
  onOpenChange: (open: boolean) => void
  onSave: (input: ProfileUpdateRequest) => Promise<void>
}

export function EditProfileSheet({
  open,
  profile,
  onOpenChange,
  onSave,
}: EditProfileSheetProps) {
  const nameId = useId()
  const bioId = useId()
  const locationId = useId()
  const websiteId = useId()
  const photoInputId = useId()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [displayName, setDisplayName] = useState('')
  const [bio, setBio] = useState('')
  const [location, setLocation] = useState('')
  const [website, setWebsite] = useState('')
  const [avatarUrl, setAvatarUrl] = useState('')
  const [subscriptionsEnabled, setSubscriptionsEnabled] = useState(false)
  const [subscriptionPriceCents, setSubscriptionPriceCents] =
    useState<CreatorSubscriptionPriceCents>(499)
  const [processingPhoto, setProcessingPhoto] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open && profile) {
      setDisplayName(profile.displayName)
      setBio(profile.bio)
      setLocation(profile.location)
      setWebsite(profile.website)
      setAvatarUrl(profile.avatarUrl ?? '')
      setSubscriptionsEnabled(Boolean(profile.subscriptionsEnabled))
      setSubscriptionPriceCents(profile.subscriptionPriceCents ?? 499)
      setError(null)
    }
  }, [open, profile])

  const handlePhotoSelect = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setError('Choose a valid image file.')
      return
    }
    setError(null)
    setProcessingPhoto(true)
    try {
      const resized = await cropAndResizeImageToJpegDataUrl(file)
      setAvatarUrl(resized)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process photo.')
    } finally {
      setProcessingPhoto(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (displayName.trim().length === 0) {
      setError('Display name is required.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onSave({
        displayName: displayName.trim(),
        bio: bio.trim(),
        location: location.trim(),
        website: website.trim(),
        avatarUrl,
        subscriptionsEnabled,
        subscriptionPriceCents,
      })
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save profile right now.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <OledSheet
      open={open}
      ariaLabel="Edit profile"
      onOpenChange={onOpenChange}
      zIndexClass="z-[55]"
    >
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
              Edit profile
            </h2>

            <button
              type="submit"
              disabled={saving || processingPhoto || displayName.trim().length === 0}
              className="inline-flex min-h-[34px] items-center justify-center rounded-full bg-[#eff3f4] px-4 text-[14px] font-bold text-black transition-opacity hover:bg-white disabled:opacity-40"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </header>

        <div
          className="forever-scroller min-h-0 flex-1 overflow-y-auto px-4 pt-5"
          style={{ paddingBottom: 'max(2rem, env(safe-area-inset-bottom, 0px))' }}
        >
          <div className="flex flex-col gap-4">
            {/* Avatar picker */}
            <div className="flex items-center gap-4 rounded-2xl border border-[#2f3336] bg-[#16181c] p-4">
              <UserAvatar
                src={avatarUrl || undefined}
                name={displayName || profile?.displayName || 'You'}
                size="xl"
                className="size-16 shrink-0 text-[22px]"
              />
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  id={photoInputId}
                  type="file"
                  accept="image/*"
                  onChange={(e) => void handlePhotoSelect(e)}
                  className="visually-hidden"
                />
                <label
                  htmlFor={photoInputId}
                  className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full bg-[#eff3f4] px-3.5 text-[13px] font-bold text-black transition-opacity hover:bg-white"
                >
                  <Camera className="size-3.5" aria-hidden="true" />
                  <span>{processingPhoto ? 'Resizing...' : 'Change photo'}</span>
                </label>

                {avatarUrl && (
                  <button
                    type="button"
                    onClick={() => setAvatarUrl('')}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-[#2f3336] bg-black px-3 text-[12.5px] font-semibold text-[#e7e9ea] transition-colors hover:border-[#71767b]"
                  >
                    <RotateCcw className="size-3.5" aria-hidden="true" />
                    <span>Reset</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={nameId} className="text-[13px] font-medium text-[#71767b]">
                Name
              </label>
              <input
                id={nameId}
                type="text"
                maxLength={48}
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Your name"
                className="min-h-[46px] w-full rounded-xl border border-[#2f3336] bg-[#16181c] px-3.5 text-[15px] text-[#e7e9ea] outline-none placeholder:text-[#71767b] focus:border-[#1d9bf0]"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor={bioId} className="text-[13px] font-medium text-[#71767b]">
                  Bio
                </label>
                <span className="text-[12px] text-[#71767b] tabular-nums">{bio.length}/220</span>
              </div>
              <textarea
                id={bioId}
                rows={4}
                maxLength={220}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="Tell people about yourself..."
                className="w-full resize-none rounded-xl border border-[#2f3336] bg-[#16181c] px-3.5 py-2.5 text-[15px] leading-snug text-[#e7e9ea] outline-none placeholder:text-[#71767b] focus:border-[#1d9bf0]"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={locationId} className="text-[13px] font-medium text-[#71767b]">
                Location
              </label>
              <input
                id={locationId}
                type="text"
                maxLength={64}
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="City"
                className="min-h-[46px] w-full rounded-xl border border-[#2f3336] bg-[#16181c] px-3.5 text-[15px] text-[#e7e9ea] outline-none placeholder:text-[#71767b] focus:border-[#1d9bf0]"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={websiteId} className="text-[13px] font-medium text-[#71767b]">
                Website
              </label>
              <input
                id={websiteId}
                type="text"
                maxLength={120}
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                placeholder="https://..."
                className="min-h-[46px] w-full rounded-xl border border-[#2f3336] bg-[#16181c] px-3.5 text-[15px] text-[#e7e9ea] outline-none placeholder:text-[#71767b] focus:border-[#1d9bf0]"
              />
            </div>

            {/* Creator Subscriptions */}
            <div className="rounded-2xl border border-[#2f3336] bg-[#16181c] p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[15px] font-bold text-[#e7e9ea]">Creator Subscriptions</p>
                  <p className="mt-0.5 text-[13px] leading-snug text-[#71767b]">
                    Offer subscriber-only posts for a monthly price. You keep 90%.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={subscriptionsEnabled}
                  aria-label="Enable Creator Subscriptions"
                  onClick={() => setSubscriptionsEnabled((prev) => !prev)}
                  className={`relative mt-0.5 inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                    subscriptionsEnabled ? 'bg-[#1d9bf0]' : 'bg-[#2f3336]'
                  }`}
                >
                  <span
                    className={`inline-block size-5 rounded-full bg-white transition-transform ${
                      subscriptionsEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="mt-3.5">
                <p className="text-[12.5px] font-medium text-[#71767b]">Monthly tier</p>
                <div
                  role="radiogroup"
                  aria-label="Subscription price tier"
                  className="mt-2 grid grid-cols-3 gap-2"
                >
                  {CREATOR_SUBSCRIPTION_TIERS.map((tier) => {
                    const selected = tier.cents === subscriptionPriceCents
                    return (
                      <button
                        key={tier.cents}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => {
                          setSubscriptionPriceCents(tier.cents)
                          setSubscriptionsEnabled(true)
                        }}
                        className={`flex min-h-[40px] items-center justify-center rounded-xl border text-[13.5px] font-bold tabular-nums transition-colors ${
                          selected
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
