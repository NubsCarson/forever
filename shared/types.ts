export type AuthProvider = "apple" | "passkey" | "email";

export type PlanId = "forever" | "plus" | "pro";

export type SubscriptionStatus = "inactive" | "active";

export type CreditPackId = "credits_5" | "credits_10" | "credits_25";

export interface AuthSessionView {
  userId: string;
  handle: string;
  displayName: string;
  provider: AuthProvider;
  avatarHue: number;
  dmPublicKeyHex: string;
  deviceKeyRegistered: boolean;
  planId: PlanId | null;
  subscriptionStatus: SubscriptionStatus;
  isSubscribed: boolean;
  createdAt: string;
}

export interface CreateSessionRequest {
  provider: AuthProvider;
  handle: string;
  displayName?: string;
  email?: string;
  dmPublicKeyHex?: string;
}

export interface SubscriptionPlan {
  id: PlanId;
  name: string;
  priceMonthlyUsd: number;
  priceDisplay: string;
  tagline: string;
  savesPerMonth: number;
  mediaBytesPerMonth: number;
  mediaLabel: string;
  unlimitedEncryptedDms: boolean;
  dmLimitPerMonth: number | null;
  priorityBackup: boolean;
  popular?: boolean;
  features: string[];
  estimatedMonthlyRentLamportsCap: number;
}

export interface ExtraCreditPack {
  id: CreditPackId;
  name: string;
  amountUsd: number;
  amountCents: number;
  priceDisplay: string;
  summary: string;
  popular?: boolean;
}

export interface TopUpRequest {
  packId: CreditPackId;
  applePayToken: string;
  cardLast4?: string;
  biometricVerified?: boolean;
}

export interface TopUpReceipt {
  receiptId: string;
  packId: CreditPackId;
  packName: string;
  amountUsd: number;
  amountDisplay: string;
  cardLabel: string;
  biometricVerified: boolean;
  paymentMethod: "Apple Pay" | "Stripe";
  processedAt: string;
  mode: "local-simulated" | "stripe-verified";
}

export interface ExtraUsagePreferenceRequest {
  enabled: boolean;
}

export interface BillingUsageResponse {
  subscriptionStatus: SubscriptionStatus;
  isSubscribed: boolean;
  planId: PlanId | null;
  planName: string;
  priceDisplay: string;
  renewsAt: string;
  savesTotal: number;
  savesUsed: number;
  savesRemaining: number;
  mediaBytesTotal: number;
  mediaBytesUsed: number;
  mediaBytesRemaining: number;
  unlimitedEncryptedDms: boolean;
  dmsUsed: number;
  dmsLimit: number | null;
  statusLabel: string;
  mediaStatusLabel: string;
  usagePercent: number;
  usageRemainingPercent: number;
  planLimitReached: boolean;
  extraCreditsCents: number;
  extraCreditsUsd: number;
  extraCreditsDisplay: string;
  extraCreditsUsedCents: number;
  autoUseExtraCredits: boolean;
  usingExtraCredits: boolean;
}

export interface ApplePayRequest {
  planId: PlanId;
  applePayToken: string;
  cardLast4?: string;
  biometricVerified?: boolean;
}

export interface ApplePayReceipt {
  receiptId: string;
  planId: PlanId;
  planName: string;
  amountUsd: number;
  amountDisplay: string;
  cardLabel: string;
  biometricVerified: boolean;
  paymentMethod: "Apple Pay" | "Stripe";
  processedAt: string;
  mode: "local-simulated" | "stripe-verified";
}

export interface StripeWebhookResponse {
  ok: true;
  eventId: string;
  eventType: string;
  duplicate: boolean;
  applied: boolean;
  ignored?: boolean;
  userId?: string;
  planId?: PlanId | null;
  creditPackId?: CreditPackId | null;
  usage?: BillingUsageResponse;
  auditEntries?: StewardAuditEntry[];
}

export interface StewardPolicyConfig {
  policyId: string;
  version: string;
  programAllowlist: string[];
  deniedPrograms: string[];
  denySystemTransfers: boolean;
  maxRentPerTxLamports: number;
  monthlySpendCapLamports: number;
  monthlySpentLamports: number;
  failClosed: true;
  policyHash: string;
}

export interface StewardAuditEntry {
  id: string;
  seq: number;
  timestamp: string;
  userId: string;
  handle: string;
  action: string;
  programId: string;
  decision: "ALLOW" | "DENY";
  ruleId: string;
  reason: string;
  estimatedRentLamports: number;
  lamportsTransfer: number;
  policyHash: string;
  payloadHash: string;
  prevEntryHash: string;
  entryHash: string;
  signerPublicKeyHex: string;
  signatureHex: string;
}

export interface StewardEvaluateRequest {
  action: string;
  programId: string;
  estimatedRentLamports?: number;
  lamportsTransfer?: number;
  payloadBytes?: number;
}

export interface StewardEvaluateResponse {
  allowed: boolean;
  decision: "ALLOW" | "DENY";
  ruleId: string;
  reason: string;
  auditEntry: StewardAuditEntry;
}

export interface RelayerReceipt {
  receiptId: string;
  txSignature: string;
  programId: string;
  feePayer: string;
  authorAddress: string;
  userSolSpent: 0;
  sponsoredRentLamports: number;
  chunkCount: number;
  contentSha256: string;
  serializedTxBase64: string;
  signaturesVerified: true;
  mode: "local-dry-run";
  network: "solana-mainnet-simulated";
  broadcasted: false;
  createdAt: string;
  auditEntry: StewardAuditEntry;
}

export interface EncryptedKeyBackup {
  format: "steward-vault-backup-v1";
  kdf: "PBKDF2-SHA256";
  iterations: number;
  cipher: "AES-256-GCM";
  saltHex: string;
  ivHex: string;
  ciphertextHex: string;
  solanaAddress: string;
  exportedAt: string;
}

export interface AccountAdvancedResponse {
  steward: {
    mode: "local-self-hosted" | "remote-passthrough";
    endpoint: string;
    vaultId: string;
    keyStorage: "aes-256-gcm-sealed";
    plaintextKeysExposed: false;
    solanaAddress: string;
    ed25519PublicKeyHex: string;
    x25519PublicKeyHex: string;
    deviceDmPublicKeyHex: string;
    createdAt: string;
  };
  policy: StewardPolicyConfig;
  treasurySponsor: {
    feePayerAddress: string;
    userSolBalanceRequired: 0;
    mode: "local-dry-run";
    broadcastToMainnet: false;
  };
  auditSummary: {
    totalEntries: number;
    approvedCount: number;
    blockedCount: number;
    allSignaturesValid: boolean;
    policyAuthorityPublicKeyHex: string;
  };
  recentAudit: StewardAuditEntry[];
}

export type FeedTag = "Community" | "Music" | "Video" | "Photo" | "Note";

export interface FeedComment {
  id: string;
  postId: string;
  authorHandle: string;
  authorName: string;
  avatarHue: number;
  body: string;
  createdAt: string;
  provenance: {
    source: "live-gateway" | "local-permanent";
    txSignature: string;
    contentSha256?: string;
    receiptId?: string;
    auditEntryId?: string;
  };
}

export interface FeedPost {
  id: string;
  authorHandle: string;
  authorName: string;
  avatarHue: number;
  body: string;
  mediaUrl?: string;
  mediaMime?: string;
  videoUrl?: string;
  videoPosterUrl?: string;
  videoTitle?: string;
  videoArtist?: string;
  videoDuration?: string;
  videoResolution?: string;
  tag: FeedTag;
  savedForever: true;
  createdAt: string;
  likesCount: number;
  commentsCount: number;
  likedByMe?: boolean;
  isOwnPost?: boolean;
  provenance: {
    source: "live-gateway" | "local-permanent";
    txSignature: string;
    contentSha256?: string;
    receiptId?: string;
    auditEntryId?: string;
  };
}

export interface UserProfile {
  handle: string;
  displayName: string;
  bio: string;
  location: string;
  website: string;
  avatarHue: number;
  joinedAt: string;
  followersCount: number;
  followingCount: number;
  postsCount: number;
  isFollowing: boolean;
  isOwnProfile: boolean;
  verifiedPermanent: boolean;
  profileTxSignature: string;
  walletAddress: string;
}

export interface ProfileUpdateRequest {
  displayName?: string;
  bio?: string;
  location?: string;
  website?: string;
  avatarHue?: number;
}

export interface ProfileDetailResponse {
  profile: UserProfile;
  posts: FeedPost[];
  mediaPosts: FeedPost[];
  likedPosts: FeedPost[];
}

export interface FollowToggleResponse {
  handle: string;
  isFollowing: boolean;
  followersCount: number;
  followingCount: number;
}

export interface WatchVideo {
  id: string;
  title: string;
  artist: string;
  category: "Music Video" | "Film" | "Community";
  durationSec: number | null;
  durationLabel: string;
  resolution: string;
  sizeBytes: number;
  sizeLabel: string;
  mime: string;
  streamUrl: string;
  localStreamUrl?: string;
  posterUrl?: string;
  posterDataUrl?: string;
  accentHue: number;
  savedForever: true;
  publishedAt: string;
  provenance: {
    sourceSig: string;
    soltubeTx?: string;
    magnetTx?: string;
  };
}

export type DmRecipientTuple = [
  recipientPubHex: string,
  ephemeralPubHex: string,
  wrappedKeyHex: string,
  wrapIvHex: string,
];

export interface EncryptedDmEnvelope {
  version: "iq-dm-v1";
  protocol: "solchat-x25519-aes256gcm";
  m: "dm";
  r: DmRecipientTuple[];
  i: string;
  c: string;
  senderPublicKey: string;
  ephemeralPublicKey: string;
  nonce: string;
  ciphertext: string;
}

export interface ChatContact {
  handle: string;
  displayName: string;
  bio: string;
  avatarHue: number;
  dmPublicKeyHex: string;
  isDemoPeer: boolean;
  online: boolean;
}

export interface ChatMessageRecord {
  id: string;
  threadId: string;
  senderHandle: string;
  recipientHandle: string;
  sentAt: string;
  envelope: EncryptedDmEnvelope;
  auditEntryId?: string;
}

export interface ChatConversationSummary {
  peer: ChatContact;
  messages: ChatMessageRecord[];
  lastMessageAt: string | null;
}

export interface VaultItem {
  id: string;
  kind: "note" | "photo" | "file";
  title: string;
  fileName: string;
  mime: string;
  sizeBytes: number;
  sizeLabel: string;
  sha256: string;
  creditsCharged: number;
  rawUrl: string;
  previewText?: string;
  savedForever: true;
  createdAt: string;
  receiptId: string;
  txSignature: string;
  auditEntryId: string;
}
