import { useState } from 'react'
import { Check, ExternalLink, FileText, Lock, Plus } from 'lucide-react'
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
  onNeedAuth,
}: VaultTabProps) {
  const [togglingExtra, setTogglingExtra] = useState(false)
  const [extraError, setExtraError] = useState<string | null>(null)
  const [kindFilter, setKindFilter] = useState<'all' | 'note' | 'photo' | 'file'>('all')

  const isSubscribed = Boolean(usage?.isSubscribed)
  const usagePercent = Math.max(0, Math.min(100, usage?.usagePercent ?? 0))
  const filteredItems =
    kindFilter === 'all' ? items : items.filter((item) => item.kind === kindFilter)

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
    <div
      className="mx-auto flex w-full max-w-3xl flex-col gap-3"
      style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))' }}
    >
      {/* Top Section: Plan & Usage or Calm Subscribe Card */}
      {!session ? (
        <section
          aria-label="Subscribe to Forever"
          className="pass-card-surface rounded-[20px] p-4 text-white"
        >
          <p className="text-[11px] font-medium tracking-wider text-white/55 uppercase">
            Membership
          </p>
          <h2 className="mt-1 text-[19px] leading-tight font-semibold tracking-tight">
            Subscribe to Forever
          </h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-white/70">
            Monthly plans from $4.99/mo with clear monthly usage and optional never-expiring extra credits.
          </p>
          <button
            type="button"
            onClick={onNeedAuth}
            className="mt-3.5 inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-full bg-white px-4 text-[14px] font-semibold text-black transition-opacity hover:opacity-90"
          >
            <AppleLogoIcon className="size-4" />
            <span>Sign in to Get Started</span>
          </button>
        </section>
      ) : !isSubscribed ? (
        <section
          aria-label="Subscribe to Forever"
          className="pass-card-surface rounded-[20px] p-4 text-white"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-medium tracking-wider text-white/55 uppercase">
                Plan & Usage
              </p>
              <h2 className="mt-1 text-[19px] leading-tight font-semibold tracking-tight">
                Subscribe to Forever
              </h2>
            </div>
            <span className="shrink-0 rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-white/80">
              From $4.99/mo
            </span>
          </div>

          <p className="mt-2 text-[13px] leading-relaxed text-white/70">
            Prepaid monthly plans with transparent monthly usage and optional extra credits. Browse freely, subscribe in one tap when ready to post, chat, or save to Vault.
          </p>

          {usage && usage.extraCreditsCents > 0 && (
            <div className="mt-3 flex items-center justify-between rounded-xl border border-white/12 bg-white/[0.05] px-3 py-2 text-[12px]">
              <span className="text-white/70">Prepaid Extra Usage</span>
              <span className="font-semibold tabular-nums">{usage.extraCreditsDisplay}</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => onOpenApplePay('plans')}
            className="mt-3.5 inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-full bg-white px-4 text-[14px] font-semibold text-black transition-opacity hover:opacity-90"
          >
            <AppleLogoIcon className="size-4" />
            <span>Choose a Monthly Plan</span>
          </button>
        </section>
      ) : (
        <section aria-label="Plan and Usage" className="surface-card rounded-[18px] p-3.5">
          {/* Compact plan + monthly usage progress */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-baseline gap-1.5">
              <h2 className="truncate text-[15px] leading-tight font-semibold tracking-tight text-white">
                {usage?.planName ?? 'Forever'}
              </h2>
              <span className="shrink-0 text-[12px] text-[#8e8e98] tabular-nums">
                {usage?.priceDisplay ?? '$4.99/mo'}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <span className="text-[13px] font-semibold text-white tabular-nums">
                {usagePercent}% used
              </span>
              <button
                type="button"
                onClick={() => onOpenApplePay('plans')}
                className="inline-flex min-h-[28px] items-center rounded-full border border-white/12 bg-black px-2.5 text-[11.5px] font-medium text-white transition-colors hover:border-white/25"
              >
                Change
              </button>
            </div>
          </div>

          <div
            role="progressbar"
            aria-label="Monthly usage percentage"
            aria-valuenow={usagePercent}
            aria-valuemin={0}
            aria-valuemax={100}
            className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#1a1a1e]"
          >
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${
                usagePercent >= 90 ? 'bg-[#2997ff]' : 'bg-white'
              }`}
              style={{ width: usagePercent > 0 ? `max(6px, ${usagePercent}%)` : '0%' }}
            />
          </div>

          <p className="mt-1.5 text-[11.5px] text-[#8e8e98]">
            Resets {usage ? formatDateShort(usage.renewsAt) : 'monthly'}
            {usage?.usingExtraCredits ? ' · Using Extra Usage' : ''}
          </p>

          <div className="my-2.5 h-px bg-white/10" />

          {/* Compact Extra Usage row */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[13px] font-semibold tracking-tight text-white tabular-nums">
                  {usage?.extraCreditsDisplay ?? '$0.00'}{' '}
                  <span className="text-[12px] font-normal text-[#8e8e98]">extra credits</span>
                </p>
              </div>

              <button
                type="button"
                onClick={() => onOpenApplePay('credits')}
                className="inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-full bg-white px-3 text-[12px] font-semibold text-black transition-opacity hover:opacity-90"
              >
                <Plus className="size-3.5 stroke-[2.4]" aria-hidden="true" />
                <span>Add Credits</span>
              </button>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span id="auto-extra-usage-label" className="text-[12px] leading-snug text-[#8e8e98]">
                Auto-use when plan hits 100%
              </span>

              <button
                type="button"
                role="switch"
                aria-labelledby="auto-extra-usage-label"
                aria-checked={Boolean(usage?.autoUseExtraCredits)}
                disabled={togglingExtra}
                onClick={() => void handleToggleAutoUse()}
                className={`relative inline-flex h-[24px] w-[42px] shrink-0 items-center rounded-full p-[3px] transition-colors disabled:opacity-50 ${
                  usage?.autoUseExtraCredits
                    ? 'bg-emerald-500'
                    : 'bg-[#1a1a1e] ring-1 ring-inset ring-white/12'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`block size-[18px] rounded-full bg-white shadow-xs transition-transform ${
                    usage?.autoUseExtraCredits ? 'translate-x-[18px]' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {extraError && (
              <p role="alert" className="text-[12px] font-medium text-rose-400">
                {extraError}
              </p>
            )}
          </div>
        </section>
      )}

      {justSavedLabel && (
        <div
          role="status"
          className="flex items-center gap-1.5 rounded-2xl border border-emerald-500/20 bg-emerald-500/10 px-3.5 py-2 text-[12.5px] font-medium text-emerald-400"
        >
          <Check className="size-4 shrink-0" aria-hidden="true" />
          <span>{justSavedLabel}</span>
        </div>
      )}

      {/* Saved in Vault 2-column grid */}
      <section aria-label="Saved in Vault" className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-baseline gap-2">
            <h2 className="text-[15px] font-semibold tracking-tight text-white">Saved in Vault</h2>
            <span className="text-[12px] text-[#8e8e98] tabular-nums">{items.length}</span>
          </div>

          <button
            type="button"
            onClick={() => {
              if (!session) onNeedAuth()
              else onOpenSaveSheet()
            }}
            className="inline-flex min-h-[32px] items-center gap-1 rounded-full bg-white px-3 text-[12px] font-semibold text-black transition-opacity hover:opacity-90"
          >
            <Plus className="size-3.5 stroke-[2.4]" aria-hidden="true" />
            <span>Save</span>
          </button>
        </div>

        {session && items.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'note', label: 'Notes' },
                { id: 'photo', label: 'Photos' },
                { id: 'file', label: 'Files' },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setKindFilter(f.id)}
                className={`shrink-0 rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                  kindFilter === f.id
                    ? 'bg-white text-black'
                    : 'border border-white/10 bg-[#0b0b0c] text-[#8e8e98] hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}

        {!session ? (
          <div className="surface-card flex flex-col items-center gap-2 rounded-[18px] p-5 text-center">
            <Lock className="size-5 text-[#8e8e98]" aria-hidden="true" />
            <p className="text-[14px] font-semibold text-white">Sign in to open your Vault</p>
            <p className="text-[12px] text-[#8e8e98]">
              Your permanent notes, photos, and files appear here.
            </p>
          </div>
        ) : loading && items.length === 0 ? (
          <div className="grid grid-cols-2 gap-2.5">
            {[0, 1].map((i) => (
              <div key={i} className="surface-card aspect-[4/4.3] animate-pulse rounded-[16px]" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="surface-card rounded-[18px] p-5 text-center">
            <p className="text-[14px] font-semibold text-white">Your Vault is empty</p>
            <p className="mt-1 text-[12px] text-[#8e8e98]">
              Tap Save above to store a note, photo, or file permanently.
            </p>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="surface-card rounded-[18px] p-5 text-center">
            <p className="text-[14px] font-semibold text-white">No matching items</p>
          </div>
        ) : (
          <ul role="list" className="grid grid-cols-2 gap-2.5 @[38rem]:grid-cols-3">
            {filteredItems.map((item) => {
              const rawHref = vaultRawHref(item.rawUrl)
              const isImage = item.kind === 'photo' || item.mime.startsWith('image/')
              return (
                <li key={item.id}>
                  <article className="surface-card group flex h-full flex-col overflow-hidden rounded-[16px] transition-colors hover:border-white/20">
                    <a
                      href={rawHref}
                      target="_blank"
                      rel="noreferrer"
                      className="flex h-full flex-col focus-visible:outline-none"
                    >
                      {isImage ? (
                        <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#121214]">
                          <img
                            src={rawHref}
                            alt={item.title}
                            loading="lazy"
                            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                          />
                        </div>
                      ) : (
                        <div className="flex aspect-[4/3] w-full flex-col justify-between bg-[#121214]/80 p-3">
                          <FileText className="size-4 text-[#8e8e98]" aria-hidden="true" />
                          <p className="line-clamp-4 text-[12px] leading-snug text-[#a1a1aa]">
                            {item.previewText || item.fileName}
                          </p>
                        </div>
                      )}

                      <div className="flex items-start justify-between gap-1.5 border-t border-white/[0.08] px-2.5 py-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-[12.5px] font-semibold text-white">
                            {item.title}
                          </h3>
                          <p className="mt-0.5 truncate text-[11px] text-[#8e8e98] tabular-nums">
                            {item.sizeLabel} · {formatDateShort(item.createdAt)}
                          </p>
                        </div>
                        <ExternalLink
                          className="mt-0.5 size-3 shrink-0 text-[#8e8e98] opacity-60 transition-opacity group-hover:opacity-100"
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
    </div>
  )
}
