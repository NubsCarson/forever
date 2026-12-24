import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import type {
  AccountAdvancedResponse,
  BillingUsageResponse,
  ExtraCreditPack,
  FeedPost,
  RelayerReceipt,
  StewardAuditEntry,
  SubscriptionPlan,
  VaultItem,
  WatchVideo,
} from "../shared/types.js";
import { createApp } from "../server/app.js";
import { verifySerializedSolanaTx } from "../server/relayer.js";
import {
  IQ_CODE_IN_PROGRAM_ID,
  SOLANA_SYSTEM_PROGRAM_ID,
  verifyStewardAuditChain,
} from "../server/steward.js";
import { getBlockchanTableId, getSolTubeTableId } from "../server/watch.js";
import {
  TEST_STRIPE_WEBHOOK_SECRET,
  creditViaStripeWebhook,
  signInLocalUser,
} from "./helpers.js";

const FORBIDDEN_CONSUMER_JARGON = [
  /\blamports\b/i,
  /\bseed phrase\b/i,
  /\bPDA\b/,
  /\bRPC\b/,
  /\bsign transaction\b/i,
  /\bwallet\b/i,
  /\bgas\b/i,
  /[\u2013\u2014]/,
];

function startMockGatewayServer() {
  const soltubeId = getSolTubeTableId();
  const blockchanId = getBlockchanTableId();
  const sampleVideoSig = "5Kq8T9vM2nR4pL7xW1yZ3bC6dF8gH2jK4mN6pQ8rS2tU4vW6xY8zA";
  const sampleMagnetSig = "7Np9W2xB4cD6fG8hJ1kL3mN5pQ7rS9tU2vW4xY6zA8bC1dE3fG5hJ";
  const magnetPayload = Buffer.from(
    JSON.stringify({
      category: "video",
      mime: "video/mp4",
      sourceSig: sampleMagnetSig,
      name: "Live Archive - Analog Field Reel",
      bytes: 12_500_000,
      summary: "1080p master",
    }),
    "utf8",
  ).toString("base64");

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "").split("?")[0];
    if (urlPath === `/table/${soltubeId}/rows`) {
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          rows: [
            {
              src: sampleVideoSig,
              title: "Studio Session - Midnight Tape",
              dur: 214,
              res: "1080p",
              size: 18_400_000,
              __txSignature: "SolTubeTxSig1111111111111111111111111111111111111111",
              __signer: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
              __blockTime: 1735000000,
            },
          ],
        }),
      );
      return;
    }
    if (urlPath === `/table/${blockchanId}/rows`) {
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          rows: [
            {
              signature: "MagnetTxSig2222222222222222222222222222222222222222",
              data: magnetPayload,
              __signer: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
              __blockTime: 1735003600,
            },
          ],
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end("not found");
  });

  return { server, sampleVideoSig, sampleMagnetSig };
}

describe("Forever Mobile Backend End-to-End API Integration", () => {
  it("enforces prepaid-only monthly plans, Stripe webhook activation, unified usage %, Extra Usage, Steward policy, Vault, Feed & Watch", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iq-pass-api-"));
    const mockGw = startMockGatewayServer();
    await new Promise<void>((resolve) => mockGw.server.listen(0, "127.0.0.1", () => resolve()));
    const gwPort = (mockGw.server.address() as AddressInfo).port;
    const prevGateway = process.env.IQ_GATEWAY_URL;
    process.env.IQ_GATEWAY_URL = `http://127.0.0.1:${gwPort}`;

    const app = createApp({
      vaultStorageDir: tmpDir,
      writeRpm: 500,
      dryRun: true,
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
    });

    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Health check reflects explicit dryRun mode
      const health = await fetch(`${base}/api/health`).then(
        (r) => r.json() as Promise<Record<string, unknown>>,
      );
      assert.equal(health.ok, true);
      assert.equal(health.mode, "local-dry-run");
      assert.equal(health.mainnetBroadcast, false);

      // 2. Monthly-only billing plans + Extra Usage credit packs (NO free tier)
      const plansRes = await fetch(`${base}/api/billing/plans`).then(
        (r) =>
          r.json() as Promise<{
            plans: SubscriptionPlan[];
            creditPacks: ExtraCreditPack[];
            rentModel: {
              solPerMiB: number;
              overageCentsPerSave: number;
              overageCentsPerMb: number;
              prepaidOnly: boolean;
            };
          }>,
      );
      assert.equal(plansRes.plans.length, 3);
      assert.equal(plansRes.creditPacks.length, 3);
      assert.equal(plansRes.rentModel.solPerMiB, 0.0022);
      assert.equal(plansRes.rentModel.overageCentsPerSave, 5);
      assert.equal(plansRes.rentModel.overageCentsPerMb, 50);
      assert.equal(plansRes.rentModel.prepaidOnly, true);

      assert.deepEqual(
        plansRes.plans.map((p) => [p.id, p.priceMonthlyUsd, p.savesPerMonth, p.mediaLabel]),
        [
          ["forever", 4.99, 100, "5 MB"],
          ["plus", 9.99, 300, "15 MB"],
          ["pro", 19.99, 1000, "35 MB"],
        ],
      );
      assert.equal(plansRes.plans.some((p) => (p.id as string) === "free"), false);
      assert.deepEqual(
        plansRes.creditPacks.map((c) => [c.id, c.name, c.amountUsd, c.amountCents, c.priceDisplay]),
        [
          ["credits_5", "+$5 Extra Credits", 5, 500, "$5"],
          ["credits_10", "+$10 Extra Credits", 10, 1000, "$10"],
          ["credits_25", "+$25 Extra Credits", 25, 2500, "$25"],
        ],
      );

      // Verify positive-margin economics invariant (max SOL cost at $150/SOL < net revenue)
      for (const plan of plansRes.plans) {
        const netRevenueUsd = plan.priceMonthlyUsd * 0.7;
        const maxSolCostUsd = (plan.estimatedMonthlyRentLamportsCap / 1_000_000_000) * 150;
        assert.ok(
          maxSolCostUsd < netRevenueUsd,
          `Plan ${plan.id} must stay positive margin: maxCost=$${maxSolCostUsd} vs net=$${netRevenueUsd}`,
        );
      }

      // Verify zero forbidden jargon or em/en dashes in plan & credit pack copy
      for (const plan of plansRes.plans) {
        const text = `${plan.name} ${plan.tagline} ${plan.features.join(" ")}`;
        for (const pattern of FORBIDDEN_CONSUMER_JARGON) {
          assert.equal(
            pattern.test(text),
            false,
            `Forbidden pattern ${pattern} found in plan text: ${text}`,
          );
        }
      }
      for (const pack of plansRes.creditPacks) {
        const text = `${pack.name} ${pack.priceDisplay} ${pack.summary}`;
        for (const pattern of FORBIDDEN_CONSUMER_JARGON) {
          assert.equal(
            pattern.test(text),
            false,
            `Forbidden pattern ${pattern} found in pack text: ${text}`,
          );
        }
      }

      // 3. Honest Local Steward Vault onboarding -> starts INACTIVE (zero free writes!)
      const signIn = await signInLocalUser(base, "clara", "Clara");
      const { cookiePair } = signIn;
      assert.equal(signIn.session.handle, "@clara");
      assert.equal(signIn.session.provider, "steward-local");
      assert.equal(signIn.session.subscriptionStatus, "inactive");
      assert.equal(signIn.session.isSubscribed, false);
      assert.equal(signIn.session.planId, null);
      assert.equal(signIn.billing.subscriptionStatus, "inactive");
      assert.equal(signIn.billing.isSubscribed, false);
      assert.equal(signIn.billing.planId, null);
      assert.equal(signIn.billing.planName, "No Active Plan");
      assert.equal(signIn.billing.priceDisplay, "$0");
      assert.equal(signIn.billing.usagePercent, 0);
      assert.equal(signIn.billing.extraCreditsCents, 0);
      assert.equal(signIn.billing.extraCreditsDisplay, "$0.00");
      assert.equal(signIn.billing.autoUseExtraCredits, true);
      assert.equal(signIn.billing.usingExtraCredits, false);
      assert.equal("solanaAddress" in signIn.session, false);
      assert.equal("privateKey" in signIn.session, false);

      const sessionCheck = await fetch(`${base}/api/auth/session`, {
        headers: { Cookie: cookiePair },
      }).then((r) => r.json() as Promise<{ authenticated: boolean; session: { handle: string } }>);
      assert.equal(sessionCheck.authenticated, true);
      assert.equal(sessionCheck.session.handle, "@clara");

      // 4. Unsubscribed writes MUST fail closed with HTTP 402 (ZERO SOL fronted)
      const unpaidFeedRes = await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ body: "Unpaid post attempt" }),
      });
      assert.equal(unpaidFeedRes.status, 402);
      const unpaidFeedErr = (await unpaidFeedRes.json()) as { error: string };
      assert.match(unpaidFeedErr.error, /Active monthly pass required/i);

      const unpaidVaultRes = await fetch(`${base}/api/vault`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ kind: "note", title: "Blocked", textContent: "Unpaid attempt" }),
      });
      assert.equal(unpaidVaultRes.status, 402);

      // Verify Steward recorded DENY entries (no-active-subscription) and spent 0 lamports
      const advBeforeSub = await fetch(`${base}/api/account/advanced`, {
        headers: { Cookie: cookiePair },
      }).then((r) => r.json() as Promise<AccountAdvancedResponse>);
      assert.equal(advBeforeSub.policy.monthlySpentLamports, 0);
      assert.equal(advBeforeSub.policy.monthlySpendCapLamports, 0);
      assert.ok(
        advBeforeSub.recentAudit.some(
          (e) => e.decision === "DENY" && e.ruleId === "no-active-subscription",
        ),
      );

      // Legacy local test billing routes fail closed (503) by default
      const blockedApplePay = await fetch(`${base}/api/billing/apple-pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ planId: "forever" }),
      });
      assert.equal(blockedApplePay.status, 503);

      const blockedTopup = await fetch(`${base}/api/billing/topup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ packId: "credits_5" }),
      });
      assert.equal(blockedTopup.status, 503);

      // 5. Subscribe to Forever ($4.99/mo, 100 saves, 5 MB) via verified Stripe webhook
      const subBody = (await creditViaStripeWebhook(base, {
        userId: signIn.session.userId,
        planId: "forever",
      })) as {
        ok: boolean;
        usage: BillingUsageResponse;
        auditEntries: StewardAuditEntry[];
      };
      assert.equal(subBody.ok, true);
      assert.equal(subBody.usage.subscriptionStatus, "active");
      assert.equal(subBody.usage.isSubscribed, true);
      assert.equal(subBody.usage.planId, "forever");
      assert.equal(subBody.usage.planName, "Forever");
      assert.equal(subBody.usage.priceDisplay, "$4.99/mo");
      assert.equal(subBody.usage.savesTotal, 100);
      assert.equal(subBody.usage.savesRemaining, 100);
      assert.equal(subBody.usage.usagePercent, 0);
      assert.equal(subBody.usage.usageRemainingPercent, 100);
      assert.equal(subBody.usage.planLimitReached, false);
      assert.equal(subBody.usage.unlimitedEncryptedDms, true);
      assert.equal(subBody.auditEntries[0]?.action, "billing.plan_activate");

      // 6. Exhaust 100% of Forever's 100 monthly saves -> 101st fails closed (402)
      for (let i = 1; i <= 100; i += 1) {
        const postRes = await fetch(`${base}/api/feed`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookiePair },
          body: JSON.stringify({ body: `Permanent memory #${i}`, tag: "Community" }),
        });
        assert.equal(postRes.status, 201);
        const postJson = (await postRes.json()) as {
          post: FeedPost;
          usage: BillingUsageResponse;
          receipt: RelayerReceipt;
        };
        assert.equal(postJson.usage.savesUsed, i);
        assert.equal(postJson.usage.savesRemaining, 100 - i);
        assert.equal(postJson.usage.usagePercent, i);
        assert.equal(postJson.usage.usageRemainingPercent, 100 - i);
        assert.equal(postJson.usage.planLimitReached, i === 100);
        assert.equal(postJson.receipt.userSolSpent, 0);
        assert.equal(postJson.receipt.broadcasted, false);
        assert.equal(postJson.receipt.mode, "local-dry-run");
        if (i === 1) {
          const tx = verifySerializedSolanaTx(postJson.receipt.serializedTxBase64);
          assert.equal(tx.feePayerSigValid, true);
          assert.equal(tx.authorSigValid, true);
          assert.equal(tx.programId, IQ_CODE_IN_PROGRAM_ID);
        }
      }

      const overQuotaRes = await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ body: "Blocked at 100% monthly limit" }),
      });
      assert.equal(overQuotaRes.status, 402);
      const overQuotaErr = (await overQuotaRes.json()) as { error: string };
      assert.match(overQuotaErr.error, /Monthly usage reached 100%/i);

      // 7. Prepaid Extra Usage Top-Up (+$5 via verified Stripe webhook) unlocks overage seamlessly
      const topupBody = (await creditViaStripeWebhook(base, {
        userId: signIn.session.userId,
        creditPackId: "credits_5",
      })) as {
        ok: boolean;
        usage: BillingUsageResponse;
        auditEntries: StewardAuditEntry[];
      };
      assert.equal(topupBody.ok, true);
      assert.equal(topupBody.usage.extraCreditsCents, 500);
      assert.equal(topupBody.usage.extraCreditsUsd, 5);
      assert.equal(topupBody.usage.extraCreditsDisplay, "$5.00");
      assert.equal(topupBody.usage.planLimitReached, true);
      assert.equal(topupBody.usage.usingExtraCredits, true);
      assert.equal(topupBody.auditEntries[0]?.action, "billing.extra_credits_topup");
      assert.equal(topupBody.auditEntries[0]?.decision, "ALLOW");

      // Overage Feed post draws $0.05 (5 cents) from prepaid Extra Usage
      const overagePost = await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ body: "Overage post powered by Extra Usage credits!" }),
      });
      assert.equal(overagePost.status, 201);
      const overagePostJson = (await overagePost.json()) as { usage: BillingUsageResponse };
      assert.equal(overagePostJson.usage.extraCreditsCents, 495);
      assert.equal(overagePostJson.usage.extraCreditsDisplay, "$4.95");
      assert.equal(overagePostJson.usage.extraCreditsUsedCents, 5);
      assert.equal(overagePostJson.usage.usagePercent, 100);
      assert.equal(overagePostJson.usage.usingExtraCredits, true);

      // 8. Disabling autoUseExtraCredits blocks overage even with $4.95 balance intact
      const badToggle = await fetch(`${base}/api/billing/extra-usage`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ enabled: "yes" }),
      });
      assert.equal(badToggle.status, 400);

      const disableRes = await fetch(`${base}/api/billing/extra-usage`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(disableRes.status, 200);
      const disableBody = (await disableRes.json()) as { ok: boolean; usage: BillingUsageResponse };
      assert.equal(disableBody.ok, true);
      assert.equal(disableBody.usage.autoUseExtraCredits, false);
      assert.equal(disableBody.usage.usingExtraCredits, false);

      const blockedWhenDisabled = await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ body: "Should be blocked while auto-use is off" }),
      });
      assert.equal(blockedWhenDisabled.status, 402);

      const reenableRes = await fetch(`${base}/api/billing/extra-usage`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(reenableRes.status, 200);
      const reenableBody = (await reenableRes.json()) as { usage: BillingUsageResponse };
      assert.equal(reenableBody.usage.extraCreditsCents, 495);
      assert.equal(reenableBody.usage.usingExtraCredits, true);

      // 9. Upgrading to Forever Plus resets monthly usage while preserving $4.95 Extra Usage
      const upgradePlusBody = (await creditViaStripeWebhook(base, {
        userId: signIn.session.userId,
        planId: "plus",
      })) as { ok: boolean; usage: BillingUsageResponse };
      assert.equal(upgradePlusBody.ok, true);
      assert.equal(upgradePlusBody.usage.planId, "plus");
      assert.equal(upgradePlusBody.usage.planName, "Forever Plus");
      assert.equal(upgradePlusBody.usage.priceDisplay, "$9.99/mo");
      assert.equal(upgradePlusBody.usage.savesTotal, 300);
      assert.equal(upgradePlusBody.usage.savesUsed, 0);
      assert.equal(upgradePlusBody.usage.savesRemaining, 300);
      assert.equal(upgradePlusBody.usage.mediaBytesUsed, 0);
      assert.equal(upgradePlusBody.usage.usagePercent, 0);
      assert.equal(upgradePlusBody.usage.usageRemainingPercent, 100);
      assert.equal(upgradePlusBody.usage.planLimitReached, false);
      assert.equal(upgradePlusBody.usage.usingExtraCredits, false);
      assert.equal(upgradePlusBody.usage.extraCreditsCents, 495);
      assert.equal(upgradePlusBody.usage.extraCreditsDisplay, "$4.95");

      const plusPostRes = await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ body: "Fresh cycle on Forever Plus!" }),
      });
      assert.equal(plusPostRes.status, 201);
      const plusPostJson = (await plusPostRes.json()) as { usage: BillingUsageResponse };
      assert.equal(plusPostJson.usage.savesRemaining, 299);
      assert.equal(plusPostJson.usage.extraCreditsCents, 495);

      // 10. Steward policy evaluation blocks unauthorized System Program transfer
      const denyEvalRes = await fetch(`${base}/api/steward/evaluate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({
          action: "unauthorized.transfer",
          programId: SOLANA_SYSTEM_PROGRAM_ID,
          lamportsTransfer: 500_000,
        }),
      });
      assert.equal(denyEvalRes.status, 403);
      const denyEvalBody = (await denyEvalRes.json()) as {
        allowed: boolean;
        decision: string;
        auditEntry: StewardAuditEntry;
      };
      assert.equal(denyEvalBody.allowed, false);
      assert.equal(denyEvalBody.decision, "DENY");

      // 11. Permanent Vault: note upload + >1 MiB binary photo upload + raw serving + owner isolation
      const noteText = "My permanent studio notes - saved with 1 tap.";
      const noteRes = await fetch(`${base}/api/vault`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({
          kind: "note",
          title: "Studio Notes",
          textContent: noteText,
        }),
      });
      assert.equal(noteRes.status, 201);
      const noteJson = (await noteRes.json()) as {
        item: VaultItem;
        usage: BillingUsageResponse;
        receipt: RelayerReceipt;
      };
      assert.equal(
        noteJson.item.sha256,
        crypto.createHash("sha256").update(noteText, "utf8").digest("hex"),
      );
      assert.equal(noteJson.item.creditsCharged, 1);

      const rawNoteRes = await fetch(`${base}${noteJson.item.rawUrl}`, {
        headers: { Cookie: cookiePair },
      });
      assert.equal(rawNoteRes.status, 200);
      assert.equal(rawNoteRes.headers.get("x-content-sha256"), noteJson.item.sha256);
      assert.equal(await rawNoteRes.text(), noteText);

      const fakePhoto = crypto.randomBytes(1_450_000);
      const photoRes = await fetch(`${base}/api/vault`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({
          kind: "photo",
          title: "Sunset Roll",
          fileName: "sunset.png",
          dataBase64: `data:image/png;base64,${fakePhoto.toString("base64")}`,
        }),
      });
      assert.equal(photoRes.status, 201);
      const photoJson = (await photoRes.json()) as {
        item: VaultItem;
        usage: BillingUsageResponse;
      };
      assert.equal(photoJson.item.creditsCharged, 2);
      assert.equal(photoJson.item.mime, "image/png");
      assert.equal(
        photoJson.item.sha256,
        crypto.createHash("sha256").update(fakePhoto).digest("hex"),
      );
      assert.ok(photoJson.usage.usagePercent >= 9);

      const rawPhotoResp = await fetch(`${base}${photoJson.item.rawUrl}`, {
        headers: { Cookie: cookiePair },
      });
      const rawPhotoBuf = Buffer.from(new Uint8Array(await rawPhotoResp.arrayBuffer()));
      assert.equal(Buffer.compare(rawPhotoBuf, fakePhoto), 0);

      // Another user cannot read @clara's private vault file (403)
      const otherLogin = await signInLocalUser(base, "@other_user");
      const stolenRes = await fetch(`${base}${photoJson.item.rawUrl}`, {
        headers: { Authorization: `Bearer ${otherLogin.token}` },
      });
      assert.equal(stolenRes.status, 403);

      // Over 5 MB vault upload rejected with 413
      const hugeBuf = Buffer.alloc(5 * 1024 * 1024 + 64, 0x42);
      const hugeRes = await fetch(`${base}/api/vault`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({
          kind: "file",
          title: "Too Big",
          dataBase64: hugeBuf.toString("base64"),
        }),
      });
      assert.equal(hugeRes.status, 413);

      // 12. Under the Hood (/api/account/advanced) & full Steward Audit cryptographic verification
      const adv = await fetch(`${base}/api/account/advanced`, {
        headers: { Cookie: cookiePair },
      }).then((r) => r.json() as Promise<AccountAdvancedResponse>);
      assert.equal(adv.steward.plaintextKeysExposed, false);
      assert.equal(adv.steward.keyStorage, "aes-256-gcm-sealed");
      assert.deepEqual(adv.policy.programAllowlist, [IQ_CODE_IN_PROGRAM_ID]);
      assert.equal(adv.treasurySponsor.userSolBalanceRequired, 0);
      assert.equal(adv.treasurySponsor.broadcastToMainnet, false);
      assert.equal(adv.auditSummary.allSignaturesValid, true);
      assert.ok(adv.auditSummary.blockedCount >= 5);

      const fullAuditRes = await fetch(`${base}/api/steward/audit`, {
        headers: { Cookie: cookiePair },
      }).then((r) => r.json() as Promise<{ entries: StewardAuditEntry[]; verified: boolean }>);
      assert.equal(fullAuditRes.verified, true);
      const fullAuditAsc = [...fullAuditRes.entries].reverse();
      assert.equal(verifyStewardAuditChain(fullAuditAsc), true);

      // 13. Live Watch & Live Feed hydrate real gateway rows from IQ_GATEWAY_URL
      const watchRes = await fetch(`${base}/api/watch`).then(
        (r) => r.json() as Promise<{ videos: WatchVideo[]; source: string }>,
      );
      assert.equal(watchRes.source, "live-gateway");
      assert.equal(watchRes.videos.length, 2);
      for (const v of watchRes.videos) {
        assert.ok(v.streamUrl.startsWith(`http://127.0.0.1:${gwPort}/media/`));
        assert.ok(v.localStreamUrl?.startsWith("/api/watch/stream/"));
        for (const pattern of FORBIDDEN_CONSUMER_JARGON) {
          assert.equal(pattern.test(`${v.artist} ${v.title}`), false);
        }
      }

      const feedRes = await fetch(`${base}/api/feed`, {
        headers: { Cookie: cookiePair },
      }).then((r) => r.json() as Promise<{ items: FeedPost[]; liveCount: number }>);
      assert.equal(feedRes.liveCount, 2);
      assert.ok(feedRes.items.length >= 102);
      for (const item of feedRes.items) {
        for (const pattern of FORBIDDEN_CONSUMER_JARGON) {
          assert.equal(
            pattern.test(item.body),
            false,
            `Forbidden pattern ${pattern} in feed body: ${item.body}`,
          );
        }
      }
    } finally {
      if (prevGateway === undefined) delete process.env.IQ_GATEWAY_URL;
      else process.env.IQ_GATEWAY_URL = prevGateway;
      app.server.close();
      mockGw.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("never allows negative Extra Usage balance when an overage upload exceeds remaining prepaid credits", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iq-pass-neg-guard-"));
    const app = createApp({
      vaultStorageDir: tmpDir,
      dryRun: true,
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
      writeRpm: 500,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const login = await signInLocalUser(base, "@margin_check");
      const authHeader = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${login.token}`,
      };

      await creditViaStripeWebhook(base, {
        userId: login.session.userId,
        planId: "forever",
      });

      // Exhaust 5 MB monthly allowance via 2 MB + 2 MB + 1 MB = 5 MB
      for (const size of [2 * 1024 * 1024, 2 * 1024 * 1024, 1 * 1024 * 1024]) {
        const buf = crypto.randomBytes(size);
        const up = await fetch(`${base}/api/vault`, {
          method: "POST",
          headers: authHeader,
          body: JSON.stringify({
            kind: "file",
            title: "Archive chunk",
            dataBase64: buf.toString("base64"),
          }),
        });
        assert.equal(up.status, 201);
      }

      const blocked = await fetch(`${base}/api/vault`, {
        method: "POST",
        headers: authHeader,
        body: JSON.stringify({
          kind: "note",
          title: "Overflow",
          textContent: "Should require Extra Usage",
        }),
      });
      assert.equal(blocked.status, 402);

      // Buy +$5 Extra Usage (500 cents) via Stripe webhook
      await creditViaStripeWebhook(base, {
        userId: login.session.userId,
        creditPackId: "credits_5",
      });

      // 6 x 1 MB uploads = 6 * 55 = 330 cents
      for (let i = 0; i < 6; i += 1) {
        const chunk = crypto.randomBytes(1024 * 1024);
        const up = await fetch(`${base}/api/vault`, {
          method: "POST",
          headers: authHeader,
          body: JSON.stringify({
            kind: "file",
            title: `Extra MB ${i + 1}`,
            dataBase64: chunk.toString("base64"),
          }),
        });
        assert.equal(up.status, 201);
      }

      // 33 text feed overage posts = 165 cents -> leaves exactly 5 cents
      for (let i = 0; i < 33; i += 1) {
        const post = await fetch(`${base}/api/feed`, {
          method: "POST",
          headers: authHeader,
          body: JSON.stringify({ body: `Extra save #${i + 1}` }),
        });
        assert.equal(post.status, 201);
      }

      const usageBefore = await fetch(`${base}/api/billing/usage`, {
        headers: { Authorization: `Bearer ${login.token}` },
      }).then((r) => r.json() as Promise<BillingUsageResponse>);
      assert.equal(usageBefore.extraCreditsCents, 5);
      assert.equal(usageBefore.extraCreditsDisplay, "$0.05");

      // Note upload costing 55 cents (> 5 cents remaining) MUST fail closed with 402
      const tooExpensive = await fetch(`${base}/api/vault`, {
        method: "POST",
        headers: authHeader,
        body: JSON.stringify({
          kind: "note",
          title: "Cannot go negative",
          textContent: "Costs 55 cents but only 5 cents remain",
        }),
      });
      assert.equal(tooExpensive.status, 402);

      // Final 5-cent feed post brings balance to exact 0 cents, then next post fails 402
      const exactZero = await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: authHeader,
        body: JSON.stringify({ body: "Last 5 cents!" }),
      });
      assert.equal(exactZero.status, 201);
      const exactZeroJson = (await exactZero.json()) as { usage: BillingUsageResponse };
      assert.equal(exactZeroJson.usage.extraCreditsCents, 0);
      assert.equal(exactZeroJson.usage.extraCreditsDisplay, "$0.00");
      assert.equal(exactZeroJson.usage.usingExtraCredits, false);

      const blockedAtZero = await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: authHeader,
        body: JSON.stringify({ body: "Cannot spend below $0.00" }),
      });
      assert.equal(blockedAtZero.status, 402);
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("serves static web/dist assets with SPA fallback and blocks sibling-prefix path traversal", async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "iq-pass-static-"));
    const distDir = path.join(tmpBase, "dist");
    const siblingDir = path.join(tmpBase, "dist-secret");
    fs.mkdirSync(distDir, { recursive: true });
    fs.mkdirSync(siblingDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, "index.html"), "<!doctype html><div id='root'>SPA</div>");
    fs.writeFileSync(path.join(siblingDir, "secret.txt"), "DO_NOT_LEAK");

    const app = createApp({
      vaultStorageDir: path.join(tmpBase, "vault"),
      webDistDir: distDir,
      dryRun: true,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const rootHtml = await fetch(`${base}/`).then((r) => r.text());
      assert.match(rootHtml, /id='root'>SPA/);

      const spaRoute = await fetch(`${base}/profile/demo`).then((r) => r.text());
      assert.match(spaRoute, /id='root'>SPA/);

      const rawResult = await new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
        const req = http.request(
          { host: "127.0.0.1", port, path: "/%2e%2e%2fdist-secret%2fsecret.txt", method: "GET" },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c) => chunks.push(Buffer.from(c)));
            res.on("end", () =>
              resolve({ statusCode: res.statusCode || 0, body: Buffer.concat(chunks).toString("utf8") }),
            );
          },
        );
        req.on("error", reject);
        req.end();
      });
      assert.equal(rawResult.statusCode, 403);
      assert.equal(rawResult.body.includes("DO_NOT_LEAK"), false);
    } finally {
      app.server.close();
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});
