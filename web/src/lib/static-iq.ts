import {
  DEFAULT_BLOCKCHAN_TABLE_ID,
  DEFAULT_GLOBAL_FEED_TABLE_ID,
  DEFAULT_IQ_GATEWAYS,
  DEFAULT_SOLTUBE_TABLE_ID,
  IQ_BLOCKCHAN_BOARDS,
  buildGatewayMediaUrls,
  fetchTableRowsWithFailover,
  isAllowedGatewayHost,
  normalizeGatewayUrl,
  parseGatewayList,
} from '@shared/iq-gateway'
import { isValidX25519PubHex } from '@shared/crypto'
import type { StewardAuditEntry } from '@shared/types'
import { getOrCreateDeviceKeypair } from './crypto'
import type {
  AuthConfigResponse,
  AuthSessionView,
  BillingUsageResponse,
  ChatContact,
  ChatConversationSummary,
  ChatMessageRecord,
  CreatorEarningsClaimResponse,
  CreatorEarningsResponse,
  CreatorSubscriptionPriceCents,
  CreatorSubscriptionResponse,
  EncryptedDmEnvelope,
  EncryptedKeyBackup,
  ExtraCreditPack,
  FeedComment,
  FeedMediaKind,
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
  SubscriptionPlan,
  TipAmountCents,
  TipProfileResponse,
  UserProfile,
  VaultItem,
} from './types'

const CUSTOM_GATEWAY_STORAGE_KEY = 'forever_iq_gateway_v1'
const STATIC_STATE_STORAGE_KEY = 'forever_static_state_v1'
const STATIC_VAULT_STORAGE_KEY = 'forever_static_vault_v1'

const MAX_LIVE_ONCHAIN_POSTS = 120
const MAX_VAULT_FILE_BYTES = 5 * 1024 * 1024
const STATIC_FEED_CACHE_TTL_MS = 60_000
const IQ_CODE_IN_PROGRAM_ID = '9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs'

const BASE58_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,128}$/
const SOLANA_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const DIRECT_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|avif|svg)$/i
const IQ_GATEWAY_MEDIA_PATH_RE = /^\/(img|media)\/[^/]+/i
const HTML_VIEWER_HOSTS = new Set(['ibb.co', 'www.ibb.co', 'prompthero.com', 'www.prompthero.com'])
const EXTENSIONLESS_IMAGE_HOSTS = new Set([
  'arweave.net',
  'gateway.irys.xyz',
  'irys.xyz',
  'i.imgur.com',
  'i.ibb.co',
  'pbs.twimg.com',
])

const EXPLICIT_API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '')
let staticOnChainModeEnabled =
  import.meta.env.VITE_STATIC_PAGES === '1' && EXPLICIT_API_BASE.length === 0
let lastActiveGatewayUrl: string | null = null

let cachedOnChainPosts: FeedPostView[] | null = null
let cachedOnChainUpdatedAt = ''
let cachedOnChainSource: 'live-gateway' | 'offline' = 'offline'
let cachedOnChainFetchedAt = 0
let cachedPoolKey = ''
let inFlightOnChainFetch: {
  poolKey: string
  promise: Promise<{
    posts: FeedPostView[]
    source: 'live-gateway' | 'offline'
    updatedAt: string
  }>
} | null = null

const onChainWalletByHandle = new Map<string, string>()

interface StaticProfileState {
  handle: string
  displayName: string
  bio: string
  location: string
  website: string
  avatarHue: number
  avatarUrl?: string
  joinedAt: string
  acceptedTermsAt: string
  subscriptionsEnabled: boolean
  subscriptionPriceCents: CreatorSubscriptionPriceCents
  dmPublicKeyHex: string
}

interface StaticPersistedState {
  signedOut: boolean
  profile: StaticProfileState
  localPosts: FeedPostView[]
  commentsByPostId: Record<string, FeedComment[]>
  likedPostIds: string[]
  followingHandles: string[]
  blockedHandles: string[]
  reports: ModerationReport[]
  chatMessagesByPeer: Record<string, ChatMessageRecord[]>
  autoUseExtraCredits: boolean
}

const STATIC_SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  {
    id: 'forever',
    name: 'Forever',
    priceMonthlyUsd: 4.99,
    priceDisplay: '$4.99/mo',
    tagline: 'Everyday permanent feed, private chat, and vault.',
    savesPerMonth: 100,
    mediaBytesPerMonth: 5 * 1024 * 1024,
    mediaLabel: '5 MB',
    unlimitedEncryptedDms: true,
    dmLimitPerMonth: null,
    priorityBackup: false,
    features: [
      '100 permanent saves every month',
      '5 MB permanent photo and note vault',
      'Unlimited end-to-end encrypted chats',
    ],
    estimatedMonthlyRentLamportsCap: 15_000_000,
  },
  {
    id: 'plus',
    name: 'Forever Plus',
    priceMonthlyUsd: 9.99,
    priceDisplay: '$9.99/mo',
    tagline: '3x monthly allowance for active posting and photo backup.',
    savesPerMonth: 300,
    mediaBytesPerMonth: 15 * 1024 * 1024,
    mediaLabel: '15 MB',
    unlimitedEncryptedDms: true,
    dmLimitPerMonth: null,
    priorityBackup: false,
    popular: true,
    features: [
      '300 permanent saves every month',
      '15 MB permanent photo and file vault',
      'Unlimited end-to-end encrypted chats',
    ],
    estimatedMonthlyRentLamportsCap: 35_000_000,
  },
  {
    id: 'pro',
    name: 'Forever Pro',
    priceMonthlyUsd: 19.99,
    priceDisplay: '$19.99/mo',
    tagline: '10x monthly allowance for heavy media archives.',
    savesPerMonth: 1000,
    mediaBytesPerMonth: 35 * 1024 * 1024,
    mediaLabel: '35 MB',
    unlimitedEncryptedDms: true,
    dmLimitPerMonth: null,
    priorityBackup: true,
    features: [
      '1,000 permanent saves every month',
      '35 MB permanent media vault',
      'Unlimited end-to-end encrypted chats',
    ],
    estimatedMonthlyRentLamportsCap: 85_000_000,
  },
]

const STATIC_CREDIT_PACKS: ExtraCreditPack[] = [
  {
    id: 'credits_5',
    name: '+$5 Extra Credits',
    amountUsd: 5,
    amountCents: 500,
    priceDisplay: '$5',
    summary: 'Covers up to 100 extra saves or 10 MB media. Never expires.',
  },
  {
    id: 'credits_10',
    name: '+$10 Extra Credits',
    amountUsd: 10,
    amountCents: 1000,
    priceDisplay: '$10',
    summary: 'Covers up to 200 extra saves or 20 MB media. Never expires.',
    popular: true,
  },
  {
    id: 'credits_25',
    name: '+$25 Extra Credits',
    amountUsd: 25,
    amountCents: 2500,
    priceDisplay: '$25',
    summary: 'Covers up to 500 extra saves or 50 MB media. Never expires.',
  },
]

function dedupeUrls(list: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of list) {
    const normalized = normalizeGatewayUrl(raw)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    out.push(normalized)
  }
  return out
}

export function isStaticOnChainMode(): boolean {
  return staticOnChainModeEnabled
}

export function enableStaticOnChainMode(): void {
  staticOnChainModeEnabled = true
}

export function getCustomGatewayUrl(): string | null {
  try {
    const raw = window.localStorage.getItem(CUSTOM_GATEWAY_STORAGE_KEY)
    if (!raw) return null
    return normalizeGatewayUrl(raw)
  } catch {
    return null
  }
}

export function getConfiguredGatewayUrls(): string[] {
  const candidates: string[] = []
  const custom = getCustomGatewayUrl()
  if (custom) candidates.push(custom)

  const envSingle = normalizeGatewayUrl(import.meta.env.VITE_IQ_GATEWAY_URL ?? '')
  if (envSingle) candidates.push(envSingle)

  const envList = parseGatewayList(import.meta.env.VITE_IQ_GATEWAY_URLS, DEFAULT_IQ_GATEWAYS)
  candidates.push(...envList, ...DEFAULT_IQ_GATEWAYS)
  return dedupeUrls(candidates)
}

export function setCustomGatewayUrl(url: string | null): void {
  if (url === null || url.trim().length === 0) {
    try {
      window.localStorage.removeItem(CUSTOM_GATEWAY_STORAGE_KEY)
    } catch {
      // ignore storage restrictions
    }
    invalidateStaticFeedCache()
    return
  }

  const normalized = normalizeGatewayUrl(url)
  if (!normalized) {
    throw new Error('Enter a valid http:// or https:// IQ Gateway URL.')
  }

  try {
    window.localStorage.setItem(CUSTOM_GATEWAY_STORAGE_KEY, normalized)
  } catch {
    // ignore storage restrictions
  }
  invalidateStaticFeedCache()
}

export function getLastActiveGatewayUrl(): string | null {
  return lastActiveGatewayUrl ?? getConfiguredGatewayUrls()[0] ?? null
}

export function invalidateStaticFeedCache(): void {
  cachedOnChainPosts = null
  cachedOnChainFetchedAt = 0
  cachedPoolKey = ''
  inFlightOnChainFetch = null
}

export function getAlternateGatewayMediaUrl(currentUrl: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(currentUrl)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null
  }

  const pool = dedupeUrls([...getConfiguredGatewayUrls(), ...DEFAULT_IQ_GATEWAYS])
  if (!isAllowedGatewayHost(parsed.hostname, pool)) {
    return null
  }

  for (const gateway of pool) {
    try {
      const candidate = new URL(gateway)
      if (candidate.origin !== parsed.origin) {
        return `${candidate.origin}${parsed.pathname}${parsed.search}`
      }
    } catch {
      // skip invalid gateway entry
    }
  }
  return null
}

function stripDashes(text: string): string {
  return text.replace(/[\u2013\u2014]/g, '-').trim()
}

function hueFromSeed(seed: string): number {
  let acc = 0
  for (let i = 0; i < seed.length; i += 1) {
    acc = (acc * 31 + seed.charCodeAt(i)) % 360
  }
  return acc
}

function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0')
  }
  return hex
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

function decodeBase64ToBytes(raw: string): Uint8Array {
  const trimmed = raw.trim()
  const commaIdx = trimmed.indexOf(',')
  const payload =
    trimmed.startsWith('data:') && commaIdx !== -1 ? trimmed.slice(commaIdx + 1) : trimmed
  const binary = atob(payload.replace(/\s+/g, ''))
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

function decodeBase64Utf8(raw: string): string {
  return new TextDecoder().decode(decodeBase64ToBytes(raw))
}

function sha256FallbackHex(input: Uint8Array): string {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ])
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const bitLen = input.length * 8
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(input)
  padded[input.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  const W = new Uint32Array(64)
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      W[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((W[i - 15] >>> 7) | (W[i - 15] << 25)) ^
        ((W[i - 15] >>> 18) | (W[i - 15] << 14)) ^
        (W[i - 15] >>> 3)
      const s1 =
        ((W[i - 2] >>> 17) | (W[i - 2] << 15)) ^
        ((W[i - 2] >>> 19) | (W[i - 2] << 13)) ^
        (W[i - 2] >>> 10)
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = H
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    H[0] = (H[0] + a) >>> 0
    H[1] = (H[1] + b) >>> 0
    H[2] = (H[2] + c) >>> 0
    H[3] = (H[3] + d) >>> 0
    H[4] = (H[4] + e) >>> 0
    H[5] = (H[5] + f) >>> 0
    H[6] = (H[6] + g) >>> 0
    H[7] = (H[7] + h) >>> 0
  }
  let hex = ''
  for (let i = 0; i < 8; i += 1) {
    hex += H[i].toString(16).padStart(8, '0')
  }
  return hex
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer)
    return bytesToHex(new Uint8Array(digest))
  }
  return sha256FallbackHex(bytes)
}

function stableShortHash(input: string): string {
  const bytes = new TextEncoder().encode(input)
  return sha256FallbackHex(bytes).slice(0, 16)
}

function isValidBase58Signature(value: string): boolean {
  return BASE58_SIG_RE.test(value.trim())
}

function hasDataUriBlob(text: string): boolean {
  return /^\s*data:[^,]+;base64,/i.test(text) || (text.includes(';base64,') && text.length > 512)
}

function extractDataUriFilename(raw: string): string | null {
  const match = raw.match(/^data:[^;,]+;[^,]*\bname=([^;,]+)/i)
  if (!match?.[1]) return null
  let decoded = match[1]
  try {
    decoded = decodeURIComponent(decoded)
  } catch {
    // keep raw filename
  }
  const clean = stripDashes(decoded).slice(0, 120)
  return clean.length > 0 ? clean : null
}

function toIsoTimestamp(primary: unknown, fallback?: unknown): string {
  for (const candidate of [primary, fallback]) {
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
      const ms = candidate > 1_000_000_000_000 ? candidate : candidate * 1000
      const date = new Date(ms)
      if (!Number.isNaN(date.getTime())) {
        return date.toISOString()
      }
    }
  }
  return new Date().toISOString()
}

function shortHandleFromAddress(address: unknown, fallback: string): string {
  if (typeof address !== 'string') return fallback
  const clean = address.trim().replace(/[^a-zA-Z0-9]/g, '').toLowerCase()
  if (clean.length < 4) return fallback
  return `@${clean.slice(0, 8)}`
}

function shortDisplayFromAddress(address: unknown, fallback: string): string {
  if (typeof address !== 'string') return fallback
  const trimmed = address.trim()
  if (trimmed.length < 8) return fallback
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`
}

function recordOnChainWallet(handle: string, rawAddress: unknown): void {
  if (typeof rawAddress !== 'string') return
  const addr = rawAddress.trim()
  if (SOLANA_PUBKEY_RE.test(addr)) {
    onChainWalletByHandle.set(handle.toLowerCase(), addr)
  }
}

function resolveStaticBlockchanImageUrl(
  rawImg: unknown,
  gatewayBase: string,
  pool: readonly string[],
): string | undefined {
  if (typeof rawImg !== 'string') return undefined
  const trimmed = rawImg.trim()
  if (!trimmed) return undefined
  if (isValidBase58Signature(trimmed)) {
    return buildGatewayMediaUrls(trimmed, [gatewayBase, ...pool], 'img')[0]
  }
  if (!trimmed.startsWith('https://')) return undefined

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || parsed.hostname.length === 0) return undefined
    const host = parsed.hostname.toLowerCase()
    const pathname = parsed.pathname
    if (HTML_VIEWER_HOSTS.has(host)) return undefined

    const allowedPool = dedupeUrls([gatewayBase, ...pool, ...DEFAULT_IQ_GATEWAYS])
    if (isAllowedGatewayHost(host, allowedPool) && IQ_GATEWAY_MEDIA_PATH_RE.test(pathname)) {
      return parsed.toString()
    }
    if (DIRECT_IMAGE_EXT_RE.test(pathname)) {
      return parsed.toString()
    }
    if (
      (EXTENSIONLESS_IMAGE_HOSTS.has(host) || host.endsWith('.arweave.net')) &&
      pathname.length > 1
    ) {
      return parsed.toString()
    }
  } catch {
    return undefined
  }
  return undefined
}

function formatDuration(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return 'HD'
  const mins = Math.floor(sec / 60)
  const rem = Math.floor(sec % 60)
  return `${mins}:${rem.toString().padStart(2, '0')}`
}

function parseArtistAndTitle(rawTitle: string): { artist: string; title: string } {
  const clean = stripDashes(rawTitle).replace(/\s+/g, ' ').replace(/\.mp4$/i, '').trim()
  const dashIdx = clean.indexOf(' - ')
  if (dashIdx > 0 && dashIdx < 40) {
    return {
      artist: clean.slice(0, dashIdx).trim(),
      title: clean.slice(dashIdx + 3).trim(),
    }
  }
  const colonIdx = clean.indexOf(': ')
  if (colonIdx > 0 && colonIdx < 24) {
    return {
      artist: clean.slice(0, colonIdx).trim(),
      title: clean.slice(colonIdx + 2).trim(),
    }
  }
  const quoteMatch = clean.match(/^([^'"]+?)\s+['"]([^'"]+)['"](.*)$/)
  if (quoteMatch) {
    return {
      artist: quoteMatch[1].trim(),
      title: `${quoteMatch[2]}${quoteMatch[3]}`.trim(),
    }
  }
  return { artist: 'On-Chain Media', title: clean }
}

function isLowQualityTestTitle(rawTitle: string): boolean {
  return /\b(shit|fixtheaudio|testupload|asdf)\b/i.test(rawTitle) || /shit$/i.test(rawTitle)
}

function parseGlobalFeedRow(
  row: Record<string, unknown>,
  gatewayBase: string,
  pool: readonly string[],
): FeedPostView | null {
  const txSig =
    typeof row.__txSignature === 'string'
      ? row.__txSignature.trim()
      : typeof row.signature === 'string'
        ? row.signature.trim()
        : ''
  if (txSig.length < 32) return null

  const who =
    typeof row.who === 'string' && row.who.trim().length > 0
      ? row.who.trim()
      : typeof row.__signer === 'string'
        ? row.__signer.trim()
        : ''
  const authorHandle = shortHandleFromAddress(who, '@onchain')
  const authorName = shortDisplayFromAddress(who, 'On-Chain User')
  recordOnChainWallet(authorHandle, who)

  const createdAt = toIsoTimestamp(row.__blockTime, row.time)
  const avatarHue = hueFromSeed(who || txSig)
  const kind = typeof row.kind === 'string' ? row.kind.trim().toLowerCase() : ''
  const rawBody = typeof row.body === 'string' ? row.body : ''
  const id = `feed_iq_${stableShortHash(txSig)}`

  const explicitCaption =
    typeof row.caption === 'string' && row.caption.trim()
      ? stripDashes(row.caption).slice(0, 500)
      : typeof row.title === 'string' && row.title.trim()
        ? stripDashes(row.title).slice(0, 500)
        : typeof row.name === 'string' && row.name.trim()
          ? stripDashes(row.name).slice(0, 500)
          : ''

  const basePost = {
    id,
    authorHandle,
    authorName,
    avatarHue,
    sourceLabel: 'IQ Feed',
    savedForever: true as const,
    createdAt,
    likesCount: 0,
    commentsCount: 0,
    provenance: {
      source: 'live-gateway' as const,
      txSignature: txSig,
    },
  }

  if (kind === 'image') {
    const imageUrl = buildGatewayMediaUrls(txSig, [gatewayBase, ...pool], 'img')[0]
    let caption = explicitCaption
    if (!caption) {
      if (rawBody.startsWith('data:')) {
        caption = extractDataUriFilename(rawBody) || ''
      } else if (!hasDataUriBlob(rawBody) && rawBody.trim().length > 0) {
        caption = stripDashes(rawBody).slice(0, 2000)
      }
    }
    return {
      ...basePost,
      body: caption,
      mediaKind: 'photo',
      imageUrl,
      mediaUrl: imageUrl,
      mediaMime: 'image/png',
      tag: 'Photo',
    }
  }

  if (kind === 'text' || kind === 'note') {
    if (hasDataUriBlob(rawBody)) return null
    const body = stripDashes(rawBody).slice(0, 4000)
    if (!body) return null
    return {
      ...basePost,
      body,
      mediaKind: kind === 'note' ? 'note' : 'text',
      tag: kind === 'note' ? 'Note' : 'Community',
    }
  }

  if (kind === 'audio' || kind === 'file') {
    const fallbackLabel = kind === 'audio' ? 'On-chain audio clip' : 'On-chain file archive'
    let body = explicitCaption
    if (!body) {
      if (rawBody.startsWith('data:')) {
        body = extractDataUriFilename(rawBody) || fallbackLabel
      } else if (!hasDataUriBlob(rawBody) && rawBody.trim().length > 0) {
        body = stripDashes(rawBody).slice(0, 500)
      } else {
        body = fallbackLabel
      }
    }
    return {
      ...basePost,
      body,
      mediaKind: kind,
      tag: kind === 'audio' ? 'Music' : 'Note',
    }
  }

  if (kind === 'token') {
    if (!rawBody || hasDataUriBlob(rawBody)) return null
    try {
      const parsed = JSON.parse(rawBody) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      const name = typeof parsed.name === 'string' ? stripDashes(parsed.name).slice(0, 80) : ''
      const symbol =
        typeof parsed.symbol === 'string' ? stripDashes(parsed.symbol).slice(0, 32) : ''
      const srcSig = typeof parsed.src === 'string' ? parsed.src.trim() : ''
      const imageUrl = isValidBase58Signature(srcSig)
        ? buildGatewayMediaUrls(srcSig, [gatewayBase, ...pool], 'img')[0]
        : undefined
      if (!imageUrl && !name && !symbol) return null
      const subject = name || symbol || undefined
      const body =
        symbol && name && symbol.toLowerCase() !== name.toLowerCase() ? `$${symbol}` : ''
      return {
        ...basePost,
        ...(subject ? { subject } : {}),
        body,
        mediaKind: imageUrl ? 'photo' : 'text',
        ...(imageUrl ? { imageUrl, mediaUrl: imageUrl, mediaMime: 'image/png' } : {}),
        tag: imageUrl ? 'Photo' : 'Community',
      }
    } catch {
      return null
    }
  }

  return null
}

function parseBlockchanRow(
  row: Record<string, unknown>,
  boardLabel: string,
  gatewayBase: string,
  pool: readonly string[],
): FeedPostView | null {
  const txSig =
    typeof row.__txSignature === 'string'
      ? row.__txSignature.trim()
      : typeof row.signature === 'string'
        ? row.signature.trim()
        : ''
  if (txSig.length < 32) return null

  const subject = typeof row.sub === 'string' ? stripDashes(row.sub).slice(0, 160) : ''
  const body =
    typeof row.com === 'string' && !hasDataUriBlob(row.com)
      ? stripDashes(row.com).slice(0, 4000)
      : ''
  const imageUrl = resolveStaticBlockchanImageUrl(row.img, gatewayBase, pool)
  if (!subject && !body && !imageUrl) return null

  const rawName = typeof row.name === 'string' ? stripDashes(row.name).slice(0, 48) : ''
  const authorName = rawName.length > 0 ? rawName : 'Anonymous'
  const signer = typeof row.__signer === 'string' ? row.__signer.trim() : ''
  const authorHandle = shortHandleFromAddress(signer, '@anonymous')
  recordOnChainWallet(authorHandle, signer)
  const createdAt = toIsoTimestamp(row.time, row.__blockTime)
  const mediaKind: FeedMediaKind = imageUrl ? 'photo' : 'text'

  return {
    id: `feed_bc_${stableShortHash(txSig)}`,
    authorHandle,
    authorName,
    avatarHue: hueFromSeed(signer || txSig),
    ...(subject ? { subject } : {}),
    body,
    mediaKind,
    ...(imageUrl ? { imageUrl, mediaUrl: imageUrl } : {}),
    sourceLabel: boardLabel,
    tag: imageUrl ? 'Photo' : 'Community',
    savedForever: true,
    createdAt,
    likesCount: 0,
    commentsCount: 0,
    provenance: {
      source: 'live-gateway',
      txSignature: txSig,
    },
  }
}

function parseSolTubeAndCatalogVideos(
  soltubeResult: { rows: Record<string, unknown>[]; gateway: string } | null,
  blockchanCatalogResult: { rows: Record<string, unknown>[]; gateway: string } | null,
  pool: readonly string[],
): FeedPostView[] {
  const bySig = new Map<string, FeedPostView>()
  const seenTitleKeys = new Set<string>()

  if (soltubeResult) {
    for (const row of soltubeResult.rows) {
      const src = typeof row.src === 'string' ? row.src.trim() : ''
      if (src.length < 32) continue
      if (typeof row.size === 'number' && row.size < 2_000_000) continue
      const rawTitle = typeof row.title === 'string' ? row.title : 'Untitled Video'
      if (isLowQualityTestTitle(rawTitle)) continue

      const { artist, title } = parseArtistAndTitle(rawTitle)
      const titleKey = `${artist.toLowerCase()}::${title.toLowerCase().replace(/[^a-z0-9]/g, '')}`
      if (seenTitleKeys.has(titleKey)) continue
      seenTitleKeys.add(titleKey)

      const dur = typeof row.dur === 'number' ? row.dur : null
      const resLabel = typeof row.res === 'number' && row.res > 0 ? `${row.res}p` : 'HD'
      const createdAt = toIsoTimestamp(row.__blockTime, row.time)
      const signer =
        typeof row.__signer === 'string'
          ? row.__signer.trim()
          : typeof row.who === 'string'
            ? row.who.trim()
            : ''
      const txSig =
        typeof row.__txSignature === 'string' && row.__txSignature.trim().length > 0
          ? row.__txSignature.trim()
          : typeof row.signature === 'string' && row.signature.trim().length > 0
            ? row.signature.trim()
            : src
      const authorHandle = shortHandleFromAddress(signer, '@onchain')
      recordOnChainWallet(authorHandle, signer)
      const authorName =
        artist && artist !== 'On-Chain Media'
          ? artist
          : shortDisplayFromAddress(signer, 'On-Chain Media')
      const body = artist && artist !== 'On-Chain Media' ? `${artist} - ${title}` : title
      const videoUrl = buildGatewayMediaUrls(src, [soltubeResult.gateway, ...pool], 'media')[0]
      const posterDataUrl =
        typeof row.poster === 'string' && row.poster.startsWith('data:image/')
          ? row.poster
          : undefined

      bySig.set(src, {
        id: `feed_live_${src.slice(0, 16)}`,
        authorHandle,
        authorName,
        avatarHue: hueFromSeed(src),
        body,
        mediaKind: 'video',
        sourceLabel: 'SolTube',
        mediaMime: 'video/mp4',
        videoUrl,
        ...(posterDataUrl ? { videoPosterUrl: posterDataUrl } : {}),
        videoTitle: title,
        videoArtist: artist,
        videoDuration: formatDuration(dur),
        videoResolution: resLabel,
        tag: /movie|film/i.test(title) ? 'Video' : 'Music',
        savedForever: true,
        createdAt,
        likesCount: 0,
        commentsCount: 0,
        provenance: {
          source: 'live-gateway',
          txSignature: txSig,
        },
      })
    }
  }

  if (blockchanCatalogResult) {
    for (const row of blockchanCatalogResult.rows) {
      const encodedPayload =
        typeof row.data === 'string'
          ? row.data
          : typeof row.body === 'string'
            ? row.body
            : ''
      if (!encodedPayload) continue

      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(decodeBase64Utf8(encodedPayload)) as Record<string, unknown>
      } catch {
        continue
      }

      const mime = typeof parsed.mime === 'string' ? parsed.mime : ''
      const category = typeof parsed.category === 'string' ? parsed.category : ''
      if (category !== 'video' && !mime.startsWith('video/')) continue

      const sourceSig = typeof parsed.sourceSig === 'string' ? parsed.sourceSig.trim() : ''
      if (sourceSig.length < 32 || bySig.has(sourceSig)) continue

      const rawName = typeof parsed.name === 'string' ? parsed.name : 'Saved Video'
      if (isLowQualityTestTitle(rawName)) continue
      const { artist, title } = parseArtistAndTitle(rawName)
      const titleKey = `${artist.toLowerCase()}::${title.toLowerCase().replace(/[^a-z0-9]/g, '')}`
      if (seenTitleKeys.has(titleKey)) continue
      seenTitleKeys.add(titleKey)

      const signer = typeof row.__signer === 'string' ? row.__signer.trim() : ''
      const txSig =
        typeof row.signature === 'string' && row.signature.trim().length > 0
          ? row.signature.trim()
          : typeof row.__txSignature === 'string' && row.__txSignature.trim().length > 0
            ? row.__txSignature.trim()
            : sourceSig
      const authorHandle = shortHandleFromAddress(signer, '@onchain')
      recordOnChainWallet(authorHandle, signer)
      const authorName =
        artist && artist !== 'On-Chain Media'
          ? artist
          : shortDisplayFromAddress(signer, 'On-Chain Media')
      const body = artist && artist !== 'On-Chain Media' ? `${artist} - ${title}` : title
      const videoUrl = buildGatewayMediaUrls(
        sourceSig,
        [blockchanCatalogResult.gateway, ...pool],
        'media',
      )[0]
      const createdAt = toIsoTimestamp(row.__blockTime, row.time)

      bySig.set(sourceSig, {
        id: `feed_live_${sourceSig.slice(0, 16)}`,
        authorHandle,
        authorName,
        avatarHue: hueFromSeed(sourceSig),
        body,
        mediaKind: 'video',
        sourceLabel: 'SolTube',
        mediaMime: mime || 'video/mp4',
        videoUrl,
        videoTitle: title,
        videoArtist: artist,
        videoDuration: 'HD',
        videoResolution: /1080p/i.test(String(parsed.summary || '')) ? '1080p' : 'HD',
        tag: /movie|film/i.test(rawName) ? 'Video' : 'Music',
        savedForever: true,
        createdAt,
        likesCount: 0,
        commentsCount: 0,
        provenance: {
          source: 'live-gateway',
          txSignature: txSig,
        },
      })
    }
  }

  return Array.from(bySig.values())
}

function createDefaultStaticState(): StaticPersistedState {
  const now = new Date().toISOString()
  return {
    signedOut: false,
    profile: {
      handle: '@explorer',
      displayName: 'Explorer',
      bio: 'Browsing live Solana IQ feeds directly in Static On-Chain Mode.',
      location: '',
      website: '',
      avatarHue: hueFromSeed('@explorer'),
      joinedAt: now,
      acceptedTermsAt: now,
      subscriptionsEnabled: false,
      subscriptionPriceCents: 499,
      dmPublicKeyHex: '',
    },
    localPosts: [],
    commentsByPostId: {},
    likedPostIds: [],
    followingHandles: [],
    blockedHandles: [],
    reports: [],
    chatMessagesByPeer: {},
    autoUseExtraCredits: false,
  }
}

function loadStaticState(): StaticPersistedState {
  const fallback = createDefaultStaticState()
  try {
    const raw = window.localStorage.getItem(STATIC_STATE_STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<StaticPersistedState>
    const prof = parsed.profile
    return {
      signedOut: Boolean(parsed.signedOut),
      profile: {
        handle:
          typeof prof?.handle === 'string' && prof.handle.trim().length > 1
            ? prof.handle.startsWith('@')
              ? prof.handle
              : `@${prof.handle}`
            : fallback.profile.handle,
        displayName:
          typeof prof?.displayName === 'string' && prof.displayName.trim().length > 0
            ? prof.displayName
            : fallback.profile.displayName,
        bio: typeof prof?.bio === 'string' ? prof.bio : fallback.profile.bio,
        location: typeof prof?.location === 'string' ? prof.location : '',
        website: typeof prof?.website === 'string' ? prof.website : '',
        avatarHue:
          typeof prof?.avatarHue === 'number' ? prof.avatarHue : fallback.profile.avatarHue,
        ...(typeof prof?.avatarUrl === 'string' && prof.avatarUrl.length > 0
          ? { avatarUrl: prof.avatarUrl }
          : {}),
        joinedAt: typeof prof?.joinedAt === 'string' ? prof.joinedAt : fallback.profile.joinedAt,
        acceptedTermsAt:
          typeof prof?.acceptedTermsAt === 'string'
            ? prof.acceptedTermsAt
            : fallback.profile.acceptedTermsAt,
        subscriptionsEnabled: Boolean(prof?.subscriptionsEnabled),
        subscriptionPriceCents:
          prof?.subscriptionPriceCents === 299 ||
          prof?.subscriptionPriceCents === 499 ||
          prof?.subscriptionPriceCents === 999
            ? prof.subscriptionPriceCents
            : 499,
        dmPublicKeyHex: typeof prof?.dmPublicKeyHex === 'string' ? prof.dmPublicKeyHex : '',
      },
      localPosts: Array.isArray(parsed.localPosts) ? parsed.localPosts : [],
      commentsByPostId:
        parsed.commentsByPostId && typeof parsed.commentsByPostId === 'object'
          ? parsed.commentsByPostId
          : {},
      likedPostIds: Array.isArray(parsed.likedPostIds)
        ? parsed.likedPostIds.filter((id): id is string => typeof id === 'string')
        : [],
      followingHandles: Array.isArray(parsed.followingHandles)
        ? parsed.followingHandles.filter((h): h is string => typeof h === 'string')
        : [],
      blockedHandles: Array.isArray(parsed.blockedHandles)
        ? parsed.blockedHandles.filter((h): h is string => typeof h === 'string')
        : [],
      reports: Array.isArray(parsed.reports) ? parsed.reports : [],
      chatMessagesByPeer:
        parsed.chatMessagesByPeer && typeof parsed.chatMessagesByPeer === 'object'
          ? parsed.chatMessagesByPeer
          : {},
      autoUseExtraCredits: Boolean(parsed.autoUseExtraCredits),
    }
  } catch {
    return fallback
  }
}

function saveStaticState(state: StaticPersistedState): void {
  try {
    window.localStorage.setItem(STATIC_STATE_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // ignore storage quota errors on metadata
  }
}

function loadStaticVaultItems(): VaultItem[] {
  try {
    const raw = window.localStorage.getItem(STATIC_VAULT_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as { items?: unknown }
    if (!Array.isArray(parsed.items)) return []
    return parsed.items as VaultItem[]
  } catch {
    return []
  }
}

function saveStaticVaultItems(items: VaultItem[]): void {
  try {
    window.localStorage.setItem(STATIC_VAULT_STORAGE_KEY, JSON.stringify({ items }))
  } catch {
    throw new Error(
      'Browser storage quota reached for local Device Vault. Try a smaller file or note.',
    )
  }
}

function buildStaticSessionView(state: StaticPersistedState): AuthSessionView {
  const { profile } = state
  return {
    userId: `static_${stableShortHash(profile.handle.toLowerCase())}`,
    handle: profile.handle,
    displayName: profile.displayName,
    provider: 'steward-local',
    avatarHue: profile.avatarHue,
    ...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
    dmPublicKeyHex: profile.dmPublicKeyHex,
    deviceKeyRegistered: isValidX25519PubHex(profile.dmPublicKeyHex),
    planId: 'forever',
    subscriptionStatus: 'active',
    isSubscribed: true,
    acceptedTermsAt: profile.acceptedTermsAt,
    createdAt: profile.joinedAt,
  }
}

function buildStaticUsage(
  state: StaticPersistedState,
  vaultItems: VaultItem[],
): BillingUsageResponse {
  const commentsCount = Object.values(state.commentsByPostId).reduce(
    (sum, list) => sum + list.length,
    0,
  )
  const savesUsed = state.localPosts.length + vaultItems.length + commentsCount
  const savesTotal = 100
  const mediaBytesUsed = vaultItems.reduce((sum, item) => sum + item.sizeBytes, 0)
  const mediaBytesTotal = MAX_VAULT_FILE_BYTES
  const savesPct = Math.round((savesUsed / savesTotal) * 100)
  const bytesPct = Math.round((mediaBytesUsed / mediaBytesTotal) * 100)
  const usagePercent = Math.min(100, Math.max(savesPct, bytesPct))
  const renewsAt = new Date(Date.now() + 30 * 86400 * 1000).toISOString()

  return {
    subscriptionStatus: 'active',
    isSubscribed: true,
    planId: 'forever',
    planName: 'Device Vault',
    priceDisplay: 'Free',
    renewsAt,
    savesTotal,
    savesUsed,
    savesRemaining: Math.max(0, savesTotal - savesUsed),
    mediaBytesTotal,
    mediaBytesUsed,
    mediaBytesRemaining: Math.max(0, mediaBytesTotal - mediaBytesUsed),
    unlimitedEncryptedDms: true,
    dmsUsed: 0,
    dmsLimit: null,
    statusLabel: `${savesUsed} local saves`,
    mediaStatusLabel: `${formatBytesCompact(mediaBytesUsed)} / 5 MB`,
    usagePercent,
    usageRemainingPercent: Math.max(0, 100 - usagePercent),
    planLimitReached: false,
    extraCreditsCents: 0,
    extraCreditsUsd: 0,
    extraCreditsDisplay: '$0.00',
    extraCreditsUsedCents: 0,
    autoUseExtraCredits: state.autoUseExtraCredits,
    usingExtraCredits: false,
  }
}

function buildLocalReceipt(params: {
  userId: string
  handle: string
  action: string
  payloadBytes: number
  contentSha256: string
}): RelayerReceipt {
  const now = new Date().toISOString()
  const suffix = params.contentSha256.slice(0, 16)
  const auditEntry: StewardAuditEntry = {
    id: `aud_local_${suffix}`,
    seq: 1,
    timestamp: now,
    userId: params.userId,
    handle: params.handle,
    action: params.action,
    programId: IQ_CODE_IN_PROGRAM_ID,
    decision: 'ALLOW',
    ruleId: 'static-on-chain-local-device',
    reason: 'Saved locally on device in Static On-Chain Mode',
    estimatedRentLamports: 0,
    lamportsTransfer: 0,
    policyHash: params.contentSha256,
    payloadHash: params.contentSha256,
    prevEntryHash: '0'.repeat(64),
    entryHash: params.contentSha256,
    signerPublicKeyHex: '0'.repeat(64),
    signatureHex: '0'.repeat(128),
  }

  return {
    receiptId: `rcpt_local_${suffix}`,
    txSignature: `local_${params.contentSha256.slice(0, 40)}`,
    programId: IQ_CODE_IN_PROGRAM_ID,
    feePayer: 'local-device',
    authorAddress: 'local-device',
    userSolSpent: 0,
    sponsoredRentLamports: 0,
    chunkCount: Math.max(1, Math.ceil(params.payloadBytes / 900)),
    contentSha256: params.contentSha256,
    serializedTxBase64: '',
    signaturesVerified: true,
    mode: 'local-dry-run',
    network: 'solana-mainnet-simulated',
    broadcasted: false,
    createdAt: now,
    auditEntry,
  }
}

async function fetchRawOnChainPosts(forceRefresh = false): Promise<{
  posts: FeedPostView[]
  source: 'live-gateway' | 'offline'
  updatedAt: string
}> {
  const gateways = getConfiguredGatewayUrls()
  const poolKey = gateways.join('|')
  const now = Date.now()

  if (
    !forceRefresh &&
    cachedOnChainPosts !== null &&
    cachedPoolKey === poolKey &&
    now - cachedOnChainFetchedAt < STATIC_FEED_CACHE_TTL_MS
  ) {
    return {
      posts: cachedOnChainPosts,
      source: cachedOnChainSource,
      updatedAt: cachedOnChainUpdatedAt,
    }
  }

  if (!forceRefresh && inFlightOnChainFetch && inFlightOnChainFetch.poolKey === poolKey) {
    return inFlightOnChainFetch.promise
  }

  const run = (async () => {
    const fetchOpts = { gateways, timeoutMs: 10_000 }
    const [globalResult, soltubeResult, blockchanCatalogResult, ...boardResults] =
      await Promise.all([
        fetchTableRowsWithFailover(DEFAULT_GLOBAL_FEED_TABLE_ID, 60, fetchOpts),
        fetchTableRowsWithFailover(DEFAULT_SOLTUBE_TABLE_ID, 50, fetchOpts),
        fetchTableRowsWithFailover(DEFAULT_BLOCKCHAN_TABLE_ID, 60, fetchOpts),
        ...IQ_BLOCKCHAN_BOARDS.map((board) =>
          fetchTableRowsWithFailover(board.tableId, 25, fetchOpts),
        ),
      ])

    const allResults = [globalResult, soltubeResult, blockchanCatalogResult, ...boardResults]
    const firstHealthy = allResults.find((item) => item !== null)
    if (firstHealthy) {
      lastActiveGatewayUrl = firstHealthy.gateway
    }

    const candidates: FeedPostView[] = []
    candidates.push(...parseSolTubeAndCatalogVideos(soltubeResult, blockchanCatalogResult, gateways))

    for (let i = 0; i < IQ_BLOCKCHAN_BOARDS.length; i += 1) {
      const board = IQ_BLOCKCHAN_BOARDS[i]
      const res = boardResults[i]
      if (!res) continue
      for (const row of res.rows) {
        const parsed = parseBlockchanRow(row, board.label, res.gateway, gateways)
        if (parsed) candidates.push(parsed)
      }
    }

    if (globalResult) {
      for (const row of globalResult.rows) {
        const parsed = parseGlobalFeedRow(row, globalResult.gateway, gateways)
        if (parsed) candidates.push(parsed)
      }
    }

    const seenTx = new Set<string>()
    const seenId = new Set<string>()
    const deduped: FeedPostView[] = []
    for (const post of candidates) {
      const tx = post.provenance.txSignature
      if ((tx && seenTx.has(tx)) || seenId.has(post.id)) continue
      if (tx) seenTx.add(tx)
      seenId.add(post.id)
      deduped.push(post)
    }

    deduped.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
    const capped = deduped.slice(0, MAX_LIVE_ONCHAIN_POSTS)
    const updatedAt = new Date().toISOString()
    const source: 'live-gateway' | 'offline' = firstHealthy ? 'live-gateway' : 'offline'

    cachedOnChainPosts = capped
    cachedOnChainSource = source
    cachedOnChainUpdatedAt = updatedAt
    cachedOnChainFetchedAt = Date.now()
    cachedPoolKey = poolKey

    return { posts: capped, source, updatedAt }
  })()

  inFlightOnChainFetch = { poolKey, promise: run }
  run.finally(() => {
    if (inFlightOnChainFetch?.promise === run) {
      inFlightOnChainFetch = null
    }
  })

  return run
}

function projectStaticPosts(
  onChainPosts: FeedPostView[],
  state: StaticPersistedState,
): FeedPostView[] {
  const blockedLower = new Set(state.blockedHandles.map((h) => h.toLowerCase()))
  const likedSet = new Set(state.likedPostIds)
  const myHandleLower = state.profile.handle.toLowerCase()

  const merged: FeedPostView[] = []
  const seenIds = new Set<string>()

  for (const post of [...state.localPosts, ...onChainPosts]) {
    if (seenIds.has(post.id)) continue
    seenIds.add(post.id)
    if (blockedLower.has(post.authorHandle.toLowerCase())) continue

    const isOwnPost = post.authorHandle.toLowerCase() === myHandleLower
    const likedByMe = likedSet.has(post.id)
    const comments = (state.commentsByPostId[post.id] ?? []).filter(
      (c) => !blockedLower.has(c.authorHandle.toLowerCase()),
    )

    merged.push({
      ...post,
      authorName: isOwnPost ? state.profile.displayName : post.authorName,
      avatarHue: isOwnPost ? state.profile.avatarHue : post.avatarHue,
      ...(isOwnPost && state.profile.avatarUrl ? { avatarUrl: state.profile.avatarUrl } : {}),
      likesCount: likedByMe ? 1 : 0,
      commentsCount: comments.length,
      likedByMe,
      isOwnPost,
    })
  }

  merged.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
  return merged
}

export function getStaticAuthConfig(): AuthConfigResponse {
  return {
    privyEnabled: false,
    privyAppId: null,
    handleLoginEnabled: true,
    billingEnabled: false,
    localBillingEnabled: false,
    broadcastEnabled: false,
    portalEnabled: false,
  }
}

export function getStaticBillingPlans(): {
  plans: SubscriptionPlan[]
  creditPacks: ExtraCreditPack[]
} {
  return {
    plans: STATIC_SUBSCRIPTION_PLANS,
    creditPacks: STATIC_CREDIT_PACKS,
  }
}

export async function fetchStaticSession(): Promise<{
  authenticated: boolean
  session: AuthSessionView | null
  billing: BillingUsageResponse | null
}> {
  const state = loadStaticState()
  if (state.signedOut) {
    return { authenticated: false, session: null, billing: null }
  }
  const keypair = await getOrCreateDeviceKeypair()
  if (state.profile.dmPublicKeyHex !== keypair.publicKeyHex) {
    state.profile.dmPublicKeyHex = keypair.publicKeyHex
    saveStaticState(state)
  }
  const vaultItems = loadStaticVaultItems()
  return {
    authenticated: true,
    session: buildStaticSessionView(state),
    billing: buildStaticUsage(state, vaultItems),
  }
}

export async function createStaticSession(params: {
  handle: string
  displayName?: string
  dmPublicKeyHex?: string
  acceptedTerms?: boolean
}): Promise<{
  token: string
  session: AuthSessionView
  billing: BillingUsageResponse
}> {
  const state = loadStaticState()
  const cleanHandle = params.handle.trim().replace(/^@+/, '').replace(/[^a-zA-Z0-9._-]/g, '')
  const normalizedHandle = cleanHandle.length >= 2 ? `@${cleanHandle.toLowerCase()}` : '@explorer'
  const keypair = await getOrCreateDeviceKeypair()
  const now = new Date().toISOString()

  state.signedOut = false
  state.profile.handle = normalizedHandle
  state.profile.displayName =
    params.displayName?.trim() ||
    normalizedHandle.slice(1, 2).toUpperCase() + normalizedHandle.slice(2)
  state.profile.avatarHue = hueFromSeed(normalizedHandle)
  state.profile.dmPublicKeyHex = params.dmPublicKeyHex || keypair.publicKeyHex
  state.profile.acceptedTermsAt = now
  saveStaticState(state)

  const vaultItems = loadStaticVaultItems()
  return {
    token: `static_local_${stableShortHash(normalizedHandle)}`,
    session: buildStaticSessionView(state),
    billing: buildStaticUsage(state, vaultItems),
  }
}

export function logoutStaticSession(): void {
  const state = loadStaticState()
  state.signedOut = true
  saveStaticState(state)
}

export async function fetchStaticOnChainFeed(forceRefresh = false): Promise<{
  items: FeedPostView[]
  liveCount: number
  source: string
  updatedAt: string
}> {
  const state = loadStaticState()
  const onChain = await fetchRawOnChainPosts(forceRefresh)
  const items = projectStaticPosts(onChain.posts, state)
  const liveCount = items.filter((p) => p.provenance.source === 'live-gateway').length
  return {
    items,
    liveCount,
    source: onChain.source === 'live-gateway' ? 'static-live-gateway' : 'offline',
    updatedAt: onChain.updatedAt,
  }
}

export async function createStaticFeedPost(params: {
  body: string
  tag?: FeedTag
  mediaUrl?: string
  subscribersOnly?: boolean
}): Promise<{
  post: FeedPostView
  usage: BillingUsageResponse
  receipt: RelayerReceipt
}> {
  const state = loadStaticState()
  const vaultItems = loadStaticVaultItems()
  const body = stripDashes(params.body).slice(0, 4000)
  if (!body) {
    throw new Error('Post body cannot be empty.')
  }

  const rawBytes = new TextEncoder().encode(body)
  const sha256 = await computeSha256Hex(rawBytes)
  const now = new Date().toISOString()
  const session = buildStaticSessionView(state)
  const receipt = buildLocalReceipt({
    userId: session.userId,
    handle: session.handle,
    action: 'feed.create',
    payloadBytes: rawBytes.byteLength,
    contentSha256: sha256,
  })

  const isVideo = Boolean(params.mediaUrl?.startsWith('data:video/'))
  const isImage = Boolean(params.mediaUrl?.startsWith('data:image/'))
  const post: FeedPostView = {
    id: `post_local_${sha256.slice(0, 12)}_${Date.now().toString(36)}`,
    authorHandle: state.profile.handle,
    authorName: state.profile.displayName,
    avatarHue: state.profile.avatarHue,
    ...(state.profile.avatarUrl ? { avatarUrl: state.profile.avatarUrl } : {}),
    body,
    mediaKind: isVideo ? 'video' : isImage ? 'photo' : 'text',
    ...(params.mediaUrl ? { mediaUrl: params.mediaUrl } : {}),
    ...(isImage && params.mediaUrl ? { imageUrl: params.mediaUrl } : {}),
    ...(isVideo && params.mediaUrl ? { videoUrl: params.mediaUrl } : {}),
    sourceLabel: 'Local Device',
    tag: params.tag ?? (isVideo ? 'Video' : isImage ? 'Photo' : 'Community'),
    savedForever: true,
    createdAt: now,
    likesCount: 0,
    commentsCount: 0,
    likedByMe: false,
    isOwnPost: true,
    ...(params.subscribersOnly ? { subscribersOnly: true, lockedForViewer: false } : {}),
    provenance: {
      source: 'local-dry-run',
      txSignature: receipt.txSignature,
      contentSha256: sha256,
      receiptId: receipt.receiptId,
      auditEntryId: receipt.auditEntry.id,
    },
  }

  state.localPosts.unshift(post)
  saveStaticState(state)

  return {
    post,
    usage: buildStaticUsage(state, vaultItems),
    receipt,
  }
}

export function toggleStaticFeedLike(postId: string): {
  id: string
  likesCount: number
  likedByMe: boolean
} {
  const state = loadStaticState()
  const idx = state.likedPostIds.indexOf(postId)
  let likedByMe: boolean
  if (idx >= 0) {
    state.likedPostIds.splice(idx, 1)
    likedByMe = false
  } else {
    state.likedPostIds.push(postId)
    likedByMe = true
  }
  saveStaticState(state)
  return {
    id: postId,
    likesCount: likedByMe ? 1 : 0,
    likedByMe,
  }
}

export async function fetchStaticPostComments(postId: string): Promise<{
  post: FeedPostView
  comments: FeedComment[]
  total: number
}> {
  const state = loadStaticState()
  const onChain = await fetchRawOnChainPosts(false)
  const posts = projectStaticPosts(onChain.posts, state)
  const post = posts.find((p) => p.id === postId)
  if (!post) {
    throw new Error('Post not found')
  }
  const blockedLower = new Set(state.blockedHandles.map((h) => h.toLowerCase()))
  const comments = (state.commentsByPostId[postId] ?? []).filter(
    (c) => !blockedLower.has(c.authorHandle.toLowerCase()),
  )
  return {
    post,
    comments,
    total: comments.length,
  }
}

export async function createStaticPostComment(
  postId: string,
  rawBody: string,
): Promise<{
  comment: FeedComment
  commentsCount: number
  usage: BillingUsageResponse
  receipt: RelayerReceipt
}> {
  const state = loadStaticState()
  const vaultItems = loadStaticVaultItems()
  const body = stripDashes(rawBody).slice(0, 1000)
  if (!body) {
    throw new Error('Reply cannot be empty.')
  }

  const rawBytes = new TextEncoder().encode(body)
  const sha256 = await computeSha256Hex(rawBytes)
  const now = new Date().toISOString()
  const session = buildStaticSessionView(state)
  const receipt = buildLocalReceipt({
    userId: session.userId,
    handle: session.handle,
    action: 'feed.comment',
    payloadBytes: rawBytes.byteLength,
    contentSha256: sha256,
  })

  const comment: FeedComment = {
    id: `cmt_local_${sha256.slice(0, 12)}_${Date.now().toString(36)}`,
    postId,
    authorHandle: state.profile.handle,
    authorName: state.profile.displayName,
    avatarHue: state.profile.avatarHue,
    ...(state.profile.avatarUrl ? { avatarUrl: state.profile.avatarUrl } : {}),
    body,
    createdAt: now,
    provenance: {
      source: 'local-dry-run',
      txSignature: receipt.txSignature,
      contentSha256: sha256,
      receiptId: receipt.receiptId,
      auditEntryId: receipt.auditEntry.id,
    },
  }

  const existing = state.commentsByPostId[postId] ?? []
  existing.push(comment)
  state.commentsByPostId[postId] = existing
  saveStaticState(state)

  return {
    comment,
    commentsCount: existing.length,
    usage: buildStaticUsage(state, vaultItems),
    receipt,
  }
}

function isMediaFeedPost(post: FeedPostView): boolean {
  if (post.lockedForViewer) return false
  return Boolean(post.videoUrl || post.imageUrl || post.mediaUrl)
}

export async function fetchStaticProfile(rawHandle: string): Promise<ProfileDetailResponse> {
  const clean = rawHandle.trim().replace(/^@+/, '')
  const normalized = `@${clean.toLowerCase()}`
  const state = loadStaticState()
  const onChain = await fetchRawOnChainPosts(false)
  const allPosts = projectStaticPosts(onChain.posts, state)

  if (normalized === state.profile.handle.toLowerCase()) {
    const myPosts = allPosts.filter((p) => p.authorHandle.toLowerCase() === normalized)
    const exclusivePosts = myPosts.filter((p) => Boolean(p.subscribersOnly))
    const mediaPosts = myPosts.filter(isMediaFeedPost)
    const likedSet = new Set(state.likedPostIds)
    const likedPosts = allPosts.filter((p) => likedSet.has(p.id))

    const profile: UserProfile = {
      handle: state.profile.handle,
      displayName: state.profile.displayName,
      bio: state.profile.bio,
      location: state.profile.location,
      website: state.profile.website,
      avatarHue: state.profile.avatarHue,
      ...(state.profile.avatarUrl ? { avatarUrl: state.profile.avatarUrl } : {}),
      joinedAt: state.profile.joinedAt,
      followersCount: 0,
      followingCount: state.followingHandles.length,
      postsCount: myPosts.length,
      isFollowing: false,
      isOwnProfile: true,
      verifiedPermanent: false,
      profileTxSignature: '',
      walletAddress: 'Local Device (Static Mode)',
      subscriptionsEnabled: state.profile.subscriptionsEnabled,
      subscriptionPriceCents: state.profile.subscriptionPriceCents,
      subscribersCount: 0,
      isSubscribedToCreator: false,
      acceptedTermsAt: state.profile.acceptedTermsAt,
    }

    return {
      profile,
      posts: myPosts,
      exclusivePosts,
      mediaPosts,
      likedPosts,
      likesPrivate: true,
    }
  }

  const authorPosts = allPosts.filter((p) => p.authorHandle.toLowerCase() === normalized)
  const walletAddress = onChainWalletByHandle.get(normalized) ?? ''
  const isFollowing = state.followingHandles.some((h) => h.toLowerCase() === normalized)
  const latestPost = authorPosts[0]
  const displayName = latestPost?.authorName ?? normalized
  const oldestCreatedAt =
    authorPosts.length > 0
      ? authorPosts[authorPosts.length - 1].createdAt
      : new Date().toISOString()

  const profile: UserProfile = {
    handle: normalized,
    displayName,
    bio: walletAddress
      ? `Live on-chain IQ author (${walletAddress.slice(0, 6)}...${walletAddress.slice(-6)}).`
      : 'Live on-chain IQ author.',
    location: '',
    website: '',
    avatarHue: latestPost?.avatarHue ?? hueFromSeed(normalized),
    joinedAt: oldestCreatedAt,
    followersCount: isFollowing ? 1 : 0,
    followingCount: 0,
    postsCount: authorPosts.length,
    isFollowing,
    isOwnProfile: false,
    isOnChainAuthor: true,
    verifiedPermanent: authorPosts.length > 0,
    profileTxSignature: latestPost?.provenance.txSignature ?? '',
    walletAddress,
    subscriptionsEnabled: false,
    subscriptionPriceCents: 499,
    subscribersCount: 0,
    isSubscribedToCreator: false,
  }

  return {
    profile,
    posts: authorPosts,
    exclusivePosts: [],
    mediaPosts: authorPosts.filter(isMediaFeedPost),
    likedPosts: [],
    likesPrivate: true,
  }
}

export async function updateStaticMyProfile(input: ProfileUpdateRequest): Promise<{
  profile: UserProfile
  session: AuthSessionView
}> {
  const state = loadStaticState()
  if (typeof input.displayName === 'string' && input.displayName.trim().length > 0) {
    state.profile.displayName = stripDashes(input.displayName).slice(0, 48)
  }
  if (typeof input.bio === 'string') {
    state.profile.bio = stripDashes(input.bio).slice(0, 220)
  }
  if (typeof input.location === 'string') {
    state.profile.location = stripDashes(input.location).slice(0, 64)
  }
  if (typeof input.website === 'string') {
    const cleanSite = stripDashes(input.website).slice(0, 120)
    state.profile.website =
      cleanSite.length === 0
        ? ''
        : /^https?:\/\//i.test(cleanSite)
          ? cleanSite
          : `https://${cleanSite}`
  }
  if (typeof input.avatarHue === 'number') {
    state.profile.avatarHue = input.avatarHue
  }
  if (input.avatarUrl !== undefined) {
    state.profile.avatarUrl = input.avatarUrl.trim() || undefined
  }
  if (typeof input.subscriptionsEnabled === 'boolean') {
    state.profile.subscriptionsEnabled = input.subscriptionsEnabled
  }
  if (
    input.subscriptionPriceCents === 299 ||
    input.subscriptionPriceCents === 499 ||
    input.subscriptionPriceCents === 999
  ) {
    state.profile.subscriptionPriceCents = input.subscriptionPriceCents
  }

  saveStaticState(state)
  const detail = await fetchStaticProfile(state.profile.handle)
  return {
    profile: detail.profile,
    session: buildStaticSessionView(state),
  }
}

export function toggleStaticFollowProfile(rawHandle: string): FollowToggleResponse {
  const clean = rawHandle.trim().replace(/^@+/, '')
  const normalized = `@${clean.toLowerCase()}`
  const state = loadStaticState()
  const idx = state.followingHandles.findIndex((h) => h.toLowerCase() === normalized)
  let isFollowing: boolean
  if (idx >= 0) {
    state.followingHandles.splice(idx, 1)
    isFollowing = false
  } else {
    state.followingHandles.push(normalized)
    isFollowing = true
  }
  saveStaticState(state)
  return {
    handle: normalized,
    isFollowing,
    followersCount: isFollowing ? 1 : 0,
    followingCount: state.followingHandles.length,
  }
}

export async function fetchStaticChatOverview(): Promise<{
  myHandle: string
  myPublicKeyHex: string
  contacts: ChatContact[]
  conversations: ChatConversationSummary[]
}> {
  const state = loadStaticState()
  const keypair = await getOrCreateDeviceKeypair()
  if (state.profile.dmPublicKeyHex !== keypair.publicKeyHex) {
    state.profile.dmPublicKeyHex = keypair.publicKeyHex
    saveStaticState(state)
  }

  const selfContact: ChatContact = {
    handle: state.profile.handle,
    displayName: 'Saved Notes (This Device)',
    bio: 'End-to-end encrypted X25519 self-notes stored locally on your device.',
    avatarHue: state.profile.avatarHue,
    ...(state.profile.avatarUrl ? { avatarUrl: state.profile.avatarUrl } : {}),
    dmPublicKeyHex: keypair.publicKeyHex,
    online: true,
  }

  const selfMsgs = state.chatMessagesByPeer[state.profile.handle.toLowerCase()] ?? []
  const conversations: ChatConversationSummary[] = [
    {
      peer: selfContact,
      messages: selfMsgs,
      lastMessageAt: selfMsgs.length > 0 ? selfMsgs[selfMsgs.length - 1].sentAt : null,
    },
  ]

  return {
    myHandle: state.profile.handle,
    myPublicKeyHex: keypair.publicKeyHex,
    contacts: [selfContact],
    conversations,
  }
}

export async function registerStaticDeviceChatKey(dmPublicKeyHex: string): Promise<{
  ok: true
  handle: string
  dmPublicKeyHex: string
  contacts: ChatContact[]
  conversations: ChatConversationSummary[]
}> {
  const state = loadStaticState()
  state.profile.dmPublicKeyHex = dmPublicKeyHex
  saveStaticState(state)
  const overview = await fetchStaticChatOverview()
  return {
    ok: true,
    handle: overview.myHandle,
    dmPublicKeyHex: overview.myPublicKeyHex,
    contacts: overview.contacts,
    conversations: overview.conversations,
  }
}

export async function fetchStaticChatMessages(peerHandle: string): Promise<{
  peer: ChatContact
  messages: ChatMessageRecord[]
}> {
  const clean = peerHandle.trim().replace(/^@+/, '')
  const normalized = `@${clean.toLowerCase()}`
  const state = loadStaticState()
  const keypair = await getOrCreateDeviceKeypair()
  const isSelf = normalized === state.profile.handle.toLowerCase()

  const peer: ChatContact = isSelf
    ? {
        handle: state.profile.handle,
        displayName: 'Saved Notes (This Device)',
        bio: 'End-to-end encrypted X25519 self-notes stored locally on your device.',
        avatarHue: state.profile.avatarHue,
        ...(state.profile.avatarUrl ? { avatarUrl: state.profile.avatarUrl } : {}),
        dmPublicKeyHex: keypair.publicKeyHex,
        online: true,
      }
    : {
        handle: normalized,
        displayName: normalized,
        bio: 'Connect a Forever API backend for cross-device encrypted messaging.',
        avatarHue: hueFromSeed(normalized),
        dmPublicKeyHex: '',
        online: false,
      }

  return {
    peer,
    messages: state.chatMessagesByPeer[normalized] ?? [],
  }
}

export async function sendStaticEncryptedDm(params: {
  recipientHandle: string
  envelope: EncryptedDmEnvelope
}): Promise<{
  message: ChatMessageRecord
  usage: BillingUsageResponse
}> {
  const state = loadStaticState()
  const vaultItems = loadStaticVaultItems()
  const clean = params.recipientHandle.trim().replace(/^@+/, '')
  const normalized = `@${clean.toLowerCase()}`
  const now = new Date().toISOString()

  const message: ChatMessageRecord = {
    id: `dm_local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    threadId: [state.profile.handle.toLowerCase(), normalized].sort().join('::'),
    senderHandle: state.profile.handle,
    recipientHandle: normalized,
    sentAt: now,
    envelope: params.envelope,
  }

  const list = state.chatMessagesByPeer[normalized] ?? []
  list.push(message)
  state.chatMessagesByPeer[normalized] = list
  saveStaticState(state)

  return {
    message,
    usage: buildStaticUsage(state, vaultItems),
  }
}

export function fetchStaticVault(): {
  items: VaultItem[]
  totalBytes: number
  usage: BillingUsageResponse
} {
  const state = loadStaticState()
  const items = loadStaticVaultItems()
  const totalBytes = items.reduce((sum, item) => sum + item.sizeBytes, 0)
  return {
    items,
    totalBytes,
    usage: buildStaticUsage(state, items),
  }
}

function sanitizeFileName(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._ -]/g, '')
    .replace(/\s+/g, '-')
    .slice(0, 80)
  return cleaned.length > 0 ? cleaned : fallback
}

export async function createStaticVaultItem(params: {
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
  const state = loadStaticState()
  const existing = loadStaticVaultItems()

  const kind = params.kind
  const title =
    params.title.trim().length > 0
      ? stripDashes(params.title).slice(0, 120)
      : kind === 'note'
        ? 'Saved Note'
        : kind === 'photo'
          ? 'Saved Photo'
          : 'Saved File'

  let rawBytes: Uint8Array
  let mime: string
  let previewText: string | undefined

  if (kind === 'note' && typeof params.textContent === 'string') {
    const cleanText = params.textContent.trim()
    if (!cleanText) {
      throw new Error('Note content cannot be empty.')
    }
    rawBytes = new TextEncoder().encode(cleanText)
    mime = params.mime || 'text/plain; charset=utf-8'
    previewText = cleanText.slice(0, 240)
  } else if (typeof params.dataBase64 === 'string' && params.dataBase64.trim().length > 0) {
    rawBytes = decodeBase64ToBytes(params.dataBase64)
    if (rawBytes.byteLength === 0) {
      throw new Error('Uploaded file cannot be empty.')
    }
    mime = params.mime || 'application/octet-stream'
    if (mime.startsWith('text/')) {
      previewText = new TextDecoder().decode(rawBytes).slice(0, 240)
    }
  } else {
    throw new Error('Provide a note or file to save in your Vault.')
  }

  if (rawBytes.byteLength > MAX_VAULT_FILE_BYTES) {
    throw new Error(
      `File exceeds the 5 MB vault limit (${formatBytesCompact(rawBytes.byteLength)}).`,
    )
  }

  const sha256 = await computeSha256Hex(rawBytes)
  const id = `vlt_local_${sha256.slice(0, 12)}_${Date.now().toString(36)}`
  const ext =
    mime === 'image/png'
      ? '.png'
      : mime === 'image/jpeg'
        ? '.jpg'
        : mime === 'image/webp'
          ? '.webp'
          : mime.startsWith('text/')
            ? '.txt'
            : '.bin'
  const fileName = sanitizeFileName(params.fileName || `${title}${ext}`, `${id}${ext}`)
  const dataUrl = `data:${mime};base64,${bytesToBase64(rawBytes)}`

  const session = buildStaticSessionView(state)
  const receipt = buildLocalReceipt({
    userId: session.userId,
    handle: session.handle,
    action: 'vault.upload',
    payloadBytes: rawBytes.byteLength,
    contentSha256: sha256,
  })

  const item: VaultItem = {
    id,
    kind,
    title,
    fileName,
    mime,
    sizeBytes: rawBytes.byteLength,
    sizeLabel: `${formatBytesCompact(rawBytes.byteLength)} · sha256:${sha256.slice(0, 12)}`,
    sha256,
    creditsCharged: 0,
    rawUrl: dataUrl,
    ...(previewText ? { previewText } : {}),
    savedForever: true,
    createdAt: new Date().toISOString(),
    receiptId: receipt.receiptId,
    txSignature: receipt.txSignature,
    auditEntryId: receipt.auditEntry.id,
  }

  const nextItems = [item, ...existing]
  saveStaticVaultItems(nextItems)

  return {
    item,
    usage: buildStaticUsage(state, nextItems),
    receipt,
  }
}

export function updateStaticAutoExtraUsage(enabled: boolean): {
  ok: true
  usage: BillingUsageResponse
} {
  const state = loadStaticState()
  state.autoUseExtraCredits = enabled
  saveStaticState(state)
  const vaultItems = loadStaticVaultItems()
  return {
    ok: true,
    usage: buildStaticUsage(state, vaultItems),
  }
}

export function fetchStaticMyEarnings(): CreatorEarningsResponse {
  const state = loadStaticState()
  return {
    handle: state.profile.handle,
    subscriberVerifiedLikes: 0,
    subscriberVerifiedReplies: 0,
    monthlyPoolTotalCents: 0,
    estimatedMonthlyPoolShareCents: 0,
    tipsCents: 0,
    subscriptionsCents: 0,
    activeSubscribersCount: 0,
    claimedCents: 0,
    claimableCents: 0,
    recentTips: [],
    payoutMode: 'extra-usage-credits',
  }
}

export function claimStaticMyEarnings(): CreatorEarningsClaimResponse {
  const state = loadStaticState()
  const vaultItems = loadStaticVaultItems()
  return {
    ok: true,
    claimedCents: 0,
    earnings: fetchStaticMyEarnings(),
    usage: buildStaticUsage(state, vaultItems),
  }
}

export async function exportStaticEncryptedKeyBackup(passphrase: string): Promise<{
  encryptedBackup: EncryptedKeyBackup
}> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Web Crypto encryption requires a secure browser context.')
  }
  const keypair = await getOrCreateDeviceKeypair()
  const state = loadStaticState()
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16))
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const iterations = 100_000

  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  const aesKey = await globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  )

  const payload = JSON.stringify({
    handle: state.profile.handle,
    x25519PublicKeyHex: keypair.publicKeyHex,
    x25519PrivateSeedHex: keypair.privateKeySeedHex,
    mode: 'static-on-chain',
  })
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    new TextEncoder().encode(payload),
  )

  return {
    encryptedBackup: {
      format: 'steward-vault-backup-v1',
      kdf: 'PBKDF2-SHA256',
      iterations,
      cipher: 'AES-256-GCM',
      saltHex: bytesToHex(salt),
      ivHex: bytesToHex(iv),
      ciphertextHex: bytesToHex(new Uint8Array(encrypted)),
      solanaAddress: 'local-device',
      exportedAt: new Date().toISOString(),
    },
  }
}

export function fetchStaticBlockedHandles(): { blockedHandles: string[] } {
  const state = loadStaticState()
  return { blockedHandles: state.blockedHandles }
}

export function blockStaticUserHandle(rawHandle: string): {
  ok: true
  blockedHandle: string
  blockedHandles: string[]
} {
  const clean = rawHandle.trim().replace(/^@+/, '')
  const normalized = `@${clean.toLowerCase()}`
  const state = loadStaticState()
  if (!state.blockedHandles.some((h) => h.toLowerCase() === normalized)) {
    state.blockedHandles.push(normalized)
    saveStaticState(state)
  }
  return {
    ok: true,
    blockedHandle: normalized,
    blockedHandles: state.blockedHandles,
  }
}

export function unblockStaticUserHandle(rawHandle: string): {
  ok: true
  unblockedHandle: string
  blockedHandles: string[]
} {
  const clean = rawHandle.trim().replace(/^@+/, '')
  const normalized = `@${clean.toLowerCase()}`
  const state = loadStaticState()
  state.blockedHandles = state.blockedHandles.filter((h) => h.toLowerCase() !== normalized)
  saveStaticState(state)
  return {
    ok: true,
    unblockedHandle: normalized,
    blockedHandles: state.blockedHandles,
  }
}

export function submitStaticModerationReport(params: {
  targetType: ReportTargetType
  targetId: string
  reason: ReportReason
  details?: string
}): { ok: true; report: ModerationReport } {
  const state = loadStaticState()
  const report: ModerationReport = {
    id: `rpt_local_${Date.now().toString(36)}`,
    reporterHandle: state.profile.handle,
    targetType: params.targetType,
    targetId: params.targetId,
    reason: params.reason,
    ...(params.details ? { details: stripDashes(params.details).slice(0, 500) } : {}),
    createdAt: new Date().toISOString(),
  }
  state.reports.push(report)
  saveStaticState(state)
  return { ok: true, report }
}

export function tipStaticProfile(
  _handle: string,
  _amountCents: TipAmountCents,
  _note?: string,
): Promise<TipProfileResponse> {
  return Promise.reject(
    new Error('Creator tips require a connected Forever API server with Stripe billing.'),
  )
}

export function subscribeStaticCreator(_handle: string): Promise<CreatorSubscriptionResponse> {
  return Promise.reject(
    new Error('Creator subscriptions require a connected Forever API server.'),
  )
}

export function cancelStaticCreatorSubscription(
  _handle: string,
): Promise<CreatorSubscriptionResponse> {
  return Promise.reject(
    new Error('Creator subscriptions require a connected Forever API server.'),
  )
}

export function activateStaticPlan(_planId: PlanId): Promise<{
  ok: true
  usage: BillingUsageResponse
}> {
  return Promise.reject(
    new Error('Paid plans require a connected Forever API server.'),
  )
}
