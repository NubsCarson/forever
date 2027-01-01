import { useEffect, type ReactNode } from 'react'
import { CreditCard, Home, MessageCircle, Plus, Settings, User } from 'lucide-react'
import type { AuthSessionView, BillingUsageResponse, TabId } from '@/lib/types'
import { ForeverBrandMark, VaultSafeIcon } from './Icons'
import { UserAvatar } from './UserAvatar'

interface AppShellProps {
  activeTab: TabId
  onTabChange: (tab: TabId) => void
  session: AuthSessionView | null
  usage?: BillingUsageResponse | null
  unreadChats: number
  hideChromeOnMobile?: boolean
  hasFullScreenOverlay?: boolean
  scrollToTopSignal?: number
  gateScreen?: ReactNode
  onOpenCompose?: () => void
  onOpenSettings?: () => void
  onOpenBilling?: (tab?: 'plans' | 'credits') => void
  onOpenTerms?: () => void
  fullScreenView?: ReactNode
  toastMessage?: string | null
  children: ReactNode
  overlays?: ReactNode
}

export function AppShell({
  activeTab,
  onTabChange,
  session,
  usage = null,
  unreadChats,
  hideChromeOnMobile = false,
  hasFullScreenOverlay = false,
  scrollToTopSignal = 0,
  gateScreen,
  onOpenCompose,
  onOpenSettings,
  onOpenBilling,
  onOpenTerms,
  fullScreenView,
  toastMessage,
  children,
  overlays,
}: AppShellProps) {
  const isChatView = activeTab === 'chat' && !fullScreenView
  const isSubscribed = Boolean(usage?.isSubscribed)
  const usagePercent = Math.max(0, Math.min(100, usage?.usagePercent ?? 0))

  useEffect(() => {
    window.scrollTo({ top: 0 })
  }, [activeTab])

  useEffect(() => {
    if (scrollToTopSignal > 0) {
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }, [scrollToTopSignal])

  const tabOptions = [
    {
      value: 'feed' as const,
      label: 'Feed',
      ariaLabel: 'Feed',
      icon: (active: boolean) => (
        <Home
          className="size-[22px] shrink-0"
          strokeWidth={active ? 2.4 : 1.8}
          aria-hidden="true"
        />
      ),
    },
    {
      value: 'chat' as const,
      label: 'Chat',
      ariaLabel: unreadChats > 0 ? `Chat, ${unreadChats} threads` : 'Chat',
      icon: (active: boolean) => (
        <span className="relative inline-flex shrink-0">
          <MessageCircle
            className="size-[22px]"
            strokeWidth={active ? 2.4 : 1.8}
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
      icon: () => <VaultSafeIcon className="size-[22px] shrink-0" />,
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
            className={`size-6 shrink-0 text-[10px] transition-shadow ${
              active ? 'border-white ring-2 ring-white' : 'border-[#2f3336] opacity-85'
            }`}
          />
        ) : (
          <User
            className="size-[22px] shrink-0"
            strokeWidth={active ? 2.4 : 1.8}
            aria-hidden="true"
          />
        ),
    },
  ]

  if (gateScreen) {
    return (
      <div className="forever-stage flex min-h-dvh w-full flex-col bg-black text-[#e7e9ea]">
        {gateScreen}
      </div>
    )
  }

  const hideMobileBottomNav = hasFullScreenOverlay || hideChromeOnMobile

  return (
    <div className="forever-stage min-h-dvh w-full bg-black text-[#e7e9ea]">
      <div
        className={`mx-auto flex w-full max-w-[1200px] ${
          isChatView ? 'h-dvh overflow-hidden' : 'min-h-dvh'
        }`}
      >
        {/* Unified Primary Navigation: mobile bottom tab bar + desktop left rail */}
        <aside
          className={`${
            hideMobileBottomNav ? 'hidden md:flex' : 'flex'
          } fixed inset-x-0 bottom-0 z-30 border-t border-[#2f3336] bg-black/95 backdrop-blur-md md:sticky md:top-0 md:inset-auto md:z-20 md:h-dvh md:w-[76px] md:shrink-0 md:flex-col md:justify-between md:border-t-0 md:border-r md:border-[#2f3336] md:bg-black md:px-2.5 md:py-4 md:backdrop-blur-none xl:w-[244px] xl:px-4`}
          style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
        >
          <div className="flex w-full flex-col md:gap-4">
            {/* Desktop brand mark */}
            <button
              type="button"
              onClick={() => onTabChange('feed')}
              aria-label="Forever home"
              className="hidden items-center justify-center gap-3 rounded-full p-2 text-left transition-colors hover:bg-[#16181c] md:inline-flex xl:w-fit xl:px-3"
            >
              <ForeverBrandMark className="size-8 shrink-0 rounded-xl" />
              <span className="hidden text-[20px] leading-none font-bold tracking-tight text-white xl:inline">
                Forever
              </span>
            </button>

            <nav aria-label="Primary" className="w-full">
              <ul className="mx-auto grid h-[54px] w-full max-w-[600px] grid-cols-4 md:h-auto md:max-w-none md:grid-cols-1 md:gap-1">
                {tabOptions.map((tab) => {
                  const active = activeTab === tab.value && !fullScreenView
                  return (
                    <li key={tab.value} className="flex">
                      <button
                        type="button"
                        onClick={() => onTabChange(tab.value)}
                        aria-label={tab.ariaLabel}
                        aria-current={active ? 'page' : undefined}
                        title={tab.label}
                        className={`relative flex h-full w-full items-center justify-center gap-3.5 transition-colors md:min-h-[48px] md:rounded-full md:px-3 xl:justify-start xl:px-4 ${
                          active
                            ? 'font-bold text-white md:bg-[#16181c]'
                            : 'font-medium text-[#71767b] hover:text-[#e7e9ea] md:hover:bg-[#16181c]/70'
                        }`}
                      >
                        {tab.icon(active)}
                        <span className="hidden text-[17px] tracking-tight xl:inline">
                          {tab.label}
                        </span>
                        {active && (
                          <span
                            aria-hidden="true"
                            className="absolute top-0 h-[2px] w-8 rounded-full bg-[#1d9bf0] md:hidden"
                          />
                        )}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </nav>

            {/* Desktop primary compose button */}
            {onOpenCompose && (
              <button
                type="button"
                onClick={onOpenCompose}
                aria-label="New post"
                className="hidden h-12 w-12 items-center justify-center self-center rounded-full bg-[#1d9bf0] text-[15px] font-bold text-white transition-opacity hover:opacity-95 active:scale-[0.98] md:inline-flex xl:w-full xl:gap-2 xl:px-5"
              >
                <Plus className="size-5 stroke-[2.5]" aria-hidden="true" />
                <span className="hidden xl:inline">New Post</span>
              </button>
            )}
          </div>

          {/* Desktop account & settings footer */}
          {session && (
            <div className="hidden items-center justify-center gap-2 pt-3 md:flex xl:justify-between">
              <button
                type="button"
                onClick={() => onTabChange('profile')}
                aria-label={`Open profile ${session.handle}`}
                className="hidden min-w-0 flex-1 items-center gap-2.5 rounded-full p-2 text-left transition-colors hover:bg-[#16181c] xl:flex"
              >
                <UserAvatar
                  src={session.avatarUrl}
                  name={session.displayName}
                  size="sm"
                  className="size-9 shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] leading-tight font-bold text-[#e7e9ea]">
                    {session.displayName}
                  </p>
                  <p className="truncate text-[13px] leading-tight text-[#71767b]">
                    {session.handle}
                  </p>
                </div>
              </button>

              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  aria-label="Open Settings"
                  title="Settings"
                  className="inline-flex size-10 shrink-0 items-center justify-center rounded-full text-[#71767b] transition-colors hover:bg-[#16181c] hover:text-[#e7e9ea]"
                >
                  <Settings className="size-5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </aside>

        {/* Primary content column */}
        <main
          id="main-content"
          className={
            isChatView
              ? `flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-black ${
                  hideMobileBottomNav
                    ? ''
                    : 'pb-[calc(54px+env(safe-area-inset-bottom,0px))] md:pb-0'
                }`
              : `min-w-0 flex-1 bg-black md:max-w-[640px] md:border-r md:border-[#2f3336] ${
                  hideMobileBottomNav
                    ? 'pb-6'
                    : 'pb-[calc(4.5rem+env(safe-area-inset-bottom,0px))] md:pb-10'
                }`
          }
        >
          {fullScreenView ?? children}
        </main>

        {/* Desktop right utility rail (hidden on Chat so split-pane gets full width) */}
        {!isChatView && (
          <aside
            aria-label="Account summary"
            className="sticky top-0 hidden h-dvh w-[312px] shrink-0 flex-col gap-4 px-5 py-4 xl:flex"
          >
            {session && onOpenBilling && (
              <section className="rounded-2xl border border-[#2f3336] bg-[#16181c] p-4">
                {!isSubscribed ? (
                  <>
                    <div className="flex items-baseline justify-between gap-2">
                      <h2 className="text-[16px] font-bold tracking-tight text-white">Forever</h2>
                      <span className="text-[14px] font-bold text-[#e7e9ea] tabular-nums">
                        $4.99/mo
                      </span>
                    </div>
                    <p className="mt-1.5 text-[13px] leading-relaxed text-[#71767b]">
                      Permanent posts, encrypted chats, and your personal media vault. Apple Pay or
                      card.
                    </p>
                    <button
                      type="button"
                      onClick={() => onOpenBilling('plans')}
                      className="mt-3.5 inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-full bg-[#eff3f4] px-4 text-[14px] font-bold text-black transition-opacity hover:bg-white"
                    >
                      <CreditCard className="size-4" aria-hidden="true" />
                      <span>Subscribe · $4.99/mo</span>
                    </button>
                  </>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-[15px] font-bold tracking-tight text-white">
                        {usage?.planName ?? 'Forever'}
                      </h2>
                      <span className="text-[13px] font-bold text-[#e7e9ea] tabular-nums">
                        {usagePercent}% used
                      </span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label="Monthly usage percentage"
                      aria-valuenow={usagePercent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#2f3336]"
                    >
                      <div
                        className={`h-full rounded-full transition-[width] duration-300 ${
                          usagePercent >= 90 ? 'bg-[#1d9bf0]' : 'bg-[#eff3f4]'
                        }`}
                        style={{ width: usagePercent > 0 ? `max(6px, ${usagePercent}%)` : '0%' }}
                      />
                    </div>
                    <div className="mt-3 flex items-center justify-between gap-2 text-[12.5px]">
                      <span className="text-[#71767b]">
                        Credits:{' '}
                        <strong className="font-semibold text-[#e7e9ea] tabular-nums">
                          {usage?.extraCreditsDisplay ?? '$0.00'}
                        </strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenBilling('credits')}
                        className="font-semibold text-[#1d9bf0] hover:underline"
                      >
                        Manage
                      </button>
                    </div>
                  </>
                )}
              </section>
            )}

            <footer className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-1 text-[12.5px] text-[#71767b]">
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="transition-colors hover:text-[#e7e9ea] hover:underline"
                >
                  Settings
                </button>
              )}
              {onOpenTerms && (
                <button
                  type="button"
                  onClick={onOpenTerms}
                  className="transition-colors hover:text-[#e7e9ea] hover:underline"
                >
                  Terms & Guidelines
                </button>
              )}
              <span>keepforever.app</span>
            </footer>
          </aside>
        )}
      </div>

      {/* Mobile-only floating Compose button on Feed */}
      {onOpenCompose && activeTab === 'feed' && !hideMobileBottomNav && (
        <div
          className="fixed right-4 z-30 md:hidden"
          style={{ bottom: 'calc(4.5rem + env(safe-area-inset-bottom, 0px))' }}
        >
          <button
            type="button"
            onClick={onOpenCompose}
            aria-label="New post"
            className="inline-flex size-14 items-center justify-center rounded-full bg-[#1d9bf0] text-white shadow-[0_8px_24px_-4px_rgba(0,0,0,0.75)] transition-transform hover:opacity-95 active:scale-95"
          >
            <Plus className="size-6 stroke-[2.5]" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Native top-layer modal dialogs */}
      {overlays}

      {/* Toast notification */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed inset-x-0 z-[70] flex justify-center px-4"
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
  )
}
