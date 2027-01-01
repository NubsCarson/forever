import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type {
  AccountAdvancedResponse,
  AuthProvider,
  AuthSessionView,
  BillingUsageResponse,
} from "../shared/types.js";
import { isValidX25519PubHex } from "../shared/crypto.js";
import { isValidSolanaPubkey } from "./base58.js";
import { BillingEngine } from "./billing.js";
import { fetchPrivyUserSolanaWallet, verifyPrivyJwt } from "./privy.js";
import { GaslessSponsorRelayer } from "./relayer.js";
import { readJsonFile, sha256Hex, writeJsonFileAtomic } from "./storage.js";
import { StewardPolicyEngine, verifyStewardAuditChain } from "./steward.js";

export const SESSION_COOKIE_NAME = "iq_pass_session";

export interface UserRecord {
  userId: string;
  handle: string;
  displayName: string;
  provider: AuthProvider;
  privyDid?: string;
  privySolanaAddress?: string;
  email?: string;
  avatarHue: number;
  avatarUrl?: string;
  deviceDmPublicKeyHex: string | null;
  acceptedTermsAt?: string;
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

function defaultDisplayName(handle: string): string {
  return handle
    .slice(1)
    .replace(/[._-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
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

export function extractBearerToken(req: IncomingMessage): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token.length > 0) return token;
  }
  return null;
}

export function extractSessionToken(req: IncomingMessage, url?: URL): string | null {
  const bearer = extractBearerToken(req);
  if (bearer) return bearer;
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

function isSecureRequest(req?: IncomingMessage): boolean {
  if (!req) return false;
  const forwardedProto = req.headers["x-forwarded-proto"];
  if (typeof forwardedProto === "string") {
    if (
      forwardedProto
        .split(",")
        .some((part) => part.trim().toLowerCase() === "https")
    ) {
      return true;
    }
  } else if (Array.isArray(forwardedProto)) {
    if (
      forwardedProto.some((entry) =>
        entry
          .split(",")
          .some((part) => part.trim().toLowerCase() === "https"),
      )
    ) {
      return true;
    }
  }
  return (req.socket as { encrypted?: boolean } | undefined)?.encrypted === true;
}

export function setSessionCookie(
  res: ServerResponse,
  token: string,
  req?: IncomingMessage,
): void {
  const secureAttr = isSecureRequest(req) ? "; Secure" : "";
  const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secureAttr}`;
  res.setHeader("Set-Cookie", cookie);
}

export function clearSessionCookie(
  res: ServerResponse,
  req?: IncomingMessage,
): void {
  const secureAttr = isSecureRequest(req) ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureAttr}`,
  );
}

interface AuthSessionRecord {
  token: string;
  userId: string;
  createdAt: string;
}

interface PersistedAuthState {
  version: 1;
  usersById: Record<string, UserRecord>;
  sessionsByToken: Record<string, AuthSessionRecord>;
}

const AUTH_SESSIONS_FILENAME = "auth-sessions.json";

export class AuthService {
  private readonly usersById = new Map<string, UserRecord>();
  private readonly userIdByHandle = new Map<string, string>();
  private readonly userIdByPrivyDid = new Map<string, string>();
  private readonly sessionsByToken = new Map<string, AuthSessionRecord>();
  private readonly activeUserIdsInProcess = new Set<string>();
  private readonly steward: StewardPolicyEngine;
  private readonly billing: BillingEngine;
  private readonly relayer: GaslessSponsorRelayer;
  private readonly dataFilePath: string | null;
  private readonly explicitPrivyAppId?: string | null;
  private readonly explicitPrivyAppSecret?: string | null;
  private readonly explicitPrivyJwksUrl?: string | null;
  private readonly explicitAllowHandleLogin?: boolean;

  constructor(
    steward: StewardPolicyEngine,
    billing: BillingEngine,
    relayer: GaslessSponsorRelayer,
    options?: {
      dataDir?: string;
      privyAppId?: string | null;
      privyAppSecret?: string | null;
      privyJwksUrl?: string | null;
      allowHandleLogin?: boolean;
    },
  ) {
    this.steward = steward;
    this.billing = billing;
    this.relayer = relayer;
    const cleanDataDir =
      typeof options?.dataDir === "string" && options.dataDir.trim().length > 0
        ? options.dataDir.trim()
        : null;
    this.dataFilePath = cleanDataDir ? path.join(cleanDataDir, AUTH_SESSIONS_FILENAME) : null;
    this.explicitPrivyAppId = options?.privyAppId;
    this.explicitPrivyAppSecret = options?.privyAppSecret;
    this.explicitPrivyJwksUrl = options?.privyJwksUrl;
    this.explicitAllowHandleLogin = options?.allowHandleLogin;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const parsed = readJsonFile<Partial<PersistedAuthState>>(this.dataFilePath);
    if (!parsed || typeof parsed !== "object") return;

    if (parsed.usersById && typeof parsed.usersById === "object") {
      for (const [key, raw] of Object.entries(parsed.usersById)) {
        if (!raw || typeof raw !== "object") continue;
        const userId = typeof raw.userId === "string" && raw.userId ? raw.userId : key;
        const normalizedHandle = normalizeHandle(typeof raw.handle === "string" ? raw.handle : "");
        if (!userId || !normalizedHandle) continue;

        const provider: AuthProvider = raw.provider === "privy" ? "privy" : "steward-local";
        const dmPubHex =
          typeof raw.deviceDmPublicKeyHex === "string" &&
          isValidX25519PubHex(raw.deviceDmPublicKeyHex)
            ? raw.deviceDmPublicKeyHex.toLowerCase()
            : null;

        const record: UserRecord = {
          userId,
          handle: normalizedHandle,
          displayName:
            typeof raw.displayName === "string" && raw.displayName.trim().length > 0
              ? raw.displayName.trim().slice(0, 48)
              : defaultDisplayName(normalizedHandle),
          provider,
          ...(typeof raw.privyDid === "string" && raw.privyDid.trim().length > 0
            ? { privyDid: raw.privyDid.trim() }
            : {}),
          ...(typeof raw.privySolanaAddress === "string" &&
          isValidSolanaPubkey(raw.privySolanaAddress.trim())
            ? { privySolanaAddress: raw.privySolanaAddress.trim() }
            : {}),
          ...(typeof raw.email === "string" && raw.email.trim().length > 0
            ? { email: raw.email.trim().slice(0, 120) }
            : {}),
          avatarHue:
            typeof raw.avatarHue === "number" && Number.isFinite(raw.avatarHue)
              ? Math.abs(Math.round(raw.avatarHue)) % 360
              : hashToHue(normalizedHandle),
          ...(typeof raw.avatarUrl === "string" && raw.avatarUrl.length > 0
            ? { avatarUrl: raw.avatarUrl }
            : {}),
          deviceDmPublicKeyHex: dmPubHex,
          ...(typeof raw.acceptedTermsAt === "string" && raw.acceptedTermsAt.trim().length > 0
            ? { acceptedTermsAt: raw.acceptedTermsAt }
            : {}),
          createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
        };

        this.usersById.set(userId, record);
        this.userIdByHandle.set(normalizedHandle, userId);
        if (record.privyDid) {
          this.userIdByPrivyDid.set(record.privyDid, userId);
        }
      }
    }

    if (parsed.sessionsByToken && typeof parsed.sessionsByToken === "object") {
      for (const [key, raw] of Object.entries(parsed.sessionsByToken)) {
        if (!raw || typeof raw !== "object") continue;
        const token = typeof raw.token === "string" && raw.token ? raw.token : key;
        const userId = typeof raw.userId === "string" ? raw.userId : "";
        if (!token || !userId || !this.usersById.has(userId)) continue;
        this.sessionsByToken.set(token, {
          token,
          userId,
          createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
        });
      }
    }
  }

  private persistToDisk(): void {
    if (!this.dataFilePath) return;
    const payload: PersistedAuthState = {
      version: 1,
      usersById: Object.fromEntries(this.usersById.entries()),
      sessionsByToken: Object.fromEntries(this.sessionsByToken.entries()),
    };
    writeJsonFileAtomic(this.dataFilePath, payload, { mode: 0o600 });
  }

  public isUserOnline(userId: string): boolean {
    return this.activeUserIdsInProcess.has(userId);
  }

  public getPrivyAppId(): string | null {
    const raw =
      this.explicitPrivyAppId !== undefined ? this.explicitPrivyAppId : process.env.PRIVY_APP_ID;
    return raw && raw.trim().length > 0 ? raw.trim() : null;
  }

  private getPrivyAppSecret(): string | null {
    const raw =
      this.explicitPrivyAppSecret !== undefined
        ? this.explicitPrivyAppSecret
        : process.env.PRIVY_APP_SECRET;
    return raw && raw.trim().length > 0 ? raw.trim() : null;
  }

  public isPrivyEnabled(): boolean {
    return this.getPrivyAppId() !== null;
  }

  public isHandleLoginEnabled(): boolean {
    if (this.explicitAllowHandleLogin !== undefined) {
      return this.explicitAllowHandleLogin;
    }
    if (!this.isPrivyEnabled()) {
      return true;
    }
    return process.env.FOREVER_ALLOW_HANDLE_LOGIN === "true";
  }

  private issueSession(user: UserRecord): {
    ok: true;
    token: string;
    user: UserRecord;
    session: AuthSessionView;
    billing: BillingUsageResponse;
  } {
    const token = `iqs_${crypto.randomBytes(24).toString("hex")}`;
    this.sessionsByToken.set(token, {
      token,
      userId: user.userId,
      createdAt: new Date().toISOString(),
    });
    this.activeUserIdsInProcess.add(user.userId);
    this.persistToDisk();
    const billing = this.billing.getUsage(user.userId);
    const session = this.toSessionView(user, billing);
    return { ok: true, token, user, session, billing };
  }

  public createOrSignIn(req: {
    handle: string;
    displayName?: string;
    email?: string;
    dmPublicKeyHex?: string;
  }):
    | {
        ok: true;
        token: string;
        user: UserRecord;
        session: AuthSessionView;
        billing: BillingUsageResponse;
      }
    | { ok: false; statusCode: number; error: string } {
    const handle = normalizeHandle(typeof req.handle === "string" ? req.handle : "");
    if (!handle) {
      return {
        ok: false,
        statusCode: 400,
        error: "Choose a valid handle (2 to 24 letters, numbers, dots, underscores, or hyphens).",
      };
    }

    if (req.dmPublicKeyHex !== undefined && !isValidX25519PubHex(req.dmPublicKeyHex)) {
      return {
        ok: false,
        statusCode: 400,
        error: "Invalid dmPublicKeyHex (expected 64-character hex X25519 public key).",
      };
    }

    let user: UserRecord;
    const existingId = this.userIdByHandle.get(handle);
    if (existingId && this.usersById.has(existingId)) {
      user = this.usersById.get(existingId)!;
      if (user.provider === "privy") {
        return {
          ok: false,
          statusCode: 403,
          error:
            "This handle belongs to a verified account. Sign in with Apple, Google, or Email.",
        };
      }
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
          : defaultDisplayName(handle);

      user = {
        userId,
        handle,
        displayName: cleanName,
        provider: "steward-local",
        email: typeof req.email === "string" ? req.email.trim().slice(0, 120) : undefined,
        avatarHue: hashToHue(handle),
        deviceDmPublicKeyHex: req.dmPublicKeyHex ? req.dmPublicKeyHex.toLowerCase() : null,
        createdAt: new Date().toISOString(),
      };
      this.usersById.set(userId, user);
      this.userIdByHandle.set(handle, userId);

      this.steward.provisionUserVault(userId, handle, null);
      this.billing.initializeUser(userId, null);
    }

    return this.issueSession(user);
  }

  public async signInWithPrivy(input: {
    token: string;
    handle?: string;
    displayName?: string;
    solanaAddress?: string;
    dmPublicKeyHex?: string;
  }): Promise<
    | {
        ok: true;
        token: string;
        user: UserRecord;
        session: AuthSessionView;
        billing: BillingUsageResponse;
      }
    | { ok: false; statusCode: number; error: string }
  > {
    const appId = this.getPrivyAppId();
    if (!appId) {
      return {
        ok: false,
        statusCode: 503,
        error: "Privy sign-in is not enabled on this server yet.",
      };
    }

    const rawToken = typeof input.token === "string" ? input.token.trim() : "";
    if (!rawToken) {
      return { ok: false, statusCode: 400, error: "Missing Privy JWT token." };
    }

    if (input.dmPublicKeyHex !== undefined && !isValidX25519PubHex(input.dmPublicKeyHex)) {
      return {
        ok: false,
        statusCode: 400,
        error: "Invalid dmPublicKeyHex (expected 64-character hex X25519 public key).",
      };
    }

    if (
      input.solanaAddress !== undefined &&
      input.solanaAddress.trim().length > 0 &&
      !isValidSolanaPubkey(input.solanaAddress.trim())
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: "Invalid Solana wallet address.",
      };
    }

    const verified = await verifyPrivyJwt(rawToken, {
      appId,
      jwksUrl: this.explicitPrivyJwksUrl || undefined,
    });
    if (!verified.ok) {
      return { ok: false, statusCode: 401, error: verified.error };
    }

    let linkedSolanaAddress = verified.solanaAddress;
    if (!linkedSolanaAddress) {
      const appSecret = this.getPrivyAppSecret();
      if (appSecret) {
        linkedSolanaAddress = await fetchPrivyUserSolanaWallet(verified.sub, appId, appSecret);
      }
    }

    let user: UserRecord | undefined;
    const existingByDid = this.userIdByPrivyDid.get(verified.sub);
    if (existingByDid) {
      user = this.usersById.get(existingByDid);
    }

    if (user) {
      if (input.displayName && input.displayName.trim().length > 0) {
        user.displayName = input.displayName.trim().slice(0, 48);
      }
      if (input.dmPublicKeyHex && isValidX25519PubHex(input.dmPublicKeyHex)) {
        user.deviceDmPublicKeyHex = input.dmPublicKeyHex.toLowerCase();
      }
      if (linkedSolanaAddress) {
        user.privySolanaAddress = linkedSolanaAddress;
        this.steward.linkPrivySolanaAddress(user.userId, linkedSolanaAddress);
      }
      return this.issueSession(user);
    }

    let handle: string | null = null;
    if (typeof input.handle === "string" && input.handle.trim().length > 0) {
      handle = normalizeHandle(input.handle);
      if (!handle) {
        return {
          ok: false,
          statusCode: 400,
          error: "Choose a valid handle (2 to 24 letters, numbers, dots, underscores, or hyphens).",
        };
      }
      if (this.userIdByHandle.has(handle)) {
        return {
          ok: false,
          statusCode: 409,
          error: `Handle ${handle} is already claimed.`,
        };
      }
    } else {
      const suffix = sha256Hex(verified.sub).slice(0, 8);
      handle = `@u_${suffix}`;
    }

    const userId = `usr_${crypto.randomBytes(10).toString("hex")}`;
    const cleanName =
      typeof input.displayName === "string" && input.displayName.trim().length > 0
        ? input.displayName.trim().slice(0, 48)
        : defaultDisplayName(handle);

    user = {
      userId,
      handle,
      displayName: cleanName,
      provider: "privy",
      privyDid: verified.sub,
      ...(linkedSolanaAddress ? { privySolanaAddress: linkedSolanaAddress } : {}),
      email: verified.email,
      avatarHue: hashToHue(handle),
      deviceDmPublicKeyHex: input.dmPublicKeyHex ? input.dmPublicKeyHex.toLowerCase() : null,
      createdAt: new Date().toISOString(),
    };

    this.usersById.set(userId, user);
    this.userIdByHandle.set(handle, userId);
    this.userIdByPrivyDid.set(verified.sub, userId);

    this.steward.provisionUserVault(userId, handle, null, linkedSolanaAddress);
    this.billing.initializeUser(userId, null);

    return this.issueSession(user);
  }

  public getUserFromRequest(req: IncomingMessage, url?: URL): UserRecord | null {
    const token = extractSessionToken(req, url);
    if (!token) return null;
    const sess = this.sessionsByToken.get(token);
    if (!sess) return null;
    const user = this.usersById.get(sess.userId) || null;
    if (user) {
      this.activeUserIdsInProcess.add(user.userId);
    }
    return user;
  }

  public revokeRequestSession(req: IncomingMessage): void {
    const token = extractSessionToken(req);
    if (token) {
      const existing = this.sessionsByToken.get(token);
      if (this.sessionsByToken.delete(token)) {
        if (existing) {
          let hasOtherSession = false;
          for (const sess of this.sessionsByToken.values()) {
            if (sess.userId === existing.userId) {
              hasOtherSession = true;
              break;
            }
          }
          if (!hasOtherSession) {
            this.activeUserIdsInProcess.delete(existing.userId);
          }
        }
        this.persistToDisk();
      }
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
    this.persistToDisk();
    return user;
  }

  public updateUserProfileMeta(
    userId: string,
    patch: {
      displayName?: string;
      avatarHue?: number;
      avatarUrl?: string | null;
      acceptedTermsAt?: string;
    },
  ): UserRecord | null {
    const user = this.usersById.get(userId);
    if (!user) return null;
    let changed = false;
    if (typeof patch.displayName === "string" && patch.displayName.trim().length > 0) {
      const nextName = patch.displayName.trim().slice(0, 48);
      if (user.displayName !== nextName) {
        user.displayName = nextName;
        changed = true;
      }
    }
    if (
      typeof patch.avatarHue === "number" &&
      Number.isFinite(patch.avatarHue) &&
      patch.avatarHue >= 0 &&
      patch.avatarHue <= 360
    ) {
      const nextHue = Math.round(patch.avatarHue) % 360;
      if (user.avatarHue !== nextHue) {
        user.avatarHue = nextHue;
        changed = true;
      }
    }
    if (patch.avatarUrl !== undefined) {
      const nextAvatar = patch.avatarUrl ? patch.avatarUrl : undefined;
      if (user.avatarUrl !== nextAvatar) {
        user.avatarUrl = nextAvatar;
        changed = true;
      }
    }
    if (typeof patch.acceptedTermsAt === "string" && patch.acceptedTermsAt.trim().length > 0) {
      if (user.acceptedTermsAt !== patch.acceptedTermsAt) {
        user.acceptedTermsAt = patch.acceptedTermsAt;
        changed = true;
      }
    }
    if (changed) {
      this.persistToDisk();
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

  public getEffectiveSolanaAddress(user: UserRecord): string {
    if (user.privySolanaAddress) return user.privySolanaAddress;
    const vault = this.steward.getVault(user.userId);
    return vault?.linkedPrivySolanaAddress || vault?.solanaAddress || "";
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
      ...(user.acceptedTermsAt ? { acceptedTermsAt: user.acceptedTermsAt } : {}),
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

    return {
      steward: {
        mode: this.steward.getMode(),
        endpoint: this.steward.getEndpointLabel(),
        vaultId: vault.vaultId,
        keyStorage: "aes-256-gcm-sealed",
        plaintextKeysExposed: false,
        solanaAddress: vault.linkedPrivySolanaAddress || vault.solanaAddress,
        ...(user.privyDid ? { privyDid: user.privyDid } : {}),
        ed25519PublicKeyHex: vault.ed25519PublicKeyHex,
        x25519PublicKeyHex: vault.x25519PublicKeyHex,
        deviceDmPublicKeyHex: this.getEffectiveDmPublicKeyHex(user),
        createdAt: vault.createdAt,
      },
      policy: vault.policy,
      treasurySponsor: {
        feePayerAddress: this.relayer.sponsorAddress,
        userSolBalanceRequired: 0,
        mode: this.relayer.getMode(),
        broadcastToMainnet: this.relayer.isBroadcastConfigured(),
      },
      auditSummary: {
        totalEntries: entries.length,
        approvedCount,
        blockedCount,
        allSignaturesValid: verifyStewardAuditChain(entries),
        policyAuthorityPublicKeyHex: this.steward.authorityPublicKeyHex,
      },
      recentAudit: [...entries].reverse().slice(0, 50),
    };
  }
}
