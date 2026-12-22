import { useEffect, useId, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import type { ProfileUpdateRequest, UserProfile } from '@/lib/types'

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

  const [displayName, setDisplayName] = useState('')
  const [bio, setBio] = useState('')
  const [location, setLocation] = useState('')
  const [website, setWebsite] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open && profile) {
      setDisplayName(profile.displayName)
      setBio(profile.bio)
      setLocation(profile.location)
      setWebsite(profile.website)
      setError(null)
    }
  }, [open, profile])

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
        className="w-[min(24.5rem,calc(100%-1.5rem))] gap-3 rounded-[28px] px-4 pt-4 pb-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <GlassDialogTitle className="text-[17px] leading-tight font-semibold tracking-tight">
              Edit Profile
            </GlassDialogTitle>
            <GlassDialogDescription className="mt-0.5 text-[12px] leading-tight opacity-65">
              Saved permanently to your {profile?.handle ?? 'Forever'} profile.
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

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3">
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
              placeholder="Tell people what you are archiving..."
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
              disabled={saving || displayName.trim().length === 0}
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
