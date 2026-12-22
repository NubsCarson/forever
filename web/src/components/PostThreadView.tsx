import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ArrowUp, ChevronLeft, Film, Heart, Play, Share, Zap } from 'lucide-react'
import { ApiError, createPostComment, fetchPostComments } from '@/lib/api'
import type {
  AuthSessionView,
  BillingUsageResponse,
  BoostAmountCents,
  FeedComment,
  FeedPost,
} from '@/lib/types'
import { formatCentsUsd, formatRelativeTime } from './PostCard'
import { UserAvatar } from './UserAvatar'

const BOOST_OPTIONS: readonly { label: string; cents: BoostAmountCents }[] = [
  { label: '$0.25', cents: 25 },
  { label: '$1', cents: 100 },
  { label: '$5', cents: 500 },
]

interface PostThreadViewProps {
  postId: string
  initialPost: FeedPost | null
  session: AuthSessionView | null
  isSubscribed: boolean
  onBack: () => void
  onOpenProfile: (handle: string) => void
  onLike: (postId: string) => Promise<void>
  onBoost?: (postId: string, amountCents: BoostAmountCents) => Promise<void>
  onShare: (post: FeedPost) => void
  onCommentCreated: (postId: string, commentsCount: number, usage: BillingUsageResponse) => void
  onNeedAuth: () => void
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
  onNeedAuth,
  onNeedSubscribe,
}: PostThreadViewProps) {
  const replyInputId = useId()
  const [post, setPost] = useState<FeedPost | null>(initialPost)
  const [comments, setComments] = useState<FeedComment[]>([])
  const [loading, setLoading] = useState(true)
  const [playingVideo, setPlayingVideo] = useState(false)
  const [boostMenuOpen, setBoostMenuOpen] = useState(false)
  const [boosting, setBoosting] = useState(false)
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
    if (!text) return
    if (!session) {
      onNeedAuth()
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
        setError(err.message)
        onNeedSubscribe(isSubscribed ? 'credits' : 'plans')
      } else {
        setError(err instanceof Error ? err.message : 'Could not post reply right now.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const activePost = post
  const posterSrc = activePost?.videoPosterUrl || activePost?.mediaUrl

  return (
    <section
      aria-label="Post thread"
      data-thread-fullscreen="true"
      className="absolute inset-0 z-40 flex flex-col bg-black text-[#f5f5f7]"
    >
      {/* Slim native iOS frosted back header */}
      <header
        className="shrink-0 border-b border-white/10 bg-black/90 backdrop-blur-xl"
        style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
      >
        <div className="flex h-12 items-center gap-2 px-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="inline-flex min-h-[40px] items-center gap-0.5 rounded-full pr-3 pl-1.5 text-[15px] font-medium text-[#2997ff] transition-colors hover:bg-white/[0.06]"
          >
            <ChevronLeft className="size-5 stroke-[2.2]" aria-hidden="true" />
            <span>Post</span>
          </button>
        </div>
      </header>

      {/* Scrollable parent post + vertical thread of replies */}
      <div className="forever-scroller min-h-0 flex-1 overflow-y-auto">
        {!activePost && loading ? (
          <div className="space-y-3 p-4">
            <div className="flex items-center gap-3">
              <div className="size-10 animate-pulse rounded-full bg-[#121214]" />
              <div className="space-y-1.5">
                <div className="h-3.5 w-28 animate-pulse rounded bg-[#121214]" />
                <div className="h-3 w-20 animate-pulse rounded bg-[#121214]" />
              </div>
            </div>
            <div className="h-5 w-full animate-pulse rounded bg-[#121214]" />
            <div className="h-5 w-4/5 animate-pulse rounded bg-[#121214]" />
          </div>
        ) : !activePost ? (
          <div className="px-6 py-12 text-center">
            <p className="text-[15px] font-semibold">Post unavailable</p>
            <p className="mt-1 text-[13px] text-[#8e8e98]">{error || 'This post could not be loaded.'}</p>
          </div>
        ) : (
          <>
            {/* Full parent post */}
            <article className="border-b border-white/10 px-4 pt-3.5 pb-3">
              <div className="flex items-center gap-3">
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
                    className="size-10 text-[14px]"
                  />
                </button>
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => onOpenProfile(activePost.authorHandle)}
                    className="block truncate text-[15px] leading-tight font-semibold text-white hover:underline"
                  >
                    {activePost.authorName}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenProfile(activePost.authorHandle)}
                    className="block truncate text-[13px] leading-tight text-[#8e8e98] hover:text-white/80"
                  >
                    {activePost.authorHandle}
                  </button>
                </div>
              </div>

              <p className="mt-3 whitespace-pre-wrap text-[16px] leading-[1.45] text-[#f5f5f7]">
                {activePost.body}
              </p>

              {activePost.videoUrl ? (
                <div className="mt-3 overflow-hidden rounded-2xl border border-white/10 bg-[#0b0b0c]">
                  {playingVideo ? (
                    <div className="relative aspect-video w-full bg-black">
                      <video
                        key={activePost.id}
                        controls
                        autoPlay
                        playsInline
                        preload="metadata"
                        poster={posterSrc}
                        src={activePost.videoUrl}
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
                      className="group relative block aspect-video w-full overflow-hidden bg-[#0b0b0c] text-left"
                    >
                      {posterSrc ? (
                        <img
                          src={posterSrc}
                          alt={activePost.videoTitle || `Video by ${activePost.authorName}`}
                          className="h-full w-full object-cover"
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
                      {activePost.videoDuration && (
                        <span className="absolute right-2.5 bottom-2.5 rounded-md bg-black/80 px-1.5 py-0.5 text-[11px] font-medium text-white tabular-nums">
                          {activePost.videoDuration}
                        </span>
                      )}
                    </button>
                  )}
                </div>
              ) : activePost.mediaUrl ? (
                <div className="mt-3 overflow-hidden rounded-2xl border border-white/10 bg-[#0b0b0c]">
                  <img
                    src={activePost.mediaUrl}
                    alt={`Attachment shared by ${activePost.authorName}`}
                    className="aspect-video w-full object-cover"
                  />
                </div>
              ) : null}

              <p className="mt-3 text-[12px] text-[#8e8e98]">
                {formatFullTimestamp(activePost.createdAt)}
              </p>

              {/* Stats & action bar */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5">
                <div className="flex items-center gap-2.5 text-[13px] text-[#8e8e98] tabular-nums">
                  <span>
                    <strong className="font-semibold text-white">{comments.length}</strong>{' '}
                    {comments.length === 1 ? 'Reply' : 'Replies'}
                  </span>
                  <span>·</span>
                  <span>
                    <strong className="font-semibold text-white">{activePost.likesCount}</strong>{' '}
                    {activePost.likesCount === 1 ? 'Like' : 'Likes'}
                  </span>
                  {activePost.boostedCents > 0 && (
                    <>
                      <span>·</span>
                      <span className="text-amber-300">
                        <strong className="font-semibold">
                          {formatCentsUsd(activePost.boostedCents)}
                        </strong>{' '}
                        Boosted
                      </span>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1">
                  {!activePost.isOwnPost && onBoost && (
                    <div className="inline-flex items-center">
                      {boostMenuOpen && (
                        <div
                          role="group"
                          aria-label="Boost amount"
                          className="mr-1 inline-flex items-center gap-0.5 rounded-full border border-white/15 bg-[#121214]/98 p-0.5 shadow-lg"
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
                      <button
                        type="button"
                        aria-expanded={boostMenuOpen}
                        aria-label="Boost post"
                        onClick={() => setBoostMenuOpen((prev) => !prev)}
                        className={`inline-flex size-9 items-center justify-center rounded-full transition-colors ${
                          activePost.boostedCents > 0 || boostMenuOpen
                            ? 'text-amber-300 hover:bg-amber-400/10'
                            : 'text-[#8e8e98] hover:bg-white/[0.06] hover:text-white'
                        }`}
                      >
                        <Zap
                          className={`size-[17px] ${activePost.boostedCents > 0 ? 'fill-current' : ''}`}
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
                        ? 'text-rose-400'
                        : 'text-[#8e8e98] hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <Heart
                      className={`size-[17px] ${activePost.likedByMe ? 'fill-current' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => onShare(activePost)}
                    aria-label="Share post"
                    className="inline-flex size-9 items-center justify-center rounded-full text-[#8e8e98] transition-colors hover:bg-white/[0.06] hover:text-white"
                  >
                    <Share className="size-[17px]" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </article>

            {/* Replies thread */}
            {loading && comments.length === 0 ? (
              <div className="divide-y divide-white/[0.08]">
                {[0, 1].map((i) => (
                  <div key={i} className="flex gap-3 px-4 py-3.5">
                    <div className="size-8 shrink-0 animate-pulse rounded-full bg-[#121214]" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3 w-28 animate-pulse rounded bg-[#121214]" />
                      <div className="h-3.5 w-full animate-pulse rounded bg-[#121214]" />
                    </div>
                  </div>
                ))}
              </div>
            ) : comments.length === 0 ? (
              <div className="px-6 py-10 text-center">
                <p className="text-[14px] font-medium text-[#8e8e98]">
                  No replies yet. Start the conversation below.
                </p>
              </div>
            ) : (
              <ul role="list" className="divide-y divide-white/[0.08]">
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
                      <div className="flex min-w-0 items-baseline gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenProfile(comment.authorHandle)}
                          className="truncate text-[13.5px] font-semibold text-white hover:underline"
                        >
                          {comment.authorName}
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenProfile(comment.authorHandle)}
                          className="truncate text-[12.5px] text-[#8e8e98] hover:text-white/80"
                        >
                          {comment.authorHandle}
                        </button>
                        <span className="shrink-0 text-[12px] text-[#8e8e98]">
                          · {formatRelativeTime(comment.createdAt)}
                        </span>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap text-[14.5px] leading-[1.4] text-[#f5f5f7]">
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

      {/* Pinned native bottom reply composer */}
      <form
        onSubmit={(e) => void handleSubmitReply(e)}
        className="shrink-0 border-t border-white/10 bg-black/95 px-3 py-2.5 backdrop-blur-xl"
        style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom, 0px))' }}
      >
        {error && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-xl bg-rose-500/12 px-3 py-1.5 text-[12px] font-medium text-rose-300">
            <span role="alert">{error}</span>
            {!isSubscribed && session && (
              <button
                type="button"
                onClick={() => onNeedSubscribe('plans')}
                className="shrink-0 rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-black"
              >
                Subscribe
              </button>
            )}
          </div>
        )}

        {!session ? (
          <button
            type="button"
            onClick={onNeedAuth}
            className="flex min-h-[40px] w-full items-center justify-center rounded-full border border-white/15 bg-[#121214] text-[13px] font-semibold text-white transition-colors hover:bg-[#1a1a1e]"
          >
            Sign in to reply to {activePost?.authorHandle || 'this post'}
          </button>
        ) : (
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
              placeholder={`Reply to ${activePost?.authorHandle || 'post'}...`}
              autoComplete="off"
              className="min-h-[40px] min-w-0 flex-1 rounded-full border border-white/12 bg-[#0b0b0c] px-4 text-[14.5px] text-white placeholder:text-[#8e8e98] focus:border-white/30 focus:outline-none"
            />
            <button
              type="submit"
              disabled={submitting || draft.trim().length === 0}
              aria-label="Send reply"
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-white text-black transition-opacity hover:opacity-90 disabled:opacity-30"
            >
              <ArrowUp className="size-5 stroke-[2.4]" aria-hidden="true" />
            </button>
          </div>
        )}
      </form>
    </section>
  )
}
