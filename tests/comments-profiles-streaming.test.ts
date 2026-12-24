import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type {
  BillingUsageResponse,
  FeedComment,
  FeedPost,
  FollowToggleResponse,
  ProfileDetailResponse,
  RelayerReceipt,
  StewardAuditEntry,
  UserProfile,
} from "../shared/types.js";
import { createApp } from "../server/app.js";
import { verifySerializedSolanaTx } from "../server/relayer.js";
import { verifyStewardAuditEntry } from "../server/steward.js";
import { getSolTubeTableId } from "../server/watch.js";
import {
  TEST_STRIPE_WEBHOOK_SECRET,
  creditViaStripeWebhook,
  signInLocalUser,
} from "./helpers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

describe("Comments, On-Chain Profiles & Instant HTTP 206 Video Streaming", () => {
  it("supports GET/POST /api/feed/:postId/comments with fail-closed 402 billing, Steward signing, and persistence", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-comments-"));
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
      // 1. Real author creates a real post (zero seeded fake community posts)
      const author = await signInLocalUser(base, "@author_one", "Author One");
      await creditViaStripeWebhook(base, {
        userId: author.session.userId,
        planId: "forever",
      });

      const createPostRes = await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${author.token}`,
        },
        body: JSON.stringify({ body: "First real community dispatch." }),
      });
      assert.equal(createPostRes.status, 201);
      const { post: realPost } = (await createPostRes.json()) as { post: FeedPost };
      assert.equal(realPost.commentsCount, 0);

      // 2. GET /api/feed/:postId/comments starts at 0
      const initialComments = await fetch(`${base}/api/feed/${realPost.id}/comments`).then(
        (r) => r.json() as Promise<{ post: FeedPost; comments: FeedComment[]; total: number }>,
      );
      assert.equal(initialComments.total, 0);
      assert.equal(initialComments.comments.length, 0);

      // 3. Unauthenticated POST fails with 401
      const unauthRes = await fetch(`${base}/api/feed/${realPost.id}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: "Guest reply" }),
      });
      assert.equal(unauthRes.status, 401);

      // 4. Signed-in but unsubscribed user fails closed with 402
      const nova = await signInLocalUser(base, "@nova", "Nova");
      const authHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${nova.token}`,
      };

      const unpaidReply = await fetch(`${base}/api/feed/${realPost.id}/comments`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ body: "Unsubscribed reply should fail 402" }),
      });
      assert.equal(unpaidReply.status, 402);

      // 5. Subscribe to Forever ($4.99/mo, 100 saves) via Stripe webhook -> reply succeeds 201
      await creditViaStripeWebhook(base, {
        userId: nova.session.userId,
        planId: "forever",
      });

      const createdRes = await fetch(`${base}/api/feed/${realPost.id}/comments`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ body: "Love this OLED redesign on iOS!" }),
      });
      assert.equal(createdRes.status, 201);
      const created = (await createdRes.json()) as {
        comment: FeedComment;
        commentsCount: number;
        usage: BillingUsageResponse;
        receipt: RelayerReceipt;
      };
      assert.equal(created.comment.authorHandle, "@nova");
      assert.equal(created.comment.body, "Love this OLED redesign on iOS!");
      assert.equal(created.commentsCount, 1);
      assert.equal(created.usage.savesUsed, 1);
      assert.equal(created.receipt.userSolSpent, 0);
      const parsedTx = verifySerializedSolanaTx(created.receipt.serializedTxBase64);
      assert.equal(parsedTx.feePayerSigValid, true);
      assert.equal(parsedTx.authorSigValid, true);

      // 6. Exhaust remaining 99 saves -> next comment MUST fail closed with 402
      for (let i = 0; i < 99; i += 1) {
        const res = await fetch(`${base}/api/feed/${realPost.id}/comments`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ body: `Reply quota burn #${i + 1}` }),
        });
        assert.equal(res.status, 201);
      }

      const exhaustedRes = await fetch(`${base}/api/feed/${realPost.id}/comments`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ body: "Should fail 402 at 100% usage" }),
      });
      assert.equal(exhaustedRes.status, 402);

      // 7. Verify persistence to feed.json across a fresh server instance
      assert.equal(fs.existsSync(path.join(tmpDir, "feed.json")), true);
      const app2 = createApp({ dataDir: tmpDir, dryRun: true });
      await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
      const port2 = (app2.server.address() as AddressInfo).port;
      try {
        const persisted = await fetch(
          `http://127.0.0.1:${port2}/api/feed/${realPost.id}/comments`,
        ).then((r) => r.json() as Promise<{ comments: FeedComment[]; total: number }>);
        assert.equal(persisted.total, 100);
        assert.ok(persisted.comments.some((c) => c.body === "Love this OLED redesign on iOS!"));
      } finally {
        app2.server.close();
      }
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports On-Chain Profiles (GET /api/profiles/:handle, PUT /api/profiles/me, POST /api/profiles/:handle/follow) with zero seeded accounts and persistence", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-profiles-"));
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
      // 1. Unknown / legacy seeded handles return 404 (zero fake accounts)
      for (const missing of ["no_such_handle_xyz", "blockchan", "alex", "mia", "kai"]) {
        const res = await fetch(`${base}/api/profiles/${missing}`);
        assert.equal(res.status, 404, `No fake seeded profile @${missing} should exist`);
      }

      // 2. Unauthenticated profile update and follow return 401
      const unauthPut = await fetch(`${base}/api/profiles/me`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: "Blocked" }),
      });
      assert.equal(unauthPut.status, 401);

      const unauthFollow = await fetch(`${base}/api/profiles/soren/follow`, { method: "POST" });
      assert.equal(unauthFollow.status, 401);

      // 3. Sign in two real users: @host_creator publishes a post; @soren edits profile, likes, and follows
      const host = await signInLocalUser(base, "@host_creator", "Host Creator");
      await creditViaStripeWebhook(base, {
        userId: host.session.userId,
        planId: "forever",
      });
      const hostPost = (await fetch(`${base}/api/feed`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${host.token}`,
        },
        body: JSON.stringify({ body: "Studio check-in post." }),
      }).then((r) => r.json())) as { post: FeedPost };

      const hostDetailBefore = await fetch(`${base}/api/profiles/host_creator`).then(
        (r) => r.json() as Promise<ProfileDetailResponse>,
      );
      assert.equal(hostDetailBefore.profile.followersCount, 0);
      assert.equal(hostDetailBefore.profile.followingCount, 0);
      assert.equal(hostDetailBefore.posts.length, 1);

      const soren = await signInLocalUser(base, "@soren", "Soren");
      const authHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${soren.token}`,
      };

      const ownBefore = await fetch(`${base}/api/profiles/soren`, {
        headers: { Authorization: `Bearer ${soren.token}` },
      }).then((r) => r.json() as Promise<ProfileDetailResponse>);
      assert.equal(ownBefore.profile.isOwnProfile, true);
      assert.equal(ownBefore.profile.handle, "@soren");
      assert.equal(ownBefore.likesPrivate, true);
      assert.equal(ownBefore.profile.followersCount, 0);

      // Liking a post appears in owner's own likedPosts, while non-owners see []
      const likeRes = await fetch(`${base}/api/feed/${hostPost.post.id}/like`, {
        method: "POST",
        headers: { Authorization: `Bearer ${soren.token}` },
      });
      assert.equal(likeRes.status, 200);

      const ownWithLikes = await fetch(`${base}/api/profiles/soren`, {
        headers: { Authorization: `Bearer ${soren.token}` },
      }).then((r) => r.json() as Promise<ProfileDetailResponse>);
      assert.equal(ownWithLikes.likesPrivate, true);
      assert.ok(ownWithLikes.likedPosts.some((p) => p.id === hostPost.post.id));

      const guestViewingSoren = await fetch(`${base}/api/profiles/soren`).then(
        (r) => r.json() as Promise<ProfileDetailResponse>,
      );
      assert.equal(guestViewingSoren.likesPrivate, true);
      assert.equal(guestViewingSoren.likedPosts.length, 0);

      const putRes = await fetch(`${base}/api/profiles/me`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          displayName: "Soren Studio",
          bio: "Archiving live sets and analog photography forever.",
          location: "Tokyo",
          website: "soren.example.com",
          avatarHue: 180,
        }),
      });
      assert.equal(putRes.status, 200);
      const putJson = (await putRes.json()) as {
        profile: UserProfile;
        session: { displayName: string };
        auditEntry: StewardAuditEntry;
      };
      assert.equal(putJson.profile.displayName, "Soren Studio");
      assert.equal(putJson.profile.bio, "Archiving live sets and analog photography forever.");
      assert.equal(putJson.profile.location, "Tokyo");
      assert.equal(putJson.profile.website, "https://soren.example.com");
      assert.equal(putJson.profile.avatarHue, 180);
      assert.equal(putJson.session.displayName, "Soren Studio");
      assert.equal(putJson.auditEntry.action, "profile.update");
      assert.equal(putJson.auditEntry.decision, "ALLOW");
      assert.equal(verifyStewardAuditEntry(putJson.auditEntry), true);
      assert.notEqual(putJson.profile.profileTxSignature, ownBefore.profile.profileTxSignature);

      // 4. Self-follow rejected with 400; following @host_creator toggles cleanly
      const selfFollow = await fetch(`${base}/api/profiles/soren/follow`, {
        method: "POST",
        headers: { Authorization: `Bearer ${soren.token}` },
      });
      assert.equal(selfFollow.status, 400);

      const followOn = await fetch(`${base}/api/profiles/host_creator/follow`, {
        method: "POST",
        headers: { Authorization: `Bearer ${soren.token}` },
      }).then((r) => r.json() as Promise<FollowToggleResponse>);
      assert.equal(followOn.isFollowing, true);
      assert.equal(followOn.followersCount, 1);

      // Verify profile persists in profiles.json across a fresh server instance
      assert.equal(fs.existsSync(path.join(tmpDir, "profiles.json")), true);
      const app2 = createApp({ dataDir: tmpDir, dryRun: true });
      await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
      const port2 = (app2.server.address() as AddressInfo).port;
      try {
        const reloadedSoren = await fetch(`http://127.0.0.1:${port2}/api/profiles/soren`).then(
          (r) => r.json() as Promise<ProfileDetailResponse>,
        );
        assert.equal(reloadedSoren.profile.displayName, "Soren Studio");
        assert.equal(reloadedSoren.profile.location, "Tokyo");

        const reloadedHost = await fetch(`http://127.0.0.1:${port2}/api/profiles/host_creator`).then(
          (r) => r.json() as Promise<ProfileDetailResponse>,
        );
        assert.equal(reloadedHost.profile.followersCount, 1);

        // Re-signing into an existing handle adopts the persisted displayName from profiles.json
        const sorenResigned = await signInLocalUser(
          `http://127.0.0.1:${port2}`,
          "@soren",
          "Soren Fallback",
        );
        assert.equal(sorenResigned.session.displayName, "Soren Studio");
      } finally {
        app2.server.close();
      }

      // Unfollow toggles back down
      const followOff = await fetch(`${base}/api/profiles/host_creator/follow`, {
        method: "POST",
        headers: { Authorization: `Bearer ${soren.token}` },
      }).then((r) => r.json() as Promise<FollowToggleResponse>);
      assert.equal(followOff.isFollowing, false);
      assert.equal(followOff.followersCount, 0);

      // 5. Jumping to DM from Profile works for real registered peers with X25519 keys
      const dmPeer = await fetch(`${base}/api/chat/messages?peer=@host_creator`, {
        headers: { Authorization: `Bearer ${soren.token}` },
      });
      assert.equal(dmPeer.status, 200);
      const dmJson = (await dmPeer.json()) as { peer: { handle: string; dmPublicKeyHex: string } };
      assert.equal(dmJson.peer.handle, "@host_creator");
      assert.match(dmJson.peer.dmPublicKeyHex, /^[0-9a-f]{64}$/);
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("streams local videos on GET /api/watch/stream/:id with HTTP 200, HTTP 206 Range, 416, posters, and gateway Range proxy fallback", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-stream-"));
    const videoDir = path.join(tmpDir, "videos");
    const postersDir = path.join(videoDir, "posters");
    fs.mkdirSync(postersDir, { recursive: true });

    const localVideoId = "sampleVideoSig1234567890abcdefgh";
    const sampleMp4 = crypto.randomBytes(4096);
    const sampleWebp = Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 fakewebp", "binary");
    fs.writeFileSync(path.join(videoDir, `${localVideoId}.mp4`), sampleMp4);
    fs.writeFileSync(path.join(postersDir, `${localVideoId}.webp`), sampleWebp);

    const app = createApp({ dataDir: tmpDir, videoDir, dryRun: true });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Full HTTP 200 stream
      const fullRes = await fetch(`${base}/api/watch/stream/${localVideoId}`);
      assert.equal(fullRes.status, 200);
      assert.equal(fullRes.headers.get("accept-ranges"), "bytes");
      assert.equal(fullRes.headers.get("content-type"), "video/mp4");
      assert.equal(fullRes.headers.get("content-length"), String(sampleMp4.length));
      const fullBuf = Buffer.from(new Uint8Array(await fullRes.arrayBuffer()));
      assert.equal(Buffer.compare(fullBuf, sampleMp4), 0);

      // 2. Partial HTTP 206 byte range (0-1023)
      const rangeRes = await fetch(`${base}/api/watch/stream/${localVideoId}`, {
        headers: { Range: "bytes=0-1023" },
      });
      assert.equal(rangeRes.status, 206);
      assert.equal(rangeRes.headers.get("accept-ranges"), "bytes");
      assert.equal(rangeRes.headers.get("content-range"), `bytes 0-1023/${sampleMp4.length}`);
      assert.equal(rangeRes.headers.get("content-length"), "1024");
      const rangeBuf = Buffer.from(new Uint8Array(await rangeRes.arrayBuffer()));
      assert.equal(Buffer.compare(rangeBuf, sampleMp4.subarray(0, 1024)), 0);

      // 3. Suffix Range (bytes=-256)
      const suffixRes = await fetch(`${base}/api/watch/stream/${localVideoId}`, {
        headers: { Range: "bytes=-256" },
      });
      assert.equal(suffixRes.status, 206);
      assert.equal(
        suffixRes.headers.get("content-range"),
        `bytes ${sampleMp4.length - 256}-${sampleMp4.length - 1}/${sampleMp4.length}`,
      );
      const suffixBuf = Buffer.from(new Uint8Array(await suffixRes.arrayBuffer()));
      assert.equal(Buffer.compare(suffixBuf, sampleMp4.subarray(sampleMp4.length - 256)), 0);

      // 4. Invalid/out-of-bounds range -> 416
      const badRangeRes = await fetch(`${base}/api/watch/stream/${localVideoId}`, {
        headers: { Range: "bytes=99999-120000" },
      });
      assert.equal(badRangeRes.status, 416);

      // 5. Local WebP poster serving + 404 for unknown poster
      const posterRes = await fetch(`${base}/api/watch/poster/${localVideoId}`);
      assert.equal(posterRes.status, 200);
      assert.equal(posterRes.headers.get("content-type"), "image/webp");
      const posterBuf = Buffer.from(new Uint8Array(await posterRes.arrayBuffer()));
      assert.equal(Buffer.compare(posterBuf, sampleWebp), 0);

      const unknownPosterRes = await fetch(`${base}/api/watch/poster/unknownPosterId12345`);
      assert.equal(unknownPosterRes.status, 404);

      // 6. Gateway proxy fallback forwarding Range headers + SVG poster for hydrated gateway video
      const mockPayload = crypto.randomBytes(2048);
      const mockVideoId = "MockGatewaySig9876543210abcdefghijklm";
      const soltubeId = getSolTubeTableId();
      const mockGateway = http.createServer((req, res) => {
        const urlPath = (req.url || "").split("?")[0];
        if (urlPath === `/table/${soltubeId}/rows`) {
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify({
              rows: [
                {
                  src: mockVideoId,
                  title: "Proxy Artist - Proxy Track",
                  dur: 120,
                  res: 1080,
                  size: 4_500_000,
                },
              ],
            }),
          );
          return;
        }
        if (urlPath === `/media/${mockVideoId}`) {
          const range = req.headers.range;
          if (range === "bytes=100-199") {
            res.statusCode = 206;
            res.setHeader("Content-Type", "video/mp4");
            res.setHeader("Accept-Ranges", "bytes");
            res.setHeader("Content-Range", `bytes 100-199/${mockPayload.length}`);
            res.setHeader("Content-Length", "100");
            res.end(mockPayload.subarray(100, 200));
            return;
          }
          res.statusCode = 200;
          res.setHeader("Content-Type", "video/mp4");
          res.setHeader("Content-Length", String(mockPayload.length));
          res.end(mockPayload);
          return;
        }
        res.statusCode = 404;
        res.end("not found");
      });

      await new Promise<void>((resolve) => mockGateway.listen(0, "127.0.0.1", () => resolve()));
      const mockPort = (mockGateway.address() as AddressInfo).port;
      const prevGateway = process.env.IQ_GATEWAY_URL;
      process.env.IQ_GATEWAY_URL = `http://127.0.0.1:${mockPort}`;
      const proxyApp = createApp({ dataDir: tmpDir, videoDir: "", dryRun: true });
      await new Promise<void>((resolve) => proxyApp.server.listen(0, "127.0.0.1", () => resolve()));
      const proxyPort = (proxyApp.server.address() as AddressInfo).port;

      try {
        // Hydrate watch catalog from mock gateway -> SVG poster works for hydrated video
        const watchList = await fetch(`http://127.0.0.1:${proxyPort}/api/watch`).then(
          (r) => r.json() as Promise<{ videos: Array<{ id: string }>; source: string }>,
        );
        assert.equal(watchList.source, "live-gateway");
        assert.equal(watchList.videos[0]?.id, mockVideoId);

        const svgPoster = await fetch(
          `http://127.0.0.1:${proxyPort}/api/watch/poster/${mockVideoId}`,
        );
        assert.equal(svgPoster.status, 200);
        assert.match(svgPoster.headers.get("content-type") || "", /image\/svg\+xml/);

        const proxied = await fetch(
          `http://127.0.0.1:${proxyPort}/api/watch/stream/${mockVideoId}`,
          { headers: { Range: "bytes=100-199" } },
        );
        assert.equal(proxied.status, 206);
        assert.equal(proxied.headers.get("content-range"), `bytes 100-199/${mockPayload.length}`);
        const proxiedBuf = Buffer.from(new Uint8Array(await proxied.arrayBuffer()));
        assert.equal(Buffer.compare(proxiedBuf, mockPayload.subarray(100, 200)), 0);
      } finally {
        if (prevGateway === undefined) delete process.env.IQ_GATEWAY_URL;
        else process.env.IQ_GATEWAY_URL = prevGateway;
        proxyApp.server.close();
        mockGateway.close();
      }

      // 7. Verify built web/dist/index.html is locked permanently to OLED dark mode
      const builtHtmlPath = path.join(REPO_ROOT, "web", "dist", "index.html");
      if (fs.existsSync(builtHtmlPath)) {
        const builtHtml = fs.readFileSync(builtHtmlPath, "utf8");
        assert.match(builtHtml, /<html[^>]+class="dark"/);
        assert.match(builtHtml, /name="color-scheme"\s+content="dark"/);
        assert.match(builtHtml, /name="theme-color"\s+content="#000000"/);
      }
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
