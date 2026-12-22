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
  FeedPost,
  FeedTag,
  PlanId,
  RelayerReceipt,
  StewardAuditEntry,
  StewardEvaluateRequest,
  StewardEvaluateResponse,
  StewardPolicyConfig,
  SubscriptionPlan,
  SubscriptionStatus,
  TopUpReceipt,
  TopUpRequest,
  VaultItem,
  WatchVideo,
} from '@shared/types'

export type TabId = 'feed' | 'chat' | 'vault'

export interface DecryptedChatMessage {
  record: import('@shared/types').ChatMessageRecord
  plaintext: string | null
  decryptFailed: boolean
}
