import { useState } from 'react'
import {
  Check,
  ChevronRight,
  ExternalLink,
  FileText,
  Lock,
  Plus,
  Settings,
} from 'lucide-react'
import { AppleLogoIcon } from './Icons'
import { vaultRawHref } from '@/lib/api'
import type { AuthSessionView, BillingUsageResponse, VaultItem } from '@/lib/types'

interface VaultTabProps {
  session: AuthSessionView | null
  usage: BillingUsageResponse | null
  items: VaultItem[]
  loading: boolean
  justSavedLabel?: string | null
  onOpenSaveSheet: () => void
  onOpenApplePay: (tab?: 'plans' | 'credits') => void
  onToggleAutoExtraUsage: (enabled: boolean) => Promise<void>
  onOpenSettings: () => void
  onNeedAuth: () => void
}

function formatDateShort(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function VaultTab({
  session,
  usage,
  items,
  loading,
  justSavedLabel = null,
  onOpenSaveSheet,
  onOpenApplePay,
  onToggleAutoExtraUsage,
  onOpenSettings,
  onNeedAuth,
}: VaultTabProps) {
  const [togglingExtra, setTogglingExtra] = useState(false)
  const [extraError, setExtraError] = useState<string | null>(null)

  const isSubscribed = Boolean(usage?.isSubscribed)
  const usagePercent = Math.max(0, Math.min(100, usage?.usagePercent ?? 0))

  const handleToggleAutoUse = async () => {
    if (!usage || togglingExtra) return
    setExtraError(null)
    setTogglingExtra(true)
    try {
      await onToggleAutoExtraUsage(!usage.autoUseExtraCredits)
    } catch (err) {
      setExtraError(err instanceof Error ? err.message : 'Could not update extra usage setting.')
    } finally {
      setTogglingExtra(false)
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      {/* Top Section: OpenAI / Antigravity-style Plan & Usage or Calm Subscribe Card */}
      {!session ? (
        <section
          aria-label="Subscribe to Forever"
          className="pass-card-surface rounded-[22px] p-5 text-white"
        >
          <p className="text-[11px] font-medium tracking-wider text-white/55 uppercase">
            Membership
          </p>
          <h2 className="mt-1 text-[20px] leading-tight font-semibold tracking-tight">
            Subscribe to Forever
          </h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-white/70">
            Monthly plans from $4.99/mo with clear monthly usage and optional never-expiring extra credits.
          </p>
          <button
            type="button"
            onClick={onNeedAuth}
            className="mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full bg-white px-4 text-[14px] font-semibold text-neutral-950 transition-opacity hover:opacity-90"
          >
            <AppleLogoIcon className="size-4" />
            <span>Sign in to Get Started</span>
          </button>
        </section>
      ) : !isSubscribed ? (
        <section
          aria-label="Subscribe to Forever"
          className="pass-card-surface rounded-[22px] p-5 text-white"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-medium tracking-wider text-white/55 uppercase">
                Plan & Usage
              </p>
              <h2 className="mt-1 text-[20px] leading-tight font-semibold tracking-tight">
                Subscribe to Forever
              </h2>
            </div>
            <span className="shrink-0 rounded-full border border-white/15 bg-white/8 px-2.5 py-1 text-[11px] font-medium text-white/80">
              From $4.99/mo
            </span>
          </div>

          <p className="mt-2 text-[13px] leading-relaxed text-white/70">
            Prepaid monthly plans with transparent monthly usage and optional extra credits. Browse freely, subscribe in one tap when ready to post, chat, or save to Vault.
          </p>

          {usage && usage.extraCreditsCents > 0 && (
            <div className="mt-3 flex items-center justify-between rounded-xl border border-white/12 bg-white/6 px-3 py-2 text-[12px]">
              <span className="text-white/70">Prepaid Extra Usage</span>
              <span className="font-semibold tabular-nums">{usage.extraCreditsDisplay}</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => onOpenApplePay('plans')}
            className="mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full bg-white px-4 text-[14px] font-semibold text-neutral-950 transition-opacity hover:opacity-90"
          >
            <AppleLogoIcon className="size-4" />
            <span>Choose a Monthly Plan</span>
          </button>
        </section>
      ) : (
        <section
          aria-label="Plan and Usage"
          className="surface-card rounded-[22px] p-4"
        >
          {/* Plan header row */}
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-medium tracking-wider text-[var(--ink-secondary)] uppercase">
                Plan & Usage
              </p>
              <h2 className="mt-0.5 truncate text-[17px] leading-tight font-semibold tracking-tight text-[var(--ink-primary)]">
                {usage?.planName ?? 'Forever'}{' '}
                <span className="font-normal text-[var(--ink-secondary)] tabular-nums">
                  · {usage?.priceDisplay ?? '$4.99/mo'}
                </span>
              </h2>
            </div>

            <button
              type="button"
              onClick={() => onOpenApplePay('plans')}
              className="inline-flex min-h-[34px] shrink-0 items-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-app)] px-3.5 text-[12px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--border-strong)]"
            >
              Change
            </button>
          </div>

          {/* Big clear Monthly Usage % row */}
          <div className="mt-4">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[13px] font-medium text-[var(--ink-secondary)]">
                Monthly usage
              </span>
              <span className="text-[16px] font-semibold tracking-tight text-[var(--ink-primary)] tabular-nums">
                {usagePercent}% used
              </span>
            </div>

            <div
              role="progressbar"
              aria-label="Monthly usage percentage"
              aria-valuenow={usagePercent}
              aria-valuemin={0}
              aria-valuemax={100}
              className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[var(--surface-elevated)]"
            >
              <div
                className={`h-full rounded-full transition-[width] duration-300 ${
                  usagePercent >= 90
                    ? 'bg-[#0071e3] dark:bg-[#2997ff]'
                    : 'bg-[var(--ink-primary)]'
                }`}
                style={{ width: usagePercent > 0 ? `max(6px, ${usagePercent}%)` : '0%' }}
              />
            </div>

            <p className="mt-1.5 text-[12px] text-[var(--ink-secondary)]">
              Resets {usage ? formatDateShort(usage.renewsAt) : 'monthly'}
              {usage?.usingExtraCredits ? ' · Using Extra Usage' : ''}
            </p>
          </div>

          {/* Hairline divider */}
          <div className="my-4 h-px bg-[var(--border-subtle)]" />

          {/* Extra Usage section */}
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-[var(--ink-secondary)]">
                  Extra Usage
                </p>
                <p className="mt-0.5 text-[16px] font-semibold tracking-tight text-[var(--ink-primary)] tabular-nums">
                  {usage?.extraCreditsDisplay ?? '$0.00'}{' '}
                  <span className="text-[13px] font-normal text-[var(--ink-secondary)]">
                    balance
                  </span>
                </p>
              </div>

              <button
                type="button"
                onClick={() => onOpenApplePay('credits')}
                className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-full bg-[var(--ink-primary)] px-3.5 text-[12px] font-semibold text-[var(--ink-inverse)] transition-opacity hover:opacity-90"
              >
                <Plus className="size-3.5 stroke-[2.4]" aria-hidden="true" />
                <span>Add Credits</span>
              </button>
            </div>

            <div className="flex items-center justify-between gap-3 pt-0.5">
              <span
                id="auto-extra-usage-label"
                className="text-[13px] leading-snug text-[var(--ink-secondary)]"
              >
                Auto-use when plan hits 100%
              </span>

              <button
                type="button"
                role="switch"
                aria-labelledby="auto-extra-usage-label"
                aria-checked={Boolean(usage?.autoUseExtraCredits)}
                disabled={togglingExtra}
                onClick={() => void handleToggleAutoUse()}
                className={`relative inline-flex h-[28px] w-[46px] shrink-0 items-center rounded-full p-[3px] transition-colors disabled:opacity-50 ${
                  usage?.autoUseExtraCredits
                    ? 'bg-emerald-500'
                    : 'bg-[var(--surface-elevated)] ring-1 ring-inset ring-[var(--border-subtle)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`block size-[22px] rounded-full bg-white shadow-xs transition-transform ${
                    usage?.autoUseExtraCredits ? 'translate-x-[18px]' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {extraError && (
              <p role="alert" className="text-[12px] font-medium text-[var(--danger)]">
                {extraError}
              </p>
            )}
          </div>
        </section>
      )}

      {justSavedLabel && (
        <div
          role="status"
          className="flex items-center gap-1.5 rounded-2xl border border-emerald-500/20 bg-emerald-500/10 px-3.5 py-2.5 text-[13px] font-medium text-[var(--success)]"
        >
          <Check className="size-4 shrink-0" aria-hidden="true" />
          <span>{justSavedLabel}</span>
        </div>
      )}

      {/* Bottom Section: Saved in Vault + 2-column Apple Photos/Notes Grid */}
      <section aria-label="Saved in Vault" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-baseline gap-2">
            <h2 className="text-[16px] font-semibold tracking-tight text-[var(--ink-primary)]">
              Saved in Vault
            </h2>
            <span className="text-[12px] text-[var(--ink-secondary)] tabular-nums">
              {items.length}
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              if (!session) onNeedAuth()
              else onOpenSaveSheet()
            }}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-[var(--ink-primary)] px-3.5 text-[12px] font-semibold text-[var(--ink-inverse)] transition-opacity hover:opacity-90"
          >
            <Plus className="size-3.5 stroke-[2.4]" aria-hidden="true" />
            <span>Save</span>
          </button>
        </div>

        {!session ? (
          <div className="surface-card flex flex-col items-center gap-2.5 rounded-[20px] p-6 text-center">
            <Lock className="size-6 text-[var(--ink-secondary)]" aria-hidden="true" />
            <p className="text-[14px] font-semibold">Sign in to open your Vault</p>
            <p className="text-[12px] text-[var(--ink-secondary)]">
              Your permanent notes, photos, and files appear here.
            </p>
          </div>
        ) : loading && items.length === 0 ? (
          <div className="grid grid-cols-2 gap-2.5">
            {[0, 1].map((i) => (
              <div key={i} className="surface-card aspect-[4/4.3] animate-pulse rounded-[18px]" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="surface-card rounded-[20px] p-6 text-center">
            <p className="text-[14px] font-semibold">Your Vault is empty</p>
            <p className="mt-1 text-[12px] text-[var(--ink-secondary)]">
              Tap Save above to store a note, photo, or file permanently.
            </p>
          </div>
        ) : (
          <ul role="list" className="grid grid-cols-2 gap-2.5 @[38rem]:grid-cols-3">
            {items.map((item) => {
              const rawHref = vaultRawHref(item.rawUrl)
              const isImage = item.kind === 'photo' || item.mime.startsWith('image/')
              return (
                <li key={item.id}>
                  <article className="surface-card group flex h-full flex-col overflow-hidden rounded-[18px] transition-colors hover:border-[var(--border-strong)]">
                    <a
                      href={rawHref}
                      target="_blank"
                      rel="noreferrer"
                      className="flex h-full flex-col focus-visible:outline-none"
                    >
                      {isImage ? (
                        <div className="relative aspect-[4/3] w-full overflow-hidden bg-[var(--surface-elevated)]">
                          <img
                            src={rawHref}
                            alt={item.title}
                            loading="lazy"
                            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                          />
                        </div>
                      ) : (
                        <div className="flex aspect-[4/3] w-full flex-col justify-between bg-[var(--surface-elevated)]/65 p-3">
                          <FileText
                            className="size-4 text-[var(--ink-secondary)]"
                            aria-hidden="true"
                          />
                          <p className="line-clamp-4 text-[12px] leading-snug text-[var(--ink-secondary)]">
                            {item.previewText || item.fileName}
                          </p>
                        </div>
                      )}

                      <div className="flex items-start justify-between gap-1.5 border-t border-[var(--border-subtle)] px-3 py-2.5">
                        <div className="min-w-0">
                          <h3 className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
                            {item.title}
                          </h3>
                          <p className="mt-0.5 truncate text-[11px] text-[var(--ink-secondary)] tabular-nums">
                            {item.sizeLabel} · {formatDateShort(item.createdAt)}
                          </p>
                        </div>
                        <ExternalLink
                          className="mt-0.5 size-3 shrink-0 text-[var(--ink-secondary)] opacity-60 transition-opacity group-hover:opacity-100"
                          aria-hidden="true"
                        />
                      </div>
                    </a>
                  </article>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {/* Settings row */}
      <button
        type="button"
        onClick={onOpenSettings}
        className="surface-card flex min-h-[58px] w-full items-center justify-between gap-3 rounded-[18px] px-3.5 py-3 text-left transition-colors hover:border-[var(--border-strong)]"
      >
        <div className="flex items-center gap-3">
          <span className="flex size-9 items-center justify-center rounded-xl bg-[var(--surface-elevated)] text-[var(--ink-primary)]">
            <Settings className="size-4" aria-hidden="true" />
          </span>
          <div>
            <p className="text-[14px] font-semibold">Settings & Account</p>
            <p className="text-[12px] text-[var(--ink-secondary)]">
              Appearance, handle, and security details
            </p>
          </div>
        </div>
        <ChevronRight className="size-4 text-[var(--ink-secondary)]" aria-hidden="true" />
      </button>
    </div>
  )
}
