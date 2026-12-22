export type {
  AccountAdvancedResponse,
  ApplePayReceipt,
  ApplePayRequest,
  AuthProvider,
  AuthSessionView,
  BillingUsageResponse,
  ChatContact,
  ChatConversationSummary,
  ChatMessageRecord,
  CreateSessionRequest,
  CreditPackId,
  DmRecipientTuple,
  EncryptedDmEnvelope,
  EncryptedKeyBackup,
  ExtraCreditPack,
  ExtraUsagePreferenceRequest,
  FeedComment,
  FeedPost,
  FeedTag,
  FollowToggleResponse,
  PlanId,
  ProfileDetailResponse,
  ProfileUpdateRequest,
  RelayerReceipt,
  StewardAuditEntry,
  StewardEvaluateRequest,
  StewardEvaluateResponse,
  StewardPolicyConfig,
  SubscriptionPlan,
  SubscriptionStatus,
  TopUpReceipt,
  TopUpRequest,
  UserProfile,
  VaultItem,
  WatchVideo,
} from '@shared/types'

export type TabId = 'feed' | 'chat' | 'vault' | 'profile'

export interface DecryptedChatMessage {
  record: import('@shared/types').ChatMessageRecord
  plaintext: string | null
  decryptFailed: boolean
}
