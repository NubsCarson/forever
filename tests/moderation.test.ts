import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { encryptDmEnvelope, generateDeviceX25519Keypair } from "../shared/crypto.js";
import type {
  AuthSessionView,
  ChatConversationSummary,
  ChatMessageRecord,
  FeedComment,
  FeedPost,
  HiddenPostRecord,
  ModerationReport,
  ProfileDetailResponse,
  WatchVideo,
} from "../shared/types.js";
import { createApp } from "../server/app.js";
import { getSolTubeTableId, getWatchVideoFeedPostId } from "../server/watch.js";
import {
  TEST_STRIPE_WEBHOOK_SECRET,
  creditViaStripeWebhook,
  signInLocalUser,
} from "./helpers.js";

const TEST_ADMIN_TOKEN = "adm_test_forever_moderation_token_9876543210";

function startMockWatchGateway() {
  const soltubeId = getSolTubeTableId();
  const videoSig = "9ModTestVideoSig1234567890abcdefghijkLMNOPQRstuvwx";
  const signerWallet = "8xModSignerWallet1111111111111111111111111111";

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "").split("?")[0];
    if (urlPath === `/table/${soltubeId}/rows`) {
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          rows: [
            {
              src: videoSig,
              title: "Creator Reel - Sunset Cut",
              dur: 185,
              res: 1080,
              size: 14_000_000,
              __txSignature: "ModWatchTxSig11111111111111111111111111111111111111",
              __signer: signerWallet,
              __blockTime: 1735100000,
            },
          ],
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end("not found");
  });

  return { server, videoSig, signerHandle: `@${signerWallet.slice(0, 8).toLowerCase()}` };
}

describe("Apple Guideline 1.2 Moderation Kit, Terms Consent & Hybrid CORS", () => {
  it("persists post and user reports in data/moderation.json and validates inputs", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-mod-reports-"));
    const app = createApp({
      dataDir: tmpDir,
      dryRun: true,
      adminToken: TEST_ADMIN_TOKEN,
      writeRpm: 200,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Unauthenticated report fails 401
      const unauth = await fetch(`${base}/api/reports`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetType: "post", targetId: "post_1", reason: "spam" }),
      });
      assert.equal(unauth.status, 401);

      const reporter = await signInLocalUser(base, "@reporter_one", "Reporter One");
      const authHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${reporter.token}`,
      };

      // Invalid targetType, reason, and user handle fail 400
      const badType = await fetch(`${base}/api/reports`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ targetType: "comment", targetId: "cmt_1", reason: "spam" }),
      });
      assert.equal(badType.status, 400);

      const badReason = await fetch(`${base}/api/reports`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ targetType: "post", targetId: "post_1", reason: "unknown" }),
      });
      assert.equal(badReason.status, 400);

      const badUser = await fetch(`${base}/api/reports`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ targetType: "user", targetId: "!", reason: "impersonation" }),
      });
      assert.equal(badUser.status, 400);

      // Valid post report with long details + unicode dashes sanitized and capped to 500 chars
      const longDetails = `Spam link \u2014 repeated ${"x".repeat(600)}`;
      const postReportRes = await fetch(`${base}/api/reports`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetType: "post",
          targetId: "post_abc123",
          reason: "spam",
          details: longDetails,
        }),
      });
      assert.equal(postReportRes.status, 201);
      const postReportBody = (await postReportRes.json()) as {
        ok: true;
        report: ModerationReport;
      };
      assert.equal(postReportBody.ok, true);
      assert.equal(postReportBody.report.reporterHandle, "@reporter_one");
      assert.equal(postReportBody.report.targetType, "post");
      assert.equal(postReportBody.report.targetId, "post_abc123");
      assert.equal(postReportBody.report.reason, "spam");
      assert.ok(postReportBody.report.details);
      assert.equal(postReportBody.report.details!.length, 500);
      assert.equal(/[\u2013\u2014]/.test(postReportBody.report.details!), false);

      // Valid user report normalizes handle
      const userReportRes = await fetch(`${base}/api/reports`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetType: "user",
          targetId: "BadActor",
          reason: "harassment",
          details: "Abusive replies",
        }),
      });
      assert.equal(userReportRes.status, 201);
      const userReportBody = (await userReportRes.json()) as {
        ok: true;
        report: ModerationReport;
      };
      assert.equal(userReportBody.report.targetType, "user");
      assert.equal(userReportBody.report.targetId, "@badactor");

      // Persists atomically to data/moderation.json across restart
      assert.equal(fs.existsSync(path.join(tmpDir, "moderation.json")), true);
      const app2 = createApp({
        dataDir: tmpDir,
        dryRun: true,
        adminToken: TEST_ADMIN_TOKEN,
      });
      await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
      const port2 = (app2.server.address() as AddressInfo).port;
      try {
        const adminRes = await fetch(`http://127.0.0.1:${port2}/api/admin/reports`, {
          headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
        });
        assert.equal(adminRes.status, 200);
        const adminBody = (await adminRes.json()) as {
          reports: ModerationReport[];
          hiddenPosts: HiddenPostRecord[];
          total: number;
        };
        assert.equal(adminBody.total, 2);
        assert.ok(adminBody.reports.some((r) => r.targetId === "post_abc123" && r.reason === "spam"));
        assert.ok(
          adminBody.reports.some((r) => r.targetId === "@badactor" && r.reason === "harassment"),
        );
      } finally {
        app2.server.close();
      }
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces block and unblock immediately across feed, comments, profiles, watch, and chat (403 on blocked DM)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-mod-blocks-"));
    const mockGw = startMockWatchGateway();
    await new Promise<void>((resolve) => mockGw.server.listen(0, "127.0.0.1", () => resolve()));
    const gwPort = (mockGw.server.address() as AddressInfo).port;
    const prevGateway = process.env.IQ_GATEWAY_URL;
    process.env.IQ_GATEWAY_URL = `http://127.0.0.1:${gwPort}`;

    const app = createApp({
      dataDir: tmpDir,
      dryRun: true,
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
      writeRpm: 300,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Unauthenticated blocks routes fail 401
      assert.equal((await fetch(`${base}/api/blocks`)).status, 401);
      assert.equal((await fetch(`${base}/api/blocks/bob`, { method: "POST" })).status, 401);

      const [aliceDevice, bobDevice] = await Promise.all([
        generateDeviceX25519Keypair(),
        generateDeviceX25519Keypair(),
      ]);
      const alice = await signInLocalUser(base, "@alice_mod", "Alice", aliceDevice.publicKeyHex);
      const bob = await signInLocalUser(base, "@bob_mod", "Bob", bobDevice.publicKeyHex);
      const carol = await signInLocalUser(base, "@carol_mod", "Carol");

      await creditViaStripeWebhook(base, { userId: alice.session.userId, planId: "forever" });
      await creditViaStripeWebhook(base, { userId: bob.session.userId, planId: "forever" });

      // Self-block prevented with 400
      const selfBlock = await fetch(`${base}/api/blocks/@ALICE_MOD`, {
        method: "POST",
        headers: { Authorization: `Bearer ${alice.token}` },
      });
      assert.equal(selfBlock.status, 400);

      // Alice posts, Bob posts, and Bob comments on Alice's post
      const alicePost = (
        (await fetch(`${base}/api/feed`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${alice.token}`,
          },
          body: JSON.stringify({ body: "Alice studio update" }),
        }).then((r) => r.json())) as { post: FeedPost }
      ).post;

      const bobPost = (
        (await fetch(`${base}/api/feed`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${bob.token}`,
          },
          body: JSON.stringify({ body: "Bob public dispatch" }),
        }).then((r) => r.json())) as { post: FeedPost }
      ).post;

      const bobCommentRes = await fetch(`${base}/api/feed/${alicePost.id}/comments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${bob.token}`,
        },
        body: JSON.stringify({ body: "Reply from Bob" }),
      });
      assert.equal(bobCommentRes.status, 201);

      // Alice sends an encrypted DM to Bob before blocking
      const initialDm = await encryptDmEnvelope(
        aliceDevice.publicKeyHex,
        bobDevice.publicKeyHex,
        "Hey Bob before block",
      );
      const sentBefore = await fetch(`${base}/api/chat/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${alice.token}`,
        },
        body: JSON.stringify({ recipientHandle: "@bob_mod", envelope: initialDm }),
      });
      assert.equal(sentBefore.status, 201);

      // Confirm Alice sees Bob's post, comment, DM, and the gateway watch video before blocking
      const feedBefore = (await fetch(`${base}/api/feed`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }).then((r) => r.json())) as { items: FeedPost[] };
      assert.ok(feedBefore.items.some((p) => p.id === bobPost.id));

      const watchBefore = (await fetch(`${base}/api/watch`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }).then((r) => r.json())) as { videos: WatchVideo[] };
      assert.equal(watchBefore.videos.length, 1);

      // Alice blocks Bob (unprefixed mixed case normalized to @bob_mod) and blocks the watch video author
      const blockBobRes = await fetch(`${base}/api/blocks/BOB_MOD`, {
        method: "POST",
        headers: { Authorization: `Bearer ${alice.token}` },
      });
      assert.equal(blockBobRes.status, 200);
      const blockBobBody = (await blockBobRes.json()) as {
        ok: true;
        blockedHandle: string;
        blockedHandles: string[];
      };
      assert.equal(blockBobBody.blockedHandle, "@bob_mod");
      assert.deepEqual(blockBobBody.blockedHandles, ["@bob_mod"]);

      const blockWatchAuthorRes = await fetch(
        `${base}/api/blocks/${encodeURIComponent(mockGw.signerHandle)}`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${alice.token}` },
        },
      );
      assert.equal(blockWatchAuthorRes.status, 200);

      const blocksList = (await fetch(`${base}/api/blocks`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }).then((r) => r.json())) as { blockedHandles: string[] };
      assert.equal(blocksList.blockedHandles.length, 2);
      assert.ok(blocksList.blockedHandles.includes("@bob_mod"));

      // 1. Feed immediately omits Bob's post for Alice, while Carol still sees it
      const aliceFeed = (await fetch(`${base}/api/feed`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }).then((r) => r.json())) as { items: FeedPost[] };
      assert.equal(
        aliceFeed.items.some((p) => p.id === bobPost.id),
        false,
      );
      assert.equal(
        aliceFeed.items.some((p) => p.authorHandle === mockGw.signerHandle),
        false,
      );

      const carolFeed = (await fetch(`${base}/api/feed`, {
        headers: { Authorization: `Bearer ${carol.token}` },
      }).then((r) => r.json())) as { items: FeedPost[] };
      assert.ok(carolFeed.items.some((p) => p.id === bobPost.id));

      // 2. Comments immediately omit Bob's reply on Alice's post (and Bob's post returns 404 for Alice)
      const alicePostComments = (await fetch(`${base}/api/feed/${alicePost.id}/comments`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }).then((r) => r.json())) as { comments: FeedComment[]; total: number };
      assert.equal(alicePostComments.total, 0);
      assert.equal(alicePostComments.comments.length, 0);

      const bobPostForAlice = await fetch(`${base}/api/feed/${bobPost.id}/comments`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      });
      assert.equal(bobPostForAlice.status, 404);

      // 3. Profile posts immediately filtered out for blocker
      const bobProfileForAlice = (await fetch(`${base}/api/profiles/bob_mod`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }).then((r) => r.json())) as ProfileDetailResponse;
      assert.equal(bobProfileForAlice.posts.length, 0);

      // 4. Watch catalog immediately filters out blocked on-chain author for Alice, while Carol sees it
      const aliceWatch = (await fetch(`${base}/api/watch`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }).then((r) => r.json())) as { videos: WatchVideo[] };
      assert.equal(aliceWatch.videos.length, 0);

      const carolWatch = (await fetch(`${base}/api/watch`, {
        headers: { Authorization: `Bearer ${carol.token}` },
      }).then((r) => r.json())) as { videos: WatchVideo[] };
      assert.equal(carolWatch.videos.length, 1);

      // 5. Chat GET filters out blocked user's messages/conversations, and POST rejects DM both ways with 403
      const aliceChatOverview = (await fetch(`${base}/api/chat`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }).then((r) => r.json())) as { conversations: ChatConversationSummary[] };
      assert.equal(
        aliceChatOverview.conversations.some((c) => c.peer.handle === "@bob_mod"),
        false,
      );

      const aliceThread = (await fetch(`${base}/api/chat/messages?peer=@bob_mod`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }).then((r) => r.json())) as { messages: ChatMessageRecord[] };
      assert.equal(aliceThread.messages.length, 0);

      const aliceToBobBlocked = await fetch(`${base}/api/chat/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${alice.token}`,
        },
        body: JSON.stringify({ recipientHandle: "@bob_mod", envelope: initialDm }),
      });
      assert.equal(aliceToBobBlocked.status, 403);

      const bobToAliceEnv = await encryptDmEnvelope(
        bobDevice.publicKeyHex,
        aliceDevice.publicKeyHex,
        "Blocked inbound attempt",
      );
      const bobToAliceBlocked = await fetch(`${base}/api/chat/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${bob.token}`,
        },
        body: JSON.stringify({ recipientHandle: "@alice_mod", envelope: bobToAliceEnv }),
      });
      assert.equal(bobToAliceBlocked.status, 403);

      // 6. Unblock Bob restores feed, comments, profile posts, and DMs immediately
      const unblockRes = await fetch(`${base}/api/blocks/bob_mod`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${alice.token}` },
      });
      assert.equal(unblockRes.status, 200);

      const feedAfterUnblock = (await fetch(`${base}/api/feed`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }).then((r) => r.json())) as { items: FeedPost[] };
      assert.ok(feedAfterUnblock.items.some((p) => p.id === bobPost.id));

      const commentsAfterUnblock = (await fetch(`${base}/api/feed/${alicePost.id}/comments`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }).then((r) => r.json())) as { comments: FeedComment[]; total: number };
      assert.equal(commentsAfterUnblock.total, 1);

      const threadAfterUnblock = (await fetch(`${base}/api/chat/messages?peer=@bob_mod`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }).then((r) => r.json())) as { messages: ChatMessageRecord[] };
      assert.equal(threadAfterUnblock.messages.length, 1);

      const bobToAliceRestored = await fetch(`${base}/api/chat/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${bob.token}`,
        },
        body: JSON.stringify({ recipientHandle: "@alice_mod", envelope: bobToAliceEnv }),
      });
      assert.equal(bobToAliceRestored.status, 201);
    } finally {
      if (prevGateway === undefined) delete process.env.IQ_GATEWAY_URL;
      else process.env.IQ_GATEWAY_URL = prevGateway;
      app.server.close();
      mockGw.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces fail-closed Admin Hide (503 unset, 401 wrong token, 200 hides for all viewers & unhide restores)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-mod-admin-"));
    const mockGw = startMockWatchGateway();
    await new Promise<void>((resolve) => mockGw.server.listen(0, "127.0.0.1", () => resolve()));
    const gwPort = (mockGw.server.address() as AddressInfo).port;
    const prevGateway = process.env.IQ_GATEWAY_URL;
    process.env.IQ_GATEWAY_URL = `http://127.0.0.1:${gwPort}`;

    // 1. Fail-closed 503 when FOREVER_ADMIN_TOKEN is unset
    const unsetApp = createApp({ dataDir: tmpDir, dryRun: true, adminToken: "" });
    await new Promise<void>((resolve) => unsetApp.server.listen(0, "127.0.0.1", () => resolve()));
    const unsetBase = `http://127.0.0.1:${(unsetApp.server.address() as AddressInfo).port}`;
    try {
      const r1 = await fetch(`${unsetBase}/api/admin/reports`, {
        headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
      });
      assert.equal(r1.status, 503);
      const r2 = await fetch(`${unsetBase}/api/admin/hide-post`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        },
        body: JSON.stringify({ postId: "post_any" }),
      });
      assert.equal(r2.status, 503);
      const r3 = await fetch(`${unsetBase}/api/admin/hide-post/post_any`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
      });
      assert.equal(r3.status, 503);
    } finally {
      unsetApp.server.close();
    }

    // 2. Configured admin token: 401 on missing/wrong token, 200 hides across feed/watch/profiles & unhide restores
    const app = createApp({
      dataDir: tmpDir,
      dryRun: true,
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
      adminToken: TEST_ADMIN_TOKEN,
      writeRpm: 200,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

    try {
      assert.equal((await fetch(`${base}/api/admin/reports`)).status, 401);
      assert.equal(
        (
          await fetch(`${base}/api/admin/reports`, {
            headers: { Authorization: "Bearer wrong_admin_token" },
          })
        ).status,
        401,
      );
      assert.equal(
        (
          await fetch(`${base}/api/admin/hide-post`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer wrong_admin_token",
            },
            body: JSON.stringify({ postId: "post_x" }),
          })
        ).status,
        401,
      );

      const author = await signInLocalUser(base, "@pub_creator", "Pub Creator");
      await creditViaStripeWebhook(base, { userId: author.session.userId, planId: "forever" });
      const created = (
        (await fetch(`${base}/api/feed`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${author.token}`,
          },
          body: JSON.stringify({ body: "Post subject to moderator hide" }),
        }).then((r) => r.json())) as { post: FeedPost }
      ).post;

      const watchFeedPostId = getWatchVideoFeedPostId(mockGw.videoSig);

      // Hide both the user post and the on-chain SolTube video post
      const hideUserPost = await fetch(`${base}/api/admin/hide-post`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        },
        body: JSON.stringify({ postId: created.id, reason: "Policy violation" }),
      });
      assert.equal(hideUserPost.status, 200);

      const hideWatchPost = await fetch(`${base}/api/admin/hide-post`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        },
        body: JSON.stringify({ postId: watchFeedPostId, reason: "DMCA review" }),
      });
      assert.equal(hideWatchPost.status, 200);

      // Omitted from /api/feed, /api/watch, /api/profiles/:handle, and /api/feed/:postId/comments for ALL viewers
      const guestFeed = (await fetch(`${base}/api/feed`).then((r) => r.json())) as {
        items: FeedPost[];
      };
      assert.equal(
        guestFeed.items.some((p) => p.id === created.id || p.id === watchFeedPostId),
        false,
      );

      const authorFeed = (await fetch(`${base}/api/feed`, {
        headers: { Authorization: `Bearer ${author.token}` },
      }).then((r) => r.json())) as { items: FeedPost[] };
      assert.equal(
        authorFeed.items.some((p) => p.id === created.id),
        false,
      );

      const authorProfile = (await fetch(`${base}/api/profiles/pub_creator`).then((r) =>
        r.json(),
      )) as ProfileDetailResponse;
      assert.equal(authorProfile.posts.length, 0);

      const watchCatalog = (await fetch(`${base}/api/watch`).then((r) => r.json())) as {
        videos: WatchVideo[];
      };
      assert.equal(watchCatalog.videos.length, 0);

      const commentsHidden = await fetch(`${base}/api/feed/${created.id}/comments`);
      assert.equal(commentsHidden.status, 404);

      // Persists across restart, and DELETE /api/admin/hide-post/:postId restores immediately
      const app2 = createApp({
        dataDir: tmpDir,
        dryRun: true,
        adminToken: TEST_ADMIN_TOKEN,
      });
      await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
      const base2 = `http://127.0.0.1:${(app2.server.address() as AddressInfo).port}`;
      try {
        const stillHidden = (await fetch(`${base2}/api/feed`).then((r) => r.json())) as {
          items: FeedPost[];
        };
        assert.equal(
          stillHidden.items.some((p) => p.id === created.id),
          false,
        );

        const unhideUserPost = await fetch(`${base2}/api/admin/hide-post/${created.id}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
        });
        assert.equal(unhideUserPost.status, 200);

        const unhideWatchPost = await fetch(`${base2}/api/admin/hide-post/${watchFeedPostId}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
        });
        assert.equal(unhideWatchPost.status, 200);

        const restoredFeed = (await fetch(`${base2}/api/feed`).then((r) => r.json())) as {
          items: FeedPost[];
        };
        assert.ok(restoredFeed.items.some((p) => p.id === created.id));
        assert.ok(restoredFeed.items.some((p) => p.id === watchFeedPostId));

        const restoredWatch = (await fetch(`${base2}/api/watch`).then((r) => r.json())) as {
          videos: WatchVideo[];
        };
        assert.equal(restoredWatch.videos.length, 1);
      } finally {
        app2.server.close();
      }
    } finally {
      if (prevGateway === undefined) delete process.env.IQ_GATEWAY_URL;
      else process.env.IQ_GATEWAY_URL = prevGateway;
      app.server.close();
      mockGw.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("persists EULA acceptedTermsAt in profiles.json across restarts and enforces FOREVER_CORS_ORIGINS", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-mod-terms-"));
    const app = createApp({
      dataDir: tmpDir,
      dryRun: true,
      corsOrigins: "https://forever.sol.site",
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

    try {
      // Hybrid CORS allows configured IQ Git Pages origin and omits unconfigured origins
      const allowedCors = await fetch(`${base}/api/health`, {
        headers: { Origin: "https://forever.sol.site" },
      });
      assert.equal(allowedCors.headers.get("access-control-allow-origin"), "https://forever.sol.site");

      const deniedCors = await fetch(`${base}/api/health`, {
        headers: { Origin: "https://untrusted.example" },
      });
      assert.equal(deniedCors.headers.get("access-control-allow-origin"), null);

      // Sign up with acceptedTerms: true -> acceptedTermsAt set on session & profile and persisted
      const signUpRes = await fetch(`${base}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          handle: "@eula_member",
          displayName: "EULA Member",
          acceptedTerms: true,
        }),
      });
      assert.equal(signUpRes.status, 201);
      const signUpBody = (await signUpRes.json()) as { session: AuthSessionView };
      assert.ok(signUpBody.session.acceptedTermsAt);
      assert.ok(Number.isFinite(Date.parse(signUpBody.session.acceptedTermsAt!)));

      const profileDetail = (await fetch(`${base}/api/profiles/eula_member`).then((r) =>
        r.json(),
      )) as ProfileDetailResponse;
      assert.equal(profileDetail.profile.acceptedTermsAt, signUpBody.session.acceptedTermsAt);

      // Reload fresh server from disk -> acceptedTermsAt persisted in data/profiles.json
      const app2 = createApp({ dataDir: tmpDir, dryRun: true });
      await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
      const base2 = `http://127.0.0.1:${(app2.server.address() as AddressInfo).port}`;
      try {
        const reloaded = (await fetch(`${base2}/api/profiles/eula_member`).then((r) =>
          r.json(),
        )) as ProfileDetailResponse;
        assert.equal(reloaded.profile.acceptedTermsAt, signUpBody.session.acceptedTermsAt);
      } finally {
        app2.server.close();
      }
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
