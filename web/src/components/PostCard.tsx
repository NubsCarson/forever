import { useState } from 'react'
import { Film, Heart, MessageCircle, Play, Share, Zap } from 'lucide-react'
import { resolveApiUrl } from '@/lib/api'
import type { BoostAmountCents, FeedPost } from '@/lib/types'
import { UserAvatar } from './UserAvatar'

export function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000))
  if (diffSec < 45) return 'Now'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`
  const days = Math.floor(diffSec / 86400)
  if (days < 7) return `${days}d`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function formatCentsUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

export const BOOST_OPTIONS: readonly { label: string; cents: BoostAmountCents }[] = [
  { label: '$0.25', cents: 25 },
  { label: '$1', cents: 100 },
  { label: '$5', cents: 500 },
]

interface PostCardProps {
  post: FeedPost
  isPlayingVideo?: boolean
  onPlayVideo?: (postId: string) => void
  onOpenPost: (postId: string) => void
  onOpenProfile: (handle: string) => void
  onLike: (postId: string) => Promise<void>
  onBoost?: (postId: string, amountCents: BoostAmountCents) => Promise<void>
  onShare: (post: FeedPost) => void
}

export function PostCard({
  post,
  isPlayingVideo = false,
  onPlayVideo,
  onOpenPost,
  onOpenProfile,
  onLike,
  onBoost,
  onShare,
}: PostCardProps) {
  const [boostMenuOpen, setBoostMenuOpen] = useState(false)
  const [boosting, setBoosting] = useState(false)
  const rawPosterSrc = post.videoPosterUrl || post.mediaUrl
  const posterSrc = rawPosterSrc ? resolveApiUrl(rawPosterSrc) : undefined
  const videoSrc = post.videoUrl ? resolveApiUrl(post.videoUrl) : undefined
  const mediaSrc = post.mediaUrl ? resolveApiUrl(post.mediaUrl) : undefined

  const handleSelectBoost = async (amountCents: BoostAmountCents) => {
    if (!onBoost || boosting) return
    setBoosting(true)
    try {
      await onBoost(post.id, amountCents)
      setBoostMenuOpen(false)
    } catch {
      setBoostMenuOpen(false)
    } finally {
      setBoosting(false)
    }
  }

  return (
    <article className="flex items-start gap-3 px-3.5 py-3 transition-colors hover:bg-white/[0.02]">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onOpenProfile(post.authorHandle)
        }}
        aria-label={`View profile for ${post.authorName}`}
        className="mt-0.5 shrink-0 self-start rounded-full transition-opacity hover:opacity-85"
      >
        <UserAvatar src={post.avatarUrl} name={post.authorName} size="md" />
      </button>

      <div className="min-w-0 flex-1">
        {/* Single-row header: Display Name + @handle + relative time */}
        <div className="flex min-w-0 items-baseline gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onOpenProfile(post.authorHandle)
            }}
            className="truncate text-[14px] font-semibold tracking-tight text-[#f5f5f7] hover:underline"
          >
            {post.authorName}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onOpenProfile(post.authorHandle)
            }}
            className="truncate text-[13px] text-[#8e8e98] hover:text-white/80"
          >
            {post.authorHandle}
          </button>
          <span className="shrink-0 text-[12px] text-[#8e8e98]">
            · {formatRelativeTime(post.createdAt)}
          </span>
        </div>

        {/* Clickable post body -> opens PostThreadView */}
        <button
          type="button"
          onClick={() => onOpenPost(post.id)}
          className="mt-1 block w-full text-left focus-visible:rounded-md"
        >
          <p className="whitespace-pre-wrap text-[15px] leading-[1.42] text-[#f5f5f7]">
            {post.body}
          </p>
        </button>

        {/* Inline playable video frame OR photo attachment */}
        {videoSrc ? (
          <div className="mt-2.5 overflow-hidden rounded-2xl border border-white/10 bg-[#0b0b0c]">
            {isPlayingVideo ? (
              <div className="relative aspect-video w-full bg-black">
                <video
                  key={post.id}
                  controls
                  autoPlay
                  playsInline
                  preload="metadata"
                  poster={posterSrc}
                  src={videoSrc}
                  className="h-full w-full object-contain"
                >
                  <track kind="captions" label="English" />
                </video>
              </div>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onPlayVideo?.(post.id)
                }}
                aria-label={`Play ${post.videoTitle || 'video'}`}
                className="group relative block aspect-video w-full overflow-hidden bg-[#0b0b0c] text-left"
              >
                {posterSrc ? (
                  <img
                    src={posterSrc}
                    alt={post.videoTitle || `Video by ${post.authorName}`}
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-[#121214]">
                    <Film className="size-7 text-white/30" aria-hidden="true" />
                  </div>
                )}

                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/85 via-black/35 to-transparent"
                />

                <span
                  aria-hidden="true"
                  className="absolute inset-0 m-auto flex size-12 items-center justify-center rounded-full bg-black/70 text-white ring-1 ring-white/25 backdrop-blur-md transition-transform group-hover:scale-105"
                >
                  <Play className="ml-0.5 size-5 fill-current" />
                </span>

                {(post.videoTitle || post.videoArtist) && (
                  <div className="pointer-events-none absolute right-14 bottom-2.5 left-3 min-w-0">
                    <p className="truncate text-[12px] font-semibold text-white drop-shadow-xs">
                      {post.videoTitle || post.videoArtist}
                    </p>
                    {post.videoArtist && post.videoTitle && (
                      <p className="truncate text-[11px] text-white/75">
                        {post.videoArtist}
                        {post.videoResolution ? ` · ${post.videoResolution}` : ''}
                      </p>
                    )}
                  </div>
                )}

                {post.videoDuration && (
                  <span className="absolute right-2.5 bottom-2.5 rounded-md bg-black/80 px-1.5 py-0.5 text-[11px] font-medium text-white tabular-nums ring-1 ring-white/10">
                    {post.videoDuration}
                  </span>
                )}
              </button>
            )}
          </div>
        ) : mediaSrc ? (
          <button
            type="button"
            onClick={() => onOpenPost(post.id)}
            className="mt-2.5 block w-full overflow-hidden rounded-2xl border border-white/10 bg-[#0b0b0c]"
          >
            <img
              src={mediaSrc}
              alt={`Attachment shared by ${post.authorName}`}
              loading="lazy"
              className="aspect-video w-full object-cover"
            />
          </button>
        ) : null}

        {/* Clean native action row: Reply, Like, Boost, Share */}
        <div className="mt-1.5 flex flex-wrap items-center gap-3.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onOpenPost(post.id)
            }}
            aria-label={`Reply to ${post.authorName}, ${post.commentsCount} replies`}
            className="-ml-2 inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-2 text-[12px] font-medium text-[#8e8e98] tabular-nums transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            <MessageCircle className="size-[15px]" aria-hidden="true" />
            <span>{post.commentsCount}</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              void onLike(post.id)
            }}
            aria-pressed={Boolean(post.likedByMe)}
            aria-label={
              post.likedByMe
                ? `Unlike post by ${post.authorName}`
                : `Like post by ${post.authorName}`
            }
            className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-2 text-[12px] font-medium tabular-nums transition-colors ${
              post.likedByMe
                ? 'text-rose-400'
                : 'text-[#8e8e98] hover:bg-white/[0.06] hover:text-white'
            }`}
          >
            <Heart
              className={`size-[15px] ${post.likedByMe ? 'fill-current' : ''}`}
              aria-hidden="true"
            />
            <span>{post.likesCount}</span>
          </button>

          {!post.isOwnPost && onBoost && (
            <div className="relative inline-flex items-center">
              <button
                type="button"
                aria-expanded={boostMenuOpen}
                aria-label={`Boost post by ${post.authorName}`}
                onClick={(e) => {
                  e.stopPropagation()
                  setBoostMenuOpen((prev) => !prev)
                }}
                className={`inline-flex min-h-[34px] items-center gap-1 rounded-full px-2 text-[12px] font-medium tabular-nums transition-colors ${
                  post.boostedCents > 0 || boostMenuOpen
                    ? 'text-amber-300 hover:bg-amber-400/10'
                    : 'text-[#8e8e98] hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <Zap
                  className={`size-[15px] ${post.boostedCents > 0 ? 'fill-current' : ''}`}
                  aria-hidden="true"
                />
                {post.boostedCents > 0 && <span>{formatCentsUsd(post.boostedCents)}</span>}
              </button>

              {boostMenuOpen && (
                <div
                  role="group"
                  aria-label="Boost amount"
                  onClick={(e) => e.stopPropagation()}
                  className="ml-1 inline-flex items-center gap-0.5 rounded-full border border-white/15 bg-[#121214]/98 p-0.5 shadow-lg"
                >
                  {BOOST_OPTIONS.map((opt) => (
                    <button
                      key={opt.cents}
                      type="button"
                      disabled={boosting}
                      onClick={() => void handleSelectBoost(opt.cents)}
                      className="rounded-full px-2 py-1 text-[11px] font-semibold text-white tabular-nums transition-colors hover:bg-white hover:text-black disabled:opacity-45"
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {post.isOwnPost && post.boostedCents > 0 && (
            <span className="inline-flex min-h-[34px] items-center gap-1 px-1.5 text-[12px] font-medium text-amber-300 tabular-nums">
              <Zap className="size-[14px] fill-current" aria-hidden="true" />
              <span>{formatCentsUsd(post.boostedCents)}</span>
            </span>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onShare(post)
            }}
            aria-label={`Share post by ${post.authorName}`}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-full px-2 text-[12px] font-medium text-[#8e8e98] transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            <Share className="size-[15px]" aria-hidden="true" />
          </button>
        </div>
      </div>
    </article>
  )
}
