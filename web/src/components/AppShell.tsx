import { useEffect, useRef, type ReactNode } from 'react'
import {
  Archive,
  Home,
  MessageCircle,
  Monitor,
  Moon,
  Settings,
  Smartphone,
  Sun,
} from 'lucide-react'
import { GlassButton, GlassTabs } from '@/components/liquid-glass'
import { ForeverBrandMark } from './Icons'
import type { AuthSessionView, BillingUsageResponse, TabId } from '@/lib/types'
import type { ResolvedColorScheme } from '@/lib/theme'

interface AppShellProps {
  activeTab: TabId
  onTabChange: (tab: TabId) => void
  desktopMode: 'phone' | 'full'
  onDesktopModeChange: (mode: 'phone' | 'full') => void
  resolvedTheme: ResolvedColorScheme
  onToggleTheme: () => void
  session: AuthSessionView | null
  usage: BillingUsageResponse | null
  unreadChats: number
  hideChromeOnMobile?: boolean
  onOpenOnboarding: () => void
  onOpenSettings: () => void
  onOpenUpgrade: (tab?: 'plans' | 'credits') => void
  floatingAction?: ReactNode
  children: ReactNode
  overlays?: ReactNode
}

const TAB_TITLES: Record<TabId, string> = {
  feed: 'Feed',
  chat: 'Chat',
  vault: 'Vault',
}

function MiniUsageRing({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, percent))
  const size = 14
  const stroke = 2.2
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - clamped / 100)

  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="shrink-0 -rotate-90"
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.2"
        strokeWidth={stroke}
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke={clamped >= 90 ? '#0071e3' : 'currentColor'}
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
      />
    </svg>
  )
}

export function AppShell({
  activeTab,
  onTabChange,
  desktopMode,
  onDesktopModeChange,
  resolvedTheme,
  onToggleTheme,
  session,
  usage,
  unreadChats,
  hideChromeOnMobile = false,
  onOpenOnboarding,
  onOpenSettings,
  onOpenUpgrade,
  floatingAction,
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
              className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-[#0071e3] dark:bg-[#2997ff]"
            />
          )}
        </span>
      ),
    },
    { value: 'vault' as const, label: 'Vault', icon: <Archive aria-hidden="true" /> },
  ]

  const isSubscribed = Boolean(usage?.isSubscribed)
  const showExtraPill = Boolean(usage?.planLimitReached && (usage?.extraCreditsCents ?? 0) > 0)

  const mainClassName =
    activeTab === 'chat'
      ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
      : activeTab === 'feed'
        ? 'forever-scroller relative z-10 min-h-0 flex-1 overflow-y-auto'
        : 'forever-scroller relative z-10 min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-28'

  return (
    <div className="studio-backdrop flex min-h-dvh w-full flex-col">
      {/* Desktop companion top bar */}
      <div className="hidden min-[900px]:flex w-full items-center justify-between gap-4 border-b border-[var(--border-subtle)] bg-[var(--surface-card)]/90 px-6 py-2 backdrop-blur-xl">
        <div className="flex items-center gap-2.5">
          <ForeverBrandMark className="size-7" />
          <span className="text-[14px] font-semibold tracking-tight">Forever</span>
        </div>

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

        <div className="flex items-center gap-2">
          <GlassButton
            size="sm"
            aria-label={resolvedTheme === 'dark' ? 'Switch to light appearance' : 'Switch to dark appearance'}
            icon={resolvedTheme === 'dark' ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
            iconPosition="start"
            onClick={onToggleTheme}
          >
            {resolvedTheme === 'dark' ? 'Light' : 'Dark'}
          </GlassButton>
        </div>
      </div>

      {/* Main layout wrapper */}
      <div
        className={
          isPhoneDesktop
            ? 'flex flex-1 items-center justify-center min-[900px]:px-6 min-[900px]:py-5'
            : 'flex flex-1 justify-center min-[900px]:px-6 min-[900px]:py-4'
        }
      >
        <div
          className={
            isPhoneDesktop
              ? 'forever-stage relative isolate flex h-dvh w-full flex-col overflow-clip bg-[var(--surface-app)] text-[var(--ink-primary)] min-[900px]:h-[min(812px,calc(100dvh-76px))] min-[900px]:w-[390px] min-[900px]:rounded-[44px] min-[900px]:border-[7px] min-[900px]:border-neutral-900 min-[900px]:shadow-[0_24px_72px_-20px_rgb(0_0_0/0.38)] dark:min-[900px]:border-neutral-800'
              : 'forever-stage relative isolate flex h-dvh w-full flex-col overflow-clip bg-[var(--surface-app)] text-[var(--ink-primary)] min-[900px]:h-[calc(100dvh-76px)] min-[900px]:max-w-4xl min-[900px]:rounded-[24px] min-[900px]:border min-[900px]:border-[var(--border-subtle)] min-[900px]:shadow-lg'
          }
        >
          {/* Minimal iOS status bar in desktop Phone View */}
          {isPhoneDesktop && (
            <div
              aria-hidden="true"
              className="hidden min-[900px]:flex shrink-0 items-center justify-between bg-[var(--surface-app)] px-7 pt-2.5 pb-1 text-[12px] font-semibold tracking-tight select-none"
            >
              <span className="tabular-nums">9:41</span>
              <span className="h-[22px] w-[84px] rounded-full bg-neutral-950 dark:bg-black" />
              <span className="flex items-center gap-1.5 text-[11px] opacity-80">
                <span>5G</span>
                <span className="inline-flex h-[11px] w-[20px] items-center rounded-[3px] border border-current p-[1.5px]">
                  <span className="h-full w-[13px] rounded-[1px] bg-current" />
                </span>
              </span>
            </div>
          )}

          {/* App viewport container: anchors full-screen mobile chat & floating actions */}
          <div className="relative flex min-h-0 flex-1 flex-col">
            {/* Clean iOS navigation header */}
            <header
              className={`${
                hideChromeOnMobile ? 'hidden @[44rem]:flex' : 'flex'
              } relative z-20 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-app)]/90 px-4 py-2.5 backdrop-blur-xl`}
              style={{ paddingTop: 'max(0.625rem, env(safe-area-inset-top, 0px))' }}
            >
              <div className="flex shrink-0 items-center gap-2.5">
                <ForeverBrandMark className="size-7 shrink-0" />
                <h1 className="whitespace-nowrap text-[18px] leading-tight font-semibold tracking-tight">
                  {TAB_TITLES[activeTab]}
                </h1>
              </div>

              <div className="flex min-w-0 shrink-0 items-center gap-1.5">
                {session && usage && (
                  isSubscribed ? (
                    <button
                      type="button"
                      onClick={() => onOpenUpgrade(showExtraPill ? 'credits' : 'plans')}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 text-[12px] font-medium whitespace-nowrap text-[var(--ink-primary)] tabular-nums transition-colors hover:border-[var(--border-strong)]"
                      aria-label={
                        showExtraPill
                          ? `${usage.extraCreditsDisplay} extra usage balance. Manage plan and credits`
                          : `${usage.usagePercent} percent monthly usage. Manage plan and credits`
                      }
                    >
                      <MiniUsageRing percent={usage.usagePercent} />
                      <span>
                        {showExtraPill
                          ? `${usage.extraCreditsDisplay} extra`
                          : `${usage.usagePercent}% used`}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenUpgrade('plans')}
                      className="inline-flex min-h-[36px] items-center rounded-full bg-[var(--ink-primary)] px-3 text-[12px] font-semibold whitespace-nowrap text-[var(--ink-inverse)] transition-opacity hover:opacity-90"
                    >
                      Subscribe
                    </button>
                  )
                )}

                <button
                  type="button"
                  onClick={onToggleTheme}
                  aria-label={resolvedTheme === 'dark' ? 'Switch to light appearance' : 'Switch to dark appearance'}
                  className="inline-flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)] min-[900px]:hidden"
                >
                  {resolvedTheme === 'dark' ? (
                    <Sun className="size-4" aria-hidden="true" />
                  ) : (
                    <Moon className="size-4" aria-hidden="true" />
                  )}
                </button>

                {session ? (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    aria-label={`Account and Settings for ${session.handle}`}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] pr-2.5 pl-1 text-[12px] font-medium transition-colors hover:border-[var(--border-strong)]"
                  >
                    <span
                      aria-hidden="true"
                      className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--ink-primary)] text-[11px] font-semibold text-[var(--ink-inverse)]"
                    >
                      {session.handle.replace('@', '').slice(0, 1).toUpperCase()}
                    </span>
                    <span className="max-w-[56px] truncate">{session.handle}</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={onOpenOnboarding}
                      className="inline-flex min-h-[36px] items-center rounded-full bg-[var(--ink-primary)] px-3.5 text-[13px] font-medium text-[var(--ink-inverse)] transition-opacity hover:opacity-90"
                    >
                      Sign in
                    </button>
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      aria-label="Open Settings"
                      className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                    >
                      <Settings className="size-4" aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            </header>

            {/* Main scrolling / flex viewport */}
            <main ref={mainRef} id="main-content" className={mainClassName}>
              {children}
            </main>

            {/* Floating action (e.g. Feed + Compose button) */}
            {floatingAction && !hideChromeOnMobile && (
              <div
                className="pointer-events-auto absolute right-4 z-30"
                style={{ bottom: 'calc(5.25rem + env(safe-area-inset-bottom, 0px))' }}
              >
                {floatingAction}
              </div>
            )}

            {/* Soft neutral fade behind floating 3-tab Liquid Glass dock */}
            <div
              aria-hidden="true"
              className={`${
                hideChromeOnMobile ? 'hidden @[44rem]:block' : 'block'
              } pointer-events-none absolute inset-x-0 bottom-0 z-20 h-24 bg-gradient-to-t from-[var(--surface-app)] via-[var(--surface-app)]/75 to-transparent`}
            />

            {/* Floating 3-Tab Liquid Glass Bottom Bar (Feed, Chat, Vault) */}
            <nav
              aria-label="Primary"
              className={`${
                hideChromeOnMobile ? 'hidden @[44rem]:flex' : 'flex'
              } pointer-events-none absolute inset-x-0 bottom-0 z-30 justify-center px-4`}
              style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}
            >
              <div className="pointer-events-auto w-full max-w-[300px] rounded-full border border-black/10 bg-white/88 p-1 shadow-[0_12px_32px_-12px_rgb(0_0_0/0.28)] backdrop-blur-2xl dark:border-white/14 dark:bg-neutral-900/90">
                <GlassTabs
                  aria-label="App sections"
                  size="md"
                  value={activeTab}
                  onValueChange={onTabChange}
                  highlightClassName="bg-white shadow-sm dark:bg-neutral-800"
                  className="w-full bg-neutral-200/75! dark:bg-neutral-950/70! [&_[role=radio]]:min-h-[42px] [&_[role=radio]]:min-w-0 [&_[role=radio]]:flex-1 [&_[role=radio]]:px-2 [&_[role=radio]]:text-[13px] [&_[role=radio]]:font-medium [&_[role=radio]]:gap-1.5"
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
