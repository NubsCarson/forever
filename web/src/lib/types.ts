import type {
  AuthConfigResponse as SharedAuthConfigResponse,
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
  CreatorBoostEvent,
  CreatorEarningsClaimResponse,
  CreatorEarningsResponse,
  CreditPackId,
  CrowdfundPledge,
  CrowdfundPool,
  DmRecipientTuple,
  EncryptedDmEnvelope,
  EncryptedKeyBackup,
  ExtraCreditPack,
  FeedComment,
  FeedPost as SharedFeedPost,
  FeedTag,
  FollowToggleResponse,
  LargeFileInscriptionQuote,
  PatronCurveQuote,
  PlanId,
  PledgePoolResponse,
  PledgeStatus,
  PoolCategory,
  PoolDetailResponse,
  PoolsListResponse,
  PoolStatus,
  PoolTopPatron,
  ProfileDetailResponse as SharedProfileDetailResponse,
  ProfileUpdateRequest,
  RefundPoolResponse,
  RelayerReceipt,
  StripeCheckoutResponse,
  SubscriptionPlan,
  SubscriptionStatus,
  UserProfile,
  VaultItem,
  WatchVideo,
  WithdrawPoolResponse,
} from '@shared/types'

export type {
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
  CreatorBoostEvent,
  CreatorEarningsClaimResponse,
  CreatorEarningsResponse,
  CreditPackId,
  CrowdfundPledge,
  CrowdfundPool,
  DmRecipientTuple,
  EncryptedDmEnvelope,
  EncryptedKeyBackup,
  ExtraCreditPack,
  FeedComment,
  FeedTag,
  FollowToggleResponse,
  LargeFileInscriptionQuote,
  PatronCurveQuote,
  PlanId,
  PledgePoolResponse,
  PledgeStatus,
  PoolCategory,
  PoolDetailResponse,
  PoolsListResponse,
  PoolStatus,
  PoolTopPatron,
  ProfileUpdateRequest,
  RefundPoolResponse,
  RelayerReceipt,
  StripeCheckoutResponse,
  SubscriptionPlan,
  SubscriptionStatus,
  UserProfile,
  VaultItem,
  WatchVideo,
  WithdrawPoolResponse,
}

export type FeedMediaKind = 'text' | 'photo' | 'video' | 'note' | 'audio' | 'file'

export interface FeedPostView
  extends Omit<
    SharedFeedPost,
    'imageUrl' | 'sourceLabel' | 'subject' | 'mediaKind' | 'videoId'
  > {
  imageUrl?: string
  sourceLabel?: string
  subject?: string
  mediaKind?: FeedMediaKind
  videoId?: string
}

export type FeedPost = FeedPostView

export interface AuthConfigResponse
  extends Omit<SharedAuthConfigResponse, 'localBillingEnabled'> {
  localBillingEnabled?: boolean
}

export interface ProfileDetailResponse
  extends Omit<SharedProfileDetailResponse, 'posts' | 'mediaPosts' | 'likedPosts'> {
  posts: FeedPostView[]
  mediaPosts: FeedPostView[]
  likedPosts: FeedPostView[]
}

export type TabId = 'feed' | 'chat' | 'vault' | 'profile'

export interface DecryptedChatMessage {
  record: ChatMessageRecord
  plaintext: string | null
  decryptFailed: boolean
}
