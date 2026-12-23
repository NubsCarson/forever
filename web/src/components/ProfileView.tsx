import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  Calendar,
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
  FeedPostView,
  ProfileDetailResponse,
  UserProfile,
} from '@/lib/types'
import { formatCentsUsd, getPostMediaSources, PostCard } from './PostCard'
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
  onOpenBilling?: (tab?: 'plans' | 'credits') => void
  onUsageUpdated?: (usage: BillingUsageResponse) => void
  onShowToast?: (message: string) => void
  onLike: (postId: string) => Promise<void>
  onBoost?: (postId: string, amountCents: BoostAmountCents) => Promise<void>
  onShare: (post: FeedPostView) => void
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
  onOpenBilling,
  onUsageUpdated,
  onShowToast,
  onLike,
  onBoost,
  onShare,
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
      onShowToast?.(`Claimed ${formatCentsUsd(res.claimedCents)} to Extra Credits`)
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : 'Unable to claim earnings right now.')
    } finally {
      setClaimingEarnings(false)
    }
  }

  const handleToggleFollow = async () => {
    if (!detail || !session) return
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
      const patchList = (list: FeedPostView[]) =>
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
      const patchList = (list: FeedPostView[]) =>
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

  const combinedMediaPosts = (() => {
    if (!detail) return []
    if (detail.mediaPosts.length > 0) return detail.mediaPosts
    return detail.posts.filter((p) => {
      const { videoSrc, photoSrc } = getPostMediaSources(p)
      return Boolean(videoSrc || photoSrc)
    })
  })()

  const activePosts =
    effectiveTab === 'posts'
      ? detail?.posts ?? []
      : effectiveTab === 'media'
        ? combinedMediaPosts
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
          ? 'mx-auto flex w-full max-w-[600px] flex-col bg-black pb-6 text-[#e7e9ea] @[44rem]:border-x @[44rem]:border-[#2f3336]'
          : 'absolute inset-0 z-40 flex flex-col bg-black text-[#e7e9ea]'
      }
    >
      {!embedded && (
        <header
          className="shrink-0 border-b border-[#2f3336] bg-black"
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
        >
          <div className="mx-auto flex h-[52px] w-full max-w-[600px] items-center justify-between gap-2 px-2">
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={onBack}
                aria-label="Back"
                className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-[#e7e9ea] transition-colors hover:bg-[#16181c]"
              >
                <ArrowLeft className="size-5" aria-hidden="true" />
              </button>
              <h2 className="truncate text-[16px] font-bold tracking-tight text-[#e7e9ea]">
                {profile?.displayName ?? (handle.startsWith('@') ? handle : `@${handle}`)}
              </h2>
            </div>

            {profile?.isOwnProfile && (
              <button
                type="button"
                onClick={onOpenSettings}
                aria-label="Open Settings"
                className="inline-flex size-10 shrink-0 items-center justify-center rounded-full text-[#e7e9ea] transition-colors hover:bg-[#16181c]"
              >
                <Settings className="size-[18px]" aria-hidden="true" />
              </button>
            )}
          </div>
        </header>
      )}

      <div
        className={
          embedded
            ? 'flex flex-col'
            : 'forever-scroller min-h-0 flex-1 overflow-y-auto pb-8'
        }
      >
        <div className={embedded ? 'w-full' : 'mx-auto w-full max-w-[600px]'}>
          {loading && !profile ? (
            <div className="space-y-4">
              <div className="relative z-0 h-24 w-full animate-pulse bg-[#16181c]" />
              <div className="px-4">
                <div className="relative z-10 -mt-8 size-16 animate-pulse rounded-full border-[3px] border-black bg-[#16181c]" />
                <div className="mt-3 h-5 w-36 animate-pulse rounded bg-[#16181c]" />
                <div className="mt-2 h-4 w-full animate-pulse rounded bg-[#16181c]" />
              </div>
            </div>
          ) : !profile ? (
            <div className="px-6 py-16 text-center">
              <p className="text-[16px] font-bold text-[#e7e9ea]">Profile not found</p>
              <p className="mt-1 text-[14px] text-[#71767b]">
                {error || 'This handle does not exist yet.'}
              </p>
            </div>
          ) : (
            <>
              {/* Clean monochrome header banner */}
              <div
                className="profile-banner-texture relative z-0 h-24 w-full border-b border-[#2f3336]"
                style={
                  embedded
                    ? { height: 'calc(6rem + env(safe-area-inset-top, 0px))' }
                    : undefined
                }
              >
                {embedded && profile.isOwnProfile && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    aria-label="Open Settings"
                    style={{ top: 'calc(0.75rem + env(safe-area-inset-top, 0px))' }}
                    className="absolute right-3 z-10 inline-flex size-9 items-center justify-center rounded-full border border-[#2f3336] bg-black/80 text-[#e7e9ea] transition-colors hover:bg-[#16181c]"
                  >
                    <Settings className="size-[18px]" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div className="px-4 pb-3.5">
                {/* Overlapping avatar + right-aligned actions (zero clipping at 360px) */}
                <div className="flex items-start justify-between gap-2">
                  <div className="relative z-10 -mt-8 size-16 shrink-0 rounded-full border-[3px] border-black bg-black">
                    <UserAvatar
                      src={profile.avatarUrl}
                      name={profile.displayName}
                      size="xl"
                      className="size-full border-0"
                    />
                  </div>

                  <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 pt-2.5">
                    {profile.isOwnProfile ? (
                      <>
                        {onOpenBilling && (
                          <button
                            type="button"
                            onClick={() => onOpenBilling(usage?.isSubscribed ? 'credits' : 'plans')}
                            className="inline-flex min-h-[34px] items-center rounded-full border border-[#2f3336] bg-[#16181c] px-3 text-[12.5px] font-semibold text-[#e7e9ea] tabular-nums transition-colors hover:border-[#71767b]"
                          >
                            {usage?.isSubscribed ? `${usage.usagePercent}% used` : 'Subscribe'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenEditProfile(profile)}
                          className="inline-flex min-h-[34px] items-center rounded-full border border-[#2f3336] bg-black px-3.5 text-[13px] font-bold text-[#e7e9ea] transition-colors hover:bg-[#16181c]"
                        >
                          Edit profile
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onMessageUser(profile.handle)}
                          aria-label={`Message ${profile.displayName}`}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-[#2f3336] bg-black px-3.5 text-[13px] font-bold text-[#e7e9ea] transition-colors hover:bg-[#16181c]"
                        >
                          <MessageCircle className="size-3.5" aria-hidden="true" />
                          <span>Message</span>
                        </button>
                        <button
                          type="button"
                          disabled={followBusy}
                          onClick={() => void handleToggleFollow()}
                          className={`inline-flex min-h-[34px] items-center rounded-full px-4 text-[13px] font-bold transition-colors disabled:opacity-50 ${
                            profile.isFollowing
                              ? 'border border-[#2f3336] bg-black text-[#e7e9ea] hover:border-[#71767b]'
                              : 'bg-[#eff3f4] text-black hover:bg-white'
                          }`}
                        >
                          {profile.isFollowing ? 'Following' : 'Follow'}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Display Name + @handle */}
                <h1 className="mt-2.5 text-[20px] leading-tight font-bold tracking-tight text-[#e7e9ea]">
                  {profile.displayName}
                </h1>
                <p className="mt-0.5 text-[14px] text-[#71767b]">{profile.handle}</p>

                {/* Bio */}
                {profile.bio && (
                  <p className="mt-2 whitespace-pre-line break-words text-[15px] leading-[1.42] text-[#e7e9ea]">
                    {profile.bio}
                  </p>
                )}

                {/* Location, Website, Joined */}
                <div className="mt-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[13px] text-[#71767b]">
                  {profile.location && (
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>{profile.location}</span>
                    </span>
                  )}
                  {profile.website && (
                    <a
                      href={profile.website}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[#1d9bf0] hover:underline"
                    >
                      <Link2 className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>{displayWebsite(profile.website)}</span>
                    </a>
                  )}
                  <span className="inline-flex items-center gap-1">
                    <Calendar className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>Joined {formatJoinedDate(profile.joinedAt)}</span>
                  </span>
                </div>

                {/* Stats */}
                <div className="mt-3 flex flex-wrap items-center gap-4 text-[14px] tabular-nums">
                  <span>
                    <strong className="font-bold text-[#e7e9ea]">{profile.postsCount}</strong>{' '}
                    <span className="text-[#71767b]">Posts</span>
                  </span>
                  <span>
                    <strong className="font-bold text-[#e7e9ea]">
                      {profile.followersCount.toLocaleString()}
                    </strong>{' '}
                    <span className="text-[#71767b]">Followers</span>
                  </span>
                  <span>
                    <strong className="font-bold text-[#e7e9ea]">
                      {profile.followingCount.toLocaleString()}
                    </strong>{' '}
                    <span className="text-[#71767b]">Following</span>
                  </span>
                </div>

                {/* Creator Earnings Card */}
                {profile.isOwnProfile && session && (
                  <section
                    aria-label="Creator earnings"
                    className="mt-3.5 rounded-2xl border border-[#2f3336] bg-[#16181c] px-4 py-3"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold tracking-wider text-[#71767b] uppercase">
                          Earnings
                        </p>
                        <p className="mt-0.5 text-[20px] leading-tight font-bold tracking-tight text-[#e7e9ea] tabular-nums">
                          {formatCentsUsd(earnings?.claimableCents ?? 0)}
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={!earnings || earnings.claimableCents <= 0 || claimingEarnings}
                        onClick={() => void handleClaimEarnings()}
                        className="inline-flex min-h-[34px] shrink-0 items-center justify-center rounded-full bg-[#eff3f4] px-4 text-[13px] font-bold text-black transition-opacity hover:bg-white disabled:opacity-35"
                      >
                        {claimingEarnings ? 'Claiming...' : 'Claim'}
                      </button>
                    </div>

                    <div className="mt-2.5 flex items-center justify-between gap-3 border-t border-[#2f3336] pt-2 text-[12px] text-[#71767b]">
                      <span className="truncate">
                        Monthly pool est.{' '}
                        <strong className="font-semibold text-[#e7e9ea] tabular-nums">
                          {formatCentsUsd(earnings?.estimatedMonthlyPoolShareCents ?? 0)}
                        </strong>
                      </span>
                      <span className="shrink-0">
                        Boosts{' '}
                        <strong className="font-semibold text-[#e7e9ea] tabular-nums">
                          {formatCentsUsd(earnings?.directBoostsCents ?? 0)}
                        </strong>
                      </span>
                    </div>
                  </section>
                )}
              </div>

              {/* Flush tab strip */}
              <div
                role="tablist"
                aria-label="Profile sections"
                className={`sticky top-0 z-10 grid w-full border-y border-[#2f3336] bg-black/95 backdrop-blur-md ${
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
                      className={`relative flex h-12 items-center justify-center gap-1.5 text-[14.5px] font-bold transition-colors ${
                        active ? 'text-[#e7e9ea]' : 'text-[#71767b] hover:text-[#e7e9ea]'
                      }`}
                    >
                      <span>{tab.label}</span>
                      {tab.isPrivate && <Lock className="size-3 opacity-75" aria-hidden="true" />}
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute bottom-0 h-[3px] w-14 rounded-full bg-[#1d9bf0]"
                        />
                      )}
                    </button>
                  )
                })}
              </div>

              {/* Posts list */}
              {activePosts.length === 0 ? (
                <div className="px-6 py-14 text-center">
                  <p className="text-[15px] font-bold text-[#e7e9ea]">
                    {effectiveTab === 'posts'
                      ? 'No posts yet'
                      : effectiveTab === 'media'
                        ? 'No media posts yet'
                        : 'No liked posts yet'}
                  </p>
                  {effectiveTab === 'likes' && (
                    <p className="mt-1 text-[13px] text-[#71767b]">
                      Your likes are private and only visible to you.
                    </p>
                  )}
                </div>
              ) : (
                <ul role="list" className="divide-y divide-[#2f3336]">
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
      </div>
    </section>
  )
}
