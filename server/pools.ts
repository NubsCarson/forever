import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { encodeBase58 } from "./base58.js";

/**
 * Crowdfund-to-Inscribe Refundable Escrow & Early-Backer Patron Curve Engine.
 *
 * Core invariants (zero fronted costs, 100% refundable escrow until graduation):
 * - Every pledge debits prepaid Extra Usage credits fail-closed (402 if insufficient).
 * - Early backers earn linearly decaying Patron Shares from 1.50x at 0% funded down to
 *   1.00x at 100% funded using exact trapezoidal area integration (split-invariant).
 * - Regardless of Patron Shares multiplier, withdrawal before graduation and refund after
 *   deadline expiry ALWAYS return 100% of face-value amountCents.
 * - Lazy Solana Clock-style expiry runs on every read and write: once nowMs >= deadlineAt
 *   and raisedCents < targetCents, status flips to "expired" (refund-only mode).
 * - Reaching 100% locks funds, transitions status to "inscribed", and produces a verified
 *   or deterministic simulated IQ Code-In inscription signature.
 */

export type PoolCategory = "Video" | "Music" | "Model" | "Archive";
export type PoolStatus = "funding" | "inscribed" | "expired";
export type PledgeStatus = "active" | "withdrawn" | "refunded" | "inscribed";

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
    reason: string,
  ): { ok: true; usage: unknown } | { ok: false; statusCode: number; error: string };
  creditExtraCredits(userId: string, amountCents: number, reason: string): unknown;
}

export interface PoolStewardSigner {
  signInscription?(params: {
    poolId: string;
    sha256: string;
    sizeBytes: number;
    title: string;
  }): Promise<{ txSignature: string; chunkCount: number }>;
}

export interface LargeFileInscriptionQuote {
  fileSizeMb: number;
  sizeBytes: number;
  chunkCount: number;
  estimatedSol: number;
  targetCents: number;
}

export interface PatronCurveQuote {
  patronShares: number;
  avgMultiplier: number;
  startMultiplier: number;
  endMultiplier: number;
}

export interface CrowdfundPledge {
  id: string;
  poolId: string;
  userId: string;
  handle: string;
  displayName: string;
  amountCents: number;
  patronShares: number;
  curveMultiplier: number;
  patronRank: number;
  status: PledgeStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PoolTopPatron {
  handle: string;
  displayName: string;
  avatarUrl?: string;
  amountCents: number;
  patronShares: number;
  patronRank: number;
}

export interface CrowdfundPool {
  id: string;
  title: string;
  description: string;
  category: PoolCategory;
  creatorHandle: string;
  creatorName: string;
  creatorAvatarUrl?: string;
  fileSizeMb: number;
  sizeBytes: number;
  estimatedChunks: number;
  estimatedSol: number;
  contentSha256: string;
  targetCents: number;
  raisedCents: number;
  progressPercent: number;
  backersCount: number;
  totalPatronShares: number;
  currentMultiplier: number;
  deadlineAt: string;
  createdAt: string;
  status: PoolStatus;
  inscribedAt?: string;
  inscriptionTxSignature?: string;
  escrowPdaAddress: string;
  myPledgeCents: number;
  myPatronShares: number;
  myPatronRank: number | null;
  canWithdraw: boolean;
  canClaimRefund: boolean;
  topPatrons: PoolTopPatron[];
}

export interface PoolActor {
  userId: string;
  handle: string;
  displayName: string;
}

export interface CreatePoolInput {
  title: string;
  description: string;
  category?: string;
  fileSizeMb: number;
  deadlineHours?: number;
  contentSha256?: string;
}

export interface CrowdfundPoolServiceOptions {
  dataDir?: string;
  signer?: PoolStewardSigner;
  nowMs?: number;
}

export type CreatePoolResult =
  | { ok: true; pool: CrowdfundPool; quote: LargeFileInscriptionQuote }
  | { ok: false; statusCode: number; error: string };

export type PledgeToPoolResult =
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
  | { ok: false; statusCode: number; error: string };

export type WithdrawPledgeResult =
  | {
      ok: true;
      pool: CrowdfundPool;
      refundedCents: number;
      withdrawnPledgeIds: string[];
      usage: unknown;
    }
  | { ok: false; statusCode: number; error: string };

export type ClaimExpiredRefundResult =
  | {
      ok: true;
      pool: CrowdfundPool;
      refundedCents: number;
      refundedPledgeIds: string[];
      usage: unknown;
    }
  | { ok: false; statusCode: number; error: string };

export type SimulateExpireResult =
  | { ok: true; pool: CrowdfundPool }
  | { ok: false; statusCode: number; error: string };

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

interface PersistedPoolsFile {
  version: number;
  pools: StoredPoolRecord[];
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function sanitizeText(raw: string): string {
  return raw.replace(/[\u2013\u2014]/g, "-").trim();
}

function formatHandle(raw: string): string {
  const cleaned = raw.trim().replace(/^@+/, "").toLowerCase();
  return cleaned ? `@${cleaned}` : "@member";
}

function roundMultiplier(value: number): number {
  return Number(value.toFixed(4));
}

/**
 * Estimates IQ Code-In chunk count, SOL rent, and transparent USD target (rounded to
 * whole dollars, $5 minimum) for a large file between 10 MB and 5,000 MB.
 */
export function quoteLargeFileInscription(fileSizeMb: number): LargeFileInscriptionQuote {
  const safeInput = Number.isFinite(fileSizeMb) ? fileSizeMb : MIN_POOL_FILE_SIZE_MB;
  const clamped = Math.min(MAX_POOL_FILE_SIZE_MB, Math.max(MIN_POOL_FILE_SIZE_MB, safeInput));
  const normalizedMb = Number(clamped.toFixed(2));
  const sizeBytes = Math.round(normalizedMb * 1024 * 1024);
  const chunkCount = Math.ceil(sizeBytes / POOL_CHUNK_BYTES);
  const estimatedSol = Number((normalizedMb * POOL_SOL_PER_MB).toFixed(4));
  const rawCents = Math.round(normalizedMb * POOL_USD_CENTS_PER_MB);
  const targetCents = Math.max(MIN_POOL_TARGET_CENTS, Math.round(rawCents / 100) * 100);

  return {
    fileSizeMb: normalizedMb,
    sizeBytes,
    chunkCount,
    estimatedSol,
    targetCents,
  };
}

/**
 * Computes the instantaneous Early-Backer Patron Curve multiplier at a funding level:
 * m(p) = 1.5 - 0.5 * clamp(p, 0, 1), sloping linearly from 1.50x (0%) to 1.00x (100%).
 */
export function computeCurrentCurveMultiplier(
  raisedCents: number,
  targetCents: number,
): number {
  if (!Number.isFinite(targetCents) || targetCents <= 0) {
    return PATRON_CURVE_END_MULTIPLIER;
  }
  const p = clamp01(raisedCents / targetCents);
  const m =
    PATRON_CURVE_START_MULTIPLIER -
    (PATRON_CURVE_START_MULTIPLIER - PATRON_CURVE_END_MULTIPLIER) * p;
  return roundMultiplier(m);
}

/**
 * Integrates the exact trapezoidal area of the linear Patron Curve over [p0, p1]:
 *   p0 = clamp(raisedBeforeCents / targetCents, 0, 1)
 *   p1 = clamp((raisedBeforeCents + pledgeCents) / targetCents, 0, 1)
 *   avgMultiplier = 1.5 - 0.5 * ((p0 + p1) / 2)
 *   patronShares = Math.round(pledgeCents * avgMultiplier)
 *
 * Because this integrates the exact linear curve, splitting a pledge into smaller pieces
 * produces the same total Patron Shares as a single pledge of the combined size.
 */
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
  const patronShares = Math.round(pledgeCents * avgMultiplier);

  return {
    patronShares,
    avgMultiplier: roundMultiplier(avgMultiplier),
    startMultiplier: roundMultiplier(startMultiplier),
    endMultiplier: roundMultiplier(endMultiplier),
  };
}

/**
 * Derives a deterministic 32-byte Base58 Solana-style escrow PDA address for a pool.
 */
export function deriveEscrowPdaAddress(poolId: string): string {
  const digest = crypto
    .createHash("sha256")
    .update(`iq-crowdfund-escrow-pda:v1:${poolId}`, "utf8")
    .digest();
  return encodeBase58(new Uint8Array(digest));
}

/**
 * Derives a deterministic 64-byte Base58 simulated IQ Code-In transaction signature
 * and chunk count when no external PoolStewardSigner callback is configured.
 */
export function deriveSimulatedInscriptionReceipt(params: {
  poolId: string;
  sha256: string;
  sizeBytes: number;
  title: string;
}): { txSignature: string; chunkCount: number } {
  const firstHalf = crypto
    .createHash("sha256")
    .update(
      `iq-codein-inscription:v1:a:${params.poolId}:${params.sha256}:${params.sizeBytes}`,
      "utf8",
    )
    .digest();
  const secondHalf = crypto
    .createHash("sha256")
    .update(
      `iq-codein-inscription:v1:b:${params.poolId}:${params.sha256}:${params.title}`,
      "utf8",
    )
    .digest();
  const sigBytes = new Uint8Array(64);
  sigBytes.set(firstHalf, 0);
  sigBytes.set(secondHalf, 32);

  return {
    txSignature: encodeBase58(sigBytes),
    chunkCount: Math.max(1, Math.ceil(Math.max(1, params.sizeBytes) / POOL_CHUNK_BYTES)),
  };
}

interface RankedPatronAggregate {
  userId: string;
  handle: string;
  displayName: string;
  amountCents: number;
  patronShares: number;
  firstPledgedMs: number;
  patronRank: number;
}

function getCountedPledgeStatus(poolStatus: PoolStatus): PledgeStatus {
  return poolStatus === "inscribed" ? "inscribed" : "active";
}

function recomputePoolMetrics(pool: StoredPoolRecord): RankedPatronAggregate[] {
  const countedStatus = getCountedPledgeStatus(pool.status);
  const byUser = new Map<string, RankedPatronAggregate>();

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
      if (createdMs < existing.firstPledgedMs) {
        existing.firstPledgedMs = createdMs;
      }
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

function buildSeededPool(params: {
  id: string;
  title: string;
  description: string;
  category: PoolCategory;
  creatorUserId: string;
  creatorHandle: string;
  creatorName: string;
  fileSizeMb: number;
  targetCentsOverride?: number;
  createdOffsetHoursAgo: number;
  deadlineDaysFromNow: number;
  seedPledges: Array<{
    id: string;
    userId: string;
    handle: string;
    displayName: string;
    amountCents: number;
    offsetMinutesAfterCreate: number;
  }>;
  nowMs: number;
}): StoredPoolRecord {
  const quote = quoteLargeFileInscription(params.fileSizeMb);
  const targetCents = params.targetCentsOverride ?? quote.targetCents;
  const createdMs = params.nowMs - params.createdOffsetHoursAgo * 3600 * 1000;
  const deadlineMs = params.nowMs + params.deadlineDaysFromNow * 24 * 3600 * 1000;
  const contentSha256 = crypto
    .createHash("sha256")
    .update(`iq-pool-seed:v1:${params.id}:${params.title}:${quote.sizeBytes}`, "utf8")
    .digest("hex");

  const pledges: CrowdfundPledge[] = [];
  let raisedSoFar = 0;

  for (const seed of params.seedPledges) {
    const curve = computePatronCurveShares(raisedSoFar, seed.amountCents, targetCents);
    const pledgeIso = new Date(createdMs + seed.offsetMinutesAfterCreate * 60 * 1000).toISOString();
    pledges.push({
      id: seed.id,
      poolId: params.id,
      userId: seed.userId,
      handle: seed.handle,
      displayName: seed.displayName,
      amountCents: seed.amountCents,
      patronShares: curve.patronShares,
      curveMultiplier: curve.avgMultiplier,
      patronRank: 0,
      status: "active",
      createdAt: pledgeIso,
      updatedAt: pledgeIso,
    });
    raisedSoFar += seed.amountCents;
  }

  const record: StoredPoolRecord = {
    id: params.id,
    title: params.title,
    description: params.description,
    category: params.category,
    creatorUserId: params.creatorUserId,
    creatorHandle: params.creatorHandle,
    creatorName: params.creatorName,
    fileSizeMb: quote.fileSizeMb,
    sizeBytes: quote.sizeBytes,
    estimatedChunks: quote.chunkCount,
    estimatedSol: quote.estimatedSol,
    contentSha256,
    targetCents,
    raisedCents: 0,
    totalPatronShares: 0,
    deadlineAt: new Date(deadlineMs).toISOString(),
    createdAt: new Date(createdMs).toISOString(),
    status: "funding",
    escrowPdaAddress: deriveEscrowPdaAddress(params.id),
    pledges,
  };

  recomputePoolMetrics(record);
  return record;
}

function createDefaultSeedPools(nowMs: number): StoredPoolRecord[] {
  return [
    buildSeededPool({
      id: "pool_festival_concert_1080p",
      title: "Full 1080p Live Festival Concert Cut",
      description:
        "Complete multi-camera 1080p festival set mastered with clean stereo audio, archived permanently for instant community playback.",
      category: "Video",
      creatorUserId: "user_seed_blockchan",
      creatorHandle: "@blockchan",
      creatorName: "BlockChan Archive",
      fileSizeMb: 180,
      targetCentsOverride: 6800,
      createdOffsetHoursAgo: 18,
      deadlineDaysFromNow: 4,
      seedPledges: [
        {
          id: "plg_seed_festival_1",
          userId: "user_seed_zo",
          handle: "@zo",
          displayName: "Zo",
          amountCents: 2000,
          offsetMinutesAfterCreate: 25,
        },
        {
          id: "plg_seed_festival_2",
          userId: "user_seed_mia",
          handle: "@mia",
          displayName: "Mia",
          amountCents: 1400,
          offsetMinutesAfterCreate: 90,
        },
        {
          id: "plg_seed_festival_3",
          userId: "user_seed_kai",
          handle: "@kai",
          displayName: "Kai",
          amountCents: 1000,
          offsetMinutesAfterCreate: 210,
        },
      ],
      nowMs,
    }),
    buildSeededPool({
      id: "pool_voice_studio_pack",
      title: "Open-Weight Voice Studio Pack (Lossless)",
      description:
        "Permissively licensed acoustic voice model weights and clean reference stems packaged for permanent offline studio use.",
      category: "Model",
      creatorUserId: "user_seed_zo",
      creatorHandle: "@zo",
      creatorName: "Zo",
      fileSizeMb: 320,
      targetCentsOverride: 12000,
      createdOffsetHoursAgo: 26,
      deadlineDaysFromNow: 6,
      seedPledges: [
        {
          id: "plg_seed_voice_1",
          userId: "user_seed_alex",
          handle: "@alex",
          displayName: "Alex",
          amountCents: 2000,
          offsetMinutesAfterCreate: 40,
        },
        {
          id: "plg_seed_voice_2",
          userId: "user_seed_kai",
          handle: "@kai",
          displayName: "Kai",
          amountCents: 1500,
          offsetMinutesAfterCreate: 165,
        },
      ],
      nowMs,
    }),
    buildSeededPool({
      id: "pool_ambient_film_score_flac",
      title: "90s Ambient Film Score Archive (FLAC)",
      description:
        "Restored 24-bit FLAC transfers of classic 90s ambient cinema cues with liner notes and track markers preserved intact.",
      category: "Music",
      creatorUserId: "user_seed_mia",
      creatorHandle: "@mia",
      creatorName: "Mia",
      fileSizeMb: 95,
      targetCentsOverride: 3600,
      createdOffsetHoursAgo: 34,
      deadlineDaysFromNow: 2,
      seedPledges: [
        {
          id: "plg_seed_ambient_1",
          userId: "user_seed_zo",
          handle: "@zo",
          displayName: "Zo",
          amountCents: 900,
          offsetMinutesAfterCreate: 30,
        },
        {
          id: "plg_seed_ambient_2",
          userId: "user_seed_alex",
          handle: "@alex",
          displayName: "Alex",
          amountCents: 600,
          offsetMinutesAfterCreate: 145,
        },
      ],
      nowMs,
    }),
  ];
}

export class CrowdfundPoolService {
  private readonly ledger: PoolCreditsLedger;
  private readonly signer?: PoolStewardSigner;
  private readonly dataFilePath: string | null;
  private readonly poolsById = new Map<string, StoredPoolRecord>();

  constructor(ledger: PoolCreditsLedger, options?: string | CrowdfundPoolServiceOptions) {
    this.ledger = ledger;
    const normalized: CrowdfundPoolServiceOptions =
      typeof options === "string" ? { dataDir: options } : (options ?? {});
    this.signer = normalized.signer;
    this.dataFilePath = normalized.dataDir ? path.join(normalized.dataDir, "pools.json") : null;

    const loaded = this.loadFromDisk();
    if (!loaded) {
      const seedNow = normalized.nowMs ?? Date.now();
      for (const seeded of createDefaultSeedPools(seedNow)) {
        this.poolsById.set(seeded.id, seeded);
      }
      this.persistToDisk();
    }
  }

  private loadFromDisk(): boolean {
    if (!this.dataFilePath || !fs.existsSync(this.dataFilePath)) {
      return false;
    }
    try {
      const raw = fs.readFileSync(this.dataFilePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedPoolsFile>;
      if (!Array.isArray(parsed.pools)) {
        return false;
      }
      this.poolsById.clear();
      for (const pool of parsed.pools) {
        if (!pool || typeof pool.id !== "string" || !Array.isArray(pool.pledges)) {
          continue;
        }
        const record: StoredPoolRecord = {
          ...pool,
          pledges: pool.pledges.map((p) => ({ ...p })),
        };
        recomputePoolMetrics(record);
        this.poolsById.set(record.id, record);
      }
      return true;
    } catch {
      return false;
    }
  }

  private persistToDisk(): void {
    if (!this.dataFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.dataFilePath), { recursive: true });
      const payload: PersistedPoolsFile = {
        version: 1,
        pools: Array.from(this.poolsById.values()),
      };
      const tmpPath = `${this.dataFilePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
      fs.renameSync(tmpPath, this.dataFilePath);
    } catch {
      // Ignore disk persistence failures in read-only environments
    }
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
        if (pledge.status === "active") {
          viewerHasActivePledge = true;
        }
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

  /**
   * Lazy Solana Clock-style expiry check: transitions any funding pool whose deadline
   * has passed without reaching targetCents into "expired" (refund-only) mode.
   */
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
    if (expiredCount > 0) {
      this.persistToDisk();
    }
    return expiredCount;
  }

  public listPools(viewerUserId?: string | null, nowMs: number = Date.now()): CrowdfundPool[] {
    this.refreshExpiredPools(nowMs);
    const statusOrder: Record<PoolStatus, number> = {
      funding: 0,
      inscribed: 1,
      expired: 2,
    };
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
    if (!pool) return null;
    return this.projectPool(pool, viewerUserId);
  }

  public getPoolPledges(poolId: string, nowMs: number = Date.now()): CrowdfundPledge[] {
    this.refreshExpiredPools(nowMs);
    const pool = this.poolsById.get(poolId);
    if (!pool) return [];
    recomputePoolMetrics(pool);
    return pool.pledges.map((pledge) => ({ ...pledge }));
  }

  public createPool(
    creator: PoolActor,
    input: CreatePoolInput,
    nowMs: number = Date.now(),
  ): CreatePoolResult {
    this.refreshExpiredPools(nowMs);

    const creatorUserId = typeof creator.userId === "string" ? creator.userId.trim() : "";
    if (!creatorUserId) {
      return { ok: false, statusCode: 400, error: "Valid creator userId is required." };
    }

    const title = typeof input.title === "string" ? sanitizeText(input.title) : "";
    if (title.length < 3 || title.length > 120) {
      return {
        ok: false,
        statusCode: 400,
        error: "Pool title must be between 3 and 120 characters.",
      };
    }

    const description =
      typeof input.description === "string" ? sanitizeText(input.description) : "";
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
      contentSha256 = crypto
        .createHash("sha256")
        .update(
          `${creatorUserId}:${title}:${input.fileSizeMb}:${nowMs}:${crypto.randomBytes(8).toString("hex")}`,
          "utf8",
        )
        .digest("hex");
    }

    const quote = quoteLargeFileInscription(input.fileSizeMb);
    const id = `pool_${crypto.randomBytes(8).toString("hex")}`;
    const creatorHandle = formatHandle(creator.handle);
    const creatorName = sanitizeText(creator.displayName) || creatorHandle;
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

    return {
      ok: true,
      pool: this.projectPool(record, creatorUserId),
      quote,
    };
  }

  public async pledgeToPool(
    user: PoolActor,
    poolId: string,
    amountCents: number,
    nowMs: number = Date.now(),
  ): Promise<PledgeToPoolResult> {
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

    // Fail-closed prepaid debit: zero fronted costs
    const debit = this.ledger.debitExtraCredits(
      userId,
      actualCents,
      `crowdfund-pledge:${pool.id}`,
    );
    if (!debit.ok) {
      return {
        ok: false,
        statusCode: debit.statusCode,
        error: debit.error,
      };
    }

    const nowIso = new Date(nowMs).toISOString();
    const handle = formatHandle(user.handle);
    const displayName = sanitizeText(user.displayName) || handle;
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
      // Lock pool immediately before any async inscription callback to prevent races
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
        const receipt = this.signer?.signInscription
          ? await this.signer.signInscription({
              poolId: pool.id,
              sha256: pool.contentSha256,
              sizeBytes: pool.sizeBytes,
              title: pool.title,
            })
          : deriveSimulatedInscriptionReceipt({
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
        // Roll back inscription state and refund the triggering pledge cleanly on signer failure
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
        return {
          ok: false,
          statusCode: 500,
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
  ): WithdrawPledgeResult {
    this.refreshExpiredPools(nowMs);

    const userId = typeof user.userId === "string" ? user.userId.trim() : "";
    if (!userId) {
      return { ok: false, statusCode: 400, error: "Valid userId is required." };
    }

    const pool = this.poolsById.get(poolId);
    if (!pool) {
      return { ok: false, statusCode: 404, error: "Pool not found." };
    }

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

    // Atomically mark withdrawn BEFORE crediting ledger to prevent double-withdraw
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
  ): ClaimExpiredRefundResult {
    this.refreshExpiredPools(nowMs);

    const userId = typeof user.userId === "string" ? user.userId.trim() : "";
    if (!userId) {
      return { ok: false, statusCode: 400, error: "Valid userId is required." };
    }

    const pool = this.poolsById.get(poolId);
    if (!pool) {
      return { ok: false, statusCode: 404, error: "Pool not found." };
    }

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

    // Atomically mark refunded BEFORE crediting ledger (idempotent against double-refund)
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

  /**
   * Local test / demo helper: shifts a funding pool's deadline 1 second into the past
   * and triggers lazy Clock expiry so 100% refund claiming can be verified immediately.
   */
  public simulateExpireForLocalTest(
    poolId: string,
    viewerUserId?: string | null,
    nowMs: number = Date.now(),
  ): SimulateExpireResult {
    this.refreshExpiredPools(nowMs);

    const pool = this.poolsById.get(poolId);
    if (!pool) {
      return { ok: false, statusCode: 404, error: "Pool not found." };
    }

    if (pool.status !== "funding") {
      return {
        ok: false,
        statusCode: 400,
        error:
          pool.status === "inscribed"
            ? "Cannot expire a pool that is already inscribed."
            : "This pool is already expired.",
      };
    }

    pool.deadlineAt = new Date(nowMs - 1000).toISOString();
    this.refreshExpiredPools(nowMs);

    return {
      ok: true,
      pool: this.projectPool(pool, viewerUserId),
    };
  }
}
