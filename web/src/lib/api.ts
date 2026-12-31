import {
  activateStaticPlan,
  blockStaticUserHandle,
  cancelStaticCreatorSubscription,
  claimStaticMyEarnings,
  createStaticFeedPost,
  createStaticPostComment,
  createStaticSession,
  createStaticVaultItem,
  enableStaticOnChainMode,
  exportStaticEncryptedKeyBackup,
  fetchStaticBlockedHandles,
  fetchStaticChatMessages,
  fetchStaticChatOverview,
  fetchStaticMyEarnings,
  fetchStaticOnChainFeed,
  fetchStaticPostComments,
  fetchStaticProfile,
  fetchStaticSession,
  fetchStaticVault,
  getAlternateGatewayMediaUrl,
  getConfiguredGatewayUrls,
  getCustomGatewayUrl,
  getLastActiveGatewayUrl,
  getStaticAuthConfig,
  getStaticBillingPlans,
  isStaticOnChainMode,
  logoutStaticSession,
  registerStaticDeviceChatKey,
  sendStaticEncryptedDm,
  setCustomGatewayUrl,
  submitStaticModerationReport,
  subscribeStaticCreator,
  tipStaticProfile,
  toggleStaticFeedLike,
  toggleStaticFollowProfile,
  unblockStaticUserHandle,
  updateStaticAutoExtraUsage,
  updateStaticMyProfile,
} from './static-iq'
import type {
  AuthConfigResponse,
  AuthSessionView,
  BillingUsageResponse,
  ChatContact,
  ChatConversationSummary,
  ChatMessageRecord,
  CreatorEarningsClaimResponse,
  CreatorEarningsResponse,
  CreatorSubscriptionResponse,
  CreditPackId,
  EncryptedDmEnvelope,
  EncryptedKeyBackup,
  ExtraCreditPack,
  FeedComment,
  FeedPostView,
  FeedTag,
  FollowToggleResponse,
  ModerationReport,
  PlanId,
  ProfileDetailResponse,
  ProfileUpdateRequest,
  RelayerReceipt,
  ReportReason,
  ReportTargetType,
  StripeCheckoutResponse,
  StripePortalResponse,
  SubscriptionPlan,
  TipAmountCents,
  TipProfileResponse,
  UserProfile,
  VaultItem,
} from './types'

export {
  getAlternateGatewayMediaUrl,
  getConfiguredGatewayUrls,
  getCustomGatewayUrl,
  getLastActiveGatewayUrl,
  isStaticOnChainMode,
  setCustomGatewayUrl,
}

const TOKEN_STORAGE_KEY = 'forever_session_token_v1'
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '')

let backendProbeResolved: boolean | null = null
let backendProbePromise: Promise<boolean> | null = null
let cachedProbeAuthConfig: AuthConfigResponse | null = null

export function resolveApiUrl(path: string): string {
  if (
    !API_BASE_URL ||
    /^https?:\/\//i.test(path) ||
    path.startsWith('data:') ||
    path.startsWith('blob:')
  ) {
    return path
  }
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`
}

export class ApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export function getStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY)
  } catch {
    return null
  }
}

export function setStoredToken(token: string | null) {
  try {
    if (token) window.localStorage.setItem(TOKEN_STORAGE_KEY, token)
    else window.localStorage.removeItem(TOKEN_STORAGE_KEY)
  } catch {
    // ignore storage restrictions
  }
}

async function resolveStaticMode(): Promise<boolean> {
  if (isStaticOnChainMode()) return true
  if (API_BASE_URL !== '') return false
  if (backendProbeResolved !== null) return backendProbeResolved

  if (!backendProbePromise) {
    backendProbePromise = (async () => {
      try {
        const response = await fetch(resolveApiUrl('/api/auth/config'), {
          credentials: 'include',
        })
        if (response.status === 404) {
          enableStaticOnChainMode()
          backendProbeResolved = true
          return true
        }
        const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
        if (!contentType.includes('application/json')) {
          enableStaticOnChainMode()
          backendProbeResolved = true
          return true
        }
        const parsed = (await response.json()) as Partial<AuthConfigResponse> | null
        if (response.ok && parsed && typeof parsed.privyEnabled === 'boolean') {
          cachedProbeAuthConfig = parsed as AuthConfigResponse
          backendProbeResolved = false
          return false
        }
        if (!response.ok) {
          backendProbeResolved = false
          return false
        }
        enableStaticOnChainMode()
        backendProbeResolved = true
        return true
      } catch {
        // Leave backend mode intact for transient network errors
        return false
      } finally {
        backendProbePromise = null
      }
    })()
  }

  return backendProbePromise
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getStoredToken()
  const headers = new Headers(init?.headers)
  if (!headers.has('Content-Type') && init?.body !== undefined) {
    headers.set('Content-Type', 'application/json')
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`)
  }

  const response = await fetch(resolveApiUrl(path), {
    ...init,
    headers,
    credentials: 'include',
  })

  if (!response.ok) {
    let message = `Request failed (${response.status})`
    try {
      const errBody = (await response.json()) as {
        error?: string
        reason?: string
        message?: string
      }
      message = errBody.error ?? errBody.reason ?? errBody.message ?? message
    } catch {
      // keep status error
    }
    throw new ApiError(message, response.status)
  }

  return (await response.json()) as T
}

export async function fetchAuthConfig(): Promise<AuthConfigResponse> {
  if (await resolveStaticMode()) {
    return getStaticAuthConfig()
  }
  if (cachedProbeAuthConfig) {
    const config = cachedProbeAuthConfig
    cachedProbeAuthConfig = null
    return config
  }
  return apiRequest('/api/auth/config')
}

export async function fetchSession(): Promise<{
  authenticated: boolean
  session: AuthSessionView | null
  billing: BillingUsageResponse | null
}> {
  if (await resolveStaticMode()) {
    return fetchStaticSession()
  }
  return apiRequest('/api/auth/session')
}

export async function createSession(params: {
  handle: string
  displayName?: string
  dmPublicKeyHex?: string
  acceptedTerms?: boolean
}): Promise<{
  token: string
  session: AuthSessionView
  billing: BillingUsageResponse
}> {
  if (await resolveStaticMode()) {
    return createStaticSession(params)
  }
  const data = await apiRequest<{
    token: string
    session: AuthSessionView
    billing: BillingUsageResponse
  }>('/api/auth/session', {
    method: 'POST',
    body: JSON.stringify(params),
  })
  if (data.token) setStoredToken(data.token)
  return data
}

export async function signInWithPrivy(params: {
  token: string
  handle?: string
  displayName?: string
  solanaAddress?: string
  dmPublicKeyHex?: string
  acceptedTerms?: boolean
}): Promise<{
  token: string
  session: AuthSessionView
  billing: BillingUsageResponse
}> {
  if (await resolveStaticMode()) {
    return createStaticSession({
      handle: params.handle || '@explorer',
      displayName: params.displayName,
      dmPublicKeyHex: params.dmPublicKeyHex,
      acceptedTerms: params.acceptedTerms,
    })
  }
  const data = await apiRequest<{
    token: string
    session: AuthSessionView
    billing: BillingUsageResponse
  }>('/api/auth/privy', {
    method: 'POST',
    body: JSON.stringify(params),
  })
  if (data.token) setStoredToken(data.token)
  return data
}

export async function logoutSession(): Promise<void> {
  if (await resolveStaticMode()) {
    logoutStaticSession()
    setStoredToken(null)
    return
  }
  try {
    await apiRequest('/api/auth/logout', { method: 'POST' })
  } finally {
    setStoredToken(null)
  }
}

export async function fetchBillingPlans(): Promise<{
  plans: SubscriptionPlan[]
  creditPacks: ExtraCreditPack[]
}> {
  if (await resolveStaticMode()) {
    return getStaticBillingPlans()
  }
  return apiRequest('/api/billing/plans')
}

export async function createStripeCheckout(params: {
  planId?: PlanId
  packId?: CreditPackId
  successUrl?: string
  cancelUrl?: string
}): Promise<StripeCheckoutResponse> {
  if (await resolveStaticMode()) {
    throw new ApiError('Checkout requires a connected Forever server.', 503)
  }
  const webBase =
    typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol)
      ? `${window.location.origin}${window.location.pathname}`
      : null
  const payload = {
    ...params,
    ...(params.successUrl
      ? { successUrl: params.successUrl }
      : webBase
        ? { successUrl: `${webBase}?checkout=success` }
        : {}),
    ...(params.cancelUrl
      ? { cancelUrl: params.cancelUrl }
      : webBase
        ? { cancelUrl: `${webBase}?checkout=cancel` }
        : {}),
  }
  return apiRequest('/api/billing/checkout', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export async function createStripePortal(params?: {
  returnUrl?: string
}): Promise<StripePortalResponse> {
  if (await resolveStaticMode()) {
    throw new ApiError('Subscription management requires a connected Forever server.', 503)
  }
  const defaultReturnUrl =
    typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol)
      ? `${window.location.origin}${window.location.pathname}`
      : undefined
  const returnUrl = params?.returnUrl ?? defaultReturnUrl
  return apiRequest('/api/billing/portal', {
    method: 'POST',
    body: JSON.stringify(returnUrl ? { returnUrl } : {}),
  })
}

export async function activateLocalPlan(planId: PlanId): Promise<{
  ok: true
  usage: BillingUsageResponse
}> {
  if (await resolveStaticMode()) {
    return activateStaticPlan(planId)
  }
  return apiRequest('/api/billing/apple-pay', {
    method: 'POST',
    body: JSON.stringify({ planId }),
  })
}

export async function purchaseLocalCredits(packId: CreditPackId): Promise<{
  ok: true
  usage: BillingUsageResponse
}> {
  if (await resolveStaticMode()) {
    throw new ApiError('Credit purchases require a connected Forever API server.', 503)
  }
  return apiRequest('/api/billing/topup', {
    method: 'POST',
    body: JSON.stringify({ packId }),
  })
}

export async function updateExtraUsagePreference(enabled: boolean): Promise<{
  ok: true
  usage: BillingUsageResponse
}> {
  if (await resolveStaticMode()) {
    return updateStaticAutoExtraUsage(enabled)
  }
  return apiRequest('/api/billing/extra-usage', {
    method: 'POST',
    body: JSON.stringify({ enabled }),
  })
}

export async function fetchFeed(forceRefresh = false): Promise<{
  items: FeedPostView[]
  liveCount: number
  source: string
  updatedAt: string
}> {
  if (await resolveStaticMode()) {
    return fetchStaticOnChainFeed(forceRefresh)
  }
  return apiRequest(forceRefresh ? '/api/feed?refresh=1' : '/api/feed')
}

export async function createFeedPost(params: {
  body: string
  tag?: FeedTag
  mediaUrl?: string
  subscribersOnly?: boolean
}): Promise<{
  post: FeedPostView
  usage: BillingUsageResponse
  receipt: RelayerReceipt
}> {
  if (await resolveStaticMode()) {
    return createStaticFeedPost(params)
  }
  return apiRequest('/api/feed', {
    method: 'POST',
    body: JSON.stringify(params),
  })
}

export async function toggleFeedLike(postId: string): Promise<{
  id: string
  likesCount: number
  likedByMe: boolean
}> {
  if (await resolveStaticMode()) {
    return toggleStaticFeedLike(postId)
  }
  return apiRequest(`/api/feed/${encodeURIComponent(postId)}/like`, { method: 'POST' })
}

export async function fetchMyEarnings(): Promise<CreatorEarningsResponse> {
  if (await resolveStaticMode()) {
    return fetchStaticMyEarnings()
  }
  return apiRequest('/api/earnings/me')
}

export async function claimMyEarnings(): Promise<CreatorEarningsClaimResponse> {
  if (await resolveStaticMode()) {
    return claimStaticMyEarnings()
  }
  return apiRequest('/api/earnings/claim', { method: 'POST' })
}

export async function fetchPostComments(postId: string): Promise<{
  post: FeedPostView
  comments: FeedComment[]
  total: number
}> {
  if (await resolveStaticMode()) {
    return fetchStaticPostComments(postId)
  }
  return apiRequest(`/api/feed/${encodeURIComponent(postId)}/comments`)
}

export async function createPostComment(
  postId: string,
  body: string,
): Promise<{
  comment: FeedComment
  commentsCount: number
  usage: BillingUsageResponse
  receipt: RelayerReceipt
}> {
  if (await resolveStaticMode()) {
    return createStaticPostComment(postId, body)
  }
  return apiRequest(`/api/feed/${encodeURIComponent(postId)}/comments`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  })
}

export async function fetchProfile(handle: string): Promise<ProfileDetailResponse> {
  if (await resolveStaticMode()) {
    return fetchStaticProfile(handle)
  }
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/profiles/${encodeURIComponent(clean)}`)
}

export async function updateMyProfile(
  input: ProfileUpdateRequest,
): Promise<{
  profile: UserProfile
  session: AuthSessionView
}> {
  if (await resolveStaticMode()) {
    return updateStaticMyProfile(input)
  }
  return apiRequest('/api/profiles/me', {
    method: 'PUT',
    body: JSON.stringify(input),
  })
}

export async function toggleFollowProfile(handle: string): Promise<FollowToggleResponse> {
  if (await resolveStaticMode()) {
    return toggleStaticFollowProfile(handle)
  }
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/profiles/${encodeURIComponent(clean)}/follow`, { method: 'POST' })
}

export async function tipProfile(
  handle: string,
  amountCents: TipAmountCents,
  note?: string,
): Promise<TipProfileResponse> {
  if (await resolveStaticMode()) {
    return tipStaticProfile(handle, amountCents, note)
  }
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/profiles/${encodeURIComponent(clean)}/tip`, {
    method: 'POST',
    body: JSON.stringify({ amountCents, ...(note ? { note } : {}) }),
  })
}

export async function subscribeToCreator(handle: string): Promise<CreatorSubscriptionResponse> {
  if (await resolveStaticMode()) {
    return subscribeStaticCreator(handle)
  }
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/profiles/${encodeURIComponent(clean)}/subscribe`, {
    method: 'POST',
  })
}

export async function cancelCreatorSubscription(
  handle: string,
): Promise<CreatorSubscriptionResponse> {
  if (await resolveStaticMode()) {
    return cancelStaticCreatorSubscription(handle)
  }
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/profiles/${encodeURIComponent(clean)}/subscribe`, {
    method: 'DELETE',
  })
}

export async function fetchChatOverview(): Promise<{
  myHandle: string
  myPublicKeyHex: string
  contacts: ChatContact[]
  conversations: ChatConversationSummary[]
}> {
  if (await resolveStaticMode()) {
    return fetchStaticChatOverview()
  }
  return apiRequest('/api/chat')
}

export async function registerDeviceChatKey(dmPublicKeyHex: string): Promise<{
  ok: true
  handle: string
  dmPublicKeyHex: string
  contacts: ChatContact[]
  conversations: ChatConversationSummary[]
}> {
  if (await resolveStaticMode()) {
    return registerStaticDeviceChatKey(dmPublicKeyHex)
  }
  return apiRequest('/api/chat/keys', {
    method: 'POST',
    body: JSON.stringify({ dmPublicKeyHex }),
  })
}

export async function fetchChatMessages(peerHandle: string): Promise<{
  peer: ChatContact
  messages: ChatMessageRecord[]
}> {
  if (await resolveStaticMode()) {
    return fetchStaticChatMessages(peerHandle)
  }
  return apiRequest(`/api/chat/messages?peer=${encodeURIComponent(peerHandle)}`)
}

export async function sendEncryptedDm(params: {
  recipientHandle: string
  envelope: EncryptedDmEnvelope
}): Promise<{
  message: ChatMessageRecord
  usage: BillingUsageResponse
}> {
  if (await resolveStaticMode()) {
    return sendStaticEncryptedDm(params)
  }
  return apiRequest('/api/chat/messages', {
    method: 'POST',
    body: JSON.stringify(params),
  })
}

export async function fetchVault(): Promise<{
  items: VaultItem[]
  totalBytes: number
  usage: BillingUsageResponse
}> {
  if (await resolveStaticMode()) {
    return fetchStaticVault()
  }
  return apiRequest('/api/vault')
}

export async function createVaultItem(params: {
  kind: 'note' | 'photo' | 'file'
  title: string
  mime?: string
  textContent?: string
  dataBase64?: string
  fileName?: string
}): Promise<{
  item: VaultItem
  usage: BillingUsageResponse
  receipt: RelayerReceipt
}> {
  if (await resolveStaticMode()) {
    return createStaticVaultItem(params)
  }
  return apiRequest('/api/vault', {
    method: 'POST',
    body: JSON.stringify(params),
  })
}

export function vaultRawHref(rawUrl: string): string {
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) {
    return rawUrl
  }
  const resolved = resolveApiUrl(rawUrl)
  const token = getStoredToken()
  if (!token) return resolved
  const sep = resolved.includes('?') ? '&' : '?'
  return `${resolved}${sep}token=${encodeURIComponent(token)}`
}

export async function exportEncryptedKeyBackup(passphrase: string): Promise<{
  encryptedBackup: EncryptedKeyBackup
}> {
  if (await resolveStaticMode()) {
    return exportStaticEncryptedKeyBackup(passphrase)
  }
  return apiRequest('/api/account/advanced/export-encrypted', {
    method: 'POST',
    body: JSON.stringify({ passphrase }),
  })
}

export async function submitModerationReport(params: {
  targetType: ReportTargetType
  targetId: string
  reason: ReportReason
  details?: string
}): Promise<{ ok: true; report: ModerationReport }> {
  if (await resolveStaticMode()) {
    return submitStaticModerationReport(params)
  }
  return apiRequest('/api/reports', {
    method: 'POST',
    body: JSON.stringify(params),
  })
}

export async function fetchBlockedHandles(): Promise<{ blockedHandles: string[] }> {
  if (await resolveStaticMode()) {
    return fetchStaticBlockedHandles()
  }
  return apiRequest('/api/blocks')
}

export async function blockUserHandle(handle: string): Promise<{
  ok: true
  blockedHandle: string
  blockedHandles: string[]
}> {
  if (await resolveStaticMode()) {
    return blockStaticUserHandle(handle)
  }
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/blocks/${encodeURIComponent(clean)}`, { method: 'POST' })
}

export async function unblockUserHandle(handle: string): Promise<{
  ok: true
  unblockedHandle: string
  blockedHandles: string[]
}> {
  if (await resolveStaticMode()) {
    return unblockStaticUserHandle(handle)
  }
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/blocks/${encodeURIComponent(clean)}`, { method: 'DELETE' })
}
