import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  BillingUsageResponse,
  RelayerReceipt,
  VaultItem,
} from "../shared/types.js";
import type { UserRecord } from "./auth.js";
import { BillingEngine, formatBytesCompact } from "./billing.js";
import { GaslessSponsorRelayer } from "./relayer.js";

/**
 * Permanent Vault Service (/api/vault & /api/vault/:id/raw):
 * - Supports notes and binary photos/files up to 5 MB locally.
 * - Computes real SHA-256 over the exact raw bytes.
 * - Deducts proportional save credits + exact media bytes from user's monthly Forever Credits.
 * - Signs every upload through Steward Policy Engine + Gasless Sponsor Relayer (0 SOL user spend).
 * - Persists raw bytes to local vault storage and serves them via /api/vault/:id/raw.
 */

export const MAX_VAULT_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

interface StoredVaultEntry {
  ownerUserId: string;
  item: VaultItem;
  filePath: string;
}

function sanitizeFileName(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._ -]/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : fallback;
}

function parseBase64Input(
  input: string,
  explicitMime?: string,
): { buffer: Buffer; mime: string } {
  const trimmed = input.trim();
  const dataUrlMatch = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    return {
      mime: explicitMime || dataUrlMatch[1].trim(),
      buffer: Buffer.from(dataUrlMatch[2], "base64"),
    };
  }
  return {
    mime: explicitMime || "application/octet-stream",
    buffer: Buffer.from(trimmed, "base64"),
  };
}

export class VaultService {
  private readonly storageDir: string;
  private readonly billing: BillingEngine;
  private readonly relayer: GaslessSponsorRelayer;
  private readonly entriesById = new Map<string, StoredVaultEntry>();
  private readonly idsByUser = new Map<string, string[]>();

  constructor(
    storageDir: string,
    billing: BillingEngine,
    relayer: GaslessSponsorRelayer,
  ) {
    this.storageDir = storageDir;
    this.billing = billing;
    this.relayer = relayer;
    fs.mkdirSync(this.storageDir, { recursive: true });
  }

  public listItems(user: UserRecord): {
    items: VaultItem[];
    totalBytes: number;
    usage: BillingUsageResponse;
  } {
    const ids = this.idsByUser.get(user.userId) || [];
    const items: VaultItem[] = [];
    let totalBytes = 0;
    for (const id of ids) {
      const entry = this.entriesById.get(id);
      if (entry) {
        items.push(entry.item);
        totalBytes += entry.item.sizeBytes;
      }
    }
    return {
      items,
      totalBytes,
      usage: this.billing.getUsage(user.userId),
    };
  }

  public async uploadItem(
    user: UserRecord,
    input: {
      kind?: string;
      title?: string;
      mime?: string;
      textContent?: string;
      dataBase64?: string;
      fileName?: string;
    },
  ): Promise<
    | { ok: true; item: VaultItem; usage: BillingUsageResponse; receipt: RelayerReceipt }
    | { ok: false; statusCode: number; error: string }
  > {
    const kind =
      input.kind === "photo" || input.kind === "file" || input.kind === "note"
        ? input.kind
        : input.dataBase64
          ? "file"
          : "note";

    const title =
      typeof input.title === "string" && input.title.trim().length > 0
        ? input.title.trim().replace(/[\u2013\u2014]/g, "-").slice(0, 120)
        : kind === "note"
          ? "Saved Note"
          : kind === "photo"
            ? "Saved Photo"
            : "Saved File";

    let rawBytes: Buffer;
    let mime: string;
    let previewText: string | undefined;

    if (kind === "note" && typeof input.textContent === "string") {
      const cleanText = input.textContent.trim();
      if (cleanText.length === 0) {
        return { ok: false, statusCode: 400, error: "Note content cannot be empty." };
      }
      rawBytes = Buffer.from(cleanText, "utf8");
      mime = input.mime || "text/plain; charset=utf-8";
      previewText = cleanText.slice(0, 240);
    } else if (typeof input.dataBase64 === "string" && input.dataBase64.trim().length > 0) {
      try {
        const parsed = parseBase64Input(input.dataBase64, input.mime);
        rawBytes = parsed.buffer;
        mime = parsed.mime;
      } catch {
        return { ok: false, statusCode: 400, error: "Invalid base64 file data." };
      }
      if (rawBytes.length === 0) {
        return { ok: false, statusCode: 400, error: "Uploaded file cannot be empty." };
      }
      if (mime.startsWith("text/")) {
        previewText = rawBytes.toString("utf8").slice(0, 240);
      }
    } else {
      return {
        ok: false,
        statusCode: 400,
        error: "Provide textContent for a note or dataBase64 for a photo or file.",
      };
    }

    if (rawBytes.length > MAX_VAULT_FILE_BYTES) {
      return {
        ok: false,
        statusCode: 413,
        error: `File exceeds the 5 MB local vault limit (${formatBytesCompact(rawBytes.length)}).`,
      };
    }

    const sha256 = crypto.createHash("sha256").update(rawBytes).digest("hex");
    // Proportional save credits: 1 credit up to 1 MiB, +1 per additional MiB
    const creditsCharged = Math.max(1, Math.ceil(rawBytes.length / (1024 * 1024)));
    const quota = this.billing.checkQuotaForSave(user.userId, creditsCharged, rawBytes.length);

    const sponsored = await this.relayer.sponsorCodeInAction({
      userId: user.userId,
      action: "vault.upload",
      payloadBytes: rawBytes.length,
      contentSha256: sha256,
      inactiveSubscriptionReason:
        !quota.ok && quota.code === "no-active-subscription" ? quota.reason : null,
      quotaExceededReason:
        !quota.ok && quota.code === "plan-quota-exceeded" ? quota.reason : null,
    });

    if (!sponsored.ok) {
      return { ok: false, statusCode: sponsored.statusCode, error: sponsored.error };
    }

    const usage = this.billing.consumeSaveCredits(user.userId, creditsCharged, rawBytes.length);

    const id = `vlt_${crypto.randomBytes(8).toString("hex")}`;
    const ext =
      mime === "image/png"
        ? ".png"
        : mime === "image/jpeg"
          ? ".jpg"
          : mime === "image/webp"
            ? ".webp"
            : mime.startsWith("text/")
              ? ".txt"
              : ".bin";
    const fileName = sanitizeFileName(input.fileName || `${title}${ext}`, `${id}${ext}`);
    const filePath = path.join(this.storageDir, `${id}.bin`);
    fs.writeFileSync(filePath, rawBytes);

    const item: VaultItem = {
      id,
      kind,
      title,
      fileName,
      mime,
      sizeBytes: rawBytes.length,
      sizeLabel: formatBytesCompact(rawBytes.length),
      sha256,
      creditsCharged,
      rawUrl: `/api/vault/${id}/raw`,
      previewText,
      savedForever: true,
      createdAt: new Date().toISOString(),
      receiptId: sponsored.receipt.receiptId,
      txSignature: sponsored.receipt.txSignature,
      auditEntryId: sponsored.receipt.auditEntry.id,
    };

    this.entriesById.set(id, {
      ownerUserId: user.userId,
      item,
      filePath,
    });
    const list = this.idsByUser.get(user.userId) || [];
    list.unshift(id);
    this.idsByUser.set(user.userId, list);

    return {
      ok: true,
      item,
      usage,
      receipt: sponsored.receipt,
    };
  }

  public getRawItemForUser(
    user: UserRecord,
    id: string,
  ):
    | { ok: true; item: VaultItem; buffer: Buffer }
    | { ok: false; statusCode: number; error: string } {
    const entry = this.entriesById.get(id);
    if (!entry) {
      return { ok: false, statusCode: 404, error: "Vault item not found" };
    }
    if (entry.ownerUserId !== user.userId) {
      return { ok: false, statusCode: 403, error: "Access denied for this vault item" };
    }
    if (!fs.existsSync(entry.filePath)) {
      return { ok: false, statusCode: 404, error: "Vault payload missing on disk" };
    }
    return {
      ok: true,
      item: entry.item,
      buffer: fs.readFileSync(entry.filePath),
    };
  }
}
