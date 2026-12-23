import crypto from "node:crypto";
import path from "node:path";
import type {
  CreatorEarningsClaimResponse,
  CreatorEarningsResponse,
  CreatorSubscriptionPriceCents,
  CreatorSubscriptionResponse,
  ProfileTipEvent,
  TipAmountCents,
  TipProfileResponse,
} from "../shared/types.js";
import type { UserRecord } from "./auth.js";
import { BillingEngine } from "./billing.js";
import { FeedService } from "./feed.js";
import { readJsonFile, stripDashes, writeJsonFileAtomic } from "./storage.js";

/**
 * Creator Monetization & Earnings Service:
 * - Profile tips and monthly creator subscriptions draw strictly from prepaid Extra Usage credits
 *   (90% creator earnings / 10% platform fee, fail-closed HTTP 402 if insufficient balance).
 * - Monthly creator pool distributes 25% of real prepaid monthly net subscriber revenue strictly
 *   proportionally to verified active subscribers' likes and replies (zero fake baseline cohorts).
 */

export const ALLOWED_TIP_AMOUNTS_CENTS: readonly TipAmountCents[] = [200, 500, 1000, 2500];
export const ALLOWED_SUBSCRIPTION_PRICES_CENTS: readonly CreatorSubscriptionPriceCents[] = [
  299, 499, 999,
];
export const DEFAULT_SUBSCRIPTION_PRICE_CENTS: CreatorSubscriptionPriceCents = 499;
export const CREATOR_DIRECT_SHARE_RATIO = 0.9;
export const CREATOR_SUBSCRIPTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const SUBSCRIBER_LIKE_SCORE_WEIGHT = 1;
export const SUBSCRIBER_REPLY_SCORE_WEIGHT = 3;

interface StoredTipRecord {
  id: string;
  creatorHandle: string;
  fromHandle: string;
  fromUserId: string;
  amountCents: number;
  creatorShareCents: number;
  platformFeeCents: number;
  note?: string;
  createdAt: string;
}

export interface StoredCreatorSubscriptionRecord {
  id: string;
  subscriberUserId: string;
  subscriberHandle: string;
  creatorHandle: string;
  priceCents: number;
  creatorShareCents: number;
  platformFeeCents: number;
  startedAt: string;
  expiresAt: string;
  canceledAt: string | null;
}

interface CreatorClaimLedger {
  claimedTipsCents: number;
  claimedSubscriptionsCents: number;
  claimedPoolCents: number;
  claimedTotalCents: number;
  lastClaimedAt: string | null;
}

type PaymentErrorResult = {
  ok: false;
  statusCode: number;
  error: string;
  requiredCents?: number;
  availableCents?: number;
};

function splitCreatorRevenue(amountCents: number): {
  creatorShareCents: number;
  platformFeeCents: number;
} {
  const creatorShareCents = Math.floor(amountCents * CREATOR_DIRECT_SHARE_RATIO);
  return {
    creatorShareCents,
    platformFeeCents: amountCents - creatorShareCents,
  };
}

function isSubscriptionActiveAt(sub: StoredCreatorSubscriptionRecord, nowMs: number): boolean {
  if (sub.canceledAt) return false;
  const expiresMs = Date.parse(sub.expiresAt);
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

export class CreatorEarningsService {
  private readonly earningsFilePath: string | null;
  private readonly subscriptionsFilePath: string | null;
  private readonly billing: BillingEngine;
  private readonly feed: FeedService;
  private tips: StoredTipRecord[] = [];
  private subscriptions: StoredCreatorSubscriptionRecord[] = [];
  private readonly claimsByHandle = new Map<string, CreatorClaimLedger>();

  constructor(billing: BillingEngine, feed: FeedService, dataDir?: string) {
    this.billing = billing;
    this.feed = feed;
    this.earningsFilePath = dataDir ? path.join(dataDir, "earnings.json") : null;
    this.subscriptionsFilePath = dataDir ? path.join(dataDir, "subscriptions.json") : null;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const parsedEarnings = readJsonFile<{
      tips?: StoredTipRecord[];
      claimsByHandle?: Record<string, Partial<CreatorClaimLedger>>;
    }>(this.earningsFilePath);

    if (parsedEarnings) {
      if (Array.isArray(parsedEarnings.tips)) {
        this.tips = parsedEarnings.tips.filter(
          (t): t is StoredTipRecord =>
            Boolean(t) &&
            typeof t.id === "string" &&
            typeof t.creatorHandle === "string" &&
            typeof t.fromHandle === "string" &&
            typeof t.amountCents === "number" &&
            typeof t.creatorShareCents === "number",
        );
      }
      if (parsedEarnings.claimsByHandle && typeof parsedEarnings.claimsByHandle === "object") {
        for (const [handleKey, ledger] of Object.entries(parsedEarnings.claimsByHandle)) {
          if (ledger && typeof ledger === "object") {
            const claimedTipsCents = Math.max(0, Math.floor(Number(ledger.claimedTipsCents) || 0));
            const claimedSubscriptionsCents = Math.max(
              0,
              Math.floor(Number(ledger.claimedSubscriptionsCents) || 0),
            );
            const claimedPoolCents = Math.max(0, Math.floor(Number(ledger.claimedPoolCents) || 0));
            const claimedTotalCents = Math.max(
              claimedTipsCents + claimedSubscriptionsCents + claimedPoolCents,
              Math.floor(Number(ledger.claimedTotalCents) || 0),
            );
            this.claimsByHandle.set(handleKey.toLowerCase(), {
              claimedTipsCents,
              claimedSubscriptionsCents,
              claimedPoolCents,
              claimedTotalCents,
              lastClaimedAt: typeof ledger.lastClaimedAt === "string" ? ledger.lastClaimedAt : null,
            });
          }
        }
      }
    }

    const parsedSubs = readJsonFile<{
      subscriptions?: StoredCreatorSubscriptionRecord[];
    }>(this.subscriptionsFilePath);

    if (parsedSubs && Array.isArray(parsedSubs.subscriptions)) {
      this.subscriptions = parsedSubs.subscriptions
        .filter(
          (s): s is StoredCreatorSubscriptionRecord =>
            Boolean(s) &&
            typeof s.id === "string" &&
            typeof s.subscriberHandle === "string" &&
            typeof s.creatorHandle === "string" &&
            typeof s.priceCents === "number" &&
            typeof s.creatorShareCents === "number" &&
            typeof s.expiresAt === "string",
        )
        .map((s) => ({
          ...s,
          canceledAt: typeof s.canceledAt === "string" ? s.canceledAt : null,
        }));
    }
  }

  private persistEarningsToDisk(): void {
    writeJsonFileAtomic(this.earningsFilePath, {
      tips: this.tips,
      claimsByHandle: Object.fromEntries(this.claimsByHandle.entries()),
    });
  }

  private persistSubscriptionsToDisk(): void {
    writeJsonFileAtomic(this.subscriptionsFilePath, {
      subscriptions: this.subscriptions,
    });
  }

  public getActiveSubscription(
    viewerHandle: string | null | undefined,
    creatorHandle: string,
    nowMs = Date.now(),
  ): StoredCreatorSubscriptionRecord | null {
    if (!viewerHandle) return null;
    const viewerLower = viewerHandle.toLowerCase();
    const creatorLower = creatorHandle.toLowerCase();
    return (
      this.subscriptions.find(
        (s) =>
          s.subscriberHandle.toLowerCase() === viewerLower &&
          s.creatorHandle.toLowerCase() === creatorLower &&
          isSubscriptionActiveAt(s, nowMs),
      ) || null
    );
  }

  public isActiveCreatorSubscriber(
    viewerHandle: string | null | undefined,
    creatorHandle: string,
    nowMs = Date.now(),
  ): boolean {
    return this.getActiveSubscription(viewerHandle, creatorHandle, nowMs) !== null;
  }

  public countActiveSubscribers(creatorHandle: string, nowMs = Date.now()): number {
    const creatorLower = creatorHandle.toLowerCase();
    const unique = new Set<string>();
    for (const sub of this.subscriptions) {
      if (sub.creatorHandle.toLowerCase() === creatorLower && isSubscriptionActiveAt(sub, nowMs)) {
        unique.add(sub.subscriberHandle.toLowerCase());
      }
    }
    return unique.size;
  }

  public tipProfile(
    user: UserRecord,
    creatorHandle: string,
    rawAmountCents: unknown,
    rawNote?: unknown,
  ): TipProfileResponse | PaymentErrorResult {
    if (
      typeof rawAmountCents !== "number" ||
      !Number.isInteger(rawAmountCents) ||
      !ALLOWED_TIP_AMOUNTS_CENTS.includes(rawAmountCents as TipAmountCents)
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: "Invalid tip amount. Choose $2 (200), $5 (500), $10 (1000), or $25 (2500).",
      };
    }
    const amountCents = rawAmountCents as TipAmountCents;

    if (creatorHandle.toLowerCase() === user.handle.toLowerCase()) {
      return { ok: false, statusCode: 400, error: "You cannot tip your own profile." };
    }

    if (rawNote !== undefined && rawNote !== null && typeof rawNote !== "string") {
      return { ok: false, statusCode: 400, error: "Tip note must be text." };
    }
    const cleanNote = typeof rawNote === "string" ? stripDashes(rawNote).slice(0, 140) : "";

    const debit = this.billing.debitExtraCredits(user.userId, amountCents);
    if (!debit.ok) {
      return {
        ok: false,
        statusCode: debit.statusCode,
        error: debit.error,
        requiredCents: debit.requiredCents,
        availableCents: debit.availableCents,
      };
    }

    const { creatorShareCents, platformFeeCents } = splitCreatorRevenue(amountCents);
    const createdAt = new Date().toISOString();
    const record: StoredTipRecord = {
      id: `tip_${crypto.randomBytes(8).toString("hex")}`,
      creatorHandle,
      fromHandle: user.handle,
      fromUserId: user.userId,
      amountCents,
      creatorShareCents,
      platformFeeCents,
      ...(cleanNote ? { note: cleanNote } : {}),
      createdAt,
    };

    this.tips.unshift(record);
    this.persistEarningsToDisk();

    const tip: ProfileTipEvent = {
      id: record.id,
      creatorHandle: record.creatorHandle,
      fromHandle: record.fromHandle,
      amountCents: record.amountCents,
      creatorShareCents: record.creatorShareCents,
      ...(record.note ? { note: record.note } : {}),
      createdAt: record.createdAt,
    };

    return {
      ok: true,
      tip,
      platformFeeCents,
      usage: debit.usage,
    };
  }

  public subscribeToCreator(
    user: UserRecord,
    creatorHandle: string,
    priceCents: CreatorSubscriptionPriceCents,
    nowMs = Date.now(),
  ): CreatorSubscriptionResponse | PaymentErrorResult {
    if (creatorHandle.toLowerCase() === user.handle.toLowerCase()) {
      return { ok: false, statusCode: 400, error: "You cannot subscribe to your own profile." };
    }

    if (!ALLOWED_SUBSCRIPTION_PRICES_CENTS.includes(priceCents)) {
      return { ok: false, statusCode: 400, error: "Invalid subscription tier price." };
    }

    const existing = this.getActiveSubscription(user.handle, creatorHandle, nowMs);
    if (existing) {
      return {
        ok: true,
        creatorHandle,
        isSubscribedToCreator: true,
        alreadySubscribed: true,
        subscribersCount: this.countActiveSubscribers(creatorHandle, nowMs),
        priceCents: existing.priceCents,
        creatorShareCents: 0,
        platformFeeCents: 0,
        expiresAt: existing.expiresAt,
        usage: this.billing.getUsage(user.userId),
      };
    }

    const debit = this.billing.debitExtraCredits(user.userId, priceCents);
    if (!debit.ok) {
      return {
        ok: false,
        statusCode: debit.statusCode,
        error: debit.error,
        requiredCents: debit.requiredCents,
        availableCents: debit.availableCents,
      };
    }

    const { creatorShareCents, platformFeeCents } = splitCreatorRevenue(priceCents);
    const startedAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + CREATOR_SUBSCRIPTION_WINDOW_MS).toISOString();

    this.subscriptions.unshift({
      id: `csub_${crypto.randomBytes(8).toString("hex")}`,
      subscriberUserId: user.userId,
      subscriberHandle: user.handle,
      creatorHandle,
      priceCents,
      creatorShareCents,
      platformFeeCents,
      startedAt,
      expiresAt,
      canceledAt: null,
    });
    this.persistSubscriptionsToDisk();

    return {
      ok: true,
      creatorHandle,
      isSubscribedToCreator: true,
      subscribersCount: this.countActiveSubscribers(creatorHandle, nowMs),
      priceCents,
      creatorShareCents,
      platformFeeCents,
      expiresAt,
      usage: debit.usage,
    };
  }

  public cancelCreatorSubscription(
    user: UserRecord,
    creatorHandle: string,
    fallbackPriceCents: number,
    nowMs = Date.now(),
  ): CreatorSubscriptionResponse {
    const viewerLower = user.handle.toLowerCase();
    const creatorLower = creatorHandle.toLowerCase();
    const canceledIso = new Date(nowMs).toISOString();
    let changed = false;

    for (const sub of this.subscriptions) {
      if (
        sub.subscriberHandle.toLowerCase() === viewerLower &&
        sub.creatorHandle.toLowerCase() === creatorLower &&
        isSubscriptionActiveAt(sub, nowMs)
      ) {
        sub.canceledAt = canceledIso;
        changed = true;
      }
    }

    if (changed) {
      this.persistSubscriptionsToDisk();
    }

    return {
      ok: true,
      creatorHandle,
      isSubscribedToCreator: false,
      subscribersCount: this.countActiveSubscribers(creatorHandle, nowMs),
      priceCents: fallbackPriceCents,
      creatorShareCents: 0,
      platformFeeCents: 0,
      expiresAt: null,
      usage: this.billing.getUsage(user.userId),
    };
  }

  private async computeEarningsDetail(handle: string): Promise<{
    response: CreatorEarningsResponse;
    unclaimedTipsCents: number;
    unclaimedSubscriptionsCents: number;
    unclaimedPoolCents: number;
  }> {
    const creatorKey = handle.toLowerCase();
    const stats = await this.feed.getSubscriberVerifiedStats();
    const mine = stats.byCreatorHandle.get(creatorKey) || { likes: 0, replies: 0 };

    const monthlyPoolTotalCents = this.billing.getMonthlySubscriberPoolCents().creatorPoolCents;
    const userScore =
      mine.likes * SUBSCRIBER_LIKE_SCORE_WEIGHT + mine.replies * SUBSCRIBER_REPLY_SCORE_WEIGHT;
    const totalScore =
      stats.totalLikes * SUBSCRIBER_LIKE_SCORE_WEIGHT +
      stats.totalReplies * SUBSCRIBER_REPLY_SCORE_WEIGHT;

    const estimatedMonthlyPoolShareCents =
      userScore > 0 && totalScore > 0 && monthlyPoolTotalCents > 0
        ? Math.min(
            monthlyPoolTotalCents,
            Math.floor((monthlyPoolTotalCents * userScore) / totalScore),
          )
        : 0;

    const creatorTips = this.tips.filter((t) => t.creatorHandle.toLowerCase() === creatorKey);
    const tipsCents = creatorTips.reduce((sum, t) => sum + t.creatorShareCents, 0);
    const recentTips: ProfileTipEvent[] = creatorTips.slice(0, 25).map((t) => ({
      id: t.id,
      creatorHandle: t.creatorHandle,
      fromHandle: t.fromHandle,
      amountCents: t.amountCents,
      creatorShareCents: t.creatorShareCents,
      ...(t.note ? { note: t.note } : {}),
      createdAt: t.createdAt,
    }));

    const creatorSubs = this.subscriptions.filter(
      (s) => s.creatorHandle.toLowerCase() === creatorKey,
    );
    const subscriptionsCents = creatorSubs.reduce((sum, s) => sum + s.creatorShareCents, 0);
    const activeSubscribersCount = this.countActiveSubscribers(handle);

    const ledger = this.claimsByHandle.get(creatorKey) || {
      claimedTipsCents: 0,
      claimedSubscriptionsCents: 0,
      claimedPoolCents: 0,
      claimedTotalCents: 0,
      lastClaimedAt: null,
    };

    let totalPoolClaimedAllCreators = 0;
    for (const entry of this.claimsByHandle.values()) {
      totalPoolClaimedAllCreators += entry.claimedPoolCents;
    }
    const remainingGlobalPoolCents = Math.max(
      0,
      monthlyPoolTotalCents - totalPoolClaimedAllCreators,
    );

    const unclaimedTipsCents = Math.max(0, tipsCents - ledger.claimedTipsCents);
    const unclaimedSubscriptionsCents = Math.max(
      0,
      subscriptionsCents - ledger.claimedSubscriptionsCents,
    );
    const unclaimedPoolCents = Math.min(
      remainingGlobalPoolCents,
      Math.max(0, estimatedMonthlyPoolShareCents - ledger.claimedPoolCents),
    );

    return {
      response: {
        handle,
        subscriberVerifiedLikes: mine.likes,
        subscriberVerifiedReplies: mine.replies,
        monthlyPoolTotalCents,
        estimatedMonthlyPoolShareCents,
        tipsCents,
        subscriptionsCents,
        activeSubscribersCount,
        claimedCents: ledger.claimedTotalCents,
        claimableCents: Math.max(
          0,
          unclaimedTipsCents + unclaimedSubscriptionsCents + unclaimedPoolCents,
        ),
        recentTips,
        payoutMode: "extra-usage-credits",
      },
      unclaimedTipsCents,
      unclaimedSubscriptionsCents,
      unclaimedPoolCents,
    };
  }

  public async getEarningsForUser(user: UserRecord): Promise<CreatorEarningsResponse> {
    return (await this.computeEarningsDetail(user.handle)).response;
  }

  public async claimEarnings(
    user: UserRecord,
  ): Promise<CreatorEarningsClaimResponse | { ok: false; statusCode: number; error: string }> {
    const detail = await this.computeEarningsDetail(user.handle);
    const claimAmount =
      detail.unclaimedTipsCents + detail.unclaimedSubscriptionsCents + detail.unclaimedPoolCents;
    if (claimAmount <= 0) {
      return { ok: false, statusCode: 400, error: "No claimable earnings yet." };
    }

    const creatorKey = user.handle.toLowerCase();
    const ledger = this.claimsByHandle.get(creatorKey) || {
      claimedTipsCents: 0,
      claimedSubscriptionsCents: 0,
      claimedPoolCents: 0,
      claimedTotalCents: 0,
      lastClaimedAt: null,
    };

    ledger.claimedTipsCents += detail.unclaimedTipsCents;
    ledger.claimedSubscriptionsCents += detail.unclaimedSubscriptionsCents;
    ledger.claimedPoolCents += detail.unclaimedPoolCents;
    ledger.claimedTotalCents =
      ledger.claimedTipsCents + ledger.claimedSubscriptionsCents + ledger.claimedPoolCents;
    ledger.lastClaimedAt = new Date().toISOString();
    this.claimsByHandle.set(creatorKey, ledger);
    this.persistEarningsToDisk();

    const usage = this.billing.creditExtraCredits(
      user.userId,
      claimAmount,
      "creator-earnings-claim",
    );

    return {
      ok: true,
      claimedCents: claimAmount,
      earnings: await this.getEarningsForUser(user),
      usage,
    };
  }
}
