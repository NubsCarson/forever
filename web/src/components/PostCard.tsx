import { useState } from 'react'
import { Film, Heart, Lock, MessageCircle, MoreHorizontal, Play, Share } from 'lucide-react'
import { getAlternateGatewayMediaUrl, resolveApiUrl, vaultRawHref } from '@/lib/api'
import type { FeedPostView } from '@/lib/types'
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

export function resolvePostMediaSrc(raw?: string | null): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('/api/vault/')) {
    return vaultRawHref(trimmed)
  }
  return resolveApiUrl(trimmed)
}

export function getPostMediaSources(post: FeedPostView): {
  videoSrc?: string
  posterSrc?: string
  photoSrc?: string
  isVideo: boolean
} {
  if (post.lockedForViewer) {
    return { isVideo: false }
  }
  const isVaultVideo =
    Boolean(post.mediaUrl) &&
    (post.mediaKind === 'video' || Boolean(post.mediaMime?.startsWith('video/')))

  const rawVideo =
    post.videoUrl ||
    (post.videoId ? `/api/watch/stream/${encodeURIComponent(post.videoId)}` : undefined) ||
    (isVaultVideo ? post.mediaUrl : undefined)

  const rawPoster =
    post.videoPosterUrl ||
    (post.videoId ? `/api/watch/poster/${encodeURIComponent(post.videoId)}` : undefined) ||
    (rawVideo ? post.imageUrl || (isVaultVideo ? undefined : post.mediaUrl) : undefined)

  const rawPhoto = rawVideo ? undefined : post.imageUrl || post.mediaUrl

  return {
    videoSrc: resolvePostMediaSrc(rawVideo),
    posterSrc: resolvePostMediaSrc(rawPoster),
    photoSrc: resolvePostMediaSrc(rawPhoto),
    isVideo: Boolean(rawVideo),
  }
}

export function LockedSubscriberCard({
  authorHandle,
  priceCents,
  subscribing,
  onSubscribe,
}: {
  authorHandle: string
  priceCents: number
  subscribing: boolean
  onSubscribe: () => void
}) {
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="mt-2 rounded-2xl border border-[#2f3336] bg-[#16181c] p-4"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-[#1d9bf0]/15 text-[#1d9bf0]"
        >
          <Lock className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[14.5px] font-bold text-[#e7e9ea]">Subscribers-only post</p>
          <p className="mt-0.5 text-[13.5px] leading-snug text-[#71767b]">
            Subscribe to {authorHandle} to unlock their exclusive posts.
          </p>
          <button
            type="button"
            disabled={subscribing}
            onClick={onSubscribe}
            className="mt-3 inline-flex min-h-[34px] items-center justify-center rounded-full bg-[#eff3f4] px-4 text-[13px] font-bold text-black tabular-nums transition-opacity hover:bg-white disabled:opacity-45"
          >
            {subscribing ? 'Subscribing...' : `Subscribe · ${formatCentsUsd(priceCents)}/mo`}
          </button>
        </div>
      </div>
    </div>
  )
}

interface PostCardProps {
  post: FeedPostView
  isPlayingVideo?: boolean
  onPlayVideo?: (postId: string) => void
  onOpenPost: (postId: string) => void
  onOpenProfile: (handle: string) => void
  onLike: (postId: string) => Promise<void>
  onShare: (post: FeedPostView) => void
  onOpenMenu?: (post: FeedPostView) => void
  onSubscribeCreator?: (handle: string) => Promise<void>
}

export function PostCard({
  post,
  isPlayingVideo = false,
  onPlayVideo,
  onOpenPost,
  onOpenProfile,
  onLike,
  onShare,
  onOpenMenu,
  onSubscribeCreator,
}: PostCardProps) {
  const [subscribing, setSubscribing] = useState(false)
  const [photoFailover, setPhotoFailover] = useState<{ from: string; to: string } | null>(null)
  const [posterFailover, setPosterFailover] = useState<{ from: string; to: string } | null>(null)
  const [videoFailover, setVideoFailover] = useState<{ from: string; to: string } | null>(null)
  const [failedPhotoSrc, setFailedPhotoSrc] = useState<string | null>(null)
  const [failedPosterSrc, setFailedPosterSrc] = useState<string | null>(null)
  const [failedVideoSrc, setFailedVideoSrc] = useState<string | null>(null)

  const isLocked = Boolean(post.lockedForViewer)
  const hasTextContent = Boolean(post.subject?.trim() || post.body?.trim())
  const { videoSrc, posterSrc, photoSrc } = getPostMediaSources(post)
  const activePhotoSrc =
    photoSrc && photoFailover?.from === photoSrc ? photoFailover.to : photoSrc
  const activePosterSrc =
    posterSrc && posterFailover?.from === posterSrc ? posterFailover.to : posterSrc
  const activeVideoSrc =
    videoSrc && videoFailover?.from === videoSrc ? videoFailover.to : videoSrc

  const showPhoto = Boolean(!isLocked && activePhotoSrc && failedPhotoSrc !== activePhotoSrc)
  const showPoster = Boolean(!isLocked && activePosterSrc && failedPosterSrc !== activePosterSrc)
  const videoFailed = Boolean(activeVideoSrc && failedVideoSrc === activeVideoSrc)

  const handlePhotoError = () => {
    if (!photoSrc || !activePhotoSrc) return
    if (photoFailover?.from !== photoSrc) {
      const alt = getAlternateGatewayMediaUrl(activePhotoSrc)
      if (alt && alt !== activePhotoSrc) {
        setPhotoFailover({ from: photoSrc, to: alt })
        return
      }
    }
    setFailedPhotoSrc(activePhotoSrc)
  }

  const handlePosterError = () => {
    if (!posterSrc || !activePosterSrc) return
    if (posterFailover?.from !== posterSrc) {
      const alt = getAlternateGatewayMediaUrl(activePosterSrc)
      if (alt && alt !== activePosterSrc) {
        setPosterFailover({ from: posterSrc, to: alt })
        return
      }
    }
    setFailedPosterSrc(activePosterSrc)
  }

  const handleVideoError = () => {
    if (!videoSrc || !activeVideoSrc) return
    if (videoFailover?.from !== videoSrc) {
      const alt = getAlternateGatewayMediaUrl(activeVideoSrc)
      if (alt && alt !== activeVideoSrc) {
        setVideoFailover({ from: videoSrc, to: alt })
        return
      }
    }
    setFailedVideoSrc(activeVideoSrc)
  }

  const handleSubscribeClick = async () => {
    if (subscribing) return
    if (!onSubscribeCreator) {
      onOpenProfile(post.authorHandle)
      return
    }
    setSubscribing(true)
    try {
      await onSubscribeCreator(post.authorHandle)
    } catch {
      // handled upstream with toast or BillingSheet
    } finally {
      setSubscribing(false)
    }
  }

  return (
    <article className="flex items-start gap-3 bg-black px-4 py-3 transition-colors hover:bg-white/[0.02]">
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
        {/* Single-line X-style header */}
        <div className="flex min-w-0 items-center gap-1 leading-tight">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onOpenProfile(post.authorHandle)
            }}
            className="max-w-[46%] shrink-0 truncate text-[15px] font-bold tracking-tight text-[#e7e9ea] hover:underline"
          >
            {post.authorName}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onOpenProfile(post.authorHandle)
            }}
            className="min-w-0 shrink truncate text-[14px] text-[#71767b] hover:text-[#e7e9ea]"
          >
            {post.authorHandle}
          </button>
          <span className="shrink-0 text-[14px] text-[#71767b]">
            · {formatRelativeTime(post.createdAt)}
          </span>
          {post.subscribersOnly && !isLocked && (
            <span className="ml-0.5 inline-flex shrink-0 items-center gap-1 rounded-full bg-[#1d9bf0]/15 px-1.5 py-0.5 text-[10.5px] leading-none font-semibold text-[#1d9bf0]">
              <Lock className="size-2.5" aria-hidden="true" />
              <span>Subscribers</span>
            </span>
          )}
          {post.sourceLabel && (
            <span className="ml-0.5 shrink-0 rounded-md border border-[#2f3336] bg-[#16181c] px-1.5 py-0.5 text-[11px] leading-none font-medium text-[#71767b]">
              {post.sourceLabel}
            </span>
          )}
          {onOpenMenu && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onOpenMenu(post)
              }}
              aria-label={`More options for post by ${post.authorName}`}
              className="-mr-1.5 ml-auto inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[#71767b] transition-colors hover:bg-[#1d9bf0]/10 hover:text-[#1d9bf0]"
            >
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {isLocked ? (
          <LockedSubscriberCard
            authorHandle={post.authorHandle}
            priceCents={post.requiredSubscriptionPriceCents ?? 499}
            subscribing={subscribing}
            onSubscribe={() => void handleSubscribeClick()}
          />
        ) : (
          <>
            {/* Clickable subject + body */}
            {hasTextContent && (
              <button
                type="button"
                onClick={() => onOpenPost(post.id)}
                className="mt-1 block w-full text-left focus-visible:rounded-md"
              >
                {post.subject && (
                  <p className="mb-1 break-words text-[15px] leading-snug font-bold text-[#e7e9ea]">
                    {post.subject}
                  </p>
                )}
                {post.body && (
                  <p className="whitespace-pre-line break-words text-[15px] leading-[1.42] text-[#e7e9ea]">
                    {post.body}
                  </p>
                )}
              </button>
            )}

            {/* Inline playable video OR photo attachment */}
            {activeVideoSrc ? (
              <div className="mt-2.5 overflow-hidden rounded-2xl border border-[#2f3336] bg-[#16181c]">
                {isPlayingVideo ? (
                  <div className="relative aspect-video w-full bg-black">
                    {videoFailed ? (
                      <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center">
                        <Film className="size-7 text-[#71767b]" aria-hidden="true" />
                        <p className="text-[13px] font-medium text-[#71767b]">
                          Video stream unavailable from configured IQ gateways.
                        </p>
                      </div>
                    ) : (
                      <video
                        key={`${post.id}:${activeVideoSrc}`}
                        controls
                        autoPlay
                        playsInline
                        preload="metadata"
                        poster={showPoster ? activePosterSrc : undefined}
                        src={activeVideoSrc}
                        onError={handleVideoError}
                        className="h-full w-full object-contain"
                      >
                        <track kind="captions" label="English" />
                      </video>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onPlayVideo?.(post.id)
                    }}
                    aria-label={`Play ${post.videoTitle || 'video'}`}
                    className="group relative block aspect-video w-full overflow-hidden bg-[#16181c] text-left"
                  >
                    {showPoster && activePosterSrc ? (
                      <img
                        src={activePosterSrc}
                        alt={post.videoTitle || `Video by ${post.authorName}`}
                        loading="lazy"
                        onError={handlePosterError}
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center bg-[#16181c]">
                        <Film className="size-8 text-[#71767b]" aria-hidden="true" />
                      </div>
                    )}

                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/85 via-black/35 to-transparent"
                    />

                    <span
                      aria-hidden="true"
                      className="absolute inset-0 m-auto flex size-12 items-center justify-center rounded-full bg-black/75 text-white ring-1 ring-white/25 transition-transform group-hover:scale-105"
                    >
                      <Play className="ml-0.5 size-5 fill-current" />
                    </span>

                    {(post.videoTitle || post.videoArtist) && (
                      <div className="pointer-events-none absolute right-14 bottom-2.5 left-3 min-w-0">
                        <p className="truncate text-[12.5px] font-semibold text-white">
                          {post.videoTitle || post.videoArtist}
                        </p>
                        {post.videoArtist && post.videoTitle && (
                          <p className="truncate text-[11.5px] text-white/75">
                            {post.videoArtist}
                            {post.videoResolution ? ` · ${post.videoResolution}` : ''}
                          </p>
                        )}
                      </div>
                    )}

                    {post.videoDuration && (
                      <span className="absolute right-2.5 bottom-2.5 rounded-md bg-black/85 px-1.5 py-0.5 text-[11px] font-semibold text-white tabular-nums">
                        {post.videoDuration}
                      </span>
                    )}
                  </button>
                )}
              </div>
            ) : showPhoto && activePhotoSrc ? (
              <button
                type="button"
                onClick={() => onOpenPost(post.id)}
                className="mt-2.5 block w-full overflow-hidden rounded-2xl border border-[#2f3336] bg-[#16181c]"
              >
                <img
                  src={activePhotoSrc}
                  alt={post.subject || `Photo by ${post.authorName}`}
                  loading="lazy"
                  onError={handlePhotoError}
                  className="max-h-[420px] w-full object-cover"
                />
              </button>
            ) : null}
          </>
        )}

        {/* Clean X-native bottom action row: Reply | Like | Share */}
        <div className="mt-2 flex max-w-[300px] items-center justify-between pr-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              if (isLocked) {
                onOpenProfile(post.authorHandle)
              } else {
                onOpenPost(post.id)
              }
            }}
            aria-label={`Reply to ${post.authorName}, ${post.commentsCount} replies`}
            className="-ml-2 inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-2 text-[13px] text-[#71767b] tabular-nums transition-colors hover:bg-[#1d9bf0]/10 hover:text-[#1d9bf0]"
          >
            <MessageCircle className="size-[17px]" aria-hidden="true" />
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
            className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-2 text-[13px] tabular-nums transition-colors ${
              post.likedByMe
                ? 'text-[#f91880]'
                : 'text-[#71767b] hover:bg-[#f91880]/10 hover:text-[#f91880]'
            }`}
          >
            <Heart
              className={`size-[17px] ${post.likedByMe ? 'fill-current' : ''}`}
              aria-hidden="true"
            />
            <span>{post.likesCount}</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onShare(post)
            }}
            aria-label={`Share post by ${post.authorName}`}
            className="inline-flex min-h-[34px] items-center rounded-full px-2 text-[#71767b] transition-colors hover:bg-[#1d9bf0]/10 hover:text-[#1d9bf0]"
          >
            <Share className="size-[17px]" aria-hidden="true" />
          </button>
        </div>
      </div>
    </article>
  )
}
