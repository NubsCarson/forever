import { useEffect, useRef, useState } from 'react'
import { Check, CreditCard, ExternalLink, X } from 'lucide-react'
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import type {
  CreditPackId,
  ExtraCreditPack,
  PlanId,
  SubscriptionPlan,
} from '@/lib/types'

interface BillingSheetProps {
  open: boolean
  inline?: boolean
  initialTab?: 'plans' | 'credits'
  plans: SubscriptionPlan[]
  creditPacks: ExtraCreditPack[]
  currentPlanId: PlanId | null
  extraCreditsDisplay?: string
  billingEnabled: boolean
  onOpenChange: (open: boolean) => void
  onStartCheckout: (params: { planId?: PlanId; packId?: CreditPackId }) => Promise<void>
}

export function BillingSheet({
  open,
  inline = false,
  initialTab = 'plans',
  plans,
  creditPacks,
  currentPlanId,
  extraCreditsDisplay = '$0.00',
  billingEnabled,
  onOpenChange,
  onStartCheckout,
}: BillingSheetProps) {
  const [sheetTab, setSheetTab] = useState<'plans' | 'credits'>(initialTab)
  const [selectedPlanId, setSelectedPlanId] = useState<PlanId>(currentPlanId ?? 'forever')
  const [selectedPackId, setSelectedPackId] = useState<CreditPackId>('credits_5')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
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

  const handleCheckout = async () => {
    if (!billingEnabled || submitting) return
    setError(null)
    setSubmitting(true)
    try {
      if (sheetTab === 'plans') {
        if (!activePlan) return
        await onStartCheckout({ planId: activePlan.id })
      } else {
        if (!activePack) return
        await onStartCheckout({ packId: activePack.id })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Stripe Checkout right now.')
    } finally {
      setSubmitting(false)
    }
  }

  const activePriceDisplay =
    sheetTab === 'plans' ? activePlan?.priceDisplay : activePack?.priceDisplay

  return (
    <GlassDialog open={open} onOpenChange={onOpenChange} modal={inline ? 'trap-focus' : true}>
      <GlassDialogContent
        inline={inline}
        className="w-[min(24.5rem,calc(100%-1.5rem))] gap-2.5 rounded-[28px] px-4 pt-4 pb-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold opacity-75">
              <CreditCard className="size-3.5" aria-hidden="true" />
              <span>Stripe Checkout</span>
            </div>
            <GlassDialogTitle className="mt-0.5 text-[18px] leading-tight font-semibold tracking-tight">
              {sheetTab === 'plans' ? 'Monthly Plans' : 'Extra Usage'}
            </GlassDialogTitle>
          </div>

          <button
            type="button"
            aria-label="Close billing dialog"
            onClick={() => onOpenChange(false)}
            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-full bg-current/8 hover:bg-current/14"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div
          className="grid grid-cols-2 gap-1 rounded-full bg-current/8 p-1"
          role="tablist"
          aria-label="Billing options"
        >
          <button
            type="button"
            role="tab"
            aria-selected={sheetTab === 'plans'}
            onClick={() => {
              setSheetTab('plans')
              setError(null)
            }}
            className={`min-h-[34px] rounded-full px-3 text-[12px] font-semibold transition-colors ${
              sheetTab === 'plans'
                ? 'bg-neutral-950 text-white shadow-xs dark:bg-white dark:text-neutral-950'
                : 'opacity-70 hover:opacity-100'
            }`}
          >
            Monthly Plans
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sheetTab === 'credits'}
            onClick={() => {
              setSheetTab('credits')
              setError(null)
            }}
            className={`min-h-[34px] rounded-full px-3 text-[12px] font-semibold transition-colors ${
              sheetTab === 'credits'
                ? 'bg-neutral-950 text-white shadow-xs dark:bg-white dark:text-neutral-950'
                : 'opacity-70 hover:opacity-100'
            }`}
          >
            Extra Usage
          </button>
        </div>

        <GlassDialogDescription className="mt-0 text-[12px] leading-snug opacity-70">
          {sheetTab === 'plans'
            ? 'Prepaid monthly plans billed securely through Stripe (Card and Apple Pay).'
            : `One-time credits that never expire. Current balance: ${extraCreditsDisplay}.`}
        </GlassDialogDescription>

        <div className="flex min-h-0 flex-col gap-2 overflow-y-auto pr-0.5">
          {sheetTab === 'plans' ? (
            <div className="flex flex-col gap-2" role="radiogroup" aria-label="Monthly subscription plans">
              {plans.map((plan) => {
                const selected = plan.id === selectedPlanId
                const isCurrent = plan.id === currentPlanId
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
                    className={`relative flex w-full flex-col gap-1 rounded-2xl border p-3 text-left transition-colors ${
                      selected
                        ? 'border-current bg-current/[0.06]'
                        : 'border-current/12 bg-current/[0.02] hover:border-current/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          aria-hidden="true"
                          className={`flex size-4.5 shrink-0 items-center justify-center rounded-full border ${
                            selected
                              ? 'border-[#0071e3] bg-[#0071e3] text-white'
                              : 'border-current/30'
                          }`}
                        >
                          {selected && <Check className="size-3" />}
                        </span>
                        <span className="truncate text-[14px] font-semibold">{plan.name}</span>
                        {plan.popular && (
                          <span className="shrink-0 rounded-full border border-current/20 px-2 py-0.5 text-[10px] font-medium">
                            Popular
                          </span>
                        )}
                        {isCurrent && (
                          <span className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                            Current
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 text-[14px] font-semibold tabular-nums">
                        {plan.priceDisplay}
                      </span>
                    </div>

                    <p className="pl-6.5 text-[11px] opacity-70">{plan.tagline}</p>
                  </button>
                )
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-2" role="radiogroup" aria-label="Extra Usage credit packs">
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
                    className={`relative flex w-full flex-col gap-1 rounded-2xl border p-3 text-left transition-colors ${
                      selected
                        ? 'border-current bg-current/[0.06]'
                        : 'border-current/12 bg-current/[0.02] hover:border-current/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          aria-hidden="true"
                          className={`flex size-4.5 shrink-0 items-center justify-center rounded-full border ${
                            selected
                              ? 'border-[#0071e3] bg-[#0071e3] text-white'
                              : 'border-current/30'
                          }`}
                        >
                          {selected && <Check className="size-3" />}
                        </span>
                        <span className="truncate text-[14px] font-semibold">{pack.name}</span>
                        {pack.popular && (
                          <span className="shrink-0 rounded-full border border-current/20 px-2 py-0.5 text-[10px] font-medium">
                            Popular
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 text-[14px] font-semibold tabular-nums">
                        {pack.priceDisplay}
                      </span>
                    </div>

                    <p className="pl-6.5 text-[11px] opacity-70">{pack.summary}</p>
                  </button>
                )
              })}
            </div>
          )}

          {!billingEnabled && (
            <p
              role="status"
              className="rounded-xl border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-[12px] font-medium text-amber-200"
            >
              Billing is not configured on this server. Set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET to enable Stripe Checkout.
            </p>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-xl bg-rose-500/12 px-3 py-2 text-[12px] font-medium text-rose-300"
            >
              {error}
            </p>
          )}

          {activePriceDisplay && (
            <button
              type="button"
              disabled={!billingEnabled || submitting}
              onClick={() => void handleCheckout()}
              className="mt-1 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full bg-white px-4 text-[14px] font-semibold text-black transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              <span>
                {!billingEnabled
                  ? 'Billing Not Configured'
                  : submitting
                    ? 'Opening Stripe Checkout...'
                    : `Continue to Stripe (${activePriceDisplay})`}
              </span>
              {billingEnabled && <ExternalLink className="size-4" aria-hidden="true" />}
            </button>
          )}
        </div>
      </GlassDialogContent>
    </GlassDialog>
  )
}
