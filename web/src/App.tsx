import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { AppShell } from './components/AppShell'
import { ApplePaySheet } from './components/ApplePaySheet'
import { ChatTab } from './components/ChatTab'
import { ComposeSheet } from './components/ComposeSheet'
import { EditProfileSheet } from './components/EditProfileSheet'
import { FeedTab } from './components/FeedTab'
import { AppleLogoIcon, ForeverBrandMark } from './components/Icons'
import { OnboardingDialog } from './components/OnboardingDialog'
import { PostThreadView } from './components/PostThreadView'
import { ProfileView } from './components/ProfileView'
import { SaveVaultSheet } from './components/SaveVaultSheet'
import { SettingsDialog } from './components/SettingsDialog'
import { VaultTab } from './components/VaultTab'
import {
  ApiError,
  createFeedPost,
  createSession,
  createVaultItem,
  fetchBillingPlans,
  fetchChatMessages,
  fetchChatOverview,
  fetchFeed,
  fetchSession,
  fetchVault,
  logoutSession,
  registerDeviceChatKey,
  sendEncryptedDm,
  submitApplePay,
  submitCreditTopUp,
  toggleFeedLike,
  updateExtraUsagePreference,
  updateMyProfile,
} from './lib/api'
import {
  decryptMessageOnDevice,
  encryptMessageForPeer,
  getOrCreateDeviceKeypair,
} from './lib/crypto'
import { useColorScheme } from './lib/theme'
import type {
  AuthProvider,
  AuthSessionView,
  BillingUsageResponse,
  ChatContact,
  ChatConversationSummary,
  ChatMessageRecord,
  CreditPackId,
  DecryptedChatMessage,
  ExtraCreditPack,
  FeedPost,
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
  const [desktopMode, setDesktopMode] = useState<'phone' | 'full'>('phone')
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 900px)').matches : false,
  )

  const [navStack, setNavStack] = useState<NavOverlay[]>([])
  const [scrollToTopSignal, setScrollToTopSignal] = useState(0)
  const [profileRefreshKey, setProfileRefreshKey] = useState(0)
  const [editingProfile, setEditingProfile] = useState<UserProfile | null>(null)
  const [editProfileOpen, setEditProfileOpen] = useState(false)

  const [session, setSession] = useState<AuthSessionView | null>(null)
  const [usage, setUsage] = useState<BillingUsageResponse | null>(null)
  const [plans, setPlans] = useState<SubscriptionPlan[]>([])
  const [creditPacks, setCreditPacks] = useState<ExtraCreditPack[]>([])

  const [posts, setPosts] = useState<FeedPost[]>([])
  const [feedLoading, setFeedLoading] = useState(true)
  const [justSavedPost, setJustSavedPost] = useState(false)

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

  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const [applePayOpen, setApplePayOpen] = useState(false)
  const [applePayTab, setApplePayTab] = useState<'plans' | 'credits'>('plans')
  const [composeOpen, setComposeOpen] = useState(false)
  const [saveVaultOpen, setSaveVaultOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const [toastMessage, setToastMessage] = useState<string | null>(null)
  const toastTimerRef = useRef<number | null>(null)

  const inlineDialogs = isDesktopViewport && desktopMode === 'phone'
  const isSubscribed = Boolean(usage?.isSubscribed)
  const topOverlay = navStack.length > 0 ? navStack[navStack.length - 1] : null

  useEffect(() => {
    document.title = TAB_DOC_TITLES[activeTab]
  }, [activeTab])

  useEffect(() => {
    const mql = window.matchMedia('(min-width: 900px)')
    const onChange = (e: MediaQueryListEvent) => setIsDesktopViewport(e.matches)
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [])

  const announce = useCallback((text: string) => {
    setAnnouncement('')
    window.setTimeout(() => setAnnouncement(text), 40)
  }, [])

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current)
    }
    setToastMessage(msg)
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null)
      toastTimerRef.current = null
    }, 2200)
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
      if (tab === activeTab && navStack.length === 0) {
        setScrollToTopSignal((n) => n + 1)
        return
      }
      setNavStack([])
      setActiveTab(tab)
    },
    [activeTab, navStack.length],
  )

  const openApplePay = useCallback(
    (tab: 'plans' | 'credits' = 'plans') => {
      if (!session) {
        setOnboardingOpen(true)
        return
      }
      setApplePayTab(tab)
      setApplePayOpen(true)
    },
    [session],
  )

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
        // chat will stay empty if server unreachable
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

  useEffect(() => {
    let active = true
    const boot = async () => {
      const [sessionResult, plansResult, feedResult] = await Promise.allSettled([
        fetchSession(),
        fetchBillingPlans(),
        fetchFeed(),
      ])

      if (!active) return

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

      // Support shared ?post=<id> deep links cleanly
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search)
        const linkedPost = params.get('post')
        if (linkedPost) {
          setNavStack([{ kind: 'post', postId: linkedPost }])
        }
      }
    }
    void boot()
    return () => {
      active = false
    }
  }, [loadAuthenticatedData])

  const handleAuthenticate = async (params: {
    provider: AuthProvider
    handle: string
    displayName: string
  }) => {
    const deviceKey = await getOrCreateDeviceKeypair()
    const created = await createSession({
      provider: params.provider,
      handle: params.handle,
      displayName: params.displayName,
      dmPublicKeyHex: deviceKey.publicKeyHex,
    })
    setSession(created.session)
    setUsage(created.billing)
    setProfileRefreshKey((k) => k + 1)
    announce(`Signed in as ${created.session.handle}`)
    await Promise.all([refreshFeed(), loadAuthenticatedData(created.session)])
  }

  const handleSignOut = async () => {
    await logoutSession()
    setSession(null)
    setUsage(null)
    setContacts([])
    setConversations([])
    setDecryptedByMessageId({})
    setSelectedChatPeer(null)
    setVaultItems([])
    setNavStack([])
    announce('Signed out')
  }

  const handlePublishPost = async (params: { body: string; tag: FeedTag }) => {
    try {
      const res = await createFeedPost(params)
      setPosts((prev) => [res.post, ...prev])
      setUsage(res.usage)
      setJustSavedPost(true)
      window.setTimeout(() => setJustSavedPost(false), 3000)
      announce('Post saved permanently')
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        setComposeOpen(false)
        setApplePayTab(usage?.isSubscribed ? 'credits' : 'plans')
        setApplePayOpen(true)
      }
      throw err
    }
  }

  const handleLikePost = async (postId: string) => {
    // Instant optimistic update for zero-latency native feel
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

  const handleSharePost = useCallback(
    (post: FeedPost) => {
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
      announce('Reply saved permanently')
    },
    [announce],
  )

  const handleSaveProfile = async (input: ProfileUpdateRequest) => {
    const res = await updateMyProfile(input)
    setSession(res.session)
    setEditingProfile(res.profile)
    setProfileRefreshKey((k) => k + 1)
    void refreshFeed()
    showToast('Profile saved permanently')
    announce('Profile updated')
  }

  const handleMessageUser = useCallback(
    async (handle: string) => {
      if (!session) {
        setOnboardingOpen(true)
        return
      }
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
        showToast(`Could not open chat with ${normalized}`)
      }
    },
    [decryptRecords, session, showToast],
  )

  const handleSendEncryptedMessage = async (peer: ChatContact, plaintext: string) => {
    const envelope = await encryptMessageForPeer(peer.dmPublicKeyHex, plaintext)
    try {
      const res = await sendEncryptedDm({
        recipientHandle: peer.handle,
        envelope,
        autoReply: true,
      })
      setUsage(res.usage)

      const incoming: ChatMessageRecord[] = [res.message]
      if (res.reply) incoming.push(res.reply)

      setConversations((prev) => {
        const idx = prev.findIndex(
          (c) => c.peer.handle.toLowerCase() === peer.handle.toLowerCase(),
        )
        if (idx === -1) {
          return [
            {
              peer,
              messages: incoming,
              lastMessageAt: incoming[incoming.length - 1].sentAt,
            },
            ...prev,
          ]
        }
        const updated = [...prev]
        updated[idx] = {
          ...updated[idx],
          messages: [...updated[idx].messages, ...incoming],
          lastMessageAt: incoming[incoming.length - 1].sentAt,
        }
        return updated
      })

      await decryptRecords(incoming)
      announce(`Encrypted message sent to ${peer.handle}`)
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        setApplePayTab(usage?.isSubscribed ? 'credits' : 'plans')
        setApplePayOpen(true)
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
      setVaultItems((prev) => [res.item, ...prev])
      setUsage(res.usage)
      setVaultSavedLabel(`${res.item.title} saved to Vault`)
      window.setTimeout(() => setVaultSavedLabel(null), 3200)
      announce(`${res.item.title} saved in Vault`)
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        setSaveVaultOpen(false)
        setApplePayTab(usage?.isSubscribed ? 'credits' : 'plans')
        setApplePayOpen(true)
      }
      throw err
    }
  }

  const handleConfirmApplePay = async (planId: PlanId) => {
    if (!session) {
      setApplePayOpen(false)
      setOnboardingOpen(true)
      throw new Error('Please sign in first to choose a Forever plan.')
    }
    const token = `ap_tok_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
    const res = await submitApplePay({
      planId,
      applePayToken: token,
      cardLast4: '4242',
      biometricVerified: true,
    })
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
    announce(`${res.usage.planName} activated`)
  }

  const handleConfirmTopUp = async (packId: CreditPackId) => {
    if (!session) {
      setApplePayOpen(false)
      setOnboardingOpen(true)
      throw new Error('Please sign in first to add Extra Usage.')
    }
    const token = `ap_topup_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
    const res = await submitCreditTopUp({
      packId,
      applePayToken: token,
      cardLast4: '4242',
      biometricVerified: true,
    })
    setUsage(res.usage)
    announce(`${res.receipt.amountDisplay} added to Extra Usage`)
  }

  const handleToggleAutoExtraUsage = async (enabled: boolean) => {
    const res = await updateExtraUsagePreference(enabled)
    setUsage(res.usage)
    announce(enabled ? 'Auto-use extra credits enabled' : 'Auto-use extra credits disabled')
  }

  const unreadChats = session
    ? conversations.filter((c) => c.messages.length > 0).length
    : 0

  const hideChromeOnMobile = activeTab === 'chat' && selectedChatPeer !== null

  const usageCaption = usage
    ? usage.isSubscribed
      ? `${usage.usagePercent}% of monthly usage`
      : 'Subscribe to post permanently'
    : undefined

  const activeThreadInitialPost = useMemo(() => {
    if (topOverlay?.kind !== 'post') return null
    return posts.find((p) => p.id === topOverlay.postId) ?? null
  }, [posts, topOverlay])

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
        onCommentCreated={handleCommentCreated}
        onNeedAuth={() => setOnboardingOpen(true)}
        onNeedSubscribe={(tab) => openApplePay(tab)}
      />
    ) : topOverlay?.kind === 'profile' ? (
      <ProfileView
        handle={topOverlay.handle}
        refreshKey={profileRefreshKey}
        session={session}
        onBack={popNav}
        onOpenPost={pushPost}
        onOpenProfile={pushProfile}
        onMessageUser={(handle) => void handleMessageUser(handle)}
        onOpenEditProfile={(prof) => {
          setEditingProfile(prof)
          setEditProfileOpen(true)
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        onLike={handleLikePost}
        onShare={handleSharePost}
        onNeedAuth={() => setOnboardingOpen(true)}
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
        fullScreenView={fullScreenView}
        toastMessage={toastMessage}
        floatingAction={
          activeTab === 'feed' ? (
            <button
              type="button"
              onClick={() => {
                if (!session) setOnboardingOpen(true)
                else setComposeOpen(true)
              }}
              aria-label="New post"
              className="inline-flex size-12 items-center justify-center rounded-full bg-white text-black shadow-[0_10px_28px_-8px_rgb(0_0_0/0.75)] transition-transform hover:opacity-90 active:scale-95"
            >
              <Plus className="size-6 stroke-[2.2]" aria-hidden="true" />
            </button>
          ) : undefined
        }
        overlays={
          <>
            <OnboardingDialog
              open={onboardingOpen}
              inline={inlineDialogs}
              onOpenChange={setOnboardingOpen}
              onAuthenticate={handleAuthenticate}
            />
            <ComposeSheet
              open={composeOpen}
              inline={inlineDialogs}
              session={session}
              isSubscribed={isSubscribed}
              usageCaption={usageCaption}
              onOpenChange={setComposeOpen}
              onPublish={handlePublishPost}
              onNeedAuth={() => setOnboardingOpen(true)}
            />
            <EditProfileSheet
              open={editProfileOpen}
              inline={inlineDialogs}
              profile={editingProfile}
              onOpenChange={setEditProfileOpen}
              onSave={handleSaveProfile}
            />
            <SaveVaultSheet
              open={saveVaultOpen}
              inline={inlineDialogs}
              session={session}
              onOpenChange={setSaveVaultOpen}
              onSaveItem={handleSaveVaultItem}
              onNeedAuth={() => setOnboardingOpen(true)}
            />
            <ApplePaySheet
              open={applePayOpen}
              inline={inlineDialogs}
              initialTab={applePayTab}
              plans={plans}
              creditPacks={creditPacks}
              currentPlanId={usage?.planId ?? session?.planId ?? null}
              extraCreditsDisplay={usage?.extraCreditsDisplay ?? '$0.00'}
              onOpenChange={setApplePayOpen}
              onConfirmPlan={handleConfirmApplePay}
              onConfirmTopUp={handleConfirmTopUp}
            />
            <SettingsDialog
              open={settingsOpen}
              inline={inlineDialogs}
              session={session}
              onSignOut={handleSignOut}
              onOpenOnboarding={() => setOnboardingOpen(true)}
              onOpenChange={setSettingsOpen}
            />
          </>
        }
      >
        {activeTab === 'feed' && (
          <FeedTab
            posts={posts}
            loading={feedLoading}
            justSavedBanner={justSavedPost}
            onOpenPost={pushPost}
            onOpenProfile={pushProfile}
            onLike={handleLikePost}
            onShare={handleSharePost}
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
            onNeedAuth={() => setOnboardingOpen(true)}
            onNeedSubscribe={() => openApplePay('plans')}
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
            onOpenApplePay={openApplePay}
            onToggleAutoExtraUsage={handleToggleAutoExtraUsage}
            onNeedAuth={() => setOnboardingOpen(true)}
          />
        )}

        {activeTab === 'profile' &&
          (session ? (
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
              onOpenApplePay={openApplePay}
              onLike={handleLikePost}
              onShare={handleSharePost}
              onNeedAuth={() => setOnboardingOpen(true)}
            />
          ) : (
            <div className="mx-auto flex h-full w-full max-w-sm flex-col items-center justify-center px-6 pb-24 text-center">
              <ForeverBrandMark className="size-11" />
              <h2 className="mt-4 text-[20px] font-bold tracking-tight text-white">
                Your permanent profile
              </h2>
              <p className="mt-1.5 text-[14px] leading-relaxed text-[#8e8e98]">
                Claim your on-chain @handle to post, send encrypted messages, and keep files in Vault.
              </p>
              <button
                type="button"
                onClick={() => setOnboardingOpen(true)}
                className="mt-5 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full bg-white px-5 text-[14px] font-semibold text-black transition-opacity hover:opacity-90"
              >
                <AppleLogoIcon className="size-4" />
                <span>Sign in to Continue</span>
              </button>
            </div>
          ))}
      </AppShell>
    </>
  )
}

export default App
