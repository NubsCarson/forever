import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import type {
  AccountAdvancedResponse,
  AuthSessionView,
  ChatContact,
  CreatorEarningsClaimResponse,
  CreatorEarningsResponse,
  CreatorSubscriptionResponse,
  FeedComment,
  FeedPost,
  ProfileDetailResponse,
  TipProfileResponse,
  UserProfile,
} from "../shared/types.js";
import { createApp } from "../server/app.js";
import { BillingEngine, LAMPORTS_PER_EXTRA_CENT } from "../server/billing.js";
import { CREATOR_SUBSCRIPTION_WINDOW_MS } from "../server/earnings.js";
import { StewardPolicyEngine } from "../server/steward.js";
import {
  TEST_STRIPE_WEBHOOK_SECRET,
  creditViaStripeWebhook,
  signInLocalUser,
} from "./helpers.js";

const SAMPLE_TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("BillingEngine Extra Usage Ledger & Real Subscriber Pool Math", () => {
  it("enforces fail-closed non-negative debits, proportional Steward cap expansion, and zero fake baseline subscribers", () => {
    const steward = new StewardPolicyEngine({ vaultSecret: "test-ledger-secret-001" });
    const billing = new BillingEngine(steward);

    steward.provisionUserVault("u_ledger", "@ledger_tester", null);
    billing.initializeUser("u_ledger", null);

    assert.equal(billing.getExtraCreditsCents("u_ledger"), 0);

    // Zero, negative, non-integer, or insufficient debits all fail closed with 402
    const badZero = billing.debitExtraCredits("u_ledger", 0);
    assert.equal(badZero.ok, false);
    if (!badZero.ok) assert.equal(badZero.statusCode, 402);

    const badNeg = billing.debitExtraCredits("u_ledger", -50);
    assert.equal(badNeg.ok, false);
    if (!badNeg.ok) assert.equal(badNeg.statusCode, 402);

    const badFloat = billing.debitExtraCredits("u_ledger", 12.5);
    assert.equal(badFloat.ok, false);
    if (!badFloat.ok) assert.equal(badFloat.statusCode, 402);

    const insufficient = billing.debitExtraCredits("u_ledger", 200);
    assert.equal(insufficient.ok, false);
    if (!insufficient.ok) {
      assert.equal(insufficient.statusCode, 402);
      assert.equal(insufficient.requiredCents, 200);
      assert.equal(insufficient.availableCents, 0);
    }
    assert.equal(billing.getExtraCreditsCents("u_ledger"), 0);

    // Credit adds cents + expands Steward monthlySpendCapLamports proportionally
    const capBefore = steward.getVault("u_ledger")!.policy.monthlySpendCapLamports;
    const afterCredit = billing.creditExtraCredits("u_ledger", 150, "creator-earnings-claim");
    assert.equal(afterCredit.extraCreditsCents, 150);
    assert.equal(billing.getExtraCreditsCents("u_ledger"), 150);
    const capAfter = steward.getVault("u_ledger")!.policy.monthlySpendCapLamports;
    assert.equal(capAfter, capBefore + 150 * LAMPORTS_PER_EXTRA_CENT);

    // Valid debit succeeds and never allows balance below zero
    const okDebit = billing.debitExtraCredits("u_ledger", 100);
    assert.equal(okDebit.ok, true);
    if (okDebit.ok) {
      assert.equal(okDebit.usage.extraCreditsCents, 50);
    }

    const overDebit = billing.debitExtraCredits("u_ledger", 51);
    assert.equal(overDebit.ok, false);
    if (!overDebit.ok) {
      assert.equal(overDebit.statusCode, 402);
      assert.equal(overDebit.requiredCents, 51);
      assert.equal(overDebit.availableCents, 50);
    }
    assert.equal(billing.getExtraCreditsCents("u_ledger"), 50);

    // ZERO fake baseline subscribers: starts at 0 until real subscribers activate
    const emptyPool = billing.getMonthlySubscriberPoolCents();
    assert.deepEqual(emptyPool, {
      activeSubscribers: 0,
      monthlyNetRevenueCents: 0,
      creatorPoolCents: 0,
    });

    const stripeRes = billing.processStripeWebhookEvent({
      id: "evt_unit_pool_plus_1",
      type: "checkout.session.completed",
      data: { object: { metadata: { userId: "u_ledger", planId: "plus" } } },
    });
    assert.equal(stripeRes.ok, true);

    const oneSubPool = billing.getMonthlySubscriberPoolCents();
    assert.equal(oneSubPool.activeSubscribers, 1);
    assert.equal(oneSubPool.monthlyNetRevenueCents, Math.floor(999 * 0.7));
    assert.equal(oneSubPool.creatorPoolCents, Math.floor(oneSubPool.monthlyNetRevenueCents * 0.25));
  });
});

describe("Removed Pools & Boosts, Profile Tips, Creator Subscriptions & Server-Enforced Redaction", () => {
  it("returns 404 for removed /api/pools* and /api/feed/:id/boost routes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-removed-routes-"));
    const app = createApp({
      dataDir: tmpDir,
      writeRpm: 200,
      dryRun: true,
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const user = await signInLocalUser(base, "@route_checker", "Route Checker");
      const authHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${user.token}`,
      };

      assert.equal((await fetch(`${base}/api/pools`)).status, 404);
      assert.equal(
        (
          await fetch(`${base}/api/pools`, {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ title: "Gone", description: "Gone pool", fileSizeMb: 20 }),
          })
        ).status,
        404,
      );
      assert.equal((await fetch(`${base}/api/pools/pool_missing`)).status, 404);
      assert.equal(
        (
          await fetch(`${base}/api/pools/pool_missing/pledge`, {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ amountCents: 100 }),
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await fetch(`${base}/api/feed/post_missing/boost`, {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ amountCents: 100 }),
          })
        ).status,
        404,
      );
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces private likes, Sybil-proof monthly pool share, 90/10 profile tips, idempotent claims, and disk persistence", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-tips-earnings-"));
    const app = createApp({
      dataDir: tmpDir,
      writeRpm: 500,
      dryRun: true,
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const creator = await signInLocalUser(base, "@luna_creator", "Luna Creator");
      const freeFan = await signInLocalUser(base, "@free_viewer", "Free Viewer");
      const paidFan = await signInLocalUser(base, "@paid_patron", "Paid Patron");

      await creditViaStripeWebhook(base, {
        userId: creator.session.userId,
        planId: "forever",
      });
      await creditViaStripeWebhook(base, {
        userId: paidFan.session.userId,
        planId: "plus",
      });

      const createPostRes = await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${creator.token}`,
        },
        body: JSON.stringify({
          body: "Late night modular synth jam archived forever.",
          tag: "Music",
        }),
      });
      assert.equal(createPostRes.status, 201);
      const { post: creatorPost } = (await createPostRes.json()) as { post: FeedPost };
      assert.equal("boostsCount" in creatorPost, false);
      assert.equal("boostedCents" in creatorPost, false);

      // 1. Private Likes: paidFan likes creatorPost -> visible ONLY on paidFan's own profile
      const paidLikeRes = await fetch(`${base}/api/feed/${creatorPost.id}/like`, {
        method: "POST",
        headers: { Authorization: `Bearer ${paidFan.token}` },
      });
      assert.equal(paidLikeRes.status, 200);

      const paidOwnProfile = await fetch(`${base}/api/profiles/paid_patron`, {
        headers: { Authorization: `Bearer ${paidFan.token}` },
      }).then((r) => r.json() as Promise<ProfileDetailResponse>);
      assert.equal(paidOwnProfile.likesPrivate, true);
      assert.equal(paidOwnProfile.profile.isOwnProfile, true);
      assert.ok(paidOwnProfile.likedPosts.some((p) => p.id === creatorPost.id));

      const otherViewingPaid = await fetch(`${base}/api/profiles/paid_patron`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      }).then((r) => r.json() as Promise<ProfileDetailResponse>);
      assert.equal(otherViewingPaid.likesPrivate, true);
      assert.equal(otherViewingPaid.profile.isOwnProfile, false);
      assert.deepEqual(otherViewingPaid.likedPosts, []);

      // Toggle paidFan like back off temporarily so we isolate unpaid vs paid signals cleanly
      await fetch(`${base}/api/feed/${creatorPost.id}/like`, {
        method: "POST",
        headers: { Authorization: `Bearer ${paidFan.token}` },
      });

      // 2. Subscriber-verified signals: unpaid likes + creator self-likes do NOT earn pool share
      assert.equal((await fetch(`${base}/api/earnings/me`)).status, 401);

      await fetch(`${base}/api/feed/${creatorPost.id}/like`, {
        method: "POST",
        headers: { Authorization: `Bearer ${freeFan.token}` },
      });
      await fetch(`${base}/api/feed/${creatorPost.id}/like`, {
        method: "POST",
        headers: { Authorization: `Bearer ${creator.token}` },
      });

      const earningsBeforePaid = await fetch(`${base}/api/earnings/me`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      }).then((r) => r.json() as Promise<CreatorEarningsResponse>);
      assert.equal(earningsBeforePaid.subscriberVerifiedLikes, 0);
      assert.equal(earningsBeforePaid.subscriberVerifiedReplies, 0);
      assert.ok(earningsBeforePaid.monthlyPoolTotalCents > 0);
      assert.equal(earningsBeforePaid.estimatedMonthlyPoolShareCents, 0);
      assert.equal(earningsBeforePaid.tipsCents, 0);
      assert.equal(earningsBeforePaid.subscriptionsCents, 0);
      assert.equal(earningsBeforePaid.claimableCents, 0);

      assert.equal(
        (
          await fetch(`${base}/api/earnings/claim`, {
            method: "POST",
            headers: { Authorization: `Bearer ${creator.token}` },
          })
        ).status,
        400,
      );

      // Active paid subscriber likes AND replies to creatorPost
      await fetch(`${base}/api/feed/${creatorPost.id}/like`, {
        method: "POST",
        headers: { Authorization: `Bearer ${paidFan.token}` },
      });
      const paidReplyRes = await fetch(`${base}/api/feed/${creatorPost.id}/comments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${paidFan.token}`,
        },
        body: JSON.stringify({ body: "Incredible synth textures on this recording!" }),
      });
      assert.equal(paidReplyRes.status, 201);

      const earningsAfterSub = await fetch(`${base}/api/earnings/me`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      }).then((r) => r.json() as Promise<CreatorEarningsResponse>);
      assert.equal(earningsAfterSub.subscriberVerifiedLikes, 1);
      assert.equal(earningsAfterSub.subscriberVerifiedReplies, 1);
      assert.equal(
        earningsAfterSub.estimatedMonthlyPoolShareCents,
        earningsAfterSub.monthlyPoolTotalCents,
      );

      // 3. Profile Tipping: auth, unknown profile, amount validation, self-tip rejection, 402 fail-closed, 90/10 split
      const unauthTip = await fetch(`${base}/api/profiles/luna_creator/tip`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountCents: 200 }),
      });
      assert.equal(unauthTip.status, 401);

      const missingTip = await fetch(`${base}/api/profiles/nobody_here_xyz/tip`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${paidFan.token}`,
        },
        body: JSON.stringify({ amountCents: 200 }),
      });
      assert.equal(missingTip.status, 404);

      for (const badAmount of [0, -200, 25, 100, 999, "500"]) {
        const badRes = await fetch(`${base}/api/profiles/luna_creator/tip`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${paidFan.token}`,
          },
          body: JSON.stringify({ amountCents: badAmount }),
        });
        assert.equal(badRes.status, 400, `Tip amount ${String(badAmount)} must fail 400`);
      }

      const selfTip = await fetch(`${base}/api/profiles/luna_creator/tip`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${creator.token}`,
        },
        body: JSON.stringify({ amountCents: 200 }),
      });
      assert.equal(selfTip.status, 400);

      const unpaidTip = await fetch(`${base}/api/profiles/luna_creator/tip`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${paidFan.token}`,
        },
        body: JSON.stringify({ amountCents: 500, note: "Great set!" }),
      });
      assert.equal(unpaidTip.status, 402);
      const unpaidTipErr = (await unpaidTip.json()) as {
        requiredCents: number;
        availableCents: number;
      };
      assert.equal(unpaidTipErr.requiredCents, 500);
      assert.equal(unpaidTipErr.availableCents, 0);

      // Top up +$10 (1000 cents) Extra Usage for paidFan via Stripe webhook
      await creditViaStripeWebhook(base, {
        userId: paidFan.session.userId,
        creditPackId: "credits_10",
      });

      // $2 tip -> 90% ($1.80 = 180c) creator / 10% (20c) platform
      const tip1Res = await fetch(`${base}/api/profiles/luna_creator/tip`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${paidFan.token}`,
        },
        body: JSON.stringify({ amountCents: 200, note: "Coffee for the studio" }),
      });
      assert.equal(tip1Res.status, 200);
      const tip1 = (await tip1Res.json()) as TipProfileResponse;
      assert.equal(tip1.ok, true);
      assert.equal(tip1.tip.creatorHandle, "@luna_creator");
      assert.equal(tip1.tip.fromHandle, "@paid_patron");
      assert.equal(tip1.tip.amountCents, 200);
      assert.equal(tip1.tip.creatorShareCents, 180);
      assert.equal(tip1.platformFeeCents, 20);
      assert.equal(tip1.tip.note, "Coffee for the studio");
      assert.equal(tip1.usage.extraCreditsCents, 800);

      // $5 tip -> 90% ($4.50 = 450c) creator / 10% (50c) platform
      const tip2Res = await fetch(`${base}/api/profiles/luna_creator/tip`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${paidFan.token}`,
        },
        body: JSON.stringify({ amountCents: 500 }),
      });
      assert.equal(tip2Res.status, 200);
      const tip2 = (await tip2Res.json()) as TipProfileResponse;
      assert.equal(tip2.tip.creatorShareCents, 450);
      assert.equal(tip2.platformFeeCents, 50);
      assert.equal(tip2.usage.extraCreditsCents, 300);

      // $10 tip with only $3 remaining fails closed 402
      const overTip = await fetch(`${base}/api/profiles/luna_creator/tip`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${paidFan.token}`,
        },
        body: JSON.stringify({ amountCents: 1000 }),
      });
      assert.equal(overTip.status, 402);

      // 4. Creator checks earnings & claims into Extra Usage credits (idempotent)
      const preClaimEarnings = await fetch(`${base}/api/earnings/me`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      }).then((r) => r.json() as Promise<CreatorEarningsResponse>);
      assert.equal(preClaimEarnings.tipsCents, 630);
      assert.equal(preClaimEarnings.recentTips.length, 2);
      assert.equal(preClaimEarnings.recentTips[0].fromHandle, "@paid_patron");
      assert.equal(preClaimEarnings.recentTips[0].amountCents, 500);
      assert.equal(preClaimEarnings.recentTips[1].note, "Coffee for the studio");
      const expectedClaimable =
        preClaimEarnings.tipsCents + preClaimEarnings.estimatedMonthlyPoolShareCents;
      assert.equal(preClaimEarnings.claimableCents, expectedClaimable);

      const advBeforeClaim = await fetch(`${base}/api/account/advanced`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      }).then((r) => r.json() as Promise<AccountAdvancedResponse>);
      const capBeforeClaim = advBeforeClaim.policy.monthlySpendCapLamports;

      const claimRes = await fetch(`${base}/api/earnings/claim`, {
        method: "POST",
        headers: { Authorization: `Bearer ${creator.token}` },
      });
      assert.equal(claimRes.status, 200);
      const claimJson = (await claimRes.json()) as CreatorEarningsClaimResponse;
      assert.equal(claimJson.ok, true);
      assert.equal(claimJson.claimedCents, expectedClaimable);
      assert.equal(claimJson.usage.extraCreditsCents, expectedClaimable);
      assert.equal(claimJson.earnings.claimedCents, expectedClaimable);
      assert.equal(claimJson.earnings.claimableCents, 0);

      const advAfterClaim = await fetch(`${base}/api/account/advanced`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      }).then((r) => r.json() as Promise<AccountAdvancedResponse>);
      assert.equal(
        advAfterClaim.policy.monthlySpendCapLamports,
        capBeforeClaim + expectedClaimable * LAMPORTS_PER_EXTRA_CENT,
      );

      // Second claim is idempotently rejected with 400
      assert.equal(
        (
          await fetch(`${base}/api/earnings/claim`, {
            method: "POST",
            headers: { Authorization: `Bearer ${creator.token}` },
          })
        ).status,
        400,
      );

      // Verify earnings.json persists across server restart
      assert.equal(fs.existsSync(path.join(tmpDir, "earnings.json")), true);

      const app2 = createApp({
        dataDir: tmpDir,
        writeRpm: 500,
        dryRun: true,
        stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
      });
      await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
      const base2 = `http://127.0.0.1:${(app2.server.address() as AddressInfo).port}`;

      try {
        const creatorReloaded = await signInLocalUser(base2, "@luna_creator", "Luna Creator");
        const reloadedEarnings = await fetch(`${base2}/api/earnings/me`, {
          headers: { Authorization: `Bearer ${creatorReloaded.token}` },
        }).then((r) => r.json() as Promise<CreatorEarningsResponse>);
        assert.equal(reloadedEarnings.tipsCents, 630);
        assert.equal(reloadedEarnings.claimedCents, expectedClaimable);
        assert.equal(reloadedEarnings.claimableCents, 0);
        assert.equal(reloadedEarnings.recentTips.length, 2);
      } finally {
        app2.server.close();
      }
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces creator subscriptions (tiers, 90/10 split, idempotent active sub, 402 fail-closed, 30d window, persistence) and strict server-side redaction of subscriber-only posts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-subs-redact-"));
    const app = createApp({
      dataDir: tmpDir,
      writeRpm: 500,
      dryRun: true,
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

    try {
      const creator = await signInLocalUser(base, "@synth_artist", "Synth Artist");
      const fan = await signInLocalUser(base, "@super_fan", "Super Fan");
      const outsider = await signInLocalUser(base, "@outsider", "Outsider");

      await creditViaStripeWebhook(base, {
        userId: creator.session.userId,
        planId: "forever",
      });
      await creditViaStripeWebhook(base, {
        userId: fan.session.userId,
        planId: "forever",
      });
      await creditViaStripeWebhook(base, {
        userId: outsider.session.userId,
        planId: "forever",
      });

      // 1. Default profile has subscriptions disabled, price 499
      const initialProfile = (await fetch(`${base}/api/profiles/synth_artist`).then((r) =>
        r.json(),
      )) as ProfileDetailResponse;
      assert.equal(initialProfile.profile.subscriptionsEnabled, false);
      assert.equal(initialProfile.profile.subscriptionPriceCents, 499);
      assert.equal(initialProfile.profile.subscribersCount, 0);
      assert.equal(initialProfile.profile.isSubscribedToCreator, false);

      // Subscribing while disabled returns 400
      const subDisabled = await fetch(`${base}/api/profiles/synth_artist/subscribe`, {
        method: "POST",
        headers: { Authorization: `Bearer ${fan.token}` },
      });
      assert.equal(subDisabled.status, 400);

      // Invalid tier prices & non-boolean toggle rejected with 400
      for (const badPrice of [0, 199, 500, 1999, "499"]) {
        const res = await fetch(`${base}/api/profiles/me`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${creator.token}`,
          },
          body: JSON.stringify({ subscriptionPriceCents: badPrice }),
        });
        assert.equal(res.status, 400, `Price ${String(badPrice)} must fail 400`);
      }

      const badToggle = await fetch(`${base}/api/profiles/me`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${creator.token}`,
        },
        body: JSON.stringify({ subscriptionsEnabled: "yes" }),
      });
      assert.equal(badToggle.status, 400);

      // Enable subscriptions at $4.99/mo (499) via PUT /api/profiles/me
      const enableRes = await fetch(`${base}/api/profiles/me`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${creator.token}`,
        },
        body: JSON.stringify({ subscriptionsEnabled: true, subscriptionPriceCents: 499 }),
      });
      assert.equal(enableRes.status, 200);
      const enableJson = (await enableRes.json()) as { profile: UserProfile };
      assert.equal(enableJson.profile.subscriptionsEnabled, true);
      assert.equal(enableJson.profile.subscriptionPriceCents, 499);

      // 2. Creator publishes a subscribers-only photo post + a public post + replies to own exclusive post
      const secretBody = "TOP_SECRET_UNRELEASED_TRACK_STEMS_LINK_98765";
      const secretMediaUrl = "/api/watch/image/exclusive_cover_art_secret_hash";

      const exclusivePostRes = await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${creator.token}`,
        },
        body: JSON.stringify({
          body: secretBody,
          tag: "Photo",
          mediaUrl: secretMediaUrl,
          subscribersOnly: true,
        }),
      });
      assert.equal(exclusivePostRes.status, 201);
      const { post: exclusivePost } = (await exclusivePostRes.json()) as { post: FeedPost };
      assert.equal(exclusivePost.subscribersOnly, true);
      assert.equal(exclusivePost.lockedForViewer, false);
      assert.equal(exclusivePost.body, secretBody);
      assert.equal(exclusivePost.mediaUrl, secretMediaUrl);

      const authorReplyRes = await fetch(`${base}/api/feed/${exclusivePost.id}/comments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${creator.token}`,
        },
        body: JSON.stringify({ body: "Behind the scenes notes for subscribers only!" }),
      });
      assert.equal(authorReplyRes.status, 201);

      // 3. Author sees full post & comments
      const authorFeed = (await fetch(`${base}/api/feed`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      }).then((r) => r.json())) as { items: FeedPost[] };
      const authorView = authorFeed.items.find((p) => p.id === exclusivePost.id);
      assert.ok(authorView);
      assert.equal(authorView.body, secretBody);
      assert.equal(authorView.mediaUrl, secretMediaUrl);
      assert.equal(authorView.imageUrl, secretMediaUrl);
      assert.equal(authorView.lockedForViewer, false);

      const authorComments = await fetch(`${base}/api/feed/${exclusivePost.id}/comments`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      });
      assert.equal(authorComments.status, 200);

      // 4. Guest AND non-subscriber get STRICT server-side redaction + HTTP 403 on comments
      for (const viewerHeaders of [
        {} as Record<string, string>,
        { Authorization: `Bearer ${fan.token}` },
        { Authorization: `Bearer ${outsider.token}` },
      ]) {
        const rawFeedText = await fetch(`${base}/api/feed`, { headers: viewerHeaders }).then((r) =>
          r.text(),
        );
        assert.equal(
          rawFeedText.includes(secretBody),
          false,
          "Locked post body MUST NOT appear in /api/feed JSON",
        );
        assert.equal(
          rawFeedText.includes(secretMediaUrl),
          false,
          "Locked post mediaUrl MUST NOT appear in /api/feed JSON",
        );

        const parsedFeed = JSON.parse(rawFeedText) as { items: FeedPost[] };
        const lockedItem = parsedFeed.items.find((p) => p.id === exclusivePost.id);
        assert.ok(lockedItem);
        assert.equal(lockedItem.subscribersOnly, true);
        assert.equal(lockedItem.lockedForViewer, true);
        assert.equal(lockedItem.body, "");
        assert.equal(lockedItem.mediaUrl, undefined);
        assert.equal(lockedItem.imageUrl, undefined);
        assert.equal(lockedItem.subject, undefined);
        assert.equal(lockedItem.videoUrl, undefined);
        assert.equal(lockedItem.videoPosterUrl, undefined);
        assert.equal(lockedItem.requiredSubscriptionPriceCents, 499);

        // Locked media post excluded from /api/feed?filter=media
        const mediaFeed = (await fetch(`${base}/api/feed?filter=media`, {
          headers: viewerHeaders,
        }).then((r) => r.json())) as { items: FeedPost[] };
        assert.equal(
          mediaFeed.items.some((p) => p.id === exclusivePost.id),
          false,
        );

        // Profile response also redacts in posts & exclusivePosts and excludes from mediaPosts
        const profText = await fetch(`${base}/api/profiles/synth_artist`, {
          headers: viewerHeaders,
        }).then((r) => r.text());
        assert.equal(profText.includes(secretBody), false);
        assert.equal(profText.includes(secretMediaUrl), false);
        const profJson = JSON.parse(profText) as ProfileDetailResponse;
        assert.equal(profJson.exclusivePosts.length, 1);
        assert.equal(profJson.exclusivePosts[0].lockedForViewer, true);
        assert.equal(profJson.mediaPosts.length, 0);

        // GET /api/feed/:postId/comments returns 403
        const getCommentsRes = await fetch(`${base}/api/feed/${exclusivePost.id}/comments`, {
          headers: viewerHeaders,
        });
        assert.equal(getCommentsRes.status, 403);
      }

      // POST /api/feed/:postId/comments by non-subscriber returns 403 and consumes 0 saves
      const blockedCommentRes = await fetch(`${base}/api/feed/${exclusivePost.id}/comments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${fan.token}`,
        },
        body: JSON.stringify({ body: "Trying to comment on locked post" }),
      });
      assert.equal(blockedCommentRes.status, 403);
      assert.equal(app.billing.getUsage(fan.session.userId).savesUsed, 0);

      // 5. Subscribe validations: 401 unauth, 400 self-subscribe, 402 insufficient credits
      assert.equal(
        (await fetch(`${base}/api/profiles/synth_artist/subscribe`, { method: "POST" })).status,
        401,
      );
      assert.equal(
        (
          await fetch(`${base}/api/profiles/synth_artist/subscribe`, {
            method: "POST",
            headers: { Authorization: `Bearer ${creator.token}` },
          })
        ).status,
        400,
      );

      const unpaidSub = await fetch(`${base}/api/profiles/synth_artist/subscribe`, {
        method: "POST",
        headers: { Authorization: `Bearer ${fan.token}` },
      });
      assert.equal(unpaidSub.status, 402);
      const unpaidSubBody = (await unpaidSub.json()) as {
        requiredCents: number;
        availableCents: number;
      };
      assert.equal(unpaidSubBody.requiredCents, 499);
      assert.equal(unpaidSubBody.availableCents, 0);

      // Top up +$10 (1000 cents) Extra Credits for fan -> subscribe succeeds (90/10 split: 449 / 50)
      await creditViaStripeWebhook(base, {
        userId: fan.session.userId,
        creditPackId: "credits_10",
      });

      const subRes = await fetch(`${base}/api/profiles/synth_artist/subscribe`, {
        method: "POST",
        headers: { Authorization: `Bearer ${fan.token}` },
      });
      assert.equal(subRes.status, 200);
      const subJson = (await subRes.json()) as CreatorSubscriptionResponse;
      assert.equal(subJson.ok, true);
      assert.equal(subJson.creatorHandle, "@synth_artist");
      assert.equal(subJson.isSubscribedToCreator, true);
      assert.equal(subJson.subscribersCount, 1);
      assert.equal(subJson.priceCents, 499);
      assert.equal(subJson.creatorShareCents, 449);
      assert.equal(subJson.platformFeeCents, 50);
      assert.ok(subJson.expiresAt && Date.parse(subJson.expiresAt) > Date.now() + 29 * 86400 * 1000);
      assert.equal(subJson.usage.extraCreditsCents, 501);

      // Idempotent repeat subscribe does NOT double-charge
      const dupSubRes = await fetch(`${base}/api/profiles/synth_artist/subscribe`, {
        method: "POST",
        headers: { Authorization: `Bearer ${fan.token}` },
      });
      assert.equal(dupSubRes.status, 200);
      const dupSubJson = (await dupSubRes.json()) as CreatorSubscriptionResponse;
      assert.equal(dupSubJson.alreadySubscribed, true);
      assert.equal(dupSubJson.creatorShareCents, 0);
      assert.equal(dupSubJson.platformFeeCents, 0);
      assert.equal(dupSubJson.usage.extraCreditsCents, 501);

      // 6. Subscribing IMMEDIATELY unlocks full post body, media, and comments for fan (while outsider stays locked!)
      const unlockedFeed = (await fetch(`${base}/api/feed`, {
        headers: { Authorization: `Bearer ${fan.token}` },
      }).then((r) => r.json())) as { items: FeedPost[] };
      const unlockedPost = unlockedFeed.items.find((p) => p.id === exclusivePost.id);
      assert.ok(unlockedPost);
      assert.equal(unlockedPost.lockedForViewer, false);
      assert.equal(unlockedPost.body, secretBody);
      assert.equal(unlockedPost.mediaUrl, secretMediaUrl);
      assert.equal(unlockedPost.imageUrl, secretMediaUrl);

      const unlockedCommentsRes = await fetch(`${base}/api/feed/${exclusivePost.id}/comments`, {
        headers: { Authorization: `Bearer ${fan.token}` },
      });
      assert.equal(unlockedCommentsRes.status, 200);
      const unlockedComments = (await unlockedCommentsRes.json()) as {
        post: FeedPost;
        comments: FeedComment[];
      };
      assert.equal(unlockedComments.post.body, secretBody);
      assert.equal(unlockedComments.comments.length, 1);

      const fanCommentRes = await fetch(`${base}/api/feed/${exclusivePost.id}/comments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${fan.token}`,
        },
        body: JSON.stringify({ body: "Thank you for sharing the stems!" }),
      });
      assert.equal(fanCommentRes.status, 201);

      // Outsider is STILL locked out
      const outsiderCommentsRes = await fetch(`${base}/api/feed/${exclusivePost.id}/comments`, {
        headers: { Authorization: `Bearer ${outsider.token}` },
      });
      assert.equal(outsiderCommentsRes.status, 403);

      // Creator earnings reflect 449c subscription share + 1 active subscriber
      const creatorEarnings = (await fetch(`${base}/api/earnings/me`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      }).then((r) => r.json())) as CreatorEarningsResponse;
      assert.equal(creatorEarnings.subscriptionsCents, 449);
      assert.equal(creatorEarnings.activeSubscribersCount, 1);
      assert.ok(creatorEarnings.claimableCents >= 449);

      // Verify 30-day window expiry helper directly
      assert.equal(
        app.earnings.isActiveCreatorSubscriber("@super_fan", "@synth_artist", Date.now()),
        true,
      );
      assert.equal(
        app.earnings.isActiveCreatorSubscriber(
          "@super_fan",
          "@synth_artist",
          Date.now() + CREATOR_SUBSCRIPTION_WINDOW_MS + 1000,
        ),
        false,
      );

      // 7. Verify persistence across server restart (subscriptions.json + profiles.json + feed.json)
      assert.equal(fs.existsSync(path.join(tmpDir, "subscriptions.json")), true);

      const app2 = createApp({
        dataDir: tmpDir,
        writeRpm: 500,
        dryRun: true,
        stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
      });
      await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
      const base2 = `http://127.0.0.1:${(app2.server.address() as AddressInfo).port}`;

      try {
        const fanReloaded = await signInLocalUser(base2, "@super_fan", "Super Fan");
        const reloadedProfile = (await fetch(`${base2}/api/profiles/synth_artist`, {
          headers: { Authorization: `Bearer ${fanReloaded.token}` },
        }).then((r) => r.json())) as ProfileDetailResponse;
        assert.equal(reloadedProfile.profile.subscriptionsEnabled, true);
        assert.equal(reloadedProfile.profile.subscriptionPriceCents, 499);
        assert.equal(reloadedProfile.profile.isSubscribedToCreator, true);
        assert.equal(reloadedProfile.profile.subscribersCount, 1);
        assert.equal(reloadedProfile.exclusivePosts[0]?.body, secretBody);
        assert.equal(reloadedProfile.exclusivePosts[0]?.lockedForViewer, false);

        // Cancel via DELETE /api/profiles/:handle/subscribe immediately re-locks content
        const cancelRes = await fetch(`${base2}/api/profiles/synth_artist/subscribe`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${fanReloaded.token}` },
        });
        assert.equal(cancelRes.status, 200);
        const cancelJson = (await cancelRes.json()) as CreatorSubscriptionResponse;
        assert.equal(cancelJson.isSubscribedToCreator, false);
        assert.equal(cancelJson.subscribersCount, 0);

        const relockedComments = await fetch(`${base2}/api/feed/${exclusivePost.id}/comments`, {
          headers: { Authorization: `Bearer ${fanReloaded.token}` },
        });
        assert.equal(relockedComments.status, 403);

        const relockedFeed = (await fetch(`${base2}/api/feed`, {
          headers: { Authorization: `Bearer ${fanReloaded.token}` },
        }).then((r) => r.json())) as { items: FeedPost[] };
        const relockedItem = relockedFeed.items.find((p) => p.id === exclusivePost.id);
        assert.equal(relockedItem?.lockedForViewer, true);
        assert.equal(relockedItem?.body, "");

        // Publishing a subscribers-only post auto-enables creator subscriptions if off
        const autoCreator = await signInLocalUser(base2, "@auto_sub_creator", "Auto Sub Creator");
        await creditViaStripeWebhook(base2, {
          userId: autoCreator.session.userId,
          planId: "forever",
        });
        const autoPostRes = await fetch(`${base2}/api/feed`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${autoCreator.token}`,
          },
          body: JSON.stringify({
            body: "Auto-enabled exclusive drop!",
            subscribersOnly: true,
          }),
        });
        assert.equal(autoPostRes.status, 201);
        const autoProf = (await fetch(`${base2}/api/profiles/auto_sub_creator`).then((r) =>
          r.json(),
        )) as ProfileDetailResponse;
        assert.equal(autoProf.profile.subscriptionsEnabled, true);
        assert.equal(autoProf.profile.subscriptionPriceCents, 499);
      } finally {
        app2.server.close();
      }
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports uploaded Profile Pictures (data URL), propagation across feed/comments/chat, persistence, and rejects unsafe schemes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-avatars-"));
    const app = createApp({
      dataDir: tmpDir,
      writeRpm: 500,
      dryRun: true,
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const artist = await signInLocalUser(base, "@kora", "Kora");
      await creditViaStripeWebhook(base, {
        userId: artist.session.userId,
        planId: "forever",
      });

      const createdPost = (await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${artist.token}`,
        },
        body: JSON.stringify({ body: "Testing avatar sync across posts!" }),
      }).then((r) => r.json())) as { post: FeedPost };

      await fetch(`${base}/api/feed/${createdPost.post.id}/comments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${artist.token}`,
        },
        body: JSON.stringify({ body: "Testing avatar sync across comments!" }),
      });

      // Reject unsafe schemes, legacy /avatars/ preset paths, SVG XSS, and oversized (>280 KB) data URIs
      const oversizedB64 = Buffer.alloc(290 * 1024, 0x61).toString("base64");
      const badAvatars = [
        "javascript:alert(1)",
        "https://evil.example/avatar.png",
        "data:text/html;base64,PHNjcmlwdD48L3NjcmlwdD4=",
        "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
        "/avatars/fake.webp",
        "/avatars/../secret.png",
        `data:image/png;base64,${oversizedB64}`,
      ];
      for (const bad of badAvatars) {
        const res = await fetch(`${base}/api/profiles/me`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${artist.token}`,
          },
          body: JSON.stringify({ avatarUrl: bad }),
        });
        assert.equal(res.status, 400, `Unsafe avatarUrl ${bad.slice(0, 40)} must be rejected`);
      }

      // Valid PNG data URL saves, propagates to session, profile, feed posts, comments, and chat contacts
      const putRes = await fetch(`${base}/api/profiles/me`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${artist.token}`,
        },
        body: JSON.stringify({ avatarUrl: SAMPLE_TINY_PNG_DATA_URL }),
      });
      assert.equal(putRes.status, 200);
      const putJson = (await putRes.json()) as {
        profile: { avatarUrl?: string };
        session: AuthSessionView;
      };
      assert.equal(putJson.profile.avatarUrl, SAMPLE_TINY_PNG_DATA_URL);
      assert.equal(putJson.session.avatarUrl, SAMPLE_TINY_PNG_DATA_URL);

      const feedSynced = await fetch(`${base}/api/feed`).then(
        (r) => r.json() as Promise<{ items: FeedPost[] }>,
      );
      assert.equal(
        feedSynced.items.find((p) => p.id === createdPost.post.id)?.avatarUrl,
        SAMPLE_TINY_PNG_DATA_URL,
      );

      const commentsSynced = await fetch(
        `${base}/api/feed/${createdPost.post.id}/comments`,
      ).then((r) => r.json() as Promise<{ comments: FeedComment[] }>);
      assert.equal(
        commentsSynced.comments.find((c) => c.authorHandle === "@kora")?.avatarUrl,
        SAMPLE_TINY_PNG_DATA_URL,
      );

      const other = await signInLocalUser(base, "@watcher", "Watcher");
      const chatLookup = await fetch(`${base}/api/chat/directory?q=kora`, {
        headers: { Authorization: `Bearer ${other.token}` },
      }).then((r) => r.json() as Promise<{ users: ChatContact[] }>);
      assert.equal(chatLookup.users[0]?.avatarUrl, SAMPLE_TINY_PNG_DATA_URL);

      // Persists across server restart
      const app2 = createApp({ dataDir: tmpDir, dryRun: true });
      await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
      const base2 = `http://127.0.0.1:${(app2.server.address() as AddressInfo).port}`;

      try {
        const reloadedProfile = await fetch(`${base2}/api/profiles/kora`).then(
          (r) => r.json() as Promise<ProfileDetailResponse>,
        );
        assert.equal(reloadedProfile.profile.avatarUrl, SAMPLE_TINY_PNG_DATA_URL);

        const reloadedSignIn = await signInLocalUser(base2, "@kora", "Kora");
        assert.equal(reloadedSignIn.session.avatarUrl, SAMPLE_TINY_PNG_DATA_URL);

        const clearRes = await fetch(`${base2}/api/profiles/me`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${reloadedSignIn.token}`,
          },
          body: JSON.stringify({ avatarUrl: "" }),
        });
        assert.equal(clearRes.status, 200);
        const clearJson = (await clearRes.json()) as {
          profile: { avatarUrl?: string };
          session: AuthSessionView;
        };
        assert.equal(clearJson.profile.avatarUrl, undefined);
        assert.equal(clearJson.session.avatarUrl, undefined);
      } finally {
        app2.server.close();
      }
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
