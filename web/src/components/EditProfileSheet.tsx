import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { Camera, RotateCcw, X } from 'lucide-react'
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import type { ProfileUpdateRequest, UserProfile } from '@/lib/types'
import { UserAvatar } from './UserAvatar'

const PRESET_AVATARS = [
  { id: 'zo', label: 'Zo', src: '/avatars/zo.webp' },
  { id: 'mia', label: 'Mia', src: '/avatars/mia.webp' },
  { id: 'kai', label: 'Kai', src: '/avatars/kai.webp' },
  { id: 'alex', label: 'Alex', src: '/avatars/alex.webp' },
  { id: 'blockchan', label: 'BlockChan', src: '/avatars/blockchan.webp' },
] as const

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
  inline?: boolean
  profile: UserProfile | null
  onOpenChange: (open: boolean) => void
  onSave: (input: ProfileUpdateRequest) => Promise<void>
}

export function EditProfileSheet({
  open,
  inline = false,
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
      })
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save profile right now.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <GlassDialog open={open} onOpenChange={onOpenChange} modal={inline ? 'trap-focus' : true}>
      <GlassDialogContent
        inline={inline}
        className="w-[min(24.5rem,calc(100%-1.5rem))] max-h-[84dvh] gap-3 rounded-[28px] px-4 pt-4 pb-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <GlassDialogTitle className="text-[17px] leading-tight font-semibold tracking-tight">
              Edit Profile
            </GlassDialogTitle>
            <GlassDialogDescription className="mt-0.5 text-[12px] leading-tight opacity-65">
              Update your {profile?.handle ?? 'Forever'} profile.
            </GlassDialogDescription>
          </div>

          <button
            type="button"
            aria-label="Close edit profile"
            onClick={() => onOpenChange(false)}
            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-full bg-white/10 transition-colors hover:bg-white/16"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-0.5"
        >
          {/* Avatar preview + Change Photo + 5 preset thumbnails + Reset */}
          <div className="flex flex-col gap-2.5 rounded-2xl border border-white/10 bg-white/[0.03] p-3">
            <div className="flex items-center gap-3">
              <UserAvatar
                src={avatarUrl || undefined}
                name={displayName || profile?.displayName || 'You'}
                size="xl"
                className="size-14 text-[20px]"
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
                  className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full bg-white px-3.5 text-[12.5px] font-semibold text-black transition-opacity hover:opacity-90"
                >
                  <Camera className="size-3.5" aria-hidden="true" />
                  <span>{processingPhoto ? 'Resizing...' : 'Change Photo'}</span>
                </label>

                {avatarUrl && (
                  <button
                    type="button"
                    onClick={() => setAvatarUrl('')}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-white/14 px-3 text-[12px] font-medium text-white/80 transition-colors hover:border-white/30 hover:text-white"
                  >
                    <RotateCcw className="size-3" aria-hidden="true" />
                    <span>Reset</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2" role="group" aria-label="Preset avatars">
              {PRESET_AVATARS.map((preset) => {
                const selected = avatarUrl === preset.src
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-label={`Choose ${preset.label} avatar`}
                    aria-pressed={selected}
                    onClick={() => setAvatarUrl(preset.src)}
                    className={`rounded-full p-0.5 transition-transform hover:scale-105 ${
                      selected ? 'ring-2 ring-white' : 'opacity-80 hover:opacity-100'
                    }`}
                  >
                    <UserAvatar src={preset.src} name={preset.label} size="sm" className="size-8" />
                  </button>
                )
              })}
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={nameId} className="text-[12px] font-medium text-white/75">
              Display Name
            </label>
            <input
              id={nameId}
              type="text"
              maxLength={48}
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Your name"
              className="min-h-[40px] w-full rounded-xl border border-white/12 bg-white/[0.04] px-3 text-[14px] text-white outline-none placeholder:text-white/35 focus:border-white/35"
            />
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <label htmlFor={bioId} className="text-[12px] font-medium text-white/75">
                Bio
              </label>
              <span className="text-[11px] text-white/45 tabular-nums">{bio.length}/220</span>
            </div>
            <textarea
              id={bioId}
              rows={3}
              maxLength={220}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Tell people about yourself..."
              className="w-full resize-none rounded-xl border border-white/12 bg-white/[0.04] px-3 py-2 text-[14px] leading-snug text-white outline-none placeholder:text-white/35 focus:border-white/35"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-1">
              <label htmlFor={locationId} className="text-[12px] font-medium text-white/75">
                Location
              </label>
              <input
                id={locationId}
                type="text"
                maxLength={64}
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="City"
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-white/[0.04] px-3 text-[13.5px] text-white outline-none placeholder:text-white/35 focus:border-white/35"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={websiteId} className="text-[12px] font-medium text-white/75">
                Website
              </label>
              <input
                id={websiteId}
                type="text"
                maxLength={120}
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                placeholder="https://..."
                className="min-h-[40px] w-full rounded-xl border border-white/12 bg-white/[0.04] px-3 text-[13.5px] text-white outline-none placeholder:text-white/35 focus:border-white/35"
              />
            </div>
          </div>

          {error && (
            <p role="alert" className="rounded-xl bg-rose-500/15 px-3 py-2 text-[12px] font-medium text-rose-300">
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
              disabled={saving || processingPhoto || displayName.trim().length === 0}
              className="inline-flex min-h-[38px] items-center justify-center rounded-full bg-white px-5 text-[13px] font-semibold text-black transition-opacity hover:opacity-90 disabled:opacity-35"
            >
              {saving ? 'Saving...' : 'Save Profile'}
            </button>
          </div>
        </form>
      </GlassDialogContent>
    </GlassDialog>
  )
}
