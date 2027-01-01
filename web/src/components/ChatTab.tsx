import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  ArrowLeft,
  ArrowUp,
  Lock,
  MessageCircle,
  Search,
  ShieldCheck,
  SquarePen,
  X,
} from 'lucide-react'
import { isValidX25519PubHex } from '@shared/crypto'
import type {
  AuthSessionView,
  ChatContact,
  ChatConversationSummary,
  DecryptedChatMessage,
} from '@/lib/types'
import { UserAvatar } from './UserAvatar'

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
  const [showPrivacyNote, setShowPrivacyNote] = useState(false)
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
    setShowPrivacyNote(false)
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
    return null
  }

  const handleSubmit = async (event: FormEvent, peer: ChatContact) => {
    event.preventDefault()
    const text = draft.trim()
    if (!text) return
    if (!isValidX25519PubHex(peer.dmPublicKeyHex)) {
      setError(`${peer.displayName} needs to sign in once before receiving encrypted messages.`)
      return
    }
    if (!isSubscribed) {
      onNeedSubscribe()
      return
    }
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
      className="flex h-full min-h-0 flex-col bg-black"
    >
      {/* Top search + new chat bar */}
      <div
        className="shrink-0 border-b border-[#2f3336] bg-black px-3.5 pb-2.5"
        style={{ paddingTop: 'max(0.625rem, env(safe-area-inset-top, 0px))' }}
      >
        <div className="flex items-center gap-2">
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search
              className="pointer-events-none absolute left-3.5 size-4 text-[#71767b]"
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
              placeholder="Search messages"
              autoComplete="off"
              className="min-h-[38px] w-full rounded-full border border-[#2f3336] bg-[#16181c] pr-8 pl-9 text-[14px] text-[#e7e9ea] placeholder:text-[#71767b] focus:border-[#1d9bf0] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 inline-flex size-6 items-center justify-center rounded-full text-[#71767b] hover:text-[#e7e9ea]"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setNewChatOpen((prev) => !prev)}
            aria-expanded={newChatOpen}
            aria-label="New message"
            className={`inline-flex size-9 shrink-0 items-center justify-center rounded-full border transition-colors ${
              newChatOpen
                ? 'border-[#eff3f4] bg-[#eff3f4] text-black'
                : 'border-[#2f3336] bg-[#16181c] text-[#e7e9ea] hover:border-[#71767b]'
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
            className="mt-2.5 flex items-center gap-2 rounded-2xl border border-[#2f3336] bg-[#16181c] p-2"
          >
            <input
              type="text"
              value={newHandleInput}
              onChange={(e) => setNewHandleInput(e.target.value)}
              placeholder="Message @handle"
              autoComplete="off"
              className="min-h-[36px] min-w-0 flex-1 rounded-full border border-[#2f3336] bg-black px-3.5 text-[13.5px] text-[#e7e9ea] placeholder:text-[#71767b] focus:border-[#1d9bf0] focus:outline-none"
            />
            <button
              type="submit"
              disabled={openingNewChat || !newHandleInput.trim()}
              className="inline-flex min-h-[36px] shrink-0 items-center rounded-full bg-[#eff3f4] px-3.5 text-[13px] font-bold text-black disabled:opacity-35"
            >
              Open
            </button>
          </form>
        )}
      </div>

      {/* Edge-to-edge conversation list */}
      <div className="forever-scroller min-h-0 flex-1 overflow-y-auto">
        {loading && orderedConversations.length === 0 ? (
          <div className="divide-y divide-[#2f3336]">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-3 px-4 py-3">
                <div className="size-11 shrink-0 animate-pulse rounded-full bg-[#16181c]" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-32 animate-pulse rounded bg-[#16181c]" />
                  <div className="h-3 w-48 animate-pulse rounded bg-[#16181c]" />
                </div>
              </div>
            ))}
          </div>
        ) : filteredConversations.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-16 text-center">
            <MessageCircle className="size-8 text-[#71767b]" aria-hidden="true" />
            <p className="mt-3 text-[15px] font-bold text-[#e7e9ea]">
              {searchQuery ? 'No matching chats' : 'No messages yet'}
            </p>
            {!searchQuery && (
              <p className="mt-1 text-[13.5px] text-[#71767b]">
                Start a private chat with any @handle.
              </p>
            )}
          </div>
        ) : (
          <ul role="list" className="w-full divide-y divide-[#2f3336]">
            {filteredConversations.map((conv) => {
              const handleKey = conv.peer.handle.toLowerCase()
              const lastMsg = conv.messages[conv.messages.length - 1]
              const decryptedLast = lastMsg ? decryptedByMessageId[lastMsg.id] : undefined
              const preview = !lastMsg
                ? conv.peer.bio
                : decryptedLast?.plaintext
                  ? decryptedLast.plaintext
                  : decryptedLast?.decryptFailed
                    ? 'Private message'
                    : 'Loading message...'
              const isSelected = activeConversation?.peer.handle.toLowerCase() === handleKey
              const hasUnread =
                conv.messages.length > 0 && !openedHandles.has(handleKey) && !isSelected

              return (
                <li key={conv.peer.handle}>
                  <button
                    type="button"
                    onClick={() => onSelectPeer(conv.peer.handle)}
                    className={`flex min-h-[68px] w-full items-center gap-3 px-4 py-2.5 text-left transition-colors ${
                      isSelected ? 'bg-[#16181c]' : 'bg-black hover:bg-[#16181c]/70'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <UserAvatar
                        src={conv.peer.avatarUrl}
                        name={conv.peer.displayName}
                        size="lg"
                      />
                      {conv.peer.online && (
                        <span
                          aria-hidden="true"
                          className="absolute right-0 bottom-0 size-2.5 rounded-full bg-[#00ba7c] ring-2 ring-black"
                        />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="truncate text-[15px] font-bold tracking-tight text-[#e7e9ea]">
                          {conv.peer.displayName}
                        </p>
                        {lastMsg && (
                          <span className="shrink-0 text-[12px] text-[#71767b] tabular-nums">
                            {formatMessageTime(lastMsg.sentAt)}
                          </span>
                        )}
                      </div>

                      <div className="mt-0.5 flex min-w-0 items-center justify-between gap-2">
                        <p
                          className={`min-w-0 flex-1 truncate text-[14px] leading-snug ${
                            hasUnread ? 'font-semibold text-[#e7e9ea]' : 'text-[#71767b]'
                          }`}
                        >
                          {preview}
                        </p>
                        {hasUnread && (
                          <span
                            aria-label="Unread messages"
                            className="size-2 shrink-0 rounded-full bg-[#1d9bf0]"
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

  const renderThread = (conv: ChatConversationSummary, mobileFullScreen: boolean) => {
    const peerHasEncryptionKey = isValidX25519PubHex(conv.peer.dmPublicKeyHex)
    return (
    <section
      aria-label={`Conversation with ${conv.peer.displayName}`}
      data-chat-fullscreen={mobileFullScreen ? 'true' : undefined}
      className={
        mobileFullScreen
          ? 'fixed inset-0 z-40 flex flex-col bg-black md:static md:z-auto md:min-h-0 md:flex-1'
          : 'flex min-h-0 flex-1 flex-col bg-black'
      }
    >
      {/* Top conversation header */}
      <div
        className="shrink-0 border-b border-[#2f3336] bg-black"
        style={{ paddingTop: mobileFullScreen ? 'env(safe-area-inset-top, 0px)' : undefined }}
      >
        <div className="flex h-[54px] items-center justify-between gap-2 px-2 md:px-4">
          <div className="flex min-w-0 items-center gap-1.5 md:gap-2.5">
            <button
              type="button"
              onClick={() => onSelectPeer(null)}
              aria-label="Back to messages inbox"
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-[#e7e9ea] transition-colors hover:bg-[#16181c] md:hidden"
            >
              <ArrowLeft className="size-5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => onOpenProfile(conv.peer.handle)}
              aria-label={`View profile for ${conv.peer.displayName}`}
              className="flex min-w-0 items-center gap-2.5 rounded-full pr-2 text-left transition-opacity hover:opacity-85"
            >
              <div className="relative shrink-0">
                <UserAvatar
                  src={conv.peer.avatarUrl}
                  name={conv.peer.displayName}
                  size="sm"
                  className="size-9 text-[13px]"
                />
                {conv.peer.online && (
                  <span
                    aria-hidden="true"
                    className="absolute right-0 bottom-0 size-2.5 rounded-full bg-[#00ba7c] ring-2 ring-black"
                  />
                )}
              </div>

              <div className="min-w-0">
                <h2 className="truncate text-[15px] leading-tight font-bold tracking-tight text-[#e7e9ea]">
                  {conv.peer.displayName}
                </h2>
                <p className="truncate text-[12px] leading-tight text-[#71767b]">
                  {conv.peer.online ? 'Online · Private chat' : 'Private chat'}
                </p>
              </div>
            </button>
          </div>

          <button
            type="button"
            aria-pressed={showPrivacyNote}
            aria-label="Private chat details"
            title="Private chat details"
            onClick={() => setShowPrivacyNote((prev) => !prev)}
            className={`inline-flex size-10 shrink-0 items-center justify-center rounded-full transition-colors ${
              showPrivacyNote
                ? 'bg-[#1d9bf0]/15 text-[#1d9bf0]'
                : 'text-[#71767b] hover:bg-[#16181c] hover:text-[#e7e9ea]'
            }`}
          >
            {showPrivacyNote ? (
              <ShieldCheck className="size-[18px]" aria-hidden="true" />
            ) : (
              <Lock className="size-[17px]" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Messages canvas */}
      <div className="forever-scroller flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto bg-black px-3.5 py-3">
        <div className="mx-auto mb-2 inline-flex items-center gap-1.5 rounded-full border border-[#2f3336] bg-[#16181c] px-3 py-1 text-[11.5px] text-[#71767b]">
          <Lock className="size-3 shrink-0 text-[#00ba7c]" aria-hidden="true" />
          <span>End-to-end encrypted on your device</span>
        </div>

        {showPrivacyNote && (
          <div className="mb-2 rounded-2xl border border-[#2f3336] bg-[#16181c] px-3.5 py-2.5 text-[12.5px] leading-snug text-[#71767b]">
            Messages in this chat are locked on your device before sending. Only you and{' '}
            <strong className="font-semibold text-[#e7e9ea]">{conv.peer.displayName}</strong> can
            read them.
          </div>
        )}

        {conv.messages.map((msg, idx) => {
          const isMine = msg.senderHandle.toLowerCase() === session.handle.toLowerCase()
          const prevMsg = idx > 0 ? conv.messages[idx - 1] : null
          const sameSenderAsPrev =
            prevMsg && prevMsg.senderHandle.toLowerCase() === msg.senderHandle.toLowerCase()
          const decoded = decryptedByMessageId[msg.id]
          const bodyText = decoded?.plaintext
            ? decoded.plaintext
            : decoded?.decryptFailed
              ? 'Encrypted on another device.'
              : 'Loading message...'

          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isMine ? 'items-end' : 'items-start'} ${
                sameSenderAsPrev ? 'mt-0' : 'mt-1.5'
              }`}
            >
              <div
                className={`max-w-[82%] rounded-[20px] px-3.5 py-2 text-[15px] leading-[1.35] ${
                  isMine
                    ? 'rounded-br-[5px] bg-[#1d9bf0] text-white'
                    : 'rounded-bl-[5px] bg-[#16181c] text-[#e7e9ea]'
                }`}
              >
                <div className="flex flex-wrap items-end gap-x-2.5">
                  <p className="min-w-0 whitespace-pre-wrap break-words">{bodyText}</p>
                  <span
                    className={`ml-auto shrink-0 text-[10.5px] leading-none tabular-nums ${
                      isMine ? 'text-white/75' : 'text-[#71767b]'
                    }`}
                  >
                    {formatMessageTime(msg.sentAt)}
                  </span>
                </div>
              </div>
            </div>
          )
        })}
        <div ref={scrollEndRef} />
      </div>

      {/* Pinned native bottom composer bar */}
      <form
        onSubmit={(e) => void handleSubmit(e, conv.peer)}
        className="shrink-0 border-t border-[#2f3336] bg-black px-3 py-2.5"
        style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom, 0px))' }}
      >
        {error && (
          <p role="alert" className="mb-2 text-[12.5px] font-medium text-[#f4212e]">
            {error}
          </p>
        )}

        <div className="flex items-center gap-2">
          <label htmlFor={messageInputId} className="visually-hidden">
            Message {conv.peer.displayName}
          </label>
          <input
            id={messageInputId}
            type="text"
            value={draft}
            disabled={!peerHasEncryptionKey}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              peerHasEncryptionKey
                ? 'Start a message'
                : `${conv.peer.displayName} needs to sign in once to receive messages`
            }
            autoComplete="off"
            className="min-h-[40px] min-w-0 flex-1 rounded-full border border-[#2f3336] bg-[#16181c] px-4 text-[15px] text-[#e7e9ea] placeholder:text-[#71767b] focus:border-[#1d9bf0] focus:outline-none disabled:opacity-55"
          />
          <button
            type="submit"
            disabled={sending || draft.trim().length === 0 || !peerHasEncryptionKey}
            aria-label="Send message"
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-[#1d9bf0] text-white transition-opacity hover:opacity-90 disabled:opacity-35"
          >
            <ArrowUp className="size-5 stroke-[2.4]" aria-hidden="true" />
          </button>
        </div>
      </form>
    </section>
    )
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-black md:flex-row md:divide-x md:divide-[#2f3336]">
      <div
        className={`${
          activeConversation ? 'hidden md:flex' : 'flex'
        } min-h-0 flex-1 flex-col md:w-[320px] md:flex-none lg:w-[360px]`}
      >
        {renderInbox()}
      </div>

      {activeConversation ? (
        renderThread(activeConversation, true)
      ) : orderedConversations[0] ? (
        <div className="hidden min-h-0 flex-1 md:flex md:flex-col">
          {renderThread(orderedConversations[0], false)}
        </div>
      ) : (
        <div className="hidden min-h-0 flex-1 items-center justify-center md:flex">
          <div className="flex flex-col items-center px-6 text-center">
            <MessageCircle className="size-8 text-[#71767b]" aria-hidden="true" />
            <p className="mt-3 text-[15px] font-bold text-[#e7e9ea]">Select a conversation</p>
            <p className="mt-1 text-[13.5px] text-[#71767b]">
              Choose a thread on the left or start a new encrypted chat.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
