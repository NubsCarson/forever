import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { AppShell } from './components/AppShell'
import { AuthGateScreen } from './components/AuthGateScreen'
import { BillingSheet } from './components/BillingSheet'
import { ChatTab } from './components/ChatTab'
import { ComposeSheet } from './components/ComposeSheet'
import { CreatePoolSheet } from './components/CreatePoolSheet'
import { EditProfileSheet } from './components/EditProfileSheet'
import { FeedTab, type FeedViewTab } from './components/FeedTab'
import { ForeverBrandMark } from './components/Icons'
import { formatCentsUsd } from './components/PostCard'
import { PostThreadView } from './components/PostThreadView'
import { ProfileView } from './components/ProfileView'
import { SaveVaultSheet } from './components/SaveVaultSheet'
import { SettingsDialog } from './components/SettingsDialog'
import { VaultTab } from './components/VaultTab'
import {
  activateLocalPlan,
  ApiError,
  boostFeedPost,
  createFeedPost,
  createPool,
  createSession,
  createStripeCheckout,
  createVaultItem,
  fetchAuthConfig,
  fetchBillingPlans,
  fetchChatMessages,
  fetchChatOverview,
  fetchFeed,
  fetchPools,
  fetchProfile,
  fetchSession,
  fetchVault,
  logoutSession,
  pledgePool,
  purchaseLocalCredits,
  refundPool,
  registerDeviceChatKey,
  sendEncryptedDm,
  signInWithPrivy,
  toggleFeedLike,
  updateExtraUsagePreference,
  updateMyProfile,
  withdrawPool,
} from './lib/api'
import {
  decryptMessageOnDevice,
  encryptMessageForPeer,
  fileToBase64,
  getOrCreateDeviceKeypair,
} from './lib/crypto'
import { registerNativeBackHandler, tapHaptic } from './lib/native'
import { useColorScheme } from './lib/theme'
import type {
  AuthConfigResponse,
  AuthSessionView,
  BillingUsageResponse,
  BoostAmountCents,
  ChatContact,
  ChatConversationSummary,
  ChatMessageRecord,
  CreatePoolInput,
  CreditPackId,
  CrowdfundPool,
  DecryptedChatMessage,
  ExtraCreditPack,
  FeedPostView,
  FeedTag,
  PlanId,
  ProfileUpdateRequest,
  SubscriptionPlan,
  TabId,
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

  const [pools, setPools] = useState<CrowdfundPool[]>([])
  const [poolsLoading, setPoolsLoading] = useState(true)
  const [createPoolOpen, setCreatePoolOpen] = useState(false)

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
    if (createPoolOpen) {
      setCreatePoolOpen(false)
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
    },
    [decryptRecords],
  )

  const refreshFeed = useCallback(async () => {
    try {
      const feedRes = await fetchFeed()
      setPosts(feedRes.items)
    } finally {
      setFeedLoading(false)
    }
  }, [])

  const refreshPools = useCallback(async () => {
    try {
      const res = await fetchPools()
      setPools(res.pools)
    } catch {
      // keep existing pools on transient error
    } finally {
      setPoolsLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    const boot = async () => {
      const [configResult, sessionResult, plansResult, feedResult, poolsResult] =
        await Promise.allSettled([
          fetchAuthConfig(),
          fetchSession(),
          fetchBillingPlans(),
          fetchFeed(),
          fetchPools(),
        ])

      if (!active) return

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

      if (poolsResult.status === 'fulfilled') {
        setPools(poolsResult.value.pools)
      }
      setPoolsLoading(false)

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
        if (linkedPost) {
          setNavStack([{ kind: 'post', postId: linkedPost }])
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
    await Promise.all([refreshFeed(), refreshPools(), loadAuthenticatedData(created.session)])
  }

  const handleLocalSignIn = async (params: { handle: string; displayName: string }) => {
    const deviceKey = await getOrCreateDeviceKeypair()
    const created = await createSession({
      handle: params.handle,
      displayName: params.displayName,
      dmPublicKeyHex: deviceKey.publicKeyHex,
    })
    await completeSignIn(created)
  }

  const handlePrivySignIn = async (params: {
    token: string
    handle?: string
    displayName?: string
  }) => {
    const deviceKey = await getOrCreateDeviceKeypair()
    const created = await signInWithPrivy({
      token: params.token,
      handle: params.handle,
      displayName: params.displayName,
      dmPublicKeyHex: deviceKey.publicKeyHex,
    })
    await completeSignIn(created)
  }

  const handleSignOut = async () => {
    await logoutSession()
    setSession(null)
    setUsage(null)
    setEditingProfile(null)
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
    setCreatePoolOpen(false)
    setBillingOpen(false)
    announce('Signed out')
  }

  const handlePublishPost = async (params: { body: string; mediaFile?: File | null }) => {
    try {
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

  const handleBoostPost = useCallback(
    async (postId: string, amountCents: BoostAmountCents) => {
      try {
        const res = await boostFeedPost(postId, amountCents)
        tapHaptic('medium')
        setPosts((prev) =>
          prev.map((post) =>
            post.id === res.postId
              ? { ...post, boostsCount: res.boostsCount, boostedCents: res.boostedCents }
              : post,
          ),
        )
        setUsage(res.usage)
        showToast(`Boosted ${formatCentsUsd(res.amountCents)}`)
        announce(`Boosted post with ${formatCentsUsd(res.amountCents)}`)
      } catch (err) {
        if (err instanceof ApiError && err.status === 402) {
          openBilling('credits')
          showToast('Add Extra Credits to boost')
        } else {
          showToast(err instanceof Error ? err.message : 'Unable to boost post right now.')
        }
        throw err
      }
    },
    [announce, openBilling, showToast],
  )

  const handleSharePost = useCallback(
    (post: FeedPostView) => {
      const shareUrl = `${window.location.origin}/?post=${encodeURIComponent(post.id)}`
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        void navigator.clipboard.writeText(shareUrl).catch(() => {})
      }
      showToast('Link copied')
      announce('Post link copied')
    },
    [announce, showToast],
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
    setProfileRefreshKey((k) => k + 1)
    void Promise.all([refreshFeed(), refreshPools()])
    showToast('Profile updated')
    announce('Profile updated')
  }

  const upsertPool = useCallback((updatedPool: CrowdfundPool) => {
    setPools((prev) => {
      const idx = prev.findIndex((p) => p.id === updatedPool.id)
      if (idx === -1) return [updatedPool, ...prev]
      const next = [...prev]
      next[idx] = updatedPool
      return next
    })
  }, [])

  const handleCreatePool = async (input: CreatePoolInput) => {
    const res = await createPool(input)
    tapHaptic('medium')
    setPools((prev) => [res.pool, ...prev])
    showToast('Pool created')
    announce(`Pool ${res.pool.title} created`)
  }

  const handlePledgePool = async (poolId: string, amountCents: number) => {
    try {
      const res = await pledgePool(poolId, amountCents)
      tapHaptic('medium')
      upsertPool(res.pool)
      setUsage(res.usage)
      if (res.graduated) {
        showToast('Pool 100% funded!')
      } else if (res.cappedToRemaining) {
        showToast(`Pledged ${formatCentsUsd(res.chargedCents)} (goal reached)`)
      } else {
        showToast(`Pledged ${formatCentsUsd(res.chargedCents)}`)
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        openBilling('credits')
        showToast('Add Extra Credits to pledge')
      } else {
        showToast(err instanceof Error ? err.message : 'Unable to pledge right now.')
      }
    }
  }

  const handleWithdrawPool = async (poolId: string) => {
    try {
      const res = await withdrawPool(poolId)
      upsertPool(res.pool)
      setUsage(res.usage)
      showToast(`Refunded ${formatCentsUsd(res.refundedCents)} to Extra Credits`)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to withdraw pledge right now.')
    }
  }

  const handleRefundPool = async (poolId: string) => {
    try {
      const res = await refundPool(poolId)
      upsertPool(res.pool)
      setUsage(res.usage)
      showToast(`Refunded ${formatCentsUsd(res.refundedCents)} to Extra Credits`)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to claim refund right now.')
    }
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
      setVaultSavedLabel(`${res.item.title} saved to Vault`)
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
    window.location.assign(res.url)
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
        onBoost={handleBoostPost}
        onShare={handleSharePost}
        onCommentCreated={handleCommentCreated}
        onNeedSubscribe={(tab) => openBilling(tab)}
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
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenBilling={openBilling}
        onUsageUpdated={setUsage}
        onShowToast={showToast}
        onLike={handleLikePost}
        onBoost={handleBoostPost}
        onShare={handleSharePost}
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
          activeTab === 'feed' && feedTab !== 'pools' ? (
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
              onOpenChange={setComposeOpen}
              onNeedSubscribe={() => openBilling('plans')}
              onPublish={handlePublishPost}
            />
            <CreatePoolSheet
              open={createPoolOpen}
              onOpenChange={setCreatePoolOpen}
              onCreatePool={handleCreatePool}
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
              onOpenEditProfile={() => void handleOpenMyEditProfile()}
              onOpenBilling={() => openBilling('plans')}
              onSignOut={handleSignOut}
              onOpenChange={setSettingsOpen}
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
              extraCreditsDisplay={usage?.extraCreditsDisplay ?? '$0.00'}
              billingEnabled={Boolean(authConfig?.billingEnabled)}
              localBillingEnabled={Boolean(authConfig?.localBillingEnabled)}
              onOpenChange={setBillingOpen}
              onStartCheckout={handleStartStripeCheckout}
              onActivateLocalBilling={handleActivateLocalBilling}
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
            pools={pools}
            poolsLoading={poolsLoading}
            justSavedBanner={justSavedPost}
            onOpenPost={pushPost}
            onOpenProfile={pushProfile}
            onLike={handleLikePost}
            onBoost={handleBoostPost}
            onShare={handleSharePost}
            onOpenCreatePool={() => setCreatePoolOpen(true)}
            onPledgePool={handlePledgePool}
            onWithdrawPool={handleWithdrawPool}
            onRefundPool={handleRefundPool}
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
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenBilling={openBilling}
            onUsageUpdated={setUsage}
            onShowToast={showToast}
            onLike={handleLikePost}
            onBoost={handleBoostPost}
            onShare={handleSharePost}
          />
        )}
      </AppShell>
    </>
  )
}

export default App
