import { useState } from 'react'
import { Check, CreditCard, ExternalLink, FileText, Lock, Plus } from 'lucide-react'
import { isStaticOnChainMode, vaultRawHref } from '@/lib/api'
import type { AuthSessionView, BillingUsageResponse, VaultItem } from '@/lib/types'

interface VaultTabProps {
  session: AuthSessionView | null
  usage: BillingUsageResponse | null
  items: VaultItem[]
  loading: boolean
  justSavedLabel?: string | null
  onOpenSaveSheet: () => void
  onOpenBilling: (tab?: 'plans' | 'credits') => void
  onToggleAutoExtraUsage: (enabled: boolean) => Promise<void>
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
  onOpenBilling,
  onToggleAutoExtraUsage,
}: VaultTabProps) {
  const [togglingExtra, setTogglingExtra] = useState(false)
  const [extraError, setExtraError] = useState<string | null>(null)
  const [kindFilter, setKindFilter] = useState<'all' | 'note' | 'photo' | 'file'>('all')
  const [failedThumbIds, setFailedThumbIds] = useState<Record<string, boolean>>({})

  const staticMode = isStaticOnChainMode()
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
      setExtraError(err instanceof Error ? err.message : 'Could not update extra credits setting.')
    } finally {
      setTogglingExtra(false)
    }
  }

  return (
    <div
      className="flex w-full flex-col gap-5 bg-black px-4 pb-6 md:px-6 md:py-5"
      style={{ paddingTop: 'max(1rem, env(safe-area-inset-top, 0px))' }}
    >
      {/* Plan & Usage Card */}
      {!session ? null : staticMode ? (
        <section
          aria-label="Device Vault"
          className="rounded-2xl border border-[#2f3336] bg-[#16181c] p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-baseline gap-1.5">
              <h2 className="truncate text-[16px] leading-tight font-bold tracking-tight text-[#e7e9ea]">
                Device Vault
              </h2>
              <span className="shrink-0 text-[12.5px] text-[#71767b]">On-Device</span>
            </div>

            <span className="shrink-0 text-[13px] font-bold text-[#e7e9ea] tabular-nums">
              {usagePercent}% used
            </span>
          </div>

          <div
            role="progressbar"
            aria-label="Device Vault usage percentage"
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

          <p className="mt-2 text-[12.5px] leading-snug text-[#71767b]">
            Saved locally in this browser with Web Crypto SHA-256 checks.
          </p>
        </section>
      ) : !isSubscribed ? (
        <section
          aria-label="Subscribe to Forever"
          className="rounded-2xl border border-[#2f3336] bg-[#16181c] p-4 text-[#e7e9ea]"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold tracking-wider text-[#71767b] uppercase">
                Plan & Usage
              </p>
              <h2 className="mt-1 text-[19px] leading-tight font-bold tracking-tight text-white">
                Subscribe to Forever
              </h2>
            </div>
            <span className="shrink-0 rounded-full border border-[#2f3336] bg-black px-2.5 py-1 text-[11.5px] font-semibold text-[#e7e9ea] tabular-nums">
              $4.99/mo
            </span>
          </div>

          <p className="mt-2 text-[13.5px] leading-relaxed text-[#71767b]">
            One simple membership to publish posts, send private messages, and save photos and notes
            in your Vault.
          </p>

          {usage && usage.extraCreditsCents > 0 && (
            <div className="mt-3 flex items-center justify-between rounded-xl border border-[#2f3336] bg-black px-3 py-2 text-[12.5px]">
              <span className="text-[#71767b]">Extra Credits</span>
              <span className="font-semibold text-[#e7e9ea] tabular-nums">
                {usage.extraCreditsDisplay}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => onOpenBilling('plans')}
            className="mt-3.5 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full bg-[#eff3f4] px-4 text-[14px] font-bold text-black transition-opacity hover:bg-white"
          >
            <CreditCard className="size-4" aria-hidden="true" />
            <span>Subscribe · $4.99/mo</span>
          </button>
        </section>
      ) : (
        <section
          aria-label="Plan and Usage"
          className="rounded-2xl border border-[#2f3336] bg-[#16181c] p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-baseline gap-1.5">
              <h2 className="truncate text-[16px] leading-tight font-bold tracking-tight text-[#e7e9ea]">
                {usage?.planName ?? 'Starter'}
              </h2>
              <span className="shrink-0 text-[12.5px] text-[#71767b] tabular-nums">
                {usage?.priceDisplay ?? '$4.99/mo'}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <span className="text-[13px] font-bold text-[#e7e9ea] tabular-nums">
                {usagePercent}% used
              </span>
              <button
                type="button"
                onClick={() => onOpenBilling('plans')}
                className="inline-flex min-h-[30px] items-center rounded-full border border-[#2f3336] bg-black px-3 text-[12px] font-semibold text-[#e7e9ea] transition-colors hover:border-[#71767b]"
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
            className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#2f3336]"
          >
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${
                usagePercent >= 90 ? 'bg-[#1d9bf0]' : 'bg-[#eff3f4]'
              }`}
              style={{ width: usagePercent > 0 ? `max(6px, ${usagePercent}%)` : '0%' }}
            />
          </div>

          <p className="mt-1.5 text-[12px] text-[#71767b]">
            Resets {usage ? formatDateShort(usage.renewsAt) : 'monthly'}
            {usage?.usingExtraCredits ? ' · Using Extra Credits' : ''}
          </p>

          <div className="my-3 h-px bg-[#2f3336]" />

          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 truncate text-[13.5px] font-bold text-[#e7e9ea] tabular-nums">
                {usage?.extraCreditsDisplay ?? '$0.00'}{' '}
                <span className="text-[12.5px] font-normal text-[#71767b]">extra credits</span>
              </p>

              <button
                type="button"
                onClick={() => onOpenBilling('credits')}
                className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full bg-[#eff3f4] px-3 text-[12px] font-bold text-black transition-opacity hover:bg-white"
              >
                <Plus className="size-3.5 stroke-[2.5]" aria-hidden="true" />
                <span>Add Credits</span>
              </button>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span id="auto-extra-usage-label" className="text-[12.5px] leading-snug text-[#71767b]">
                Auto-use when plan hits 100%
              </span>

              <button
                type="button"
                role="switch"
                aria-labelledby="auto-extra-usage-label"
                aria-checked={Boolean(usage?.autoUseExtraCredits)}
                disabled={togglingExtra}
                onClick={() => void handleToggleAutoUse()}
                className={`relative inline-flex h-[26px] w-[44px] shrink-0 items-center rounded-full p-[3px] transition-colors disabled:opacity-50 ${
                  usage?.autoUseExtraCredits
                    ? 'bg-[#00ba7c]'
                    : 'bg-black ring-1 ring-inset ring-[#2f3336]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`block size-[20px] rounded-full bg-white transition-transform ${
                    usage?.autoUseExtraCredits ? 'translate-x-[18px]' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {extraError && (
              <p role="alert" className="text-[12px] font-medium text-[#f4212e]">
                {extraError}
              </p>
            )}
          </div>
        </section>
      )}

      {justSavedLabel && (
        <div
          role="status"
          className="flex items-center gap-1.5 rounded-xl border border-[#00ba7c]/25 bg-[#00ba7c]/10 px-3.5 py-2 text-[13px] font-medium text-[#00ba7c]"
        >
          <Check className="size-4 shrink-0" aria-hidden="true" />
          <span>{justSavedLabel}</span>
        </div>
      )}

      {/* Saved in Vault */}
      <section aria-label="Saved in Vault" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h2 className="text-[16px] font-bold tracking-tight text-[#e7e9ea]">Saved in Vault</h2>
            <span className="text-[13px] text-[#71767b] tabular-nums">{items.length}</span>
          </div>

          <button
            type="button"
            onClick={onOpenSaveSheet}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-[#eff3f4] px-3.5 text-[12.5px] font-bold text-black transition-opacity hover:bg-white"
          >
            <Plus className="size-3.5 stroke-[2.5]" aria-hidden="true" />
            <span>Save</span>
          </button>
        </div>

        {session && items.length > 0 && (
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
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
                className={`shrink-0 rounded-full px-3 py-1 text-[12.5px] font-semibold transition-colors ${
                  kindFilter === f.id
                    ? 'bg-[#eff3f4] text-black'
                    : 'border border-[#2f3336] bg-[#16181c] text-[#71767b] hover:text-[#e7e9ea]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}

        {!session ? (
          <div className="flex flex-col items-center gap-2 rounded-2xl border border-[#2f3336] bg-[#16181c] p-6 text-center">
            <Lock className="size-5 text-[#71767b]" aria-hidden="true" />
            <p className="text-[15px] font-bold text-[#e7e9ea]">Sign in to open your Vault</p>
            <p className="text-[13px] text-[#71767b]">
              Your notes, photos, and files appear here.
            </p>
          </div>
        ) : loading && items.length === 0 ? (
          <div className="grid grid-cols-2 gap-2.5">
            {[0, 1].map((i) => (
              <div
                key={i}
                className="aspect-[4/4.3] animate-pulse rounded-2xl border border-[#2f3336] bg-[#16181c]"
              />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-2xl border border-[#2f3336] bg-[#16181c] p-6 text-center">
            <p className="text-[15px] font-bold text-[#e7e9ea]">Your Vault is empty</p>
            <p className="mt-1 text-[13px] text-[#71767b]">
              Tap Save above to store a note, photo, or file.
            </p>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="rounded-2xl border border-[#2f3336] bg-[#16181c] p-6 text-center">
            <p className="text-[15px] font-bold text-[#e7e9ea]">No matching items</p>
          </div>
        ) : (
          <ul role="list" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {filteredItems.map((item) => {
              const rawHref = vaultRawHref(item.rawUrl)
              const isImage =
                (item.kind === 'photo' || item.mime.startsWith('image/')) &&
                !failedThumbIds[item.id]
              return (
                <li key={item.id}>
                  <article className="group flex h-full flex-col overflow-hidden rounded-2xl border border-[#2f3336] bg-[#16181c] transition-colors hover:border-[#71767b]">
                    <a
                      href={rawHref}
                      target="_blank"
                      rel="noreferrer"
                      className="flex h-full flex-col focus-visible:outline-none"
                    >
                      {isImage ? (
                        <div className="relative aspect-[4/3] w-full overflow-hidden bg-black">
                          <img
                            src={rawHref}
                            alt={item.title}
                            loading="lazy"
                            onError={() =>
                              setFailedThumbIds((prev) => ({ ...prev, [item.id]: true }))
                            }
                            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                          />
                        </div>
                      ) : (
                        <div className="flex aspect-[4/3] w-full flex-col justify-between bg-black/50 p-3">
                          <FileText className="size-4 text-[#71767b]" aria-hidden="true" />
                          <p className="line-clamp-4 text-[12px] leading-snug text-[#71767b]">
                            {item.previewText || item.fileName}
                          </p>
                        </div>
                      )}

                      <div className="flex items-start justify-between gap-1.5 border-t border-[#2f3336] px-2.5 py-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-[13px] font-bold text-[#e7e9ea]">
                            {item.title}
                          </h3>
                          <p className="mt-0.5 truncate text-[11px] text-[#71767b] tabular-nums">
                            {item.sizeLabel} · {formatDateShort(item.createdAt)}
                          </p>
                        </div>
                        <ExternalLink
                          className="mt-0.5 size-3 shrink-0 text-[#71767b] transition-colors group-hover:text-[#e7e9ea]"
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
