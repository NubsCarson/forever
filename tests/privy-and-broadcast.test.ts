import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type {
  AccountAdvancedResponse,
  AuthConfigResponse,
  AuthSessionView,
  BillingUsageResponse,
  CreatorEarningsResponse,
  ProfileDetailResponse,
  StripeCheckoutResponse,
} from "../shared/types.js";
import { createApp } from "../server/app.js";
import { encodeBase58 } from "../server/base58.js";
import { clearPrivyJwksCache, verifyPrivyJwt } from "../server/privy.js";
import { GaslessSponsorRelayer, verifySerializedSolanaTx } from "../server/relayer.js";
import { StewardPolicyEngine } from "../server/steward.js";
import { creditViaStripeWebhook, signInLocalUser, TEST_STRIPE_WEBHOOK_SECRET } from "./helpers.js";

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function signEs256Jwt(
  privateKey: crypto.KeyObject,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): string {
  const headerB64 = toBase64Url(JSON.stringify(header));
  const payloadB64 = toBase64Url(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto.sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${toBase64Url(sig)}`;
}

describe("Privy ES256 JWKS Auth, Fail-Closed Stripe Checkout, Solana Broadcast & Zero-Mock Hygiene", () => {
  it("verifies real Privy ES256 JWKS JWTs, rejects invalid/expired/wrong-aud/wrong-iss tokens, and links Solana wallets", async () => {
    clearPrivyJwksCache();
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const otherKey = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = { ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "privy-kid-1", use: "sig", alg: "ES256" };

    const jwksServer = http.createServer((req, res) => {
      if (req.url === "/jwks.json") {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ keys: [jwk] }));
        return;
      }
      res.statusCode = 404;
      res.end("not found");
    });
    await new Promise<void>((resolve) => jwksServer.listen(0, "127.0.0.1", () => resolve()));
    const jwksPort = (jwksServer.address() as AddressInfo).port;
    const jwksUrl = `http://127.0.0.1:${jwksPort}/jwks.json`;

    const appId = "clp_test_forever_app_123";
    const embeddedSolana = encodeBase58(crypto.randomBytes(32));
    const nowSec = Math.floor(Date.now() / 1000);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-privy-"));
    const app = createApp({
      dataDir: tmpDir,
      privyAppId: appId,
      privyJwksUrl: jwksUrl,
      dryRun: true,
      writeRpm: 100,
    });
    const disabledApp = createApp({
      dataDir: tmpDir,
      privyAppId: null,
      dryRun: true,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    await new Promise<void>((resolve) => disabledApp.server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const disabledBase = `http://127.0.0.1:${(disabledApp.server.address() as AddressInfo).port}`;

    try {
      // 1. /api/auth/config accurately reports enabled vs disabled state
      const enabledCfg = (await fetch(`${base}/api/auth/config`).then((r) => r.json())) as AuthConfigResponse;
      assert.deepEqual(enabledCfg, {
        privyEnabled: true,
        privyAppId: appId,
        handleLoginEnabled: false,
        billingEnabled: false,
        localBillingEnabled: false,
        broadcastEnabled: false,
        portalEnabled: false,
      });

      const disabledCfg = (await fetch(`${disabledBase}/api/auth/config`).then((r) => r.json())) as AuthConfigResponse;
      assert.equal(disabledCfg.privyEnabled, false);
      assert.equal(disabledCfg.privyAppId, null);
      assert.equal(disabledCfg.handleLoginEnabled, true);
      assert.equal(disabledCfg.localBillingEnabled, false);

      // Disabled Privy endpoint fails closed with 503 and clean consumer error copy
      const disabledPost = await fetch(`${disabledBase}/api/auth/privy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "a.b.c" }),
      });
      assert.equal(disabledPost.status, 503);
      const disabledPostBody = (await disabledPost.json()) as { error: string };
      assert.equal(disabledPostBody.error.includes("PRIVY_APP_ID"), false);

      // 2. Unit-level checks for expired, wrong aud, wrong iss, bad sig, unsupported alg
      const validToken = signEs256Jwt(
        privateKey,
        { alg: "ES256", typ: "JWT", kid: "privy-kid-1" },
        {
          iss: "privy.io",
          aud: appId,
          sub: "did:privy:user_001",
          exp: nowSec + 600,
          linked_accounts: JSON.stringify([
            { type: "wallet", chain_type: "solana", address: embeddedSolana },
          ]),
        },
      );
      const validResult = await verifyPrivyJwt(validToken, { appId, jwksUrl, nowSeconds: nowSec });
      assert.equal(validResult.ok, true);
      if (validResult.ok) {
        assert.equal(validResult.sub, "did:privy:user_001");
        assert.equal(validResult.solanaAddress, embeddedSolana);
      }

      const expiredToken = signEs256Jwt(
        privateKey,
        { alg: "ES256", typ: "JWT", kid: "privy-kid-1" },
        { iss: "privy.io", aud: appId, sub: "did:privy:user_001", exp: nowSec - 10 },
      );
      const expiredResult = await verifyPrivyJwt(expiredToken, { appId, jwksUrl, nowSeconds: nowSec });
      assert.equal(expiredResult.ok, false);

      const wrongAudToken = signEs256Jwt(
        privateKey,
        { alg: "ES256", typ: "JWT", kid: "privy-kid-1" },
        { iss: "privy.io", aud: "wrong_app_id", sub: "did:privy:user_001", exp: nowSec + 600 },
      );
      const wrongAudResult = await verifyPrivyJwt(wrongAudToken, { appId, jwksUrl, nowSeconds: nowSec });
      assert.equal(wrongAudResult.ok, false);

      const wrongIssToken = signEs256Jwt(
        privateKey,
        { alg: "ES256", typ: "JWT", kid: "privy-kid-1" },
        { iss: "evil.example", aud: appId, sub: "did:privy:user_001", exp: nowSec + 600 },
      );
      const wrongIssResult = await verifyPrivyJwt(wrongIssToken, { appId, jwksUrl, nowSeconds: nowSec });
      assert.equal(wrongIssResult.ok, false);

      const wrongSigToken = signEs256Jwt(
        otherKey.privateKey,
        { alg: "ES256", typ: "JWT", kid: "privy-kid-1" },
        { iss: "privy.io", aud: appId, sub: "did:privy:user_001", exp: nowSec + 600 },
      );
      const wrongSigResult = await verifyPrivyJwt(wrongSigToken, { appId, jwksUrl, nowSeconds: nowSec });
      assert.equal(wrongSigResult.ok, false);

      const badAlgToken = `${toBase64Url(JSON.stringify({ alg: "none", typ: "JWT" }))}.${toBase64Url(
        JSON.stringify({ iss: "privy.io", aud: appId, sub: "did:privy:x", exp: nowSec + 600 }),
      )}.${toBase64Url(Buffer.alloc(64))}`;
      const badAlgResult = await verifyPrivyJwt(badAlgToken, { appId, jwksUrl, nowSeconds: nowSec });
      assert.equal(badAlgResult.ok, false);

      // 3. HTTP POST /api/auth/privy rejects bad token with 401 and accepts valid token with 201 + linked Solana wallet
      const httpBad = await fetch(`${base}/api/auth/privy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: wrongSigToken, handle: "@privy_user" }),
      });
      assert.equal(httpBad.status, 401);

      const httpOk = await fetch(`${base}/api/auth/privy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identityToken: validToken,
          handle: "@privy_creator",
          displayName: "Privy Creator",
        }),
      });
      assert.equal(httpOk.status, 201);
      const okJson = (await httpOk.json()) as {
        token: string;
        session: AuthSessionView;
        billing: BillingUsageResponse;
      };
      assert.equal(okJson.session.provider, "privy");
      assert.equal(okJson.session.handle, "@privy_creator");
      assert.equal(okJson.billing.isSubscribed, false);

      const adv = (await fetch(`${base}/api/account/advanced`, {
        headers: { Authorization: `Bearer ${okJson.token}` },
      }).then((r) => r.json())) as AccountAdvancedResponse;
      assert.equal(adv.steward.solanaAddress, embeddedSolana);
      assert.equal(adv.steward.privyDid, "did:privy:user_001");

      const prof = (await fetch(`${base}/api/profiles/privy_creator`).then((r) =>
        r.json(),
      )) as ProfileDetailResponse;
      assert.equal(prof.profile.walletAddress, embeddedSolana);
    } finally {
      app.server.close();
      disabledApp.server.close();
      jwksServer.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("fails closed on unconfigured billing (503) and creates real Stripe Checkout sessions without pre-crediting until webhook arrives", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-stripe-checkout-"));
    const unconfiguredApp = createApp({
      dataDir: tmpDir,
      stripeSecretKey: "",
      stripeWebhookSecret: "",
      dryRun: true,
    });
    const stripeApp = createApp({
      dataDir: tmpDir,
      stripeSecretKey: "sk_test_forever_real_checkout",
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
      dryRun: true,
    });
    await new Promise<void>((resolve) => unconfiguredApp.server.listen(0, "127.0.0.1", () => resolve()));
    await new Promise<void>((resolve) => stripeApp.server.listen(0, "127.0.0.1", () => resolve()));
    const uncfgBase = `http://127.0.0.1:${(unconfiguredApp.server.address() as AddressInfo).port}`;
    const stripeBase = `http://127.0.0.1:${(stripeApp.server.address() as AddressInfo).port}`;

    const origFetch = globalThis.fetch;
    const stripeRequests: Array<{ url: string; auth: string | null; body: string }> = [];

    try {
      // 1. Unconfigured server fails CLOSED with 503 on checkout, apple-pay, and topup
      const u1 = await signInLocalUser(uncfgBase, "@unbilled");
      for (const [endpoint, body] of [
        ["/api/billing/checkout", { planId: "forever" }],
        ["/api/billing/apple-pay", { planId: "forever", applePayToken: "fake_tok_12345678" }],
        ["/api/billing/topup", { packId: "credits_5", applePayToken: "fake_tok_12345678" }],
      ] as const) {
        const res = await fetch(`${uncfgBase}${endpoint}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${u1.token}`,
          },
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 503, `${endpoint} must fail closed with 503 when billing is unset`);
        const errBody = (await res.json()) as { error: string };
        assert.match(errBody.error, /Subscriptions are not enabled/i);
        assert.equal(errBody.error.includes("STRIPE_SECRET_KEY"), false);
      }

      // 2. Configured server calls real Stripe Checkout API and does NOT mint credits before webhook
      const u2 = await signInLocalUser(stripeBase, "@stripe_buyer");
      const cfg = (await fetch(`${stripeBase}/api/auth/config`).then((r) => r.json())) as AuthConfigResponse;
      assert.equal(cfg.billingEnabled, true);

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const target = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (target === "https://api.stripe.com/v1/checkout/sessions") {
          const headers = new Headers(init?.headers);
          stripeRequests.push({
            url: target,
            auth: headers.get("authorization"),
            body: typeof init?.body === "string" ? init.body : "",
          });
          return new Response(
            JSON.stringify({
              id: "cs_live_test_999",
              url: "https://checkout.stripe.com/c/pay/cs_live_test_999",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return origFetch(input, init);
      }) as typeof fetch;

      const checkoutRes = await fetch(`${stripeBase}/api/billing/checkout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${u2.token}`,
        },
        body: JSON.stringify({ planId: "plus" }),
      });
      assert.equal(checkoutRes.status, 200);
      const checkoutJson = (await checkoutRes.json()) as StripeCheckoutResponse;
      assert.equal(checkoutJson.ok, true);
      assert.equal(checkoutJson.sessionId, "cs_live_test_999");
      assert.equal(checkoutJson.url, "https://checkout.stripe.com/c/pay/cs_live_test_999");

      assert.equal(stripeRequests.length, 1);
      assert.equal(stripeRequests[0].auth, "Bearer sk_test_forever_real_checkout");
      const parsedForm = new URLSearchParams(stripeRequests[0].body);
      assert.equal(parsedForm.get("mode"), "subscription");
      assert.equal(parsedForm.get("metadata[userId]"), u2.session.userId);
      assert.equal(parsedForm.get("metadata[planId]"), "plus");
      assert.equal(parsedForm.get("line_items[0][price_data][unit_amount]"), "999");

      // User MUST STILL BE INACTIVE until signed Stripe webhook arrives
      const usageBefore = (await fetch(`${stripeBase}/api/billing/usage`, {
        headers: { Authorization: `Bearer ${u2.token}` },
      }).then((r) => r.json())) as BillingUsageResponse;
      assert.equal(usageBefore.isSubscribed, false);

      // Signed webhook activates the subscription
      await creditViaStripeWebhook(stripeBase, {
        userId: u2.session.userId,
        planId: "plus",
      });
      const usageAfter = (await fetch(`${stripeBase}/api/billing/usage`, {
        headers: { Authorization: `Bearer ${u2.token}` },
      }).then((r) => r.json())) as BillingUsageResponse;
      assert.equal(usageAfter.isSubscribed, true);
      assert.equal(usageAfter.planId, "plus");
    } finally {
      globalThis.fetch = origFetch;
      unconfiguredApp.server.close();
      stripeApp.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces fail-closed default Solana broadcast (503 if SOLANA_RPC_URL unset), IQLABS_SENDER_URL routing, and SOLANA_RPC_URL fallback on 503/429", async () => {
    const steward = new StewardPolicyEngine({ vaultSecret: "broadcast-test-secret" });
    steward.provisionUserVault("u_bc", "@broadcaster", "forever");
    const sha256 = crypto.createHash("sha256").update("real-on-chain-payload").digest("hex");
    const realBlockhash = encodeBase58(crypto.randomBytes(32));
    const senderSig = encodeBase58(crypto.randomBytes(64));
    const rpcSig = encodeBase58(crypto.randomBytes(64));

    const origFetch = globalThis.fetch;
    try {
      // 1. Default production relayer without SOLANA_RPC_URL fails closed with 503 and 0 fetch calls
      let calls = 0;
      globalThis.fetch = (async () => {
        calls += 1;
        throw new Error("Should never be called when SOLANA_RPC_URL is missing");
      }) as typeof fetch;

      const unconfigured = new GaslessSponsorRelayer(steward, {
        dryRun: false,
        solanaRpcUrl: null,
        iqSenderUrl: null,
      });
      assert.equal(unconfigured.isBroadcastConfigured(), false);
      const fail503 = await unconfigured.sponsorCodeInAction({
        userId: "u_bc",
        action: "feed.post",
        payloadBytes: 64,
        contentSha256: sha256,
      });
      assert.equal(fail503.ok, false);
      if (!fail503.ok) {
        assert.equal(fail503.statusCode, 503);
        assert.match(fail503.error, /On-chain publishing is not configured/i);
        assert.equal(fail503.error.includes("SOLANA_RPC_URL"), false);
        assert.equal(fail503.error.includes("FOREVER_DRY_RUN"), false);
      }
      assert.equal(calls, 0);

      // 2. Live broadcast routes sendTransaction to IQLABS_SENDER_URL first
      const seenCalls: Array<{ url: string; method: string; encoding?: string }> = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body || "{}")) as {
          method: string;
          params?: unknown[];
        };
        const opts = body.params?.[1] as { encoding?: string } | undefined;
        seenCalls.push({ url, method: body.method, encoding: opts?.encoding });

        if (body.method === "getLatestBlockhash") {
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: { blockhash: realBlockhash } } }), { status: 200 });
        }
        if (url === "https://sender.iqlabs.test/rpc" && body.method === "sendTransaction") {
          const parsedTx = verifySerializedSolanaTx(String(body.params?.[0] || ""));
          assert.equal(parsedTx.feePayerSigValid, true);
          assert.equal(parsedTx.authorSigValid, true);
          assert.equal(parsedTx.recentBlockhashBase58, realBlockhash);
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: senderSig }), { status: 200 });
        }
        return new Response("unexpected", { status: 500 });
      }) as typeof fetch;

      const senderRelayer = new GaslessSponsorRelayer(steward, {
        dryRun: false,
        solanaRpcUrl: "https://rpc.solana.test",
        iqSenderUrl: "https://sender.iqlabs.test/rpc",
      });
      assert.equal(senderRelayer.isBroadcastConfigured(), true);
      const viaSender = await senderRelayer.sponsorCodeInAction({
        userId: "u_bc",
        action: "feed.post",
        payloadBytes: 128,
        contentSha256: sha256,
      });
      assert.equal(viaSender.ok, true);
      if (viaSender.ok) {
        assert.equal(viaSender.receipt.broadcasted, true);
        assert.equal(viaSender.receipt.mode, "live-broadcast");
        assert.equal(viaSender.receipt.network, "solana-mainnet");
        assert.equal(viaSender.receipt.broadcastEndpoint, "iq-sender");
        assert.equal(viaSender.receipt.txSignature, senderSig);
      }
      assert.deepEqual(seenCalls, [
        { url: "https://rpc.solana.test", method: "getLatestBlockhash", encoding: undefined },
        { url: "https://sender.iqlabs.test/rpc", method: "sendTransaction", encoding: "base64" },
      ]);

      // 3. Automatic fallback to SOLANA_RPC_URL on HTTP 503 and HTTP 429 from IQLABS_SENDER_URL
      for (const senderStatus of [503, 429] as const) {
        const fallbackCalls: Array<{ url: string; method: string }> = [];
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const body = JSON.parse(String(init?.body || "{}")) as { method: string };
          fallbackCalls.push({ url, method: body.method });

          if (body.method === "getLatestBlockhash") {
            return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: { blockhash: realBlockhash } } }), { status: 200 });
          }
          if (url === "https://sender.iqlabs.test/rpc") {
            return new Response("overloaded", { status: senderStatus });
          }
          if (url === "https://rpc.solana.test" && body.method === "sendTransaction") {
            return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: rpcSig }), { status: 200 });
          }
          return new Response("unexpected", { status: 500 });
        }) as typeof fetch;

        const res = await senderRelayer.sponsorCodeInAction({
          userId: "u_bc",
          action: "feed.post",
          payloadBytes: 64,
          contentSha256: sha256,
        });
        assert.equal(res.ok, true);
        if (res.ok) {
          assert.equal(res.receipt.broadcasted, true);
          assert.equal(res.receipt.broadcastEndpoint, "solana-rpc");
          assert.equal(res.receipt.txSignature, rpcSig);
        }
        assert.deepEqual(fallbackCalls, [
          { url: "https://rpc.solana.test", method: "getLatestBlockhash" },
          { url: "https://sender.iqlabs.test/rpc", method: "sendTransaction" },
          { url: "https://rpc.solana.test", method: "sendTransaction" },
        ]);
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("ships with ZERO seeded mock personas, posts, chats, or baseline earnings cohorts and removes pools routes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-zero-mock-"));
    const prevGw = process.env.IQ_GATEWAY_URL;
    process.env.IQ_GATEWAY_URL = "http://127.0.0.1:1"; // unreachable to isolate local seeded state
    const app = createApp({ dataDir: tmpDir, dryRun: true });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

    try {
      // Zero seeded profiles
      for (const fakeHandle of ["zo", "alex", "mia", "kai", "blockchan"]) {
        const res = await fetch(`${base}/api/profiles/${fakeHandle}`);
        assert.equal(res.status, 404, `Seeded fake profile @${fakeHandle} must not exist`);
      }

      // Removed pools route returns 404
      const removedPools = await fetch(`${base}/api/pools`);
      assert.equal(removedPools.status, 404);

      // Zero seeded feed posts when offline
      const feed = (await fetch(`${base}/api/feed`).then((r) => r.json())) as {
        items: unknown[];
        source: string;
      };
      assert.equal(feed.source, "offline");
      assert.deepEqual(feed.items, []);

      // Fresh user has 0 followers, 0 following, 0 demo chat peers, 0 fake welcome messages, and 0 baseline earnings
      const user = await signInLocalUser(base, "@fresh_launch", "Fresh Launch");
      const profile = (await fetch(`${base}/api/profiles/fresh_launch`, {
        headers: { Authorization: `Bearer ${user.token}` },
      }).then((r) => r.json())) as ProfileDetailResponse;
      assert.equal(profile.profile.followersCount, 0);
      assert.equal(profile.profile.followingCount, 0);
      assert.equal(profile.profile.postsCount, 0);
      assert.equal(profile.profile.bio, "");
      assert.equal(profile.profile.profileTxSignature, "");
      assert.equal(profile.profile.subscriptionsEnabled, false);
      assert.equal(profile.profile.subscriptionPriceCents, 499);
      assert.equal(profile.profile.subscribersCount, 0);

      const chat = (await fetch(`${base}/api/chat`, {
        headers: { Authorization: `Bearer ${user.token}` },
      }).then((r) => r.json())) as { contacts: unknown[]; conversations: unknown[] };
      assert.deepEqual(chat.contacts, []);
      assert.deepEqual(chat.conversations, []);

      const earnings = (await fetch(`${base}/api/earnings/me`, {
        headers: { Authorization: `Bearer ${user.token}` },
      }).then((r) => r.json())) as CreatorEarningsResponse;
      assert.equal(earnings.monthlyPoolTotalCents, 0);
      assert.equal(earnings.tipsCents, 0);
      assert.equal(earnings.subscriptionsCents, 0);
      assert.equal(earnings.activeSubscribersCount, 0);
      assert.equal(earnings.claimableCents, 0);
      assert.equal(earnings.subscriberVerifiedLikes, 0);
    } finally {
      if (prevGw === undefined) delete process.env.IQ_GATEWAY_URL;
      else process.env.IQ_GATEWAY_URL = prevGw;
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
