import crypto from "node:crypto";
import path from "node:path";
import type {
  BillingUsageResponse,
  ChatContact,
  ChatConversationSummary,
  ChatMessageRecord,
  EncryptedDmEnvelope,
  StewardAuditEntry,
} from "../shared/types.js";
import { isValidX25519PubHex, validateEncryptedDmEnvelope } from "../shared/crypto.js";
import type { AuthService, UserRecord } from "./auth.js";
import { normalizeHandle } from "./auth.js";
import { BillingEngine } from "./billing.js";
import type { ModerationService } from "./moderation.js";
import type { ProfileService, StoredProfileRecord } from "./profiles.js";
import { IQ_CODE_IN_PROGRAM_ID, StewardPolicyEngine } from "./steward.js";
import { readJsonFile, sha256Hex, writeJsonFileAtomic } from "./storage.js";

/**
 * Private E2E Encrypted Chat Service (/api/chat):
 * - Real peer-to-peer SolChat-compatible fail-closed E2E encrypted DMs only.
 * - Zero demo bot personas, zero seeded welcome messages, zero auto-replies.
 * - Server stores ONLY client-encrypted AES-256-GCM ciphertext envelopes persisted to data/chat.json.
 */

function makeThreadId(handleA: string, handleB: string): string {
  return [handleA.toLowerCase(), handleB.toLowerCase()].sort().join("::");
}

export class ChatService {
  private readonly auth: AuthService;
  private readonly billing: BillingEngine;
  private readonly steward: StewardPolicyEngine;
  private readonly profiles: ProfileService;
  private readonly moderation?: ModerationService;
  private readonly dataFilePath: string | null;
  private readonly messagesByThread = new Map<string, ChatMessageRecord[]>();

  constructor(
    auth: AuthService,
    billing: BillingEngine,
    steward: StewardPolicyEngine,
    profiles: ProfileService,
    dataDir?: string,
    moderation?: ModerationService,
  ) {
    this.auth = auth;
    this.billing = billing;
    this.steward = steward;
    this.profiles = profiles;
    this.moderation = moderation;
    this.dataFilePath = dataDir ? path.join(dataDir, "chat.json") : null;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const parsed = readJsonFile<{ messagesByThread?: Record<string, ChatMessageRecord[]> }>(
      this.dataFilePath,
    );
    if (!parsed?.messagesByThread || typeof parsed.messagesByThread !== "object") return;
    for (const [threadId, list] of Object.entries(parsed.messagesByThread)) {
      if (Array.isArray(list)) {
        this.messagesByThread.set(threadId, list);
      }
    }
  }

  private persistToDisk(): void {
    writeJsonFileAtomic(this.dataFilePath, {
      messagesByThread: Object.fromEntries(this.messagesByThread.entries()),
    });
  }

  private toContact(user: UserRecord): ChatContact | null {
    const pubHex = this.auth.getEffectiveDmPublicKeyHex(user);
    if (!isValidX25519PubHex(pubHex)) return null;
    const stored = this.profiles.getPersistedProfile(user.handle);
    return {
      handle: user.handle,
      displayName: user.displayName,
      bio: stored?.bio || "Forever member",
      avatarHue: user.avatarHue,
      ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
      dmPublicKeyHex: pubHex,
      online: this.auth.isUserOnline(user.userId),
    };
  }

  private toContactFromProfile(rec: StoredProfileRecord): ChatContact {
    return {
      handle: rec.handle,
      displayName: rec.displayName,
      bio: rec.bio || "Forever member",
      avatarHue: rec.avatarHue,
      ...(rec.avatarUrl ? { avatarUrl: rec.avatarUrl } : {}),
      dmPublicKeyHex: isValidX25519PubHex(rec.dmPublicKeyHex)
        ? rec.dmPublicKeyHex.toLowerCase()
        : "",
      online: false,
    };
  }

  public listDirectory(query = "", excludeHandle?: string): ChatContact[] {
    const q = query.trim().toLowerCase();
    const excludeLower = excludeHandle?.toLowerCase();
    const seen = new Set<string>();
    const out: ChatContact[] = [];

    for (const user of this.auth.listUsers()) {
      const lower = user.handle.toLowerCase();
      if (excludeLower && lower === excludeLower) continue;
      if (excludeHandle && this.moderation?.isBlockedBy(excludeHandle, user.handle)) continue;
      const contact = this.toContact(user);
      if (contact) {
        seen.add(lower);
        out.push(contact);
      }
    }

    for (const stored of this.profiles.listPersistedProfiles()) {
      const lower = stored.handle.toLowerCase();
      if ((excludeLower && lower === excludeLower) || seen.has(lower)) continue;
      if (excludeHandle && this.moderation?.isBlockedBy(excludeHandle, stored.handle)) continue;
      seen.add(lower);
      out.push(this.toContactFromProfile(stored));
    }

    if (!q) return out;
    return out.filter(
      (c) =>
        c.handle.toLowerCase().includes(q) ||
        c.displayName.toLowerCase().includes(q) ||
        c.bio.toLowerCase().includes(q),
    );
  }

  public lookupContact(handleRaw: string): ChatContact | null {
    const normalized = normalizeHandle(handleRaw);
    if (!normalized) return null;
    const user = this.auth.getUserByHandle(normalized);
    if (user) {
      const activeContact = this.toContact(user);
      if (activeContact) return activeContact;
    }
    const stored = this.profiles.getPersistedProfile(normalized);
    return stored ? this.toContactFromProfile(stored) : null;
  }

  public getChatOverview(user: UserRecord): {
    myHandle: string;
    myPublicKeyHex: string;
    contacts: ChatContact[];
    conversations: ChatConversationSummary[];
  } {
    const contacts = this.listDirectory("", user.handle);
    const conversations: ChatConversationSummary[] = contacts
      .map((peer) => {
        const threadId = makeThreadId(user.handle, peer.handle);
        const messages = [...(this.messagesByThread.get(threadId) || [])];
        const lastMessageAt = messages.length > 0 ? messages[messages.length - 1].sentAt : null;
        return { peer, messages, lastMessageAt };
      })
      .filter((conv) => conv.messages.length > 0)
      .sort((a, b) => Date.parse(b.lastMessageAt || "") - Date.parse(a.lastMessageAt || ""));

    return {
      myHandle: user.handle,
      myPublicKeyHex: this.auth.getEffectiveDmPublicKeyHex(user),
      contacts,
      conversations,
    };
  }

  public getThreadMessages(
    user: UserRecord,
    peerHandleRaw: string,
  ):
    | { ok: true; peer: ChatContact; messages: ChatMessageRecord[] }
    | { ok: false; statusCode: number; error: string } {
    const peer = this.lookupContact(peerHandleRaw);
    if (!peer) {
      return { ok: false, statusCode: 404, error: "Contact not found" };
    }
    const threadId = makeThreadId(user.handle, peer.handle);
    const messages = (this.messagesByThread.get(threadId) || []).filter(
      (m) =>
        !this.moderation?.isBlockedBy(user.handle, m.senderHandle) &&
        !this.moderation?.isBlockedBy(user.handle, m.recipientHandle),
    );
    return {
      ok: true,
      peer,
      messages,
    };
  }

  public async sendMessage(
    user: UserRecord,
    rawPayload: Record<string, unknown>,
  ): Promise<
    | {
        ok: true;
        message: ChatMessageRecord;
        usage: BillingUsageResponse;
        auditEntry: StewardAuditEntry;
      }
    | { ok: false; statusCode: number; error: string }
  > {
    if (
      "plaintext" in rawPayload ||
      "text" in rawPayload ||
      "message" in rawPayload ||
      typeof rawPayload.body === "string"
    ) {
      return {
        ok: false,
        statusCode: 400,
        error:
          "Fail-closed E2E policy: plaintext messages are rejected. Encrypt with X25519 + AES-256-GCM on device before sending.",
      };
    }

    const recipientHandleRaw =
      typeof rawPayload.recipientHandle === "string" ? rawPayload.recipientHandle : "";
    const peer = this.lookupContact(recipientHandleRaw);
    if (peer && this.moderation?.isEitherBlocked(user.handle, peer.handle)) {
      return {
        ok: false,
        statusCode: 403,
        error: "Direct messages are blocked between these accounts.",
      };
    }
    if (!peer || !isValidX25519PubHex(peer.dmPublicKeyHex)) {
      return {
        ok: false,
        statusCode: 400,
        error:
          "Fail-closed E2E policy: recipient handle or X25519 encryption key is not registered.",
      };
    }

    const validation = validateEncryptedDmEnvelope(rawPayload.envelope);
    if (!validation.valid) {
      return {
        ok: false,
        statusCode: 400,
        error: validation.reason || "Invalid encrypted DM envelope",
      };
    }

    const envelope = rawPayload.envelope as EncryptedDmEnvelope;
    const hasRecipientTuple = envelope.r.some(
      (tuple) => tuple[0].toLowerCase() === peer.dmPublicKeyHex.toLowerCase(),
    );
    if (!hasRecipientTuple) {
      return {
        ok: false,
        statusCode: 400,
        error:
          "Fail-closed E2E policy: envelope is missing a wrapped key tuple for the recipient public key.",
      };
    }

    const dmQuota = this.billing.checkQuotaForDm(user.userId);
    const payloadHash = sha256Hex(envelope.ciphertext);

    const evaluation = await this.steward.evaluatePolicy({
      userId: user.userId,
      action: "dm.send",
      programId: IQ_CODE_IN_PROGRAM_ID,
      estimatedRentLamports: 5_000,
      lamportsTransfer: 0,
      payloadHash,
      inactiveSubscriptionReason:
        !dmQuota.ok && dmQuota.code === "no-active-subscription" ? dmQuota.reason : null,
      quotaExceededReason:
        !dmQuota.ok && dmQuota.code === "plan-quota-exceeded" ? dmQuota.reason : null,
      recordSpend: true,
    });

    if (!evaluation.allowed) {
      return {
        ok: false,
        statusCode:
          evaluation.ruleId === "plan-quota-exceeded" ||
          evaluation.ruleId === "no-active-subscription"
            ? 402
            : 403,
        error: evaluation.reason,
      };
    }

    const usage = this.billing.consumeDmCredit(user.userId);

    const threadId = makeThreadId(user.handle, peer.handle);
    const record: ChatMessageRecord = {
      id: `msg_${crypto.randomBytes(8).toString("hex")}`,
      threadId,
      senderHandle: user.handle,
      recipientHandle: peer.handle,
      sentAt: new Date().toISOString(),
      envelope: {
        version: envelope.version,
        protocol: envelope.protocol,
        m: envelope.m,
        r: envelope.r.map((t) => [t[0], t[1], t[2], t[3]]),
        i: envelope.i,
        c: envelope.c,
        senderPublicKey: envelope.senderPublicKey,
        ephemeralPublicKey: envelope.ephemeralPublicKey,
        nonce: envelope.nonce,
        ciphertext: envelope.ciphertext,
      },
      auditEntryId: evaluation.auditEntry.id,
    };

    const thread = this.messagesByThread.get(threadId) || [];
    thread.push(record);
    this.messagesByThread.set(threadId, thread);
    this.persistToDisk();

    return {
      ok: true,
      message: record,
      usage,
      auditEntry: evaluation.auditEntry,
    };
  }

  public dumpRawStoredMessages(): ChatMessageRecord[] {
    const all: ChatMessageRecord[] = [];
    for (const list of this.messagesByThread.values()) {
      all.push(...list);
    }
    return all;
  }
}
