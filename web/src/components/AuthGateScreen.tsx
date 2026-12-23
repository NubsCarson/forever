import { useId, useState, type FormEvent } from 'react'
import type { AuthConfigResponse } from '@/lib/types'
import { ForeverBrandMark } from './Icons'

interface AuthGateScreenProps {
  authConfig: AuthConfigResponse | null
  onLocalSignIn: (params: { handle: string; displayName: string }) => Promise<void>
  onPrivySignIn: (params: { token: string; handle?: string; displayName?: string }) => Promise<void>
}

function sanitizeHandleInput(value: string): string {
  return value.replace(/^@+/, '').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24)
}

export function AuthGateScreen({
  authConfig,
  onLocalSignIn,
  onPrivySignIn,
}: AuthGateScreenProps) {
  const handleInputId = useId()
  const privyTokenId = useId()
  const [handleInput, setHandleInput] = useState('')
  const [privyToken, setPrivyToken] = useState('')
  const [useHandleFlow, setUseHandleFlow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const privyMode = Boolean(authConfig?.privyEnabled) && !useHandleFlow
  const cleanHandle = sanitizeHandleInput(handleInput)

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)

    if (privyMode) {
      const token = privyToken.trim()
      if (!token) {
        setError('Enter your sign-in token to continue.')
        return
      }
      setBusy(true)
      try {
        const display = cleanHandle
          ? cleanHandle.charAt(0).toUpperCase() + cleanHandle.slice(1)
          : undefined
        await onPrivySignIn({
          token,
          ...(cleanHandle ? { handle: `@${cleanHandle.toLowerCase()}`, displayName: display } : {}),
        })
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Sign in failed. Please try again.')
      } finally {
        setBusy(false)
      }
      return
    }

    if (cleanHandle.length < 2) {
      setError('Choose a handle with at least 2 characters.')
      return
    }

    setBusy(true)
    try {
      const display = cleanHandle.charAt(0).toUpperCase() + cleanHandle.slice(1)
      await onLocalSignIn({
        handle: `@${cleanHandle.toLowerCase()}`,
        displayName: display,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in did not complete. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      aria-label="Sign in to Forever"
      data-auth-gate="true"
      className="forever-scroller flex min-h-full w-full flex-1 flex-col items-center justify-center overflow-y-auto bg-black px-6 py-10 text-[#e7e9ea]"
      style={{
        paddingTop: 'max(2.5rem, env(safe-area-inset-top, 0px))',
        paddingBottom: 'max(2.5rem, env(safe-area-inset-bottom, 0px))',
      }}
    >
      <div className="flex w-full max-w-[320px] flex-col items-center">
        <ForeverBrandMark className="size-12 rounded-2xl" />

        <h1 className="mt-5 text-[30px] leading-none font-bold tracking-tight text-white">
          Forever
        </h1>
        <p className="mt-2.5 text-center text-[15px] leading-snug text-[#71767b]">
          Permanent posts, media, and private chats.
        </p>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-8 flex w-full flex-col gap-3.5">
          <div className="flex flex-col">
            <label htmlFor={handleInputId} className="visually-hidden">
              Handle
            </label>
            <div className="flex min-h-[50px] items-center rounded-xl border border-[#2f3336] bg-black px-4 transition-colors focus-within:border-[#1d9bf0]">
              <span className="text-[16px] font-medium text-[#71767b]" aria-hidden="true">
                @
              </span>
              <input
                id={handleInputId}
                type="text"
                value={handleInput}
                onChange={(e) => setHandleInput(sanitizeHandleInput(e.target.value))}
                autoComplete="username"
                placeholder={privyMode ? 'handle (optional)' : 'yourhandle'}
                required={!privyMode}
                className="min-h-[48px] w-full min-w-0 bg-transparent pl-1 text-[16px] font-normal text-[#e7e9ea] outline-none placeholder:text-[#71767b]"
              />
            </div>
          </div>

          {privyMode && (
            <div className="flex flex-col">
              <label htmlFor={privyTokenId} className="visually-hidden">
                Privy sign-in token
              </label>
              <input
                id={privyTokenId}
                type="password"
                value={privyToken}
                onChange={(e) => setPrivyToken(e.target.value)}
                autoComplete="off"
                placeholder="Privy sign-in token"
                required
                className="min-h-[50px] w-full rounded-xl border border-[#2f3336] bg-black px-4 text-[15px] text-[#e7e9ea] outline-none placeholder:text-[#71767b] focus:border-[#1d9bf0]"
              />
            </div>
          )}

          {error && (
            <p role="alert" className="text-[13px] font-medium text-[#f4212e]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy || (!privyMode && cleanHandle.length < 2)}
            className="mt-1 inline-flex min-h-[48px] w-full items-center justify-center rounded-full bg-[#eff3f4] px-5 text-[15px] font-bold text-black transition-opacity hover:bg-white active:scale-[0.99] disabled:opacity-40"
          >
            <span>
              {busy ? 'Continuing...' : privyMode ? 'Continue with Privy' : 'Continue'}
            </span>
          </button>

          {authConfig?.privyEnabled && (
            <button
              type="button"
              onClick={() => {
                setUseHandleFlow((prev) => !prev)
                setError(null)
              }}
              className="mt-1 text-center text-[13px] font-medium text-[#71767b] transition-colors hover:text-[#e7e9ea]"
            >
              {privyMode ? 'Continue with handle instead' : 'Continue with Privy instead'}
            </button>
          )}
        </form>
      </div>
    </section>
  )
}
