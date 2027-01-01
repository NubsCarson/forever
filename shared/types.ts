export type AuthProvider = "privy" | "steward-local";

export type PlanId = "forever" | "plus" | "pro";

export type SubscriptionStatus = "inactive" | "active";

export type CreditPackId = "credits_5" | "credits_10" | "credits_25";

export interface AuthConfigResponse {
  privyEnabled: boolean;
  privyAppId: string | null;
  handleLoginEnabled: boolean;
  billingEnabled: boolean;
  localBillingEnabled: boolean;
  broadcastEnabled: boolean;
  portalEnabled: boolean;
}

export interface AuthSessionView {
  userId: string;
  handle: string;
  displayName: string;
  provider: AuthProvider;
  avatarHue: number;
  avatarUrl?: string;
  dmPublicKeyHex: string;
  deviceKeyRegistered: boolean;
  planId: PlanId | null;
  subscriptionStatus: SubscriptionStatus;
  isSubscribed: boolean;
  acceptedTermsAt?: string;
  createdAt: string;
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

export interface StripeCheckoutResponse {
  ok: true;
  sessionId: string;
  url: string;
}

export interface StripePortalResponse {
  ok: true;
  url: string;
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
  mode: "local-dry-run" | "live-broadcast";
  network: "solana-mainnet-simulated" | "solana-mainnet";
  broadcasted: boolean;
  broadcastEndpoint?: "iq-sender" | "solana-rpc";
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
    privyDid?: string;
    ed25519PublicKeyHex: string;
    x25519PublicKeyHex: string;
    deviceDmPublicKeyHex: string;
    createdAt: string;
  };
  policy: StewardPolicyConfig;
  treasurySponsor: {
    feePayerAddress: string;
    userSolBalanceRequired: 0;
    mode: "local-dry-run" | "live-broadcast";
    broadcastToMainnet: boolean;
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

export type FeedMediaKind = "text" | "photo" | "video" | "note" | "audio" | "file";

export interface FeedComment {
  id: string;
  postId: string;
  authorHandle: string;
  authorName: string;
  avatarHue: number;
  avatarUrl?: string;
  body: string;
  createdAt: string;
  subscriberVerified?: boolean;
  provenance: {
    source: "live-gateway" | "solana-mainnet" | "local-dry-run";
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
  avatarUrl?: string;
  subject?: string;
  body: string;
  mediaKind?: FeedMediaKind;
  imageUrl?: string;
  sourceLabel?: string;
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
  subscribersOnly?: boolean;
  lockedForViewer?: boolean;
  requiredSubscriptionPriceCents?: number;
  provenance: {
    source: "live-gateway" | "solana-mainnet" | "local-dry-run";
    txSignature: string;
    contentSha256?: string;
    receiptId?: string;
    auditEntryId?: string;
  };
}

export type TipAmountCents = 200 | 500 | 1000 | 2500;
export type CreatorSubscriptionPriceCents = 299 | 499 | 999;

export interface UserProfile {
  handle: string;
  displayName: string;
  bio: string;
  location: string;
  website: string;
  avatarHue: number;
  avatarUrl?: string;
  joinedAt: string;
  followersCount: number;
  followingCount: number;
  postsCount: number;
  isFollowing: boolean;
  isOwnProfile: boolean;
  isOnChainAuthor?: boolean;
  verifiedPermanent: boolean;
  profileTxSignature: string;
  walletAddress: string;
  subscriptionsEnabled: boolean;
  subscriptionPriceCents: CreatorSubscriptionPriceCents;
  subscribersCount: number;
  isSubscribedToCreator: boolean;
  subscriptionExpiresAt?: string | null;
  acceptedTermsAt?: string;
}

export interface ProfileUpdateRequest {
  displayName?: string;
  bio?: string;
  location?: string;
  website?: string;
  avatarHue?: number;
  avatarUrl?: string;
  subscriptionsEnabled?: boolean;
  subscriptionPriceCents?: CreatorSubscriptionPriceCents;
}

export interface ProfileDetailResponse {
  profile: UserProfile;
  posts: FeedPost[];
  exclusivePosts: FeedPost[];
  mediaPosts: FeedPost[];
  likedPosts: FeedPost[];
  likesPrivate: true;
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
  signerAddress?: string;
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
  avatarUrl?: string;
  dmPublicKeyHex: string;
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

export interface ProfileTipEvent {
  id: string;
  creatorHandle: string;
  fromHandle: string;
  amountCents: number;
  creatorShareCents: number;
  note?: string;
  createdAt: string;
}

export interface TipProfileResponse {
  ok: true;
  tip: ProfileTipEvent;
  platformFeeCents: number;
  usage: BillingUsageResponse;
}

export interface CreatorSubscriptionResponse {
  ok: true;
  creatorHandle: string;
  isSubscribedToCreator: boolean;
  alreadySubscribed?: boolean;
  subscribersCount: number;
  priceCents: number;
  creatorShareCents: number;
  platformFeeCents: number;
  expiresAt: string | null;
  usage: BillingUsageResponse;
}

export interface CreatorEarningsResponse {
  handle: string;
  subscriberVerifiedLikes: number;
  subscriberVerifiedReplies: number;
  monthlyPoolTotalCents: number;
  estimatedMonthlyPoolShareCents: number;
  tipsCents: number;
  subscriptionsCents: number;
  activeSubscribersCount: number;
  claimedCents: number;
  claimableCents: number;
  recentTips: ProfileTipEvent[];
  payoutMode: "extra-usage-credits";
}

export interface CreatorEarningsClaimResponse {
  ok: true;
  claimedCents: number;
  earnings: CreatorEarningsResponse;
  usage: BillingUsageResponse;
}

export type ReportTargetType = "post" | "user";

export type ReportReason = "spam" | "harassment" | "illegal" | "impersonation" | "other";

export interface ModerationReport {
  id: string;
  reporterHandle: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  details?: string;
  createdAt: string;
}

export interface HiddenPostRecord {
  postId: string;
  reason?: string;
  hiddenAt: string;
}
