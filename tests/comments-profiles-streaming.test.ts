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
import { VERIFIED_LOCAL_VIDEO_MAPPINGS } from "../server/watch.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

describe("Comments, On-Chain Profiles & Instant HTTP 206 Video Streaming", () => {
  it("supports GET/POST /api/feed/:postId/comments with fail-closed 402 billing, Steward signing, and persistence", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-comments-"));
    const app = createApp({ dataDir: tmpDir, writeRpm: 500 });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Feed includes inline video posts with /api/watch/stream/ URLs and seeded commentsCount > 0
      const feedRes = await fetch(`${base}/api/feed`).then(
        (r) => r.json() as Promise<{ items: FeedPost[]; liveCount: number }>,
      );
      assert.ok(feedRes.items.length >= 6);
      const videoPost = feedRes.items.find((p) => Boolean(p.videoUrl));
      assert.ok(videoPost, "Feed should include inline playable video posts");
      assert.ok(videoPost.videoUrl?.startsWith("/api/watch/stream/"));
      assert.ok(videoPost.videoDuration && videoPost.videoDuration.length > 0);
      assert.equal(
        /is now preserved forever and ready to stream right here in Feed/i.test(videoPost.body),
        false,
        "Video posts must use natural human captions",
      );

      const welcomePost = feedRes.items.find((p) => p.id === "feed_curated_blockchan_welcome");
      assert.ok(welcomePost);
      assert.ok(welcomePost.commentsCount >= 2);

      // 2. GET /api/feed/:postId/comments returns seeded replies
      const initialComments = await fetch(
        `${base}/api/feed/feed_curated_blockchan_welcome/comments`,
      ).then((r) => r.json() as Promise<{ post: FeedPost; comments: FeedComment[]; total: number }>);
      assert.equal(initialComments.total, initialComments.comments.length);
      assert.ok(initialComments.total >= 2);

      // 3. Unauthenticated POST fails with 401
      const unauthRes = await fetch(
        `${base}/api/feed/feed_curated_blockchan_welcome/comments`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: "Guest reply" }),
        },
      );
      assert.equal(unauthRes.status, 401);

      // 4. Signed-in but unsubscribed user fails closed with 402
      const login = await fetch(`${base}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "apple", handle: "@nova", displayName: "Nova" }),
      }).then((r) => r.json() as Promise<{ token: string }>);
      const authHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${login.token}`,
      };

      const unpaidReply = await fetch(
        `${base}/api/feed/feed_curated_blockchan_welcome/comments`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ body: "Unsubscribed reply should fail 402" }),
        },
      );
      assert.equal(unpaidReply.status, 402);

      // 5. Subscribe to Forever ($4.99/mo, 100 saves) -> reply succeeds 201 with Steward signature
      const subRes = await fetch(`${base}/api/billing/apple-pay`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          planId: "forever",
          applePayToken: "apay_tok_comments_001",
          biometricVerified: true,
        }),
      });
      assert.equal(subRes.status, 200);

      const createdRes = await fetch(
        `${base}/api/feed/feed_curated_blockchan_welcome/comments`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ body: "Love this OLED redesign on iOS!" }),
        },
      );
      assert.equal(createdRes.status, 201);
      const created = (await createdRes.json()) as {
        comment: FeedComment;
        commentsCount: number;
        usage: BillingUsageResponse;
        receipt: RelayerReceipt;
      };
      assert.equal(created.comment.authorHandle, "@nova");
      assert.equal(created.comment.body, "Love this OLED redesign on iOS!");
      assert.equal(created.commentsCount, initialComments.total + 1);
      assert.equal(created.usage.savesUsed, 1);
      assert.equal(created.receipt.userSolSpent, 0);
      const parsedTx = verifySerializedSolanaTx(created.receipt.serializedTxBase64);
      assert.equal(parsedTx.feePayerSigValid, true);
      assert.equal(parsedTx.authorSigValid, true);

      // 6. Exhaust remaining 99 saves -> next comment MUST fail closed with 402!
      for (let i = 0; i < 99; i += 1) {
        const res = await fetch(`${base}/api/feed/feed_curated_blockchan_welcome/comments`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ body: `Reply quota burn #${i + 1}` }),
        });
        assert.equal(res.status, 201);
      }

      const exhaustedRes = await fetch(
        `${base}/api/feed/feed_curated_blockchan_welcome/comments`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ body: "Should fail 402 at 100% usage" }),
        },
      );
      assert.equal(exhaustedRes.status, 402);

      // 7. Verify persistence to feed.json across a fresh server instance
      assert.equal(fs.existsSync(path.join(tmpDir, "feed.json")), true);
      const app2 = createApp({ dataDir: tmpDir });
      await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
      const port2 = (app2.server.address() as AddressInfo).port;
      try {
        const persisted = await fetch(
          `http://127.0.0.1:${port2}/api/feed/feed_curated_blockchan_welcome/comments`,
        ).then((r) => r.json() as Promise<{ comments: FeedComment[]; total: number }>);
        assert.equal(persisted.total, initialComments.total + 100);
        assert.ok(persisted.comments.some((c) => c.body === "Love this OLED redesign on iOS!"));
      } finally {
        app2.server.close();
      }
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports On-Chain Profiles (GET /api/profiles/:handle, PUT /api/profiles/me, POST /api/profiles/:handle/follow) with Steward receipts and persistence", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-profiles-"));
    const app = createApp({ dataDir: tmpDir, writeRpm: 200 });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Seeded @zo profile returns complete on-chain metadata + posts/media/likes
      const zoDetail = await fetch(`${base}/api/profiles/zo`).then(
        (r) => r.json() as Promise<ProfileDetailResponse>,
      );
      assert.equal(zoDetail.profile.handle, "@zo");
      assert.equal(zoDetail.profile.displayName, "Zo");
      assert.ok(zoDetail.profile.bio.length > 10);
      assert.ok(zoDetail.profile.profileTxSignature.length >= 32);
      assert.ok(zoDetail.profile.walletAddress.length >= 32);
      assert.ok(zoDetail.posts.length >= 1);
      assert.equal(zoDetail.likesPrivate, true);
      assert.equal(zoDetail.likedPosts.length, 0);
      assert.equal(zoDetail.profile.isOwnProfile, false);
      assert.equal(zoDetail.profile.isFollowing, false);
      const initialZoFollowers = zoDetail.profile.followersCount;

      // Other seeded profiles also resolve cleanly
      for (const h of ["alex", "blockchan", "mia", "kai"]) {
        const res = await fetch(`${base}/api/profiles/${h}`);
        assert.equal(res.status, 200, `Seeded profile @${h} must exist`);
      }

      // Unknown profile returns 404
      const missingRes = await fetch(`${base}/api/profiles/no_such_handle_xyz`);
      assert.equal(missingRes.status, 404);

      // 2. Unauthenticated profile update and follow return 401
      const unauthPut = await fetch(`${base}/api/profiles/me`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: "Blocked" }),
      });
      assert.equal(unauthPut.status, 401);

      const unauthFollow = await fetch(`${base}/api/profiles/zo/follow`, { method: "POST" });
      assert.equal(unauthFollow.status, 401);

      // 3. Sign in new user -> profile auto-provisioned -> PUT /api/profiles/me updates & Steward-signs
      const login = await fetch(`${base}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "passkey", handle: "@soren", displayName: "Soren" }),
      }).then((r) => r.json() as Promise<{ token: string }>);
      const authHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${login.token}`,
      };

      const ownBefore = await fetch(`${base}/api/profiles/soren`, {
        headers: { Authorization: `Bearer ${login.token}` },
      }).then((r) => r.json() as Promise<ProfileDetailResponse>);
      assert.equal(ownBefore.profile.isOwnProfile, true);
      assert.equal(ownBefore.profile.handle, "@soren");
      assert.equal(ownBefore.likesPrivate, true);

      // Liking a post appears in owner's own likedPosts, while non-owners still see []
      const likeRes = await fetch(`${base}/api/feed/feed_curated_blockchan_welcome/like`, {
        method: "POST",
        headers: { Authorization: `Bearer ${login.token}` },
      });
      assert.equal(likeRes.status, 200);

      const ownWithLikes = await fetch(`${base}/api/profiles/soren`, {
        headers: { Authorization: `Bearer ${login.token}` },
      }).then((r) => r.json() as Promise<ProfileDetailResponse>);
      assert.equal(ownWithLikes.likesPrivate, true);
      assert.ok(ownWithLikes.likedPosts.some((p) => p.id === "feed_curated_blockchan_welcome"));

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

      // 4. Self-follow rejected with 400; following @zo toggles cleanly
      const selfFollow = await fetch(`${base}/api/profiles/soren/follow`, {
        method: "POST",
        headers: { Authorization: `Bearer ${login.token}` },
      });
      assert.equal(selfFollow.status, 400);

      const followOn = await fetch(`${base}/api/profiles/zo/follow`, {
        method: "POST",
        headers: { Authorization: `Bearer ${login.token}` },
      }).then((r) => r.json() as Promise<FollowToggleResponse>);
      assert.equal(followOn.isFollowing, true);
      assert.equal(followOn.followersCount, initialZoFollowers + 1);

      // Verify profile persists in profiles.json across a fresh server instance
      assert.equal(fs.existsSync(path.join(tmpDir, "profiles.json")), true);
      const app2 = createApp({ dataDir: tmpDir });
      await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
      const port2 = (app2.server.address() as AddressInfo).port;
      try {
        const reloadedSoren = await fetch(`http://127.0.0.1:${port2}/api/profiles/soren`).then(
          (r) => r.json() as Promise<ProfileDetailResponse>,
        );
        assert.equal(reloadedSoren.profile.displayName, "Soren Studio");
        assert.equal(reloadedSoren.profile.location, "Tokyo");

        const reloadedZo = await fetch(`http://127.0.0.1:${port2}/api/profiles/zo`).then(
          (r) => r.json() as Promise<ProfileDetailResponse>,
        );
        assert.equal(reloadedZo.profile.followersCount, initialZoFollowers + 1);
      } finally {
        app2.server.close();
      }

      // Unfollow toggles back down
      const followOff = await fetch(`${base}/api/profiles/zo/follow`, {
        method: "POST",
        headers: { Authorization: `Bearer ${login.token}` },
      }).then((r) => r.json() as Promise<FollowToggleResponse>);
      assert.equal(followOff.isFollowing, false);
      assert.equal(followOff.followersCount, initialZoFollowers);

      // 5. Jumping to DM from Profile works for community handles like @mia
      const miaThread = await fetch(`${base}/api/chat/messages?peer=@mia`, {
        headers: { Authorization: `Bearer ${login.token}` },
      });
      assert.equal(miaThread.status, 200);
      const miaJson = (await miaThread.json()) as { peer: { handle: string; dmPublicKeyHex: string } };
      assert.equal(miaJson.peer.handle, "@mia");
      assert.match(miaJson.peer.dmPublicKeyHex, /^[0-9a-f]{64}$/);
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

    const nj = VERIFIED_LOCAL_VIDEO_MAPPINGS[0];
    const sampleMp4 = crypto.randomBytes(4096);
    const sampleWebp = Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 fakewebp", "binary");
    fs.writeFileSync(path.join(videoDir, nj.fileName), sampleMp4);
    fs.writeFileSync(path.join(postersDir, nj.posterFile!), sampleWebp);

    const app = createApp({ dataDir: tmpDir, videoDir });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Full HTTP 200 stream
      const fullRes = await fetch(`${base}/api/watch/stream/${nj.sourceSig}`);
      assert.equal(fullRes.status, 200);
      assert.equal(fullRes.headers.get("accept-ranges"), "bytes");
      assert.equal(fullRes.headers.get("content-type"), "video/mp4");
      assert.equal(fullRes.headers.get("content-length"), String(sampleMp4.length));
      const fullBuf = Buffer.from(new Uint8Array(await fullRes.arrayBuffer()));
      assert.equal(Buffer.compare(fullBuf, sampleMp4), 0);

      // 2. Partial HTTP 206 byte range (0-1023)
      const rangeRes = await fetch(`${base}/api/watch/stream/${nj.sourceSig}`, {
        headers: { Range: "bytes=0-1023" },
      });
      assert.equal(rangeRes.status, 206);
      assert.equal(rangeRes.headers.get("accept-ranges"), "bytes");
      assert.equal(rangeRes.headers.get("content-range"), `bytes 0-1023/${sampleMp4.length}`);
      assert.equal(rangeRes.headers.get("content-length"), "1024");
      const rangeBuf = Buffer.from(new Uint8Array(await rangeRes.arrayBuffer()));
      assert.equal(Buffer.compare(rangeBuf, sampleMp4.subarray(0, 1024)), 0);

      // 3. Suffix Range (bytes=-256) via slug alias
      const suffixRes = await fetch(`${base}/api/watch/stream/${nj.slug}`, {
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
      const badRangeRes = await fetch(`${base}/api/watch/stream/${nj.sourceSig}`, {
        headers: { Range: "bytes=99999-120000" },
      });
      assert.equal(badRangeRes.status, 416);

      // 5. Local poster serving + SVG fallback
      const posterRes = await fetch(`${base}/api/watch/poster/${nj.sourceSig}`);
      assert.equal(posterRes.status, 200);
      assert.equal(posterRes.headers.get("content-type"), "image/webp");
      const posterBuf = Buffer.from(new Uint8Array(await posterRes.arrayBuffer()));
      assert.equal(Buffer.compare(posterBuf, sampleWebp), 0);

      const fallbackPosterRes = await fetch(`${base}/api/watch/poster/pokemon-first-movie-1998`);
      assert.equal(fallbackPosterRes.status, 200);
      assert.match(fallbackPosterRes.headers.get("content-type") || "", /image\/svg\+xml/);

      // 6. Gateway proxy fallback forwarding Range headers when videoDir is unset
      const mockPayload = crypto.randomBytes(2048);
      const mockGateway = http.createServer((req, res) => {
        if (req.url === "/media/mockVideoId12345") {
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
      const proxyApp = createApp({ dataDir: tmpDir, videoDir: "" });
      await new Promise<void>((resolve) => proxyApp.server.listen(0, "127.0.0.1", () => resolve()));
      const proxyPort = (proxyApp.server.address() as AddressInfo).port;

      try {
        const proxied = await fetch(
          `http://127.0.0.1:${proxyPort}/api/watch/stream/mockVideoId12345`,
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
      const builtHtml = fs.readFileSync(path.join(REPO_ROOT, "web", "dist", "index.html"), "utf8");
      assert.match(builtHtml, /<html[^>]+class="dark"/);
      assert.match(builtHtml, /name="color-scheme"\s+content="dark"/);
      assert.match(builtHtml, /name="theme-color"\s+content="#000000"/);
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
