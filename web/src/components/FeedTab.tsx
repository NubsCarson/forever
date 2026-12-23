import { useMemo, useState } from 'react'
import { Check, Film, Play } from 'lucide-react'
import type { BoostAmountCents, CrowdfundPool, FeedPostView } from '@/lib/types'
import { PoolsView } from './PoolsView'
import { getPostMediaSources, PostCard } from './PostCard'

export type FeedViewTab = 'for-you' | 'media' | 'pools'

interface FeedTabProps {
  feedTab: FeedViewTab
  onFeedTabChange: (tab: FeedViewTab) => void
  posts: FeedPostView[]
  loading: boolean
  pools: CrowdfundPool[]
  poolsLoading: boolean
  justSavedBanner?: boolean
  onOpenPost: (postId: string) => void
  onOpenProfile: (handle: string) => void
  onLike: (postId: string) => Promise<void>
  onBoost: (postId: string, amountCents: BoostAmountCents) => Promise<void>
  onShare: (post: FeedPostView) => void
  onOpenCreatePool: () => void
  onPledgePool: (poolId: string, amountCents: number) => Promise<void>
  onWithdrawPool: (poolId: string) => Promise<void>
  onRefundPool: (poolId: string) => Promise<void>
}

function MediaGridTile({
  post,
  onOpenPost,
}: {
  post: FeedPostView
  onOpenPost: (postId: string) => void
}) {
  const [imgFailed, setImgFailed] = useState(false)
  const { videoSrc, posterSrc, photoSrc, isVideo } = getPostMediaSources(post)
  const thumbSrc = isVideo ? posterSrc : photoSrc

  if (!isVideo && (!thumbSrc || imgFailed)) {
    return null
  }

  return (
    <button
      type="button"
      onClick={() => onOpenPost(post.id)}
      aria-label={
        isVideo
          ? `Open video ${post.videoTitle || 'post'} by ${post.authorName}`
          : `Open photo post by ${post.authorName}`
      }
      className="group relative aspect-square w-full overflow-hidden bg-[#16181c] text-left focus-visible:z-10"
    >
      {thumbSrc && !imgFailed ? (
        <img
          src={thumbSrc}
          alt={post.videoTitle || post.subject || `Media by ${post.authorName}`}
          loading="lazy"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-[#16181c]">
          <Film className="size-7 text-[#71767b]" aria-hidden="true" />
        </div>
      )}

      {isVideo && (
        <>
          <span
            aria-hidden="true"
            className="absolute inset-0 m-auto flex size-10 items-center justify-center rounded-full bg-black/70 text-white ring-1 ring-white/25"
          >
            <Play className="ml-0.5 size-4 fill-current" />
          </span>
          {post.videoDuration && (
            <span className="absolute right-1.5 bottom-1.5 rounded bg-black/85 px-1.5 py-0.5 text-[11px] font-semibold text-white tabular-nums">
              {post.videoDuration}
            </span>
          )}
        </>
      )}

      {!isVideo && videoSrc === undefined && post.sourceLabel && (
        <span className="absolute bottom-1.5 left-1.5 rounded bg-black/80 px-1.5 py-0.5 text-[10.5px] font-medium text-[#e7e9ea]">
          {post.sourceLabel}
        </span>
      )}
    </button>
  )
}

export function FeedTab({
  feedTab,
  onFeedTabChange,
  posts,
  loading,
  pools,
  poolsLoading,
  justSavedBanner = false,
  onOpenPost,
  onOpenProfile,
  onLike,
  onBoost,
  onShare,
  onOpenCreatePool,
  onPledgePool,
  onWithdrawPool,
  onRefundPool,
}: FeedTabProps) {
  const [playingPostId, setPlayingPostId] = useState<string | null>(null)

  const mediaPosts = useMemo(
    () =>
      posts.filter((post) => {
        const { videoSrc, photoSrc } = getPostMediaSources(post)
        return Boolean(videoSrc || photoSrc)
      }),
    [posts],
  )

  return (
    <div className="mx-auto flex w-full max-w-[600px] flex-col bg-black pb-6 @[44rem]:border-x @[44rem]:border-[#2f3336]">
      {/* Flush X-style 3-tab strip starting at y=0 */}
      <div
        role="tablist"
        aria-label="Feed timeline"
        className="sticky top-0 z-10 grid w-full grid-cols-3 border-b border-[#2f3336] bg-black/95 backdrop-blur-md"
        style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
      >
        {(
          [
            { id: 'for-you', label: 'For You' },
            { id: 'media', label: 'Media' },
            { id: 'pools', label: 'Pools' },
          ] as const
        ).map((tab) => {
          const active = feedTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                onFeedTabChange(tab.id)
                setPlayingPostId(null)
              }}
              className={`relative flex h-12 w-full items-center justify-center text-[15px] font-bold transition-colors ${
                active ? 'text-[#e7e9ea]' : 'text-[#71767b] hover:text-[#e7e9ea]'
              }`}
            >
              <span>{tab.label}</span>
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

      {feedTab === 'pools' ? (
        <PoolsView
          pools={pools}
          loading={poolsLoading}
          onOpenCreatePool={onOpenCreatePool}
          onPledge={onPledgePool}
          onWithdraw={onWithdrawPool}
          onRefund={onRefundPool}
          onOpenProfile={onOpenProfile}
        />
      ) : (
        <>
          {justSavedBanner && (
            <div
              role="status"
              className="flex items-center gap-1.5 border-b border-[#2f3336] bg-[#00ba7c]/10 px-4 py-2 text-[13px] font-medium text-[#00ba7c]"
            >
              <Check className="size-4 shrink-0" aria-hidden="true" />
              <span>Post published</span>
            </div>
          )}

          {loading && posts.length === 0 ? (
            <div className="divide-y divide-[#2f3336]">
              {[0, 1, 2, 3].map((idx) => (
                <div key={idx} className="flex gap-3 px-4 py-3.5">
                  <div className="size-10 shrink-0 animate-pulse rounded-full bg-[#16181c]" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-36 animate-pulse rounded bg-[#16181c]" />
                    <div className="h-4 w-full animate-pulse rounded bg-[#16181c]" />
                    <div className="h-4 w-3/4 animate-pulse rounded bg-[#16181c]" />
                  </div>
                </div>
              ))}
            </div>
          ) : feedTab === 'media' ? (
            mediaPosts.length === 0 ? (
              <div className="px-6 py-16 text-center">
                <p className="text-[16px] font-bold text-[#e7e9ea]">No media posts yet</p>
                <p className="mt-1 text-[14px] text-[#71767b]">
                  Photos and videos shared on Forever appear here.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-0.5 bg-black pt-0.5 sm:grid-cols-3">
                {mediaPosts.map((post) => (
                  <MediaGridTile key={post.id} post={post} onOpenPost={onOpenPost} />
                ))}
              </div>
            )
          ) : posts.length === 0 ? (
            <div className="px-6 py-16 text-center">
              <p className="text-[16px] font-bold text-[#e7e9ea]">No posts yet</p>
              <p className="mt-1 text-[14px] text-[#71767b]">
                Tap the plus button to share something.
              </p>
            </div>
          ) : (
            <ul role="list" className="divide-y divide-[#2f3336]">
              {posts.map((post) => (
                <li key={post.id}>
                  <PostCard
                    post={post}
                    isPlayingVideo={playingPostId === post.id}
                    onPlayVideo={(id) => setPlayingPostId(id)}
                    onOpenPost={onOpenPost}
                    onOpenProfile={onOpenProfile}
                    onLike={onLike}
                    onBoost={onBoost}
                    onShare={onShare}
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  )
}
