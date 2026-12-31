import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  PrivyProvider,
  useLogin,
  usePrivy,
  type PrivyClientConfig,
  type User,
} from '@privy-io/react-auth'

const PRIVY_PENDING_STORAGE_ID = 'forever_privy_pending_v1'

interface PendingPrivyFlow {
  acceptedTerms: boolean
  handle?: string
  startedAt: number
}

export interface PrivyAuthBridgeProps {
  appId: string
  handle?: string
  acceptedTerms: boolean
  onRequireTerms: () => void
  onError: (message: string | null) => void
  onComplete: (params: {
    token: string
    handle?: string
    displayName?: string
    solanaAddress?: string
    acceptedTerms: boolean
  }) => Promise<void>
}

function readPendingFlow(): PendingPrivyFlow | null {
  try {
    const raw = window.sessionStorage.getItem(PRIVY_PENDING_STORAGE_ID)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PendingPrivyFlow>
    if (
      parsed.acceptedTerms !== true ||
      typeof parsed.startedAt !== 'number' ||
      Date.now() - parsed.startedAt > 15 * 60 * 1000
    ) {
      window.sessionStorage.removeItem(PRIVY_PENDING_STORAGE_ID)
      return null
    }
    return {
      acceptedTerms: true,
      ...(typeof parsed.handle === 'string' && parsed.handle ? { handle: parsed.handle } : {}),
      startedAt: parsed.startedAt,
    }
  } catch {
    return null
  }
}

function writePendingFlow(handle?: string): void {
  try {
    const payload: PendingPrivyFlow = {
      acceptedTerms: true,
      ...(handle ? { handle } : {}),
      startedAt: Date.now(),
    }
    window.sessionStorage.setItem(PRIVY_PENDING_STORAGE_ID, JSON.stringify(payload))
  } catch {
    // Ignore storage restrictions
  }
}

function clearPendingFlow(): void {
  try {
    window.sessionStorage.removeItem(PRIVY_PENDING_STORAGE_ID)
  } catch {
    // Ignore storage restrictions
  }
}

function extractSolanaAddress(privyUser: User | null): string | undefined {
  if (!privyUser) return undefined

  const solanaWallets = privyUser.linkedAccounts.filter(
    (account): account is Extract<User['linkedAccounts'][number], { type: 'wallet' }> =>
      account.type === 'wallet' &&
      account.chainType === 'solana' &&
      typeof account.address === 'string' &&
      account.address.trim().length > 0,
  )

  const embedded = solanaWallets.find(
    (wallet) =>
      wallet.walletClientType === 'privy' || wallet.walletClientType === 'privy-v2',
  )
  if (embedded) return embedded.address.trim()
  if (solanaWallets[0]) return solanaWallets[0].address.trim()

  if (
    privyUser.wallet &&
    privyUser.wallet.chainType === 'solana' &&
    typeof privyUser.wallet.address === 'string' &&
    privyUser.wallet.address.trim().length > 0
  ) {
    return privyUser.wallet.address.trim()
  }

  return undefined
}

function extractDisplayName(privyUser: User | null): string | undefined {
  if (!privyUser) return undefined
  const googleName = privyUser.google?.name?.trim()
  if (googleName) return googleName

  const email = privyUser.email?.address ?? privyUser.google?.email ?? privyUser.apple?.email
  if (email && email.includes('@')) {
    const prefix = email.split('@')[0]?.trim()
    if (prefix) return prefix
  }
  return undefined
}

function PrivyAuthButtonInner({
  handle,
  acceptedTerms,
  onRequireTerms,
  onError,
  onComplete,
}: Omit<PrivyAuthBridgeProps, 'appId'>) {
  const { ready, authenticated, user, getAccessToken, logout } = usePrivy()
  const [busy, setBusy] = useState(false)
  const awaitingLoginRef = useRef(false)
  const exchangingRef = useRef(false)

  const latestHandleRef = useRef(handle)
  latestHandleRef.current = handle

  const latestOnCompleteRef = useRef(onComplete)
  latestOnCompleteRef.current = onComplete

  const latestOnErrorRef = useRef(onError)
  latestOnErrorRef.current = onError

  const exchangePrivySession = useCallback(
    async (privyUser: User | null, overrideHandle?: string) => {
      if (exchangingRef.current) return
      exchangingRef.current = true
      setBusy(true)
      latestOnErrorRef.current(null)

      try {
        const token = await getAccessToken()
        if (!token) {
          throw new Error('Sign in did not return a valid session. Please try again.')
        }

        const effectiveHandle = overrideHandle ?? latestHandleRef.current
        const solanaAddress = extractSolanaAddress(privyUser)
        const displayName = extractDisplayName(privyUser)

        await latestOnCompleteRef.current({
          token,
          ...(effectiveHandle ? { handle: effectiveHandle } : {}),
          ...(displayName ? { displayName } : {}),
          ...(solanaAddress ? { solanaAddress } : {}),
          acceptedTerms: true,
        })
      } catch (err) {
        latestOnErrorRef.current(
          err instanceof Error ? err.message : 'Sign in failed. Please try again.',
        )
      } finally {
        awaitingLoginRef.current = false
        clearPendingFlow()
        exchangingRef.current = false
        setBusy(false)
      }
    },
    [getAccessToken],
  )

  const { login } = useLogin({
    onComplete: ({ user: loggedInUser, wasAlreadyAuthenticated }) => {
      const pending = readPendingFlow()
      if (!awaitingLoginRef.current && !pending) {
        if (wasAlreadyAuthenticated) return
        return
      }
      void exchangePrivySession(loggedInUser, pending?.handle)
    },
    onError: (code) => {
      awaitingLoginRef.current = false
      clearPendingFlow()
      setBusy(false)
      if (code === 'exited_auth_flow') return
      latestOnErrorRef.current('Sign in did not complete. Please try again.')
    },
  })

  useEffect(() => {
    if (!ready || !authenticated || exchangingRef.current) return
    const pending = readPendingFlow()
    if (!awaitingLoginRef.current && !pending) return
    void exchangePrivySession(user, pending?.handle)
  }, [ready, authenticated, user, exchangePrivySession])

  const handleContinueClick = async () => {
    if (busy || !ready) return
    onError(null)

    if (!acceptedTerms) {
      onRequireTerms()
      return
    }

    awaitingLoginRef.current = true
    writePendingFlow(handle)

    if (authenticated) {
      setBusy(true)
      try {
        await logout()
      } catch {
        // Proceed to fresh login modal even if stale session cleanup fails
      } finally {
        setBusy(false)
      }
    }

    login()
  }

  return (
    <button
      type="button"
      disabled={busy || !ready || !acceptedTerms}
      onClick={() => void handleContinueClick()}
      className="mt-1 inline-flex min-h-[48px] w-full items-center justify-center rounded-full bg-[#eff3f4] px-5 text-[15px] font-bold text-black transition-opacity hover:bg-white active:scale-[0.99] disabled:opacity-40"
    >
      <span>
        {busy
          ? 'Signing in...'
          : !ready
            ? 'Loading sign-in...'
            : 'Continue with Apple, Google, or Email'}
      </span>
    </button>
  )
}

export default function PrivyAuthBridge({ appId, ...rest }: PrivyAuthBridgeProps) {
  const config = useMemo<PrivyClientConfig>(
    () => ({
      appearance: {
        theme: 'dark',
        accentColor: '#1d9bf0',
        landingHeader: 'Sign in to Forever',
        loginMessage: 'Permanent posts, media, and private chats.',
      },
      loginMethods: ['apple', 'google', 'email', 'passkey'],
      embeddedWallets: {
        solana: {
          createOnLogin: 'users-without-wallets',
        },
      },
    }),
    [],
  )

  return (
    <PrivyProvider appId={appId} config={config}>
      <PrivyAuthButtonInner {...rest} />
    </PrivyProvider>
  )
}
