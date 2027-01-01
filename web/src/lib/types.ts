import type {
  AuthConfigResponse as SharedAuthConfigResponse,
  AuthProvider,
  AuthSessionView,
  BillingUsageResponse,
  ChatContact,
  ChatConversationSummary,
  ChatMessageRecord,
  CreatorEarningsClaimResponse,
  CreatorEarningsResponse,
  CreatorSubscriptionPriceCents,
  CreatorSubscriptionResponse,
  CreditPackId,
  DmRecipientTuple,
  EncryptedDmEnvelope,
  EncryptedKeyBackup,
  ExtraCreditPack,
  FeedComment,
  FeedPost as SharedFeedPost,
  FeedTag,
  FollowToggleResponse,
  ModerationReport,
  PlanId,
  ProfileDetailResponse as SharedProfileDetailResponse,
  ProfileTipEvent,
  ProfileUpdateRequest,
  RelayerReceipt,
  ReportReason,
  ReportTargetType,
  StripeCheckoutResponse,
  SubscriptionPlan,
  SubscriptionStatus,
  TipAmountCents,
  TipProfileResponse,
  UserProfile,
  VaultItem,
  WatchVideo,
} from '@shared/types'

export type {
  AuthProvider,
  AuthSessionView,
  BillingUsageResponse,
  ChatContact,
  ChatConversationSummary,
  ChatMessageRecord,
  CreatorEarningsClaimResponse,
  CreatorEarningsResponse,
  CreatorSubscriptionPriceCents,
  CreatorSubscriptionResponse,
  CreditPackId,
  DmRecipientTuple,
  EncryptedDmEnvelope,
  EncryptedKeyBackup,
  ExtraCreditPack,
  FeedComment,
  FeedTag,
  FollowToggleResponse,
  ModerationReport,
  PlanId,
  ProfileTipEvent,
  ProfileUpdateRequest,
  RelayerReceipt,
  ReportReason,
  ReportTargetType,
  StripeCheckoutResponse,
  SubscriptionPlan,
  SubscriptionStatus,
  TipAmountCents,
  TipProfileResponse,
  UserProfile,
  VaultItem,
  WatchVideo,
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
  extends Omit<
    SharedAuthConfigResponse,
    'handleLoginEnabled' | 'localBillingEnabled' | 'portalEnabled'
  > {
  handleLoginEnabled?: boolean
  localBillingEnabled?: boolean
  portalEnabled?: boolean
}

export interface StripePortalResponse {
  ok: true
  url: string
}

export interface ProfileDetailResponse
  extends Omit<
    SharedProfileDetailResponse,
    'posts' | 'exclusivePosts' | 'mediaPosts' | 'likedPosts'
  > {
  posts: FeedPostView[]
  exclusivePosts: FeedPostView[]
  mediaPosts: FeedPostView[]
  likedPosts: FeedPostView[]
}

export type TabId = 'feed' | 'chat' | 'vault' | 'profile'

export interface DecryptedChatMessage {
  record: ChatMessageRecord
  plaintext: string | null
  decryptFailed: boolean
}
