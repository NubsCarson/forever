import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import type {
  AccountAdvancedResponse,
  AuthSessionView,
  BillingUsageResponse,
  BoostPostResponse,
  ChatContact,
  CreatorEarningsClaimResponse,
  CreatorEarningsResponse,
  FeedComment,
  FeedPost,
  ProfileDetailResponse,
} from "../shared/types.js";
import { createApp } from "../server/app.js";
import { BillingEngine, LAMPORTS_PER_EXTRA_CENT } from "../server/billing.js";
import { StewardPolicyEngine } from "../server/steward.js";

const SAMPLE_TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function signInUser(
  base: string,
  handle: string,
  displayName?: string,
): Promise<{ token: string; session: AuthSessionView; billing: BillingUsageResponse }> {
  const res = await fetch(`${base}/api/auth/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "apple", handle, displayName }),
  });
  assert.equal(res.status, 201);
  return (await res.json()) as {
    token: string;
    session: AuthSessionView;
    billing: BillingUsageResponse;
  };
}

async function subscribeUser(base: string, token: string, planId: "forever" | "plus" | "pro" = "forever") {
  const res = await fetch(`${base}/api/billing/apple-pay`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      planId,
      applePayToken: `apay_tok_${planId}_12345678`,
      cardLast4: "4242",
      biometricVerified: true,
    }),
  });
  assert.equal(res.status, 200);
  return res.json();
}

async function topUpExtraCredits(
  base: string,
  token: string,
  packId: "credits_5" | "credits_10" | "credits_25" = "credits_5",
) {
  const res = await fetch(`${base}/api/billing/topup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      packId,
      applePayToken: `apay_topup_${packId}_12345678`,
      cardLast4: "4242",
      biometricVerified: true,
    }),
  });
  assert.equal(res.status, 200);
  return res.json();
}

describe("BillingEngine Extra Usage Ledger & Monthly Subscriber Pool Helpers", () => {
  it("enforces fail-closed non-negative debits, proportional Steward cap expansion on credit, and 25% pool math", () => {
    const steward = new StewardPolicyEngine({ vaultSecret: "test-ledger-secret-001" });
    const dryBilling = new BillingEngine(steward, { mode: "local-dry-run" });

    steward.provisionUserVault("u_ledger", "@ledger_tester", null);
    dryBilling.initializeUser("u_ledger", null);

    assert.equal(dryBilling.getExtraCreditsCents("u_ledger"), 0);

    // Zero, negative, non-integer, or insufficient debits all fail closed with 402
    const badZero = dryBilling.debitExtraCredits("u_ledger", 0, "invalid");
    assert.equal(badZero.ok, false);
    if (!badZero.ok) assert.equal(badZero.statusCode, 402);

    const badNeg = dryBilling.debitExtraCredits("u_ledger", -50, "invalid");
    assert.equal(badNeg.ok, false);
    if (!badNeg.ok) assert.equal(badNeg.statusCode, 402);

    const badFloat = dryBilling.debitExtraCredits("u_ledger", 12.5, "invalid");
    assert.equal(badFloat.ok, false);
    if (!badFloat.ok) assert.equal(badFloat.statusCode, 402);

    const insufficient = dryBilling.debitExtraCredits("u_ledger", 25, "boost");
    assert.equal(insufficient.ok, false);
    if (!insufficient.ok) {
      assert.equal(insufficient.statusCode, 402);
      assert.equal(insufficient.requiredCents, 25);
      assert.equal(insufficient.availableCents, 0);
    }
    assert.equal(dryBilling.getExtraCreditsCents("u_ledger"), 0);

    // Credit adds cents + expands Steward monthlySpendCapLamports proportionally
    const capBefore = steward.getVault("u_ledger")!.policy.monthlySpendCapLamports;
    const afterCredit = dryBilling.creditExtraCredits("u_ledger", 150, "creator-earnings-claim");
    assert.equal(afterCredit.extraCreditsCents, 150);
    assert.equal(dryBilling.getExtraCreditsCents("u_ledger"), 150);
    const capAfter = steward.getVault("u_ledger")!.policy.monthlySpendCapLamports;
    assert.equal(capAfter, capBefore + 150 * LAMPORTS_PER_EXTRA_CENT);

    // Valid debit succeeds and never allows balance below zero
    const okDebit = dryBilling.debitExtraCredits("u_ledger", 100, "pool-pledge");
    assert.equal(okDebit.ok, true);
    if (okDebit.ok) {
      assert.equal(okDebit.usage.extraCreditsCents, 50);
    }

    const overDebit = dryBilling.debitExtraCredits("u_ledger", 51, "too-much");
    assert.equal(overDebit.ok, false);
    if (!overDebit.ok) {
      assert.equal(overDebit.statusCode, 402);
      assert.equal(overDebit.requiredCents, 51);
      assert.equal(overDebit.availableCents, 50);
    }
    assert.equal(dryBilling.getExtraCreditsCents("u_ledger"), 50);

    // Monthly subscriber pool in local-dry-run includes 48-subscriber baseline + real subscribers
    const basePool = dryBilling.getMonthlySubscriberPoolCents();
    assert.equal(basePool.activeSubscribers, 48);
    assert.ok(basePool.monthlyNetRevenueCents > 0);
    assert.equal(basePool.creatorPoolCents, Math.floor(basePool.monthlyNetRevenueCents * 0.25));

    const payRes = dryBilling.processApplePay("u_ledger", {
      planId: "forever",
      applePayToken: "apay_pool_check_001",
      biometricVerified: true,
    });
    assert.equal(payRes.ok, true);

    const updatedPool = dryBilling.getMonthlySubscriberPoolCents();
    assert.equal(updatedPool.activeSubscribers, 49);
    assert.equal(updatedPool.monthlyNetRevenueCents, basePool.monthlyNetRevenueCents + 349);
    assert.equal(updatedPool.creatorPoolCents, Math.floor(updatedPool.monthlyNetRevenueCents * 0.25));

    // Production mode has zero baseline cohort (strictly zero fronted costs)
    const prodBilling = new BillingEngine(steward, { mode: "production" });
    const emptyProdPool = prodBilling.getMonthlySubscriberPoolCents();
    assert.deepEqual(emptyProdPool, {
      activeSubscribers: 0,
      monthlyNetRevenueCents: 0,
      creatorPoolCents: 0,
    });
    prodBilling.processApplePay("u_ledger", {
      planId: "plus",
      applePayToken: "apay_prod_pool_001",
      biometricVerified: true,
    });
    const oneSubProdPool = prodBilling.getMonthlySubscriberPoolCents();
    assert.equal(oneSubProdPool.activeSubscribers, 1);
    assert.equal(oneSubProdPool.monthlyNetRevenueCents, Math.floor(999 * 0.7));
    assert.equal(oneSubProdPool.creatorPoolCents, Math.floor(oneSubProdPool.monthlyNetRevenueCents * 0.25));
  });
});

describe("Private Likes, Subscriber-Funded Creator Earnings, 1-Tap Boosts & Profile Avatars", () => {
  it("enforces strictly private likes, Sybil-proof subscriber pool share, 90/10 boosts, idempotent claims, and disk persistence", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-earnings-"));
    const app = createApp({ dataDir: tmpDir, writeRpm: 500 });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Set up creator, unpaid fan, and active paid subscriber fan
      const creator = await signInUser(base, "@luna_creator", "Luna Creator");
      const freeFan = await signInUser(base, "@free_viewer", "Free Viewer");
      const paidFan = await signInUser(base, "@paid_patron", "Paid Patron");

      await subscribeUser(base, creator.token, "forever");
      await subscribeUser(base, paidFan.token, "plus");

      // Creator publishes a permanent post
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
      assert.equal(creatorPost.boostsCount, 0);
      assert.equal(creatorPost.boostedCents, 0);

      // 2. Private Likes: paidFan likes creatorPost -> visible ONLY on paidFan's own profile!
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

      // Another signed-in viewer (creator) viewing @paid_patron gets likedPosts: []
      const otherViewingPaid = await fetch(`${base}/api/profiles/paid_patron`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      }).then((r) => r.json() as Promise<ProfileDetailResponse>);
      assert.equal(otherViewingPaid.likesPrivate, true);
      assert.equal(otherViewingPaid.profile.isOwnProfile, false);
      assert.deepEqual(otherViewingPaid.likedPosts, []);

      // Anonymous guest viewing @paid_patron also gets likedPosts: []
      const anonViewingPaid = await fetch(`${base}/api/profiles/paid_patron`).then(
        (r) => r.json() as Promise<ProfileDetailResponse>,
      );
      assert.equal(anonViewingPaid.likesPrivate, true);
      assert.deepEqual(anonViewingPaid.likedPosts, []);

      // Toggle paidFan like back off temporarily so we can isolate unpaid vs paid signals cleanly
      await fetch(`${base}/api/feed/${creatorPost.id}/like`, {
        method: "POST",
        headers: { Authorization: `Bearer ${paidFan.token}` },
      });

      // 3. Subscriber-verified signals: unpaid likes + creator self-likes do NOT earn pool share!
      const earningsUnauth = await fetch(`${base}/api/earnings/me`);
      assert.equal(earningsUnauth.status, 401);

      const freeLikeRes = await fetch(`${base}/api/feed/${creatorPost.id}/like`, {
        method: "POST",
        headers: { Authorization: `Bearer ${freeFan.token}` },
      });
      assert.equal(freeLikeRes.status, 200);
      const freeLikeJson = (await freeLikeRes.json()) as { likesCount: number; likedByMe: boolean };
      assert.equal(freeLikeJson.likedByMe, true);
      assert.ok(freeLikeJson.likesCount >= 2, "Total likesCount remains visible on posts");

      // Creator self-like should also be excluded from creator pool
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
      assert.equal(earningsBeforePaid.directBoostsCents, 0);
      assert.equal(earningsBeforePaid.claimableCents, 0);
      assert.equal(earningsBeforePaid.payoutMode, "extra-usage-credits");

      // Claiming with $0 claimable fails cleanly with 400
      const emptyClaimRes = await fetch(`${base}/api/earnings/claim`, {
        method: "POST",
        headers: { Authorization: `Bearer ${creator.token}` },
      });
      assert.equal(emptyClaimRes.status, 400);

      // Now active paid subscriber likes AND replies to creatorPost
      await fetch(`${base}/api/feed/${creatorPost.id}/like`, {
        method: "POST",
        headers: { Authorization: `Bearer ${paidFan.token}` },
      });

      const earningsAfterSubLike = await fetch(`${base}/api/earnings/me`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      }).then((r) => r.json() as Promise<CreatorEarningsResponse>);
      assert.equal(earningsAfterSubLike.subscriberVerifiedLikes, 1);
      assert.equal(earningsAfterSubLike.subscriberVerifiedReplies, 0);
      assert.ok(earningsAfterSubLike.estimatedMonthlyPoolShareCents > 0);
      assert.ok(
        earningsAfterSubLike.estimatedMonthlyPoolShareCents <=
          earningsAfterSubLike.monthlyPoolTotalCents,
      );

      const paidReplyRes = await fetch(`${base}/api/feed/${creatorPost.id}/comments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${paidFan.token}`,
        },
        body: JSON.stringify({ body: "Incredible synth textures on this recording!" }),
      });
      assert.equal(paidReplyRes.status, 201);

      const earningsAfterSubReply = await fetch(`${base}/api/earnings/me`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      }).then((r) => r.json() as Promise<CreatorEarningsResponse>);
      assert.equal(earningsAfterSubReply.subscriberVerifiedLikes, 1);
      assert.equal(earningsAfterSubReply.subscriberVerifiedReplies, 1);
      assert.ok(
        earningsAfterSubReply.estimatedMonthlyPoolShareCents >
          earningsAfterSubLike.estimatedMonthlyPoolShareCents,
      );
      assert.ok(
        earningsAfterSubReply.estimatedMonthlyPoolShareCents <=
          earningsAfterSubReply.monthlyPoolTotalCents,
      );

      // 4. 1-Tap Post Boosts: auth, validation, self-boost rejection, 402 fail-closed, 90/10 split
      const unauthBoost = await fetch(`${base}/api/feed/${creatorPost.id}/boost`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountCents: 25 }),
      });
      assert.equal(unauthBoost.status, 401);

      // Reject invalid boost amounts with 400
      for (const badAmount of [0, -25, 50, 250, 999, "100"]) {
        const badRes = await fetch(`${base}/api/feed/${creatorPost.id}/boost`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${paidFan.token}`,
          },
          body: JSON.stringify({ amountCents: badAmount }),
        });
        assert.equal(badRes.status, 400, `Amount ${String(badAmount)} must fail 400`);
      }

      // Reject self-boost with 400
      const selfBoost = await fetch(`${base}/api/feed/${creatorPost.id}/boost`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${creator.token}`,
        },
        body: JSON.stringify({ amountCents: 25 }),
      });
      assert.equal(selfBoost.status, 400);

      // Fails closed 402 when booster has $0 Extra Usage balance
      const unpaidBoost = await fetch(`${base}/api/feed/${creatorPost.id}/boost`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${paidFan.token}`,
        },
        body: JSON.stringify({ amountCents: 100 }),
      });
      assert.equal(unpaidBoost.status, 402);
      const unpaidBoostErr = (await unpaidBoost.json()) as {
        error: string;
        requiredCents: number;
        availableCents: number;
      };
      assert.equal(unpaidBoostErr.requiredCents, 100);
      assert.equal(unpaidBoostErr.availableCents, 0);

      // Top up +$5 (500 cents) Extra Usage for paidFan -> boosts now succeed!
      await topUpExtraCredits(base, paidFan.token, "credits_5");

      // Default boost (omitted amountCents -> 25 cents): 90% = 22 cents creator, 3 cents platform
      const boost1Res = await fetch(`${base}/api/feed/${creatorPost.id}/boost`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${paidFan.token}`,
        },
        body: JSON.stringify({}),
      });
      assert.equal(boost1Res.status, 200);
      const boost1 = (await boost1Res.json()) as BoostPostResponse;
      assert.equal(boost1.ok, true);
      assert.equal(boost1.postId, creatorPost.id);
      assert.equal(boost1.amountCents, 25);
      assert.equal(boost1.creatorShareCents, 22);
      assert.equal(boost1.platformFeeCents, 3);
      assert.equal(boost1.boostsCount, 1);
      assert.equal(boost1.boostedCents, 25);
      assert.equal(boost1.usage.extraCreditsCents, 475);

      // $1.00 (100 cents) boost: 90% = 90 cents creator, 10 cents platform
      const boost2Res = await fetch(`${base}/api/feed/${creatorPost.id}/boost`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${paidFan.token}`,
        },
        body: JSON.stringify({ amountCents: 100 }),
      });
      assert.equal(boost2Res.status, 200);
      const boost2 = (await boost2Res.json()) as BoostPostResponse;
      assert.equal(boost2.amountCents, 100);
      assert.equal(boost2.creatorShareCents, 90);
      assert.equal(boost2.platformFeeCents, 10);
      assert.equal(boost2.boostsCount, 2);
      assert.equal(boost2.boostedCents, 125);
      assert.equal(boost2.usage.extraCreditsCents, 375);

      // Attempting a $5.00 (500 cents) boost with 375 cents left fails closed 402 (never negative)
      const overBoost = await fetch(`${base}/api/feed/${creatorPost.id}/boost`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${paidFan.token}`,
        },
        body: JSON.stringify({ amountCents: 500 }),
      });
      assert.equal(overBoost.status, 402);

      // Feed reflects persisted boostsCount & boostedCents
      const feedAfterBoosts = await fetch(`${base}/api/feed`).then(
        (r) => r.json() as Promise<{ items: FeedPost[] }>,
      );
      const updatedPost = feedAfterBoosts.items.find((p) => p.id === creatorPost.id);
      assert.ok(updatedPost);
      assert.equal(updatedPost.boostsCount, 2);
      assert.equal(updatedPost.boostedCents, 125);

      // 5. Creator checks earnings & claims into Extra Usage credits (idempotent!)
      const preClaimEarnings = await fetch(`${base}/api/earnings/me`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      }).then((r) => r.json() as Promise<CreatorEarningsResponse>);
      assert.equal(preClaimEarnings.directBoostsCents, 112); // 22 + 90
      assert.equal(preClaimEarnings.recentBoosts.length, 2);
      assert.equal(preClaimEarnings.recentBoosts[0].fromHandle, "@paid_patron");
      assert.equal(preClaimEarnings.recentBoosts[0].amountCents, 100);
      assert.equal(preClaimEarnings.recentBoosts[0].creatorShareCents, 90);
      const expectedClaimable =
        preClaimEarnings.directBoostsCents + preClaimEarnings.estimatedMonthlyPoolShareCents;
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

      // Steward monthlySpendCapLamports expanded proportionally on claim
      const advAfterClaim = await fetch(`${base}/api/account/advanced`, {
        headers: { Authorization: `Bearer ${creator.token}` },
      }).then((r) => r.json() as Promise<AccountAdvancedResponse>);
      assert.equal(
        advAfterClaim.policy.monthlySpendCapLamports,
        capBeforeClaim + expectedClaimable * LAMPORTS_PER_EXTRA_CENT,
      );

      // Double-claim immediately returns 400
      const doubleClaimRes = await fetch(`${base}/api/earnings/claim`, {
        method: "POST",
        headers: { Authorization: `Bearer ${creator.token}` },
      });
      assert.equal(doubleClaimRes.status, 400);

      // Verify earnings.json + feed.json persist across server restart (and double-claim stays blocked!)
      assert.equal(fs.existsSync(path.join(tmpDir, "earnings.json")), true);
      assert.equal(fs.existsSync(path.join(tmpDir, "feed.json")), true);

      const app2 = createApp({ dataDir: tmpDir, writeRpm: 500 });
      await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
      const port2 = (app2.server.address() as AddressInfo).port;
      const base2 = `http://127.0.0.1:${port2}`;

      try {
        const creatorReloaded = await signInUser(base2, "@luna_creator", "Luna Creator");
        const reloadedEarnings = await fetch(`${base2}/api/earnings/me`, {
          headers: { Authorization: `Bearer ${creatorReloaded.token}` },
        }).then((r) => r.json() as Promise<CreatorEarningsResponse>);
        assert.equal(reloadedEarnings.subscriberVerifiedLikes, 1);
        assert.equal(reloadedEarnings.subscriberVerifiedReplies, 1);
        assert.equal(reloadedEarnings.directBoostsCents, 112);
        assert.equal(reloadedEarnings.claimedCents, expectedClaimable);
        assert.equal(reloadedEarnings.claimableCents, 0);

        const doubleClaimAfterReload = await fetch(`${base2}/api/earnings/claim`, {
          method: "POST",
          headers: { Authorization: `Bearer ${creatorReloaded.token}` },
        });
        assert.equal(doubleClaimAfterReload.status, 400);

        const reloadedFeed = await fetch(`${base2}/api/feed`).then(
          (r) => r.json() as Promise<{ items: FeedPost[] }>,
        );
        const reloadedPost = reloadedFeed.items.find((p) => p.id === creatorPost.id);
        assert.ok(reloadedPost);
        assert.equal(reloadedPost.boostsCount, 2);
        assert.equal(reloadedPost.boostedCents, 125);
      } finally {
        app2.server.close();
      }
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports Profile Pictures (avatarUrl) on seeded profiles, PUT /api/profiles/me, propagation, persistence, and rejects unsafe schemes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-avatars-"));
    const app = createApp({ dataDir: tmpDir, writeRpm: 500 });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Seeded profiles, feed posts, comments, and chat contacts carry /avatars/<handle>.webp
      for (const handle of ["zo", "mia", "kai", "alex", "blockchan"]) {
        const detail = await fetch(`${base}/api/profiles/${handle}`).then(
          (r) => r.json() as Promise<ProfileDetailResponse>,
        );
        assert.equal(detail.profile.avatarUrl, `/avatars/${handle}.webp`);
      }

      const feedRes = await fetch(`${base}/api/feed`).then(
        (r) => r.json() as Promise<{ items: FeedPost[] }>,
      );
      const zoPost = feedRes.items.find((p) => p.id === "feed_curated_blockchan_welcome");
      assert.equal(zoPost?.avatarUrl, "/avatars/zo.webp");

      const commentsRes = await fetch(
        `${base}/api/feed/feed_curated_blockchan_welcome/comments`,
      ).then((r) => r.json() as Promise<{ comments: FeedComment[] }>);
      const miaComment = commentsRes.comments.find((c) => c.authorHandle === "@mia");
      assert.equal(miaComment?.avatarUrl, "/avatars/mia.webp");

      // 2. Sign in custom user, create post + comment, then update avatarUrl via PUT /api/profiles/me
      const artist = await signInUser(base, "@kora", "Kora");
      await subscribeUser(base, artist.token, "forever");

      const chatDir = await fetch(`${base}/api/chat/directory`, {
        headers: { Authorization: `Bearer ${artist.token}` },
      }).then((r) => r.json() as Promise<{ users: ChatContact[] }>);
      assert.equal(chatDir.users.find((u) => u.handle === "@zo")?.avatarUrl, "/avatars/zo.webp");
      assert.equal(chatDir.users.find((u) => u.handle === "@alex")?.avatarUrl, "/avatars/alex.webp");

      const createdPost = await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${artist.token}`,
        },
        body: JSON.stringify({ body: "Testing avatar sync across posts!" }),
      }).then((r) => r.json() as Promise<{ post: FeedPost }>);

      await fetch(`${base}/api/feed/feed_curated_blockchan_welcome/comments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${artist.token}`,
        },
        body: JSON.stringify({ body: "Testing avatar sync across comments!" }),
      });

      // Reject unsafe schemes, path traversal, SVG XSS, and oversized (>280 KB) data URIs
      const oversizedB64 = Buffer.alloc(290 * 1024, 0x61).toString("base64");
      const badAvatars = [
        "javascript:alert(1)",
        "https://evil.example/avatar.png",
        "data:text/html;base64,PHNjcmlwdD48L3NjcmlwdD4=",
        "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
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
        `${base}/api/feed/feed_curated_blockchan_welcome/comments`,
      ).then((r) => r.json() as Promise<{ comments: FeedComment[] }>);
      assert.equal(
        commentsSynced.comments.find((c) => c.authorHandle === "@kora")?.avatarUrl,
        SAMPLE_TINY_PNG_DATA_URL,
      );

      const other = await signInUser(base, "@watcher", "Watcher");
      const chatLookup = await fetch(`${base}/api/chat/directory?q=kora`, {
        headers: { Authorization: `Bearer ${other.token}` },
      }).then((r) => r.json() as Promise<{ users: ChatContact[] }>);
      assert.equal(chatLookup.users[0]?.avatarUrl, SAMPLE_TINY_PNG_DATA_URL);

      // Persists across server restart (profiles.json + session reload)
      const app2 = createApp({ dataDir: tmpDir });
      await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
      const port2 = (app2.server.address() as AddressInfo).port;
      const base2 = `http://127.0.0.1:${port2}`;

      try {
        const reloadedProfile = await fetch(`${base2}/api/profiles/kora`).then(
          (r) => r.json() as Promise<ProfileDetailResponse>,
        );
        assert.equal(reloadedProfile.profile.avatarUrl, SAMPLE_TINY_PNG_DATA_URL);

        const reloadedSignIn = await signInUser(base2, "@kora", "Kora");
        assert.equal(reloadedSignIn.session.avatarUrl, SAMPLE_TINY_PNG_DATA_URL);

        // Clearing with empty string removes avatarUrl cleanly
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
