import { useEffect, useRef, type ReactNode } from 'react'
import { Home, MessageCircle, Monitor, Smartphone, User } from 'lucide-react'
import { GlassTabs } from '@/components/liquid-glass'
import type { AuthSessionView, TabId } from '@/lib/types'
import { VaultSafeIcon } from './Icons'
import { UserAvatar } from './UserAvatar'

interface AppShellProps {
  activeTab: TabId
  onTabChange: (tab: TabId) => void
  desktopMode: 'phone' | 'full'
  onDesktopModeChange: (mode: 'phone' | 'full') => void
  session: AuthSessionView | null
  unreadChats: number
  hideChromeOnMobile?: boolean
  hasFullScreenOverlay?: boolean
  scrollToTopSignal?: number
  gateScreen?: ReactNode
  floatingAction?: ReactNode
  fullScreenView?: ReactNode
  toastMessage?: string | null
  children: ReactNode
  overlays?: ReactNode
}

export function AppShell({
  activeTab,
  onTabChange,
  desktopMode,
  onDesktopModeChange,
  session,
  unreadChats,
  hideChromeOnMobile = false,
  hasFullScreenOverlay = false,
  scrollToTopSignal = 0,
  gateScreen,
  floatingAction,
  fullScreenView,
  toastMessage,
  children,
  overlays,
}: AppShellProps) {
  const mainRef = useRef<HTMLElement>(null)
  const isPhoneDesktop = desktopMode === 'phone'

  useEffect(() => {
    if (mainRef.current) {
      mainRef.current.scrollTop = 0
    }
  }, [activeTab])

  useEffect(() => {
    if (scrollToTopSignal > 0 && mainRef.current) {
      mainRef.current.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }, [scrollToTopSignal])

  const tabOptions = [
    {
      value: 'feed' as const,
      label: '',
      title: 'Feed',
      'aria-label': 'Feed',
      icon: <Home strokeWidth={1.9} aria-hidden="true" />,
    },
    {
      value: 'chat' as const,
      label: '',
      title: 'Chat',
      'aria-label': unreadChats > 0 ? `Chat, ${unreadChats} threads` : 'Chat',
      icon: (
        <span className="relative inline-flex">
          <MessageCircle strokeWidth={1.9} aria-hidden="true" />
          {unreadChats > 0 && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-[#2997ff]"
            />
          )}
        </span>
      ),
    },
    {
      value: 'vault' as const,
      label: '',
      title: 'Vault',
      'aria-label': 'Vault',
      icon: <VaultSafeIcon />,
    },
    {
      value: 'profile' as const,
      label: '',
      title: 'You',
      'aria-label': session ? `Profile ${session.handle}` : 'Profile',
      icon: session ? (
        <UserAvatar
          src={session.avatarUrl}
          name={session.displayName}
          size="xs"
          className={`size-6 text-[10px] transition-shadow ${
            activeTab === 'profile'
              ? 'border-white/70 ring-[1.5px] ring-white'
              : 'border-white/20 opacity-90'
          }`}
        />
      ) : (
        <User strokeWidth={1.9} aria-hidden="true" />
      ),
    },
  ]

  const mainClassName =
    activeTab === 'chat'
      ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
      : activeTab === 'feed' || activeTab === 'profile'
        ? 'forever-scroller relative z-10 min-h-0 flex-1 overflow-y-auto'
        : 'forever-scroller relative z-10 min-h-0 flex-1 overflow-y-auto px-3.5 pb-24'

  const hideDockClass = hasFullScreenOverlay
    ? 'hidden'
    : hideChromeOnMobile
      ? 'hidden @[44rem]:flex'
      : 'flex'

  const hideBottomFadeClass = hasFullScreenOverlay
    ? 'hidden'
    : hideChromeOnMobile
      ? 'hidden @[44rem]:block'
      : 'block'

  return (
    <div className="studio-backdrop relative flex min-h-dvh w-full flex-col bg-black text-[#f5f5f7]">
      {/* Main headerless layout wrapper */}
      <div
        className={
          isPhoneDesktop
            ? 'flex flex-1 items-center justify-center min-[900px]:px-6 min-[900px]:py-3'
            : 'flex flex-1 justify-center min-[900px]:px-6 min-[900px]:py-3'
        }
      >
        <div
          className={
            isPhoneDesktop
              ? 'forever-stage relative isolate flex h-dvh w-full flex-col overflow-clip bg-black text-[#f5f5f7] min-[900px]:h-[min(844px,calc(100dvh-24px))] min-[900px]:w-[390px] min-[900px]:rounded-[44px] min-[900px]:border-[6px] min-[900px]:border-[#1f1f24] min-[900px]:shadow-[0_24px_72px_-20px_rgb(0_0_0/0.85)]'
              : 'forever-stage relative isolate flex h-dvh w-full flex-col overflow-clip bg-black text-[#f5f5f7] min-[900px]:h-[calc(100dvh-24px)] min-[900px]:max-w-4xl min-[900px]:rounded-[24px] min-[900px]:border min-[900px]:border-white/10'
          }
        >
          {/* Minimal iOS status bar in desktop Phone View */}
          {isPhoneDesktop && (
            <div
              aria-hidden="true"
              className="hidden min-[900px]:flex shrink-0 items-center justify-between bg-black px-7 pt-2.5 pb-1 text-[12px] font-semibold tracking-tight text-white select-none"
            >
              <span className="tabular-nums">9:41</span>
              <span className="h-[22px] w-[84px] rounded-full bg-[#0b0b0c] ring-1 ring-white/[0.06]" />
              <span className="flex items-center gap-1.5 text-[11px] opacity-85">
                <span>5G</span>
                <span className="inline-flex h-[11px] w-[20px] items-center rounded-[3px] border border-current p-[1.5px]">
                  <span className="h-full w-[13px] rounded-[1px] bg-current" />
                </span>
              </span>
            </div>
          )}

          {gateScreen ? (
            <div className="relative flex min-h-0 flex-1 flex-col bg-black">{gateScreen}</div>
          ) : (
            <div className="relative flex min-h-0 flex-1 flex-col">
              <main ref={mainRef} id="main-content" className={mainClassName}>
                {children}
              </main>

              {/* Full-screen pushed views (PostThreadView / other user's ProfileView) */}
              {fullScreenView}

              {/* Floating action (e.g. Feed + Compose button) */}
              {floatingAction && !hideChromeOnMobile && !hasFullScreenOverlay && (
                <div
                  className="pointer-events-auto absolute right-4 z-30"
                  style={{ bottom: 'calc(4.75rem + env(safe-area-inset-bottom, 0px))' }}
                >
                  {floatingAction}
                </div>
              )}

              {/* Subtle monochrome toast */}
              {toastMessage && (
                <div
                  role="status"
                  aria-live="polite"
                  className="pointer-events-none absolute inset-x-0 z-50 flex justify-center px-4"
                  style={{
                    bottom: hasFullScreenOverlay
                      ? 'calc(4.5rem + env(safe-area-inset-bottom, 0px))'
                      : 'calc(4.85rem + env(safe-area-inset-bottom, 0px))',
                  }}
                >
                  <span className="rounded-full border border-white/15 bg-[#121214]/95 px-3.5 py-1.5 text-[12px] font-medium text-white shadow-lg backdrop-blur-xl">
                    {toastMessage}
                  </span>
                </div>
              )}

              {/* Soft OLED black fade behind floating 4-tab Liquid Glass dock */}
              <div
                aria-hidden="true"
                className={`${hideBottomFadeClass} pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black via-black/80 to-transparent`}
                style={{ height: 'calc(5rem + env(safe-area-inset-bottom, 0px))' }}
              />

              {/* Compact Icon-Only Floating 4-Tab Liquid Glass Bottom Dock */}
              <nav
                aria-label="Primary"
                className={`${hideDockClass} pointer-events-none absolute inset-x-0 bottom-0 z-30 justify-center px-3.5`}
                style={{ paddingBottom: 'max(0.65rem, env(safe-area-inset-bottom, 0px))' }}
              >
                <div className="pointer-events-auto flex h-[50px] w-full max-w-[236px] items-center rounded-full border border-white/14 bg-[#0d0d0f]/92 p-1 shadow-[0_12px_32px_-12px_rgb(0_0_0/0.75)] backdrop-blur-2xl">
                  <GlassTabs
                    aria-label="App sections"
                    size="sm"
                    value={activeTab}
                    onValueChange={onTabChange}
                    highlightClassName="bg-[#202024] shadow-sm"
                    className="h-full w-full gap-0.5 bg-transparent! p-0! [&_[role=radio]]:min-h-[40px] [&_[role=radio]]:h-[40px] [&_[role=radio]]:min-w-0 [&_[role=radio]]:flex-1 [&_[role=radio]]:px-0 [&_[role=radio]]:gap-0 [&_[role=radio]_svg]:size-[20px]"
                    options={tabOptions}
                  />
                </div>
              </nav>
            </div>
          )}

          {!gateScreen && overlays}
        </div>
      </div>

      {/* Discreet desktop-only Phone / Full layout switcher (bottom-right, zero top header) */}
      <div className="hidden min-[900px]:flex fixed right-4 bottom-4 z-30 items-center rounded-full border border-white/12 bg-[#0d0d0f]/90 p-1 shadow-lg backdrop-blur-xl">
        <button
          type="button"
          onClick={() => onDesktopModeChange('phone')}
          aria-pressed={isPhoneDesktop}
          aria-label="Phone frame layout"
          title="Phone layout"
          className={`inline-flex size-8 items-center justify-center rounded-full transition-colors ${
            isPhoneDesktop ? 'bg-white text-black' : 'text-[#8e8e98] hover:text-white'
          }`}
        >
          <Smartphone className="size-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => onDesktopModeChange('full')}
          aria-pressed={!isPhoneDesktop}
          aria-label="Desktop full layout"
          title="Full layout"
          className={`inline-flex size-8 items-center justify-center rounded-full transition-colors ${
            !isPhoneDesktop ? 'bg-white text-black' : 'text-[#8e8e98] hover:text-white'
          }`}
        >
          <Monitor className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
