import { useId, useState, type FormEvent } from 'react'
import type { AuthProvider } from '@/lib/types'
import { AppleLogoIcon, FaceIdIcon, ForeverBrandMark } from './Icons'
import { UserAvatar } from './UserAvatar'

interface AuthGateScreenProps {
  initialHandle?: string
  onAuthenticate: (params: {
    provider: AuthProvider
    handle: string
    displayName: string
  }) => Promise<void>
}

const QUICK_HANDLES = [
  { handle: 'alex', name: 'Alex', avatarUrl: '/avatars/alex.webp' },
  { handle: 'mia', name: 'Mia', avatarUrl: '/avatars/mia.webp' },
  { handle: 'kai', name: 'Kai', avatarUrl: '/avatars/kai.webp' },
] as const

function sanitizeHandleInput(value: string): string {
  return value.replace(/^@+/, '').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24)
}

export function AuthGateScreen({ initialHandle = 'alex', onAuthenticate }: AuthGateScreenProps) {
  const handleInputId = useId()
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
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in did not complete. Please try again.')
    } finally {
      setBusyProvider(null)
    }
  }

  const handleFormSubmit = (event: FormEvent) => {
    event.preventDefault()
    void submitProvider('passkey')
  }

  return (
    <section
      aria-label="Sign in to Forever"
      data-auth-gate="true"
      className="forever-scroller flex min-h-full w-full flex-1 flex-col items-center justify-center overflow-y-auto bg-black px-6 py-10 text-[#f5f5f7]"
      style={{
        paddingTop: 'max(2.5rem, env(safe-area-inset-top, 0px))',
        paddingBottom: 'max(2.5rem, env(safe-area-inset-bottom, 0px))',
      }}
    >
      <div className="flex w-full max-w-[332px] flex-col items-center">
        <ForeverBrandMark className="size-14 rounded-2xl shadow-[0_12px_36px_-12px_rgba(255,255,255,0.22)]" />

        <h1 className="mt-5 text-[30px] leading-none font-bold tracking-tight text-white">
          Forever
        </h1>
        <p className="mt-2 text-center text-[14px] leading-snug text-[#8e8e98]">
          Your feed, private chats, and personal vault.
        </p>

        <form onSubmit={handleFormSubmit} className="mt-8 flex w-full flex-col gap-3.5">
          {/* Quick handle pills */}
          <div className="flex items-center justify-center gap-2" role="group" aria-label="Quick handles">
            {QUICK_HANDLES.map((item) => {
              const selected = cleanHandle.toLowerCase() === item.handle
              return (
                <button
                  key={item.handle}
                  type="button"
                  onClick={() => setHandleInput(item.handle)}
                  className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full border pr-3 pl-1.5 text-[12.5px] font-medium transition-colors ${
                    selected
                      ? 'border-white bg-white text-black'
                      : 'border-white/12 bg-[#0b0b0c] text-white/85 hover:border-white/25 hover:text-white'
                  }`}
                >
                  <UserAvatar
                    src={item.avatarUrl}
                    name={item.name}
                    size="xs"
                    className={`size-5 text-[9px] ${selected ? 'border-black/20' : 'border-white/15'}`}
                  />
                  <span>@{item.handle}</span>
                </button>
              )
            })}
          </div>

          {/* Custom @handle input */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={handleInputId} className="visually-hidden">
              Choose your handle
            </label>
            <div className="flex min-h-[48px] items-center rounded-2xl border border-white/14 bg-[#0b0b0c] px-4 transition-colors focus-within:border-white/40">
              <span className="text-[15px] font-medium text-[#8e8e98]" aria-hidden="true">
                @
              </span>
              <input
                id={handleInputId}
                type="text"
                value={handleInput}
                onChange={(e) => setHandleInput(sanitizeHandleInput(e.target.value))}
                autoComplete="username"
                placeholder="handle"
                required
                className="min-h-[46px] w-full min-w-0 bg-transparent pl-1 text-[15px] font-medium text-white outline-none placeholder:text-[#6e6e77]"
              />
            </div>
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-xl border border-rose-500/20 bg-rose-500/12 px-3.5 py-2 text-[12.5px] font-medium text-rose-300"
            >
              {error}
            </p>
          )}

          {/* Primary Sign-In Buttons */}
          <div className="mt-1 flex flex-col gap-2.5">
            <button
              type="button"
              disabled={busyProvider !== null}
              onClick={() => void submitProvider('apple')}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-white px-5 text-[15px] font-semibold text-black transition-opacity hover:opacity-90 active:scale-[0.99] disabled:opacity-50"
            >
              <AppleLogoIcon className="size-[18px]" />
              <span>{busyProvider === 'apple' ? 'Signing in...' : 'Continue with Apple'}</span>
            </button>

            <button
              type="submit"
              disabled={busyProvider !== null}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full border border-white/16 bg-[#121214] px-5 text-[15px] font-semibold text-white transition-colors hover:border-white/30 hover:bg-[#18181c] active:scale-[0.99] disabled:opacity-50"
            >
              <FaceIdIcon className="size-[18px]" />
              <span>
                {busyProvider === 'passkey' ? 'Verifying Passkey...' : 'Continue with Passkey'}
              </span>
            </button>
          </div>
        </form>

        <p className="mt-6 text-center text-[12px] text-[#6e6e77]">No passwords required</p>
      </div>
    </section>
  )
}
