import { useId, useState, type FormEvent } from 'react'
import { Archive, Check, Lock, X } from 'lucide-react'
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import { AppleLogoIcon, FaceIdIcon, ForeverBrandMark } from './Icons'
import type { AuthProvider } from '@/lib/types'

interface OnboardingDialogProps {
  open: boolean
  inline?: boolean
  initialHandle?: string
  onOpenChange: (open: boolean) => void
  onAuthenticate: (params: { provider: AuthProvider; handle: string; displayName: string }) => Promise<void>
}

const SUGGESTED_HANDLES = ['alex', 'mia', 'kai']

function sanitizeHandleInput(value: string): string {
  return value.replace(/^@+/, '').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24)
}

export function OnboardingDialog({
  open,
  inline = false,
  initialHandle = 'alex',
  onOpenChange,
  onAuthenticate,
}: OnboardingDialogProps) {
  const handleInputId = useId()
  const handleHintId = useId()
  const [handleInput, setHandleInput] = useState(initialHandle)
  const [busyProvider, setBusyProvider] = useState<AuthProvider | null>(null)
  const [error, setError] = useState<string | null>(null)

  const cleanHandle = sanitizeHandleInput(handleInput) || 'alex'

  const submitProvider = async (provider: AuthProvider) => {
    setError(null)
    setBusyProvider(provider)
    try {
      const display = cleanHandle.charAt(0).toUpperCase() + cleanHandle.slice(1)
      await onAuthenticate({
        provider,
        handle: `@${cleanHandle.toLowerCase()}`,
        displayName: display,
      })
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in did not complete. Please try again.')
    } finally {
      setBusyProvider(null)
    }
  }

  const onFormSubmit = (event: FormEvent) => {
    event.preventDefault()
    void submitProvider('passkey')
  }

  return (
    <GlassDialog open={open} onOpenChange={(next) => onOpenChange(next)} modal={inline ? 'trap-focus' : true}>
      <GlassDialogContent
        inline={inline}
        className="w-[min(23.5rem,calc(100%-1.5rem))] gap-3.5 rounded-[28px] px-5 pt-5 pb-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <ForeverBrandMark className="size-9 shrink-0" />
            <div>
              <GlassDialogTitle className="text-[19px] leading-tight font-semibold tracking-tight">
                Welcome to Forever
              </GlassDialogTitle>
              <GlassDialogDescription className="mt-0.5 text-[13px] leading-snug opacity-70">
                Your feed, private chats, and vault.
              </GlassDialogDescription>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close welcome sheet"
            onClick={() => onOpenChange(false)}
            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-full bg-current/8 transition-colors hover:bg-current/14"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        {/* Clean monochrome capability summary */}
        <ul className="flex flex-col gap-2 rounded-2xl border border-current/10 bg-current/[0.03] px-3.5 py-3 text-[12px]">
          <li className="flex items-center gap-2.5">
            <Archive className="size-3.5 shrink-0 opacity-65" aria-hidden="true" />
            <span>Posts, photos, and notes kept in your vault</span>
          </li>
          <li className="flex items-center gap-2.5">
            <Lock className="size-3.5 shrink-0 opacity-65" aria-hidden="true" />
            <span>End-to-end encrypted messaging locked on device</span>
          </li>
          <li className="flex items-center gap-2.5">
            <Check className="size-3.5 shrink-0 opacity-65" aria-hidden="true" />
            <span>Simple monthly Apple Pay pass, no setup</span>
          </li>
        </ul>

        <form onSubmit={onFormSubmit} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={handleInputId} className="text-[12px] font-semibold">
                Handle
              </label>
              <span id={handleHintId} className="text-[11px] opacity-60">
                Shown to friends
              </span>
            </div>
            <div className="flex min-h-[42px] items-center rounded-xl border border-current/15 bg-current/[0.04] px-3 focus-within:border-current/45">
              <span className="text-[14px] font-medium opacity-55" aria-hidden="true">
                @
              </span>
              <input
                id={handleInputId}
                type="text"
                value={handleInput}
                onChange={(e) => setHandleInput(sanitizeHandleInput(e.target.value))}
                aria-describedby={handleHintId}
                autoComplete="username"
                placeholder="alex"
                required
                className="min-h-[42px] w-full min-w-0 bg-transparent pl-1 text-[14px] font-medium outline-none"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {SUGGESTED_HANDLES.map((suggestion) => {
                const active = cleanHandle.toLowerCase() === suggestion
                return (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => setHandleInput(suggestion)}
                    className={`min-h-[30px] rounded-full px-2.5 text-[12px] font-medium transition-colors ${
                      active
                        ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-950'
                        : 'bg-current/8 hover:bg-current/14'
                    }`}
                  >
                    @{suggestion}
                  </button>
                )
              })}
            </div>
          </div>

          {error && (
            <p role="alert" className="rounded-xl bg-rose-500/12 px-3 py-2 text-[12px] font-medium text-rose-500 dark:text-rose-300">
              {error}
            </p>
          )}

          <div className="flex flex-col gap-2 pt-0.5">
            <button
              type="button"
              disabled={busyProvider !== null}
              onClick={() => void submitProvider('apple')}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full bg-neutral-950 px-4 text-[14px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50 dark:bg-white dark:text-neutral-950"
            >
              <AppleLogoIcon className="size-[17px]" />
              <span>{busyProvider === 'apple' ? 'Signing in...' : 'Continue with Apple'}</span>
            </button>

            <button
              type="submit"
              disabled={busyProvider !== null}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full border border-current/18 bg-current/[0.06] px-4 text-[14px] font-medium transition-colors hover:bg-current/12 disabled:opacity-50"
            >
              <FaceIdIcon className="size-[17px]" />
              <span>{busyProvider === 'passkey' ? 'Verifying Passkey...' : 'Sign in with Passkey'}</span>
            </button>
          </div>
        </form>

        <div className="flex items-center justify-between gap-2 text-[12px]">
          <span className="opacity-60">No passwords required</span>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="min-h-[36px] px-1 font-medium opacity-75 hover:opacity-100 hover:underline"
          >
            Browse first
          </button>
        </div>
      </GlassDialogContent>
    </GlassDialog>
  )
}
