import crypto from "node:crypto";
import { isValidSolanaPubkey } from "./base58.js";

/**
 * Zero-dependency Privy ES256 JWKS JWT verification using native Node.js crypto.
 * Validates alg === "ES256", iss === "privy.io", aud === PRIVY_APP_ID, exp, nbf,
 * and resolves the user's embedded Solana wallet from token claims or Privy Users API.
 */

const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;
const JWKS_FORCE_REFRESH_COOLDOWN_MS = 60 * 1000;

const jwksCache = new Map<string, { keys: crypto.JsonWebKey[]; fetchedAt: number }>();

export function clearPrivyJwksCache(): void {
  jwksCache.clear();
}

function decodeBase64Url(segment: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new Error("Invalid base64url encoding");
  }
  const padded = segment.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const normalized = mod === 0 ? padded : padded + "=".repeat(4 - mod);
  return Buffer.from(normalized, "base64");
}

function parseJsonSegment(segment: string): Record<string, unknown> {
  const parsed = JSON.parse(decodeBase64Url(segment).toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("JWT segment must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function extractSolanaWalletFromLinkedAccounts(raw: unknown): string | null {
  let accounts: unknown = raw;
  if (typeof raw === "string") {
    try {
      accounts = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(accounts)) return null;

  for (const item of accounts) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const type = typeof rec.type === "string" ? rec.type.toLowerCase() : "";
    const chainType =
      typeof rec.chain_type === "string"
        ? rec.chain_type.toLowerCase()
        : typeof rec.chainType === "string"
          ? rec.chainType.toLowerCase()
          : "";
    const address = typeof rec.address === "string" ? rec.address.trim() : "";
    if (type === "wallet" && chainType === "solana" && isValidSolanaPubkey(address)) {
      return address;
    }
  }
  return null;
}

async function loadJwksKeys(jwksUrl: string, forceRefresh = false): Promise<crypto.JsonWebKey[]> {
  const now = Date.now();
  const cached = jwksCache.get(jwksUrl);
  if (cached) {
    const ttl = forceRefresh ? JWKS_FORCE_REFRESH_COOLDOWN_MS : JWKS_CACHE_TTL_MS;
    if (now - cached.fetchedAt < ttl) {
      return cached.keys;
    }
  }

  const res = await fetch(jwksUrl, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw new Error(`Privy JWKS endpoint returned HTTP ${res.status}`);
  }
  const body = (await res.json()) as { keys?: unknown };
  if (!Array.isArray(body.keys)) {
    throw new Error("Privy JWKS response missing keys array");
  }
  const keys = body.keys.filter(
    (k): k is crypto.JsonWebKey =>
      Boolean(k) &&
      typeof k === "object" &&
      (k as Record<string, unknown>).kty === "EC" &&
      (k as Record<string, unknown>).crv === "P-256",
  );
  jwksCache.set(jwksUrl, { keys, fetchedAt: now });
  return keys;
}

export async function verifyPrivyJwt(
  token: string,
  options: {
    appId: string;
    jwksUrl?: string;
    nowSeconds?: number;
  },
): Promise<
  | {
      ok: true;
      sub: string;
      appId: string;
      exp: number;
      solanaAddress: string | null;
      email?: string;
    }
  | { ok: false; error: string }
> {
  const appId = options.appId.trim();
  if (!appId) {
    return { ok: false, error: "Privy appId is not configured" };
  }

  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    return { ok: false, error: "Malformed Privy JWT" };
  }

  const [headerB64, payloadB64, sigB64] = parts;
  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  let sigBytes: Buffer;
  try {
    header = parseJsonSegment(headerB64);
    payload = parseJsonSegment(payloadB64);
    sigBytes = decodeBase64Url(sigB64);
  } catch {
    return { ok: false, error: "Unable to decode Privy JWT segments" };
  }

  if (header.alg !== "ES256") {
    return { ok: false, error: "Unsupported Privy JWT algorithm (expected ES256)" };
  }
  if (sigBytes.length !== 64) {
    return { ok: false, error: "Invalid ES256 JWT signature length" };
  }

  if (payload.iss !== "privy.io") {
    return { ok: false, error: "Invalid Privy JWT issuer (expected privy.io)" };
  }

  const audMatch =
    payload.aud === appId ||
    (Array.isArray(payload.aud) && payload.aud.includes(appId));
  if (!audMatch) {
    return { ok: false, error: "Privy JWT audience does not match PRIVY_APP_ID" };
  }

  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!sub) {
    return { ok: false, error: "Privy JWT missing subject claim" };
  }

  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= nowSeconds) {
    return { ok: false, error: "Privy JWT has expired" };
  }
  if (typeof payload.nbf === "number" && Number.isFinite(payload.nbf) && payload.nbf > nowSeconds + 60) {
    return { ok: false, error: "Privy JWT is not yet valid" };
  }

  const jwksUrl =
    options.jwksUrl?.trim() ||
    `https://auth.privy.io/api/v1/apps/${encodeURIComponent(appId)}/jwks.json`;
  const kid = typeof header.kid === "string" && header.kid.trim().length > 0 ? header.kid.trim() : null;

  let keys: crypto.JsonWebKey[];
  try {
    keys = await loadJwksKeys(jwksUrl, false);
    if (kid && !keys.some((k) => k.kid === kid)) {
      keys = await loadJwksKeys(jwksUrl, true);
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to fetch Privy JWKS",
    };
  }

  const candidates = kid ? keys.filter((k) => k.kid === kid) : keys;
  if (candidates.length === 0) {
    return { ok: false, error: "No matching ES256 verification key found in Privy JWKS" };
  }

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
  let verified = false;
  for (const jwk of candidates) {
    try {
      const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
      if (
        crypto.verify(
          "sha256",
          signingInput,
          { key: publicKey, dsaEncoding: "ieee-p1363" },
          sigBytes,
        )
      ) {
        verified = true;
        break;
      }
    } catch {
      // Try next JWK candidate
    }
  }

  if (!verified) {
    return { ok: false, error: "Invalid Privy JWT signature" };
  }

  const solanaAddress = extractSolanaWalletFromLinkedAccounts(payload.linked_accounts);
  const email = typeof payload.email === "string" ? payload.email.trim() : undefined;

  return {
    ok: true,
    sub,
    appId,
    exp: payload.exp,
    solanaAddress,
    email,
  };
}

export async function fetchPrivyUserSolanaWallet(
  privyDid: string,
  appId: string,
  appSecret: string,
): Promise<string | null> {
  if (!appId.trim() || !appSecret.trim()) return null;
  try {
    const basic = Buffer.from(`${appId.trim()}:${appSecret.trim()}`, "utf8").toString("base64");
    const res = await fetch(
      `https://auth.privy.io/api/v1/users/${encodeURIComponent(privyDid)}`,
      {
        headers: {
          Authorization: `Basic ${basic}`,
          "privy-app-id": appId.trim(),
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { linked_accounts?: unknown };
    return extractSolanaWalletFromLinkedAccounts(data.linked_accounts);
  } catch {
    return null;
  }
}
