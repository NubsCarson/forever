import { useEffect, useRef, type ReactNode } from 'react'
import { Home, MessageCircle, Monitor, Smartphone, User } from 'lucide-react'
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
      label: 'Feed',
      ariaLabel: 'Feed',
      icon: (active: boolean) => (
        <Home
          className="size-[22px]"
          strokeWidth={active ? 2.3 : 1.8}
          aria-hidden="true"
        />
      ),
    },
    {
      value: 'chat' as const,
      label: 'Chat',
      ariaLabel: unreadChats > 0 ? `Chat, ${unreadChats} threads` : 'Chat',
      icon: (active: boolean) => (
        <span className="relative inline-flex">
          <MessageCircle
            className="size-[22px]"
            strokeWidth={active ? 2.3 : 1.8}
            aria-hidden="true"
          />
          {unreadChats > 0 && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-1 size-2 rounded-full bg-[#1d9bf0]"
            />
          )}
        </span>
      ),
    },
    {
      value: 'vault' as const,
      label: 'Vault',
      ariaLabel: 'Vault',
      icon: () => <VaultSafeIcon className="size-[22px]" />,
    },
    {
      value: 'profile' as const,
      label: 'Profile',
      ariaLabel: session ? `Profile ${session.handle}` : 'Profile',
      icon: (active: boolean) =>
        session ? (
          <UserAvatar
            src={session.avatarUrl}
            name={session.displayName}
            size="xs"
            className={`size-6 text-[10px] transition-shadow ${
              active ? 'border-white ring-2 ring-white' : 'border-[#2f3336] opacity-85'
            }`}
          />
        ) : (
          <User
            className="size-[22px]"
            strokeWidth={active ? 2.3 : 1.8}
            aria-hidden="true"
          />
        ),
    },
  ]

  const mainClassName =
    activeTab === 'chat'
      ? 'flex min-h-0 flex-1 flex-col overflow-hidden bg-black'
      : activeTab === 'feed' || activeTab === 'profile'
        ? 'forever-scroller relative z-10 min-h-0 flex-1 overflow-y-auto bg-black'
        : 'forever-scroller relative z-10 min-h-0 flex-1 overflow-y-auto bg-black px-4 pb-8'

  const hideBottomBarClass = hasFullScreenOverlay
    ? 'hidden'
    : hideChromeOnMobile
      ? 'hidden @[44rem]:flex'
      : 'flex'

  return (
    <div className="studio-backdrop relative flex min-h-dvh w-full flex-col bg-black text-[#e7e9ea]">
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
              ? 'forever-stage relative isolate flex h-dvh w-full flex-col overflow-clip bg-black text-[#e7e9ea] min-[900px]:h-[min(844px,calc(100dvh-24px))] min-[900px]:w-[390px] min-[900px]:rounded-[44px] min-[900px]:border-[6px] min-[900px]:border-[#2f3336] min-[900px]:shadow-[0_24px_72px_-20px_rgb(0_0_0/0.85)]'
              : 'forever-stage relative isolate flex h-dvh w-full flex-col overflow-clip bg-black text-[#e7e9ea] min-[900px]:h-[calc(100dvh-24px)] min-[900px]:max-w-4xl min-[900px]:rounded-[24px] min-[900px]:border min-[900px]:border-[#2f3336]'
          }
        >
          {/* Minimal iOS status bar in desktop Phone View */}
          {isPhoneDesktop && (
            <div
              aria-hidden="true"
              className="hidden shrink-0 items-center justify-between bg-black px-7 pt-2.5 pb-1 text-[12px] font-semibold tracking-tight text-white select-none min-[900px]:flex"
            >
              <span className="tabular-nums">9:41</span>
              <span className="h-[22px] w-[84px] rounded-full bg-[#16181c]" />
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
            <div className="relative flex min-h-0 flex-1 flex-col bg-black">
              <main ref={mainRef} id="main-content" className={mainClassName}>
                {children}
              </main>

              {/* Floating Compose FAB (X-style bottom right above tab bar) */}
              {floatingAction && !hideChromeOnMobile && !hasFullScreenOverlay && (
                <div
                  className="pointer-events-auto absolute right-4 z-30"
                  style={{ bottom: 'calc(4.5rem + env(safe-area-inset-bottom, 0px))' }}
                >
                  {floatingAction}
                </div>
              )}

              {/* Crisp native X-style solid OLED bottom tab bar */}
              <nav
                aria-label="Primary"
                className={`${hideBottomBarClass} shrink-0 items-center justify-around border-t border-[#2f3336] bg-black`}
                style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
              >
                <div className="mx-auto grid h-[52px] w-full max-w-[600px] grid-cols-4">
                  {tabOptions.map((tab) => {
                    const active = activeTab === tab.value
                    return (
                      <button
                        key={tab.value}
                        type="button"
                        onClick={() => onTabChange(tab.value)}
                        aria-label={tab.ariaLabel}
                        aria-current={active ? 'page' : undefined}
                        title={tab.label}
                        className={`flex h-full w-full items-center justify-center transition-colors ${
                          active ? 'text-[#e7e9ea]' : 'text-[#71767b] hover:text-[#e7e9ea]'
                        }`}
                      >
                        {tab.icon(active)}
                      </button>
                    )
                  })}
                </div>
              </nav>

              {/* Full-screen pushed views (PostThreadView / other user's ProfileView) */}
              {fullScreenView}

              {/* Full-screen OLED sheets (Compose, Settings, Billing, EditProfile, SaveVault, CreatePool) */}
              {overlays}

              {/* Crisp OLED toast notification */}
              {toastMessage && (
                <div
                  role="status"
                  aria-live="polite"
                  className="pointer-events-none absolute inset-x-0 z-[70] flex justify-center px-4"
                  style={{
                    bottom: 'calc(4.5rem + env(safe-area-inset-bottom, 0px))',
                  }}
                >
                  <span className="rounded-full bg-[#1d9bf0] px-4 py-2 text-[13px] font-semibold text-white shadow-lg">
                    {toastMessage}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Discreet desktop-only Phone / Full layout switcher */}
      <div className="fixed right-4 bottom-4 z-30 hidden items-center rounded-full border border-[#2f3336] bg-[#16181c] p-1 shadow-lg min-[900px]:flex">
        <button
          type="button"
          onClick={() => onDesktopModeChange('phone')}
          aria-pressed={isPhoneDesktop}
          aria-label="Phone frame layout"
          title="Phone layout"
          className={`inline-flex size-8 items-center justify-center rounded-full transition-colors ${
            isPhoneDesktop ? 'bg-[#eff3f4] text-black' : 'text-[#71767b] hover:text-[#e7e9ea]'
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
            !isPhoneDesktop ? 'bg-[#eff3f4] text-black' : 'text-[#71767b] hover:text-[#e7e9ea]'
          }`}
        >
          <Monitor className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
