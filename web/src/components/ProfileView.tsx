import { useEffect, useState } from 'react'
import {
  Calendar,
  ChevronLeft,
  Link2,
  Lock,
  MapPin,
  MessageCircle,
  Settings,
} from 'lucide-react'
import {
  claimMyEarnings,
  fetchMyEarnings,
  fetchProfile,
  toggleFollowProfile,
} from '@/lib/api'
import type {
  AuthSessionView,
  BillingUsageResponse,
  BoostAmountCents,
  CreatorEarningsResponse,
  FeedPost,
  ProfileDetailResponse,
  UserProfile,
} from '@/lib/types'
import { formatCentsUsd, PostCard } from './PostCard'
import { UserAvatar } from './UserAvatar'

type ProfileTab = 'posts' | 'media' | 'likes'

interface ProfileViewProps {
  handle: string
  refreshKey?: number
  embedded?: boolean
  session: AuthSessionView | null
  usage?: BillingUsageResponse | null
  onBack?: () => void
  onOpenPost: (postId: string) => void
  onOpenProfile: (handle: string) => void
  onMessageUser: (handle: string) => void
  onOpenEditProfile: (profile: UserProfile) => void
  onOpenSettings: () => void
  onOpenApplePay?: (tab?: 'plans' | 'credits') => void
  onUsageUpdated?: (usage: BillingUsageResponse) => void
  onShowToast?: (message: string) => void
  onLike: (postId: string) => Promise<void>
  onBoost?: (postId: string, amountCents: BoostAmountCents) => Promise<void>
  onShare: (post: FeedPost) => void
  onNeedAuth: () => void
}

function formatJoinedDate(iso: string): string {
  const date = new Date(iso)
  return date.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
}

function displayWebsite(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
}

export function ProfileView({
  handle,
  refreshKey = 0,
  embedded = false,
  session,
  usage = null,
  onBack,
  onOpenPost,
  onOpenProfile,
  onMessageUser,
  onOpenEditProfile,
  onOpenSettings,
  onOpenApplePay,
  onUsageUpdated,
  onShowToast,
  onLike,
  onBoost,
  onShare,
  onNeedAuth,
}: ProfileViewProps) {
  const [detail, setDetail] = useState<ProfileDetailResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<ProfileTab>('posts')
  const [followBusy, setFollowBusy] = useState(false)
  const [playingPostId, setPlayingPostId] = useState<string | null>(null)
  const [earnings, setEarnings] = useState<CreatorEarningsResponse | null>(null)
  const [claimingEarnings, setClaimingEarnings] = useState(false)

  useEffect(() => {
    setActiveTab('posts')
  }, [handle])

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    setPlayingPostId(null)
    void fetchProfile(handle)
      .then((res) => {
        if (!active) return
        setDetail(res)
        if (!res.profile.isOwnProfile) {
          setActiveTab((prev) => (prev === 'likes' ? 'posts' : prev))
        }
      })
      .catch((err) => {
        if (!active) return
        setError(err instanceof Error ? err.message : 'Unable to load profile.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [handle, refreshKey, session?.handle])

  const isOwnProfile = Boolean(detail?.profile.isOwnProfile)

  useEffect(() => {
    if (!session || !isOwnProfile) {
      setEarnings(null)
      return
    }
    let active = true
    void fetchMyEarnings()
      .then((summary) => {
        if (active) setEarnings(summary)
      })
      .catch(() => {
        // leave earnings empty if unavailable
      })
    return () => {
      active = false
    }
  }, [session, isOwnProfile, refreshKey])

  const handleClaimEarnings = async () => {
    if (!earnings || earnings.claimableCents <= 0 || claimingEarnings) return
    setClaimingEarnings(true)
    try {
      const res = await claimMyEarnings()
      setEarnings(res.earnings)
      onUsageUpdated?.(res.usage)
      onShowToast?.(`Claimed ${formatCentsUsd(res.claimedCents)} to Extra Usage`)
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : 'Unable to claim earnings right now.')
    } finally {
      setClaimingEarnings(false)
    }
  }

  const handleToggleFollow = async () => {
    if (!detail) return
    if (!session) {
      onNeedAuth()
      return
    }
    setFollowBusy(true)
    try {
      const res = await toggleFollowProfile(detail.profile.handle)
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              profile: {
                ...prev.profile,
                isFollowing: res.isFollowing,
                followersCount: res.followersCount,
                followingCount: res.followingCount,
              },
            }
          : prev,
      )
    } finally {
      setFollowBusy(false)
    }
  }

  const handleLikeInProfile = async (postId: string) => {
    await onLike(postId)
    setDetail((prev) => {
      if (!prev) return prev
      const patchList = (list: FeedPost[]) =>
        list.map((p) => {
          if (p.id !== postId) return p
          const nextLiked = !p.likedByMe
          return {
            ...p,
            likedByMe: nextLiked,
            likesCount: Math.max(0, p.likesCount + (nextLiked ? 1 : -1)),
          }
        })
      return {
        ...prev,
        posts: patchList(prev.posts),
        mediaPosts: patchList(prev.mediaPosts),
        likedPosts: patchList(prev.likedPosts),
      }
    })
  }

  const handleBoostInProfile = async (postId: string, amountCents: BoostAmountCents) => {
    if (!onBoost) return
    await onBoost(postId, amountCents)
    setDetail((prev) => {
      if (!prev) return prev
      const patchList = (list: FeedPost[]) =>
        list.map((p) =>
          p.id === postId
            ? {
                ...p,
                boostsCount: p.boostsCount + 1,
                boostedCents: p.boostedCents + amountCents,
              }
            : p,
        )
      return {
        ...prev,
        posts: patchList(prev.posts),
        mediaPosts: patchList(prev.mediaPosts),
        likedPosts: patchList(prev.likedPosts),
      }
    })
  }

  const profile = detail?.profile ?? null
  const effectiveTab: ProfileTab =
    !profile?.isOwnProfile && activeTab === 'likes' ? 'posts' : activeTab
  const activePosts =
    effectiveTab === 'posts'
      ? detail?.posts ?? []
      : effectiveTab === 'media'
        ? detail?.mediaPosts ?? []
        : detail?.likedPosts ?? []

  const profileTabs: readonly { id: ProfileTab; label: string; isPrivate?: boolean }[] =
    profile?.isOwnProfile
      ? [
          { id: 'posts', label: 'Posts' },
          { id: 'media', label: 'Media' },
          { id: 'likes', label: 'Likes', isPrivate: true },
        ]
      : [
          { id: 'posts', label: 'Posts' },
          { id: 'media', label: 'Media' },
        ]

  return (
    <section
      aria-label={`Profile ${profile?.handle ?? handle}`}
      data-profile-fullscreen={embedded ? undefined : 'true'}
      className={
        embedded
          ? 'mx-auto flex w-full max-w-2xl flex-col bg-black pb-24 text-[#f5f5f7] @[44rem]:border-x @[44rem]:border-white/10'
          : 'absolute inset-0 z-40 flex flex-col bg-black text-[#f5f5f7]'
      }
    >
      {/* Slim native iOS header (only when pushed as a full-screen overlay) */}
      {!embedded && (
        <header
          className="shrink-0 border-b border-white/10 bg-black/90 backdrop-blur-xl"
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
        >
          <div className="flex h-12 items-center justify-between gap-2 px-2">
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={onBack}
                aria-label="Back"
                className="inline-flex size-10 shrink-0 items-center justify-center rounded-full text-[#2997ff] transition-colors hover:bg-white/[0.06]"
              >
                <ChevronLeft className="size-5 stroke-[2.2]" aria-hidden="true" />
              </button>
              <h2 className="truncate text-[15px] font-semibold tracking-tight text-white">
                {profile?.handle ?? (handle.startsWith('@') ? handle : `@${handle}`)}
              </h2>
            </div>

            {profile?.isOwnProfile && (
              <button
                type="button"
                onClick={onOpenSettings}
                aria-label="Open Settings"
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/[0.08] hover:text-white"
              >
                <Settings className="size-[18px]" aria-hidden="true" />
              </button>
            )}
          </div>
        </header>
      )}

      <div className={embedded ? 'flex flex-col' : 'forever-scroller min-h-0 flex-1 overflow-y-auto pb-8'}>
        {loading && !profile ? (
          <div className="space-y-4">
            <div className="relative z-0 h-24 w-full animate-pulse bg-[#121214]" />
            <div className="px-4">
              <div className="relative z-10 -mt-8 size-16 animate-pulse rounded-full border-[3px] border-black bg-[#1c1c20]" />
              <div className="mt-3 h-5 w-36 animate-pulse rounded bg-[#121214]" />
              <div className="mt-2 h-4 w-full animate-pulse rounded bg-[#121214]" />
            </div>
          </div>
        ) : !profile ? (
          <div className="px-6 py-14 text-center">
            <p className="text-[15px] font-semibold">Profile not found</p>
            <p className="mt-1 text-[13px] text-[#8e8e98]">{error || 'This handle does not exist yet.'}</p>
          </div>
        ) : (
          <>
            {/* Compact monochrome textured banner (z-0 so overlapping avatar renders cleanly above it) */}
            <div
              className="profile-banner-texture relative z-0 h-24 w-full border-b border-white/[0.07]"
              style={
                embedded
                  ? { paddingTop: 'env(safe-area-inset-top, 0px)' }
                  : undefined
              }
            >
              {embedded && profile.isOwnProfile && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  aria-label="Open Settings"
                  className="absolute top-3 right-3 z-10 inline-flex size-9 items-center justify-center rounded-full border border-white/14 bg-black/70 text-white/85 backdrop-blur-md transition-colors hover:border-white/30 hover:text-white"
                >
                  <Settings className="size-[17px]" aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="px-4 pb-3.5">
              {/* Overlapping 64px circular avatar (z-10, zero top clipping) + right-aligned actions */}
              <div className="flex items-start justify-between gap-2">
                <div className="relative z-10 -mt-8 size-16 shrink-0 rounded-full border-[3px] border-black bg-black ring-1 ring-white/14">
                  <UserAvatar
                    src={profile.avatarUrl}
                    name={profile.displayName}
                    size="xl"
                    className="size-full border-0"
                  />
                </div>

                <div className="flex items-center gap-2 pt-2.5">
                  {profile.isOwnProfile ? (
                    <>
                      {onOpenApplePay && (
                        <button
                          type="button"
                          onClick={() => onOpenApplePay(usage?.isSubscribed ? 'credits' : 'plans')}
                          className="inline-flex min-h-[34px] items-center rounded-full border border-white/14 bg-[#0b0b0c] px-3 text-[12px] font-medium text-[#d4d4d8] tabular-nums transition-colors hover:border-white/30 hover:text-white"
                        >
                          {usage?.isSubscribed ? `${usage.usagePercent}% used` : 'Subscribe'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenEditProfile(profile)}
                        className="inline-flex min-h-[34px] items-center rounded-full border border-white/18 bg-[#121214] px-3.5 text-[13px] font-semibold text-white transition-colors hover:border-white/35"
                      >
                        Edit Profile
                      </button>
                      {!embedded && (
                        <button
                          type="button"
                          onClick={onOpenSettings}
                          className="inline-flex min-h-[34px] items-center rounded-full border border-white/14 bg-[#0b0b0c] px-3 text-[13px] font-medium text-white/85 transition-colors hover:border-white/30 hover:text-white"
                        >
                          Settings
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => onMessageUser(profile.handle)}
                        aria-label={`Message ${profile.displayName}`}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-white/18 bg-[#121214] px-3.5 text-[13px] font-semibold text-white transition-colors hover:border-white/35"
                      >
                        <MessageCircle className="size-3.5" aria-hidden="true" />
                        <span>Message</span>
                      </button>
                      <button
                        type="button"
                        disabled={followBusy}
                        onClick={() => void handleToggleFollow()}
                        className={`inline-flex min-h-[34px] items-center rounded-full px-4 text-[13px] font-semibold transition-colors disabled:opacity-50 ${
                          profile.isFollowing
                            ? 'border border-white/20 bg-transparent text-white hover:border-white/40'
                            : 'bg-white text-black hover:opacity-90'
                        }`}
                      >
                        {profile.isFollowing ? 'Following' : 'Follow'}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Display Name + @handle */}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <h1 className="text-[19px] leading-tight font-bold tracking-tight text-white">
                  {profile.displayName}
                </h1>
              </div>
              <p className="mt-0.5 text-[13px] text-[#8e8e98]">{profile.handle}</p>

              {/* Bio */}
              {profile.bio && (
                <p className="mt-2 whitespace-pre-wrap text-[14px] leading-[1.42] text-[#e5e5ea]">
                  {profile.bio}
                </p>
              )}

              {/* Location, Website, Joined */}
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[12px] text-[#8e8e98]">
                {profile.location && (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                    <span>{profile.location}</span>
                  </span>
                )}
                {profile.website && (
                  <a
                    href={profile.website}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[#2997ff] hover:underline"
                  >
                    <Link2 className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{displayWebsite(profile.website)}</span>
                  </a>
                )}
                <span className="inline-flex items-center gap-1">
                  <Calendar className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                  <span>Joined {formatJoinedDate(profile.joinedAt)}</span>
                </span>
              </div>

              {/* Posts / Followers / Following stats */}
              <div className="mt-3 flex items-center gap-4 text-[13px] tabular-nums">
                <span>
                  <strong className="font-semibold text-white">{profile.postsCount}</strong>{' '}
                  <span className="text-[#8e8e98]">Posts</span>
                </span>
                <span>
                  <strong className="font-semibold text-white">
                    {profile.followersCount.toLocaleString()}
                  </strong>{' '}
                  <span className="text-[#8e8e98]">Followers</span>
                </span>
                <span>
                  <strong className="font-semibold text-white">
                    {profile.followingCount.toLocaleString()}
                  </strong>{' '}
                  <span className="text-[#8e8e98]">Following</span>
                </span>
              </div>

              {/* Creator Earnings Card (own profile only) */}
              {profile.isOwnProfile && session && (
                <section
                  aria-label="Creator earnings"
                  className="mt-3.5 rounded-2xl border border-white/10 bg-[#0b0b0c] px-3.5 py-3"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium tracking-wider text-[#8e8e98] uppercase">
                        Earnings
                      </p>
                      <p className="mt-0.5 text-[20px] leading-tight font-bold tracking-tight text-white tabular-nums">
                        {formatCentsUsd(earnings?.claimableCents ?? 0)}
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={!earnings || earnings.claimableCents <= 0 || claimingEarnings}
                      onClick={() => void handleClaimEarnings()}
                      className="inline-flex min-h-[34px] shrink-0 items-center justify-center rounded-full bg-white px-4 text-[12.5px] font-semibold text-black transition-opacity hover:opacity-90 disabled:opacity-35"
                    >
                      {claimingEarnings ? 'Claiming...' : 'Claim'}
                    </button>
                  </div>

                  <div className="mt-2.5 flex items-center justify-between gap-3 border-t border-white/[0.08] pt-2 text-[11.5px] text-[#8e8e98]">
                    <span className="truncate">
                      Monthly pool est.{' '}
                      <strong className="font-semibold text-white tabular-nums">
                        {formatCentsUsd(earnings?.estimatedMonthlyPoolShareCents ?? 0)}
                      </strong>
                    </span>
                    <span className="shrink-0">
                      Boosts{' '}
                      <strong className="font-semibold text-white tabular-nums">
                        {formatCentsUsd(earnings?.directBoostsCents ?? 0)}
                      </strong>
                    </span>
                  </div>
                </section>
              )}
            </div>

            {/* Flush tab strip: 3 tabs (Posts | Media | Likes with Lock) on own profile, 2 tabs on others */}
            <div
              role="tablist"
              aria-label="Profile sections"
              className={`sticky top-0 z-10 grid w-full border-y border-white/10 bg-black/90 backdrop-blur-xl ${
                profile.isOwnProfile ? 'grid-cols-3' : 'grid-cols-2'
              }`}
            >
              {profileTabs.map((tab) => {
                const active = effectiveTab === tab.id
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setActiveTab(tab.id)
                      setPlayingPostId(null)
                    }}
                    className={`relative flex h-11 items-center justify-center gap-1.5 text-[13.5px] font-semibold transition-colors ${
                      active ? 'text-white' : 'text-[#8e8e98] hover:text-white/80'
                    }`}
                  >
                    <span>{tab.label}</span>
                    {tab.isPrivate && (
                      <Lock className="size-3 opacity-70" aria-hidden="true" />
                    )}
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute bottom-0 h-[2px] w-12 rounded-full bg-white"
                      />
                    )}
                  </button>
                )
              })}
            </div>

            {/* Posts list for selected tab */}
            {activePosts.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <p className="text-[14px] font-semibold text-white/85">
                  {effectiveTab === 'posts'
                    ? 'No posts yet'
                    : effectiveTab === 'media'
                      ? 'No media posts yet'
                      : 'No liked posts yet'}
                </p>
                {effectiveTab === 'likes' && (
                  <p className="mt-1 text-[12px] text-[#8e8e98]">
                    Your likes are private and only visible to you.
                  </p>
                )}
              </div>
            ) : (
              <ul role="list" className="divide-y divide-white/[0.08]">
                {activePosts.map((post) => (
                  <li key={post.id}>
                    <PostCard
                      post={post}
                      isPlayingVideo={playingPostId === post.id}
                      onPlayVideo={(id) => setPlayingPostId(id)}
                      onOpenPost={onOpenPost}
                      onOpenProfile={onOpenProfile}
                      onLike={handleLikeInProfile}
                      onBoost={onBoost ? handleBoostInProfile : undefined}
                      onShare={onShare}
                    />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  )
}
