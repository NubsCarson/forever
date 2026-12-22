import { useEffect, useRef, type ReactNode } from 'react'
import { Archive, Home, MessageCircle, Monitor, Smartphone } from 'lucide-react'
import { GlassTabs } from '@/components/liquid-glass'
import { ForeverBrandMark } from './Icons'
import type { AuthSessionView, TabId } from '@/lib/types'

interface AppShellProps {
  activeTab: TabId
  onTabChange: (tab: TabId) => void
  desktopMode: 'phone' | 'full'
  onDesktopModeChange: (mode: 'phone' | 'full') => void
  session: AuthSessionView | null
  unreadChats: number
  hideChromeOnMobile?: boolean
  hasFullScreenOverlay?: boolean
  onOpenOnboarding: () => void
  onOpenOwnProfile: () => void
  floatingAction?: ReactNode
  fullScreenView?: ReactNode
  toastMessage?: string | null
  children: ReactNode
  overlays?: ReactNode
}

const TAB_TITLES: Record<TabId, string> = {
  feed: 'Feed',
  chat: 'Chat',
  vault: 'Vault',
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
  onOpenOnboarding,
  onOpenOwnProfile,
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

  const tabOptions = [
    { value: 'feed' as const, label: 'Feed', icon: <Home aria-hidden="true" /> },
    {
      value: 'chat' as const,
      label: 'Chat',
      'aria-label': unreadChats > 0 ? `Chat, ${unreadChats} threads` : 'Chat',
      icon: (
        <span className="relative inline-flex">
          <MessageCircle aria-hidden="true" />
          {unreadChats > 0 && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-[#2997ff]"
            />
          )}
        </span>
      ),
    },
    { value: 'vault' as const, label: 'Vault', icon: <Archive aria-hidden="true" /> },
  ]

  const mainClassName =
    activeTab === 'chat'
      ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
      : activeTab === 'feed'
        ? 'forever-scroller relative z-10 min-h-0 flex-1 overflow-y-auto'
        : 'forever-scroller relative z-10 min-h-0 flex-1 overflow-y-auto px-3.5 pt-3 pb-24'

  const hideHeaderAndDockClass = hasFullScreenOverlay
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
    <div className="studio-backdrop flex min-h-dvh w-full flex-col bg-black text-[#f5f5f7]">
      {/* Minimal OLED desktop companion top bar (no theme toggle) */}
      <div className="hidden min-[900px]:grid w-full grid-cols-3 items-center border-b border-white/10 bg-[#0b0b0c]/90 px-6 py-2 backdrop-blur-xl">
        <div className="flex items-center gap-2.5">
          <ForeverBrandMark className="size-6" />
          <span className="text-[14px] font-semibold tracking-tight text-white">Forever</span>
        </div>

        <div className="flex justify-center">
          <GlassTabs
            aria-label="Preview layout"
            size="sm"
            value={desktopMode}
            onValueChange={onDesktopModeChange}
            options={[
              { value: 'phone', label: 'Phone', icon: <Smartphone aria-hidden="true" /> },
              { value: 'full', label: 'Desktop', icon: <Monitor aria-hidden="true" /> },
            ]}
          />
        </div>

        <div className="flex justify-end">
          <span className="text-[11px] font-medium text-[#8e8e98]">OLED Dark</span>
        </div>
      </div>

      {/* Main layout wrapper */}
      <div
        className={
          isPhoneDesktop
            ? 'flex flex-1 items-center justify-center min-[900px]:px-6 min-[900px]:py-4'
            : 'flex flex-1 justify-center min-[900px]:px-6 min-[900px]:py-4'
        }
      >
        <div
          className={
            isPhoneDesktop
              ? 'forever-stage relative isolate flex h-dvh w-full flex-col overflow-clip bg-black text-[#f5f5f7] min-[900px]:h-[min(812px,calc(100dvh-72px))] min-[900px]:w-[390px] min-[900px]:rounded-[44px] min-[900px]:border-[6px] min-[900px]:border-[#1f1f24] min-[900px]:shadow-[0_24px_72px_-20px_rgb(0_0_0/0.85)]'
              : 'forever-stage relative isolate flex h-dvh w-full flex-col overflow-clip bg-black text-[#f5f5f7] min-[900px]:h-[calc(100dvh-72px)] min-[900px]:max-w-4xl min-[900px]:rounded-[24px] min-[900px]:border min-[900px]:border-white/10'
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

          {/* App viewport container: anchors full-screen threads, profiles, chat & floating dock */}
          <div className="relative flex min-h-0 flex-1 flex-col">
            {/* Slim h-12 iOS navigation header */}
            <header
              className={`${hideHeaderAndDockClass} relative z-20 h-12 shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-black/90 px-3.5 backdrop-blur-xl`}
              style={{
                paddingTop: 'env(safe-area-inset-top, 0px)',
                height: 'calc(3rem + env(safe-area-inset-top, 0px))',
              }}
            >
              <div className="flex shrink-0 items-center gap-2">
                <ForeverBrandMark className="size-6 shrink-0" />
                <h1 className="whitespace-nowrap text-[17px] leading-tight font-bold tracking-tight text-white">
                  {TAB_TITLES[activeTab]}
                </h1>
              </div>

              <div className="flex shrink-0 items-center">
                {session ? (
                  <button
                    type="button"
                    onClick={onOpenOwnProfile}
                    aria-label={`Open profile for ${session.handle}`}
                    className="flex size-8 items-center justify-center rounded-full border border-white/18 bg-[#161618] text-[12px] font-semibold text-white transition-colors hover:border-white/35"
                  >
                    {session.displayName.slice(0, 1).toUpperCase()}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenOnboarding}
                    className="inline-flex h-8 items-center rounded-full bg-white px-3.5 text-[13px] font-semibold text-black transition-opacity hover:opacity-90"
                  >
                    Sign in
                  </button>
                )}
              </div>
            </header>

            {/* Main scrolling / flex viewport */}
            <main ref={mainRef} id="main-content" className={mainClassName}>
              {children}
            </main>

            {/* Full-screen pushed views (PostThreadView / ProfileView) */}
            {fullScreenView}

            {/* Floating action (e.g. Feed + Compose button) */}
            {floatingAction && !hideChromeOnMobile && !hasFullScreenOverlay && (
              <div
                className="pointer-events-auto absolute right-4 z-30"
                style={{ bottom: 'calc(4.6rem + env(safe-area-inset-bottom, 0px))' }}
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
                    : 'calc(4.75rem + env(safe-area-inset-bottom, 0px))',
                }}
              >
                <span className="rounded-full border border-white/15 bg-[#121214]/95 px-3.5 py-1.5 text-[12px] font-medium text-white shadow-lg backdrop-blur-xl">
                  {toastMessage}
                </span>
              </div>
            )}

            {/* Soft OLED black fade behind compact floating 3-tab Liquid Glass dock */}
            <div
              aria-hidden="true"
              className={`${hideBottomFadeClass} pointer-events-none absolute inset-x-0 bottom-0 z-20 h-20 bg-gradient-to-t from-black via-black/80 to-transparent`}
            />

            {/* Compact Floating 3-Tab Liquid Glass Bottom Bar (Feed, Chat, Vault) */}
            <nav
              aria-label="Primary"
              className={`${hideHeaderAndDockClass} pointer-events-none absolute inset-x-0 bottom-0 z-30 justify-center px-4`}
              style={{ paddingBottom: 'max(0.65rem, env(safe-area-inset-bottom, 0px))' }}
            >
              <div className="pointer-events-auto flex h-[48px] w-full max-w-[270px] items-center rounded-full border border-white/14 bg-[#0d0d0f]/92 p-1 shadow-[0_12px_32px_-12px_rgb(0_0_0/0.7)] backdrop-blur-2xl">
                <GlassTabs
                  aria-label="App sections"
                  size="sm"
                  value={activeTab}
                  onValueChange={onTabChange}
                  highlightClassName="bg-[#202024] shadow-sm"
                  className="h-full w-full bg-transparent! [&_[role=radio]]:min-h-[38px] [&_[role=radio]]:h-[38px] [&_[role=radio]]:min-w-0 [&_[role=radio]]:flex-1 [&_[role=radio]]:px-2 [&_[role=radio]]:text-[12.5px] [&_[role=radio]]:font-semibold [&_[role=radio]]:gap-1.5"
                  options={tabOptions}
                />
              </div>
            </nav>
          </div>

          {overlays}
        </div>
      </div>
    </div>
  )
}
