import type {
  AccountAdvancedResponse,
  ApplePayReceipt,
  AuthProvider,
  AuthSessionView,
  BillingUsageResponse,
  BoostAmountCents,
  BoostPostResponse,
  ChatContact,
  ChatConversationSummary,
  ChatMessageRecord,
  CreatePoolInput,
  CreatePoolResponse,
  CreatorEarningsClaimResponse,
  CreatorEarningsResponse,
  CreditPackId,
  EncryptedDmEnvelope,
  EncryptedKeyBackup,
  ExtraCreditPack,
  FeedComment,
  FeedPost,
  FeedTag,
  FollowToggleResponse,
  PlanId,
  PledgePoolResponse,
  PoolDetailResponse,
  PoolsListResponse,
  ProfileDetailResponse,
  ProfileUpdateRequest,
  RefundPoolResponse,
  RelayerReceipt,
  SimulateExpirePoolResponse,
  StewardAuditEntry,
  StewardEvaluateResponse,
  StewardPolicyConfig,
  SubscriptionPlan,
  TopUpReceipt,
  UserProfile,
  VaultItem,
  WatchVideo,
  WithdrawPoolResponse,
} from './types'

const TOKEN_STORAGE_KEY = 'forever_session_token_v1'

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

  const response = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  })

  if (!response.ok) {
    let message = `Request failed (${response.status})`
    try {
      const errBody = (await response.json()) as { error?: string; reason?: string; message?: string }
      message = errBody.error ?? errBody.reason ?? errBody.message ?? message
    } catch {
      // keep status error
    }
    throw new ApiError(message, response.status)
  }

  return (await response.json()) as T
}

export async function fetchSession(): Promise<{
  authenticated: boolean
  session: AuthSessionView | null
  billing: BillingUsageResponse | null
}> {
  return apiRequest('/api/auth/session')
}

export async function createSession(params: {
  provider: AuthProvider
  handle: string
  displayName?: string
  email?: string
  dmPublicKeyHex?: string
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
  if (data.token) {
    setStoredToken(data.token)
  }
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
  rentModel?: { solPerMiB: number; note: string }
}> {
  return apiRequest('/api/billing/plans')
}

export async function fetchBillingUsage(): Promise<BillingUsageResponse> {
  return apiRequest('/api/billing/usage')
}

export async function submitApplePay(params: {
  planId: PlanId
  applePayToken: string
  cardLast4?: string
  biometricVerified?: boolean
}): Promise<{
  ok: true
  receipt: ApplePayReceipt
  usage: BillingUsageResponse
  auditEntry: StewardAuditEntry
}> {
  return apiRequest('/api/billing/apple-pay', {
    method: 'POST',
    body: JSON.stringify(params),
  })
}

export async function submitCreditTopUp(params: {
  packId: CreditPackId
  applePayToken: string
  cardLast4?: string
  biometricVerified?: boolean
}): Promise<{
  ok: true
  receipt: TopUpReceipt
  usage: BillingUsageResponse
  auditEntry: StewardAuditEntry
}> {
  return apiRequest('/api/billing/topup', {
    method: 'POST',
    body: JSON.stringify(params),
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
  items: FeedPost[]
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
}): Promise<{
  post: FeedPost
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
  return apiRequest(`/api/feed/${encodeURIComponent(postId)}/like`, {
    method: 'POST',
  })
}

export async function boostFeedPost(
  postId: string,
  amountCents: BoostAmountCents = 25,
): Promise<BoostPostResponse> {
  return apiRequest(`/api/feed/${encodeURIComponent(postId)}/boost`, {
    method: 'POST',
    body: JSON.stringify({ amountCents }),
  })
}

export async function fetchMyEarnings(): Promise<CreatorEarningsResponse> {
  return apiRequest('/api/earnings/me')
}

export async function claimMyEarnings(): Promise<CreatorEarningsClaimResponse> {
  return apiRequest('/api/earnings/claim', {
    method: 'POST',
  })
}

export async function fetchPools(): Promise<PoolsListResponse> {
  return apiRequest('/api/pools')
}

export async function fetchPool(poolId: string): Promise<PoolDetailResponse> {
  return apiRequest(`/api/pools/${encodeURIComponent(poolId)}`)
}

export async function createPool(input: CreatePoolInput): Promise<CreatePoolResponse> {
  return apiRequest('/api/pools', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function pledgePool(
  poolId: string,
  amountCents: number,
): Promise<PledgePoolResponse> {
  return apiRequest(`/api/pools/${encodeURIComponent(poolId)}/pledge`, {
    method: 'POST',
    body: JSON.stringify({ amountCents }),
  })
}

export async function withdrawPool(poolId: string): Promise<WithdrawPoolResponse> {
  return apiRequest(`/api/pools/${encodeURIComponent(poolId)}/withdraw`, {
    method: 'POST',
  })
}

export async function refundPool(poolId: string): Promise<RefundPoolResponse> {
  return apiRequest(`/api/pools/${encodeURIComponent(poolId)}/refund`, {
    method: 'POST',
  })
}

export async function simulateExpirePool(poolId: string): Promise<SimulateExpirePoolResponse> {
  return apiRequest(`/api/pools/${encodeURIComponent(poolId)}/expire-test`, {
    method: 'POST',
  })
}

export async function fetchPostComments(postId: string): Promise<{
  post: FeedPost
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
  auditEntry: StewardAuditEntry
}> {
  return apiRequest('/api/profiles/me', {
    method: 'PUT',
    body: JSON.stringify(input),
  })
}

export async function toggleFollowProfile(handle: string): Promise<FollowToggleResponse> {
  const clean = handle.trim().replace(/^@+/, '')
  return apiRequest(`/api/profiles/${encodeURIComponent(clean)}/follow`, {
    method: 'POST',
  })
}

export async function fetchWatchVideos(): Promise<{
  videos: WatchVideo[]
  musicLibraryUrl: string
  source: string
  updatedAt: string
}> {
  return apiRequest('/api/watch')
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
  autoReply?: boolean
}): Promise<{
  message: ChatMessageRecord
  reply?: ChatMessageRecord
  usage: BillingUsageResponse
  auditEntry: StewardAuditEntry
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
  const token = getStoredToken()
  if (!token) return rawUrl
  const sep = rawUrl.includes('?') ? '&' : '?'
  return `${rawUrl}${sep}token=${encodeURIComponent(token)}`
}

export async function fetchAccountAdvanced(): Promise<AccountAdvancedResponse> {
  return apiRequest('/api/account/advanced')
}

export async function exportEncryptedKeyBackup(passphrase: string): Promise<{
  encryptedBackup: EncryptedKeyBackup
  auditEntry: StewardAuditEntry
}> {
  return apiRequest('/api/account/advanced/export-encrypted', {
    method: 'POST',
    body: JSON.stringify({ passphrase }),
  })
}

export async function fetchStewardAudit(): Promise<{
  entries: StewardAuditEntry[]
  verified: boolean
  policy: StewardPolicyConfig
  policyAuthorityPublicKeyHex: string
}> {
  return apiRequest('/api/steward/audit')
}

export async function evaluateStewardGuard(params: {
  action: string
  programId: string
  estimatedRentLamports?: number
  lamportsTransfer?: number
  payloadBytes?: number
}): Promise<{ status: number; data: StewardEvaluateResponse }> {
  const token = getStoredToken()
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const res = await fetch('/api/steward/evaluate', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(params),
  })
  const data = (await res.json()) as StewardEvaluateResponse
  return { status: res.status, data }
}
