import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  AccountAdvancedResponse,
  AuthProvider,
  AuthSessionView,
  BillingUsageResponse,
  CreateSessionRequest,
} from "../shared/types.js";
import { isValidX25519PubHex } from "../shared/crypto.js";
import { StewardPolicyEngine, verifyStewardAuditChain } from "./steward.js";
import { BillingEngine } from "./billing.js";
import { GaslessSponsorRelayer } from "./relayer.js";

export const SESSION_COOKIE_NAME = "iq_pass_session";

export const SEEDED_AVATARS_BY_HANDLE: Record<string, string> = {
  "@zo": "/avatars/zo.webp",
  "@mia": "/avatars/mia.webp",
  "@kai": "/avatars/kai.webp",
  "@alex": "/avatars/alex.webp",
  "@blockchan": "/avatars/blockchan.webp",
};

export interface UserRecord {
  userId: string;
  handle: string;
  displayName: string;
  provider: AuthProvider;
  email?: string;
  avatarHue: number;
  avatarUrl?: string;
  deviceDmPublicKeyHex: string | null;
  createdAt: string;
}

interface SessionRecord {
  token: string;
  userId: string;
  createdAt: string;
}

export function normalizeHandle(raw: string): string | null {
  const cleaned = raw.trim().replace(/^@+/, "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{1,23}$/.test(cleaned)) {
    return null;
  }
  return `@${cleaned}`;
}

function hashToHue(text: string): number {
  const digest = crypto.createHash("sha256").update(text).digest();
  return (digest[0] * 360) >> 8;
}

export function parseCookies(req: IncomingMessage): Record<string, string> {
  const header = req.headers.cookie;
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

export function extractSessionToken(req: IncomingMessage, url?: URL): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token.length > 0) return token;
  }
  const cookies = parseCookies(req);
  if (cookies[SESSION_COOKIE_NAME]) {
    return cookies[SESSION_COOKIE_NAME];
  }
  if (url) {
    const queryToken = url.searchParams.get("token");
    if (queryToken && queryToken.trim().length > 0) {
      return queryToken.trim();
    }
  }
  return null;
}

export function setSessionCookie(res: ServerResponse, token: string): void {
  const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`;
  res.setHeader("Set-Cookie", cookie);
}

export function clearSessionCookie(res: ServerResponse): void {
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
  );
}

export class AuthService {
  private readonly usersById = new Map<string, UserRecord>();
  private readonly userIdByHandle = new Map<string, string>();
  private readonly sessionsByToken = new Map<string, SessionRecord>();
  private readonly steward: StewardPolicyEngine;
  private readonly billing: BillingEngine;
  private readonly relayer: GaslessSponsorRelayer;

  constructor(
    steward: StewardPolicyEngine,
    billing: BillingEngine,
    relayer: GaslessSponsorRelayer,
  ) {
    this.steward = steward;
    this.billing = billing;
    this.relayer = relayer;
  }

  public createOrSignIn(
    req: CreateSessionRequest,
  ): { ok: true; token: string; user: UserRecord; session: AuthSessionView; billing: BillingUsageResponse } | { ok: false; error: string } {
    const provider: AuthProvider =
      req.provider === "apple" || req.provider === "passkey" || req.provider === "email"
        ? req.provider
        : "apple";

    const handle = normalizeHandle(typeof req.handle === "string" ? req.handle : "");
    if (!handle) {
      return {
        ok: false,
        error: "Choose a valid handle (2 to 24 letters, numbers, dots, underscores, or hyphens).",
      };
    }

    if (req.dmPublicKeyHex !== undefined && !isValidX25519PubHex(req.dmPublicKeyHex)) {
      return {
        ok: false,
        error: "Invalid dmPublicKeyHex (expected 64-character hex X25519 public key).",
      };
    }

    let user: UserRecord;
    const existingId = this.userIdByHandle.get(handle);
    if (existingId && this.usersById.has(existingId)) {
      user = this.usersById.get(existingId)!;
      if (req.displayName && req.displayName.trim().length > 0) {
        user.displayName = req.displayName.trim().slice(0, 48);
      }
      if (req.dmPublicKeyHex && isValidX25519PubHex(req.dmPublicKeyHex)) {
        user.deviceDmPublicKeyHex = req.dmPublicKeyHex.toLowerCase();
      }
    } else {
      const userId = `usr_${crypto.randomBytes(10).toString("hex")}`;
      const cleanName =
        typeof req.displayName === "string" && req.displayName.trim().length > 0
          ? req.displayName.trim().slice(0, 48)
          : handle.slice(1).replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

      user = {
        userId,
        handle,
        displayName: cleanName,
        provider,
        email: typeof req.email === "string" ? req.email.trim().slice(0, 120) : undefined,
        avatarHue: hashToHue(handle),
        avatarUrl: SEEDED_AVATARS_BY_HANDLE[handle.toLowerCase()],
        deviceDmPublicKeyHex: req.dmPublicKeyHex ? req.dmPublicKeyHex.toLowerCase() : null,
        createdAt: new Date().toISOString(),
      };
      this.usersById.set(userId, user);
      this.userIdByHandle.set(handle, userId);

      // Provision AES-256-GCM sealed Steward policy wallet behind the scenes (inactive / 0 fronted cost until subscribed)
      this.steward.provisionUserVault(userId, handle, null);
      this.billing.initializeUser(userId, null);
    }

    const token = `iqs_${crypto.randomBytes(24).toString("hex")}`;
    this.sessionsByToken.set(token, {
      token,
      userId: user.userId,
      createdAt: new Date().toISOString(),
    });

    const billing = this.billing.getUsage(user.userId);
    const session = this.toSessionView(user, billing);
    return { ok: true, token, user, session, billing };
  }

  public getUserFromRequest(req: IncomingMessage, url?: URL): UserRecord | null {
    const token = extractSessionToken(req, url);
    if (!token) return null;
    const sess = this.sessionsByToken.get(token);
    if (!sess) return null;
    return this.usersById.get(sess.userId) || null;
  }

  public revokeRequestSession(req: IncomingMessage): void {
    const token = extractSessionToken(req);
    if (token) {
      this.sessionsByToken.delete(token);
    }
  }

  public getUserByHandle(handle: string): UserRecord | null {
    const normalized = normalizeHandle(handle);
    if (!normalized) return null;
    const id = this.userIdByHandle.get(normalized);
    return id ? this.usersById.get(id) || null : null;
  }

  public listUsers(): UserRecord[] {
    return Array.from(this.usersById.values());
  }

  public updateDeviceDmPublicKey(userId: string, dmPublicKeyHex: string): UserRecord {
    if (!isValidX25519PubHex(dmPublicKeyHex)) {
      throw new Error("Invalid X25519 public key (expected 64 lowercase hex characters)");
    }
    const user = this.usersById.get(userId);
    if (!user) {
      throw new Error("User not found");
    }
    user.deviceDmPublicKeyHex = dmPublicKeyHex.toLowerCase();
    return user;
  }

  public updateUserProfileMeta(
    userId: string,
    patch: { displayName?: string; avatarHue?: number; avatarUrl?: string | null },
  ): UserRecord | null {
    const user = this.usersById.get(userId);
    if (!user) return null;
    if (typeof patch.displayName === "string" && patch.displayName.trim().length > 0) {
      user.displayName = patch.displayName.trim().slice(0, 48);
    }
    if (
      typeof patch.avatarHue === "number" &&
      Number.isFinite(patch.avatarHue) &&
      patch.avatarHue >= 0 &&
      patch.avatarHue <= 360
    ) {
      user.avatarHue = Math.round(patch.avatarHue) % 360;
    }
    if (patch.avatarUrl !== undefined) {
      user.avatarUrl = patch.avatarUrl ? patch.avatarUrl : undefined;
    }
    return user;
  }

  public getEffectiveDmPublicKeyHex(user: UserRecord): string {
    if (user.deviceDmPublicKeyHex) {
      return user.deviceDmPublicKeyHex;
    }
    const vault = this.steward.getVault(user.userId);
    return vault ? vault.x25519PublicKeyHex : "";
  }

  public toSessionView(user: UserRecord, usageOverride?: BillingUsageResponse): AuthSessionView {
    const usage = usageOverride ?? this.billing.getUsage(user.userId);
    return {
      userId: user.userId,
      handle: user.handle,
      displayName: user.displayName,
      provider: user.provider,
      avatarHue: user.avatarHue,
      ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
      dmPublicKeyHex: this.getEffectiveDmPublicKeyHex(user),
      deviceKeyRegistered: Boolean(user.deviceDmPublicKeyHex),
      planId: usage.planId,
      subscriptionStatus: usage.subscriptionStatus,
      isSubscribed: usage.isSubscribed,
      createdAt: user.createdAt,
    };
  }

  public getAccountAdvanced(user: UserRecord): AccountAdvancedResponse {
    const vault = this.steward.getVault(user.userId);
    if (!vault) {
      throw new Error("Steward vault missing");
    }
    const entries = this.steward.getAuditLog(user.userId);
    const approvedCount = entries.filter((e) => e.decision === "ALLOW").length;
    const blockedCount = entries.filter((e) => e.decision === "DENY").length;
    const allSignaturesValid = verifyStewardAuditChain(entries);

    return {
      steward: {
        mode: this.steward.getMode(),
        endpoint: this.steward.getEndpointLabel(),
        vaultId: vault.vaultId,
        keyStorage: "aes-256-gcm-sealed",
        plaintextKeysExposed: false,
        solanaAddress: vault.solanaAddress,
        ed25519PublicKeyHex: vault.ed25519PublicKeyHex,
        x25519PublicKeyHex: vault.x25519PublicKeyHex,
        deviceDmPublicKeyHex: this.getEffectiveDmPublicKeyHex(user),
        createdAt: vault.createdAt,
      },
      policy: vault.policy,
      treasurySponsor: {
        feePayerAddress: this.relayer.sponsorAddress,
        userSolBalanceRequired: 0,
        mode: "local-dry-run",
        broadcastToMainnet: false,
      },
      auditSummary: {
        totalEntries: entries.length,
        approvedCount,
        blockedCount,
        allSignaturesValid,
        policyAuthorityPublicKeyHex: this.steward.authorityPublicKeyHex,
      },
      recentAudit: [...entries].reverse().slice(0, 50),
    };
  }
}
