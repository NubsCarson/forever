import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { Plus } from 'lucide-react'
import { AppShell } from './components/AppShell'
import { AuthGateScreen } from './components/AuthGateScreen'
import { BillingSheet } from './components/BillingSheet'
import { ChatTab } from './components/ChatTab'
import { ComposeSheet } from './components/ComposeSheet'
import { EditProfileSheet } from './components/EditProfileSheet'
import { FeedTab, type FeedViewTab } from './components/FeedTab'
import { ForeverBrandMark } from './components/Icons'
import { ModerationMenuSheet, type ModerationMenuTarget } from './components/ModerationMenuSheet'
import { formatCentsUsd } from './components/PostCard'
import { PostThreadView } from './components/PostThreadView'
import { ProfileView } from './components/ProfileView'
import { SaveVaultSheet } from './components/SaveVaultSheet'
import { SettingsDialog } from './components/SettingsDialog'
import { TermsSheet } from './components/TermsSheet'
import { TipSheet } from './components/TipSheet'
import { VaultTab } from './components/VaultTab'
import {
  activateLocalPlan,
  ApiError,
  blockUserHandle,
  cancelCreatorSubscription,
  createFeedPost,
  createSession,
  createStripeCheckout,
  createStripePortal,
  createVaultItem,
  fetchAuthConfig,
  fetchBillingPlans,
  fetchBlockedHandles,
  fetchChatMessages,
  fetchChatOverview,
  fetchFeed,
  fetchProfile,
  fetchSession,
  fetchVault,
  isStaticOnChainMode,
  logoutSession,
  purchaseLocalCredits,
  registerDeviceChatKey,
  sendEncryptedDm,
  signInWithPrivy,
  submitModerationReport,
  subscribeToCreator,
  tipProfile,
  toggleFeedLike,
  unblockUserHandle,
  updateExtraUsagePreference,
  updateMyProfile,
} from './lib/api'
import {
  decryptMessageOnDevice,
  encryptMessageForPeer,
  fileToBase64,
  getOrCreateDeviceKeypair,
} from './lib/crypto'
import {
  openExternalUrl,
  registerNativeBackHandler,
  registerNativeResumeHandler,
  tapHaptic,
} from './lib/native'
import { useColorScheme } from './lib/theme'
import type {
  AuthConfigResponse,
  AuthSessionView,
  BillingUsageResponse,
  ChatContact,
  ChatConversationSummary,
  ChatMessageRecord,
  CreatorSubscriptionPriceCents,
  CreditPackId,
  DecryptedChatMessage,
  ExtraCreditPack,
  FeedPostView,
  FeedTag,
  PlanId,
  ProfileUpdateRequest,
  ReportReason,
  ReportTargetType,
  SubscriptionPlan,
  TabId,
  TipAmountCents,
  UserProfile,
  VaultItem,
} from './lib/types'

const TAB_DOC_TITLES: Record<TabId, string> = {
  feed: 'Feed | Forever',
  chat: 'Chat | Forever',
  vault: 'Vault | Forever',
  profile: 'Profile | Forever',
}

type NavOverlay =
  | { kind: 'post'; postId: string }
  | { kind: 'profile'; handle: string }

export function App() {
  useColorScheme()

  const [activeTab, setActiveTab] = useState<TabId>('feed')
  const [feedTab, setFeedTab] = useState<FeedViewTab>('for-you')
  const [desktopMode, setDesktopMode] = useState<'phone' | 'full'>('phone')

  const [sessionBooting, setSessionBooting] = useState(true)
  const [staticMode, setStaticMode] = useState(() => isStaticOnChainMode())
  const [authConfig, setAuthConfig] = useState<AuthConfigResponse | null>(null)
  const [navStack, setNavStack] = useState<NavOverlay[]>([])
  const [scrollToTopSignal, setScrollToTopSignal] = useState(0)
  const [profileRefreshKey, setProfileRefreshKey] = useState(0)
  const [editingProfile, setEditingProfile] = useState<UserProfile | null>(null)
  const [editProfileOpen, setEditProfileOpen] = useState(false)

  const [session, setSession] = useState<AuthSessionView | null>(null)
  const [usage, setUsage] = useState<BillingUsageResponse | null>(null)
  const [plans, setPlans] = useState<SubscriptionPlan[]>([])
  const [creditPacks, setCreditPacks] = useState<ExtraCreditPack[]>([])

  const [posts, setPosts] = useState<FeedPostView[]>([])
  const [feedLoading, setFeedLoading] = useState(true)
  const [justSavedPost, setJustSavedPost] = useState(false)

  const [tipTargetProfile, setTipTargetProfile] = useState<UserProfile | null>(null)
  const [myProfileMeta, setMyProfileMeta] = useState<{
    subscriptionsEnabled: boolean
    subscriptionPriceCents: CreatorSubscriptionPriceCents
  }>({ subscriptionsEnabled: false, subscriptionPriceCents: 499 })

  const [contacts, setContacts] = useState<ChatContact[]>([])
  const [conversations, setConversations] = useState<ChatConversationSummary[]>([])
  const [decryptedByMessageId, setDecryptedByMessageId] = useState<
    Record<string, DecryptedChatMessage>
  >({})
  const [selectedChatPeer, setSelectedChatPeer] = useState<string | null>(null)
  const [chatLoading, setChatLoading] = useState(false)

  const [vaultItems, setVaultItems] = useState<VaultItem[]>([])
  const [vaultLoading, setVaultLoading] = useState(false)
  const [vaultSavedLabel, setVaultSavedLabel] = useState<string | null>(null)

  const [billingOpen, setBillingOpen] = useState(false)
  const [billingTab, setBillingTab] = useState<'plans' | 'credits'>('plans')
  const [composeOpen, setComposeOpen] = useState(false)
  const [saveVaultOpen, setSaveVaultOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [termsOpen, setTermsOpen] = useState(false)
  const [blockedHandles, setBlockedHandles] = useState<string[]>([])
  const [moderationTarget, setModerationTarget] = useState<ModerationMenuTarget | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const [toastMessage, setToastMessage] = useState<string | null>(null)
  const toastTimerRef = useRef<number | null>(null)

  const isSubscribed = Boolean(usage?.isSubscribed)
  const topOverlay = navStack.length > 0 ? navStack[navStack.length - 1] : null

  useEffect(() => {
    document.title = session ? TAB_DOC_TITLES[activeTab] : 'Forever'
  }, [activeTab, session])

  const announce = useCallback((text: string) => {
    setAnnouncement('')
    window.setTimeout(() => setAnnouncement(text), 40)
  }, [])

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    setToastMessage(msg)
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null)
      toastTimerRef.current = null
    }, 2400)
  }, [])

  const pushPost = useCallback((postId: string) => {
    setNavStack((prev) => {
      const top = prev[prev.length - 1]
      if (top && top.kind === 'post' && top.postId === postId) return prev
      return [...prev, { kind: 'post', postId }]
    })
  }, [])

  const pushProfile = useCallback((handle: string) => {
    const normalized = handle.startsWith('@') ? handle : `@${handle}`
    setNavStack((prev) => {
      const top = prev[prev.length - 1]
      if (top && top.kind === 'profile' && top.handle.toLowerCase() === normalized.toLowerCase()) {
        return prev
      }
      return [...prev, { kind: 'profile', handle: normalized }]
    })
  }, [])

  const popNav = useCallback(() => {
    setNavStack((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev))
  }, [])

  const handleTabChange = useCallback(
    (tab: TabId) => {
      tapHaptic('light')
      if (tab === activeTab && navStack.length === 0) {
        setScrollToTopSignal((n) => n + 1)
        return
      }
      setNavStack([])
      setActiveTab(tab)
    },
    [activeTab, navStack.length],
  )

  const handleNativeBackRef = useRef<() => boolean>(() => false)
  handleNativeBackRef.current = () => {
    if (termsOpen) {
      setTermsOpen(false)
      return true
    }
    if (moderationTarget) {
      setModerationTarget(null)
      return true
    }
    if (billingOpen) {
      setBillingOpen(false)
      return true
    }
    if (editProfileOpen) {
      setEditProfileOpen(false)
      return true
    }
    if (saveVaultOpen) {
      setSaveVaultOpen(false)
      return true
    }
    if (tipTargetProfile) {
      setTipTargetProfile(null)
      return true
    }
    if (settingsOpen) {
      setSettingsOpen(false)
      return true
    }
    if (composeOpen) {
      setComposeOpen(false)
      return true
    }
    if (navStack.length > 0) {
      popNav()
      return true
    }
    if (activeTab === 'chat' && selectedChatPeer !== null) {
      setSelectedChatPeer(null)
      return true
    }
    if (activeTab !== 'feed') {
      setActiveTab('feed')
      return true
    }
    return false
  }

  useEffect(() => registerNativeBackHandler(() => handleNativeBackRef.current()), [])

  useEffect(
    () =>
      registerNativeResumeHandler(() => {
        void fetchSession()
          .then((res) => {
            if (res.authenticated && res.session) {
              setSession(res.session)
              setUsage(res.billing)
            }
          })
          .catch(() => {})
      }),
    [],
  )

  const openBilling = useCallback(
    (tab: 'plans' | 'credits' = 'plans') => {
      if (!session) return
      tapHaptic('light')
      setBillingTab(tab)
      setBillingOpen(true)
    },
    [session],
  )

  const handleOpenMyEditProfile = useCallback(async () => {
    if (!session) return
    if (editingProfile && editingProfile.handle.toLowerCase() === session.handle.toLowerCase()) {
      setEditProfileOpen(true)
      return
    }
    try {
      const res = await fetchProfile(session.handle)
      setEditingProfile(res.profile)
      setEditProfileOpen(true)
    } catch {
      showToast('Unable to load profile details right now.')
    }
  }, [editingProfile, session, showToast])

  const decryptRecords = useCallback(async (records: ChatMessageRecord[]) => {
    const entries = await Promise.all(
      records.map(async (record): Promise<[string, DecryptedChatMessage]> => {
        try {
          const plaintext = await decryptMessageOnDevice(record.envelope)
          return [record.id, { record, plaintext, decryptFailed: false }]
        } catch {
          return [record.id, { record, plaintext: null, decryptFailed: true }]
        }
      }),
    )
    setDecryptedByMessageId((prev) => {
      const next = { ...prev }
      for (const [id, value] of entries) {
        next[id] = value
      }
      return next
    })
  }, [])

  const loadAuthenticatedData = useCallback(
    async (activeSession: AuthSessionView) => {
      setChatLoading(true)
      setVaultLoading(true)
      try {
        const keypair = await getOrCreateDeviceKeypair()
        let chatOverview = await fetchChatOverview()
        if (
          !activeSession.deviceKeyRegistered ||
          chatOverview.myPublicKeyHex.toLowerCase() !== keypair.publicKeyHex.toLowerCase()
        ) {
          const reg = await registerDeviceChatKey(keypair.publicKeyHex)
          chatOverview = {
            myHandle: reg.handle,
            myPublicKeyHex: reg.dmPublicKeyHex,
            contacts: reg.contacts,
            conversations: reg.conversations,
          }
        }
        setContacts(chatOverview.contacts)
        setConversations(chatOverview.conversations)
        const allMessages = chatOverview.conversations.flatMap((c) => c.messages)
        if (allMessages.length > 0) {
          await decryptRecords(allMessages)
        }
      } catch {
        // leave chat empty if server unreachable
      } finally {
        setChatLoading(false)
      }

      try {
        const vaultRes = await fetchVault()
        setVaultItems(vaultRes.items)
        setUsage(vaultRes.usage)
      } catch {
        // ignore vault initial error
      } finally {
        setVaultLoading(false)
      }

      try {
        const myProf = await fetchProfile(activeSession.handle)
        setMyProfileMeta({
          subscriptionsEnabled: Boolean(myProf.profile.subscriptionsEnabled),
          subscriptionPriceCents: myProf.profile.subscriptionPriceCents ?? 499,
        })
      } catch {
        // ignore profile metadata error
      }

      try {
        const blocksRes = await fetchBlockedHandles()
        setBlockedHandles(blocksRes.blockedHandles)
      } catch {
        // ignore blocks load error
      }
    },
    [decryptRecords],
  )

  const refreshFeed = useCallback(async (forceRefresh = false) => {
    try {
      const feedRes = await fetchFeed(forceRefresh)
      setPosts(feedRes.items)
    } finally {
      setFeedLoading(false)
    }
  }, [])

  const handleGatewayChanged = useCallback(async () => {
    setFeedLoading(true)
    try {
      const feedRes = await fetchFeed(true)
      setPosts(feedRes.items)
      showToast('IQ Gateway updated')
      announce('IQ Gateway updated and live feed reloaded')
    } catch {
      showToast('Gateway saved. Could not refresh feed right now.')
    } finally {
      setFeedLoading(false)
    }
  }, [announce, showToast])

  useEffect(() => {
    let active = true
    const boot = async () => {
      const [configResult, sessionResult, plansResult, feedResult] = await Promise.allSettled([
        fetchAuthConfig(),
        fetchSession(),
        fetchBillingPlans(),
        fetchFeed(),
      ])

      if (!active) return

      setStaticMode(isStaticOnChainMode())

      if (configResult.status === 'fulfilled') {
        setAuthConfig(configResult.value)
      }
      if (plansResult.status === 'fulfilled') {
        setPlans(plansResult.value.plans)
        setCreditPacks(plansResult.value.creditPacks ?? [])
      }
      if (feedResult.status === 'fulfilled') {
        setPosts(feedResult.value.items)
      }
      setFeedLoading(false)

      if (
        sessionResult.status === 'fulfilled' &&
        sessionResult.value.authenticated &&
        sessionResult.value.session
      ) {
        setSession(sessionResult.value.session)
        setUsage(sessionResult.value.billing)
        void loadAuthenticatedData(sessionResult.value.session)
      }

      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search)
        const linkedPost = params.get('post')
        const linkedProfile = params.get('profile')
        if (linkedPost) {
          setNavStack([{ kind: 'post', postId: linkedPost }])
        } else if (linkedProfile) {
          const normalized = linkedProfile.startsWith('@') ? linkedProfile : `@${linkedProfile}`
          setNavStack([{ kind: 'profile', handle: normalized }])
        }
        const checkoutStatus = params.get('checkout')
        if (checkoutStatus === 'success') {
          showToast('Checkout completed. Your plan will activate shortly.')
        }
      }

      setSessionBooting(false)
    }
    void boot()
    return () => {
      active = false
    }
  }, [loadAuthenticatedData, showToast])

  const completeSignIn = async (created: {
    session: AuthSessionView
    billing: BillingUsageResponse
  }) => {
    setSession(created.session)
    setUsage(created.billing)
    setProfileRefreshKey((k) => k + 1)
    announce(`Signed in as ${created.session.handle}`)
    await Promise.all([refreshFeed(), loadAuthenticatedData(created.session)])
  }

  const handleLocalSignIn = async (params: {
    handle: string
    displayName?: string
    acceptedTerms: boolean
  }) => {
    const deviceKey = await getOrCreateDeviceKeypair()
    const created = await createSession({
      handle: params.handle,
      ...(params.displayName ? { displayName: params.displayName } : {}),
      dmPublicKeyHex: deviceKey.publicKeyHex,
      acceptedTerms: params.acceptedTerms,
    })
    await completeSignIn(created)
  }

  const handlePrivySignIn = async (params: {
    token: string
    handle?: string
    displayName?: string
    solanaAddress?: string
    acceptedTerms: boolean
  }) => {
    const deviceKey = await getOrCreateDeviceKeypair()
    const created = await signInWithPrivy({
      token: params.token,
      handle: params.handle,
      displayName: params.displayName,
      solanaAddress: params.solanaAddress,
      dmPublicKeyHex: deviceKey.publicKeyHex,
      acceptedTerms: params.acceptedTerms,
    })
    await completeSignIn(created)
  }

  const handleSignOut = async () => {
    await logoutSession()
    setSession(null)
    setUsage(null)
    setEditingProfile(null)
    setBlockedHandles([])
    setModerationTarget(null)
    setTermsOpen(false)
    setContacts([])
    setConversations([])
    setDecryptedByMessageId({})
    setSelectedChatPeer(null)
    setVaultItems([])
    setNavStack([])
    setActiveTab('feed')
    setFeedTab('for-you')
    setSettingsOpen(false)
    setComposeOpen(false)
    setEditProfileOpen(false)
    setSaveVaultOpen(false)
    setTipTargetProfile(null)
    setBillingOpen(false)
    announce('Signed out')
  }

  const handlePublishPost = async (params: {
    body: string
    mediaFile?: File | null
    subscribersOnly?: boolean
    subscriptionPriceCents?: CreatorSubscriptionPriceCents
  }) => {
    try {
      if (params.subscribersOnly && !myProfileMeta.subscriptionsEnabled) {
        const targetPrice = params.subscriptionPriceCents ?? myProfileMeta.subscriptionPriceCents
        const profRes = await updateMyProfile({
          subscriptionsEnabled: true,
          subscriptionPriceCents: targetPrice,
        })
        setEditingProfile(profRes.profile)
        setMyProfileMeta({
          subscriptionsEnabled: profRes.profile.subscriptionsEnabled,
          subscriptionPriceCents: profRes.profile.subscriptionPriceCents,
        })
        setProfileRefreshKey((k) => k + 1)
      }

      let mediaUrl: string | undefined
      let tag: FeedTag = 'Community'
      let uploadedMime: string | undefined

      if (params.mediaFile) {
        const file = params.mediaFile
        const isImage = file.type.startsWith('image/')
        const isVideo = file.type.startsWith('video/')
        const dataBase64 = await fileToBase64(file)
        const vaultRes = await createVaultItem({
          kind: isImage ? 'photo' : 'file',
          title: file.name.replace(/\.[^.]+$/, '') || 'Post attachment',
          fileName: file.name,
          mime: file.type || 'application/octet-stream',
          dataBase64,
        })
        setVaultItems((prev) => [vaultRes.item, ...prev])
        setUsage(vaultRes.usage)
        mediaUrl = vaultRes.item.rawUrl
        uploadedMime = file.type || undefined
        tag = isVideo ? 'Video' : isImage ? 'Photo' : 'Community'
      }

      const res = await createFeedPost({
        body: params.body,
        tag,
        ...(mediaUrl ? { mediaUrl } : {}),
        ...(params.subscribersOnly ? { subscribersOnly: true } : {}),
      })
      const createdPost: FeedPostView = uploadedMime
        ? {
            ...res.post,
            mediaMime: res.post.mediaMime ?? uploadedMime,
            mediaKind: uploadedMime.startsWith('video/')
              ? 'video'
              : uploadedMime.startsWith('image/')
                ? 'photo'
                : res.post.mediaKind,
          }
        : res.post

      tapHaptic('medium')
      setPosts((prev) => [createdPost, ...prev])
      setUsage(res.usage)
      setJustSavedPost(true)
      window.setTimeout(() => setJustSavedPost(false), 3000)
      announce('Post published')
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        setBillingTab(usage?.isSubscribed ? 'credits' : 'plans')
        setBillingOpen(true)
      }
      throw err
    }
  }

  const handleLikePost = async (postId: string) => {
    tapHaptic('light')
    setPosts((prev) =>
      prev.map((post) => {
        if (post.id !== postId) return post
        const nextLiked = !post.likedByMe
        return {
          ...post,
          likedByMe: nextLiked,
          likesCount: Math.max(0, post.likesCount + (nextLiked ? 1 : -1)),
        }
      }),
    )
    try {
      const res = await toggleFeedLike(postId)
      setPosts((prev) =>
        prev.map((post) =>
          post.id === res.id
            ? { ...post, likesCount: res.likesCount, likedByMe: res.likedByMe }
            : post,
        ),
      )
    } catch {
      void refreshFeed()
    }
  }

  const handleTipProfile = useCallback(
    async (handle: string, amountCents: TipAmountCents, note?: string) => {
      try {
        const res = await tipProfile(handle, amountCents, note)
        tapHaptic('medium')
        setUsage(res.usage)
        showToast(`Sent ${formatCentsUsd(res.tip.amountCents)} tip to ${res.tip.creatorHandle}`)
        announce(`Sent tip to ${res.tip.creatorHandle}`)
      } catch (err) {
        if (err instanceof ApiError && err.status === 402) {
          setTipTargetProfile(null)
          openBilling('credits')
          showToast('Add Extra Credits to send a tip')
        } else {
          showToast(err instanceof Error ? err.message : 'Unable to send tip right now.')
        }
        throw err
      }
    },
    [announce, openBilling, showToast],
  )

  const handleSubscribeCreator = useCallback(
    async (handle: string) => {
      try {
        const res = await subscribeToCreator(handle)
        tapHaptic('medium')
        setUsage(res.usage)
        await refreshFeed()
        setProfileRefreshKey((k) => k + 1)
        showToast(
          res.alreadySubscribed
            ? `Subscribed to ${res.creatorHandle}`
            : `Subscribed to ${res.creatorHandle} · ${formatCentsUsd(res.priceCents)}/mo`,
        )
        announce(`Subscribed to ${res.creatorHandle}`)
      } catch (err) {
        if (err instanceof ApiError && err.status === 402) {
          openBilling('credits')
          showToast('Add Extra Credits to subscribe')
        } else {
          showToast(err instanceof Error ? err.message : 'Unable to subscribe right now.')
        }
        throw err
      }
    },
    [announce, openBilling, refreshFeed, showToast],
  )

  const handleCancelCreatorSubscription = useCallback(
    async (handle: string) => {
      try {
        const res = await cancelCreatorSubscription(handle)
        tapHaptic('light')
        setUsage(res.usage)
        await refreshFeed()
        setProfileRefreshKey((k) => k + 1)
        showToast(`Subscription to ${res.creatorHandle} canceled`)
        announce(`Canceled subscription to ${res.creatorHandle}`)
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to cancel subscription right now.')
        throw err
      }
    },
    [announce, refreshFeed, showToast],
  )

  const handleSharePost = useCallback(
    (post: FeedPostView) => {
      const basePath = `${window.location.origin}${window.location.pathname}`
      const shareUrl = `${basePath}?post=${encodeURIComponent(post.id)}`
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        void navigator.clipboard.writeText(shareUrl).catch(() => {})
      }
      showToast('Link copied')
      announce('Post link copied')
    },
    [announce, showToast],
  )

  const handleCopyModerationLink = useCallback(
    (target: ModerationMenuTarget) => {
      if (target.kind === 'post') {
        handleSharePost(target.post)
        return
      }
      const basePath = `${window.location.origin}${window.location.pathname}`
      const shareUrl = `${basePath}?profile=${encodeURIComponent(target.profile.handle)}`
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        void navigator.clipboard.writeText(shareUrl).catch(() => {})
      }
      showToast('Link copied')
      announce('Profile link copied')
    },
    [announce, handleSharePost, showToast],
  )

  const handleSubmitReport = useCallback(
    async (params: {
      targetType: ReportTargetType
      targetId: string
      reason: ReportReason
      details?: string
    }) => {
      await submitModerationReport(params)
      tapHaptic('light')
      showToast('Report submitted. Thank you.')
      announce('Report submitted')
    },
    [announce, showToast],
  )

  const handleBlockHandle = useCallback(
    async (handle: string) => {
      const res = await blockUserHandle(handle)
      const lower = res.blockedHandle.toLowerCase()
      tapHaptic('medium')
      setBlockedHandles(res.blockedHandles)
      setPosts((prev) => prev.filter((p) => p.authorHandle.toLowerCase() !== lower))
      setContacts((prev) => prev.filter((c) => c.handle.toLowerCase() !== lower))
      setConversations((prev) => prev.filter((c) => c.peer.handle.toLowerCase() !== lower))
      setSelectedChatPeer((prev) => (prev && prev.toLowerCase() === lower ? null : prev))
      setNavStack((prev) =>
        prev.filter((item) => {
          if (item.kind === 'profile') return item.handle.toLowerCase() !== lower
          if (
            moderationTarget?.kind === 'post' &&
            moderationTarget.post.id === item.postId &&
            moderationTarget.post.authorHandle.toLowerCase() === lower
          ) {
            return false
          }
          const matchingPost = posts.find((p) => p.id === item.postId)
          return !matchingPost || matchingPost.authorHandle.toLowerCase() !== lower
        }),
      )
      setProfileRefreshKey((k) => k + 1)
      showToast(`Blocked ${res.blockedHandle}`)
      announce(`Blocked ${res.blockedHandle}`)
    },
    [announce, moderationTarget, posts, showToast],
  )

  const handleUnblockHandle = useCallback(
    async (handle: string) => {
      const res = await unblockUserHandle(handle)
      tapHaptic('light')
      setBlockedHandles(res.blockedHandles)
      setProfileRefreshKey((k) => k + 1)
      await refreshFeed()
      try {
        const chatOverview = await fetchChatOverview()
        setContacts(chatOverview.contacts)
        setConversations(chatOverview.conversations)
        const allMessages = chatOverview.conversations.flatMap((c) => c.messages)
        if (allMessages.length > 0) {
          await decryptRecords(allMessages)
        }
      } catch {
        // ignore chat refresh failure
      }
      showToast(`Unblocked ${res.unblockedHandle}`)
      announce(`Unblocked ${res.unblockedHandle}`)
    },
    [announce, decryptRecords, refreshFeed, showToast],
  )

  const handleCommentCreated = useCallback(
    (postId: string, commentsCount: number, nextUsage: BillingUsageResponse) => {
      setUsage(nextUsage)
      setPosts((prev) =>
        prev.map((post) => (post.id === postId ? { ...post, commentsCount } : post)),
      )
      announce('Reply posted')
    },
    [announce],
  )

  const handleSaveProfile = async (input: ProfileUpdateRequest) => {
    const res = await updateMyProfile(input)
    setSession(res.session)
    setEditingProfile(res.profile)
    setMyProfileMeta({
      subscriptionsEnabled: res.profile.subscriptionsEnabled,
      subscriptionPriceCents: res.profile.subscriptionPriceCents,
    })
    setProfileRefreshKey((k) => k + 1)
    void refreshFeed()
    showToast('Profile updated')
    announce('Profile updated')
  }

  const handleToggleMySubscriptions = async (enabled: boolean) => {
    const res = await updateMyProfile({ subscriptionsEnabled: enabled })
    setSession(res.session)
    setEditingProfile(res.profile)
    setMyProfileMeta({
      subscriptionsEnabled: res.profile.subscriptionsEnabled,
      subscriptionPriceCents: res.profile.subscriptionPriceCents,
    })
    setProfileRefreshKey((k) => k + 1)
    showToast(enabled ? 'Creator Subscriptions enabled' : 'Creator Subscriptions paused')
  }

  const handleMessageUser = useCallback(
    async (handle: string) => {
      if (!session) return
      const normalized = handle.startsWith('@') ? handle : `@${handle}`
      try {
        const res = await fetchChatMessages(normalized)
        setContacts((prev) => {
          if (prev.some((c) => c.handle.toLowerCase() === res.peer.handle.toLowerCase())) {
            return prev
          }
          return [res.peer, ...prev]
        })
        setConversations((prev) => {
          const idx = prev.findIndex(
            (c) => c.peer.handle.toLowerCase() === res.peer.handle.toLowerCase(),
          )
          const lastMessageAt =
            res.messages.length > 0 ? res.messages[res.messages.length - 1].sentAt : null
          if (idx === -1) {
            return [{ peer: res.peer, messages: res.messages, lastMessageAt }, ...prev]
          }
          const next = [...prev]
          next[idx] = { peer: res.peer, messages: res.messages, lastMessageAt }
          return next
        })
        if (res.messages.length > 0) {
          await decryptRecords(res.messages)
        }
        setNavStack([])
        setActiveTab('chat')
        setSelectedChatPeer(res.peer.handle)
      } catch {
        showToast(`Could not find user ${normalized}`)
      }
    },
    [decryptRecords, session, showToast],
  )

  const handleSendEncryptedMessage = async (peer: ChatContact, plaintext: string) => {
    const envelope = await encryptMessageForPeer(peer.dmPublicKeyHex, plaintext)
    try {
      const res = await sendEncryptedDm({ recipientHandle: peer.handle, envelope })
      tapHaptic('light')
      setUsage(res.usage)

      setConversations((prev) => {
        const idx = prev.findIndex(
          (c) => c.peer.handle.toLowerCase() === peer.handle.toLowerCase(),
        )
        if (idx === -1) {
          return [{ peer, messages: [res.message], lastMessageAt: res.message.sentAt }, ...prev]
        }
        const updated = [...prev]
        updated[idx] = {
          ...updated[idx],
          messages: [...updated[idx].messages, res.message],
          lastMessageAt: res.message.sentAt,
        }
        return updated
      })

      await decryptRecords([res.message])
      announce(`Message sent to ${peer.handle}`)
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        setBillingTab(usage?.isSubscribed ? 'credits' : 'plans')
        setBillingOpen(true)
      }
      throw err
    }
  }

  const handleSaveVaultItem = async (params: {
    kind: 'note' | 'photo' | 'file'
    title: string
    mime?: string
    textContent?: string
    dataBase64?: string
    fileName?: string
  }) => {
    try {
      const res = await createVaultItem(params)
      tapHaptic('medium')
      setVaultItems((prev) => [res.item, ...prev])
      setUsage(res.usage)
      const savedBanner = isStaticOnChainMode()
        ? `${res.item.title} saved to Vault (SHA-256 ${res.item.sha256.slice(0, 12)})`
        : `${res.item.title} saved to Vault`
      setVaultSavedLabel(savedBanner)
      window.setTimeout(() => setVaultSavedLabel(null), 3200)
      announce(`${res.item.title} saved in Vault`)
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        setSaveVaultOpen(false)
        setBillingTab(usage?.isSubscribed ? 'credits' : 'plans')
        setBillingOpen(true)
      }
      throw err
    }
  }

  const handleStartStripeCheckout = async (params: {
    planId?: PlanId
    packId?: CreditPackId
  }) => {
    const res = await createStripeCheckout(params)
    if (!openExternalUrl(res.url)) {
      throw new Error('Checkout link is unavailable right now.')
    }
    if (Capacitor.isNativePlatform()) {
      setBillingOpen(false)
      showToast('Checkout opened in your browser.')
    }
  }

  const handleOpenStripePortal = async () => {
    const res = await createStripePortal()
    if (!openExternalUrl(res.url)) {
      throw new Error('Billing portal is unavailable right now.')
    }
    if (Capacitor.isNativePlatform()) {
      setBillingOpen(false)
      showToast('Billing portal opened in your browser.')
    }
  }

  const handleActivateLocalBilling = async (params: {
    planId?: PlanId
    packId?: CreditPackId
  }) => {
    if (params.planId) {
      const res = await activateLocalPlan(params.planId)
      setUsage(res.usage)
      setSession((prev) =>
        prev
          ? {
              ...prev,
              planId: res.usage.planId,
              subscriptionStatus: res.usage.subscriptionStatus,
              isSubscribed: res.usage.isSubscribed,
            }
          : prev,
      )
      tapHaptic('medium')
      showToast('Subscription activated')
      announce('Subscription activated')
      return
    }
    if (params.packId) {
      const res = await purchaseLocalCredits(params.packId)
      setUsage(res.usage)
      tapHaptic('medium')
      showToast(`Extra Credits balance: ${res.usage.extraCreditsDisplay}`)
      announce('Extra Credits added')
    }
  }

  const handleToggleAutoExtraUsage = async (enabled: boolean) => {
    const res = await updateExtraUsagePreference(enabled)
    setUsage(res.usage)
    announce(enabled ? 'Auto-use extra credits enabled' : 'Auto-use extra credits disabled')
  }

  const unreadChats = session ? conversations.filter((c) => c.messages.length > 0).length : 0
  const hideChromeOnMobile = activeTab === 'chat' && selectedChatPeer !== null

  const activeThreadInitialPost = useMemo(() => {
    if (topOverlay?.kind !== 'post') return null
    return posts.find((p) => p.id === topOverlay.postId) ?? null
  }, [posts, topOverlay])

  const gateScreen = sessionBooting ? (
    <div
      aria-label="Loading Forever"
      className="flex min-h-full w-full flex-1 items-center justify-center bg-black"
    >
      <ForeverBrandMark className="size-12 animate-pulse rounded-2xl" />
    </div>
  ) : !session ? (
    <AuthGateScreen
      authConfig={authConfig}
      onLocalSignIn={handleLocalSignIn}
      onPrivySignIn={handlePrivySignIn}
    />
  ) : undefined

  const fullScreenView =
    topOverlay?.kind === 'post' ? (
      <PostThreadView
        postId={topOverlay.postId}
        initialPost={activeThreadInitialPost}
        session={session}
        isSubscribed={isSubscribed}
        onBack={popNav}
        onOpenProfile={pushProfile}
        onLike={handleLikePost}
        onShare={handleSharePost}
        onOpenMenu={(post) => setModerationTarget({ kind: 'post', post })}
        onCommentCreated={handleCommentCreated}
        onNeedSubscribe={(tab) => openBilling(tab)}
        onSubscribeCreator={handleSubscribeCreator}
      />
    ) : topOverlay?.kind === 'profile' ? (
      <ProfileView
        handle={topOverlay.handle}
        refreshKey={profileRefreshKey}
        session={session}
        usage={usage}
        onBack={popNav}
        onOpenPost={pushPost}
        onOpenProfile={pushProfile}
        onMessageUser={(handle) => void handleMessageUser(handle)}
        onOpenEditProfile={(prof) => {
          setEditingProfile(prof)
          setEditProfileOpen(true)
        }}
        onOpenTip={(prof) => setTipTargetProfile(prof)}
        onSubscribeCreator={handleSubscribeCreator}
        onCancelCreatorSubscription={handleCancelCreatorSubscription}
        onToggleMySubscriptions={handleToggleMySubscriptions}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenBilling={openBilling}
        onUsageUpdated={setUsage}
        onShowToast={showToast}
        onLike={handleLikePost}
        onShare={handleSharePost}
        onOpenPostMenu={(post) => setModerationTarget({ kind: 'post', post })}
        onOpenProfileMenu={(profile) => setModerationTarget({ kind: 'profile', profile })}
      />
    ) : undefined

  return (
    <>
      <div role="status" aria-live="polite" aria-atomic="true" className="visually-hidden">
        {announcement}
      </div>

      <AppShell
        activeTab={activeTab}
        onTabChange={handleTabChange}
        desktopMode={desktopMode}
        onDesktopModeChange={setDesktopMode}
        session={session}
        unreadChats={unreadChats}
        hideChromeOnMobile={hideChromeOnMobile}
        hasFullScreenOverlay={topOverlay !== null}
        scrollToTopSignal={scrollToTopSignal}
        gateScreen={gateScreen}
        fullScreenView={fullScreenView}
        toastMessage={toastMessage}
        floatingAction={
          activeTab === 'feed' ? (
            <button
              type="button"
              onClick={() => {
                tapHaptic('light')
                setComposeOpen(true)
              }}
              aria-label="New post"
              className="inline-flex size-14 items-center justify-center rounded-full bg-[#1d9bf0] text-white shadow-[0_8px_24px_-4px_rgba(0,0,0,0.75)] transition-transform hover:opacity-95 active:scale-95"
            >
              <Plus className="size-6 stroke-[2.5]" aria-hidden="true" />
            </button>
          ) : undefined
        }
        overlays={
          <>
            <ComposeSheet
              open={composeOpen}
              session={session}
              isSubscribed={isSubscribed}
              creatorSubscriptionsEnabled={myProfileMeta.subscriptionsEnabled}
              creatorSubscriptionPriceCents={myProfileMeta.subscriptionPriceCents}
              onOpenChange={setComposeOpen}
              onNeedSubscribe={() => openBilling('plans')}
              onPublish={handlePublishPost}
            />
            <TipSheet
              open={tipTargetProfile !== null}
              creator={tipTargetProfile}
              extraCreditsDisplay={usage?.extraCreditsDisplay ?? '$0.00'}
              onOpenChange={(open) => {
                if (!open) setTipTargetProfile(null)
              }}
              onSendTip={handleTipProfile}
            />
            <SaveVaultSheet
              open={saveVaultOpen}
              session={session}
              onOpenChange={setSaveVaultOpen}
              onSaveItem={handleSaveVaultItem}
            />
            <SettingsDialog
              open={settingsOpen}
              session={session}
              usage={usage}
              blockedHandles={blockedHandles}
              staticMode={staticMode}
              onOpenEditProfile={() => void handleOpenMyEditProfile()}
              onOpenBilling={() => openBilling('plans')}
              onOpenTerms={() => setTermsOpen(true)}
              onUnblockHandle={handleUnblockHandle}
              onGatewayChanged={handleGatewayChanged}
              onSignOut={handleSignOut}
              onOpenChange={setSettingsOpen}
            />
            <TermsSheet open={termsOpen} onOpenChange={setTermsOpen} />
            <ModerationMenuSheet
              target={moderationTarget}
              myHandle={session?.handle ?? null}
              blockedHandles={blockedHandles}
              onClose={() => setModerationTarget(null)}
              onCopyLink={handleCopyModerationLink}
              onSubmitReport={handleSubmitReport}
              onBlockHandle={handleBlockHandle}
              onUnblockHandle={handleUnblockHandle}
            />
            <EditProfileSheet
              open={editProfileOpen}
              profile={editingProfile}
              onOpenChange={setEditProfileOpen}
              onSave={handleSaveProfile}
            />
            <BillingSheet
              open={billingOpen}
              initialTab={billingTab}
              plans={plans}
              creditPacks={creditPacks}
              currentPlanId={usage?.planId ?? session?.planId ?? null}
              isSubscribed={isSubscribed}
              extraCreditsDisplay={usage?.extraCreditsDisplay ?? '$0.00'}
              billingEnabled={Boolean(authConfig?.billingEnabled)}
              localBillingEnabled={Boolean(authConfig?.localBillingEnabled)}
              portalEnabled={Boolean(authConfig?.portalEnabled)}
              onOpenChange={setBillingOpen}
              onStartCheckout={handleStartStripeCheckout}
              onActivateLocalBilling={handleActivateLocalBilling}
              onOpenBillingPortal={handleOpenStripePortal}
            />
          </>
        }
      >
        {activeTab === 'feed' && (
          <FeedTab
            feedTab={feedTab}
            onFeedTabChange={setFeedTab}
            posts={posts}
            loading={feedLoading}
            justSavedBanner={justSavedPost}
            onOpenPost={pushPost}
            onOpenProfile={pushProfile}
            onLike={handleLikePost}
            onShare={handleSharePost}
            onOpenPostMenu={(post) => setModerationTarget({ kind: 'post', post })}
            onSubscribeCreator={handleSubscribeCreator}
          />
        )}

        {activeTab === 'chat' && (
          <ChatTab
            session={session}
            isSubscribed={isSubscribed}
            contacts={contacts}
            conversations={conversations}
            decryptedByMessageId={decryptedByMessageId}
            selectedPeerHandle={selectedChatPeer}
            onSelectPeer={setSelectedChatPeer}
            loading={chatLoading}
            onSendMessage={handleSendEncryptedMessage}
            onStartChatByHandle={handleMessageUser}
            onOpenProfile={pushProfile}
            onNeedSubscribe={() => openBilling('plans')}
          />
        )}

        {activeTab === 'vault' && (
          <VaultTab
            session={session}
            usage={usage}
            items={vaultItems}
            loading={vaultLoading}
            justSavedLabel={vaultSavedLabel}
            onOpenSaveSheet={() => setSaveVaultOpen(true)}
            onOpenBilling={openBilling}
            onToggleAutoExtraUsage={handleToggleAutoExtraUsage}
          />
        )}

        {activeTab === 'profile' && session && (
          <ProfileView
            handle={session.handle}
            refreshKey={profileRefreshKey}
            embedded
            session={session}
            usage={usage}
            onOpenPost={pushPost}
            onOpenProfile={pushProfile}
            onMessageUser={(handle) => void handleMessageUser(handle)}
            onOpenEditProfile={(prof) => {
              setEditingProfile(prof)
              setEditProfileOpen(true)
            }}
            onToggleMySubscriptions={handleToggleMySubscriptions}
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenBilling={openBilling}
            onUsageUpdated={setUsage}
            onShowToast={showToast}
            onLike={handleLikePost}
            onShare={handleSharePost}
            onOpenPostMenu={(post) => setModerationTarget({ kind: 'post', post })}
          />
        )}
      </AppShell>
    </>
  )
}

export default App
