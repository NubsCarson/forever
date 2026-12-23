import { useId, useState, type FormEvent } from 'react'
import { KeyRound, ShieldCheck } from 'lucide-react'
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
  const [useLocalVault, setUseLocalVault] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const privyMode = Boolean(authConfig?.privyEnabled) && !useLocalVault
  const cleanHandle = sanitizeHandleInput(handleInput)

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)

    if (privyMode) {
      const token = privyToken.trim()
      if (!token) {
        setError('Paste your verified Privy identity token to continue.')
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
        setError(err instanceof Error ? err.message : 'Privy verification failed.')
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
          {privyMode
            ? 'Verify with Privy to link your embedded wallet and Steward vault.'
            : 'Choose a handle to open your sealed local Steward vault.'}
        </p>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-8 flex w-full flex-col gap-3.5">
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
                placeholder={privyMode ? 'handle (optional)' : 'yourhandle'}
                required={!privyMode}
                className="min-h-[46px] w-full min-w-0 bg-transparent pl-1 text-[15px] font-medium text-white outline-none placeholder:text-[#6e6e77]"
              />
            </div>
          </div>

          {privyMode && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={privyTokenId} className="visually-hidden">
                Privy JWT token
              </label>
              <input
                id={privyTokenId}
                type="password"
                value={privyToken}
                onChange={(e) => setPrivyToken(e.target.value)}
                autoComplete="off"
                placeholder="Privy JWT identity token"
                required
                className="min-h-[48px] w-full rounded-2xl border border-white/14 bg-[#0b0b0c] px-4 text-[14px] font-medium text-white outline-none placeholder:text-[#6e6e77] focus:border-white/40"
              />
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-xl border border-rose-500/20 bg-rose-500/12 px-3.5 py-2 text-[12.5px] font-medium text-rose-300"
            >
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy || (!privyMode && cleanHandle.length < 2)}
            className="mt-1 inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-white px-5 text-[15px] font-semibold text-black transition-opacity hover:opacity-90 active:scale-[0.99] disabled:opacity-45"
          >
            {privyMode ? (
              <KeyRound className="size-[17px]" aria-hidden="true" />
            ) : (
              <ShieldCheck className="size-[18px]" aria-hidden="true" />
            )}
            <span>
              {busy
                ? 'Opening Vault...'
                : privyMode
                  ? 'Continue with Privy'
                  : 'Sign in with Local Steward Vault'}
            </span>
          </button>

          {authConfig?.privyEnabled && (
            <button
              type="button"
              onClick={() => {
                setUseLocalVault((prev) => !prev)
                setError(null)
              }}
              className="text-center text-[12.5px] font-medium text-[#8e8e98] transition-colors hover:text-white"
            >
              {privyMode ? 'Use Local Steward Vault instead' : 'Use Privy authentication instead'}
            </button>
          )}
        </form>

        <p className="mt-6 text-center text-[12px] text-[#6e6e77]">
          {privyMode
            ? 'Verified via Privy ES256 JWKS'
            : 'Real Ed25519 + X25519 AES-256-GCM sealed vault'}
        </p>
      </div>
    </section>
  )
}
