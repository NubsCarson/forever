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
  avatarUrl?: string;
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
  avatarUrl?: string;
  body: string;
  createdAt: string;
  subscriberVerified?: boolean;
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
  avatarUrl?: string;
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
  boostsCount: number;
  boostedCents: number;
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
  avatarUrl?: string;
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
  avatarUrl?: string;
}

export interface ProfileDetailResponse {
  profile: UserProfile;
  posts: FeedPost[];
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

export type BoostAmountCents = 25 | 100 | 500;

export interface BoostPostRequest {
  amountCents?: BoostAmountCents;
}

export interface BoostPostResponse {
  ok: true;
  postId: string;
  boostsCount: number;
  boostedCents: number;
  amountCents: number;
  creatorShareCents: number;
  platformFeeCents: number;
  usage: BillingUsageResponse;
}

export interface CreatorBoostEvent {
  id: string;
  postId: string;
  fromHandle: string;
  amountCents: number;
  creatorShareCents: number;
  createdAt: string;
}

export interface CreatorEarningsResponse {
  handle: string;
  subscriberVerifiedLikes: number;
  subscriberVerifiedReplies: number;
  monthlyPoolTotalCents: number;
  estimatedMonthlyPoolShareCents: number;
  directBoostsCents: number;
  claimedCents: number;
  claimableCents: number;
  recentBoosts: CreatorBoostEvent[];
  payoutMode: "extra-usage-credits";
}

export interface CreatorEarningsClaimResponse {
  ok: true;
  claimedCents: number;
  earnings: CreatorEarningsResponse;
  usage: BillingUsageResponse;
}

export interface MonthlySubscriberPoolSummary {
  activeSubscribers: number;
  monthlyNetRevenueCents: number;
  creatorPoolCents: number;
}

export type ExtraCreditsDebitResult =
  | { ok: true; usage: BillingUsageResponse }
  | {
      ok: false;
      statusCode: 402;
      error: string;
      requiredCents: number;
      availableCents: number;
    };

export type PoolCategory = "Video" | "Music" | "Model" | "Archive";
export type PoolStatus = "funding" | "inscribed" | "expired";
export type PledgeStatus = "active" | "withdrawn" | "refunded" | "inscribed";

export interface LargeFileInscriptionQuote {
  fileSizeMb: number;
  sizeBytes: number;
  chunkCount: number;
  estimatedSol: number;
  targetCents: number;
}

export interface PatronCurveQuote {
  patronShares: number;
  avgMultiplier: number;
  startMultiplier: number;
  endMultiplier: number;
}

export interface CrowdfundPledge {
  id: string;
  poolId: string;
  userId: string;
  handle: string;
  displayName: string;
  amountCents: number;
  patronShares: number;
  curveMultiplier: number;
  patronRank: number;
  status: PledgeStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PoolTopPatron {
  handle: string;
  displayName: string;
  avatarUrl?: string;
  amountCents: number;
  patronShares: number;
  patronRank: number;
}

export interface CrowdfundPool {
  id: string;
  title: string;
  description: string;
  category: PoolCategory;
  creatorHandle: string;
  creatorName: string;
  creatorAvatarUrl?: string;
  fileSizeMb: number;
  sizeBytes: number;
  estimatedChunks: number;
  estimatedSol: number;
  contentSha256: string;
  targetCents: number;
  raisedCents: number;
  progressPercent: number;
  backersCount: number;
  totalPatronShares: number;
  currentMultiplier: number;
  deadlineAt: string;
  createdAt: string;
  status: PoolStatus;
  inscribedAt?: string;
  inscriptionTxSignature?: string;
  escrowPdaAddress: string;
  myPledgeCents: number;
  myPatronShares: number;
  myPatronRank: number | null;
  canWithdraw: boolean;
  canClaimRefund: boolean;
  topPatrons: PoolTopPatron[];
}

export interface CreatePoolInput {
  title: string;
  description: string;
  category?: PoolCategory | string;
  fileSizeMb: number;
  deadlineHours?: number;
  contentSha256?: string;
}

export interface PoolsListResponse {
  pools: CrowdfundPool[];
  count: number;
}

export interface PoolDetailResponse {
  pool: CrowdfundPool;
}

export interface CreatePoolResponse {
  ok: true;
  pool: CrowdfundPool;
  quote: LargeFileInscriptionQuote;
}

export interface PledgePoolResponse {
  ok: true;
  pool: CrowdfundPool;
  pledge: CrowdfundPledge;
  chargedCents: number;
  requestedCents: number;
  cappedToRemaining: boolean;
  graduated: boolean;
  usage: BillingUsageResponse;
}

export interface WithdrawPoolResponse {
  ok: true;
  pool: CrowdfundPool;
  refundedCents: number;
  withdrawnPledgeIds: string[];
  usage: BillingUsageResponse;
}

export interface RefundPoolResponse {
  ok: true;
  pool: CrowdfundPool;
  refundedCents: number;
  refundedPledgeIds: string[];
  usage: BillingUsageResponse;
}

export interface SimulateExpirePoolResponse {
  ok: true;
  pool: CrowdfundPool;
}
