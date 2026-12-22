import { useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import type { FeedPost } from '@/lib/types'
import { PostCard } from './PostCard'

type FeedViewTab = 'for-you' | 'media'

interface FeedTabProps {
  posts: FeedPost[]
  loading: boolean
  justSavedBanner?: boolean
  onOpenPost: (postId: string) => void
  onOpenProfile: (handle: string) => void
  onLike: (postId: string) => Promise<void>
  onShare: (post: FeedPost) => void
}

export function FeedTab({
  posts,
  loading,
  justSavedBanner = false,
  onOpenPost,
  onOpenProfile,
  onLike,
  onShare,
}: FeedTabProps) {
  const [feedTab, setFeedTab] = useState<FeedViewTab>('for-you')
  const [playingPostId, setPlayingPostId] = useState<string | null>(null)

  const visiblePosts = useMemo(() => {
    if (feedTab === 'media') {
      return posts.filter((post) => Boolean(post.videoUrl || post.mediaUrl))
    }
    return posts
  }, [posts, feedTab])

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col pb-24 @[44rem]:border-x @[44rem]:border-white/10">
      {/* Flush full-width 2-tab X/Threads top strip starting at y=0 */}
      <div
        role="tablist"
        aria-label="Feed timeline"
        className="sticky top-0 z-10 grid w-full grid-cols-2 border-b border-white/10 bg-black/88 backdrop-blur-xl"
        style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
      >
        {(
          [
            { id: 'for-you', label: 'For You' },
            { id: 'media', label: 'Media' },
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
                setFeedTab(tab.id)
                setPlayingPostId(null)
              }}
              className={`relative flex h-11 w-full items-center justify-center text-[14px] font-semibold transition-colors ${
                active ? 'text-white' : 'text-[#8e8e98] hover:text-white/80'
              }`}
            >
              <span>{tab.label}</span>
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-0 h-[2px] w-14 rounded-full bg-white"
                />
              )}
            </button>
          )
        })}
      </div>

      {justSavedBanner && (
        <div
          role="status"
          className="flex items-center gap-1.5 border-b border-white/10 bg-emerald-500/10 px-4 py-2 text-[12px] font-medium text-emerald-400"
        >
          <Check className="size-3.5 shrink-0" aria-hidden="true" />
          <span>Post saved permanently</span>
        </div>
      )}

      {/* Edge-to-edge native OLED timeline starting immediately below tab strip */}
      {loading && posts.length === 0 ? (
        <div className="divide-y divide-white/[0.08]">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="flex gap-3 px-3.5 py-3.5">
              <div className="size-9 shrink-0 animate-pulse rounded-full bg-[#121214]" />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-36 animate-pulse rounded bg-[#121214]" />
                <div className="h-4 w-full animate-pulse rounded bg-[#121214]" />
                <div className="h-4 w-3/4 animate-pulse rounded bg-[#121214]" />
              </div>
            </div>
          ))}
        </div>
      ) : visiblePosts.length === 0 ? (
        <div className="px-6 py-14 text-center">
          <p className="text-[15px] font-semibold text-white">
            {feedTab === 'media' ? 'No media posts yet' : 'No posts yet'}
          </p>
          <p className="mt-1 text-[13px] text-[#8e8e98]">
            Tap the plus button to share something permanently.
          </p>
        </div>
      ) : (
        <ul role="list" className="divide-y divide-white/[0.08]">
          {visiblePosts.map((post) => (
            <li key={post.id}>
              <PostCard
                post={post}
                isPlayingVideo={playingPostId === post.id}
                onPlayVideo={(id) => setPlayingPostId(id)}
                onOpenPost={onOpenPost}
                onOpenProfile={onOpenProfile}
                onLike={onLike}
                onShare={onShare}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
