import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CrowdfundPool } from "../shared/types.js";
import {
  AuthService,
  clearSessionCookie,
  extractBearerToken,
  setSessionCookie,
} from "./auth.js";
import {
  BillingEngine,
  verifyStripeWebhookSignature,
  type StripeWebhookEventPayload,
} from "./billing.js";
import { ChatService } from "./chat.js";
import { CreatorEarningsService } from "./earnings.js";
import { FeedService } from "./feed.js";
import { CrowdfundPoolService } from "./pools.js";
import { ProfileService } from "./profiles.js";
import { GaslessSponsorRelayer } from "./relayer.js";
import { StewardPolicyEngine, verifyStewardAuditChain } from "./steward.js";
import { VaultService } from "./vault.js";
import { WatchService } from "./watch.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = __dirname.endsWith(path.join("dist", "server"))
  ? path.resolve(__dirname, "..", "..")
  : path.resolve(__dirname, "..");

const MAX_JSON_BODY_BYTES = 8 * 1024 * 1024;
const DEFAULT_WRITE_RPM = 90;
const RATE_LIMIT_WINDOW_MS = 60_000;

const STATIC_MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

async function readRawBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_JSON_BODY_BYTES) {
      const err = new Error("Payload too large");
      (err as Error & { statusCode?: number }).statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  return total === 0 ? Buffer.alloc(0) : Buffer.concat(chunks);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const rawBuf = await readRawBody(req);
  if (rawBuf.length === 0) return {};
  const raw = rawBuf.toString("utf8").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      const err = new Error("Request body must be a JSON object");
      (err as Error & { statusCode?: number }).statusCode = 400;
      throw err;
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof Error && (err as Error & { statusCode?: number }).statusCode) {
      throw err;
    }
    const invalid = new Error("Invalid JSON body");
    (invalid as Error & { statusCode?: number }).statusCode = 400;
    throw invalid;
  }
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function createSlidingWindowRateLimiter(maxRequestsPerMinute: number) {
  const buckets = new Map<string, number[]>();

  return function checkLimit(clientIp: string, now = Date.now()): {
    allowed: boolean;
    retryAfterSeconds: number;
  } {
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    const existing = buckets.get(clientIp);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length >= maxRequestsPerMinute) {
      buckets.set(clientIp, active);
      const oldestMs = active[0] ?? now;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldestMs + RATE_LIMIT_WINDOW_MS - now) / 1000),
      );
      return { allowed: false, retryAfterSeconds };
    }

    active.push(now);
    buckets.set(clientIp, active);

    if (buckets.size > 1024) {
      for (const [ip, timestamps] of buckets.entries()) {
        if (timestamps.length === 0 || timestamps[timestamps.length - 1] <= cutoff) {
          buckets.delete(ip);
        }
      }
    }

    return { allowed: true, retryAfterSeconds: 0 };
  };
}

function applySecurityHeaders(res: http.ServerResponse): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
}

function applyCors(req: http.IncomingMessage, res: http.ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && /^(https?|capacitor):\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,Range");
  res.setHeader("Access-Control-Expose-Headers", "Accept-Ranges,Content-Range,Content-Length");
}

function serveStaticWebDist(
  webDistDir: string,
  pathname: string,
  method: string,
  res: http.ServerResponse,
): void {
  if (!fs.existsSync(webDistDir)) {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    if (method === "HEAD") {
      res.end();
      return;
    }
    res.end(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Forever Backend</title></head><body style="font-family:system-ui,-apple-system,sans-serif;padding:32px;background:#0d0e12;color:#f4f5f7"><h1>Forever Backend</h1><p>API is running. Build <code>web/dist</code> to serve the mobile PWA UI here.</p><p><a href="/api/health" style="color:#60a5fa">/api/health</a> | <a href="/api/auth/config" style="color:#60a5fa">/api/auth/config</a></p></body></html>`,
    );
    return;
  }

  let safeRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  try {
    safeRel = decodeURIComponent(safeRel);
  } catch {
    res.statusCode = 400;
    res.end("Bad request");
    return;
  }

  const resolvedDist = path.resolve(webDistDir);
  let targetPath = path.resolve(resolvedDist, safeRel);
  if (targetPath !== resolvedDist && !targetPath.startsWith(resolvedDist + path.sep)) {
    res.statusCode = 403;
    res.end("Forbidden");
    return;
  }

  if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
    targetPath = path.join(resolvedDist, "index.html");
    if (!fs.existsSync(targetPath)) {
      res.statusCode = 404;
      res.end("Not found");
      return;
    }
  }

  const ext = path.extname(targetPath).toLowerCase();
  const baseName = path.basename(targetPath).toLowerCase();
  const relFromDist = path.relative(resolvedDist, targetPath).replace(/\\/g, "/");
  res.statusCode = 200;
  res.setHeader("Content-Type", STATIC_MIME_TYPES[ext] || "application/octet-stream");
  if (ext === ".html" || baseName === "sw.js") {
    res.setHeader("Cache-Control", "no-cache");
  } else if (relFromDist.startsWith("assets/")) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  } else {
    res.setHeader("Cache-Control", "public, max-age=3600");
  }
  if (method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(targetPath).pipe(res);
}

export interface CreateAppOptions {
  port?: number;
  dataDir?: string;
  vaultStorageDir?: string;
  videoDir?: string | null;
  webDistDir?: string;
  stewardVaultSecret?: string;
  remoteStewardApiUrl?: string | null;
  remoteStewardApiKey?: string | null;
  stripeSecretKey?: string | null;
  stripeWebhookSecret?: string | null;
  allowLocalTestBilling?: boolean;
  privyAppId?: string | null;
  privyAppSecret?: string | null;
  privyJwksUrl?: string | null;
  solanaRpcUrl?: string | null;
  iqSenderUrl?: string | null;
  dryRun?: boolean;
  writeRpm?: number;
}

export function createApp(options?: CreateAppOptions) {
  const port = options?.port ?? Number(process.env.PORT || 4186);
  const dryRun = options?.dryRun ?? process.env.FOREVER_DRY_RUN === "true";
  const mode = dryRun ? "local-dry-run" : "production";
  const writeRpm =
    typeof options?.writeRpm === "number" && Number.isFinite(options.writeRpm) && options.writeRpm > 0
      ? Math.floor(options.writeRpm)
      : parsePositiveInt(process.env.FOREVER_WRITE_RPM, DEFAULT_WRITE_RPM);
  const checkWriteRateLimit = createSlidingWindowRateLimiter(writeRpm);

  const resolveStripeSecretKey = (): string =>
    (options?.stripeSecretKey !== undefined
      ? options.stripeSecretKey || ""
      : process.env.STRIPE_SECRET_KEY || ""
    ).trim();

  const resolveStripeWebhookSecret = (): string =>
    (options?.stripeWebhookSecret !== undefined
      ? options.stripeWebhookSecret || ""
      : process.env.STRIPE_WEBHOOK_SECRET || ""
    ).trim();

  const isLocalTestBillingAllowed = (): boolean =>
    options?.allowLocalTestBilling !== undefined
      ? options.allowLocalTestBilling
      : process.env.FOREVER_ALLOW_LOCAL_TEST_BILLING === "true";

  const dataDir =
    options?.dataDir ||
    (options?.vaultStorageDir
      ? path.basename(options.vaultStorageDir) === "vault"
        ? path.dirname(options.vaultStorageDir)
        : options.vaultStorageDir
      : path.join(PROJECT_ROOT, "data"));
  const vaultStorageDir = options?.vaultStorageDir || path.join(dataDir, "vault");
  const webDistDir = options?.webDistDir || path.join(PROJECT_ROOT, "web", "dist");

  const steward = new StewardPolicyEngine({
    vaultSecret: options?.stewardVaultSecret,
    remoteApiUrl: options?.remoteStewardApiUrl,
    remoteApiKey: options?.remoteStewardApiKey,
  });
  const billing = new BillingEngine(steward);
  const relayer = new GaslessSponsorRelayer(steward, {
    dryRun,
    solanaRpcUrl: options?.solanaRpcUrl,
    iqSenderUrl: options?.iqSenderUrl,
  });
  const auth = new AuthService(steward, billing, relayer, {
    privyAppId: options?.privyAppId,
    privyAppSecret: options?.privyAppSecret,
    privyJwksUrl: options?.privyJwksUrl,
  });
  const watch = new WatchService({ videoDir: options?.videoDir });
  const feed = new FeedService(watch, billing, relayer, dataDir);
  const earnings = new CreatorEarningsService(billing, feed, dataDir);
  const pools = new CrowdfundPoolService(billing, {
    dataDir,
    signer: {
      async signInscription({ userId, sha256, sizeBytes }) {
        const sponsored = await relayer.sponsorCodeInAction({
          userId,
          action: "pool.inscribe",
          payloadBytes: Math.min(sizeBytes, 1024),
          contentSha256: sha256,
        });
        if (!sponsored.ok) {
          const err = new Error(sponsored.error) as Error & { statusCode?: number };
          err.statusCode = sponsored.statusCode;
          throw err;
        }
        return {
          txSignature: sponsored.receipt.txSignature,
          chunkCount: Math.max(1, Math.ceil(sizeBytes / 800)),
        };
      },
    },
  });
  const profiles = new ProfileService(auth, feed, steward, dataDir);
  const chat = new ChatService(auth, billing, steward, dataDir);
  const vault = new VaultService(vaultStorageDir, billing, relayer);

  const enrichPoolAvatars = (pool: CrowdfundPool): CrowdfundPool => {
    const creatorAvatarUrl = profiles.getAvatarUrlForHandle(pool.creatorHandle);
    return {
      ...pool,
      ...(creatorAvatarUrl ? { creatorAvatarUrl } : {}),
      topPatrons: pool.topPatrons.map((patron) => {
        const avatarUrl = profiles.getAvatarUrlForHandle(patron.handle);
        return avatarUrl ? { ...patron, avatarUrl } : patron;
      }),
    };
  };

  const handleStripeWebhook = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const webhookSecret = resolveStripeWebhookSecret();
    if (!webhookSecret) {
      sendJson(res, 501, {
        error: "Webhook verification is not configured on this server yet.",
      });
      return;
    }

    const rawBody = (await readRawBody(req)).toString("utf8");
    const sigHeaderRaw = req.headers["stripe-signature"];
    const sigHeader = Array.isArray(sigHeaderRaw) ? sigHeaderRaw[0] : sigHeaderRaw;

    const sigCheck = verifyStripeWebhookSignature(rawBody, sigHeader, webhookSecret);
    if (!sigCheck.valid) {
      sendJson(res, 401, { error: sigCheck.error || "Invalid Stripe webhook signature" });
      return;
    }

    let parsedEvent: unknown;
    try {
      parsedEvent = JSON.parse(rawBody);
    } catch {
      sendJson(res, 400, { error: "Invalid JSON payload in Stripe webhook body" });
      return;
    }

    if (!parsedEvent || typeof parsedEvent !== "object" || Array.isArray(parsedEvent)) {
      sendJson(res, 400, { error: "Stripe webhook payload must be a JSON object" });
      return;
    }

    const result = billing.processStripeWebhookEvent(parsedEvent as StripeWebhookEventPayload);
    if (!result.ok) {
      sendJson(res, result.statusCode, { error: result.error });
      return;
    }
    sendJson(res, 200, result);
  };

  const server = http.createServer(async (req, res) => {
    applySecurityHeaders(res);
    applyCors(req, res);

    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || `127.0.0.1:${port}`}`);
    const pathname = url.pathname;
    const method = (req.method || "GET").toUpperCase();

    try {
      if (!pathname.startsWith("/api/") && pathname !== "/api") {
        if (method !== "GET" && method !== "HEAD") {
          sendJson(res, 405, { error: "Method not allowed" });
          return;
        }
        serveStaticWebDist(webDistDir, pathname, method, res);
        return;
      }

      if (method === "POST" || method === "PUT") {
        const clientIp = req.socket.remoteAddress || "unknown";
        const limit = checkWriteRateLimit(clientIp);
        if (!limit.allowed) {
          res.setHeader("Retry-After", String(limit.retryAfterSeconds));
          sendJson(res, 429, {
            error: "Too many write requests. Please try again shortly.",
            retryAfterSeconds: limit.retryAfterSeconds,
          });
          return;
        }
      }

      // Health
      if (pathname === "/api/health" && method === "GET") {
        sendJson(res, 200, {
          ok: true,
          service: "forever",
          mode,
          dryRun,
          mainnetBroadcast: relayer.isBroadcastConfigured(),
          privyEnabled: auth.isPrivyEnabled(),
          billingEnabled: resolveStripeSecretKey().length > 0,
          localBillingEnabled: isLocalTestBillingAllowed(),
          port,
          stewardMode: steward.getMode(),
          stripeWebhookConfigured: resolveStripeWebhookSecret().length > 0,
          gatewayConnected: watch.isGatewayReachable() || feed.isGatewayReachable(),
          time: new Date().toISOString(),
        });
        return;
      }

      // Auth & Config
      if (pathname === "/api/auth/config" && method === "GET") {
        sendJson(res, 200, {
          privyEnabled: auth.isPrivyEnabled(),
          privyAppId: auth.getPrivyAppId(),
          billingEnabled: resolveStripeSecretKey().length > 0,
          localBillingEnabled: isLocalTestBillingAllowed(),
          broadcastEnabled: relayer.isBroadcastConfigured(),
        });
        return;
      }

      if (pathname === "/api/auth/session" && method === "GET") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 200, { authenticated: false, session: null, billing: null });
          return;
        }
        const usage = billing.getUsage(user.userId);
        sendJson(res, 200, {
          authenticated: true,
          session: auth.toSessionView(user, usage),
          billing: usage,
        });
        return;
      }

      if (pathname === "/api/auth/session" && method === "POST") {
        const body = await readJsonBody(req);
        const result = auth.createOrSignIn({
          handle: typeof body.handle === "string" ? body.handle : "",
          displayName: typeof body.displayName === "string" ? body.displayName : undefined,
          email: typeof body.email === "string" ? body.email : undefined,
          dmPublicKeyHex: typeof body.dmPublicKeyHex === "string" ? body.dmPublicKeyHex : undefined,
        });
        if (!result.ok) {
          sendJson(res, 400, { error: result.error });
          return;
        }
        profiles.ensureProfileForUser(result.user);
        setSessionCookie(res, result.token);
        sendJson(res, 201, {
          token: result.token,
          session: auth.toSessionView(result.user, result.billing),
          billing: result.billing,
        });
        return;
      }

      if (pathname === "/api/auth/privy" && method === "POST") {
        const body = await readJsonBody(req);
        const privyToken =
          (typeof body.identityToken === "string" && body.identityToken) ||
          (typeof body.accessToken === "string" && body.accessToken) ||
          (typeof body.token === "string" && body.token) ||
          extractBearerToken(req) ||
          "";
        const result = await auth.signInWithPrivy({
          token: privyToken,
          handle: typeof body.handle === "string" ? body.handle : undefined,
          displayName: typeof body.displayName === "string" ? body.displayName : undefined,
          solanaAddress: typeof body.solanaAddress === "string" ? body.solanaAddress : undefined,
          dmPublicKeyHex: typeof body.dmPublicKeyHex === "string" ? body.dmPublicKeyHex : undefined,
        });
        if (!result.ok) {
          sendJson(res, result.statusCode, { error: result.error });
          return;
        }
        profiles.ensureProfileForUser(result.user);
        setSessionCookie(res, result.token);
        sendJson(res, 201, {
          token: result.token,
          session: auth.toSessionView(result.user, result.billing),
          billing: result.billing,
        });
        return;
      }

      if (pathname === "/api/auth/logout" && method === "POST") {
        auth.revokeRequestSession(req);
        clearSessionCookie(res);
        sendJson(res, 200, { ok: true });
        return;
      }

      // Account Advanced & Steward Audit
      if (pathname === "/api/account/advanced" && method === "GET") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to view account details" });
          return;
        }
        sendJson(res, 200, auth.getAccountAdvanced(user));
        return;
      }

      if (pathname === "/api/account/advanced/export-encrypted" && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to export an encrypted backup" });
          return;
        }
        const body = await readJsonBody(req);
        const passphrase = typeof body.passphrase === "string" ? body.passphrase : "";
        if (passphrase.trim().length < 8) {
          sendJson(res, 400, { error: "Passphrase must be at least 8 characters" });
          return;
        }
        sendJson(res, 200, steward.exportEncryptedVaultBackup(user.userId, passphrase));
        return;
      }

      if (pathname === "/api/steward/audit" && method === "GET") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to inspect Steward audit log" });
          return;
        }
        const vaultRec = steward.getVault(user.userId);
        const entries = steward.getAuditLog(user.userId);
        sendJson(res, 200, {
          entries: [...entries].reverse(),
          verified: verifyStewardAuditChain(entries),
          policy: vaultRec?.policy || null,
          policyAuthorityPublicKeyHex: steward.authorityPublicKeyHex,
        });
        return;
      }

      if (pathname === "/api/steward/evaluate" && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to evaluate Steward policy" });
          return;
        }
        const body = await readJsonBody(req);
        const result = await steward.evaluatePolicy({
          userId: user.userId,
          action: typeof body.action === "string" && body.action ? body.action : "policy.check",
          programId: typeof body.programId === "string" ? body.programId : "",
          estimatedRentLamports:
            typeof body.estimatedRentLamports === "number" ? body.estimatedRentLamports : 0,
          lamportsTransfer:
            typeof body.lamportsTransfer === "number" ? body.lamportsTransfer : 0,
          recordSpend: false,
        });
        sendJson(res, result.allowed ? 200 : 403, result);
        return;
      }

      // Billing & Real Stripe Checkout / Webhooks
      if (pathname === "/api/billing/plans" && method === "GET") {
        sendJson(res, 200, billing.getPlansResponse());
        return;
      }

      if (pathname === "/api/billing/usage" && method === "GET") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to view your Forever usage" });
          return;
        }
        sendJson(res, 200, billing.getUsage(user.userId));
        return;
      }

      if (pathname === "/api/billing/checkout" && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in before starting checkout" });
          return;
        }
        const body = await readJsonBody(req);
        const origin =
          (typeof req.headers.origin === "string" && /^https?:\/\//i.test(req.headers.origin)
            ? req.headers.origin
            : null) || `${url.protocol}//${url.host}`;
        const result = await billing.createStripeCheckoutSession(
          user.userId,
          {
            planId: typeof body.planId === "string" ? body.planId : undefined,
            packId: typeof body.packId === "string" ? body.packId : undefined,
            successUrl:
              typeof body.successUrl === "string" && body.successUrl.trim()
                ? body.successUrl.trim()
                : `${origin}/?checkout=success`,
            cancelUrl:
              typeof body.cancelUrl === "string" && body.cancelUrl.trim()
                ? body.cancelUrl.trim()
                : `${origin}/?checkout=cancel`,
          },
          resolveStripeSecretKey(),
        );
        if (!result.ok) {
          sendJson(res, result.statusCode, { error: result.error });
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      if (
        (pathname === "/api/billing/apple-pay" || pathname === "/api/billing/topup") &&
        method === "POST"
      ) {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in required" });
          return;
        }
        if (!isLocalTestBillingAllowed()) {
          sendJson(res, 503, {
            error: "Subscriptions are not enabled on this server yet.",
          });
          return;
        }
        const body = await readJsonBody(req);
        const result = billing.applyLocalTestBilling(user.userId, {
          planId: pathname === "/api/billing/apple-pay" && typeof body.planId === "string" ? body.planId : undefined,
          packId: pathname === "/api/billing/topup" && typeof body.packId === "string" ? body.packId : undefined,
        });
        if (!result.ok) {
          sendJson(res, 400, { error: result.error });
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/api/billing/extra-usage" && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to update Extra Usage preferences" });
          return;
        }
        const body = await readJsonBody(req);
        if (typeof body.enabled !== "boolean") {
          sendJson(res, 400, { error: "Expected boolean field 'enabled'" });
          return;
        }
        sendJson(res, 200, { ok: true, usage: billing.setAutoUseExtraCredits(user.userId, body.enabled) });
        return;
      }

      if (
        (pathname === "/api/webhooks/stripe" || pathname === "/api/billing/webhook/stripe") &&
        method === "POST"
      ) {
        await handleStripeWebhook(req, res);
        return;
      }

      // Live Feed
      if (pathname === "/api/feed" && method === "GET") {
        const user = auth.getUserFromRequest(req, url);
        const filter = url.searchParams.get("filter") === "media" ? "media" : "all";
        const rawLimit = url.searchParams.get("limit");
        const parsedLimit = rawLimit ? parsePositiveInt(rawLimit, 0) : 0;
        const limit = parsedLimit > 0 ? Math.min(parsedLimit, 250) : undefined;
        const forceRefresh = url.searchParams.get("refresh") === "1";
        sendJson(res, 200, await feed.getFeed(user, { filter, limit, forceRefresh }));
        return;
      }

      if (pathname === "/api/feed" && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to save a post forever" });
          return;
        }
        const body = await readJsonBody(req);
        const created = await feed.createPost(user, {
          body: typeof body.body === "string" ? body.body : "",
          tag: typeof body.tag === "string" ? body.tag : undefined,
          mediaUrl: typeof body.mediaUrl === "string" ? body.mediaUrl : undefined,
        });
        if (!created.ok) {
          sendJson(res, created.statusCode, { error: created.error });
          return;
        }
        sendJson(res, 201, {
          post: created.post,
          usage: created.usage,
          receipt: created.receipt,
        });
        return;
      }

      const likeMatch = pathname.match(/^\/api\/feed\/([^/]+)\/like$/);
      if (likeMatch && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        const actorKey = user?.userId || req.socket.remoteAddress || "guest";
        const isSubscriber = user ? billing.isActiveSubscriber(user.userId) : false;
        sendJson(
          res,
          200,
          feed.toggleLike(decodeURIComponent(likeMatch[1]), actorKey, user?.handle, isSubscriber),
        );
        return;
      }

      const boostMatch = pathname.match(/^\/api\/feed\/([^/]+)\/boost$/);
      if (boostMatch && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to boost a post" });
          return;
        }
        const body = await readJsonBody(req);
        const result = await earnings.boostPost(
          user,
          decodeURIComponent(boostMatch[1]),
          body.amountCents,
        );
        if (!result.ok) {
          sendJson(res, result.statusCode, {
            error: result.error,
            ...(result.requiredCents !== undefined
              ? { requiredCents: result.requiredCents, availableCents: result.availableCents }
              : {}),
          });
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      // Creator Earnings
      if (pathname === "/api/earnings/me" && method === "GET") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to view your creator earnings" });
          return;
        }
        sendJson(res, 200, await earnings.getEarningsForUser(user));
        return;
      }

      if (pathname === "/api/earnings/claim" && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to claim creator earnings" });
          return;
        }
        const claimed = await earnings.claimEarnings(user);
        if (!claimed.ok) {
          sendJson(res, claimed.statusCode, { error: claimed.error });
          return;
        }
        sendJson(res, 200, claimed);
        return;
      }

      // Crowdfund Pools
      if (pathname === "/api/pools" && method === "GET") {
        const viewer = auth.getUserFromRequest(req, url);
        const list = pools.listPools(viewer?.userId).map(enrichPoolAvatars);
        sendJson(res, 200, { pools: list, count: list.length });
        return;
      }

      if (pathname === "/api/pools" && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to create a crowdfund pool" });
          return;
        }
        const body = await readJsonBody(req);
        const created = pools.createPool(
          { userId: user.userId, handle: user.handle, displayName: user.displayName },
          {
            title: typeof body.title === "string" ? body.title : "",
            description: typeof body.description === "string" ? body.description : "",
            category: typeof body.category === "string" ? body.category : undefined,
            fileSizeMb: body.fileSizeMb as number,
            deadlineHours:
              body.deadlineHours !== undefined ? (body.deadlineHours as number) : undefined,
            contentSha256:
              typeof body.contentSha256 === "string" ? body.contentSha256 : undefined,
          },
        );
        if (!created.ok) {
          sendJson(res, created.statusCode, { error: created.error });
          return;
        }
        sendJson(res, 201, {
          ok: true,
          pool: enrichPoolAvatars(created.pool),
          quote: created.quote,
        });
        return;
      }

      const poolPledgeMatch = pathname.match(/^\/api\/pools\/([^/]+)\/pledge$/);
      if (poolPledgeMatch && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to pledge to a pool" });
          return;
        }
        const body = await readJsonBody(req);
        const result = await pools.pledgeToPool(
          { userId: user.userId, handle: user.handle, displayName: user.displayName },
          decodeURIComponent(poolPledgeMatch[1]),
          body.amountCents as number,
        );
        if (!result.ok) {
          sendJson(res, result.statusCode, { error: result.error });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          pool: enrichPoolAvatars(result.pool),
          pledge: result.pledge,
          chargedCents: result.chargedCents,
          requestedCents: result.requestedCents,
          cappedToRemaining: result.cappedToRemaining,
          graduated: result.graduated,
          usage: billing.getUsage(user.userId),
        });
        return;
      }

      const poolWithdrawMatch = pathname.match(/^\/api\/pools\/([^/]+)\/withdraw$/);
      if (poolWithdrawMatch && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to withdraw your pledge" });
          return;
        }
        const result = pools.withdrawPledge(
          { userId: user.userId },
          decodeURIComponent(poolWithdrawMatch[1]),
        );
        if (!result.ok) {
          sendJson(res, result.statusCode, { error: result.error });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          pool: enrichPoolAvatars(result.pool),
          refundedCents: result.refundedCents,
          withdrawnPledgeIds: result.withdrawnPledgeIds,
          usage: billing.getUsage(user.userId),
        });
        return;
      }

      const poolRefundMatch = pathname.match(/^\/api\/pools\/([^/]+)\/refund$/);
      if (poolRefundMatch && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to claim an expired pool refund" });
          return;
        }
        const result = pools.claimExpiredRefund(
          { userId: user.userId },
          decodeURIComponent(poolRefundMatch[1]),
        );
        if (!result.ok) {
          sendJson(res, result.statusCode, { error: result.error });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          pool: enrichPoolAvatars(result.pool),
          refundedCents: result.refundedCents,
          refundedPledgeIds: result.refundedPledgeIds,
          usage: billing.getUsage(user.userId),
        });
        return;
      }

      const poolDetailMatch = pathname.match(/^\/api\/pools\/([^/]+)$/);
      if (poolDetailMatch && method === "GET") {
        const viewer = auth.getUserFromRequest(req, url);
        const pool = pools.getPool(decodeURIComponent(poolDetailMatch[1]), viewer?.userId);
        if (!pool) {
          sendJson(res, 404, { error: "Pool not found." });
          return;
        }
        sendJson(res, 200, { pool: enrichPoolAvatars(pool) });
        return;
      }

      // Feed Comments
      const commentsMatch = pathname.match(/^\/api\/feed\/([^/]+)\/comments$/);
      if (commentsMatch && method === "GET") {
        const user = auth.getUserFromRequest(req, url);
        const result = await feed.getComments(decodeURIComponent(commentsMatch[1]), user);
        if (!result.ok) {
          sendJson(res, result.statusCode, { error: result.error });
          return;
        }
        sendJson(res, 200, {
          post: result.post,
          comments: result.comments,
          total: result.total,
        });
        return;
      }

      if (commentsMatch && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to reply to a post" });
          return;
        }
        const body = await readJsonBody(req);
        const created = await feed.createComment(user, decodeURIComponent(commentsMatch[1]), {
          body: typeof body.body === "string" ? body.body : "",
        });
        if (!created.ok) {
          sendJson(res, created.statusCode, { error: created.error });
          return;
        }
        sendJson(res, 201, {
          comment: created.comment,
          commentsCount: created.commentsCount,
          usage: created.usage,
          receipt: created.receipt,
        });
        return;
      }

      // Live Watch & Range Video Streaming
      if (pathname === "/api/watch" && method === "GET") {
        const forceRefresh = url.searchParams.get("refresh") === "1";
        sendJson(res, 200, await watch.getWatchCatalog(forceRefresh));
        return;
      }

      const watchStreamMatch = pathname.match(/^\/api\/watch\/stream\/([^/]+)$/);
      if (watchStreamMatch && (method === "GET" || method === "HEAD")) {
        await watch.streamVideo(req, res, decodeURIComponent(watchStreamMatch[1]));
        return;
      }

      const watchPosterMatch = pathname.match(/^\/api\/watch\/poster\/([^/]+)$/);
      if (watchPosterMatch && (method === "GET" || method === "HEAD")) {
        await watch.servePoster(req, res, decodeURIComponent(watchPosterMatch[1]));
        return;
      }

      const watchImageMatch = pathname.match(/^\/api\/watch\/image\/([^/]+)$/);
      if (watchImageMatch && (method === "GET" || method === "HEAD")) {
        await watch.serveImage(req, res, decodeURIComponent(watchImageMatch[1]));
        return;
      }

      // Profiles
      if (pathname === "/api/profiles/me" && method === "PUT") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to update your profile" });
          return;
        }
        const body = await readJsonBody(req);
        if ("avatarUrl" in body && body.avatarUrl !== undefined && typeof body.avatarUrl !== "string") {
          sendJson(res, 400, { error: "Profile picture must be a valid base64 PNG, JPEG, or WebP image." });
          return;
        }
        const updated = await profiles.updateMyProfile(user, {
          displayName: typeof body.displayName === "string" ? body.displayName : undefined,
          bio: typeof body.bio === "string" ? body.bio : undefined,
          location: typeof body.location === "string" ? body.location : undefined,
          website: typeof body.website === "string" ? body.website : undefined,
          avatarHue: typeof body.avatarHue === "number" ? body.avatarHue : undefined,
          avatarUrl: "avatarUrl" in body ? (body.avatarUrl as string | undefined) : undefined,
        });
        if (!updated.ok) {
          sendJson(res, updated.statusCode, { error: updated.error });
          return;
        }
        sendJson(res, 200, {
          profile: updated.profile,
          session: updated.session,
          auditEntry: updated.auditEntry,
        });
        return;
      }

      const followMatch = pathname.match(/^\/api\/profiles\/([^/]+)\/follow$/);
      if (followMatch && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to follow profiles" });
          return;
        }
        const toggled = profiles.toggleFollow(user, decodeURIComponent(followMatch[1]));
        if (!toggled.ok) {
          sendJson(res, toggled.statusCode, { error: toggled.error });
          return;
        }
        sendJson(res, 200, {
          handle: toggled.handle,
          isFollowing: toggled.isFollowing,
          followersCount: toggled.followersCount,
          followingCount: toggled.followingCount,
        });
        return;
      }

      const profileMatch = pathname.match(/^\/api\/profiles\/([^/]+)$/);
      if (profileMatch && method === "GET") {
        const user = auth.getUserFromRequest(req, url);
        const detail = await profiles.getProfileDetail(decodeURIComponent(profileMatch[1]), user);
        if (!detail) {
          sendJson(res, 404, { error: "Profile not found" });
          return;
        }
        sendJson(res, 200, detail);
        return;
      }

      // E2E Encrypted Chat
      if (pathname === "/api/chat" && method === "GET") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to open encrypted chats" });
          return;
        }
        sendJson(res, 200, chat.getChatOverview(user));
        return;
      }

      if (pathname === "/api/chat/keys" && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to register your device encryption key" });
          return;
        }
        const body = await readJsonBody(req);
        const pubHex = typeof body.dmPublicKeyHex === "string" ? body.dmPublicKeyHex : "";
        try {
          auth.updateDeviceDmPublicKey(user.userId, pubHex);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "Invalid key" });
          return;
        }
        const overview = chat.getChatOverview(user);
        sendJson(res, 200, {
          ok: true,
          handle: user.handle,
          dmPublicKeyHex: overview.myPublicKeyHex,
          contacts: overview.contacts,
          conversations: overview.conversations,
        });
        return;
      }

      if (pathname === "/api/chat/directory" && method === "GET") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to browse contacts" });
          return;
        }
        const q = url.searchParams.get("q") || "";
        sendJson(res, 200, { users: chat.listDirectory(q, user.handle) });
        return;
      }

      if (pathname === "/api/chat/messages" && method === "GET") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to read messages" });
          return;
        }
        const peer = url.searchParams.get("peer") || "";
        const result = chat.getThreadMessages(user, peer);
        if (!result.ok) {
          sendJson(res, result.statusCode, { error: result.error });
          return;
        }
        sendJson(res, 200, { peer: result.peer, messages: result.messages });
        return;
      }

      if (pathname === "/api/chat/messages" && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to send encrypted messages" });
          return;
        }
        const body = await readJsonBody(req);
        const result = await chat.sendMessage(user, body);
        if (!result.ok) {
          sendJson(res, result.statusCode, { error: result.error });
          return;
        }
        sendJson(res, 201, {
          message: result.message,
          usage: result.usage,
          auditEntry: result.auditEntry,
        });
        return;
      }

      // Permanent Vault
      if (pathname === "/api/vault" && method === "GET") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to open your permanent vault" });
          return;
        }
        sendJson(res, 200, vault.listItems(user));
        return;
      }

      if (pathname === "/api/vault" && method === "POST") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to save items to your vault" });
          return;
        }
        const body = await readJsonBody(req);
        const uploaded = await vault.uploadItem(user, {
          kind: typeof body.kind === "string" ? body.kind : undefined,
          title: typeof body.title === "string" ? body.title : undefined,
          mime: typeof body.mime === "string" ? body.mime : undefined,
          textContent: typeof body.textContent === "string" ? body.textContent : undefined,
          dataBase64: typeof body.dataBase64 === "string" ? body.dataBase64 : undefined,
          fileName: typeof body.fileName === "string" ? body.fileName : undefined,
        });
        if (!uploaded.ok) {
          sendJson(res, uploaded.statusCode, { error: uploaded.error });
          return;
        }
        sendJson(res, 201, {
          item: uploaded.item,
          usage: uploaded.usage,
          receipt: uploaded.receipt,
        });
        return;
      }

      const rawVaultMatch = pathname.match(/^\/api\/vault\/([^/]+)\/raw$/);
      if (rawVaultMatch && method === "GET") {
        const user = auth.getUserFromRequest(req, url);
        if (!user) {
          sendJson(res, 401, { error: "Sign in to retrieve vault items" });
          return;
        }
        const raw = vault.getRawItemForUser(user, decodeURIComponent(rawVaultMatch[1]));
        if (!raw.ok) {
          sendJson(res, raw.statusCode, { error: raw.error });
          return;
        }
        res.statusCode = 200;
        res.setHeader("Content-Type", raw.item.mime);
        res.setHeader("Content-Length", String(raw.buffer.length));
        res.setHeader("ETag", `"${raw.item.sha256}"`);
        res.setHeader("X-Content-SHA256", raw.item.sha256);
        res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
        res.end(raw.buffer);
        return;
      }

      sendJson(res, 404, { error: `Route not found: ${method} ${pathname}` });
    } catch (err) {
      const statusCode =
        err instanceof Error && typeof (err as Error & { statusCode?: number }).statusCode === "number"
          ? (err as Error & { statusCode?: number }).statusCode!
          : 500;
      sendJson(res, statusCode, {
        error: err instanceof Error ? err.message : "Internal server error",
      });
    }
  });

  return {
    server,
    mode,
    dryRun,
    writeRpm,
    steward,
    billing,
    relayer,
    auth,
    watch,
    feed,
    earnings,
    pools,
    profiles,
    chat,
    vault,
  };
}
