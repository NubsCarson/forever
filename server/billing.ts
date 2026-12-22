import crypto from "node:crypto";
import type {
  ApplePayReceipt,
  ApplePayRequest,
  BillingUsageResponse,
  CreditPackId,
  ExtraCreditPack,
  ExtraCreditsDebitResult,
  MonthlySubscriberPoolSummary,
  PlanId,
  StewardAuditEntry,
  StripeWebhookResponse,
  SubscriptionPlan,
  SubscriptionStatus,
  TopUpReceipt,
  TopUpRequest,
} from "../shared/types.js";
import { PLAN_POLICY_CAPS, StewardPolicyEngine } from "./steward.js";
import { SOL_PER_MIB } from "./relayer.js";

/**
 * Prepaid-Only Monthly Subscriptions + Unified Usage % + Extra Usage Credits Engine.
 *
 * Economics invariants (zero fronted costs, positive margin at 100% utilization):
 * - New users start inactive (0 free writes); reading/browsing is free read-only.
 * - Monthly passes and Extra Usage packs are 100% prepaid via Apple Pay before unlocking writes.
 * - Overage draws $0.05 per save + $0.50 per MB from prepaid Extra Usage credits; never negative.
 * - Steward hard lamport caps stay <= 65% of prepaid net revenue after 30% Apple fee.
 */

export const LAMPORTS_PER_EXTRA_CENT = 30_000; // $5 (500 cents) -> 15,000,000 lamports (<= 65% of net)
export const OVERAGE_CENTS_PER_SAVE = 5; // $0.05 per overage save
export const OVERAGE_CENTS_PER_MB = 50; // $0.50 per overage MB
export const PLATFORM_NET_REVENUE_RATIO = 0.7; // After 30% platform/store fee
export const CREATOR_POOL_SHARE_RATIO = 0.25; // 25% of prepaid monthly net revenue
export const LOCAL_DRY_RUN_BASELINE_COHORT_SUBSCRIBERS = 48;
export const LOCAL_DRY_RUN_BASELINE_NET_REVENUE_CENTS =
  30 * Math.floor(499 * PLATFORM_NET_REVENUE_RATIO) +
  14 * Math.floor(999 * PLATFORM_NET_REVENUE_RATIO) +
  4 * Math.floor(1999 * PLATFORM_NET_REVENUE_RATIO); // 25,852 cents ($258.52 net -> $64.63 pool)

export const SUBSCRIPTION_REQUIRED_MESSAGE =
  "Active monthly pass required. Subscribe with Apple Pay to start saving permanently.";
export const PLAN_LIMIT_REACHED_MESSAGE =
  "Monthly usage reached 100%. Buy Extra Usage credits or upgrade your monthly plan to keep going.";

export const SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  {
    id: "forever",
    name: "Forever",
    priceMonthlyUsd: 4.99,
    priceDisplay: "$4.99/mo",
    tagline: "Everyday permanent feed, private chat, and vault.",
    savesPerMonth: 100,
    mediaBytesPerMonth: 5 * 1024 * 1024,
    mediaLabel: "5 MB",
    unlimitedEncryptedDms: true,
    dmLimitPerMonth: null,
    priorityBackup: false,
    features: [
      "100 permanent saves every month",
      "5 MB permanent photo and note vault",
      "Unlimited end-to-end encrypted chats",
      "Instant 1-tap saves with zero extra prompts",
    ],
    estimatedMonthlyRentLamportsCap: PLAN_POLICY_CAPS.forever.monthlySpendCapLamports,
  },
  {
    id: "plus",
    name: "Forever Plus",
    priceMonthlyUsd: 9.99,
    priceDisplay: "$9.99/mo",
    tagline: "3x monthly allowance for active posting and photo backup.",
    savesPerMonth: 300,
    mediaBytesPerMonth: 15 * 1024 * 1024,
    mediaLabel: "15 MB",
    unlimitedEncryptedDms: true,
    dmLimitPerMonth: null,
    priorityBackup: false,
    popular: true,
    features: [
      "300 permanent saves every month",
      "15 MB permanent photo and file vault",
      "Unlimited end-to-end encrypted chats",
      "3x monthly usage allowance",
    ],
    estimatedMonthlyRentLamportsCap: PLAN_POLICY_CAPS.plus.monthlySpendCapLamports,
  },
  {
    id: "pro",
    name: "Forever Pro",
    priceMonthlyUsd: 19.99,
    priceDisplay: "$19.99/mo",
    tagline: "10x monthly allowance for heavy media archives.",
    savesPerMonth: 1000,
    mediaBytesPerMonth: 35 * 1024 * 1024,
    mediaLabel: "35 MB",
    unlimitedEncryptedDms: true,
    dmLimitPerMonth: null,
    priorityBackup: true,
    features: [
      "1,000 permanent saves every month",
      "35 MB permanent media vault",
      "Unlimited end-to-end encrypted chats",
      "Priority video and photo archive backup",
    ],
    estimatedMonthlyRentLamportsCap: PLAN_POLICY_CAPS.pro.monthlySpendCapLamports,
  },
];

export const EXTRA_CREDIT_PACKS: ExtraCreditPack[] = [
  {
    id: "credits_5",
    name: "+$5 Extra Usage",
    amountUsd: 5,
    amountCents: 500,
    priceDisplay: "$5",
    summary: "Covers up to 100 extra saves or 10 MB media. Never expires.",
  },
  {
    id: "credits_10",
    name: "+$10 Extra Usage",
    amountUsd: 10,
    amountCents: 1000,
    priceDisplay: "$10",
    summary: "Covers up to 200 extra saves or 20 MB media. Never expires.",
    popular: true,
  },
  {
    id: "credits_25",
    name: "+$25 Extra Usage",
    amountUsd: 25,
    amountCents: 2500,
    priceDisplay: "$25",
    summary: "Covers up to 500 extra saves or 50 MB media. Never expires.",
  },
];

const PLAN_MAP = new Map<PlanId, SubscriptionPlan>(
  SUBSCRIPTION_PLANS.map((plan) => [plan.id, plan]),
);

const CREDIT_PACK_MAP = new Map<CreditPackId, ExtraCreditPack>(
  EXTRA_CREDIT_PACKS.map((pack) => [pack.id, pack]),
);

export function getPlanById(planId: string): SubscriptionPlan | null {
  return PLAN_MAP.get(planId as PlanId) || null;
}

export function getCreditPackById(packId: string): ExtraCreditPack | null {
  return CREDIT_PACK_MAP.get(packId as CreditPackId) || null;
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatUsdCents(cents: number): string {
  const safe = Math.max(0, Math.round(cents));
  return `$${(safe / 100).toFixed(2)}`;
}

export function computeOverageCents(savesCost: number, mediaBytesCost: number): number {
  const safeSaves = Math.max(0, Math.ceil(savesCost));
  const mediaMb = mediaBytesCost > 0 ? Math.ceil(mediaBytesCost / (1024 * 1024)) : 0;
  return Math.max(
    OVERAGE_CENTS_PER_SAVE,
    safeSaves * OVERAGE_CENTS_PER_SAVE + mediaMb * OVERAGE_CENTS_PER_MB,
  );
}

export type SaveQuotaCheckResult =
  | { ok: true; usesExtraCredits: boolean; overageCents: number }
  | { ok: false; code: "no-active-subscription" | "plan-quota-exceeded"; reason: string };

export type DmQuotaCheckResult =
  | { ok: true }
  | { ok: false; code: "no-active-subscription" | "plan-quota-exceeded"; reason: string };

interface UserBillingState {
  userId: string;
  subscriptionStatus: SubscriptionStatus;
  planId: PlanId | null;
  savesUsed: number;
  mediaBytesUsed: number;
  dmsUsed: number;
  renewsAt: string;
  extraCreditsCents: number;
  extraCreditsUsedCents: number;
  autoUseExtraCredits: boolean;
  receipts: ApplePayReceipt[];
  topUpReceipts: TopUpReceipt[];
}

export const STRIPE_WEBHOOK_TOLERANCE_SECONDS = 300; // 5-minute replay tolerance

export interface StripeSignatureVerifyResult {
  valid: boolean;
  timestampSeconds?: number;
  error?: string;
}

/**
 * Verifies Stripe `Stripe-Signature` (`t=...,v1=...`) HMAC-SHA256 using
 * constant-time comparison and 5-minute replay tolerance.
 */
export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  webhookSecret: string,
  options?: { nowSeconds?: number; toleranceSeconds?: number },
): StripeSignatureVerifyResult {
  if (!webhookSecret || webhookSecret.trim().length === 0) {
    return { valid: false, error: "Stripe webhook secret is not configured" };
  }
  if (!signatureHeader || signatureHeader.trim().length === 0) {
    return { valid: false, error: "Missing Stripe-Signature header" };
  }

  let timestampRaw: string | null = null;
  const v1Candidates: string[] = [];

  for (const part of signatureHeader.split(",")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key === "t" && timestampRaw === null) {
      timestampRaw = val;
    } else if (key === "v1" && val.length > 0) {
      v1Candidates.push(val);
    }
  }

  if (!timestampRaw || !/^\d+$/.test(timestampRaw) || v1Candidates.length === 0) {
    return { valid: false, error: "Malformed Stripe-Signature header (expected t=...,v1=...)" };
  }

  const timestampSeconds = Number(timestampRaw);
  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const toleranceSeconds = options?.toleranceSeconds ?? STRIPE_WEBHOOK_TOLERANCE_SECONDS;
  if (!Number.isFinite(timestampSeconds) || Math.abs(nowSeconds - timestampSeconds) > toleranceSeconds) {
    return {
      valid: false,
      error: "Stripe-Signature timestamp is outside the 5-minute replay tolerance",
    };
  }

  const signedPayload = `${timestampRaw}.${rawBody}`;
  const expectedHex = crypto
    .createHmac("sha256", webhookSecret.trim())
    .update(signedPayload, "utf8")
    .digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");

  for (const candidateHex of v1Candidates) {
    if (!/^[0-9a-fA-F]{64}$/.test(candidateHex)) continue;
    const candidateBuf = Buffer.from(candidateHex, "hex");
    if (
      candidateBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(candidateBuf, expectedBuf)
    ) {
      return { valid: true, timestampSeconds };
    }
  }

  return { valid: false, error: "Invalid Stripe webhook signature" };
}

export interface StripeWebhookEventPayload {
  id: string;
  type: string;
  data?: {
    object?: Record<string, unknown>;
  };
}

interface ProcessedStripeEventRecord {
  eventId: string;
  eventType: string;
  userId?: string;
  planId?: PlanId | null;
  creditPackId?: CreditPackId | null;
  ignored?: boolean;
  processedAt: string;
}

function extractStripeMetadata(eventObj: Record<string, unknown> | undefined): Record<string, string> {
  if (!eventObj || typeof eventObj !== "object") return {};

  const candidates: unknown[] = [
    eventObj.metadata,
    (eventObj.subscription_details as Record<string, unknown> | undefined)?.metadata,
    (
      (eventObj.parent as Record<string, unknown> | undefined)?.subscription_details as
        | Record<string, unknown>
        | undefined
    )?.metadata,
    (
      ((eventObj.lines as Record<string, unknown> | undefined)?.data as unknown[] | undefined)?.[0] as
        | Record<string, unknown>
        | undefined
    )?.metadata,
  ];

  const merged: Record<string, string> = {};
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    for (const [k, v] of Object.entries(candidate as Record<string, unknown>)) {
      if (merged[k] === undefined && typeof v === "string" && v.trim().length > 0) {
        merged[k] = v.trim();
      }
    }
  }
  return merged;
}

export class BillingEngine {
  private readonly states = new Map<string, UserBillingState>();
  private readonly processedStripeEvents = new Map<string, ProcessedStripeEventRecord>();
  private readonly steward: StewardPolicyEngine;
  private readonly mode: string;

  constructor(steward: StewardPolicyEngine, options?: { mode?: string }) {
    this.steward = steward;
    this.mode = (options?.mode || "local-dry-run").trim() || "local-dry-run";
  }

  public getPlansResponse() {
    return {
      plans: SUBSCRIPTION_PLANS,
      creditPacks: EXTRA_CREDIT_PACKS,
      rentModel: {
        solPerMiB: SOL_PER_MIB,
        overageCentsPerSave: OVERAGE_CENTS_PER_SAVE,
        overageCentsPerMb: OVERAGE_CENTS_PER_MB,
        prepaidOnly: true,
        note: "100% prepaid monthly subscriptions and Extra Usage packs calibrated for positive margin at 100% utilization.",
      },
    };
  }

  public initializeUser(userId: string, planId: PlanId | null = null): BillingUsageResponse {
    if (!this.states.has(userId)) {
      const isActive = planId !== null && PLAN_MAP.has(planId);
      const renews = isActive
        ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
        : "";
      this.states.set(userId, {
        userId,
        subscriptionStatus: isActive ? "active" : "inactive",
        planId: isActive ? planId : null,
        savesUsed: 0,
        mediaBytesUsed: 0,
        dmsUsed: 0,
        renewsAt: renews,
        extraCreditsCents: 0,
        extraCreditsUsedCents: 0,
        autoUseExtraCredits: true,
        receipts: [],
        topUpReceipts: [],
      });
    }
    return this.getUsage(userId);
  }

  public getUsage(userId: string): BillingUsageResponse {
    const state = this.states.get(userId);
    if (!state) {
      return this.initializeUser(userId, null);
    }

    const extraCreditsCents = Math.max(0, Math.round(state.extraCreditsCents));
    const extraCreditsUsedCents = Math.max(0, Math.round(state.extraCreditsUsedCents));
    const extraCreditsUsd = Number((extraCreditsCents / 100).toFixed(2));
    const extraCreditsDisplay = formatUsdCents(extraCreditsCents);

    if (state.subscriptionStatus !== "active" || !state.planId) {
      return {
        subscriptionStatus: "inactive",
        isSubscribed: false,
        planId: null,
        planName: "No Active Plan",
        priceDisplay: "$0",
        renewsAt: "",
        savesTotal: 0,
        savesUsed: 0,
        savesRemaining: 0,
        mediaBytesTotal: 0,
        mediaBytesUsed: 0,
        mediaBytesRemaining: 0,
        unlimitedEncryptedDms: false,
        dmsUsed: 0,
        dmsLimit: 0,
        statusLabel: "Subscribe to start saving permanently",
        mediaStatusLabel: "0 B of 0 B",
        usagePercent: 0,
        usageRemainingPercent: 0,
        planLimitReached: false,
        extraCreditsCents,
        extraCreditsUsd,
        extraCreditsDisplay,
        extraCreditsUsedCents,
        autoUseExtraCredits: state.autoUseExtraCredits,
        usingExtraCredits: false,
      };
    }

    const plan = PLAN_MAP.get(state.planId)!;
    const savesRemaining = Math.max(0, plan.savesPerMonth - state.savesUsed);
    const mediaBytesRemaining = Math.max(0, plan.mediaBytesPerMonth - state.mediaBytesUsed);
    const savesRatio = plan.savesPerMonth > 0 ? state.savesUsed / plan.savesPerMonth : 0;
    const mediaRatio =
      plan.mediaBytesPerMonth > 0 ? state.mediaBytesUsed / plan.mediaBytesPerMonth : 0;
    const usagePercent = Math.min(100, Math.round(Math.max(savesRatio, mediaRatio) * 100));
    const usageRemainingPercent = Math.max(0, 100 - usagePercent);
    const planLimitReached = savesRemaining <= 0 || mediaBytesRemaining <= 0;
    const usingExtraCredits =
      planLimitReached && state.autoUseExtraCredits && extraCreditsCents > 0;

    return {
      subscriptionStatus: "active",
      isSubscribed: true,
      planId: plan.id,
      planName: plan.name,
      priceDisplay: plan.priceDisplay,
      renewsAt: state.renewsAt,
      savesTotal: plan.savesPerMonth,
      savesUsed: state.savesUsed,
      savesRemaining,
      mediaBytesTotal: plan.mediaBytesPerMonth,
      mediaBytesUsed: state.mediaBytesUsed,
      mediaBytesRemaining,
      unlimitedEncryptedDms: plan.unlimitedEncryptedDms,
      dmsUsed: state.dmsUsed,
      dmsLimit: plan.dmLimitPerMonth,
      statusLabel: planLimitReached
        ? usingExtraCredits
          ? `Monthly usage at 100%, drawing from ${extraCreditsDisplay} extra usage`
          : "Monthly usage reached 100%"
        : `${usagePercent}% of monthly allowance used`,
      mediaStatusLabel: `${formatBytesCompact(mediaBytesRemaining)} of ${plan.mediaLabel} left`,
      usagePercent,
      usageRemainingPercent,
      planLimitReached,
      extraCreditsCents,
      extraCreditsUsd,
      extraCreditsDisplay,
      extraCreditsUsedCents,
      autoUseExtraCredits: state.autoUseExtraCredits,
      usingExtraCredits,
    };
  }

  public checkQuotaForSave(
    userId: string,
    savesCost: number,
    mediaBytesCost: number,
  ): SaveQuotaCheckResult {
    const usage = this.getUsage(userId);
    if (!usage.isSubscribed || usage.subscriptionStatus !== "active") {
      return {
        ok: false,
        code: "no-active-subscription",
        reason: SUBSCRIPTION_REQUIRED_MESSAGE,
      };
    }

    const exceedsMonthly =
      usage.planLimitReached ||
      savesCost > usage.savesRemaining ||
      mediaBytesCost > usage.mediaBytesRemaining;

    if (!exceedsMonthly) {
      return { ok: true, usesExtraCredits: false, overageCents: 0 };
    }

    const overageCents = computeOverageCents(savesCost, mediaBytesCost);
    if (usage.autoUseExtraCredits && usage.extraCreditsCents >= overageCents) {
      return { ok: true, usesExtraCredits: true, overageCents };
    }

    return {
      ok: false,
      code: "plan-quota-exceeded",
      reason: PLAN_LIMIT_REACHED_MESSAGE,
    };
  }

  public checkQuotaForDm(userId: string): DmQuotaCheckResult {
    const usage = this.getUsage(userId);
    if (!usage.isSubscribed || usage.subscriptionStatus !== "active") {
      return {
        ok: false,
        code: "no-active-subscription",
        reason: SUBSCRIPTION_REQUIRED_MESSAGE,
      };
    }
    if (usage.unlimitedEncryptedDms) {
      return { ok: true };
    }
    if (usage.dmsLimit !== null && usage.dmsUsed >= usage.dmsLimit) {
      return {
        ok: false,
        code: "plan-quota-exceeded",
        reason: PLAN_LIMIT_REACHED_MESSAGE,
      };
    }
    return { ok: true };
  }

  public consumeSaveCredits(
    userId: string,
    savesCost: number,
    mediaBytesCost: number,
  ): BillingUsageResponse {
    if (!this.states.has(userId)) {
      this.initializeUser(userId, null);
    }
    const active = this.states.get(userId)!;
    if (active.subscriptionStatus !== "active" || !active.planId) {
      throw new Error("Fail-closed: cannot consume credits without active subscription");
    }
    const plan = PLAN_MAP.get(active.planId)!;
    const savesRemaining = Math.max(0, plan.savesPerMonth - active.savesUsed);
    const mediaBytesRemaining = Math.max(0, plan.mediaBytesPerMonth - active.mediaBytesUsed);
    const planLimitReached = savesRemaining <= 0 || mediaBytesRemaining <= 0;
    const exceedsMonthly =
      planLimitReached || savesCost > savesRemaining || mediaBytesCost > mediaBytesRemaining;

    if (exceedsMonthly) {
      const overageCents = computeOverageCents(savesCost, mediaBytesCost);
      if (!active.autoUseExtraCredits || active.extraCreditsCents < overageCents) {
        throw new Error("Fail-closed: insufficient prepaid Extra Usage credits");
      }
      active.extraCreditsCents = Math.max(0, active.extraCreditsCents - overageCents);
      active.extraCreditsUsedCents += overageCents;
    }

    active.savesUsed += savesCost;
    active.mediaBytesUsed += mediaBytesCost;
    return this.getUsage(userId);
  }

  public consumeDmCredit(userId: string): BillingUsageResponse {
    if (!this.states.has(userId)) {
      this.initializeUser(userId, null);
    }
    const active = this.states.get(userId)!;
    if (active.subscriptionStatus !== "active" || !active.planId) {
      throw new Error("Fail-closed: cannot send messages without active subscription");
    }
    active.dmsUsed += 1;
    return this.getUsage(userId);
  }

  public setAutoUseExtraCredits(userId: string, enabled: boolean): BillingUsageResponse {
    if (!this.states.has(userId)) {
      this.initializeUser(userId, null);
    }
    const state = this.states.get(userId)!;
    state.autoUseExtraCredits = Boolean(enabled);
    return this.getUsage(userId);
  }

  public isActiveSubscriber(userId: string): boolean {
    const state = this.states.get(userId);
    return Boolean(state && state.subscriptionStatus === "active" && state.planId !== null);
  }

  public getExtraCreditsCents(userId: string): number {
    const state = this.states.get(userId);
    if (!state) return 0;
    return Math.max(0, Math.round(state.extraCreditsCents));
  }

  public debitExtraCredits(
    userId: string,
    amountCents: number,
    reason: string,
  ): ExtraCreditsDebitResult {
    const availableCents = this.getExtraCreditsCents(userId);
    if (!Number.isFinite(amountCents) || amountCents <= 0 || !Number.isInteger(amountCents)) {
      const requiredCents = Number.isFinite(amountCents) ? Math.max(0, Math.round(amountCents)) : 0;
      return {
        ok: false,
        statusCode: 402,
        error: "Extra Usage debit amount must be a positive whole number of cents.",
        requiredCents,
        availableCents,
      };
    }

    if (availableCents < amountCents) {
      return {
        ok: false,
        statusCode: 402,
        error: `Insufficient Extra Usage balance (${formatUsdCents(availableCents)} available, ${formatUsdCents(amountCents)} required). Top up Extra Usage to continue.`,
        requiredCents: amountCents,
        availableCents,
      };
    }

    if (!this.states.has(userId)) {
      this.initializeUser(userId, null);
    }
    const state = this.states.get(userId)!;
    state.extraCreditsCents = Math.max(0, state.extraCreditsCents - amountCents);
    state.extraCreditsUsedCents += amountCents;
    void reason;

    return {
      ok: true,
      usage: this.getUsage(userId),
    };
  }

  public creditExtraCredits(
    userId: string,
    amountCents: number,
    reason: string,
  ): BillingUsageResponse {
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      return this.getUsage(userId);
    }
    const creditCents = Math.floor(amountCents);
    if (creditCents <= 0) {
      return this.getUsage(userId);
    }
    if (!this.states.has(userId)) {
      this.initializeUser(userId, null);
    }
    const state = this.states.get(userId)!;
    state.extraCreditsCents += creditCents;

    const extraCapLamports = creditCents * LAMPORTS_PER_EXTRA_CENT;
    if (this.steward.getVault(userId)) {
      const safeReason = (reason || "extra-credits-credit").trim();
      this.steward.addExtraCreditsCap(
        userId,
        extraCapLamports,
        `Extra Usage credit (${formatUsdCents(creditCents)}) for ${safeReason}; increased Steward cap by ${extraCapLamports} lamports`,
      );
    }

    return this.getUsage(userId);
  }

  public getMonthlySubscriberPoolCents(): MonthlySubscriberPoolSummary {
    let realActiveSubscribers = 0;
    let realNetRevenueCents = 0;

    for (const state of this.states.values()) {
      if (state.subscriptionStatus !== "active" || !state.planId) continue;
      const plan = PLAN_MAP.get(state.planId);
      if (!plan) continue;
      realActiveSubscribers += 1;
      const grossCents = Math.round(plan.priceMonthlyUsd * 100);
      realNetRevenueCents += Math.floor(grossCents * PLATFORM_NET_REVENUE_RATIO);
    }

    const useBaselineCohort = this.mode === "local-dry-run";
    const activeSubscribers =
      realActiveSubscribers + (useBaselineCohort ? LOCAL_DRY_RUN_BASELINE_COHORT_SUBSCRIBERS : 0);
    const monthlyNetRevenueCents =
      realNetRevenueCents + (useBaselineCohort ? LOCAL_DRY_RUN_BASELINE_NET_REVENUE_CENTS : 0);
    const creatorPoolCents = Math.floor(monthlyNetRevenueCents * CREATOR_POOL_SHARE_RATIO);

    return {
      activeSubscribers,
      monthlyNetRevenueCents,
      creatorPoolCents,
    };
  }

  public processApplePay(
    userId: string,
    req: ApplePayRequest,
  ):
    | { ok: true; receipt: ApplePayReceipt; usage: BillingUsageResponse; auditEntry: StewardAuditEntry }
    | { ok: false; error: string } {
    const plan = getPlanById(req.planId);
    if (!plan) {
      return { ok: false, error: "Invalid planId (expected forever, plus, or pro)" };
    }

    const token = typeof req.applePayToken === "string" ? req.applePayToken.trim() : "";
    if (token.length < 8) {
      return { ok: false, error: "Missing or invalid Apple Pay payment token" };
    }
    if (req.biometricVerified === false) {
      return { ok: false, error: "Face ID or Touch ID verification is required to complete Apple Pay" };
    }

    const cardLast4 =
      typeof req.cardLast4 === "string" && /^\d{4}$/.test(req.cardLast4.trim())
        ? req.cardLast4.trim()
        : "4242";

    if (!this.states.has(userId)) {
      this.initializeUser(userId, null);
    }
    const state = this.states.get(userId)!;
    const prevPlan = state.planId || "inactive";
    state.subscriptionStatus = "active";
    state.planId = plan.id;
    // Reset monthly plan usage to 0% while preserving prepaid Extra Usage credits
    state.savesUsed = 0;
    state.mediaBytesUsed = 0;
    state.dmsUsed = 0;
    state.renewsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const receipt: ApplePayReceipt = {
      receiptId: `apay_${crypto.randomBytes(8).toString("hex")}`,
      planId: plan.id,
      planName: plan.name,
      amountUsd: plan.priceMonthlyUsd,
      amountDisplay: plan.priceDisplay,
      cardLabel: `Apple Pay (•••• ${cardLast4})`,
      biometricVerified: true,
      paymentMethod: "Apple Pay",
      processedAt: new Date().toISOString(),
      mode: "local-simulated",
    };
    state.receipts.unshift(receipt);

    const preservedExtraCapLamports = Math.max(0, state.extraCreditsCents) * LAMPORTS_PER_EXTRA_CENT;
    const auditEntry = this.steward.updatePolicyForPlan(
      userId,
      plan.id,
      `Apple Pay monthly plan ${prevPlan} -> ${plan.id} (${plan.priceDisplay}); reset monthly usage to 0% (${plan.savesPerMonth} saves, ${plan.mediaLabel})`,
      preservedExtraCapLamports,
    );

    return {
      ok: true,
      receipt,
      usage: this.getUsage(userId),
      auditEntry,
    };
  }

  public processExtraCreditsTopUp(
    userId: string,
    req: TopUpRequest,
  ):
    | { ok: true; receipt: TopUpReceipt; usage: BillingUsageResponse; auditEntry: StewardAuditEntry }
    | { ok: false; error: string } {
    const pack = getCreditPackById(req.packId);
    if (!pack) {
      return { ok: false, error: "Invalid packId (expected credits_5, credits_10, or credits_25)" };
    }

    const token = typeof req.applePayToken === "string" ? req.applePayToken.trim() : "";
    if (token.length < 8) {
      return { ok: false, error: "Missing or invalid Apple Pay payment token" };
    }
    if (req.biometricVerified === false) {
      return { ok: false, error: "Face ID or Touch ID verification is required to complete Apple Pay" };
    }

    const cardLast4 =
      typeof req.cardLast4 === "string" && /^\d{4}$/.test(req.cardLast4.trim())
        ? req.cardLast4.trim()
        : "4242";

    if (!this.states.has(userId)) {
      this.initializeUser(userId, null);
    }
    const state = this.states.get(userId)!;
    state.extraCreditsCents += pack.amountCents;

    const extraCapLamports = pack.amountCents * LAMPORTS_PER_EXTRA_CENT;
    const receipt: TopUpReceipt = {
      receiptId: `topup_${crypto.randomBytes(8).toString("hex")}`,
      packId: pack.id,
      packName: pack.name,
      amountUsd: pack.amountUsd,
      amountDisplay: formatUsdCents(pack.amountCents),
      cardLabel: `Apple Pay (•••• ${cardLast4})`,
      biometricVerified: true,
      paymentMethod: "Apple Pay",
      processedAt: new Date().toISOString(),
      mode: "local-simulated",
    };
    state.topUpReceipts.unshift(receipt);

    const auditEntry = this.steward.addExtraCreditsCap(
      userId,
      extraCapLamports,
      `Prepaid Apple Pay Extra Usage top-up ${pack.name} (${receipt.amountDisplay}); increased Steward cap by ${extraCapLamports} lamports`,
    );

    return {
      ok: true,
      receipt,
      usage: this.getUsage(userId),
      auditEntry,
    };
  }

  /**
   * Idempotently processes verified Stripe webhook events (`checkout.session.completed`
   * and `invoice.paid`). Deduplicates strictly by `event.id` so webhook retries never
   * double-credit Extra Usage packs or duplicate Steward policy cap updates.
   */
  public processStripeWebhookEvent(
    event: StripeWebhookEventPayload,
  ):
    | StripeWebhookResponse
    | { ok: false; statusCode: number; error: string } {
    const eventId = typeof event.id === "string" ? event.id.trim() : "";
    const eventType = typeof event.type === "string" ? event.type.trim() : "";
    if (!eventId || !eventType) {
      return { ok: false, statusCode: 400, error: "Stripe event must include string id and type" };
    }

    const existing = this.processedStripeEvents.get(eventId);
    if (existing) {
      return {
        ok: true,
        eventId,
        eventType: existing.eventType,
        duplicate: true,
        applied: false,
        ignored: existing.ignored,
        userId: existing.userId,
        planId: existing.planId,
        creditPackId: existing.creditPackId,
        usage: existing.userId ? this.getUsage(existing.userId) : undefined,
      };
    }

    if (eventType !== "checkout.session.completed" && eventType !== "invoice.paid") {
      this.processedStripeEvents.set(eventId, {
        eventId,
        eventType,
        ignored: true,
        processedAt: new Date().toISOString(),
      });
      return {
        ok: true,
        eventId,
        eventType,
        duplicate: false,
        applied: false,
        ignored: true,
      };
    }

    const metadata = extractStripeMetadata(event.data?.object);
    const userId = metadata.userId || "";
    const rawPlanId = metadata.planId || "";
    const rawCreditPackId = metadata.creditPackId || "";

    if (!userId) {
      return {
        ok: false,
        statusCode: 400,
        error: "Stripe event metadata is missing required field 'userId'",
      };
    }

    if (!rawPlanId && !rawCreditPackId) {
      return {
        ok: false,
        statusCode: 400,
        error: "Stripe event metadata must include 'planId' or 'creditPackId'",
      };
    }

    const plan = rawPlanId ? getPlanById(rawPlanId) : null;
    if (rawPlanId && !plan) {
      return {
        ok: false,
        statusCode: 400,
        error: "Invalid metadata.planId (expected forever, plus, or pro)",
      };
    }

    const pack = rawCreditPackId ? getCreditPackById(rawCreditPackId) : null;
    if (rawCreditPackId && !pack) {
      return {
        ok: false,
        statusCode: 400,
        error: "Invalid metadata.creditPackId (expected credits_5, credits_10, or credits_25)",
      };
    }

    if (!this.steward.getVault(userId)) {
      return {
        ok: false,
        statusCode: 404,
        error: `No Steward vault provisioned for userId '${userId}'`,
      };
    }

    if (!this.states.has(userId)) {
      this.initializeUser(userId, null);
    }
    const state = this.states.get(userId)!;
    const auditEntries: StewardAuditEntry[] = [];
    const nowIso = new Date().toISOString();

    if (plan) {
      const prevPlan = state.planId || "inactive";
      state.subscriptionStatus = "active";
      state.planId = plan.id;
      state.savesUsed = 0;
      state.mediaBytesUsed = 0;
      state.dmsUsed = 0;
      state.renewsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

      const receipt: ApplePayReceipt = {
        receiptId: `stripe_${eventId}`,
        planId: plan.id,
        planName: plan.name,
        amountUsd: plan.priceMonthlyUsd,
        amountDisplay: plan.priceDisplay,
        cardLabel: "Stripe Checkout",
        biometricVerified: true,
        paymentMethod: "Stripe",
        processedAt: nowIso,
        mode: "stripe-verified",
      };
      state.receipts.unshift(receipt);

      const preservedExtraCapLamports =
        Math.max(0, state.extraCreditsCents) * LAMPORTS_PER_EXTRA_CENT;
      const planAudit = this.steward.updatePolicyForPlan(
        userId,
        plan.id,
        `Stripe ${eventType} (${eventId}) monthly plan ${prevPlan} -> ${plan.id} (${plan.priceDisplay})`,
        preservedExtraCapLamports,
      );
      auditEntries.push(planAudit);
    }

    if (pack) {
      state.extraCreditsCents += pack.amountCents;
      const extraCapLamports = pack.amountCents * LAMPORTS_PER_EXTRA_CENT;
      const topUpReceipt: TopUpReceipt = {
        receiptId: `stripe_${eventId}`,
        packId: pack.id,
        packName: pack.name,
        amountUsd: pack.amountUsd,
        amountDisplay: formatUsdCents(pack.amountCents),
        cardLabel: "Stripe Checkout",
        biometricVerified: true,
        paymentMethod: "Stripe",
        processedAt: nowIso,
        mode: "stripe-verified",
      };
      state.topUpReceipts.unshift(topUpReceipt);

      const topUpAudit = this.steward.addExtraCreditsCap(
        userId,
        extraCapLamports,
        `Stripe ${eventType} (${eventId}) Extra Usage pack ${pack.name} (${topUpReceipt.amountDisplay}); increased Steward cap by ${extraCapLamports} lamports`,
      );
      auditEntries.push(topUpAudit);
    }

    this.processedStripeEvents.set(eventId, {
      eventId,
      eventType,
      userId,
      planId: plan ? plan.id : null,
      creditPackId: pack ? pack.id : null,
      processedAt: nowIso,
    });

    return {
      ok: true,
      eventId,
      eventType,
      duplicate: false,
      applied: true,
      userId,
      planId: plan ? plan.id : null,
      creditPackId: pack ? pack.id : null,
      usage: this.getUsage(userId),
      auditEntries,
    };
  }
}
