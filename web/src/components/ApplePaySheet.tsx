import { useEffect, useRef, useState } from 'react'
import { Check, CreditCard, X } from 'lucide-react'
import { GlassSlideToConfirm } from '@/components/liquid-glass'
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import { AppleLogoIcon, FaceIdIcon } from './Icons'
import type {
  CreditPackId,
  ExtraCreditPack,
  PlanId,
  SubscriptionPlan,
} from '@/lib/types'

interface ApplePaySheetProps {
  open: boolean
  inline?: boolean
  initialTab?: 'plans' | 'credits'
  plans: SubscriptionPlan[]
  creditPacks: ExtraCreditPack[]
  currentPlanId: PlanId | null
  extraCreditsDisplay?: string
  onOpenChange: (open: boolean) => void
  onConfirmPlan: (planId: PlanId) => Promise<void>
  onConfirmTopUp: (packId: CreditPackId) => Promise<void>
}

export function ApplePaySheet({
  open,
  inline = false,
  initialTab = 'plans',
  plans,
  creditPacks,
  currentPlanId,
  extraCreditsDisplay = '$0.00',
  onOpenChange,
  onConfirmPlan,
  onConfirmTopUp,
}: ApplePaySheetProps) {
  const [sheetTab, setSheetTab] = useState<'plans' | 'credits'>(initialTab)
  const [selectedPlanId, setSelectedPlanId] = useState<PlanId>(currentPlanId ?? 'forever')
  const [selectedPackId, setSelectedPackId] = useState<CreditPackId>('credits_5')
  const [error, setError] = useState<string | null>(null)
  const [completedLabel, setCompletedLabel] = useState<string | null>(null)
  const [submittingButton, setSubmittingButton] = useState(false)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setError(null)
      setCompletedLabel(null)
      setSheetTab(initialTab)
      setSelectedPlanId(currentPlanId ?? plans[0]?.id ?? 'forever')
      setSelectedPackId(creditPacks[0]?.id ?? 'credits_5')
    }
    wasOpenRef.current = open
  }, [open, initialTab, currentPlanId, plans, creditPacks])

  const activePlan = plans.find((p) => p.id === selectedPlanId) ?? plans[0] ?? null
  const activePack = creditPacks.find((p) => p.id === selectedPackId) ?? creditPacks[0] ?? null

  const runCheckout = async () => {
    setError(null)
    try {
      if (sheetTab === 'plans') {
        if (!activePlan) return
        await onConfirmPlan(activePlan.id)
        setCompletedLabel(`${activePlan.name} activated. Monthly allowance ready.`)
      } else {
        if (!activePack) return
        await onConfirmTopUp(activePack.id)
        setCompletedLabel(`${activePack.priceDisplay} added to Extra Usage.`)
      }
      window.setTimeout(() => {
        onOpenChange(false)
      }, 850)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Apple Pay could not complete right now.'
      setError(msg)
      throw err
    }
  }

  const handleQuickPay = async () => {
    setSubmittingButton(true)
    try {
      await runCheckout()
    } catch {
      // error already shown in UI
    } finally {
      setSubmittingButton(false)
    }
  }

  const activePriceDisplay =
    sheetTab === 'plans' ? activePlan?.priceDisplay : activePack?.priceDisplay
  const activeSummaryLabel =
    sheetTab === 'plans'
      ? activePlan
        ? `Forever (${activePlan.name})`
        : ''
      : activePack
        ? `Forever Extra Usage (${activePack.name})`
        : ''
  const slideKey =
    sheetTab === 'plans'
      ? `plan-${activePlan?.id ?? 'none'}`
      : `pack-${activePack?.id ?? 'none'}`

  return (
    <GlassDialog open={open} onOpenChange={onOpenChange} modal={inline ? 'trap-focus' : true}>
      <GlassDialogContent
        inline={inline}
        className="w-[min(24.5rem,calc(100%-1.5rem))] gap-2.5 rounded-[28px] px-4 pt-4 pb-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="inline-flex items-center gap-1 text-[12px] font-semibold opacity-75">
              <AppleLogoIcon className="size-3.5" />
              <span>Pay</span>
            </div>
            <GlassDialogTitle className="mt-0.5 text-[18px] leading-tight font-semibold tracking-tight">
              {sheetTab === 'plans' ? 'Monthly Plans' : 'Extra Usage'}
            </GlassDialogTitle>
          </div>

          <button
            type="button"
            aria-label="Close Apple Pay checkout"
            onClick={() => onOpenChange(false)}
            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-full bg-current/8 hover:bg-current/14"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        {/* 2-option segmented toggle */}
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
              setCompletedLabel(null)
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
              setCompletedLabel(null)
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
            ? 'Prepaid monthly plans with permanent saves and private chats. Cancel anytime.'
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
                          <span className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-300">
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

          {activePriceDisplay && (
            <div className="rounded-2xl border border-current/12 bg-current/[0.03] px-3 py-2.5 text-[12px]">
              <div className="flex items-center justify-between gap-2 border-b border-current/10 pb-1.5">
                <span className="flex items-center gap-1.5 font-medium">
                  <CreditCard className="size-3.5 opacity-65" aria-hidden="true" />
                  <span>Apple Card ···· 4242</span>
                </span>
                <span className="flex items-center gap-1 font-medium opacity-80">
                  <FaceIdIcon className="size-3.5" />
                  <span>Face ID</span>
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <span className="truncate opacity-70">{activeSummaryLabel}</span>
                <span className="shrink-0 text-[15px] font-semibold tabular-nums">
                  {activePriceDisplay}
                </span>
              </div>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-xl bg-rose-500/12 px-3 py-2 text-[12px] font-medium text-rose-500 dark:text-rose-300"
            >
              {error}
            </p>
          )}

          {completedLabel && (
            <p
              role="status"
              className="flex items-center gap-1.5 rounded-xl bg-emerald-500/12 px-3 py-2 text-[12px] font-medium text-emerald-600 dark:text-emerald-300"
            >
              <Check className="size-4 shrink-0" aria-hidden="true" />
              <span>{completedLabel}</span>
            </p>
          )}

          {activePriceDisplay && (
            <div className="flex flex-col gap-2 pt-0.5">
              <GlassSlideToConfirm
                key={slideKey}
                size="md"
                fillClassName="bg-neutral-900 text-white dark:bg-white dark:text-neutral-950"
                pendingLabel="Confirming"
                successLabel="Confirmed"
                errorLabel="Slide again"
                onConfirm={runCheckout}
              >
                {sheetTab === 'plans'
                  ? `Slide to Pay ${activePriceDisplay}`
                  : `Slide to Add ${activePriceDisplay}`}
              </GlassSlideToConfirm>

              <button
                type="button"
                disabled={submittingButton}
                onClick={() => void handleQuickPay()}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full bg-neutral-950 px-4 text-[14px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50 dark:bg-white dark:text-neutral-950"
              >
                <AppleLogoIcon className="size-4" />
                <span>
                  {submittingButton
                    ? 'Authorizing with Face ID...'
                    : `Pay ${activePriceDisplay} with Apple Pay`}
                </span>
              </button>
            </div>
          )}
        </div>
      </GlassDialogContent>
    </GlassDialog>
  )
}
