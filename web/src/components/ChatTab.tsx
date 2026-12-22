import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  ArrowUp,
  ChevronLeft,
  Lock,
  MessageCircle,
  Search,
  ShieldCheck,
  SquarePen,
  X,
} from 'lucide-react'
import type {
  AuthSessionView,
  ChatContact,
  ChatConversationSummary,
  DecryptedChatMessage,
} from '@/lib/types'

interface ChatTabProps {
  session: AuthSessionView | null
  isSubscribed: boolean
  contacts: ChatContact[]
  conversations: ChatConversationSummary[]
  decryptedByMessageId: Record<string, DecryptedChatMessage>
  selectedPeerHandle: string | null
  onSelectPeer: (handle: string | null) => void
  loading: boolean
  onSendMessage: (peer: ChatContact, plaintext: string) => Promise<void>
  onStartChatByHandle: (handle: string) => Promise<void>
  onOpenProfile: (handle: string) => void
  onNeedAuth: () => void
  onNeedSubscribe: () => void
}

function formatMessageTime(iso: string): string {
  const date = new Date(iso)
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

export function ChatTab({
  session,
  isSubscribed,
  contacts,
  conversations,
  decryptedByMessageId,
  selectedPeerHandle,
  onSelectPeer,
  loading,
  onSendMessage,
  onStartChatByHandle,
  onOpenProfile,
  onNeedAuth,
  onNeedSubscribe,
}: ChatTabProps) {
  const messageInputId = useId()
  const searchInputId = useId()
  const [searchQuery, setSearchQuery] = useState('')
  const [newChatOpen, setNewChatOpen] = useState(false)
  const [newHandleInput, setNewHandleInput] = useState('')
  const [openingNewChat, setOpeningNewChat] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [inspectCiphertext, setInspectCiphertext] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openedHandles, setOpenedHandles] = useState<Set<string>>(() => new Set())
  const scrollEndRef = useRef<HTMLDivElement>(null)

  const orderedConversations = useMemo(() => {
    const byHandle = new Map(conversations.map((c) => [c.peer.handle.toLowerCase(), c]))
    const merged: ChatConversationSummary[] = []
    for (const conv of conversations) {
      merged.push(conv)
    }
    for (const contact of contacts) {
      if (!byHandle.has(contact.handle.toLowerCase())) {
        merged.push({ peer: contact, messages: [], lastMessageAt: null })
      }
    }
    return merged
  }, [contacts, conversations])

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return orderedConversations
    return orderedConversations.filter((conv) => {
      if (conv.peer.displayName.toLowerCase().includes(q)) return true
      if (conv.peer.handle.toLowerCase().includes(q)) return true
      const lastMsg = conv.messages[conv.messages.length - 1]
      const text = lastMsg ? decryptedByMessageId[lastMsg.id]?.plaintext : ''
      return Boolean(text && text.toLowerCase().includes(q))
    })
  }, [orderedConversations, searchQuery, decryptedByMessageId])

  const activeConversation = useMemo(() => {
    if (!selectedPeerHandle) return null
    return (
      orderedConversations.find(
        (c) => c.peer.handle.toLowerCase() === selectedPeerHandle.toLowerCase(),
      ) ?? null
    )
  }, [orderedConversations, selectedPeerHandle])

  useEffect(() => {
    if (!selectedPeerHandle) return
    const key = selectedPeerHandle.toLowerCase()
    setOpenedHandles((prev) => {
      if (prev.has(key)) return prev
      const next = new Set(prev)
      next.add(key)
      return next
    })
    setError(null)
  }, [selectedPeerHandle])

  useEffect(() => {
    if (isSubscribed) {
      setError(null)
    }
  }, [isSubscribed])

  useEffect(() => {
    if (activeConversation) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }
  }, [activeConversation?.messages.length, selectedPeerHandle])

  if (!session) {
    return (
      <div className="mx-auto flex h-full w-full max-w-md flex-col items-center justify-center px-6 pb-24 text-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-[var(--surface-elevated)] text-[var(--ink-primary)]">
          <Lock className="size-5" aria-hidden="true" />
        </span>
        <h2 className="mt-4 text-[18px] font-semibold tracking-tight">Private Messages</h2>
        <p className="mt-1.5 text-[14px] leading-relaxed text-[var(--ink-secondary)]">
          Sign in with Apple or Passkey for end-to-end encrypted chats locked directly on your device.
        </p>
        <button
          type="button"
          onClick={onNeedAuth}
          className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--ink-primary)] px-6 text-[14px] font-medium text-[var(--ink-inverse)] transition-opacity hover:opacity-90"
        >
          Continue to Chat
        </button>
      </div>
    )
  }

  const handleSubmit = async (event: FormEvent, peer: ChatContact) => {
    event.preventDefault()
    const text = draft.trim()
    if (!text) return
    setError(null)
    setSending(true)
    try {
      await onSendMessage(peer, text)
      setDraft('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Message could not be sent right now.')
    } finally {
      setSending(false)
    }
  }

  const handleStartDirectChat = async (rawHandle: string) => {
    const clean = rawHandle.trim().replace(/^@+/, '')
    if (!clean || openingNewChat) return
    setOpeningNewChat(true)
    try {
      await onStartChatByHandle(`@${clean}`)
      setNewHandleInput('')
      setNewChatOpen(false)
    } finally {
      setOpeningNewChat(false)
    }
  }

  const renderInbox = () => (
    <section
      aria-label="Messages inbox"
      className="flex h-full min-h-0 flex-col bg-[var(--surface-app)]"
    >
      {/* Headerless native search + quick new chat bar at y=0 */}
      <div
        className="shrink-0 border-b border-white/10 px-3.5 pb-2"
        style={{ paddingTop: 'max(0.625rem, env(safe-area-inset-top, 0px))' }}
      >
        <div className="flex items-center gap-2">
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search
              className="pointer-events-none absolute left-3 size-4 text-[#8e8e98]"
              aria-hidden="true"
            />
            <label htmlFor={searchInputId} className="visually-hidden">
              Search conversations
            </label>
            <input
              id={searchInputId}
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search chats"
              autoComplete="off"
              className="min-h-[36px] w-full rounded-full bg-[#121214] pr-8 pl-9 text-[14px] text-white placeholder:text-[#8e8e98] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 inline-flex size-6 items-center justify-center rounded-full text-[#8e8e98] hover:text-white"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setNewChatOpen((prev) => !prev)}
            aria-expanded={newChatOpen}
            aria-label="New encrypted chat"
            className={`inline-flex size-9 shrink-0 items-center justify-center rounded-full border transition-colors ${
              newChatOpen
                ? 'border-white/30 bg-white text-black'
                : 'border-white/12 bg-[#121214] text-white hover:border-white/25'
            }`}
          >
            <SquarePen className="size-4" aria-hidden="true" />
          </button>
        </div>

        {newChatOpen && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void handleStartDirectChat(newHandleInput)
            }}
            className="mt-2 flex flex-col gap-2 rounded-2xl border border-white/10 bg-[#0b0b0c] p-2.5"
          >
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newHandleInput}
                onChange={(e) => setNewHandleInput(e.target.value)}
                placeholder="Message @handle (e.g. @zo)"
                autoComplete="off"
                className="min-h-[34px] min-w-0 flex-1 rounded-full border border-white/10 bg-black px-3 text-[13px] text-white placeholder:text-[#8e8e98] focus:border-white/30 focus:outline-none"
              />
              <button
                type="submit"
                disabled={openingNewChat || !newHandleInput.trim()}
                className="inline-flex min-h-[34px] shrink-0 items-center rounded-full bg-white px-3 text-[12px] font-semibold text-black disabled:opacity-35"
              >
                Open
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {['@zo', '@mia', '@kai', '@alex'].map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => void handleStartDirectChat(h)}
                  className="rounded-full border border-white/10 bg-[#141417] px-2.5 py-1 text-[11.5px] font-medium text-white/85 hover:border-white/25 hover:text-white"
                >
                  {h}
                </button>
              ))}
            </div>
          </form>
        )}
      </div>

      {/* Edge-to-edge Telegram/iMessage conversation list */}
      <div className="forever-scroller min-h-0 flex-1 overflow-y-auto pb-24 @[44rem]:pb-4">
        {loading && orderedConversations.length === 0 ? (
          <div className="divide-y divide-white/[0.08]">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-3 px-3.5 py-2.5">
                <div className="size-11 shrink-0 animate-pulse rounded-full bg-[#121214]" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-32 animate-pulse rounded bg-[#121214]" />
                  <div className="h-3 w-48 animate-pulse rounded bg-[#121214]" />
                </div>
              </div>
            ))}
          </div>
        ) : filteredConversations.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-12 text-center">
            <MessageCircle className="size-7 text-[#8e8e98] opacity-70" aria-hidden="true" />
            <p className="mt-2.5 text-[14px] font-semibold">
              {searchQuery ? 'No matching chats' : 'No conversations yet'}
            </p>
          </div>
        ) : (
          <ul role="list" className="w-full">
            {filteredConversations.map((conv) => {
              const handleKey = conv.peer.handle.toLowerCase()
              const lastMsg = conv.messages[conv.messages.length - 1]
              const decryptedLast = lastMsg ? decryptedByMessageId[lastMsg.id] : undefined
              const preview = !lastMsg
                ? conv.peer.bio
                : decryptedLast?.plaintext
                  ? decryptedLast.plaintext
                  : decryptedLast?.decryptFailed
                    ? 'Encrypted message'
                    : 'Decrypting on device...'
              const isSelected = activeConversation?.peer.handle.toLowerCase() === handleKey
              const hasUnread = conv.messages.length > 0 && !openedHandles.has(handleKey) && !isSelected

              return (
                <li
                  key={conv.peer.handle}
                  className="relative after:pointer-events-none after:absolute after:right-0 after:bottom-0 after:left-[68px] after:h-px after:bg-white/[0.08] last:after:hidden"
                >
                  <button
                    type="button"
                    onClick={() => onSelectPeer(conv.peer.handle)}
                    className={`flex min-h-[64px] w-full items-center gap-3 px-3.5 py-2 text-left transition-colors ${
                      isSelected
                        ? 'bg-[#121214]'
                        : 'hover:bg-white/[0.03] active:bg-[#121214]'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <span
                        aria-hidden="true"
                        className="flex size-11 items-center justify-center rounded-full border border-white/12 bg-[#161618] text-[15px] font-semibold text-white"
                      >
                        {conv.peer.displayName.slice(0, 1).toUpperCase()}
                      </span>
                      {conv.peer.online && (
                        <span
                          aria-hidden="true"
                          className="absolute right-0 bottom-0 size-2.5 rounded-full bg-emerald-500 ring-2 ring-black"
                        />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="truncate text-[14.5px] font-semibold tracking-tight text-white">
                          {conv.peer.displayName}
                        </p>
                        {lastMsg && (
                          <span className="shrink-0 text-[11.5px] text-[#8e8e98] tabular-nums">
                            {formatMessageTime(lastMsg.sentAt)}
                          </span>
                        )}
                      </div>

                      <div className="mt-0.5 flex min-w-0 items-center justify-between gap-2">
                        <p
                          className={`min-w-0 flex-1 truncate text-[13.5px] leading-snug ${
                            hasUnread ? 'font-medium text-white' : 'text-[#8e8e98]'
                          }`}
                        >
                          {preview}
                        </p>
                        {hasUnread && (
                          <span
                            aria-label="Unread messages"
                            className="size-2 shrink-0 rounded-full bg-[#2997ff]"
                          />
                        )}
                      </div>
                    </div>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </section>
  )

  const renderThread = (conv: ChatConversationSummary, mobileFullScreen: boolean) => (
    <section
      aria-label={`Conversation with ${conv.peer.displayName}`}
      data-chat-fullscreen={mobileFullScreen ? 'true' : undefined}
      className={
        mobileFullScreen
          ? 'absolute inset-0 z-40 flex flex-col bg-[var(--surface-app)] @[44rem]:static @[44rem]:z-auto @[44rem]:min-h-0 @[44rem]:flex-1'
          : 'flex min-h-0 flex-1 flex-col bg-[var(--surface-app)]'
      }
    >
      {/* Crisp 56px Telegram / iMessage frosted top bar */}
      <div
        className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--surface-app)]/92 backdrop-blur-xl"
        style={{ paddingTop: mobileFullScreen ? 'env(safe-area-inset-top, 0px)' : undefined }}
      >
        <div className="flex h-14 items-center justify-between gap-2 px-2 @[44rem]:px-4">
          <div className="flex min-w-0 items-center gap-1.5 @[44rem]:gap-2.5">
            <button
              type="button"
              onClick={() => onSelectPeer(null)}
              aria-label="Back to messages inbox"
              className="inline-flex min-h-[44px] min-w-[40px] shrink-0 items-center justify-center rounded-full text-[var(--accent)] transition-colors hover:bg-[var(--surface-elevated)] @[44rem]:hidden"
            >
              <ChevronLeft className="size-6 stroke-[2.2]" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => onOpenProfile(conv.peer.handle)}
              aria-label={`View profile for ${conv.peer.displayName}`}
              className="flex min-w-0 items-center gap-2 rounded-full pr-2 text-left transition-opacity hover:opacity-85"
            >
              <div className="relative shrink-0">
                <span
                  aria-hidden="true"
                  className="flex size-9 items-center justify-center rounded-full border border-white/12 bg-[#161618] text-[13px] font-semibold text-white"
                >
                  {conv.peer.displayName.slice(0, 1).toUpperCase()}
                </span>
                {conv.peer.online && (
                  <span
                    aria-hidden="true"
                    className="absolute right-0 bottom-0 size-2.5 rounded-full bg-emerald-500 ring-2 ring-black"
                  />
                )}
              </div>

              <div className="min-w-0">
                <h2 className="truncate text-[15px] leading-tight font-semibold tracking-tight text-white">
                  {conv.peer.displayName}
                </h2>
                <p className="truncate text-[11px] leading-tight text-[#8e8e98]">
                  {conv.peer.online ? 'online · encrypted' : 'encrypted'}
                </p>
              </div>
            </button>
          </div>

          <button
            type="button"
            aria-pressed={inspectCiphertext}
            aria-label={
              inspectCiphertext ? 'Hide encrypted payload verification' : 'Verify end-to-end encryption'
            }
            title="Verify end-to-end encryption"
            onClick={() => setInspectCiphertext((prev) => !prev)}
            className={`inline-flex min-h-[38px] min-w-[38px] shrink-0 items-center justify-center rounded-full transition-colors ${
              inspectCiphertext
                ? 'bg-[#0071e3]/14 text-[#0071e3] dark:bg-[#2997ff]/18 dark:text-[#2997ff]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {inspectCiphertext ? (
              <ShieldCheck className="size-[18px]" aria-hidden="true" />
            ) : (
              <Lock className="size-[17px]" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Edge-to-edge full-height message canvas */}
      <div className="forever-scroller flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-3.5 py-3">
        <div className="mx-auto mb-2 inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-elevated)]/85 px-3 py-1 text-[11px] text-[var(--ink-secondary)]">
          <Lock className="size-3 shrink-0 text-[var(--success)]" aria-hidden="true" />
          <span>End-to-end encrypted on this device</span>
        </div>

        {conv.messages.map((msg, idx) => {
          const isMine = msg.senderHandle.toLowerCase() === session.handle.toLowerCase()
          const prevMsg = idx > 0 ? conv.messages[idx - 1] : null
          const sameSenderAsPrev =
            prevMsg && prevMsg.senderHandle.toLowerCase() === msg.senderHandle.toLowerCase()
          const decoded = decryptedByMessageId[msg.id]
          const bodyText = decoded?.plaintext
            ? decoded.plaintext
            : decoded?.decryptFailed
              ? 'Locked with a different device key.'
              : 'Unlocking message...'

          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isMine ? 'items-end' : 'items-start'} ${
                sameSenderAsPrev ? 'mt-0' : 'mt-1.5'
              }`}
            >
              <div
                className={`max-w-[80%] rounded-[20px] px-3.5 py-2 text-[15px] leading-[1.35] ${
                  isMine
                    ? 'rounded-br-[5px] bg-[#0071e3] text-white'
                    : 'rounded-bl-[5px] bg-[var(--surface-elevated)] text-[var(--ink-primary)]'
                }`}
              >
                <div className="flex flex-wrap items-end gap-x-2.5">
                  <p className="min-w-0 whitespace-pre-wrap break-words">{bodyText}</p>
                  <span
                    className={`ml-auto shrink-0 text-[10px] leading-none tabular-nums ${
                      isMine ? 'text-white/75' : 'text-[var(--ink-secondary)]'
                    }`}
                  >
                    {formatMessageTime(msg.sentAt)}
                  </span>
                </div>
              </div>

              {inspectCiphertext && (
                <div className="mt-1 w-full max-w-[88%] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-2.5 text-[11px]">
                  <p className="flex items-center gap-1 font-medium text-[var(--success)]">
                    <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
                    <span>Stored on server as ciphertext only</span>
                  </p>
                  <div className="mt-1 flex flex-col gap-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                    <p className="break-all">
                      <strong className="text-[var(--ink-primary)]">ct:</strong>{' '}
                      <code>{msg.envelope.c.slice(0, 52)}...</code>
                    </p>
                    <p className="break-all">
                      <strong className="text-[var(--ink-primary)]">iv:</strong>{' '}
                      <code>{msg.envelope.i}</code> · {msg.envelope.r.length} keys
                    </p>
                  </div>
                </div>
              )}
            </div>
          )
        })}
        <div ref={scrollEndRef} />
      </div>

      {/* Pinned native bottom composer bar */}
      <form
        onSubmit={(e) => void handleSubmit(e, conv.peer)}
        className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-app)]/95 px-3 py-2.5 backdrop-blur-xl"
        style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom, 0px))' }}
      >
        {error && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-xl bg-rose-500/10 px-3 py-1.5 text-[12px] font-medium text-[var(--danger)]">
            <span role="alert">{error}</span>
            {!isSubscribed && (
              <button
                type="button"
                onClick={onNeedSubscribe}
                className="shrink-0 rounded-full bg-[var(--ink-primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ink-inverse)]"
              >
                Subscribe
              </button>
            )}
          </div>
        )}

        <div className="flex items-center gap-2">
          <label htmlFor={messageInputId} className="visually-hidden">
            Message {conv.peer.displayName}
          </label>
          <input
            id={messageInputId}
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Message"
            autoComplete="off"
            className="min-h-[40px] min-w-0 flex-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-4 text-[15px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] focus:border-[var(--border-strong)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending || draft.trim().length === 0}
            aria-label="Send encrypted message"
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-[#0071e3] text-white transition-opacity hover:opacity-90 disabled:opacity-35"
          >
            <ArrowUp className="size-5 stroke-[2.4]" aria-hidden="true" />
          </button>
        </div>
      </form>
    </section>
  )

  return (
    <div className="flex h-full min-h-0 w-full flex-col @[44rem]:flex-row @[44rem]:divide-x @[44rem]:divide-[var(--border-subtle)] @[44rem]:pb-[84px]">
      <div
        className={`${
          activeConversation ? 'hidden @[44rem]:flex' : 'flex'
        } min-h-0 flex-1 flex-col @[44rem]:w-[310px] @[44rem]:flex-none`}
      >
        {renderInbox()}
      </div>

      {activeConversation ? (
        renderThread(activeConversation, true)
      ) : orderedConversations[0] ? (
        <div className="hidden min-h-0 flex-1 @[44rem]:flex @[44rem]:flex-col">
          {renderThread(orderedConversations[0], false)}
        </div>
      ) : (
        <div className="hidden min-h-0 flex-1 items-center justify-center @[44rem]:flex">
          <p className="text-[14px] text-[var(--ink-secondary)]">Select a conversation</p>
        </div>
      )}
    </div>
  )
}
