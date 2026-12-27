import crypto from "node:crypto";
import path from "node:path";
import type {
  HiddenPostRecord,
  ModerationReport,
  ReportReason,
  ReportTargetType,
} from "../shared/types.js";
import { normalizeHandle } from "./auth.js";
import { readJsonFile, stripDashes, writeJsonFileAtomic } from "./storage.js";

/**
 * Apple Guideline 1.2 Moderation Service:
 * - Authenticated post and user reporting persisted atomically to data/moderation.json.
 * - Per-user blocking with immediate filtering across feed, comments, watch, profiles, and chat.
 * - Fail-closed app-level admin post hiding (never mutates immutable on-chain IQ data).
 */

export const VALID_REPORT_TARGET_TYPES: readonly ReportTargetType[] = ["post", "user"];
export const VALID_REPORT_REASONS: readonly ReportReason[] = [
  "spam",
  "harassment",
  "illegal",
  "impersonation",
  "other",
];
export const MAX_REPORT_DETAILS_LENGTH = 500;
const MAX_TARGET_ID_LENGTH = 160;
const MAX_HIDE_REASON_LENGTH = 240;

export function verifyAdminToken(
  providedToken: string | null,
  configuredToken: string,
): { ok: true } | { ok: false; statusCode: 503 | 401; error: string } {
  const expected = configuredToken.trim();
  if (!expected) {
    return {
      ok: false,
      statusCode: 503,
      error: "Moderation admin endpoint is not configured on this server.",
    };
  }
  const actual = (providedToken ?? "").trim();
  if (!actual) {
    return { ok: false, statusCode: 401, error: "Admin authorization required." };
  }
  const expectedDigest = crypto.createHash("sha256").update(expected, "utf8").digest();
  const actualDigest = crypto.createHash("sha256").update(actual, "utf8").digest();
  if (!crypto.timingSafeEqual(actualDigest, expectedDigest)) {
    return { ok: false, statusCode: 401, error: "Invalid admin authorization token." };
  }
  return { ok: true };
}

export class ModerationService {
  private readonly dataFilePath: string | null;
  private reports: ModerationReport[] = [];
  private readonly blocksByBlocker = new Map<string, Set<string>>();
  private readonly hiddenPosts = new Map<string, HiddenPostRecord>();

  constructor(dataDir?: string) {
    this.dataFilePath = dataDir ? path.join(dataDir, "moderation.json") : null;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const parsed = readJsonFile<{
      reports?: ModerationReport[];
      blocksByBlocker?: Record<string, string[]>;
      hiddenPosts?: Record<string, HiddenPostRecord>;
    }>(this.dataFilePath);
    if (!parsed) return;

    if (Array.isArray(parsed.reports)) {
      this.reports = parsed.reports.filter(
        (r): r is ModerationReport =>
          Boolean(r) &&
          typeof r.id === "string" &&
          typeof r.reporterHandle === "string" &&
          VALID_REPORT_TARGET_TYPES.includes(r.targetType) &&
          typeof r.targetId === "string" &&
          VALID_REPORT_REASONS.includes(r.reason) &&
          typeof r.createdAt === "string",
      );
    }

    if (parsed.blocksByBlocker && typeof parsed.blocksByBlocker === "object") {
      for (const [blockerRaw, targets] of Object.entries(parsed.blocksByBlocker)) {
        const blocker = normalizeHandle(blockerRaw);
        if (!blocker || !Array.isArray(targets)) continue;
        const normalizedTargets = new Set<string>();
        for (const t of targets) {
          const norm = typeof t === "string" ? normalizeHandle(t) : null;
          if (norm && norm !== blocker) {
            normalizedTargets.add(norm);
          }
        }
        if (normalizedTargets.size > 0) {
          this.blocksByBlocker.set(blocker, normalizedTargets);
        }
      }
    }

    if (parsed.hiddenPosts && typeof parsed.hiddenPosts === "object") {
      for (const [postId, rec] of Object.entries(parsed.hiddenPosts)) {
        if (
          postId.trim().length > 0 &&
          rec &&
          typeof rec.postId === "string" &&
          typeof rec.hiddenAt === "string"
        ) {
          this.hiddenPosts.set(postId, rec);
        }
      }
    }
  }

  private persistToDisk(): void {
    writeJsonFileAtomic(this.dataFilePath, {
      reports: this.reports,
      blocksByBlocker: Object.fromEntries(
        Array.from(this.blocksByBlocker.entries()).map(([k, set]) => [k, Array.from(set).sort()]),
      ),
      hiddenPosts: Object.fromEntries(this.hiddenPosts.entries()),
    });
  }

  public createReport(
    reporterHandleRaw: string,
    input: {
      targetType?: unknown;
      targetId?: unknown;
      reason?: unknown;
      details?: unknown;
    },
  ): { ok: true; report: ModerationReport } | { ok: false; statusCode: number; error: string } {
    const reporterHandle = normalizeHandle(reporterHandleRaw);
    if (!reporterHandle) {
      return { ok: false, statusCode: 400, error: "Invalid reporter handle." };
    }

    if (
      typeof input.targetType !== "string" ||
      !VALID_REPORT_TARGET_TYPES.includes(input.targetType as ReportTargetType)
    ) {
      return { ok: false, statusCode: 400, error: "targetType must be 'post' or 'user'." };
    }
    const targetType = input.targetType as ReportTargetType;

    const rawTargetId = typeof input.targetId === "string" ? input.targetId.trim() : "";
    if (rawTargetId.length === 0 || rawTargetId.length > MAX_TARGET_ID_LENGTH) {
      return { ok: false, statusCode: 400, error: "A valid targetId is required." };
    }
    let targetId = rawTargetId;
    if (targetType === "user") {
      const normalizedTarget = normalizeHandle(rawTargetId);
      if (!normalizedTarget) {
        return { ok: false, statusCode: 400, error: "Invalid target user handle." };
      }
      targetId = normalizedTarget;
    }

    if (
      typeof input.reason !== "string" ||
      !VALID_REPORT_REASONS.includes(input.reason as ReportReason)
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: "reason must be one of: spam, harassment, illegal, impersonation, other.",
      };
    }
    const reason = input.reason as ReportReason;

    if (input.details !== undefined && input.details !== null && typeof input.details !== "string") {
      return { ok: false, statusCode: 400, error: "details must be a string." };
    }
    const details =
      typeof input.details === "string"
        ? stripDashes(input.details).slice(0, MAX_REPORT_DETAILS_LENGTH)
        : "";

    const report: ModerationReport = {
      id: `rpt_${crypto.randomBytes(8).toString("hex")}`,
      reporterHandle,
      targetType,
      targetId,
      reason,
      ...(details ? { details } : {}),
      createdAt: new Date().toISOString(),
    };

    this.reports.unshift(report);
    this.persistToDisk();
    return { ok: true, report };
  }

  public listReports(): ModerationReport[] {
    return [...this.reports];
  }

  public listHiddenPosts(): HiddenPostRecord[] {
    return Array.from(this.hiddenPosts.values());
  }

  public getBlockedHandles(blockerHandleRaw: string): string[] {
    const blocker = normalizeHandle(blockerHandleRaw);
    if (!blocker) return [];
    const set = this.blocksByBlocker.get(blocker);
    return set ? Array.from(set).sort() : [];
  }

  public isBlockedBy(
    viewerHandleRaw: string | null | undefined,
    targetHandleRaw: string | null | undefined,
  ): boolean {
    if (!viewerHandleRaw || !targetHandleRaw) return false;
    const viewer = normalizeHandle(viewerHandleRaw);
    const target = normalizeHandle(targetHandleRaw);
    if (!viewer || !target) return false;
    return Boolean(this.blocksByBlocker.get(viewer)?.has(target));
  }

  public isEitherBlocked(handleARaw: string, handleBRaw: string): boolean {
    return this.isBlockedBy(handleARaw, handleBRaw) || this.isBlockedBy(handleBRaw, handleARaw);
  }

  public blockHandle(
    blockerHandleRaw: string,
    targetHandleRaw: string,
  ):
    | { ok: true; blockedHandle: string; blockedHandles: string[] }
    | { ok: false; statusCode: number; error: string } {
    const blocker = normalizeHandle(blockerHandleRaw);
    const target = normalizeHandle(targetHandleRaw);
    if (!blocker || !target) {
      return { ok: false, statusCode: 400, error: "Invalid handle." };
    }
    if (blocker === target) {
      return { ok: false, statusCode: 400, error: "You cannot block your own account." };
    }
    let set = this.blocksByBlocker.get(blocker);
    if (!set) {
      set = new Set<string>();
      this.blocksByBlocker.set(blocker, set);
    }
    set.add(target);
    this.persistToDisk();
    return {
      ok: true,
      blockedHandle: target,
      blockedHandles: Array.from(set).sort(),
    };
  }

  public unblockHandle(
    blockerHandleRaw: string,
    targetHandleRaw: string,
  ):
    | { ok: true; unblockedHandle: string; blockedHandles: string[] }
    | { ok: false; statusCode: number; error: string } {
    const blocker = normalizeHandle(blockerHandleRaw);
    const target = normalizeHandle(targetHandleRaw);
    if (!blocker || !target) {
      return { ok: false, statusCode: 400, error: "Invalid handle." };
    }
    const set = this.blocksByBlocker.get(blocker);
    if (set) {
      set.delete(target);
      if (set.size === 0) {
        this.blocksByBlocker.delete(blocker);
      }
      this.persistToDisk();
    }
    return {
      ok: true,
      unblockedHandle: target,
      blockedHandles: this.getBlockedHandles(blocker),
    };
  }

  public hidePost(
    postIdRaw: unknown,
    reasonRaw?: unknown,
  ): { ok: true; hidden: HiddenPostRecord } | { ok: false; statusCode: number; error: string } {
    const postId = typeof postIdRaw === "string" ? postIdRaw.trim() : "";
    if (postId.length === 0 || postId.length > MAX_TARGET_ID_LENGTH) {
      return { ok: false, statusCode: 400, error: "A valid postId is required." };
    }
    const reason =
      typeof reasonRaw === "string"
        ? stripDashes(reasonRaw).slice(0, MAX_HIDE_REASON_LENGTH)
        : "";
    const record: HiddenPostRecord = {
      postId,
      ...(reason ? { reason } : {}),
      hiddenAt: new Date().toISOString(),
    };
    this.hiddenPosts.set(postId, record);
    this.persistToDisk();
    return { ok: true, hidden: record };
  }

  public unhidePost(
    postIdRaw: string,
  ): { ok: true; postId: string; wasHidden: boolean } | { ok: false; statusCode: number; error: string } {
    const postId = postIdRaw.trim();
    if (postId.length === 0 || postId.length > MAX_TARGET_ID_LENGTH) {
      return { ok: false, statusCode: 400, error: "A valid postId is required." };
    }
    const wasHidden = this.hiddenPosts.delete(postId);
    if (wasHidden) {
      this.persistToDisk();
    }
    return { ok: true, postId, wasHidden };
  }

  public isPostHidden(postId: string): boolean {
    return this.hiddenPosts.has(postId);
  }
}
