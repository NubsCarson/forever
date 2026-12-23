import crypto from "node:crypto";
import path from "node:path";
import type {
  CreatePoolInput,
  CrowdfundPledge,
  CrowdfundPool,
  LargeFileInscriptionQuote,
  PatronCurveQuote,
  PledgeStatus,
  PoolCategory,
  PoolStatus,
  PoolTopPatron,
} from "../shared/types.js";
import { normalizeHandle } from "./auth.js";
import { encodeBase58 } from "./base58.js";
import { readJsonFile, sha256Hex, stripDashes, writeJsonFileAtomic } from "./storage.js";

/**
 * Crowdfund-to-Inscribe Refundable Escrow & Early-Backer Patron Curve Engine.
 *
 * Core invariants (zero fronted costs, zero seeded fake pools, 100% refundable escrow):
 * - Every pledge debits prepaid Extra Usage credits fail-closed (402 if insufficient).
 * - Early backers earn linearly decaying Patron Shares from 1.50x at 0% funded down to
 *   1.00x at 100% funded using exact trapezoidal area integration (split-invariant).
 * - Withdrawal before graduation and refund after deadline expiry return 100% face value.
 * - Lazy Solana Clock-style expiry runs on every read and write.
 */

export const VALID_POOL_CATEGORIES: readonly PoolCategory[] = [
  "Video",
  "Music",
  "Model",
  "Archive",
];

export const MIN_POOL_FILE_SIZE_MB = 10;
export const MAX_POOL_FILE_SIZE_MB = 5000;
export const MIN_PLEDGE_CENTS = 100;
export const MIN_POOL_TARGET_CENTS = 500;
export const POOL_CHUNK_BYTES = 800;
export const POOL_SOL_PER_MB = 0.0022;
export const POOL_USD_CENTS_PER_MB = 38;
export const DEFAULT_DEADLINE_HOURS = 72;
export const MIN_DEADLINE_HOURS = 1;
export const MAX_DEADLINE_HOURS = 720;
export const PATRON_CURVE_START_MULTIPLIER = 1.5;
export const PATRON_CURVE_END_MULTIPLIER = 1.0;

export interface PoolCreditsLedger {
  debitExtraCredits(
    userId: string,
    amountCents: number,
  ): { ok: true; usage: unknown } | { ok: false; statusCode: number; error: string };
  creditExtraCredits(userId: string, amountCents: number, reason: string): unknown;
}

export interface PoolStewardSigner {
  signInscription(params: {
    userId: string;
    poolId: string;
    sha256: string;
    sizeBytes: number;
    title: string;
  }): Promise<{ txSignature: string; chunkCount: number }>;
}

interface StoredPoolRecord {
  id: string;
  title: string;
  description: string;
  category: PoolCategory;
  creatorUserId: string;
  creatorHandle: string;
  creatorName: string;
  fileSizeMb: number;
  sizeBytes: number;
  estimatedChunks: number;
  estimatedSol: number;
  contentSha256: string;
  targetCents: number;
  raisedCents: number;
  totalPatronShares: number;
  deadlineAt: string;
  createdAt: string;
  status: PoolStatus;
  inscribedAt?: string;
  inscriptionTxSignature?: string;
  escrowPdaAddress: string;
  pledges: CrowdfundPledge[];
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value >= 1 ? 1 : value;
}

function roundMultiplier(value: number): number {
  return Number(value.toFixed(4));
}

export function quoteLargeFileInscription(fileSizeMb: number): LargeFileInscriptionQuote {
  const safeInput = Number.isFinite(fileSizeMb) ? fileSizeMb : MIN_POOL_FILE_SIZE_MB;
  const clamped = Math.min(MAX_POOL_FILE_SIZE_MB, Math.max(MIN_POOL_FILE_SIZE_MB, safeInput));
  const normalizedMb = Number(clamped.toFixed(2));
  const sizeBytes = Math.round(normalizedMb * 1024 * 1024);
  const chunkCount = Math.ceil(sizeBytes / POOL_CHUNK_BYTES);
  const estimatedSol = Number((normalizedMb * POOL_SOL_PER_MB).toFixed(4));
  const rawCents = Math.round(normalizedMb * POOL_USD_CENTS_PER_MB);
  const targetCents = Math.max(MIN_POOL_TARGET_CENTS, Math.round(rawCents / 100) * 100);

  return { fileSizeMb: normalizedMb, sizeBytes, chunkCount, estimatedSol, targetCents };
}

export function computeCurrentCurveMultiplier(
  raisedCents: number,
  targetCents: number,
): number {
  if (!Number.isFinite(targetCents) || targetCents <= 0) {
    return PATRON_CURVE_END_MULTIPLIER;
  }
  const p = clamp01(raisedCents / targetCents);
  return roundMultiplier(
    PATRON_CURVE_START_MULTIPLIER -
      (PATRON_CURVE_START_MULTIPLIER - PATRON_CURVE_END_MULTIPLIER) * p,
  );
}

export function computePatronCurveShares(
  raisedBeforeCents: number,
  pledgeCents: number,
  targetCents: number,
): PatronCurveQuote {
  if (
    !Number.isFinite(pledgeCents) ||
    pledgeCents <= 0 ||
    !Number.isFinite(targetCents) ||
    targetCents <= 0
  ) {
    return {
      patronShares: 0,
      avgMultiplier: PATRON_CURVE_END_MULTIPLIER,
      startMultiplier: PATRON_CURVE_END_MULTIPLIER,
      endMultiplier: PATRON_CURVE_END_MULTIPLIER,
    };
  }

  const safeRaisedBefore = Math.max(0, Number.isFinite(raisedBeforeCents) ? raisedBeforeCents : 0);
  const p0 = clamp01(safeRaisedBefore / targetCents);
  const p1 = clamp01((safeRaisedBefore + pledgeCents) / targetCents);
  const startMultiplier = PATRON_CURVE_START_MULTIPLIER - 0.5 * p0;
  const endMultiplier = PATRON_CURVE_START_MULTIPLIER - 0.5 * p1;
  const avgMultiplier = PATRON_CURVE_START_MULTIPLIER - 0.5 * ((p0 + p1) / 2);

  return {
    patronShares: Math.round(pledgeCents * avgMultiplier),
    avgMultiplier: roundMultiplier(avgMultiplier),
    startMultiplier: roundMultiplier(startMultiplier),
    endMultiplier: roundMultiplier(endMultiplier),
  };
}

export function deriveEscrowPdaAddress(poolId: string): string {
  const digest = crypto
    .createHash("sha256")
    .update(`iq-crowdfund-escrow-pda:v1:${poolId}`, "utf8")
    .digest();
  return encodeBase58(new Uint8Array(digest));
}

function getCountedPledgeStatus(poolStatus: PoolStatus): PledgeStatus {
  return poolStatus === "inscribed" ? "inscribed" : "active";
}

function recomputePoolMetrics(pool: StoredPoolRecord) {
  const countedStatus = getCountedPledgeStatus(pool.status);
  const byUser = new Map<
    string,
    {
      userId: string;
      handle: string;
      displayName: string;
      amountCents: number;
      patronShares: number;
      firstPledgedMs: number;
      patronRank: number;
    }
  >();

  let raisedCents = 0;
  let totalPatronShares = 0;

  for (const pledge of pool.pledges) {
    if (pledge.status !== countedStatus) {
      pledge.patronRank = 0;
      continue;
    }
    raisedCents += pledge.amountCents;
    totalPatronShares += pledge.patronShares;
    const createdMs = Date.parse(pledge.createdAt) || 0;
    const existing = byUser.get(pledge.userId);
    if (existing) {
      existing.amountCents += pledge.amountCents;
      existing.patronShares += pledge.patronShares;
      existing.handle = pledge.handle;
      existing.displayName = pledge.displayName;
      if (createdMs < existing.firstPledgedMs) existing.firstPledgedMs = createdMs;
    } else {
      byUser.set(pledge.userId, {
        userId: pledge.userId,
        handle: pledge.handle,
        displayName: pledge.displayName,
        amountCents: pledge.amountCents,
        patronShares: pledge.patronShares,
        firstPledgedMs: createdMs,
        patronRank: 0,
      });
    }
  }

  const ranked = Array.from(byUser.values()).sort((a, b) => {
    if (b.patronShares !== a.patronShares) return b.patronShares - a.patronShares;
    if (b.amountCents !== a.amountCents) return b.amountCents - a.amountCents;
    if (a.firstPledgedMs !== b.firstPledgedMs) return a.firstPledgedMs - b.firstPledgedMs;
    return a.handle.localeCompare(b.handle);
  });

  const rankByUserId = new Map<string, number>();
  for (let i = 0; i < ranked.length; i += 1) {
    ranked[i].patronRank = i + 1;
    rankByUserId.set(ranked[i].userId, i + 1);
  }

  for (const pledge of pool.pledges) {
    if (pledge.status === countedStatus) {
      pledge.patronRank = rankByUserId.get(pledge.userId) ?? 0;
    }
  }

  pool.raisedCents = raisedCents;
  pool.totalPatronShares = totalPatronShares;
  return ranked;
}

export class CrowdfundPoolService {
  private readonly ledger: PoolCreditsLedger;
  private readonly signer: PoolStewardSigner;
  private readonly dataFilePath: string | null;
  private readonly poolsById = new Map<string, StoredPoolRecord>();

  constructor(
    ledger: PoolCreditsLedger,
    options: { dataDir?: string; signer: PoolStewardSigner },
  ) {
    this.ledger = ledger;
    this.signer = options.signer;
    this.dataFilePath = options.dataDir ? path.join(options.dataDir, "pools.json") : null;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const parsed = readJsonFile<{ version?: number; pools?: StoredPoolRecord[] }>(
      this.dataFilePath,
    );
    if (!parsed || !Array.isArray(parsed.pools)) return;
    this.poolsById.clear();
    for (const pool of parsed.pools) {
      if (!pool || typeof pool.id !== "string" || !Array.isArray(pool.pledges)) continue;
      const record: StoredPoolRecord = {
        ...pool,
        pledges: pool.pledges.map((p) => ({ ...p })),
      };
      recomputePoolMetrics(record);
      this.poolsById.set(record.id, record);
    }
  }

  private persistToDisk(): void {
    writeJsonFileAtomic(this.dataFilePath, {
      version: 1,
      pools: Array.from(this.poolsById.values()),
    });
  }

  private projectPool(pool: StoredPoolRecord, viewerUserId?: string | null): CrowdfundPool {
    const ranked = recomputePoolMetrics(pool);
    const countedStatus = getCountedPledgeStatus(pool.status);
    const viewerKey =
      typeof viewerUserId === "string" && viewerUserId.trim().length > 0
        ? viewerUserId.trim()
        : null;

    let myPledgeCents = 0;
    let myPatronShares = 0;
    let myPatronRank: number | null = null;
    let viewerHasActivePledge = false;

    if (viewerKey) {
      for (const pledge of pool.pledges) {
        if (pledge.userId !== viewerKey) continue;
        if (pledge.status === "active") viewerHasActivePledge = true;
        if (pledge.status === countedStatus) {
          myPledgeCents += pledge.amountCents;
          myPatronShares += pledge.patronShares;
        }
      }
      const viewerRanked = ranked.find((r) => r.userId === viewerKey);
      myPatronRank = viewerRanked ? viewerRanked.patronRank : null;
    }

    const progressPercent =
      pool.targetCents <= 0
        ? 0
        : pool.raisedCents >= pool.targetCents
          ? 100
          : Math.min(99, Math.round((pool.raisedCents / pool.targetCents) * 100));

    const currentMultiplier =
      pool.status === "inscribed"
        ? PATRON_CURVE_END_MULTIPLIER
        : computeCurrentCurveMultiplier(pool.raisedCents, pool.targetCents);

    const topPatrons: PoolTopPatron[] = ranked.slice(0, 5).map((entry) => ({
      handle: entry.handle,
      displayName: entry.displayName,
      amountCents: entry.amountCents,
      patronShares: entry.patronShares,
      patronRank: entry.patronRank,
    }));

    return {
      id: pool.id,
      title: pool.title,
      description: pool.description,
      category: pool.category,
      creatorHandle: pool.creatorHandle,
      creatorName: pool.creatorName,
      fileSizeMb: pool.fileSizeMb,
      sizeBytes: pool.sizeBytes,
      estimatedChunks: pool.estimatedChunks,
      estimatedSol: pool.estimatedSol,
      contentSha256: pool.contentSha256,
      targetCents: pool.targetCents,
      raisedCents: pool.raisedCents,
      progressPercent,
      backersCount: ranked.length,
      totalPatronShares: pool.totalPatronShares,
      currentMultiplier,
      deadlineAt: pool.deadlineAt,
      createdAt: pool.createdAt,
      status: pool.status,
      ...(pool.inscribedAt ? { inscribedAt: pool.inscribedAt } : {}),
      ...(pool.inscriptionTxSignature
        ? { inscriptionTxSignature: pool.inscriptionTxSignature }
        : {}),
      escrowPdaAddress: pool.escrowPdaAddress,
      myPledgeCents,
      myPatronShares,
      myPatronRank,
      canWithdraw: pool.status === "funding" && viewerHasActivePledge,
      canClaimRefund: pool.status === "expired" && viewerHasActivePledge,
      topPatrons,
    };
  }

  public refreshExpiredPools(nowMs: number = Date.now()): number {
    let expiredCount = 0;
    for (const pool of this.poolsById.values()) {
      if (pool.status !== "funding") continue;
      const deadlineMs = Date.parse(pool.deadlineAt);
      if (Number.isFinite(deadlineMs) && nowMs >= deadlineMs && pool.raisedCents < pool.targetCents) {
        pool.status = "expired";
        expiredCount += 1;
      }
    }
    if (expiredCount > 0) this.persistToDisk();
    return expiredCount;
  }

  public listPools(viewerUserId?: string | null, nowMs: number = Date.now()): CrowdfundPool[] {
    this.refreshExpiredPools(nowMs);
    const statusOrder: Record<PoolStatus, number> = { funding: 0, inscribed: 1, expired: 2 };
    return Array.from(this.poolsById.values())
      .sort((a, b) => {
        if (statusOrder[a.status] !== statusOrder[b.status]) {
          return statusOrder[a.status] - statusOrder[b.status];
        }
        return Date.parse(b.createdAt) - Date.parse(a.createdAt);
      })
      .map((pool) => this.projectPool(pool, viewerUserId));
  }

  public getPool(
    poolId: string,
    viewerUserId?: string | null,
    nowMs: number = Date.now(),
  ): CrowdfundPool | null {
    this.refreshExpiredPools(nowMs);
    const pool = this.poolsById.get(poolId);
    return pool ? this.projectPool(pool, viewerUserId) : null;
  }

  public getPoolPledges(poolId: string, nowMs: number = Date.now()): CrowdfundPledge[] {
    this.refreshExpiredPools(nowMs);
    const pool = this.poolsById.get(poolId);
    if (!pool) return [];
    recomputePoolMetrics(pool);
    return pool.pledges.map((pledge) => ({ ...pledge }));
  }

  public createPool(
    creator: { userId: string; handle: string; displayName: string },
    input: CreatePoolInput,
    nowMs: number = Date.now(),
  ):
    | { ok: true; pool: CrowdfundPool; quote: LargeFileInscriptionQuote }
    | { ok: false; statusCode: number; error: string } {
    this.refreshExpiredPools(nowMs);

    const creatorUserId = typeof creator.userId === "string" ? creator.userId.trim() : "";
    if (!creatorUserId) {
      return { ok: false, statusCode: 400, error: "Valid creator userId is required." };
    }

    const title = typeof input.title === "string" ? stripDashes(input.title) : "";
    if (title.length < 3 || title.length > 120) {
      return {
        ok: false,
        statusCode: 400,
        error: "Pool title must be between 3 and 120 characters.",
      };
    }

    const description =
      typeof input.description === "string" ? stripDashes(input.description) : "";
    if (description.length < 10 || description.length > 600) {
      return {
        ok: false,
        statusCode: 400,
        error: "Pool description must be between 10 and 600 characters.",
      };
    }

    let category: PoolCategory = "Archive";
    if (input.category !== undefined && input.category !== "") {
      if (!VALID_POOL_CATEGORIES.includes(input.category as PoolCategory)) {
        return {
          ok: false,
          statusCode: 400,
          error: "Invalid category (expected Video, Music, Model, or Archive).",
        };
      }
      category = input.category as PoolCategory;
    }

    if (
      typeof input.fileSizeMb !== "number" ||
      !Number.isFinite(input.fileSizeMb) ||
      input.fileSizeMb < MIN_POOL_FILE_SIZE_MB ||
      input.fileSizeMb > MAX_POOL_FILE_SIZE_MB
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: "File size must be between 10 MB and 5,000 MB.",
      };
    }

    const deadlineHours = input.deadlineHours ?? DEFAULT_DEADLINE_HOURS;
    if (
      typeof deadlineHours !== "number" ||
      !Number.isFinite(deadlineHours) ||
      deadlineHours < MIN_DEADLINE_HOURS ||
      deadlineHours > MAX_DEADLINE_HOURS
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: "Deadline must be between 1 and 720 hours.",
      };
    }

    let contentSha256: string;
    if (typeof input.contentSha256 === "string" && input.contentSha256.trim().length > 0) {
      const cleanedHash = input.contentSha256.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(cleanedHash)) {
        return {
          ok: false,
          statusCode: 400,
          error: "Invalid contentSha256 (expected 64-character hex SHA-256).",
        };
      }
      contentSha256 = cleanedHash;
    } else {
      contentSha256 = sha256Hex(
        `${creatorUserId}:${title}:${input.fileSizeMb}:${nowMs}:${crypto.randomBytes(8).toString("hex")}`,
      );
    }

    const quote = quoteLargeFileInscription(input.fileSizeMb);
    const id = `pool_${crypto.randomBytes(8).toString("hex")}`;
    const creatorHandle = normalizeHandle(creator.handle) || "@member";
    const creatorName = stripDashes(creator.displayName) || creatorHandle;
    const createdAt = new Date(nowMs).toISOString();
    const deadlineAt = new Date(nowMs + deadlineHours * 3600 * 1000).toISOString();

    const record: StoredPoolRecord = {
      id,
      title,
      description,
      category,
      creatorUserId,
      creatorHandle,
      creatorName,
      fileSizeMb: quote.fileSizeMb,
      sizeBytes: quote.sizeBytes,
      estimatedChunks: quote.chunkCount,
      estimatedSol: quote.estimatedSol,
      contentSha256,
      targetCents: quote.targetCents,
      raisedCents: 0,
      totalPatronShares: 0,
      deadlineAt,
      createdAt,
      status: "funding",
      escrowPdaAddress: deriveEscrowPdaAddress(id),
      pledges: [],
    };

    this.poolsById.set(id, record);
    this.persistToDisk();

    return { ok: true, pool: this.projectPool(record, creatorUserId), quote };
  }

  public async pledgeToPool(
    user: { userId: string; handle: string; displayName: string },
    poolId: string,
    amountCents: number,
    nowMs: number = Date.now(),
  ): Promise<
    | {
        ok: true;
        pool: CrowdfundPool;
        pledge: CrowdfundPledge;
        chargedCents: number;
        requestedCents: number;
        cappedToRemaining: boolean;
        graduated: boolean;
        usage: unknown;
      }
    | { ok: false; statusCode: number; error: string }
  > {
    this.refreshExpiredPools(nowMs);

    const userId = typeof user.userId === "string" ? user.userId.trim() : "";
    if (!userId) {
      return { ok: false, statusCode: 400, error: "Valid userId is required to pledge." };
    }

    const pool = this.poolsById.get(poolId);
    if (!pool) {
      return { ok: false, statusCode: 404, error: "Pool not found." };
    }

    if (pool.status === "expired") {
      return {
        ok: false,
        statusCode: 400,
        error: "This pool expired and is in refund-only mode.",
      };
    }

    if (pool.status === "inscribed") {
      return {
        ok: false,
        statusCode: 400,
        error: "This pool is already 100% funded and permanently inscribed.",
      };
    }

    if (
      typeof amountCents !== "number" ||
      !Number.isFinite(amountCents) ||
      !Number.isInteger(amountCents) ||
      amountCents < MIN_PLEDGE_CENTS
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: "Minimum pledge is $1.00 (100 cents).",
      };
    }

    const remainingCents = pool.targetCents - pool.raisedCents;
    if (remainingCents <= 0) {
      return {
        ok: false,
        statusCode: 400,
        error: "This pool has already reached its funding target.",
      };
    }

    const actualCents = Math.min(amountCents, remainingCents);
    const cappedToRemaining = actualCents < amountCents;
    const curve = computePatronCurveShares(pool.raisedCents, actualCents, pool.targetCents);

    const debit = this.ledger.debitExtraCredits(userId, actualCents);
    if (!debit.ok) {
      return { ok: false, statusCode: debit.statusCode, error: debit.error };
    }

    const nowIso = new Date(nowMs).toISOString();
    const handle = normalizeHandle(user.handle) || "@member";
    const displayName = stripDashes(user.displayName) || handle;
    const pledge: CrowdfundPledge = {
      id: `plg_${crypto.randomBytes(8).toString("hex")}`,
      poolId: pool.id,
      userId,
      handle,
      displayName,
      amountCents: actualCents,
      patronShares: curve.patronShares,
      curveMultiplier: curve.avgMultiplier,
      patronRank: 0,
      status: "active",
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    pool.pledges.push(pledge);
    recomputePoolMetrics(pool);

    let graduated = false;
    if (pool.raisedCents >= pool.targetCents) {
      const activePledges = pool.pledges.filter((p) => p.status === "active");
      const previousSnapshots = new Map<string, { status: PledgeStatus; updatedAt: string }>(
        activePledges.map((p) => [p.id, { status: p.status, updatedAt: p.updatedAt }]),
      );
      pool.status = "inscribed";
      for (const activePledge of activePledges) {
        activePledge.status = "inscribed";
        activePledge.updatedAt = nowIso;
      }

      try {
        const receipt = await this.signer.signInscription({
          userId,
          poolId: pool.id,
          sha256: pool.contentSha256,
          sizeBytes: pool.sizeBytes,
          title: pool.title,
        });

        pool.inscribedAt = nowIso;
        pool.inscriptionTxSignature = receipt.txSignature;
        if (Number.isInteger(receipt.chunkCount) && receipt.chunkCount > 0) {
          pool.estimatedChunks = receipt.chunkCount;
        }
        recomputePoolMetrics(pool);
        graduated = true;
      } catch (err) {
        pool.status = "funding";
        pool.inscribedAt = undefined;
        pool.inscriptionTxSignature = undefined;
        pool.pledges = pool.pledges.filter((p) => p.id !== pledge.id);
        for (const p of pool.pledges) {
          const prev = previousSnapshots.get(p.id);
          if (prev) {
            p.status = prev.status;
            p.updatedAt = prev.updatedAt;
          }
        }
        recomputePoolMetrics(pool);
        this.persistToDisk();
        this.ledger.creditExtraCredits(
          userId,
          actualCents,
          `crowdfund-inscription-rollback:${pool.id}`,
        );
        const statusCode =
          err instanceof Error && typeof (err as Error & { statusCode?: number }).statusCode === "number"
            ? (err as Error & { statusCode?: number }).statusCode!
            : 500;
        return {
          ok: false,
          statusCode,
          error:
            err instanceof Error
              ? `Inscription signing failed: ${err.message}`
              : "Inscription signing failed.",
        };
      }
    }

    this.persistToDisk();

    return {
      ok: true,
      pool: this.projectPool(pool, userId),
      pledge: { ...pledge },
      chargedCents: actualCents,
      requestedCents: amountCents,
      cappedToRemaining,
      graduated,
      usage: debit.usage,
    };
  }

  public withdrawPledge(
    user: { userId: string },
    poolId: string,
    nowMs: number = Date.now(),
  ):
    | {
        ok: true;
        pool: CrowdfundPool;
        refundedCents: number;
        withdrawnPledgeIds: string[];
        usage: unknown;
      }
    | { ok: false; statusCode: number; error: string } {
    this.refreshExpiredPools(nowMs);

    const userId = typeof user.userId === "string" ? user.userId.trim() : "";
    if (!userId) return { ok: false, statusCode: 400, error: "Valid userId is required." };

    const pool = this.poolsById.get(poolId);
    if (!pool) return { ok: false, statusCode: 404, error: "Pool not found." };
    if (pool.status === "inscribed") {
      return {
        ok: false,
        statusCode: 400,
        error: "This pool is already permanently inscribed and pledges cannot be withdrawn.",
      };
    }
    if (pool.status === "expired") {
      return {
        ok: false,
        statusCode: 400,
        error: "This pool expired. Claim your 100% expired pool refund instead.",
      };
    }

    const activePledges = pool.pledges.filter(
      (p) => p.userId === userId && p.status === "active",
    );
    const refundCents = activePledges.reduce((sum, p) => sum + p.amountCents, 0);
    if (activePledges.length === 0 || refundCents <= 0) {
      return { ok: false, statusCode: 400, error: "No active pledge found to withdraw." };
    }

    const nowIso = new Date(nowMs).toISOString();
    const withdrawnPledgeIds: string[] = [];
    for (const pledge of activePledges) {
      pledge.status = "withdrawn";
      pledge.patronRank = 0;
      pledge.updatedAt = nowIso;
      withdrawnPledgeIds.push(pledge.id);
    }

    recomputePoolMetrics(pool);
    this.persistToDisk();

    const usage = this.ledger.creditExtraCredits(
      userId,
      refundCents,
      `crowdfund-withdraw:${pool.id}`,
    );

    return {
      ok: true,
      pool: this.projectPool(pool, userId),
      refundedCents: refundCents,
      withdrawnPledgeIds,
      usage,
    };
  }

  public claimExpiredRefund(
    user: { userId: string },
    poolId: string,
    nowMs: number = Date.now(),
  ):
    | {
        ok: true;
        pool: CrowdfundPool;
        refundedCents: number;
        refundedPledgeIds: string[];
        usage: unknown;
      }
    | { ok: false; statusCode: number; error: string } {
    this.refreshExpiredPools(nowMs);

    const userId = typeof user.userId === "string" ? user.userId.trim() : "";
    if (!userId) return { ok: false, statusCode: 400, error: "Valid userId is required." };

    const pool = this.poolsById.get(poolId);
    if (!pool) return { ok: false, statusCode: 404, error: "Pool not found." };
    if (pool.status === "inscribed") {
      return {
        ok: false,
        statusCode: 400,
        error: "This pool was permanently inscribed and is not eligible for expiry refunds.",
      };
    }
    if (pool.status !== "expired") {
      return {
        ok: false,
        statusCode: 400,
        error: "This pool has not expired yet. Withdraw your pledge while funding is open.",
      };
    }

    const refundablePledges = pool.pledges.filter(
      (p) => p.userId === userId && p.status === "active",
    );
    const refundCents = refundablePledges.reduce((sum, p) => sum + p.amountCents, 0);
    if (refundablePledges.length === 0 || refundCents <= 0) {
      return { ok: false, statusCode: 400, error: "No refundable pledge found." };
    }

    const nowIso = new Date(nowMs).toISOString();
    const refundedPledgeIds: string[] = [];
    for (const pledge of refundablePledges) {
      pledge.status = "refunded";
      pledge.patronRank = 0;
      pledge.updatedAt = nowIso;
      refundedPledgeIds.push(pledge.id);
    }

    recomputePoolMetrics(pool);
    this.persistToDisk();

    const usage = this.ledger.creditExtraCredits(
      userId,
      refundCents,
      `crowdfund-expired-refund:${pool.id}`,
    );

    return {
      ok: true,
      pool: this.projectPool(pool, userId),
      refundedCents: refundCents,
      refundedPledgeIds,
      usage,
    };
  }
}
