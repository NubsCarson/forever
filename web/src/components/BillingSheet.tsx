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

function getPlanDisplayName(plan: SubscriptionPlan): string {
  if (plan.id === 'forever') return 'Starter'
  if (plan.id === 'plus') return 'Plus'
  if (plan.id === 'pro') return 'Pro'
  return plan.name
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
  const [selectedPlanId, setSelectedPlanId] = useState<PlanId>(currentPlanId ?? 'forever')
  const [selectedPackId, setSelectedPackId] = useState<CreditPackId>('credits_5')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [portalLoading, setPortalLoading] = useState(false)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setError(null)
      setSheetTab(initialTab)
      setSelectedPlanId(currentPlanId ?? plans[0]?.id ?? 'forever')
      setSelectedPackId(creditPacks[0]?.id ?? 'credits_5')
    }
    wasOpenRef.current = open
  }, [open, initialTab, currentPlanId, plans, creditPacks])

  const activePlan = plans.find((p) => p.id === selectedPlanId) ?? plans[0] ?? null
  const activePack = creditPacks.find((p) => p.id === selectedPackId) ?? creditPacks[0] ?? null
  const hasActiveSubscription = Boolean(isSubscribed ?? currentPlanId)
  const isSelectedCurrentPlan =
    sheetTab === 'plans' && hasActiveSubscription && activePlan?.id === currentPlanId
  const canPurchase = billingEnabled || localBillingEnabled
  const showManagePortal = hasActiveSubscription && portalEnabled && Boolean(onOpenBillingPortal)
  const usesExternalBrowserCheckout = billingEnabled && Capacitor.isNativePlatform()

  const handleAction = async () => {
    if (!canPurchase || submitting || portalLoading || isSelectedCurrentPlan) return
    setError(null)
    setSubmitting(true)
    try {
      const params =
        sheetTab === 'plans'
          ? activePlan
            ? { planId: activePlan.id }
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
    sheetTab === 'plans' ? activePlan?.priceDisplay : activePack?.priceDisplay

  const ctaLabel = submitting
    ? billingEnabled
      ? 'Opening Checkout...'
      : sheetTab === 'plans'
        ? 'Activating...'
        : 'Adding Credits...'
    : isSelectedCurrentPlan
      ? 'Current Plan'
      : sheetTab === 'plans'
        ? activePriceDisplay
          ? `${hasActiveSubscription ? 'Switch Plan' : 'Subscribe'} · ${activePriceDisplay}`
          : hasActiveSubscription
            ? 'Switch Plan'
            : 'Subscribe'
        : activePriceDisplay
          ? `Add Credits · ${activePriceDisplay}`
          : 'Add Credits'

  return (
    <OledSheet
      open={open}
      ariaLabel="Subscription and Extra Credits"
      onOpenChange={onOpenChange}
      zIndexClass="z-[55]"
    >
      <div className="mx-auto flex h-full w-full max-w-[600px] flex-col bg-black">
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
              {sheetTab === 'plans' ? 'Subscribe' : 'Extra Credits'}
            </h2>

            <span className="size-11 shrink-0" aria-hidden="true" />
          </div>

          {/* Flush X-style 2-tab strip */}
          <div
            className="grid w-full grid-cols-2"
            role="tablist"
            aria-label="Billing options"
          >
            {(
              [
                { id: 'plans', label: 'Plans' },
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

        {/* Scrollable options */}
        <div className="forever-scroller min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-6">
          <p className="text-[14px] leading-snug text-[#71767b]">
            {sheetTab === 'plans'
              ? 'Choose a monthly plan for permanent posts, media uploads, and private chats.'
              : `One-time credits that never expire. Current balance: ${extraCreditsDisplay}.`}
          </p>

          {sheetTab === 'plans' ? (
            <div
              className="mt-4 flex flex-col gap-3"
              role="radiogroup"
              aria-label="Monthly subscription plans"
            >
              {plans.map((plan) => {
                const selected = plan.id === selectedPlanId
                const isCurrent = plan.id === currentPlanId
                const displayName = getPlanDisplayName(plan)
                return (
                  <button
                    key={plan.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => {
                      setSelectedPlanId(plan.id)
                      setError(null)
                    }}
                    className={`flex w-full flex-col gap-2 rounded-2xl border p-4 text-left transition-colors ${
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
                        <span className="truncate text-[16px] font-bold text-[#e7e9ea]">
                          {displayName}
                        </span>
                        {plan.popular && (
                          <span className="shrink-0 rounded-full bg-[#1d9bf0]/15 px-2 py-0.5 text-[11px] font-semibold text-[#1d9bf0]">
                            Popular
                          </span>
                        )}
                        {isCurrent && (
                          <span className="shrink-0 rounded-full bg-[#00ba7c]/15 px-2 py-0.5 text-[11px] font-semibold text-[#00ba7c]">
                            Current
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 text-[16px] font-bold text-[#e7e9ea] tabular-nums">
                        {plan.priceDisplay}
                      </span>
                    </div>

                    <p className="pl-7.5 text-[13px] leading-snug text-[#71767b]">{plan.tagline}</p>

                    {plan.features.length > 0 && (
                      <ul className="mt-0.5 flex flex-col gap-1 pl-7.5">
                        {plan.features.slice(0, 3).map((feature) => (
                          <li
                            key={feature}
                            className="flex items-center gap-1.5 text-[12.5px] text-[#e7e9ea]/85"
                          >
                            <Check className="size-3.5 shrink-0 text-[#1d9bf0]" aria-hidden="true" />
                            <span>{feature}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </button>
                )
              })}
            </div>
          ) : (
            <div
              className="mt-4 flex flex-col gap-3"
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
                    className={`flex w-full flex-col gap-1.5 rounded-2xl border p-4 text-left transition-colors ${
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
                        <span className="truncate text-[16px] font-bold text-[#e7e9ea]">
                          {pack.name.replace(/Extra Usage/gi, 'Extra Credits')}
                        </span>
                        {pack.popular && (
                          <span className="shrink-0 rounded-full bg-[#1d9bf0]/15 px-2 py-0.5 text-[11px] font-semibold text-[#1d9bf0]">
                            Popular
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 text-[16px] font-bold text-[#e7e9ea] tabular-nums">
                        {pack.priceDisplay}
                      </span>
                    </div>
                    <p className="pl-7.5 text-[13px] leading-snug text-[#71767b]">{pack.summary}</p>
                  </button>
                )
              })}
            </div>
          )}

          {error && (
            <p role="alert" className="mt-4 text-[13px] font-medium text-[#f4212e]">
              {error}
            </p>
          )}
        </div>

        {/* Sticky bottom CTA */}
        <footer
          className="shrink-0 border-t border-[#2f3336] bg-black px-4 pt-3"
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
              <button
                type="button"
                disabled={submitting || portalLoading || isSelectedCurrentPlan || !activePriceDisplay}
                onClick={() => void handleAction()}
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-[#eff3f4] px-5 text-[15px] font-bold text-black transition-opacity hover:bg-white disabled:opacity-40"
              >
                <span>{ctaLabel}</span>
                {usesExternalBrowserCheckout && !submitting && !isSelectedCurrentPlan && (
                  <ExternalLink className="size-4" aria-hidden="true" />
                )}
              </button>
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
            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={portalLoading}
                onClick={() => void handleManagePortal()}
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full border border-[#2f3336] bg-[#16181c] px-5 text-[15px] font-bold text-[#e7e9ea] transition-colors hover:border-[#71767b] disabled:opacity-40"
              >
                <span>{portalLoading ? 'Opening Billing Portal...' : 'Manage subscription'}</span>
                {!portalLoading && <ExternalLink className="size-4" aria-hidden="true" />}
              </button>
            </div>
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
