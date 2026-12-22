import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  BoostAmountCents,
  BoostPostResponse,
  CreatorBoostEvent,
  CreatorEarningsClaimResponse,
  CreatorEarningsResponse,
} from "../shared/types.js";
import type { UserRecord } from "./auth.js";
import { BillingEngine } from "./billing.js";
import { FeedService } from "./feed.js";

/**
 * Subscriber-Funded Creator Earnings & 1-Tap Post Boosts Service:
 * - Direct 1-tap boosts draw strictly from prepaid Extra Usage credits (fail-closed 402, zero fronted cost)
 *   and split 90% to the creator + 10% platform fee.
 * - Monthly creator pool distributes 25% of prepaid monthly net subscriber revenue strictly proportionally
 *   to verified active paid subscribers' likes and replies (100% bot/Sybil resistant; self-activity ignored).
 * - Claims credit the creator's prepaid Extra Usage balance idempotently and persist to data/earnings.json.
 */

export const ALLOWED_BOOST_AMOUNTS_CENTS: readonly BoostAmountCents[] = [25, 100, 500];
export const CREATOR_BOOST_SHARE_RATIO = 0.9;
export const SUBSCRIBER_LIKE_SCORE_WEIGHT = 1;
export const SUBSCRIBER_REPLY_SCORE_WEIGHT = 3;
export const LOCAL_DRY_RUN_BASELINE_COHORT_SCORE = 120;

interface StoredBoostRecord {
  id: string;
  postId: string;
  creatorHandle: string;
  fromHandle: string;
  fromUserId: string;
  amountCents: number;
  creatorShareCents: number;
  platformFeeCents: number;
  createdAt: string;
}

interface StoredClaimLedger {
  claimedBoostCents: number;
  claimedPoolCents: number;
  claimedTotalCents: number;
  lastClaimedAt: string | null;
}

interface PersistedEarningsFile {
  boosts: StoredBoostRecord[];
  claimsByHandle: Record<string, StoredClaimLedger>;
}

interface ComputedEarningsDetail {
  response: CreatorEarningsResponse;
  unclaimedBoostCents: number;
  unclaimedPoolCents: number;
}

export class CreatorEarningsService {
  private readonly dataFilePath: string | null;
  private readonly billing: BillingEngine;
  private readonly feed: FeedService;
  private readonly mode: string;
  private boosts: StoredBoostRecord[] = [];
  private readonly claimsByHandle = new Map<string, StoredClaimLedger>();

  constructor(
    billing: BillingEngine,
    feed: FeedService,
    dataDir?: string,
    options?: { mode?: string },
  ) {
    this.billing = billing;
    this.feed = feed;
    this.mode = (options?.mode || "local-dry-run").trim() || "local-dry-run";
    this.dataFilePath = dataDir ? path.join(dataDir, "earnings.json") : null;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!this.dataFilePath || !fs.existsSync(this.dataFilePath)) return;
    try {
      const raw = fs.readFileSync(this.dataFilePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedEarningsFile>;
      if (Array.isArray(parsed.boosts)) {
        this.boosts = parsed.boosts.filter(
          (b): b is StoredBoostRecord =>
            Boolean(b) &&
            typeof b.id === "string" &&
            typeof b.postId === "string" &&
            typeof b.creatorHandle === "string" &&
            typeof b.amountCents === "number" &&
            typeof b.creatorShareCents === "number",
        );
      }
      if (parsed.claimsByHandle && typeof parsed.claimsByHandle === "object") {
        for (const [handleKey, ledger] of Object.entries(parsed.claimsByHandle)) {
          if (ledger && typeof ledger === "object") {
            const claimedBoostCents = Math.max(0, Math.floor(Number(ledger.claimedBoostCents) || 0));
            const claimedPoolCents = Math.max(0, Math.floor(Number(ledger.claimedPoolCents) || 0));
            const claimedTotalCents = Math.max(
              claimedBoostCents + claimedPoolCents,
              Math.floor(Number(ledger.claimedTotalCents) || 0),
            );
            this.claimsByHandle.set(handleKey.toLowerCase(), {
              claimedBoostCents,
              claimedPoolCents,
              claimedTotalCents,
              lastClaimedAt: typeof ledger.lastClaimedAt === "string" ? ledger.lastClaimedAt : null,
            });
          }
        }
      }
    } catch {
      // Start fresh if earnings.json is unreadable
    }
  }

  private persistToDisk(): void {
    if (!this.dataFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.dataFilePath), { recursive: true });
      const payload: PersistedEarningsFile = {
        boosts: this.boosts,
        claimsByHandle: Object.fromEntries(this.claimsByHandle.entries()),
      };
      const tmpPath = `${this.dataFilePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
      fs.renameSync(tmpPath, this.dataFilePath);
    } catch {
      // Ignore disk write failure in read-only environments
    }
  }

  public async boostPost(
    user: UserRecord,
    postId: string,
    rawAmountCents?: unknown,
  ): Promise<
    | BoostPostResponse
    | {
        ok: false;
        statusCode: number;
        error: string;
        requiredCents?: number;
        availableCents?: number;
      }
  > {
    let amountCents: BoostAmountCents;
    if (rawAmountCents === undefined || rawAmountCents === null) {
      amountCents = 25;
    } else if (
      typeof rawAmountCents === "number" &&
      Number.isInteger(rawAmountCents) &&
      ALLOWED_BOOST_AMOUNTS_CENTS.includes(rawAmountCents as BoostAmountCents)
    ) {
      amountCents = rawAmountCents as BoostAmountCents;
    } else {
      return {
        ok: false,
        statusCode: 400,
        error: "Invalid boost amount. Choose $0.25 (25), $1.00 (100), or $5.00 (500).",
      };
    }

    const post = await this.feed.getPostById(postId, user);
    if (!post) {
      return { ok: false, statusCode: 404, error: "Post not found" };
    }

    if (post.authorHandle.toLowerCase() === user.handle.toLowerCase()) {
      return {
        ok: false,
        statusCode: 400,
        error: "You cannot boost your own post.",
      };
    }

    const debit = this.billing.debitExtraCredits(
      user.userId,
      amountCents,
      `post-boost:${post.id}`,
    );
    if (!debit.ok) {
      return {
        ok: false,
        statusCode: debit.statusCode,
        error: debit.error,
        requiredCents: debit.requiredCents,
        availableCents: debit.availableCents,
      };
    }

    const creatorShareCents = Math.floor(amountCents * CREATOR_BOOST_SHARE_RATIO);
    const platformFeeCents = amountCents - creatorShareCents;

    const record: StoredBoostRecord = {
      id: `bst_${crypto.randomBytes(8).toString("hex")}`,
      postId: post.id,
      creatorHandle: post.authorHandle.toLowerCase(),
      fromHandle: user.handle,
      fromUserId: user.userId,
      amountCents,
      creatorShareCents,
      platformFeeCents,
      createdAt: new Date().toISOString(),
    };

    this.boosts.unshift(record);
    this.persistToDisk();

    const updatedPostBoosts = this.feed.recordBoostOnPost(post.id, amountCents);

    return {
      ok: true,
      postId: post.id,
      boostsCount: updatedPostBoosts.boostsCount,
      boostedCents: updatedPostBoosts.boostedCents,
      amountCents,
      creatorShareCents,
      platformFeeCents,
      usage: debit.usage,
    };
  }

  private async computeEarningsDetail(handle: string): Promise<ComputedEarningsDetail> {
    const creatorKey = handle.toLowerCase();
    const stats = await this.feed.getSubscriberVerifiedStats();
    const mine = stats.byCreatorHandle.get(creatorKey) || { likes: 0, replies: 0 };
    const subscriberVerifiedLikes = mine.likes;
    const subscriberVerifiedReplies = mine.replies;

    const pool = this.billing.getMonthlySubscriberPoolCents();
    const monthlyPoolTotalCents = pool.creatorPoolCents;

    const userScore =
      subscriberVerifiedLikes * SUBSCRIBER_LIKE_SCORE_WEIGHT +
      subscriberVerifiedReplies * SUBSCRIBER_REPLY_SCORE_WEIGHT;
    const totalRealScore =
      stats.totalLikes * SUBSCRIBER_LIKE_SCORE_WEIGHT +
      stats.totalReplies * SUBSCRIBER_REPLY_SCORE_WEIGHT;
    const baselineScore =
      this.mode === "local-dry-run" ? LOCAL_DRY_RUN_BASELINE_COHORT_SCORE : 0;
    const totalScore = totalRealScore + baselineScore;

    const estimatedMonthlyPoolShareCents =
      userScore > 0 && totalScore > 0 && monthlyPoolTotalCents > 0
        ? Math.min(
            monthlyPoolTotalCents,
            Math.floor((monthlyPoolTotalCents * userScore) / totalScore),
          )
        : 0;

    const creatorBoosts = this.boosts.filter((b) => b.creatorHandle.toLowerCase() === creatorKey);
    const directBoostsCents = creatorBoosts.reduce((sum, b) => sum + b.creatorShareCents, 0);
    const recentBoosts: CreatorBoostEvent[] = creatorBoosts.slice(0, 25).map((b) => ({
      id: b.id,
      postId: b.postId,
      fromHandle: b.fromHandle,
      amountCents: b.amountCents,
      creatorShareCents: b.creatorShareCents,
      createdAt: b.createdAt,
    }));

    const ledger = this.claimsByHandle.get(creatorKey) || {
      claimedBoostCents: 0,
      claimedPoolCents: 0,
      claimedTotalCents: 0,
      lastClaimedAt: null,
    };
    const claimedCents = ledger.claimedTotalCents;

    let totalPoolClaimedAllCreators = 0;
    for (const entry of this.claimsByHandle.values()) {
      totalPoolClaimedAllCreators += entry.claimedPoolCents;
    }
    const remainingGlobalPoolCents = Math.max(
      0,
      monthlyPoolTotalCents - totalPoolClaimedAllCreators,
    );

    const unclaimedBoostCents = Math.max(0, directBoostsCents - ledger.claimedBoostCents);
    const unclaimedPoolCents = Math.min(
      remainingGlobalPoolCents,
      Math.max(0, estimatedMonthlyPoolShareCents - ledger.claimedPoolCents),
    );
    const claimableCents = Math.max(0, unclaimedBoostCents + unclaimedPoolCents);

    return {
      response: {
        handle,
        subscriberVerifiedLikes,
        subscriberVerifiedReplies,
        monthlyPoolTotalCents,
        estimatedMonthlyPoolShareCents,
        directBoostsCents,
        claimedCents,
        claimableCents,
        recentBoosts,
        payoutMode: "extra-usage-credits",
      },
      unclaimedBoostCents,
      unclaimedPoolCents,
    };
  }

  public async getEarningsForUser(user: UserRecord): Promise<CreatorEarningsResponse> {
    const detail = await this.computeEarningsDetail(user.handle);
    return detail.response;
  }

  public async claimEarnings(
    user: UserRecord,
  ): Promise<CreatorEarningsClaimResponse | { ok: false; statusCode: number; error: string }> {
    const detail = await this.computeEarningsDetail(user.handle);
    const claimAmount = detail.unclaimedBoostCents + detail.unclaimedPoolCents;
    if (claimAmount <= 0) {
      return {
        ok: false,
        statusCode: 400,
        error: "No claimable earnings yet.",
      };
    }

    const creatorKey = user.handle.toLowerCase();
    const ledger = this.claimsByHandle.get(creatorKey) || {
      claimedBoostCents: 0,
      claimedPoolCents: 0,
      claimedTotalCents: 0,
      lastClaimedAt: null,
    };

    // Commit ledger BEFORE crediting Extra Usage balance to prevent double-claim
    ledger.claimedBoostCents += detail.unclaimedBoostCents;
    ledger.claimedPoolCents += detail.unclaimedPoolCents;
    ledger.claimedTotalCents = ledger.claimedBoostCents + ledger.claimedPoolCents;
    ledger.lastClaimedAt = new Date().toISOString();
    this.claimsByHandle.set(creatorKey, ledger);
    this.persistToDisk();

    const usage = this.billing.creditExtraCredits(
      user.userId,
      claimAmount,
      "creator-earnings-claim",
    );

    const earnings = await this.getEarningsForUser(user);
    return {
      ok: true,
      claimedCents: claimAmount,
      earnings,
      usage,
    };
  }
}
