import { useEffect, useState } from 'react'
import {
  Calendar,
  Check,
  ChevronLeft,
  Link2,
  MapPin,
  MessageCircle,
  Settings,
} from 'lucide-react'
import { fetchProfile, toggleFollowProfile } from '@/lib/api'
import type {
  AuthSessionView,
  BillingUsageResponse,
  FeedPost,
  ProfileDetailResponse,
  UserProfile,
} from '@/lib/types'
import { PostCard } from './PostCard'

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
  onLike: (postId: string) => Promise<void>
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
  onLike,
  onShare,
  onNeedAuth,
}: ProfileViewProps) {
  const [detail, setDetail] = useState<ProfileDetailResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<ProfileTab>('posts')
  const [followBusy, setFollowBusy] = useState(false)
  const [playingPostId, setPlayingPostId] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    setPlayingPostId(null)
    void fetchProfile(handle)
      .then((res) => {
        if (!active) return
        setDetail(res)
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

  const profile = detail?.profile ?? null
  const activePosts =
    activeTab === 'posts'
      ? detail?.posts ?? []
      : activeTab === 'media'
        ? detail?.mediaPosts ?? []
        : detail?.likedPosts ?? []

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
            <div className="h-24 w-full animate-pulse bg-[#121214]" />
            <div className="px-4">
              <div className="-mt-8 size-16 animate-pulse rounded-full border-[3px] border-black bg-[#1c1c20]" />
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
            {/* Compact monochrome textured banner */}
            <div
              className="profile-banner-texture relative h-24 w-full border-b border-white/[0.07]"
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
                  className="absolute top-3 right-3 inline-flex size-9 items-center justify-center rounded-full border border-white/14 bg-black/70 text-white/85 backdrop-blur-md transition-colors hover:border-white/30 hover:text-white"
                >
                  <Settings className="size-[17px]" aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="px-4 pb-3.5">
              {/* Overlapping 64px circular avatar + right-aligned action buttons */}
              <div className="flex items-start justify-between gap-2">
                <div
                  aria-hidden="true"
                  className="-mt-8 flex size-16 shrink-0 items-center justify-center rounded-full border-[3px] border-black bg-[#161618] text-[22px] font-bold text-white ring-1 ring-white/14"
                >
                  {profile.displayName.slice(0, 1).toUpperCase()}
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

              {/* Display Name + Permanent pill + @handle */}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <h1 className="text-[19px] leading-tight font-bold tracking-tight text-white">
                  {profile.displayName}
                </h1>
                {profile.verifiedPermanent && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-white/14 bg-white/[0.06] px-2 py-0.5 text-[10px] font-medium text-white/80">
                    <Check className="size-2.5 text-emerald-400" aria-hidden="true" />
                    <span>Permanent</span>
                  </span>
                )}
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
            </div>

            {/* Flush 3-tab strip: Posts | Media | Likes */}
            <div
              role="tablist"
              aria-label="Profile sections"
              className="sticky top-0 z-10 grid w-full grid-cols-3 border-y border-white/10 bg-black/90 backdrop-blur-xl"
            >
              {(
                [
                  { id: 'posts', label: 'Posts' },
                  { id: 'media', label: 'Media' },
                  { id: 'likes', label: 'Likes' },
                ] as const
              ).map((tab) => {
                const active = activeTab === tab.id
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
                    className={`relative flex h-11 items-center justify-center text-[13.5px] font-semibold transition-colors ${
                      active ? 'text-white' : 'text-[#8e8e98] hover:text-white/80'
                    }`}
                  >
                    <span>{tab.label}</span>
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
                  {activeTab === 'posts'
                    ? 'No posts yet'
                    : activeTab === 'media'
                      ? 'No media posts yet'
                      : 'No liked posts yet'}
                </p>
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
