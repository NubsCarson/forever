import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { generateDeviceX25519Keypair } from "../shared/crypto.js";
import type {
  AccountAdvancedResponse,
  AuthConfigResponse,
  AuthSessionView,
  BillingUsageResponse,
  StewardAuditEntry,
  StripeCheckoutResponse,
  StripePortalResponse,
  StripeWebhookResponse,
} from "../shared/types.js";
import { createApp } from "../server/app.js";
import {
  IQ_CODE_IN_PROGRAM_ID,
  StewardPolicyEngine,
  verifyStewardAuditChain,
} from "../server/steward.js";
import { signInLocalUser, signStripePayload, TEST_STRIPE_WEBHOOK_SECRET } from "./helpers.js";

async function closeServer(server: { close: (cb: () => void) => void }): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function sendSignedStripeEvent(
  base: string,
  event: Record<string, unknown>,
  secret = TEST_STRIPE_WEBHOOK_SECRET,
): Promise<{ status: number; body: StripeWebhookResponse }> {
  const payload = JSON.stringify(event);
  const res = await fetch(`${base}/api/webhooks/stripe`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Stripe-Signature": signStripePayload(payload, secret),
    },
    body: payload,
  });
  const body = (await res.json()) as StripeWebhookResponse;
  return { status: res.status, body };
}

describe("Atomic Disk Persistence, Server Restart Durability & Stripe Billing Portal", () => {
  it("survives full server restarts with session cookie, Steward vault & audit chain, active plan, Extra Credits, webhook deduplication, and Billing Portal", async () => {
    const prevStewardSecret = process.env.STEWARD_VAULT_SECRET;
    delete process.env.STEWARD_VAULT_SECRET;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-persist-restart-"));
    const stripeKey = "sk_test_forever_portal_001";
    const origFetch = globalThis.fetch;

    try {
      const app1 = createApp({
      dataDir,
      dryRun: true,
      stripeSecretKey: stripeKey,
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
      writeRpm: 200,
    });
    await new Promise<void>((resolve) => app1.server.listen(0, "127.0.0.1", () => resolve()));
    const base1 = `http://127.0.0.1:${(app1.server.address() as AddressInfo).port}`;

    let cookiePair = "";
    let userId = "";
    let expectedAcceptedTermsAt = "";
    let expectedDevicePubHex = "";
    let preRestartAdv: AccountAdvancedResponse;
    let preRestartAuditCount = 0;

    try {
      // 1. Health & Auth config expose persistenceEnabled & portalEnabled while keeping all existing fields
      const health = (await fetch(`${base1}/api/health`).then((r) => r.json())) as Record<
        string,
        unknown
      >;
      assert.equal(health.ok, true);
      assert.equal(health.service, "forever");
      assert.equal(health.mode, "local-dry-run");
      assert.equal(health.dryRun, true);
      assert.equal(health.billingEnabled, true);
      assert.equal(health.persistenceEnabled, true);
      assert.equal(health.stripeWebhookConfigured, true);

      const authCfg = (await fetch(`${base1}/api/auth/config`).then((r) =>
        r.json(),
      )) as AuthConfigResponse;
      assert.equal(authCfg.billingEnabled, true);
      assert.equal(authCfg.portalEnabled, true);
      assert.equal(authCfg.localBillingEnabled, false);
      assert.equal(authCfg.broadcastEnabled, false);

      // 2. Sign in with acceptedTerms, register device DM key, and update profile displayName
      const deviceKp = await generateDeviceX25519Keypair();
      expectedDevicePubHex = deviceKp.publicKeyHex;

      const signUpRes = await fetch(`${base1}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          handle: "@persist_member",
          displayName: "Persist Member",
          acceptedTerms: true,
        }),
      });
      assert.equal(signUpRes.status, 201);
      const setCookie = signUpRes.headers.get("set-cookie") || "";
      cookiePair = setCookie.split(";")[0];
      assert.ok(cookiePair.startsWith("iq_pass_session="));

      const signUpBody = (await signUpRes.json()) as {
        token: string;
        session: AuthSessionView;
        billing: BillingUsageResponse;
      };
      userId = signUpBody.session.userId;
      assert.equal(signUpBody.session.handle, "@persist_member");
      assert.ok(signUpBody.session.acceptedTermsAt);
      expectedAcceptedTermsAt = signUpBody.session.acceptedTermsAt!;

      const keyRegRes = await fetch(`${base1}/api/chat/keys`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ dmPublicKeyHex: expectedDevicePubHex }),
      });
      assert.equal(keyRegRes.status, 200);

      const profUpdateRes = await fetch(`${base1}/api/profiles/me`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ displayName: "Persist Studio" }),
      });
      assert.equal(profUpdateRes.status, 200);

      // 3. Apply signed Stripe webhooks: checkout.session.completed (with customer) + invoice.paid credits
      const planEvt = {
        id: "evt_restart_plan_001",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_restart_001",
            customer: "cus_test123",
            metadata: { userId, planId: "plus" },
          },
        },
      };
      const planWebhook = await sendSignedStripeEvent(base1, planEvt);
      assert.equal(planWebhook.status, 200);
      assert.equal(planWebhook.body.ok, true);
      assert.equal(planWebhook.body.applied, true);
      assert.equal(planWebhook.body.duplicate, false);
      assert.equal(planWebhook.body.usage?.planId, "plus");
      assert.equal(planWebhook.body.usage?.isSubscribed, true);

      const creditsEvt = {
        id: "evt_restart_credits_002",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_restart_002",
            customer: "cus_test123",
            metadata: { userId, creditPackId: "credits_10" },
          },
        },
      };
      const creditsWebhook = await sendSignedStripeEvent(base1, creditsEvt);
      assert.equal(creditsWebhook.status, 200);
      assert.equal(creditsWebhook.body.applied, true);
      assert.equal(creditsWebhook.body.usage?.extraCreditsCents, 1000);

      // 4. Create a permanent feed post so savesUsed and Steward monthlySpentLamports advance
      const post1Res = await fetch(`${base1}/api/feed`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ body: "Saved before restart!", tag: "Community" }),
      });
      assert.equal(post1Res.status, 201);

      preRestartAdv = (await fetch(`${base1}/api/account/advanced`, {
        headers: { Cookie: cookiePair },
      }).then((r) => r.json())) as AccountAdvancedResponse;
      assert.equal(preRestartAdv.auditSummary.allSignaturesValid, true);
      assert.ok(preRestartAdv.policy.monthlySpentLamports > 0);
      assert.equal(preRestartAdv.policy.monthlySpendCapLamports, 35_000_000 + 1000 * 30_000);

      const preAudit = (await fetch(`${base1}/api/steward/audit`, {
        headers: { Cookie: cookiePair },
      }).then((r) => r.json())) as { entries: StewardAuditEntry[]; verified: boolean };
      assert.equal(preAudit.verified, true);
      assert.equal(verifyStewardAuditChain([...preAudit.entries].reverse()), true);
      preRestartAuditCount = preAudit.entries.length;

      // 5. Verify persisted files exist on disk with 0o600 permissions and zero plaintext private keys
      const expectedSecretFiles = [
        ".steward-vault.key",
        "steward-vaults.json",
        "billing-state.json",
        "auth-sessions.json",
      ];
      for (const fileName of expectedSecretFiles) {
        const fullPath = path.join(dataDir, fileName);
        assert.equal(fs.existsSync(fullPath), true, `${fileName} must exist on disk`);
        if (process.platform !== "win32") {
          const mode = fs.statSync(fullPath).mode & 0o777;
          assert.equal(mode, 0o600, `${fileName} must have 0600 permissions (got 0${mode.toString(8)})`);
        }
      }

      const rawStewardJson = fs.readFileSync(path.join(dataDir, "steward-vaults.json"), "utf8");
      assert.equal(rawStewardJson.includes("ed25519SeedHex"), false);
      assert.equal(rawStewardJson.includes("x25519SeedHex"), false);
      assert.equal(rawStewardJson.includes("authoritySeedHex"), false);
      assert.equal(rawStewardJson.includes("BEGIN PRIVATE KEY"), false);

      const rawBillingJson = fs.readFileSync(path.join(dataDir, "billing-state.json"), "utf8");
      assert.equal(rawBillingJson.includes("cus_test123"), true);
      assert.equal(rawBillingJson.includes("evt_restart_plan_001"), true);
    } finally {
      await closeServer(app1.server);
    }

    // 6. Boot BRAND NEW createApp on the SAME dataDir
    const app2 = createApp({
      dataDir,
      dryRun: true,
      stripeSecretKey: stripeKey,
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
      writeRpm: 200,
    });
    const unconfiguredPortalApp = createApp({
      dataDir,
      dryRun: true,
      stripeSecretKey: "",
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
      writeRpm: 200,
    });
    await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
    await new Promise<void>((resolve) =>
      unconfiguredPortalApp.server.listen(0, "127.0.0.1", () => resolve()),
    );
    const base2 = `http://127.0.0.1:${(app2.server.address() as AddressInfo).port}`;
    const uncfgBase = `http://127.0.0.1:${(unconfiguredPortalApp.server.address() as AddressInfo).port}`;

    try {
      // Existing session cookie still authenticates with persisted profile, terms, DM key, and billing
      const sessionRes = (await fetch(`${base2}/api/auth/session`, {
        headers: { Cookie: cookiePair },
      }).then((r) => r.json())) as {
        authenticated: boolean;
        session: AuthSessionView | null;
        billing: BillingUsageResponse | null;
      };
      assert.equal(sessionRes.authenticated, true);
      assert.equal(sessionRes.session?.userId, userId);
      assert.equal(sessionRes.session?.handle, "@persist_member");
      assert.equal(sessionRes.session?.displayName, "Persist Studio");
      assert.equal(sessionRes.session?.acceptedTermsAt, expectedAcceptedTermsAt);
      assert.equal(sessionRes.session?.deviceKeyRegistered, true);
      assert.equal(sessionRes.session?.dmPublicKeyHex, expectedDevicePubHex);
      assert.equal(sessionRes.session?.planId, "plus");
      assert.equal(sessionRes.session?.isSubscribed, true);
      assert.equal(sessionRes.billing?.planId, "plus");
      assert.equal(sessionRes.billing?.savesUsed, 1);
      assert.equal(sessionRes.billing?.savesRemaining, 299);
      assert.equal(sessionRes.billing?.extraCreditsCents, 1000);
      assert.equal(sessionRes.billing?.extraCreditsDisplay, "$10.00");

      // Steward vault identity, policy state, authority public key, and audit chain survive identically
      const postRestartAdv = (await fetch(`${base2}/api/account/advanced`, {
        headers: { Cookie: cookiePair },
      }).then((r) => r.json())) as AccountAdvancedResponse;
      assert.equal(postRestartAdv.steward.vaultId, preRestartAdv.steward.vaultId);
      assert.equal(postRestartAdv.steward.solanaAddress, preRestartAdv.steward.solanaAddress);
      assert.equal(
        postRestartAdv.steward.ed25519PublicKeyHex,
        preRestartAdv.steward.ed25519PublicKeyHex,
      );
      assert.equal(
        postRestartAdv.steward.x25519PublicKeyHex,
        preRestartAdv.steward.x25519PublicKeyHex,
      );
      assert.equal(
        postRestartAdv.auditSummary.policyAuthorityPublicKeyHex,
        preRestartAdv.auditSummary.policyAuthorityPublicKeyHex,
      );
      assert.equal(postRestartAdv.auditSummary.allSignaturesValid, true);
      assert.equal(postRestartAdv.auditSummary.totalEntries, preRestartAuditCount);
      assert.equal(
        postRestartAdv.policy.monthlySpentLamports,
        preRestartAdv.policy.monthlySpentLamports,
      );
      assert.equal(
        postRestartAdv.policy.monthlySpendCapLamports,
        preRestartAdv.policy.monthlySpendCapLamports,
      );

      // Post-restart signing (sealed Ed25519 key decrypts cleanly) + audit chain continues seamlessly
      const post2Res = await fetch(`${base2}/api/feed`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ body: "Saved after restart with persisted vault!", tag: "Note" }),
      });
      assert.equal(post2Res.status, 201);
      const post2Json = (await post2Res.json()) as { usage: BillingUsageResponse };
      assert.equal(post2Json.usage.savesUsed, 2);
      assert.equal(post2Json.usage.savesRemaining, 298);
      assert.equal(post2Json.usage.extraCreditsCents, 1000);

      const postAudit = (await fetch(`${base2}/api/steward/audit`, {
        headers: { Cookie: cookiePair },
      }).then((r) => r.json())) as {
        entries: StewardAuditEntry[];
        verified: boolean;
        policyAuthorityPublicKeyHex: string;
      };
      assert.equal(postAudit.verified, true);
      assert.equal(postAudit.entries.length, preRestartAuditCount + 1);
      assert.equal(
        postAudit.policyAuthorityPublicKeyHex,
        preRestartAdv.auditSummary.policyAuthorityPublicKeyHex,
      );
      assert.equal(verifyStewardAuditChain([...postAudit.entries].reverse()), true);

      // Replaying the pre-restart Stripe webhook returns duplicate: true and does NOT reset usage or re-credit
      const replayRes = await sendSignedStripeEvent(base2, {
        id: "evt_restart_plan_001",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_restart_001",
            customer: "cus_test123",
            metadata: { userId, planId: "plus" },
          },
        },
      });
      assert.equal(replayRes.status, 200);
      assert.equal(replayRes.body.ok, true);
      assert.equal(replayRes.body.duplicate, true);
      assert.equal(replayRes.body.applied, false);
      assert.equal(replayRes.body.usage?.savesUsed, 2);
      assert.equal(replayRes.body.usage?.extraCreditsCents, 1000);

      // Stripe Billing Portal validation: unauthenticated -> 401, invalid URL -> 400, unconfigured -> 503
      const unauthPortal = await fetch(`${base2}/api/billing/portal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ returnUrl: "https://forever.example/settings" }),
      });
      assert.equal(unauthPortal.status, 401);

      const badUrlPortal = await fetch(`${base2}/api/billing/portal`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ returnUrl: "javascript:alert(1)" }),
      });
      assert.equal(badUrlPortal.status, 400);

      const uncfgAuth = (await fetch(`${uncfgBase}/api/auth/config`).then((r) =>
        r.json(),
      )) as AuthConfigResponse;
      assert.equal(uncfgAuth.portalEnabled, false);

      const uncfgPortal = await fetch(`${uncfgBase}/api/billing/portal`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ returnUrl: "https://forever.example/settings" }),
      });
      assert.equal(uncfgPortal.status, 503);
      const uncfgPortalErr = (await uncfgPortal.json()) as { error: string };
      assert.equal(uncfgPortalErr.error.includes("STRIPE_SECRET_KEY"), false);

      // User without a Stripe customer ID fails closed with 400
      const noCustomerUser = await signInLocalUser(base2, "@no_customer_yet", "No Customer");
      const noCustPortal = await fetch(`${base2}/api/billing/portal`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${noCustomerUser.token}`,
        },
        body: JSON.stringify({ returnUrl: "https://forever.example/settings" }),
      });
      assert.equal(noCustPortal.status, 400);

      // Valid Billing Portal + Checkout calls against mocked Stripe API
      const capturedStripeCalls: Array<{ url: string; auth: string | null; body: string }> = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const target =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (target === "https://api.stripe.com/v1/billing_portal/sessions") {
          const headers = new Headers(init?.headers);
          capturedStripeCalls.push({
            url: target,
            auth: headers.get("authorization"),
            body: typeof init?.body === "string" ? init.body : "",
          });
          return new Response(
            JSON.stringify({ url: "https://billing.stripe.com/p/session/bps_restart_ok" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (target === "https://api.stripe.com/v1/checkout/sessions") {
          const headers = new Headers(init?.headers);
          capturedStripeCalls.push({
            url: target,
            auth: headers.get("authorization"),
            body: typeof init?.body === "string" ? init.body : "",
          });
          return new Response(
            JSON.stringify({
              id: "cs_topup_auto_pm",
              url: "https://checkout.stripe.com/c/pay/cs_topup_auto_pm",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return origFetch(input, init);
      }) as typeof fetch;

      const portalRes = await fetch(`${base2}/api/billing/portal`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ returnUrl: "https://forever.example/account" }),
      });
      assert.equal(portalRes.status, 200);
      const portalJson = (await portalRes.json()) as StripePortalResponse;
      assert.equal(portalJson.ok, true);
      assert.equal(portalJson.url, "https://billing.stripe.com/p/session/bps_restart_ok");

      const portalCall = capturedStripeCalls.find(
        (c) => c.url === "https://api.stripe.com/v1/billing_portal/sessions",
      );
      assert.ok(portalCall);
      assert.equal(portalCall.auth, `Bearer ${stripeKey}`);
      const portalForm = new URLSearchParams(portalCall.body);
      assert.equal(portalForm.get("customer"), "cus_test123");
      assert.equal(portalForm.get("return_url"), "https://forever.example/account");

      // Checkout omits payment_method_types (allows Stripe automatic payment methods: Card + Apple Pay + Link)
      // and attaches persisted stripeCustomerId for returning customers
      const checkoutRes = await fetch(`${base2}/api/billing/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ packId: "credits_5" }),
      });
      assert.equal(checkoutRes.status, 200);
      const checkoutJson = (await checkoutRes.json()) as StripeCheckoutResponse;
      assert.equal(checkoutJson.ok, true);
      const checkoutCall = capturedStripeCalls.find(
        (c) => c.url === "https://api.stripe.com/v1/checkout/sessions",
      );
      assert.ok(checkoutCall);
      const checkoutForm = new URLSearchParams(checkoutCall.body);
      assert.equal(checkoutForm.get("customer"), "cus_test123");
      assert.equal(checkoutForm.has("payment_method_types[0]"), false);

      // Logout revokes session and persists revocation across restart
      const logoutRes = await fetch(`${base2}/api/auth/logout`, {
        method: "POST",
        headers: { Cookie: cookiePair },
      });
      assert.equal(logoutRes.status, 200);
    } finally {
      globalThis.fetch = origFetch;
      await closeServer(app2.server);
      await closeServer(unconfiguredPortalApp.server);
    }

    // 7. Third boot confirms revoked session cookie stays logged out
    const app3 = createApp({
      dataDir,
      dryRun: true,
      stripeSecretKey: stripeKey,
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
    });
    await new Promise<void>((resolve) => app3.server.listen(0, "127.0.0.1", () => resolve()));
    const base3 = `http://127.0.0.1:${(app3.server.address() as AddressInfo).port}`;

    try {
      const revokedCheck = (await fetch(`${base3}/api/auth/session`, {
        headers: { Cookie: cookiePair },
      }).then((r) => r.json())) as { authenticated: boolean; session: AuthSessionView | null };
      assert.equal(revokedCheck.authenticated, false);
      assert.equal(revokedCheck.session, null);
    } finally {
      await closeServer(app3.server);
    }
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      if (prevStewardSecret === undefined) delete process.env.STEWARD_VAULT_SECRET;
      else process.env.STEWARD_VAULT_SECRET = prevStewardSecret;
    }
  });

  it("supports StewardPolicyEngine in-memory mode (no dataDir) and explicit vaultSecret disk persistence without generating .steward-vault.key", async () => {
    // In-memory mode remains completely file-free
    const inMem = new StewardPolicyEngine();
    const memVault = inMem.provisionUserVault("usr_mem", "@mem", "forever");
    assert.ok(memVault.solanaAddress.length >= 32);

    // Explicit vaultSecret + dataDir mode persists steward-vaults.json without writing .steward-vault.key
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-steward-explicit-"));
    try {
      const secret = "explicit-steward-secret-for-unit-test";
      const engine1 = new StewardPolicyEngine({ dataDir: tmpDir, vaultSecret: secret });
      const created = engine1.provisionUserVault("usr_exp", "@explicit", "forever");
      engine1.linkPrivySolanaAddress("usr_exp", IQ_CODE_IN_PROGRAM_ID);
      engine1.addExtraCreditsCap("usr_exp", 5_000_000, "Top-up cap check");
      const evalRes = await engine1.evaluatePolicy({
        userId: "usr_exp",
        action: "feed.post",
        programId: IQ_CODE_IN_PROGRAM_ID,
        estimatedRentLamports: 10_000,
        recordSpend: true,
      });
      assert.equal(evalRes.allowed, true);

      assert.equal(fs.existsSync(path.join(tmpDir, ".steward-vault.key")), false);
      assert.equal(fs.existsSync(path.join(tmpDir, "steward-vaults.json")), true);

      // Hydrate with same explicit secret
      const engine2 = new StewardPolicyEngine({ dataDir: tmpDir, vaultSecret: secret });
      assert.equal(engine2.authorityPublicKeyHex, engine1.authorityPublicKeyHex);
      const hydrated = engine2.getVault("usr_exp");
      assert.ok(hydrated);
      assert.equal(hydrated.solanaAddress, created.solanaAddress);
      assert.equal(hydrated.linkedPrivySolanaAddress, IQ_CODE_IN_PROGRAM_ID);
      assert.equal(hydrated.policy.monthlySpentLamports, 10_000);
      assert.equal(hydrated.policy.monthlySpendCapLamports, 17_000_000);

      // Audit chain verifies and sealed vault still signs + exports encrypted backup
      const beforeEntries = engine2.getAuditLog("usr_exp");
      assert.equal(verifyStewardAuditChain(beforeEntries), true);

      const signed = await engine2.signIfAllowed(
        {
          userId: "usr_exp",
          action: "feed.post",
          programId: IQ_CODE_IN_PROGRAM_ID,
          estimatedRentLamports: 5_000,
        },
        new Uint8Array(Buffer.from("post-restart-signing-check", "utf8")),
      );
      assert.equal(signed.evaluation.allowed, true);
      assert.equal(signed.signature?.length, 64);

      const backup = engine2.exportEncryptedVaultBackup("usr_exp", "strong-restart-passphrase");
      assert.equal(backup.encryptedBackup.solanaAddress, created.solanaAddress);
      assert.equal(verifyStewardAuditChain(engine2.getAuditLog("usr_exp")), true);

      // Wrong vaultSecret fails closed rather than silently corrupting
      assert.throws(() => new StewardPolicyEngine({ dataDir: tmpDir, vaultSecret: "wrong-secret" }));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
