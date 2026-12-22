import crypto from "node:crypto";
import type {
  BillingUsageResponse,
  ChatContact,
  ChatConversationSummary,
  ChatMessageRecord,
  EncryptedDmEnvelope,
  StewardAuditEntry,
} from "../shared/types.js";
import {
  decryptDmEnvelope,
  encryptDmEnvelope,
  generateDeviceX25519Keypair,
  isValidX25519PubHex,
  validateEncryptedDmEnvelope,
} from "../shared/crypto.js";
import type { AuthService, UserRecord } from "./auth.js";
import { normalizeHandle, SEEDED_AVATARS_BY_HANDLE } from "./auth.js";
import { BillingEngine } from "./billing.js";
import { IQ_CODE_IN_PROGRAM_ID, StewardPolicyEngine } from "./steward.js";

/**
 * Private E2E Encrypted Chat Service (/api/chat)
 * Compatible with SolChat's fail-closed E2E DM protocol:
 * - Server stores ONLY client-encrypted AES-256-GCM ciphertext + nonce + X25519 keys.
 * - Server literally cannot decrypt user messages (never possesses user device private keys).
 * - Fail-closed: rejects any request containing plaintext fields or targeting an unkeyed user.
 * - Pre-seeds 2 demo peer contacts (@zo, @alex) that hold their own simulated external peer
 *   X25519 keypairs so users receive real E2E-encrypted welcome messages immediately.
 */

interface DemoPeerAgent {
  contact: ChatContact;
  privateKeySeedHex: string;
  welcomeText: string;
  replyTemplates: string[];
}

function makeThreadId(handleA: string, handleB: string): string {
  return [handleA.toLowerCase(), handleB.toLowerCase()].sort().join("::");
}

export class ChatService {
  private readonly auth: AuthService;
  private readonly billing: BillingEngine;
  private readonly steward: StewardPolicyEngine;

  private readonly demoPeers = new Map<string, DemoPeerAgent>();
  private readonly communityPeers = new Map<string, DemoPeerAgent>();
  private readonly messagesByThread = new Map<string, ChatMessageRecord[]>();
  private readonly seededKeyFingerprint = new Map<string, string>();
  private readonly peerReplyCounter = new Map<string, number>();
  private readyPromise: Promise<void>;

  constructor(
    auth: AuthService,
    billing: BillingEngine,
    steward: StewardPolicyEngine,
  ) {
    this.auth = auth;
    this.billing = billing;
    this.steward = steward;
    this.readyPromise = this.initDemoPeers();
  }

  private async initDemoPeers(): Promise<void> {
    const [zoKeys, alexKeys, miaKeys, kaiKeys, blockchanKeys] = await Promise.all([
      generateDeviceX25519Keypair(),
      generateDeviceX25519Keypair(),
      generateDeviceX25519Keypair(),
      generateDeviceX25519Keypair(),
      generateDeviceX25519Keypair(),
    ]);

    const zo: DemoPeerAgent = {
      contact: {
        handle: "@zo",
        displayName: "Zo",
        bio: "Building Forever apps and permanent media",
        avatarHue: 205,
        avatarUrl: SEEDED_AVATARS_BY_HANDLE["@zo"],
        dmPublicKeyHex: zoKeys.publicKeyHex,
        isDemoPeer: true,
        online: true,
      },
      privateKeySeedHex: zoKeys.privateKeySeedHex,
      welcomeText:
        "Hey! Welcome to Forever Chat. Every message here is end-to-end encrypted right on your device, so the server only ever stores scrambled ciphertext. Send me a test reply!",
      replyTemplates: [
        "Got your encrypted message loud and clear! Tap the lock icon above to verify what the server actually stored.",
        "Nice, decrypted locally on my side with zero plaintext touching the server. Try uploading a photo in Vault too!",
        "Love how smooth that feels. Instant private messaging with zero setup screens.",
      ],
    };

    const alex: DemoPeerAgent = {
      contact: {
        handle: "@alex",
        displayName: "Alex",
        bio: "Music collector, film nerd, night owl",
        avatarHue: 158,
        avatarUrl: SEEDED_AVATARS_BY_HANDLE["@alex"],
        dmPublicKeyHex: alexKeys.publicKeyHex,
        isDemoPeer: true,
        online: true,
      },
      privateKeySeedHex: alexKeys.privateKeySeedHex,
      welcomeText:
        "Yo! Have you checked the videos right here in Feed yet? NewJeans Supernatural, ILLIT, TOOL, and Pokemon 1998 all stream right inside the app. Reply here anytime!",
      replyTemplates: [
        "Just got your message! Those permanent videos in Feed are crazy smooth on mobile.",
        "Decrypted on my device! Also check out the Vault tab if you want to back up notes or screenshots forever.",
        "100% private and instant. Let me know what song or video you archive next!",
      ],
    };

    this.demoPeers.set(zo.contact.handle, zo);
    this.demoPeers.set(alex.contact.handle, alex);

    const communitySeeds: DemoPeerAgent[] = [
      {
        contact: {
          handle: "@mia",
          displayName: "Mia",
          bio: "Film stills, choreography breakdowns, and late-night camera roll notes",
          avatarHue: 332,
          avatarUrl: SEEDED_AVATARS_BY_HANDLE["@mia"],
          dmPublicKeyHex: miaKeys.publicKeyHex,
          isDemoPeer: true,
          online: true,
        },
        privateKeySeedHex: miaKeys.privateKeySeedHex,
        welcomeText: "",
        replyTemplates: [
          "Got your encrypted message! Just finished uploading another clip to Feed.",
          "Decrypted right on my device. Let me know which video you want archived next!",
        ],
      },
      {
        contact: {
          handle: "@kai",
          displayName: "Kai",
          bio: "Sound design, visual archives, and favorite mixes preserved forever",
          avatarHue: 42,
          avatarUrl: SEEDED_AVATARS_BY_HANDLE["@kai"],
          dmPublicKeyHex: kaiKeys.publicKeyHex,
          isDemoPeer: true,
          online: true,
        },
        privateKeySeedHex: kaiKeys.privateKeySeedHex,
        welcomeText: "",
        replyTemplates: [
          "Hey! Got your message cleanly end-to-end encrypted.",
          "Always happy to trade playlists and visual references here.",
        ],
      },
      {
        contact: {
          handle: "@blockchan",
          displayName: "BlockChan Archive",
          bio: "Curated music videos, classic screenings, and permanent community threads",
          avatarHue: 275,
          avatarUrl: SEEDED_AVATARS_BY_HANDLE["@blockchan"],
          dmPublicKeyHex: blockchanKeys.publicKeyHex,
          isDemoPeer: true,
          online: true,
        },
        privateKeySeedHex: blockchanKeys.privateKeySeedHex,
        welcomeText: "",
        replyTemplates: [
          "Archive desk received your encrypted note! Next screening lineup drops tonight.",
          "Thanks for reaching out. All DMs here stay encrypted end-to-end.",
        ],
      },
    ];

    for (const peer of communitySeeds) {
      this.communityPeers.set(peer.contact.handle, peer);
    }
  }

  public async waitUntilReady(): Promise<void> {
    await this.readyPromise;
  }

  public async listDirectory(query = "", excludeHandle?: string): Promise<ChatContact[]> {
    await this.readyPromise;
    const q = query.trim().toLowerCase();
    const out: ChatContact[] = [];

    for (const peer of this.demoPeers.values()) {
      const registered = this.auth.getUserByHandle(peer.contact.handle);
      out.push(
        registered
          ? {
              ...peer.contact,
              displayName: registered.displayName,
              avatarHue: registered.avatarHue,
              ...(registered.avatarUrl ? { avatarUrl: registered.avatarUrl } : { avatarUrl: undefined }),
            }
          : peer.contact,
      );
    }

    for (const user of this.auth.listUsers()) {
      if (excludeHandle && user.handle === excludeHandle) continue;
      if (this.demoPeers.has(user.handle)) continue;
      const pubHex = this.auth.getEffectiveDmPublicKeyHex(user);
      if (!isValidX25519PubHex(pubHex)) continue;
      out.push({
        handle: user.handle,
        displayName: user.displayName,
        bio: "Forever member",
        avatarHue: user.avatarHue,
        ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
        dmPublicKeyHex: pubHex,
        isDemoPeer: false,
        online: true,
      });
    }

    if (!q) return out;
    return out.filter(
      (c) =>
        c.handle.toLowerCase().includes(q) ||
        c.displayName.toLowerCase().includes(q) ||
        c.bio.toLowerCase().includes(q),
    );
  }

  public async lookupContact(handleRaw: string): Promise<ChatContact | null> {
    await this.readyPromise;
    const normalized = normalizeHandle(handleRaw);
    if (!normalized) return null;
    const demo = this.demoPeers.get(normalized);
    if (demo) {
      const registered = this.auth.getUserByHandle(normalized);
      return registered
        ? {
            ...demo.contact,
            displayName: registered.displayName,
            avatarHue: registered.avatarHue,
            ...(registered.avatarUrl ? { avatarUrl: registered.avatarUrl } : { avatarUrl: undefined }),
          }
        : demo.contact;
    }

    const user = this.auth.getUserByHandle(normalized);
    if (user) {
      const pubHex = this.auth.getEffectiveDmPublicKeyHex(user);
      if (!isValidX25519PubHex(pubHex)) return null;
      return {
        handle: user.handle,
        displayName: user.displayName,
        bio: "Forever member",
        avatarHue: user.avatarHue,
        ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
        dmPublicKeyHex: pubHex,
        isDemoPeer: false,
        online: true,
      };
    }

    const community = this.communityPeers.get(normalized);
    if (community) return community.contact;
    return null;
  }

  /**
   * Seeds real E2E-encrypted welcome messages from @zo and @alex specifically encrypted
   * for the user's active X25519 public key so they can decrypt immediately in the browser.
   */
  public async ensureWelcomeMessagesForUser(user: UserRecord): Promise<void> {
    await this.readyPromise;
    const userPubHex = this.auth.getEffectiveDmPublicKeyHex(user);
    if (!isValidX25519PubHex(userPubHex)) {
      return;
    }

    const fingerprint = `${user.handle}:${userPubHex}`;
    if (this.seededKeyFingerprint.get(user.userId) === fingerprint) {
      return;
    }

    const baseTime = Date.now() - 4 * 60 * 1000;
    let offset = 0;

    for (const peer of this.demoPeers.values()) {
      const threadId = makeThreadId(user.handle, peer.contact.handle);
      const existing = this.messagesByThread.get(threadId) || [];
      // Remove any previous welcome messages encrypted for an old pre-device fallback key
      const preserved = existing.filter((msg) => !msg.id.startsWith("msg_welcome_"));

      const envelope = await encryptDmEnvelope(
        peer.contact.dmPublicKeyHex,
        userPubHex,
        peer.welcomeText,
      );

      const welcomeRecord: ChatMessageRecord = {
        id: `msg_welcome_${peer.contact.handle.slice(1)}_${crypto.randomBytes(4).toString("hex")}`,
        threadId,
        senderHandle: peer.contact.handle,
        recipientHandle: user.handle,
        sentAt: new Date(baseTime + offset * 60_000).toISOString(),
        envelope,
      };
      offset += 2;

      this.messagesByThread.set(threadId, [welcomeRecord, ...preserved]);
    }

    this.seededKeyFingerprint.set(user.userId, fingerprint);
  }

  public async getChatOverview(user: UserRecord): Promise<{
    myHandle: string;
    myPublicKeyHex: string;
    contacts: ChatContact[];
    conversations: ChatConversationSummary[];
  }> {
    await this.ensureWelcomeMessagesForUser(user);
    const contacts = await this.listDirectory("", user.handle);
    const conversations: ChatConversationSummary[] = contacts.map((peer) => {
      const threadId = makeThreadId(user.handle, peer.handle);
      const messages = [...(this.messagesByThread.get(threadId) || [])];
      const lastMessageAt =
        messages.length > 0 ? messages[messages.length - 1].sentAt : null;
      return {
        peer,
        messages,
        lastMessageAt,
      };
    });

    return {
      myHandle: user.handle,
      myPublicKeyHex: this.auth.getEffectiveDmPublicKeyHex(user),
      contacts,
      conversations,
    };
  }

  public async getThreadMessages(
    user: UserRecord,
    peerHandleRaw: string,
  ): Promise<{ ok: true; peer: ChatContact; messages: ChatMessageRecord[] } | { ok: false; statusCode: number; error: string }> {
    await this.ensureWelcomeMessagesForUser(user);
    const peer = await this.lookupContact(peerHandleRaw);
    if (!peer) {
      return { ok: false, statusCode: 404, error: "Contact not found" };
    }
    const threadId = makeThreadId(user.handle, peer.handle);
    return {
      ok: true,
      peer,
      messages: [...(this.messagesByThread.get(threadId) || [])],
    };
  }

  public async sendMessage(
    user: UserRecord,
    rawPayload: Record<string, unknown>,
  ): Promise<
    | {
        ok: true;
        message: ChatMessageRecord;
        reply?: ChatMessageRecord;
        usage: BillingUsageResponse;
        auditEntry: StewardAuditEntry;
      }
    | { ok: false; statusCode: number; error: string }
  > {
    await this.readyPromise;

    // FAIL-CLOSED GUARD 1: Server NEVER accepts plaintext message fields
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
    const peer = await this.lookupContact(recipientHandleRaw);
    if (!peer || !isValidX25519PubHex(peer.dmPublicKeyHex)) {
      return {
        ok: false,
        statusCode: 400,
        error:
          "Fail-closed E2E policy: recipient handle or X25519 encryption key is not registered.",
      };
    }

    // FAIL-CLOSED GUARD 2: Validate strict encrypted envelope format
    const validation = validateEncryptedDmEnvelope(rawPayload.envelope);
    if (!validation.valid) {
      return {
        ok: false,
        statusCode: 400,
        error: validation.reason || "Invalid encrypted DM envelope",
      };
    }

    const envelope = rawPayload.envelope as EncryptedDmEnvelope;

    // FAIL-CLOSED GUARD 3: Ensure the envelope includes a key-wrap tuple for the recipient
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

    // Check DM quota & Steward Policy
    const dmQuota = this.billing.checkQuotaForDm(user.userId);
    const payloadHash = crypto
      .createHash("sha256")
      .update(envelope.ciphertext, "utf8")
      .digest("hex");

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

    // Store ONLY the encrypted ciphertext envelope!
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

    // Simulated external demo peer auto-reply (peer holds only its own X25519 private key;
    // server store STILL holds only ciphertext envelopes!)
    let replyRecord: ChatMessageRecord | undefined;
    const demoPeer =
      this.demoPeers.get(peer.handle) ||
      (!this.auth.getUserByHandle(peer.handle) ? this.communityPeers.get(peer.handle) : undefined);
    const shouldAutoReply = rawPayload.autoReply !== false;
    if (demoPeer && shouldAutoReply) {
      try {
        // Verify peer can genuinely decrypt the incoming ciphertext using its own peer key
        await decryptDmEnvelope(
          demoPeer.privateKeySeedHex,
          demoPeer.contact.dmPublicKeyHex,
          record.envelope,
        );
        const count = this.peerReplyCounter.get(threadId) || 0;
        this.peerReplyCounter.set(threadId, count + 1);
        const replyPlain =
          demoPeer.replyTemplates[count % demoPeer.replyTemplates.length];

        const replyEnvelope = await encryptDmEnvelope(
          demoPeer.contact.dmPublicKeyHex,
          envelope.senderPublicKey,
          replyPlain,
        );

        replyRecord = {
          id: `msg_${crypto.randomBytes(8).toString("hex")}`,
          threadId,
          senderHandle: demoPeer.contact.handle,
          recipientHandle: user.handle,
          sentAt: new Date(Date.now() + 400).toISOString(),
          envelope: replyEnvelope,
        };
        thread.push(replyRecord);
      } catch {
        // If sender encrypted with an unknown/corrupted key for the peer, peer fails closed and does not reply
      }
    }

    return {
      ok: true,
      message: record,
      reply: replyRecord,
      usage,
      auditEntry: evaluation.auditEntry,
    };
  }

  /**
   * Returns a deep snapshot of all raw server-stored message records (used by tests to prove
   * plaintext is NEVER stored anywhere in the server chat store).
   */
  public dumpRawStoredMessages(): ChatMessageRecord[] {
    const all: ChatMessageRecord[] = [];
    for (const list of this.messagesByThread.values()) {
      all.push(...list);
    }
    return all;
  }
}
