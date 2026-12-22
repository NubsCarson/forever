import { useMemo, useState } from 'react'
import {
  Check,
  ExternalLink,
  Film,
  Heart,
  Music2,
  Play,
  RefreshCw,
  X,
} from 'lucide-react'
import type {
  AuthSessionView,
  FeedPost,
  FeedTag,
  WatchVideo,
} from '@/lib/types'

interface FeedTabProps {
  posts: FeedPost[]
  videos: WatchVideo[]
  musicLibraryUrl: string
  loading: boolean
  session: AuthSessionView | null
  justSavedBanner?: boolean
  onOpenCompose: () => void
  onLike: (postId: string) => Promise<void>
  onRefresh: () => Promise<void>
}

const FILTER_TABS: Array<{ id: 'All' | FeedTag; label: string }> = [
  { id: 'All', label: 'All' },
  { id: 'Video', label: 'Videos' },
  { id: 'Music', label: 'Music' },
  { id: 'Community', label: 'Community' },
  { id: 'Note', label: 'Note' },
  { id: 'Photo', label: 'Photo' },
]

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000))
  if (diffSec < 45) return 'Now'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`
  const days = Math.floor(diffSec / 86400)
  if (days < 7) return `${days}d`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function FeedTab({
  posts,
  videos,
  musicLibraryUrl,
  loading,
  session,
  justSavedBanner = false,
  onOpenCompose,
  onLike,
  onRefresh,
}: FeedTabProps) {
  const [filterTag, setFilterTag] = useState<'All' | FeedTag>('All')
  const [refreshing, setRefreshing] = useState(false)
  const [playingVideoId, setPlayingVideoId] = useState<string | null>(null)

  const filteredPosts = useMemo(() => {
    if (filterTag === 'All') return posts
    return posts.filter((post) => post.tag === filterTag)
  }, [posts, filterTag])

  const activeVideo = useMemo(
    () => videos.find((v) => v.id === playingVideoId) ?? null,
    [videos, playingVideoId],
  )

  const showVideoShelf = (filterTag === 'All' || filterTag === 'Video') && videos.length > 0

  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await onRefresh()
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col pb-28 @[44rem]:border-x @[44rem]:border-[var(--border-subtle)]">
      {/* Lightweight 1-line Threads/X compose tap bar */}
      <button
        type="button"
        onClick={onOpenCompose}
        className="flex w-full items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3 text-left transition-colors hover:bg-[var(--surface-card)]/60"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--ink-primary)] text-[12px] font-semibold text-[var(--ink-inverse)]"
          >
            {session ? session.handle.replace('@', '').slice(0, 1).toUpperCase() : 'F'}
          </span>
          <span className="truncate text-[15px] text-[var(--ink-secondary)]">
            Share something...
          </span>
        </div>

        <span className="shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1 text-[12px] font-medium text-[var(--ink-secondary)]">
          Post
        </span>
      </button>

      {/* Sleek single-row horizontally scrollable filter tabs + subtle refresh */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4">
        <div
          className="no-scrollbar flex min-w-0 flex-1 flex-nowrap items-center gap-5 overflow-x-auto"
          role="tablist"
          aria-label="Filter feed by topic"
        >
          {FILTER_TABS.map((tab) => {
            const active = filterTag === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilterTag(tab.id)}
                className={`relative shrink-0 py-3 text-[13px] font-medium transition-colors ${
                  active
                    ? 'text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span>{tab.label}</span>
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[var(--ink-primary)]"
                  />
                )}
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={() => void handleRefresh()}
          aria-label="Refresh feed"
          className="inline-flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-full text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]"
        >
          <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
        </button>
      </div>

      {justSavedBanner && (
        <div
          role="status"
          className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] bg-emerald-500/8 px-4 py-2 text-[12px] font-medium text-[var(--success)]"
        >
          <Check className="size-3.5 shrink-0" aria-hidden="true" />
          <span>Post saved permanently</span>
        </div>
      )}

      {/* Compact horizontal Permanent Media strip */}
      {showVideoShelf && (
        <section
          aria-label="Permanent media"
          className="border-b border-[var(--border-subtle)] py-3"
        >
          <div className="flex items-center justify-between gap-2 px-4">
            <h2 className="text-[13px] font-semibold tracking-tight text-[var(--ink-primary)]">
              Permanent Media
            </h2>
            <a
              href={musicLibraryUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
            >
              <Music2 className="size-3.5" aria-hidden="true" />
              <span>Music Library</span>
              <ExternalLink className="size-3 opacity-70" aria-hidden="true" />
            </a>
          </div>

          {activeVideo && (
            <div className="mt-2.5 border-y border-[var(--border-subtle)] bg-black">
              <div className="relative aspect-video w-full">
                <video
                  key={activeVideo.id}
                  controls
                  autoPlay
                  playsInline
                  preload="metadata"
                  poster={activeVideo.posterDataUrl}
                  src={activeVideo.streamUrl}
                  className="h-full w-full object-contain"
                >
                  <track kind="captions" label="English" />
                </video>
              </div>
              <div className="flex items-center justify-between gap-2 bg-[var(--surface-card)] px-4 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-semibold">{activeVideo.title}</p>
                  <p className="truncate text-[11px] text-[var(--ink-secondary)] tabular-nums">
                    {activeVideo.artist} · {activeVideo.resolution} · {activeVideo.durationLabel}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPlayingVideoId(null)}
                  aria-label="Close video player"
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--surface-elevated)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          <div className="no-scrollbar mt-2.5 flex gap-2.5 overflow-x-auto px-4 pb-0.5">
            {videos.slice(0, filterTag === 'Video' ? 12 : 6).map((video) => {
              const isPlaying = activeVideo?.id === video.id
              return (
                <button
                  key={video.id}
                  type="button"
                  onClick={() => setPlayingVideoId(isPlaying ? null : video.id)}
                  className={`group flex w-[168px] shrink-0 flex-col overflow-hidden rounded-xl border text-left transition-colors ${
                    isPlaying
                      ? 'border-[var(--ink-primary)]'
                      : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="relative aspect-video w-full overflow-hidden bg-neutral-900">
                    {video.posterDataUrl ? (
                      <img
                        src={video.posterDataUrl}
                        alt={video.title}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center">
                        <Film className="size-5 text-white/30" aria-hidden="true" />
                      </div>
                    )}
                    <span
                      aria-hidden="true"
                      className="absolute inset-0 m-auto flex size-8 items-center justify-center rounded-full bg-black/70 text-white backdrop-blur-sm transition-transform group-hover:scale-105"
                    >
                      <Play className="ml-0.5 size-3.5 fill-current" />
                    </span>
                    <span className="absolute right-1.5 bottom-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white tabular-nums">
                      {video.durationLabel}
                    </span>
                  </div>
                  <div className="w-full min-w-0 bg-[var(--surface-card)] px-2.5 py-2">
                    <p className="truncate text-[12px] font-semibold text-[var(--ink-primary)]">
                      {video.title}
                    </p>
                    <p className="truncate text-[11px] text-[var(--ink-secondary)]">
                      {video.artist}
                    </p>
                  </div>
                </button>
              )
            })}
          </div>
        </section>
      )}

      {/* Edge-to-edge native social timeline */}
      {loading && posts.length === 0 ? (
        <div className="divide-y divide-[var(--border-subtle)]">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="flex gap-3 px-4 py-4">
              <div className="size-9 shrink-0 animate-pulse rounded-full bg-[var(--surface-elevated)]" />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-36 animate-pulse rounded bg-[var(--surface-elevated)]" />
                <div className="h-4 w-full animate-pulse rounded bg-[var(--surface-elevated)]" />
                <div className="h-4 w-3/4 animate-pulse rounded bg-[var(--surface-elevated)]" />
              </div>
            </div>
          ))}
        </div>
      ) : filteredPosts.length === 0 ? (
        <div className="px-6 py-12 text-center">
          <p className="text-[15px] font-semibold">No posts in {filterTag} yet</p>
          <p className="mt-1 text-[13px] text-[var(--ink-secondary)]">
            Tap the plus button to share a permanent note.
          </p>
        </div>
      ) : (
        <ul role="list" className="divide-y divide-[var(--border-subtle)]">
          {filteredPosts.map((post) => (
            <li key={post.id}>
              <article className="flex gap-3 px-4 py-3.5 transition-colors hover:bg-[var(--surface-card)]/40">
                <span
                  aria-hidden="true"
                  className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-elevated)] text-[13px] font-semibold text-[var(--ink-primary)]"
                >
                  {post.authorName.slice(0, 1).toUpperCase()}
                </span>

                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="flex min-w-0 items-baseline gap-1.5">
                      <span className="truncate text-[14px] font-semibold tracking-tight text-[var(--ink-primary)]">
                        {post.authorName}
                      </span>
                      <span className="truncate text-[13px] text-[var(--ink-secondary)]">
                        {post.authorHandle}
                      </span>
                      <span className="shrink-0 text-[12px] text-[var(--ink-secondary)]">
                        · {formatRelativeTime(post.createdAt)}
                      </span>
                    </div>

                    <span className="shrink-0 text-[11px] font-medium text-[var(--ink-secondary)]">
                      {post.tag}
                    </span>
                  </div>

                  <p className="mt-1 whitespace-pre-wrap text-[15px] leading-[1.45] text-[var(--ink-primary)]">
                    {post.body}
                  </p>

                  {post.mediaUrl && (
                    <div className="mt-2.5 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]">
                      <img
                        src={post.mediaUrl}
                        alt={`Attachment shared by ${post.authorName}`}
                        loading="lazy"
                        className="aspect-video w-full object-cover"
                      />
                    </div>
                  )}

                  <div className="mt-2 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => void onLike(post.id)}
                      aria-pressed={Boolean(post.likedByMe)}
                      aria-label={
                        post.likedByMe
                          ? `Unlike post by ${post.authorName}`
                          : `Like post by ${post.authorName}`
                      }
                      className={`-ml-2 inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-2 text-[12px] font-medium tabular-nums transition-colors ${
                        post.likedByMe
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <Heart
                        className={`size-[15px] ${post.likedByMe ? 'fill-current' : ''}`}
                        aria-hidden="true"
                      />
                      <span>{post.likesCount}</span>
                    </button>

                    <span
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-secondary)]"
                      title="Saved permanently"
                    >
                      <Check className="size-3 text-[var(--success)]" aria-hidden="true" />
                      <span>{post.isOwnPost ? 'Yours' : 'Saved'}</span>
                    </span>
                  </div>
                </div>
              </article>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
