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
  SubscriptionPlan,
  TipAmountCents,
  TipProfileResponse,
  UserProfile,
  VaultItem,
} from './types'

const TOKEN_STORAGE_KEY = 'forever_session_token_v1'
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '')

export function resolveApiUrl(path: string): string {
  if (!API_BASE_URL || /^https?:\/\//i.test(path) || path.startsWith('data:')) {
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
  return apiRequest('/api/auth/config')
}

export async function fetchSession(): Promise<{
  authenticated: boolean
  session: AuthSessionView | null
  billing: BillingUsageResponse | null
}> {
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
  return apiRequest('/api/billing/plans')
}

export async function createStripeCheckout(params: {
  planId?: PlanId
  packId?: CreditPackId
}): Promise<StripeCheckoutResponse> {
  return apiRequest('/api/billing/checkout', {
    method: 'POST',
    body: JSON.stringify(params),
  })
}

export async function activateLocalPlan(planId: PlanId): Promise<{
  ok: true
  usage: BillingUsageResponse
}> {
  return apiRequest('/api/billing/apple-pay', {
    method: 'POST',
    body: JSON.stringify({ planId }),
  })
}

export async function purchaseLocalCredits(packId: CreditPackId): Promise<{
  ok: true
  usage: BillingUsageResponse
}> {
  return apiRequest('/api/billing/topup', {
    method: 'POST',
    body: JSON.stringify({ packId }),
  })
}

export async function updateExtraUsagePreference(enabled: boolean): Promise<{
  ok: true
  usage: BillingUsageResponse
}> {
  return apiRequest('/api/billing/extra-usage', {
    method: 'POST',
    body: JSON.stringify({ enabled }),
  })
}

export async function fetchFeed(): Promise<{
  items: FeedPostView[]
  liveCount: number
  source: string
  updatedAt: string
}> {
  return apiRequest('/api/feed')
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
  return apiRequest(`/api/feed/${encodeURIComponent(postId)}/like`, { method: 'POST' })
}

export async function fetchMyEarnings(): Promise<CreatorEarningsResponse> {
  return apiRequest('/api/earnings/me')
}

export async function claimMyEarnings(): Promise<CreatorEarningsClaimResponse> {
  return apiRequest('/api/earnings/claim', { method: 'POST' })
}

export async function fetchPostComments(postId: string): Promise<{
  post: FeedPostView
  comments: FeedComment[]
  total: number
}> {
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
  return apiRequest(`/api/feed/${encodeURIComponent(postId)}/comments`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  })
}

export async function fetchProfile(handle: string): Promise<ProfileDetailResponse> {
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/profiles/${encodeURIComponent(clean)}`)
}

export async function updateMyProfile(
  input: ProfileUpdateRequest,
): Promise<{
  profile: UserProfile
  session: AuthSessionView
}> {
  return apiRequest('/api/profiles/me', {
    method: 'PUT',
    body: JSON.stringify(input),
  })
}

export async function toggleFollowProfile(handle: string): Promise<FollowToggleResponse> {
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/profiles/${encodeURIComponent(clean)}/follow`, { method: 'POST' })
}

export async function tipProfile(
  handle: string,
  amountCents: TipAmountCents,
  note?: string,
): Promise<TipProfileResponse> {
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/profiles/${encodeURIComponent(clean)}/tip`, {
    method: 'POST',
    body: JSON.stringify({ amountCents, ...(note ? { note } : {}) }),
  })
}

export async function subscribeToCreator(handle: string): Promise<CreatorSubscriptionResponse> {
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/profiles/${encodeURIComponent(clean)}/subscribe`, {
    method: 'POST',
  })
}

export async function cancelCreatorSubscription(
  handle: string,
): Promise<CreatorSubscriptionResponse> {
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
  return apiRequest('/api/chat')
}

export async function registerDeviceChatKey(dmPublicKeyHex: string): Promise<{
  ok: true
  handle: string
  dmPublicKeyHex: string
  contacts: ChatContact[]
  conversations: ChatConversationSummary[]
}> {
  return apiRequest('/api/chat/keys', {
    method: 'POST',
    body: JSON.stringify({ dmPublicKeyHex }),
  })
}

export async function fetchChatMessages(peerHandle: string): Promise<{
  peer: ChatContact
  messages: ChatMessageRecord[]
}> {
  return apiRequest(`/api/chat/messages?peer=${encodeURIComponent(peerHandle)}`)
}

export async function sendEncryptedDm(params: {
  recipientHandle: string
  envelope: EncryptedDmEnvelope
}): Promise<{
  message: ChatMessageRecord
  usage: BillingUsageResponse
}> {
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
  return apiRequest('/api/vault', {
    method: 'POST',
    body: JSON.stringify(params),
  })
}

export function vaultRawHref(rawUrl: string): string {
  const resolved = resolveApiUrl(rawUrl)
  const token = getStoredToken()
  if (!token) return resolved
  const sep = resolved.includes('?') ? '&' : '?'
  return `${resolved}${sep}token=${encodeURIComponent(token)}`
}

export async function exportEncryptedKeyBackup(passphrase: string): Promise<{
  encryptedBackup: EncryptedKeyBackup
}> {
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
  return apiRequest('/api/reports', {
    method: 'POST',
    body: JSON.stringify(params),
  })
}

export async function fetchBlockedHandles(): Promise<{ blockedHandles: string[] }> {
  return apiRequest('/api/blocks')
}

export async function blockUserHandle(handle: string): Promise<{
  ok: true
  blockedHandle: string
  blockedHandles: string[]
}> {
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/blocks/${encodeURIComponent(clean)}`, { method: 'POST' })
}

export async function unblockUserHandle(handle: string): Promise<{
  ok: true
  unblockedHandle: string
  blockedHandles: string[]
}> {
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/blocks/${encodeURIComponent(clean)}`, { method: 'DELETE' })
}
