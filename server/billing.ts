import crypto from "node:crypto";
import path from "node:path";
import type {
  BillingUsageResponse,
  CreditPackId,
  ExtraCreditPack,
  PlanId,
  StewardAuditEntry,
  StripeCheckoutResponse,
  StripePortalResponse,
  StripeWebhookResponse,
  SubscriptionPlan,
  SubscriptionStatus,
} from "../shared/types.js";
import { SOL_PER_MIB } from "./relayer.js";
import { PLAN_POLICY_CAPS, StewardPolicyEngine } from "./steward.js";
import { readJsonFile, writeJsonFileAtomic } from "./storage.js";

/**
 * Prepaid-Only Monthly Subscriptions + Unified Usage % + Extra Usage Credits Engine.
 *
 * Economics invariants (zero fronted costs, positive margin at 100% utilization):
 * - New users start inactive (0 free writes); reading/browsing is free read-only.
 * - Subscriptions and Extra Usage packs are created via Stripe Checkout (Card + Apple Pay)
 *   and credited strictly on verified Stripe HMAC webhook events.
 * - Overage draws $0.05 per save + $0.50 per MB from prepaid Extra Usage credits; never negative.
 * - Steward hard lamport caps stay <= 65% of prepaid net revenue after platform fees.
 */

export const LAMPORTS_PER_EXTRA_CENT = 30_000;
export const OVERAGE_CENTS_PER_SAVE = 5;
export const OVERAGE_CENTS_PER_MB = 50;
export const PLATFORM_NET_REVENUE_RATIO = 0.7;
export const CREATOR_POOL_SHARE_RATIO = 0.25;
export const STRIPE_WEBHOOK_TOLERANCE_SECONDS = 300;

export const SUBSCRIPTION_REQUIRED_MESSAGE =
  "Active monthly pass required. Subscribe via Stripe Checkout to start saving permanently.";
export const PLAN_LIMIT_REACHED_MESSAGE =
  "Monthly usage reached 100%. Add Extra Credits or upgrade your monthly plan to keep going.";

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
    name: "+$5 Extra Credits",
    amountUsd: 5,
    amountCents: 500,
    priceDisplay: "$5",
    summary: "Covers up to 100 extra saves or 10 MB media. Never expires.",
  },
  {
    id: "credits_10",
    name: "+$10 Extra Credits",
    amountUsd: 10,
    amountCents: 1000,
    priceDisplay: "$10",
    summary: "Covers up to 200 extra saves or 20 MB media. Never expires.",
    popular: true,
  },
  {
    id: "credits_25",
    name: "+$25 Extra Credits",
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
  stripeCustomerId?: string;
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

interface PersistedBillingState {
  version: 1;
  states: Record<string, UserBillingState>;
  processedStripeEvents: Record<string, ProcessedStripeEventRecord>;
}

const BILLING_STATE_FILENAME = "billing-state.json";

export interface StripeWebhookEventPayload {
  id: string;
  type: string;
  data?: {
    object?: Record<string, unknown>;
  };
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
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
): { valid: boolean; timestampSeconds?: number; error?: string } {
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

function extractStripeCustomerId(eventObj: Record<string, unknown> | undefined): string | null {
  if (!eventObj || typeof eventObj !== "object") return null;
  const raw = eventObj.customer;
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const id = (raw as Record<string, unknown>).id;
    if (typeof id === "string" && id.trim().length > 0) {
      return id.trim();
    }
  }
  return null;
}

export class BillingEngine {
  private readonly states = new Map<string, UserBillingState>();
  private readonly processedStripeEvents = new Map<string, ProcessedStripeEventRecord>();
  private readonly steward: StewardPolicyEngine;
  private readonly dataFilePath: string | null;

  constructor(steward: StewardPolicyEngine, dataDirOrOptions?: string | { dataDir?: string }) {
    this.steward = steward;
    const rawDataDir =
      typeof dataDirOrOptions === "string" ? dataDirOrOptions : dataDirOrOptions?.dataDir;
    const cleanDataDir =
      typeof rawDataDir === "string" && rawDataDir.trim().length > 0 ? rawDataDir.trim() : null;
    this.dataFilePath = cleanDataDir ? path.join(cleanDataDir, BILLING_STATE_FILENAME) : null;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const parsed = readJsonFile<Partial<PersistedBillingState>>(this.dataFilePath);
    if (!parsed || typeof parsed !== "object") return;

    if (parsed.states && typeof parsed.states === "object") {
      for (const [key, raw] of Object.entries(parsed.states)) {
        if (!raw || typeof raw !== "object") continue;
        const userId = typeof raw.userId === "string" && raw.userId ? raw.userId : key;
        const planId =
          typeof raw.planId === "string" && PLAN_MAP.has(raw.planId as PlanId)
            ? (raw.planId as PlanId)
            : null;
        const subscriptionStatus: SubscriptionStatus =
          raw.subscriptionStatus === "active" && planId !== null ? "active" : "inactive";
        const stripeCustomerId =
          typeof raw.stripeCustomerId === "string" && raw.stripeCustomerId.trim().length > 0
            ? raw.stripeCustomerId.trim()
            : undefined;
        this.states.set(userId, {
          userId,
          subscriptionStatus,
          planId: subscriptionStatus === "active" ? planId : null,
          savesUsed:
            typeof raw.savesUsed === "number" && Number.isFinite(raw.savesUsed) && raw.savesUsed >= 0
              ? Math.floor(raw.savesUsed)
              : 0,
          mediaBytesUsed:
            typeof raw.mediaBytesUsed === "number" &&
            Number.isFinite(raw.mediaBytesUsed) &&
            raw.mediaBytesUsed >= 0
              ? Math.floor(raw.mediaBytesUsed)
              : 0,
          dmsUsed:
            typeof raw.dmsUsed === "number" && Number.isFinite(raw.dmsUsed) && raw.dmsUsed >= 0
              ? Math.floor(raw.dmsUsed)
              : 0,
          renewsAt: typeof raw.renewsAt === "string" ? raw.renewsAt : "",
          extraCreditsCents:
            typeof raw.extraCreditsCents === "number" &&
            Number.isFinite(raw.extraCreditsCents) &&
            raw.extraCreditsCents >= 0
              ? Math.round(raw.extraCreditsCents)
              : 0,
          extraCreditsUsedCents:
            typeof raw.extraCreditsUsedCents === "number" &&
            Number.isFinite(raw.extraCreditsUsedCents) &&
            raw.extraCreditsUsedCents >= 0
              ? Math.round(raw.extraCreditsUsedCents)
              : 0,
          autoUseExtraCredits:
            typeof raw.autoUseExtraCredits === "boolean" ? raw.autoUseExtraCredits : true,
          ...(stripeCustomerId ? { stripeCustomerId } : {}),
        });
      }
    }

    if (parsed.processedStripeEvents && typeof parsed.processedStripeEvents === "object") {
      for (const [key, raw] of Object.entries(parsed.processedStripeEvents)) {
        if (!raw || typeof raw !== "object") continue;
        const eventId = typeof raw.eventId === "string" && raw.eventId ? raw.eventId : key;
        const eventType = typeof raw.eventType === "string" ? raw.eventType : "";
        if (!eventId || !eventType) continue;
        this.processedStripeEvents.set(eventId, {
          eventId,
          eventType,
          ...(typeof raw.userId === "string" ? { userId: raw.userId } : {}),
          ...(raw.planId !== undefined ? { planId: raw.planId } : {}),
          ...(raw.creditPackId !== undefined ? { creditPackId: raw.creditPackId } : {}),
          ...(raw.ignored !== undefined ? { ignored: Boolean(raw.ignored) } : {}),
          processedAt:
            typeof raw.processedAt === "string" ? raw.processedAt : new Date().toISOString(),
        });
      }
    }
  }

  private persistToDisk(): void {
    if (!this.dataFilePath) return;
    const payload: PersistedBillingState = {
      version: 1,
      states: Object.fromEntries(this.states.entries()),
      processedStripeEvents: Object.fromEntries(this.processedStripeEvents.entries()),
    };
    writeJsonFileAtomic(this.dataFilePath, payload, { mode: 0o600 });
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
        note: "100% prepaid monthly subscriptions and Extra Credits packs calibrated for positive margin at 100% utilization.",
      },
    };
  }

  public initializeUser(userId: string, planId: PlanId | null = null): BillingUsageResponse {
    if (!this.states.has(userId)) {
      const isActive = planId !== null && PLAN_MAP.has(planId);
      this.states.set(userId, {
        userId,
        subscriptionStatus: isActive ? "active" : "inactive",
        planId: isActive ? planId : null,
        savesUsed: 0,
        mediaBytesUsed: 0,
        dmsUsed: 0,
        renewsAt: isActive ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() : "",
        extraCreditsCents: 0,
        extraCreditsUsedCents: 0,
        autoUseExtraCredits: true,
      });
      this.persistToDisk();
    }
    return this.getUsage(userId);
  }

  private getOrCreateState(userId: string): UserBillingState {
    if (!this.states.has(userId)) {
      this.initializeUser(userId, null);
    }
    return this.states.get(userId)!;
  }

  public getUsage(userId: string): BillingUsageResponse {
    const state = this.getOrCreateState(userId);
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
          ? `Monthly usage at 100%, drawing from ${extraCreditsDisplay} Extra Credits`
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
  ):
    | { ok: true; usesExtraCredits: boolean; overageCents: number }
    | { ok: false; code: "no-active-subscription" | "plan-quota-exceeded"; reason: string } {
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

  public checkQuotaForDm(
    userId: string,
  ):
    | { ok: true }
    | { ok: false; code: "no-active-subscription" | "plan-quota-exceeded"; reason: string } {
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
    const active = this.getOrCreateState(userId);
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
        throw new Error("Fail-closed: insufficient prepaid Extra Credits");
      }
      active.extraCreditsCents = Math.max(0, active.extraCreditsCents - overageCents);
      active.extraCreditsUsedCents += overageCents;
    }

    active.savesUsed += savesCost;
    active.mediaBytesUsed += mediaBytesCost;
    this.persistToDisk();
    return this.getUsage(userId);
  }

  public consumeDmCredit(userId: string): BillingUsageResponse {
    const active = this.getOrCreateState(userId);
    if (active.subscriptionStatus !== "active" || !active.planId) {
      throw new Error("Fail-closed: cannot send messages without active subscription");
    }
    active.dmsUsed += 1;
    this.persistToDisk();
    return this.getUsage(userId);
  }

  public setAutoUseExtraCredits(userId: string, enabled: boolean): BillingUsageResponse {
    const state = this.getOrCreateState(userId);
    state.autoUseExtraCredits = Boolean(enabled);
    this.persistToDisk();
    return this.getUsage(userId);
  }

  public getStripeCustomerId(userId: string): string | null {
    const customerId = this.states.get(userId)?.stripeCustomerId;
    return customerId && customerId.trim().length > 0 ? customerId.trim() : null;
  }

  public isActiveSubscriber(userId: string): boolean {
    const state = this.states.get(userId);
    return Boolean(state && state.subscriptionStatus === "active" && state.planId !== null);
  }

  public getExtraCreditsCents(userId: string): number {
    const state = this.states.get(userId);
    return state ? Math.max(0, Math.round(state.extraCreditsCents)) : 0;
  }

  public debitExtraCredits(
    userId: string,
    amountCents: number,
  ):
    | { ok: true; usage: BillingUsageResponse }
    | {
        ok: false;
        statusCode: 402;
        error: string;
        requiredCents: number;
        availableCents: number;
      } {
    const availableCents = this.getExtraCreditsCents(userId);
    if (!Number.isFinite(amountCents) || amountCents <= 0 || !Number.isInteger(amountCents)) {
      const requiredCents = Number.isFinite(amountCents) ? Math.max(0, Math.round(amountCents)) : 0;
      return {
        ok: false,
        statusCode: 402,
        error: "Extra Credits debit amount must be a positive whole number of cents.",
        requiredCents,
        availableCents,
      };
    }

    if (availableCents < amountCents) {
      return {
        ok: false,
        statusCode: 402,
        error: `Insufficient Extra Credits balance (${formatUsdCents(availableCents)} available, ${formatUsdCents(amountCents)} required). Add Extra Credits to continue.`,
        requiredCents: amountCents,
        availableCents,
      };
    }

    const state = this.getOrCreateState(userId);
    state.extraCreditsCents = Math.max(0, state.extraCreditsCents - amountCents);
    state.extraCreditsUsedCents += amountCents;
    this.persistToDisk();
    return { ok: true, usage: this.getUsage(userId) };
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
    const state = this.getOrCreateState(userId);
    state.extraCreditsCents += creditCents;
    this.persistToDisk();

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

  public getMonthlySubscriberPoolCents(): {
    activeSubscribers: number;
    monthlyNetRevenueCents: number;
    creatorPoolCents: number;
  } {
    let activeSubscribers = 0;
    let monthlyNetRevenueCents = 0;

    for (const state of this.states.values()) {
      if (state.subscriptionStatus !== "active" || !state.planId) continue;
      const plan = PLAN_MAP.get(state.planId);
      if (!plan) continue;
      activeSubscribers += 1;
      const grossCents = Math.round(plan.priceMonthlyUsd * 100);
      monthlyNetRevenueCents += Math.floor(grossCents * PLATFORM_NET_REVENUE_RATIO);
    }

    return {
      activeSubscribers,
      monthlyNetRevenueCents,
      creatorPoolCents: Math.floor(monthlyNetRevenueCents * CREATOR_POOL_SHARE_RATIO),
    };
  }

  private activatePlanInternal(
    userId: string,
    plan: SubscriptionPlan,
    auditReason: string,
  ): StewardAuditEntry {
    const state = this.getOrCreateState(userId);
    const prevPlan = state.planId || "inactive";
    state.subscriptionStatus = "active";
    state.planId = plan.id;
    state.savesUsed = 0;
    state.mediaBytesUsed = 0;
    state.dmsUsed = 0;
    state.renewsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const preservedExtraCapLamports =
      Math.max(0, state.extraCreditsCents) * LAMPORTS_PER_EXTRA_CENT;
    const auditEntry = this.steward.updatePolicyForPlan(
      userId,
      plan.id,
      `${auditReason} (${prevPlan} -> ${plan.id}, ${plan.priceDisplay})`,
      preservedExtraCapLamports,
    );
    this.persistToDisk();
    return auditEntry;
  }

  private addCreditPackInternal(
    userId: string,
    pack: ExtraCreditPack,
    auditReason: string,
  ): StewardAuditEntry {
    const state = this.getOrCreateState(userId);
    state.extraCreditsCents += pack.amountCents;
    const extraCapLamports = pack.amountCents * LAMPORTS_PER_EXTRA_CENT;
    const auditEntry = this.steward.addExtraCreditsCap(
      userId,
      extraCapLamports,
      `${auditReason} (${pack.name}, ${formatUsdCents(pack.amountCents)}); increased Steward cap by ${extraCapLamports} lamports`,
    );
    this.persistToDisk();
    return auditEntry;
  }

  /**
   * Creates a real Stripe Checkout Session (supporting Card and Apple Pay natively via Stripe).
   * Never credits the account directly; credits apply only on verified Stripe webhook events.
   */
  public async createStripeCheckoutSession(
    userId: string,
    input: {
      planId?: string;
      packId?: string;
      successUrl: string;
      cancelUrl: string;
    },
    stripeSecretKey: string,
  ): Promise<StripeCheckoutResponse | { ok: false; statusCode: number; error: string }> {
    const secret = stripeSecretKey.trim();
    if (!secret) {
      return {
        ok: false,
        statusCode: 503,
        error: "Subscriptions are not enabled on this server yet.",
      };
    }

    const plan = input.planId ? getPlanById(input.planId) : null;
    const pack = input.packId ? getCreditPackById(input.packId) : null;
    if ((plan && pack) || (!plan && !pack)) {
      return {
        ok: false,
        statusCode: 400,
        error: "Provide exactly one valid planId (forever, plus, pro) or packId (credits_5, credits_10, credits_25).",
      };
    }

    if (!isSafeHttpUrl(input.successUrl) || !isSafeHttpUrl(input.cancelUrl)) {
      return {
        ok: false,
        statusCode: 400,
        error: "Invalid successUrl or cancelUrl (expected http or https URL).",
      };
    }

    // Omit payment_method_types so Stripe automatic payment methods (Card, Apple Pay, Link)
    // apply dynamically based on the Stripe Dashboard configuration.
    const form = new URLSearchParams();
    form.set("client_reference_id", userId);
    form.set("success_url", input.successUrl);
    form.set("cancel_url", input.cancelUrl);
    form.set("metadata[userId]", userId);
    const existingCustomerId = this.getStripeCustomerId(userId);
    if (existingCustomerId) {
      form.set("customer", existingCustomerId);
    }

    if (plan) {
      form.set("mode", "subscription");
      form.set("line_items[0][quantity]", "1");
      form.set("line_items[0][price_data][currency]", "usd");
      form.set("line_items[0][price_data][unit_amount]", String(Math.round(plan.priceMonthlyUsd * 100)));
      form.set("line_items[0][price_data][recurring][interval]", "month");
      const checkoutProductName =
        plan.id === "forever"
          ? "Forever Starter"
          : plan.name.startsWith("Forever")
            ? plan.name
            : `Forever ${plan.name}`;
      form.set("line_items[0][price_data][product_data][name]", checkoutProductName);
      form.set("metadata[planId]", plan.id);
      form.set("subscription_data[metadata][userId]", userId);
      form.set("subscription_data[metadata][planId]", plan.id);
    } else if (pack) {
      form.set("mode", "payment");
      form.set("line_items[0][quantity]", "1");
      form.set("line_items[0][price_data][currency]", "usd");
      form.set("line_items[0][price_data][unit_amount]", String(pack.amountCents));
      form.set("line_items[0][price_data][product_data][name]", `Forever - ${pack.name}`);
      form.set("metadata[creditPackId]", pack.id);
    }

    try {
      const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await res.json().catch(() => null)) as {
        id?: string;
        url?: string;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.id || !data?.url) {
        return {
          ok: false,
          statusCode: 502,
          error: data?.error?.message || `Stripe Checkout failed (HTTP ${res.status})`,
        };
      }

      return { ok: true, sessionId: data.id, url: data.url };
    } catch (err) {
      return {
        ok: false,
        statusCode: 502,
        error: `Stripe Checkout unreachable: ${err instanceof Error ? err.message : "network error"}`,
      };
    }
  }

  /**
   * Creates a Stripe Customer Billing Portal session for managing or canceling subscriptions.
   * Fails closed with 503 when Stripe billing is unconfigured and 400 when customer/returnUrl is missing.
   */
  public async createStripePortalSession(
    userId: string,
    returnUrl: string,
    stripeSecretKey: string,
  ): Promise<StripePortalResponse | { ok: false; statusCode: number; error: string }> {
    const secret = stripeSecretKey.trim();
    if (!secret) {
      return {
        ok: false,
        statusCode: 503,
        error: "Billing portal is not enabled on this server yet.",
      };
    }

    if (!isSafeHttpUrl(returnUrl)) {
      return {
        ok: false,
        statusCode: 400,
        error: "Invalid returnUrl (expected http or https URL).",
      };
    }

    const customerId = this.getStripeCustomerId(userId);
    if (!customerId) {
      return {
        ok: false,
        statusCode: 400,
        error: "No active Stripe customer record found for this account yet.",
      };
    }

    const form = new URLSearchParams();
    form.set("customer", customerId);
    form.set("return_url", returnUrl);

    try {
      const res = await fetch("https://api.stripe.com/v1/billing_portal/sessions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await res.json().catch(() => null)) as {
        url?: string;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.url) {
        return {
          ok: false,
          statusCode: 502,
          error: data?.error?.message || `Stripe Billing Portal failed (HTTP ${res.status})`,
        };
      }

      return { ok: true, url: data.url };
    } catch (err) {
      return {
        ok: false,
        statusCode: 502,
        error: `Stripe Billing Portal unreachable: ${err instanceof Error ? err.message : "network error"}`,
      };
    }
  }

  /**
   * Explicit automated-test-only helper (strictly gated behind FOREVER_ALLOW_LOCAL_TEST_BILLING=true).
   */
  public applyLocalTestBilling(
    userId: string,
    input: { planId?: string; packId?: string },
  ):
    | { ok: true; usage: BillingUsageResponse; auditEntry: StewardAuditEntry }
    | { ok: false; error: string } {
    if (input.planId) {
      const plan = getPlanById(input.planId);
      if (!plan) {
        return { ok: false, error: "Invalid planId (expected forever, plus, or pro)" };
      }
      const auditEntry = this.activatePlanInternal(userId, plan, "Local test billing plan activation");
      return { ok: true, usage: this.getUsage(userId), auditEntry };
    }
    if (input.packId) {
      const pack = getCreditPackById(input.packId);
      if (!pack) {
        return { ok: false, error: "Invalid packId (expected credits_5, credits_10, or credits_25)" };
      }
      const auditEntry = this.addCreditPackInternal(userId, pack, "Local test billing Extra Usage top-up");
      return { ok: true, usage: this.getUsage(userId), auditEntry };
    }
    return { ok: false, error: "Expected planId or packId" };
  }

  /**
   * Idempotently processes verified Stripe webhook events (`checkout.session.completed`
   * and `invoice.paid`), deduplicating strictly by `event.id`.
   */
  public processStripeWebhookEvent(
    event: StripeWebhookEventPayload,
  ): StripeWebhookResponse | { ok: false; statusCode: number; error: string } {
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
      this.persistToDisk();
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
    const stripeCustomerId = extractStripeCustomerId(event.data?.object);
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

    const auditEntries: StewardAuditEntry[] = [];
    const nowIso = new Date().toISOString();

    if (stripeCustomerId) {
      const state = this.getOrCreateState(userId);
      state.stripeCustomerId = stripeCustomerId;
    }

    if (plan) {
      auditEntries.push(
        this.activatePlanInternal(userId, plan, `Stripe ${eventType} (${eventId}) monthly plan`),
      );
    }

    if (pack) {
      auditEntries.push(
        this.addCreditPackInternal(userId, pack, `Stripe ${eventType} (${eventId}) Extra Usage pack`),
      );
    }

    this.processedStripeEvents.set(eventId, {
      eventId,
      eventType,
      userId,
      planId: plan ? plan.id : null,
      creditPackId: pack ? pack.id : null,
      processedAt: nowIso,
    });
    this.persistToDisk();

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
