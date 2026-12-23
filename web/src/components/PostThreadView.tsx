import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowUp, Film, Heart, Play, Share, Zap } from 'lucide-react'
import { ApiError, createPostComment, fetchPostComments } from '@/lib/api'
import type {
  AuthSessionView,
  BillingUsageResponse,
  BoostAmountCents,
  FeedComment,
  FeedPostView,
} from '@/lib/types'
import {
  BOOST_OPTIONS,
  formatCentsUsd,
  formatRelativeTime,
  getPostMediaSources,
} from './PostCard'
import { UserAvatar } from './UserAvatar'

interface PostThreadViewProps {
  postId: string
  initialPost: FeedPostView | null
  session: AuthSessionView | null
  isSubscribed: boolean
  onBack: () => void
  onOpenProfile: (handle: string) => void
  onLike: (postId: string) => Promise<void>
  onBoost?: (postId: string, amountCents: BoostAmountCents) => Promise<void>
  onShare: (post: FeedPostView) => void
  onCommentCreated: (postId: string, commentsCount: number, usage: BillingUsageResponse) => void
  onNeedSubscribe: (tab?: 'plans' | 'credits') => void
}

function formatFullTimestamp(iso: string): string {
  const date = new Date(iso)
  return date.toLocaleString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    month: 'short',
    day: 'numeric',
  })
}

export function PostThreadView({
  postId,
  initialPost,
  session,
  isSubscribed,
  onBack,
  onOpenProfile,
  onLike,
  onBoost,
  onShare,
  onCommentCreated,
  onNeedSubscribe,
}: PostThreadViewProps) {
  const replyInputId = useId()
  const [post, setPost] = useState<FeedPostView | null>(initialPost)
  const [comments, setComments] = useState<FeedComment[]>([])
  const [loading, setLoading] = useState(true)
  const [playingVideo, setPlayingVideo] = useState(false)
  const [boostMenuOpen, setBoostMenuOpen] = useState(false)
  const [boosting, setBoosting] = useState(false)
  const [failedPhotoSrc, setFailedPhotoSrc] = useState<string | null>(null)
  const [failedPosterSrc, setFailedPosterSrc] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (initialPost && initialPost.id === postId) {
      setPost((prev) =>
        prev
          ? {
              ...prev,
              likesCount: initialPost.likesCount,
              likedByMe: initialPost.likedByMe,
              boostsCount: Math.max(prev.boostsCount, initialPost.boostsCount),
              boostedCents: Math.max(prev.boostedCents, initialPost.boostedCents),
              commentsCount: Math.max(prev.commentsCount, initialPost.commentsCount),
            }
          : initialPost,
      )
    }
  }, [initialPost, postId])

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    setPlayingVideo(false)
    setBoostMenuOpen(false)
    setFailedPhotoSrc(null)
    setFailedPosterSrc(null)
    void fetchPostComments(postId)
      .then((res) => {
        if (!active) return
        setPost(res.post)
        setComments(res.comments)
      })
      .catch((err) => {
        if (!active) return
        setError(err instanceof Error ? err.message : 'Unable to load thread right now.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [postId])

  const handleSelectBoost = async (amountCents: BoostAmountCents) => {
    if (!activePost || !onBoost || boosting) return
    setBoosting(true)
    try {
      await onBoost(activePost.id, amountCents)
      setPost((prev) =>
        prev
          ? {
              ...prev,
              boostsCount: prev.boostsCount + 1,
              boostedCents: prev.boostedCents + amountCents,
            }
          : prev,
      )
      setBoostMenuOpen(false)
    } catch {
      setBoostMenuOpen(false)
    } finally {
      setBoosting(false)
    }
  }

  const handleSubmitReply = async (event: FormEvent) => {
    event.preventDefault()
    const text = draft.trim()
    if (!text || !session) return

    if (!isSubscribed) {
      onNeedSubscribe('plans')
      return
    }

    setError(null)
    setSubmitting(true)
    try {
      const res = await createPostComment(postId, text)
      setComments((prev) => [...prev, res.comment])
      setPost((prev) => (prev ? { ...prev, commentsCount: res.commentsCount } : prev))
      setDraft('')
      onCommentCreated(postId, res.commentsCount, res.usage)
      window.setTimeout(() => {
        endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
      }, 60)
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        onNeedSubscribe(isSubscribed ? 'credits' : 'plans')
      } else {
        setError(err instanceof Error ? err.message : 'Could not post reply right now.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const activePost = post
  const { videoSrc, posterSrc, photoSrc } = activePost
    ? getPostMediaSources(activePost)
    : { videoSrc: undefined, posterSrc: undefined, photoSrc: undefined }
  const showPhoto = Boolean(photoSrc && failedPhotoSrc !== photoSrc)
  const showPoster = Boolean(posterSrc && failedPosterSrc !== posterSrc)

  return (
    <section
      aria-label="Post thread"
      data-thread-fullscreen="true"
      className="absolute inset-0 z-40 flex flex-col bg-black text-[#e7e9ea]"
    >
      {/* Top header */}
      <header
        className="shrink-0 border-b border-[#2f3336] bg-black"
        style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
      >
        <div className="mx-auto flex h-[52px] w-full max-w-[600px] items-center gap-2 px-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-[#e7e9ea] transition-colors hover:bg-[#16181c]"
          >
            <ArrowLeft className="size-5" aria-hidden="true" />
          </button>
          <h2 className="text-[18px] font-bold tracking-tight text-[#e7e9ea]">Post</h2>
        </div>
      </header>

      {/* Scrollable parent post + vertical thread */}
      <div className="forever-scroller min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[600px]">
          {!activePost && loading ? (
            <div className="space-y-3 p-4">
              <div className="flex items-center gap-3">
                <div className="size-10 animate-pulse rounded-full bg-[#16181c]" />
                <div className="space-y-1.5">
                  <div className="h-3.5 w-28 animate-pulse rounded bg-[#16181c]" />
                  <div className="h-3 w-20 animate-pulse rounded bg-[#16181c]" />
                </div>
              </div>
              <div className="h-5 w-full animate-pulse rounded bg-[#16181c]" />
              <div className="h-5 w-4/5 animate-pulse rounded bg-[#16181c]" />
            </div>
          ) : !activePost ? (
            <div className="px-6 py-12 text-center">
              <p className="text-[15px] font-bold text-[#e7e9ea]">Post unavailable</p>
              <p className="mt-1 text-[13px] text-[#71767b]">
                {error || 'This post could not be loaded.'}
              </p>
            </div>
          ) : (
            <>
              <article className="border-b border-[#2f3336] px-4 pt-3.5 pb-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-3">
                    <button
                      type="button"
                      onClick={() => onOpenProfile(activePost.authorHandle)}
                      aria-label={`View profile for ${activePost.authorName}`}
                      className="shrink-0 rounded-full transition-opacity hover:opacity-85"
                    >
                      <UserAvatar
                        src={activePost.avatarUrl}
                        name={activePost.authorName}
                        size="md"
                      />
                    </button>
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onOpenProfile(activePost.authorHandle)}
                        className="block truncate text-[15px] leading-tight font-bold text-[#e7e9ea] hover:underline"
                      >
                        {activePost.authorName}
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenProfile(activePost.authorHandle)}
                        className="block truncate text-[14px] leading-tight text-[#71767b] hover:text-[#e7e9ea]"
                      >
                        {activePost.authorHandle}
                      </button>
                    </div>
                  </div>

                  {activePost.sourceLabel && (
                    <span className="shrink-0 rounded-md border border-[#2f3336] bg-[#16181c] px-2 py-0.5 text-[11px] font-medium text-[#71767b]">
                      {activePost.sourceLabel}
                    </span>
                  )}
                </div>

                {activePost.subject && (
                  <p className="mt-3 break-words text-[17px] leading-snug font-bold text-[#e7e9ea]">
                    {activePost.subject}
                  </p>
                )}

                {activePost.body && (
                  <p className="mt-2.5 whitespace-pre-line break-words text-[16px] leading-[1.45] text-[#e7e9ea]">
                    {activePost.body}
                  </p>
                )}

                {videoSrc ? (
                  <div className="mt-3 overflow-hidden rounded-2xl border border-[#2f3336] bg-[#16181c]">
                    {playingVideo ? (
                      <div className="relative aspect-video w-full bg-black">
                        <video
                          key={activePost.id}
                          controls
                          autoPlay
                          playsInline
                          preload="metadata"
                          poster={showPoster ? posterSrc : undefined}
                          src={videoSrc}
                          className="h-full w-full object-contain"
                        >
                          <track kind="captions" label="English" />
                        </video>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setPlayingVideo(true)}
                        aria-label={`Play ${activePost.videoTitle || 'video'}`}
                        className="group relative block aspect-video w-full overflow-hidden bg-[#16181c] text-left"
                      >
                        {showPoster ? (
                          <img
                            src={posterSrc}
                            alt={activePost.videoTitle || `Video by ${activePost.authorName}`}
                            onError={() => setFailedPosterSrc(posterSrc ?? null)}
                            className="h-full w-full object-cover"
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
                        {activePost.videoDuration && (
                          <span className="absolute right-2.5 bottom-2.5 rounded-md bg-black/85 px-1.5 py-0.5 text-[11px] font-semibold text-white tabular-nums">
                            {activePost.videoDuration}
                          </span>
                        )}
                      </button>
                    )}
                  </div>
                ) : showPhoto && photoSrc ? (
                  <div className="mt-3 overflow-hidden rounded-2xl border border-[#2f3336] bg-[#16181c]">
                    <img
                      src={photoSrc}
                      alt={activePost.subject || `Photo by ${activePost.authorName}`}
                      onError={() => setFailedPhotoSrc(photoSrc)}
                      className="max-h-[480px] w-full object-cover"
                    />
                  </div>
                ) : null}

                <p className="mt-3 text-[13px] text-[#71767b]">
                  {formatFullTimestamp(activePost.createdAt)}
                </p>

                {/* Stats & action bar */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#2f3336] pt-2.5">
                  <div className="flex items-center gap-3 text-[13px] text-[#71767b] tabular-nums">
                    <span>
                      <strong className="font-bold text-[#e7e9ea]">{comments.length}</strong>{' '}
                      {comments.length === 1 ? 'Reply' : 'Replies'}
                    </span>
                    <span>
                      <strong className="font-bold text-[#e7e9ea]">{activePost.likesCount}</strong>{' '}
                      {activePost.likesCount === 1 ? 'Like' : 'Likes'}
                    </span>
                    {activePost.boostedCents > 0 && (
                      <span className="text-amber-400">
                        <strong className="font-bold">
                          {formatCentsUsd(activePost.boostedCents)}
                        </strong>{' '}
                        Boosted
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    {!activePost.isOwnPost && onBoost && (
                      <div className="relative inline-flex items-center">
                        {boostMenuOpen && (
                          <div
                            role="group"
                            aria-label="Boost amount"
                            className="absolute right-0 bottom-full z-20 mb-1.5 inline-flex items-center gap-1 rounded-full border border-[#2f3336] bg-[#16181c] p-1 shadow-xl"
                          >
                            {BOOST_OPTIONS.map((opt) => (
                              <button
                                key={opt.cents}
                                type="button"
                                disabled={boosting}
                                onClick={() => void handleSelectBoost(opt.cents)}
                                className="rounded-full px-2.5 py-1 text-[12px] font-bold text-[#e7e9ea] tabular-nums transition-colors hover:bg-[#eff3f4] hover:text-black disabled:opacity-45"
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        )}
                        <button
                          type="button"
                          aria-expanded={boostMenuOpen}
                          aria-label="Boost post"
                          onClick={() => setBoostMenuOpen((prev) => !prev)}
                          className={`inline-flex size-9 items-center justify-center rounded-full transition-colors ${
                            activePost.boostedCents > 0 || boostMenuOpen
                              ? 'text-amber-400 hover:bg-amber-400/10'
                              : 'text-[#71767b] hover:bg-amber-400/10 hover:text-amber-400'
                          }`}
                        >
                          <Zap
                            className={`size-[18px] ${activePost.boostedCents > 0 ? 'fill-current' : ''}`}
                            aria-hidden="true"
                          />
                        </button>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => void onLike(activePost.id)}
                      aria-pressed={Boolean(activePost.likedByMe)}
                      aria-label={activePost.likedByMe ? 'Unlike post' : 'Like post'}
                      className={`inline-flex size-9 items-center justify-center rounded-full transition-colors ${
                        activePost.likedByMe
                          ? 'text-[#f91880]'
                          : 'text-[#71767b] hover:bg-[#f91880]/10 hover:text-[#f91880]'
                      }`}
                    >
                      <Heart
                        className={`size-[18px] ${activePost.likedByMe ? 'fill-current' : ''}`}
                        aria-hidden="true"
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => onShare(activePost)}
                      aria-label="Share post"
                      className="inline-flex size-9 items-center justify-center rounded-full text-[#71767b] transition-colors hover:bg-[#1d9bf0]/10 hover:text-[#1d9bf0]"
                    >
                      <Share className="size-[18px]" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </article>

              {/* Replies thread */}
              {loading && comments.length === 0 ? (
                <div className="divide-y divide-[#2f3336]">
                  {[0, 1].map((i) => (
                    <div key={i} className="flex gap-3 px-4 py-3.5">
                      <div className="size-9 shrink-0 animate-pulse rounded-full bg-[#16181c]" />
                      <div className="flex-1 space-y-2">
                        <div className="h-3 w-28 animate-pulse rounded bg-[#16181c]" />
                        <div className="h-3.5 w-full animate-pulse rounded bg-[#16181c]" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : comments.length === 0 ? (
                <div className="px-6 py-10 text-center">
                  <p className="text-[14px] text-[#71767b]">
                    No replies yet. Start the conversation below.
                  </p>
                </div>
              ) : (
                <ul role="list" className="divide-y divide-[#2f3336]">
                  {comments.map((comment) => (
                    <li key={comment.id} className="flex items-start gap-3 px-4 py-3">
                      <button
                        type="button"
                        onClick={() => onOpenProfile(comment.authorHandle)}
                        aria-label={`View profile for ${comment.authorName}`}
                        className="mt-0.5 shrink-0 self-start rounded-full transition-opacity hover:opacity-85"
                      >
                        <UserAvatar src={comment.avatarUrl} name={comment.authorName} size="sm" />
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1 leading-tight">
                          <button
                            type="button"
                            onClick={() => onOpenProfile(comment.authorHandle)}
                            className="truncate text-[14px] font-bold text-[#e7e9ea] hover:underline"
                          >
                            {comment.authorName}
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenProfile(comment.authorHandle)}
                            className="truncate text-[13px] text-[#71767b] hover:text-[#e7e9ea]"
                          >
                            {comment.authorHandle}
                          </button>
                          <span className="shrink-0 text-[13px] text-[#71767b]">
                            · {formatRelativeTime(comment.createdAt)}
                          </span>
                        </div>
                        <p className="mt-1 whitespace-pre-line break-words text-[15px] leading-[1.4] text-[#e7e9ea]">
                          {comment.body}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <div ref={endRef} />
            </>
          )}
        </div>
      </div>

      {/* Pinned native bottom reply composer */}
      <form
        onSubmit={(e) => void handleSubmitReply(e)}
        className="shrink-0 border-t border-[#2f3336] bg-black px-3 py-2.5"
        style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom, 0px))' }}
      >
        <div className="mx-auto w-full max-w-[600px]">
          {error && (
            <p role="alert" className="mb-2 text-[12.5px] font-medium text-[#f4212e]">
              {error}
            </p>
          )}

          {session && (
            <div className="flex items-center gap-2">
              <label htmlFor={replyInputId} className="visually-hidden">
                Reply to {activePost?.authorHandle || 'post'}
              </label>
              <input
                id={replyInputId}
                type="text"
                maxLength={1000}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={`Post your reply`}
                autoComplete="off"
                className="min-h-[40px] min-w-0 flex-1 rounded-full border border-[#2f3336] bg-[#16181c] px-4 text-[15px] text-[#e7e9ea] placeholder:text-[#71767b] focus:border-[#1d9bf0] focus:outline-none"
              />
              <button
                type="submit"
                disabled={submitting || draft.trim().length === 0}
                aria-label="Send reply"
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-[#1d9bf0] text-white transition-opacity hover:opacity-90 disabled:opacity-35"
              >
                <ArrowUp className="size-5 stroke-[2.4]" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </form>
    </section>
  )
}
