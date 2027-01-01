import { useEffect, useRef, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { Check, ExternalLink, X } from 'lucide-react'
import type {
  CreditPackId,
  ExtraCreditPack,
  PlanId,
  SubscriptionPlan,
} from '@/lib/types'
import { OledSheet } from './OledSheet'

interface BillingSheetProps {
  open: boolean
  initialTab?: 'plans' | 'credits'
  plans: SubscriptionPlan[]
  creditPacks: ExtraCreditPack[]
  currentPlanId: PlanId | null
  isSubscribed?: boolean
  extraCreditsDisplay?: string
  billingEnabled: boolean
  localBillingEnabled?: boolean
  portalEnabled?: boolean
  onOpenChange: (open: boolean) => void
  onStartCheckout: (params: { planId?: PlanId; packId?: CreditPackId }) => Promise<void>
  onActivateLocalBilling: (params: { planId?: PlanId; packId?: CreditPackId }) => Promise<void>
  onOpenBillingPortal?: () => Promise<void>
}

export function BillingSheet({
  open,
  initialTab = 'plans',
  plans,
  creditPacks,
  currentPlanId,
  isSubscribed,
  extraCreditsDisplay = '$0.00',
  billingEnabled,
  localBillingEnabled = false,
  portalEnabled = false,
  onOpenChange,
  onStartCheckout,
  onActivateLocalBilling,
  onOpenBillingPortal,
}: BillingSheetProps) {
  const [sheetTab, setSheetTab] = useState<'plans' | 'credits'>(initialTab)
  const [selectedPackId, setSelectedPackId] = useState<CreditPackId>('credits_5')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [portalLoading, setPortalLoading] = useState(false)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setError(null)
      setSheetTab(initialTab)
      setSelectedPackId(creditPacks[0]?.id ?? 'credits_5')
    }
    wasOpenRef.current = open
  }, [open, initialTab, creditPacks])

  // Single simple Forever plan ($4.99/mo); preserve legacy currentPlanId display if already active
  const primaryPlan =
    (currentPlanId ? plans.find((p) => p.id === currentPlanId) : null) ??
    plans.find((p) => p.id === 'forever') ??
    plans[0] ??
    null
  const activePack = creditPacks.find((p) => p.id === selectedPackId) ?? creditPacks[0] ?? null
  const hasActiveSubscription = Boolean(isSubscribed ?? currentPlanId)
  const canPurchase = billingEnabled || localBillingEnabled
  const showManagePortal = hasActiveSubscription && portalEnabled && Boolean(onOpenBillingPortal)
  const usesExternalBrowserCheckout = billingEnabled && Capacitor.isNativePlatform()

  const handleAction = async () => {
    if (!canPurchase || submitting || portalLoading) return
    if (sheetTab === 'plans' && hasActiveSubscription) return
    setError(null)
    setSubmitting(true)
    try {
      const params =
        sheetTab === 'plans'
          ? primaryPlan
            ? { planId: primaryPlan.id }
            : null
          : activePack
            ? { packId: activePack.id }
            : null
      if (!params) return

      if (billingEnabled) {
        await onStartCheckout(params)
      } else if (localBillingEnabled) {
        await onActivateLocalBilling(params)
        onOpenChange(false)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete purchase right now.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleManagePortal = async () => {
    if (!onOpenBillingPortal || portalLoading || submitting) return
    setError(null)
    setPortalLoading(true)
    try {
      await onOpenBillingPortal()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to open subscription management right now.',
      )
    } finally {
      setPortalLoading(false)
    }
  }

  const activePriceDisplay =
    sheetTab === 'plans' ? primaryPlan?.priceDisplay : activePack?.priceDisplay

  const ctaLabel = submitting
    ? billingEnabled
      ? 'Opening Checkout...'
      : sheetTab === 'plans'
        ? 'Activating...'
        : 'Adding Credits...'
    : sheetTab === 'plans'
      ? hasActiveSubscription
        ? 'Subscribed'
        : activePriceDisplay
          ? `Subscribe · ${activePriceDisplay}`
          : 'Subscribe'
      : activePriceDisplay
        ? `Add Credits · ${activePriceDisplay}`
        : 'Add Credits'

  return (
    <OledSheet
      open={open}
      ariaLabel="Forever Membership and Extra Credits"
      onOpenChange={onOpenChange}
      size="compact"
    >
      <div className="flex h-full w-full flex-col bg-black">
        {/* Top bar */}
        <header
          className="shrink-0 border-b border-[#2f3336] bg-black"
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
        >
          <div className="flex h-[52px] items-center justify-between px-2">
            <button
              type="button"
              aria-label="Close subscription sheet"
              onClick={() => onOpenChange(false)}
              className="inline-flex size-11 items-center justify-center rounded-full text-[#e7e9ea] transition-colors hover:bg-[#16181c]"
            >
              <X className="size-5" aria-hidden="true" />
            </button>

            <h2 className="text-[17px] font-bold tracking-tight text-[#e7e9ea]">
              {sheetTab === 'plans' ? 'Forever Membership' : 'Extra Credits'}
            </h2>

            <span className="size-11 shrink-0" aria-hidden="true" />
          </div>

          {/* 2-tab strip */}
          <div
            className="grid w-full grid-cols-2"
            role="tablist"
            aria-label="Billing options"
          >
            {(
              [
                { id: 'plans', label: 'Membership' },
                { id: 'credits', label: 'Extra Credits' },
              ] as const
            ).map((tab) => {
              const active = sheetTab === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setSheetTab(tab.id)
                    setError(null)
                  }}
                  className={`relative flex h-11 items-center justify-center text-[14px] font-bold transition-colors ${
                    active ? 'text-[#e7e9ea]' : 'text-[#71767b] hover:text-[#e7e9ea]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-0 h-[3px] w-16 rounded-full bg-[#1d9bf0]"
                    />
                  )}
                </button>
              )
            })}
          </div>
        </header>

        {/* Scrollable body */}
        <div className="forever-scroller min-h-0 flex-1 overflow-y-auto px-5 pt-5 pb-6">
          {sheetTab === 'plans' ? (
            primaryPlan && (
              <div className="rounded-2xl border border-[#2f3336] bg-[#16181c] p-5">
                <div className="flex items-baseline justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <h3 className="truncate text-[20px] font-bold tracking-tight text-white">
                      {primaryPlan.id === 'forever' ? 'Forever' : primaryPlan.name}
                    </h3>
                    {hasActiveSubscription && (
                      <span className="shrink-0 rounded-full bg-[#00ba7c]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[#00ba7c]">
                        Active
                      </span>
                    )}
                  </div>
                  <span className="shrink-0 text-[20px] font-bold text-white tabular-nums">
                    {primaryPlan.priceDisplay}
                  </span>
                </div>

                <p className="mt-2 text-[14px] leading-relaxed text-[#71767b]">
                  One simple membership for permanent posts, encrypted chats, and your personal
                  media vault.
                </p>

                <ul className="mt-4 flex flex-col gap-2.5 border-t border-[#2f3336] pt-4">
                  {(primaryPlan.features.length > 0
                    ? primaryPlan.features.slice(0, 4)
                    : [
                        '100 permanent saves every month',
                        '5 MB permanent photo and note vault',
                        'Unlimited end-to-end encrypted chats',
                      ]
                  ).map((feature) => (
                    <li
                      key={feature}
                      className="flex items-start gap-2.5 text-[14px] leading-snug text-[#e7e9ea]"
                    >
                      <Check
                        className="mt-0.5 size-4 shrink-0 text-[#1d9bf0]"
                        aria-hidden="true"
                      />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>

                <p className="mt-4 text-[12.5px] leading-snug text-[#71767b]">
                  Need more room later? Top up anytime with Extra Credits that never expire.
                </p>
              </div>
            )
          ) : (
            <>
              <p className="text-[14px] leading-snug text-[#71767b]">
                One-time credits for tips, creator subscriptions, and extra vault uploads. Current
                balance:{' '}
                <strong className="font-semibold text-[#e7e9ea] tabular-nums">
                  {extraCreditsDisplay}
                </strong>
                .
              </p>

              <div
                className="mt-4 flex flex-col gap-2.5"
                role="radiogroup"
                aria-label="Extra credit packs"
              >
                {creditPacks.map((pack) => {
                  const selected = pack.id === selectedPackId
                  return (
                    <button
                      key={pack.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => {
                        setSelectedPackId(pack.id)
                        setError(null)
                      }}
                      className={`flex w-full flex-col gap-1 rounded-2xl border p-4 text-left transition-colors ${
                        selected
                          ? 'border-[#1d9bf0] bg-[#16181c]'
                          : 'border-[#2f3336] bg-black hover:bg-[#16181c]/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            aria-hidden="true"
                            className={`flex size-5 shrink-0 items-center justify-center rounded-full border ${
                              selected
                                ? 'border-[#1d9bf0] bg-[#1d9bf0] text-white'
                                : 'border-[#71767b]'
                            }`}
                          >
                            {selected && <Check className="size-3.5 stroke-[2.5]" />}
                          </span>
                          <span className="truncate text-[15px] font-bold text-[#e7e9ea]">
                            {pack.name.replace(/Extra Usage/gi, 'Extra Credits')}
                          </span>
                        </div>
                        <span className="shrink-0 text-[15px] font-bold text-[#e7e9ea] tabular-nums">
                          {pack.priceDisplay}
                        </span>
                      </div>
                      <p className="pl-7.5 text-[13px] leading-snug text-[#71767b]">
                        {pack.summary}
                      </p>
                    </button>
                  )
                })}
              </div>
            </>
          )}

          {error && (
            <p role="alert" className="mt-4 text-[13px] font-medium text-[#f4212e]">
              {error}
            </p>
          )}
        </div>

        {/* Sticky bottom CTA */}
        <footer
          className="shrink-0 border-t border-[#2f3336] bg-black px-5 pt-3"
          style={{ paddingBottom: 'max(0.875rem, env(safe-area-inset-bottom, 0px))' }}
        >
          {canPurchase ? (
            <div className="flex flex-col gap-2">
              <p className="text-center text-[12px] text-[#71767b]">
                {usesExternalBrowserCheckout
                  ? 'Apple Pay & Card via Stripe · Opens in your browser'
                  : billingEnabled
                    ? 'Apple Pay & Card via Stripe · Cancel anytime'
                    : 'Apple Pay & Card via Stripe · Instant test activation'}
              </p>
              {!(sheetTab === 'plans' && hasActiveSubscription) && (
                <button
                  type="button"
                  disabled={submitting || portalLoading || !activePriceDisplay}
                  onClick={() => void handleAction()}
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-[#eff3f4] px-5 text-[15px] font-bold text-black transition-opacity hover:bg-white disabled:opacity-40"
                >
                  <span>{ctaLabel}</span>
                  {usesExternalBrowserCheckout && !submitting && (
                    <ExternalLink className="size-4" aria-hidden="true" />
                  )}
                </button>
              )}
              {showManagePortal && (
                <button
                  type="button"
                  disabled={portalLoading || submitting}
                  onClick={() => void handleManagePortal()}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full border border-[#2f3336] bg-black px-5 text-[14px] font-semibold text-[#e7e9ea] transition-colors hover:border-[#71767b] hover:bg-[#16181c] disabled:opacity-40"
                >
                  <span>{portalLoading ? 'Opening Billing Portal...' : 'Manage subscription'}</span>
                  {!portalLoading && <ExternalLink className="size-3.5" aria-hidden="true" />}
                </button>
              )}
            </div>
          ) : showManagePortal ? (
            <button
              type="button"
              disabled={portalLoading}
              onClick={() => void handleManagePortal()}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full border border-[#2f3336] bg-[#16181c] px-5 text-[15px] font-bold text-[#e7e9ea] transition-colors hover:border-[#71767b] disabled:opacity-40"
            >
              <span>{portalLoading ? 'Opening Billing Portal...' : 'Manage subscription'}</span>
              {!portalLoading && <ExternalLink className="size-4" aria-hidden="true" />}
            </button>
          ) : (
            <p
              role="status"
              className="rounded-xl border border-[#2f3336] bg-[#16181c] px-4 py-3 text-center text-[13.5px] font-medium text-[#71767b]"
            >
              Subscriptions are not enabled on this server yet.
            </p>
          )}
        </footer>
      </div>
    </OledSheet>
  )
}
