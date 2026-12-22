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
  TopUpReceipt,
  VaultItem,
  WatchVideo,
} from "../shared/types.js";
import { createApp } from "../server/app.js";
import {
  IQ_CODE_IN_PROGRAM_ID,
  SOLANA_SYSTEM_PROGRAM_ID,
  verifyStewardAuditChain,
} from "../server/steward.js";
import { verifySerializedSolanaTx } from "../server/relayer.js";

const FORBIDDEN_CONSUMER_JARGON = [
  /\blamports\b/i,
  /\bseed phrase\b/i,
  /\bPDA\b/,
  /\bRPC\b/,
  /\bsign transaction\b/i,
  /\bwallet\b/i,
  /\bgas\b/i,
  /[\u2013\u2014]/, // en-dash or em-dash
];

describe("Normie IQ Mobile Backend End-to-End API Integration", () => {
  it("enforces prepaid-only monthly plans, unified usage %, Extra Usage top-ups, Steward policy, Vault, Feed & Watch", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iq-pass-api-"));
    const app = createApp({ vaultStorageDir: tmpDir, writeRpm: 500 });

    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Health check
      const health = await fetch(`${base}/api/health`).then((r) => r.json() as Promise<Record<string, unknown>>);
      assert.equal(health.ok, true);
      assert.equal(health.mode, "local-dry-run");
      assert.equal(health.mainnetBroadcast, false);

      // 2. Monthly-only billing plans + Extra Usage credit packs (NO free tier!)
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
        plansRes.creditPacks.map((c) => [c.id, c.amountUsd, c.amountCents, c.priceDisplay]),
        [
          ["credits_5", 5, 500, "$5"],
          ["credits_10", 10, 1000, "$10"],
          ["credits_25", 25, 2500, "$25"],
        ],
      );

      // Verify positive-margin economics invariant (max SOL cost at $150/SOL < net revenue after 30% Apple fee)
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
          assert.equal(pattern.test(text), false, `Forbidden pattern ${pattern} found in plan text: ${text}`);
        }
      }
      for (const pack of plansRes.creditPacks) {
        const text = `${pack.name} ${pack.priceDisplay} ${pack.summary}`;
        for (const pattern of FORBIDDEN_CONSUMER_JARGON) {
          assert.equal(pattern.test(text), false, `Forbidden pattern ${pattern} found in pack text: ${text}`);
        }
      }

      // 3. Zero-crypto onboarding -> starts INACTIVE (zero free writes, zero fronted cost!)
      const signInRes = await fetch(`${base}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "apple",
          handle: "mia",
          displayName: "Mia",
        }),
      });
      assert.equal(signInRes.status, 201);
      const setCookie = signInRes.headers.get("set-cookie") || "";
      assert.match(setCookie, /iq_pass_session=/);
      assert.match(setCookie, /HttpOnly/i);
      const cookiePair = setCookie.split(";")[0];

      const signInBody = (await signInRes.json()) as {
        token: string;
        session: Record<string, unknown>;
        billing: BillingUsageResponse;
      };
      assert.equal(signInBody.session.handle, "@mia");
      assert.equal(signInBody.session.subscriptionStatus, "inactive");
      assert.equal(signInBody.session.isSubscribed, false);
      assert.equal(signInBody.session.planId, null);
      assert.equal(signInBody.billing.subscriptionStatus, "inactive");
      assert.equal(signInBody.billing.isSubscribed, false);
      assert.equal(signInBody.billing.planId, null);
      assert.equal(signInBody.billing.planName, "No Active Plan");
      assert.equal(signInBody.billing.priceDisplay, "$0");
      assert.equal(signInBody.billing.usagePercent, 0);
      assert.equal(signInBody.billing.extraCreditsCents, 0);
      assert.equal(signInBody.billing.extraCreditsDisplay, "$0.00");
      assert.equal(signInBody.billing.autoUseExtraCredits, true);
      assert.equal(signInBody.billing.usingExtraCredits, false);
      // Session NEVER exposes Solana address or private key!
      assert.equal("solanaAddress" in signInBody.session, false);
      assert.equal("privateKey" in signInBody.session, false);

      // Cookie-based session lookup works seamlessly
      const sessionCheck = await fetch(`${base}/api/auth/session`, {
        headers: { Cookie: cookiePair },
      }).then((r) => r.json() as Promise<{ authenticated: boolean; session: { handle: string } }>);
      assert.equal(sessionCheck.authenticated, true);
      assert.equal(sessionCheck.session.handle, "@mia");

      // 4. Unsubscribed writes MUST fail closed with HTTP 402 (ZERO SOL fronted!)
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
        body: JSON.stringify({ kind: "note", title: "Blocked", textContent: "Unpaid vault attempt" }),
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

      // Reject legacy "free" tier and bad Apple Pay token
      const freeReject = await fetch(`${base}/api/billing/apple-pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({
          planId: "free",
          applePayToken: "apay_tok_faceid_9f8e7d6c5b4a",
          biometricVerified: true,
        }),
      });
      assert.equal(freeReject.status, 400);

      const badPayRes = await fetch(`${base}/api/billing/apple-pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ planId: "forever", applePayToken: "bad" }),
      });
      assert.equal(badPayRes.status, 400);

      // 5. Subscribe to Forever ($4.99/mo, 100 saves, 5 MB) via Apple Pay
      const subRes = await fetch(`${base}/api/billing/apple-pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({
          planId: "forever",
          applePayToken: "apay_tok_faceid_forever_001",
          cardLast4: "4242",
          biometricVerified: true,
        }),
      });
      assert.equal(subRes.status, 200);
      const subBody = (await subRes.json()) as {
        ok: boolean;
        usage: BillingUsageResponse;
        auditEntry: StewardAuditEntry;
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
      assert.equal(subBody.auditEntry.action, "billing.apple_pay_upgrade");

      // 6. Exhaust 100% of Forever's 100 monthly saves -> verify usagePercent math -> 101st fails closed (402)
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
        if (i === 1) {
          const tx = verifySerializedSolanaTx(postJson.receipt.serializedTxBase64);
          assert.equal(tx.feePayerSigValid, true);
          assert.equal(tx.authorSigValid, true);
          assert.equal(tx.programId, IQ_CODE_IN_PROGRAM_ID);
        }
      }

      // 101st post MUST fail closed with 402 (no Extra Usage credits yet)
      const overQuotaRes = await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ body: "Blocked at 100% monthly limit" }),
      });
      assert.equal(overQuotaRes.status, 402);
      const overQuotaErr = (await overQuotaRes.json()) as { error: string };
      assert.match(overQuotaErr.error, /Monthly usage reached 100%/i);

      // 7. Prepaid Extra Usage Top-Up (+$5 via Apple Pay) unlocks overage seamlessly
      const badTopup = await fetch(`${base}/api/billing/topup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ packId: "credits_999", applePayToken: "apay_tok_topup_001" }),
      });
      assert.equal(badTopup.status, 400);

      const topupRes = await fetch(`${base}/api/billing/topup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({
          packId: "credits_5",
          applePayToken: "apay_tok_faceid_topup_500",
          cardLast4: "4242",
          biometricVerified: true,
        }),
      });
      assert.equal(topupRes.status, 200);
      const topupBody = (await topupRes.json()) as {
        ok: boolean;
        receipt: TopUpReceipt;
        usage: BillingUsageResponse;
        auditEntry: StewardAuditEntry;
      };
      assert.equal(topupBody.ok, true);
      assert.equal(topupBody.receipt.packId, "credits_5");
      assert.equal(topupBody.receipt.amountUsd, 5);
      assert.equal(topupBody.receipt.paymentMethod, "Apple Pay");
      assert.equal(topupBody.usage.extraCreditsCents, 500);
      assert.equal(topupBody.usage.extraCreditsUsd, 5);
      assert.equal(topupBody.usage.extraCreditsDisplay, "$5.00");
      assert.equal(topupBody.usage.planLimitReached, true);
      assert.equal(topupBody.usage.usingExtraCredits, true);
      assert.equal(topupBody.auditEntry.action, "billing.extra_credits_topup");
      assert.equal(topupBody.auditEntry.decision, "ALLOW");

      // Overage Feed post now SUCCEEDS drawing $0.05 (5 cents) from prepaid Extra Usage!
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

      // 8. Disabling autoUseExtraCredits blocks overage even with $4.95 balance intact!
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

      // Re-enable autoUseExtraCredits -> balance stays untouched at $4.95
      const reenableRes = await fetch(`${base}/api/billing/extra-usage`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(reenableRes.status, 200);
      const reenableBody = (await reenableRes.json()) as { usage: BillingUsageResponse };
      assert.equal(reenableBody.usage.extraCreditsCents, 495);
      assert.equal(reenableBody.usage.usingExtraCredits, true);

      // 9. Switching to Forever Plus ($9.99/mo) resets monthly usage to 0% while PRESERVING $4.95 Extra Usage!
      const upgradePlusRes = await fetch(`${base}/api/billing/apple-pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({
          planId: "plus",
          applePayToken: "apay_tok_faceid_plus_002",
          cardLast4: "4242",
          biometricVerified: true,
        }),
      });
      assert.equal(upgradePlusRes.status, 200);
      const upgradePlusBody = (await upgradePlusRes.json()) as {
        ok: boolean;
        usage: BillingUsageResponse;
        auditEntry: StewardAuditEntry;
      };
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
      // Extra Usage credits strictly preserved across plan change!
      assert.equal(upgradePlusBody.usage.extraCreditsCents, 495);
      assert.equal(upgradePlusBody.usage.extraCreditsDisplay, "$4.95");

      // Post on Plus draws from monthly allowance, NOT extra credits
      const plusPostRes = await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookiePair },
        body: JSON.stringify({ body: "Fresh cycle on Forever Plus!" }),
      });
      assert.equal(plusPostRes.status, 201);
      const plusPostJson = (await plusPostRes.json()) as { usage: BillingUsageResponse };
      assert.equal(plusPostJson.usage.savesRemaining, 299);
      assert.equal(plusPostJson.usage.extraCreditsCents, 495);

      // 10. Steward policy evaluation via HTTP blocks unauthorized System Program transfer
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

      // Upload 1.45 MiB binary photo -> deducts 2 proportional save credits and updates usagePercent by media ratio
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
      // 1.45 MB of 15 MB is ~9% usagePercent (higher than 4/300 = 1%)
      assert.ok(photoJson.usage.usagePercent >= 9);

      const rawPhotoResp = await fetch(`${base}${photoJson.item.rawUrl}`, {
        headers: { Cookie: cookiePair },
      });
      const rawPhotoBuf = Buffer.from(new Uint8Array(await rawPhotoResp.arrayBuffer()));
      assert.equal(Buffer.compare(rawPhotoBuf, fakePhoto), 0);

      // Another user cannot read @mia's private vault file (403)
      const otherLogin = await fetch(`${base}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "email", handle: "@other_user" }),
      }).then((r) => r.json() as Promise<{ token: string }>);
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

      // 13. Live Watch & Live Feed hydrate real Solana MVs + zero crypto jargon / zero em-dashes / no "in Watch"
      const watchRes = await fetch(`${base}/api/watch`).then(
        (r) =>
          r.json() as Promise<{
            videos: WatchVideo[];
            musicLibraryUrl: string;
            source: string;
          }>,
      );
      assert.equal(watchRes.musicLibraryUrl, "http://127.0.0.1:4185/");
      assert.ok(watchRes.videos.length >= 4);
      const titlesJoined = watchRes.videos.map((v) => `${v.artist} ${v.title}`).join(" | ");
      assert.match(titlesJoined, /NewJeans/i);
      assert.match(titlesJoined, /ILLIT/i);
      assert.match(titlesJoined, /TOOL/i);
      assert.match(titlesJoined, /Pokemon/i);
      for (const v of watchRes.videos) {
        assert.ok(v.streamUrl.startsWith("https://gateway.solanainternet.com/media/"));
        for (const pattern of FORBIDDEN_CONSUMER_JARGON) {
          assert.equal(pattern.test(`${v.artist} ${v.title}`), false);
        }
      }

      const feedRes = await fetch(`${base}/api/feed`, {
        headers: { Cookie: cookiePair },
      }).then((r) => r.json() as Promise<{ items: FeedPost[]; liveCount: number }>);
      assert.ok(feedRes.items.length >= 6);
      assert.ok(feedRes.liveCount >= 4);
      for (const item of feedRes.items) {
        assert.equal(/in the Watch tab|in Watch/i.test(item.body), false, `Stale Watch tab reference in feed body: ${item.body}`);
        for (const pattern of FORBIDDEN_CONSUMER_JARGON) {
          assert.equal(pattern.test(item.body), false, `Forbidden pattern ${pattern} in feed body: ${item.body}`);
        }
      }
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("never allows negative Extra Usage balance when an overage upload exceeds remaining prepaid credits", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iq-pass-neg-guard-"));
    const app = createApp({ vaultStorageDir: tmpDir });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const login = await fetch(`${base}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "apple", handle: "@margin_check" }),
      }).then((r) => r.json() as Promise<{ token: string }>);
      const authHeader = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${login.token}`,
      };

      // Subscribe to Forever ($4.99/mo: 100 saves, 5 MB)
      const sub = await fetch(`${base}/api/billing/apple-pay`, {
        method: "POST",
        headers: authHeader,
        body: JSON.stringify({
          planId: "forever",
          applePayToken: "apay_tok_margin_001",
          biometricVerified: true,
        }),
      });
      assert.equal(sub.status, 200);

      // Exhaust 5 MB monthly allowance via three ~1.7 MB uploads (actually 2 x 2 MB + 1 MB = 5 MB)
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

      // Now at 100% media usage (0 B remaining) -> next upload fails closed with 402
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

      // Buy +$5 Extra Usage (500 cents). Each 2 MB overage upload costs 2*5 + 2*50 = 110 cents.
      const topup = await fetch(`${base}/api/billing/topup`, {
        method: "POST",
        headers: authHeader,
        body: JSON.stringify({
          packId: "credits_5",
          applePayToken: "apay_tok_margin_topup",
          biometricVerified: true,
        }),
      });
      assert.equal(topup.status, 200);

      // 4 uploads of 2 MB = 4 * 110 = 440 cents -> leaves 60 cents remaining!
      // (Note: 4 x 2 MB = 8 MB -> 17.6M lamports > 15M + 1M remaining cap, so test with 1 MB uploads:
      // 1 MB overage costs 1*5 + 1*50 = 55 cents, 2.2M lamports. 6 uploads = 330 cents, 13.2M lamports.
      // Plus 34 text feed overage posts = 34 * 5 = 170 cents -> exact 500 cents spent -> 0 cents left!)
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

      // Remaining balance: 500 - 330 = 170 cents. Try uploading 2 MB (costs 110 cents -> wait, try 33 feed posts = 165 cents, leaving 5 cents, then 1 MB upload costing 55 cents MUST fail 402!)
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

      // Trying a 1 MB vault upload (costs 55 cents > 5 cents remaining) MUST fail closed with 402 (never negative!)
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
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const rootHtml = await fetch(`${base}/`).then((r) => r.text());
      assert.match(rootHtml, /id='root'>SPA/);

      const spaRoute = await fetch(`${base}/watch/demo`).then((r) => r.text());
      assert.match(spaRoute, /id='root'>SPA/);

      // Encoded slash traversal bypasses WHATWG URL normalization and tests our sibling-prefix guard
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
