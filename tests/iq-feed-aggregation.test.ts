import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type {
  AuthConfigResponse,
  BillingUsageResponse,
  FeedPost,
  FollowToggleResponse,
  ProfileDetailResponse,
  TipProfileResponse,
} from "../shared/types.js";
import { createApp } from "../server/app.js";
import { resolveBlockchanImageUrl } from "../server/feed.js";
import {
  BLOCKCHAN_BOARDS,
  getGlobalFeedTableId,
  getSolTubeTableId,
} from "../server/watch.js";
import { signInLocalUser } from "./helpers.js";

const SIG_SUFFIX = "5LmyGhQgqbtVE6NXNMfLEAbCz3DiAYMk567wSjx16F5cZDLMQYzjUTfaJ9VDZubakLiWNV6C37XjHFbY";

function makeSig(tag: string): string {
  // Valid Base58 only (no 0, O, I, l)
  return `${tag.padEnd(8, "9").slice(0, 8)}${SIG_SUFFIX}`;
}

describe("Multi-Source IQ Feed Aggregation, Image Proxy & Local Billing Config", () => {
  it("hydrates IQ global-feed, all 6 BlockChan boards, and SolTube in parallel, deduplicates by txSignature, filters media, and proxies images", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-iq-feeds-"));
    const globalFeedId = getGlobalFeedTableId();
    const soltubeId = getSolTubeTableId();

    const sigPureImg = makeSig("PurePic1");
    const sigNamedImg = makeSig("NamePic2");
    const sigText = makeSig("TextRow3");
    const sigNote = makeSig("NoteRow4");
    const sigAudio = makeSig("AudRow55");
    const sigFile = makeSig("FileRow6");
    const sigToken = makeSig("TokRow77");
    const sigTokenArt = makeSig("TokArt77");
    const sigAscii = makeSig("AsciiRow");
    const sigVideo = makeSig("SoVid888");
    const sigVideoTx = makeSig("SoTx8888");
    const sigBcImgRef = makeSig("BcPicRef");
    const sigDupShared = makeSig("DupTx999");

    const fakeWebpBytes = Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 mockimage", "binary");
    const bigBase64 = Buffer.alloc(1024, 0x61).toString("base64");

    const boardRowsById = new Map<string, Record<string, unknown>[]>([
      [
        BLOCKCHAN_BOARDS[0].tableId, // /iq/
        [
          {
            sub: "Pepero thread",
            com: "Line one\nLine two \u2014 clean dash",
            name: "AnonBuilder",
            time: 1794500000,
            img: sigBcImgRef,
            __txSignature: makeSig("BcAlpha1"),
            __signer: "mbE1Eg1h31zPBZBzqgr88iVhZsrpHdWUUgBu1qmhJqa",
            __blockTime: 1794500005,
          },
          {
            sub: "Shared tx duplicate",
            com: "Primary BlockChan entry for shared tx",
            name: "",
            time: 1794400000,
            __txSignature: sigDupShared,
            __signer: "",
            __blockTime: 1794400000,
          },
        ],
      ],
      [
        BLOCKCHAN_BOARDS[1].tableId, // /g/
        [
          {
            sub: "On-chain weights",
            com: ">storing weights forever",
            name: "DevAnon",
            time: 1797435364,
            img: "https://example.com/archive/weights.png",
            __txSignature: makeSig("BcBeta22"),
            __signer: "Axo6KLwdT9ecCMMT3DMQTh67xxoiGdpusJwZdVoGJGLW",
            __blockTime: 1797435389,
          },
          {
            // Empty row must be skipped cleanly
            sub: "",
            com: "",
            name: "",
            __txSignature: makeSig("BcEmpty2"),
            __blockTime: 1776322767,
          },
        ],
      ],
      [
        BLOCKCHAN_BOARDS[2].tableId, // /biz/
        [
          {
            sub: "Market note",
            com: "Permanent ledger post",
            name: "Fox",
            time: 1789583365,
            img: "javascript:alert(1)",
            __txSignature: makeSig("BcGamma3"),
            __signer: "2Z8wjyTXZocmhAg3QHAe2Ke7nawdGdSsneJVj7feyvg7",
          },
        ],
      ],
      [
        BLOCKCHAN_BOARDS[3].tableId, // /a/
        [
          {
            com: "anime anyone?",
            name: "Anonymous",
            time: 1789009469,
            img: "http://insecure.example/nope.png",
            __txSignature: makeSig("BcDelta4"),
            __signer: "3BpjjjJujk6qsG6rRLdiR3Wfsgh3SdhyJ83W46VUyc3Q",
          },
        ],
      ],
      [
        BLOCKCHAN_BOARDS[4].tableId, // /po/
        [
          {
            sub: "History check",
            com: "Preserved forever.",
            name: "Archivist",
            time: 1780659656,
            img: "not-a-valid-img",
            __txSignature: makeSig("BcEps555"),
            __signer: "8YhbPqCriakqKF9QPqexRFZUkcrGZwZPKVtXhfp3JPw6",
          },
        ],
      ],
      [
        BLOCKCHAN_BOARDS[5].tableId, // /tranches/
        [
          {
            sub: "Trenches dispatch",
            com: "First in the trenches",
            name: "Scout",
            time: 1791715726,
            img: "https://iqlabs.dev/img/coinlogo.webp",
            __txSignature: makeSig("BcZeta66"),
            __signer: "4JUovKSSsGV2m3hLpMo7PzgR9PsVQXmUai19PcsmpZJy",
          },
        ],
      ],
    ]);

    const mockGateway = http.createServer((req, res) => {
      const urlPath = (req.url || "").split("?")[0];

      if (urlPath === `/table/${globalFeedId}/rows`) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            rows: [
              {
                kind: "image",
                body: `data:image/webp;base64,${bigBase64}`,
                who: "Axo6KLwdT9ecCMMT3DMQTh67xxoiGdpusJwZdVoGJGLW",
                __txSignature: sigPureImg,
                __signer: "8UdVMTS3jYKSbd77j1MbtktHNb2MYAfkb7ecMUhWZzRB",
                __blockTime: 1798051865,
              },
              {
                kind: "image",
                body: `data:image/png;name=stardew_emerald.png;base64,${bigBase64}`,
                who: "Axo6KLwdT9ecCMMT3DMQTh67xxoiGdpusJwZdVoGJGLW",
                __txSignature: sigNamedImg,
                __blockTime: 1798051400,
              },
              {
                kind: "text",
                body: "A community is the mark you leave \u2014 together.",
                who: "Gwuz3D1JJSMGJSAbSXsFZSc15XKdJP25Xpt4Di2qcqTf",
                __txSignature: sigText,
                __blockTime: 1797273069,
              },
              {
                kind: "note",
                body: "Pinned permanent note",
                who: "6DpKEZNkxLDmPxxwBSGninBAzYWEjLQMsC6KW2qaC9Uk",
                __txSignature: sigNote,
                __blockTime: 1797257867,
              },
              {
                kind: "audio",
                body: `data:audio/wav;name=studio-beat.wav;base64,${bigBase64}`,
                who: "Axo6KLwdT9ecCMMT3DMQTh67xxoiGdpusJwZdVoGJGLW",
                __txSignature: sigAudio,
                __blockTime: 1797623895,
              },
              {
                kind: "file",
                body: `data:application/octet-stream;base64,${bigBase64}`,
                who: "8xFgha6z1gwh6PyHuwc5jd7t9BFZjLnVvYFvxj17TbfQ",
                __txSignature: sigFile,
                __blockTime: 1797361048,
              },
              {
                kind: "token",
                body: JSON.stringify({
                  mint: "CAfsYiNGEe4u7d56FakqLzZcV4W9xCWuVfRBshYgbDFL",
                  name: "Solana Dog",
                  symbol: "SOLDOG",
                  src: sigTokenArt,
                }),
                who: "8mouKHGgKy9TmsRqaqqZ2utCxkWdkDSVNXnqKZs8W2aR",
                __txSignature: sigToken,
                __blockTime: 1797260949,
              },
              {
                kind: "ascii",
                body: "iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii",
                who: "8mouKHGgKy9TmsRqaqqZ2utCxkWdkDSVNXnqKZs8W2aR",
                __txSignature: sigAscii,
                __blockTime: 1797258865,
              },
              {
                kind: "text",
                body: "Duplicate tx that must be deduplicated",
                who: "Axo6KLwdT9ecCMMT3DMQTh67xxoiGdpusJwZdVoGJGLW",
                __txSignature: sigDupShared,
                __blockTime: 1794400000,
              },
            ],
          }),
        );
        return;
      }

      if (urlPath === `/table/${soltubeId}/rows`) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            rows: [
              {
                src: sigVideo,
                title: "Midnight Orchestra - Live Tape",
                dur: 185,
                res: 1080,
                size: 14_000_000,
                __txSignature: sigVideoTx,
                __signer: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
                __blockTime: 1797900000,
              },
            ],
          }),
        );
        return;
      }

      for (const [tableId, rows] of boardRowsById.entries()) {
        if (urlPath === `/table/${tableId}/rows`) {
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ rows }));
          return;
        }
      }

      if (urlPath === `/img/${sigPureImg}.png`) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "image/webp");
        res.setHeader("Content-Length", String(fakeWebpBytes.length));
        res.end(req.method === "HEAD" ? undefined : fakeWebpBytes);
        return;
      }

      if (urlPath === `/img/${sigNote}.png`) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/html");
        res.end("<html>not an image</html>");
        return;
      }

      res.statusCode = 404;
      res.end("not found");
    });

    await new Promise<void>((resolve) => mockGateway.listen(0, "127.0.0.1", () => resolve()));
    const gwPort = (mockGateway.address() as AddressInfo).port;
    const gwBase = `http://127.0.0.1:${gwPort}`;
    const prevGw = process.env.IQ_GATEWAY_URL;
    process.env.IQ_GATEWAY_URL = gwBase;

    const app = createApp({
      dataDir: tmpDir,
      dryRun: true,
      allowLocalTestBilling: true,
      writeRpm: 200,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

    try {
      // 1. /api/auth/config exposes localBillingEnabled: true when explicitly enabled
      const cfg = (await fetch(`${base}/api/auth/config`).then((r) =>
        r.json(),
      )) as AuthConfigResponse;
      assert.equal(cfg.billingEnabled, false);
      assert.equal(cfg.localBillingEnabled, true);
      assert.equal(cfg.broadcastEnabled, false);

      // Local test billing activates plan & credits cleanly when enabled
      const user = await signInLocalUser(base, "@local_tester", "Local Tester");
      const activateRes = await fetch(`${base}/api/billing/apple-pay`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${user.token}`,
        },
        body: JSON.stringify({ planId: "forever" }),
      });
      assert.equal(activateRes.status, 200);
      const activated = (await activateRes.json()) as { ok: true; usage: BillingUsageResponse };
      assert.equal(activated.usage.isSubscribed, true);
      assert.equal(activated.usage.planId, "forever");

      const topupRes = await fetch(`${base}/api/billing/topup`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${user.token}`,
        },
        body: JSON.stringify({ packId: "credits_5" }),
      });
      assert.equal(topupRes.status, 200);
      const toppedUp = (await topupRes.json()) as { ok: true; usage: BillingUsageResponse };
      assert.equal(toppedUp.usage.extraCreditsCents, 500);

      // 2. GET /api/feed aggregates Global Feed + all 6 BlockChan boards + SolTube cleanly
      const feedRes = (await fetch(`${base}/api/feed`).then((r) => r.json())) as {
        items: FeedPost[];
        liveCount: number;
        source: string;
      };
      assert.equal(feedRes.source, "live-gateway");
      // 7 valid global-feed rows (ascii skipped, dup skipped) + 7 valid BlockChan rows (empty skipped) + 1 SolTube = 15
      assert.equal(feedRes.liveCount, 15);
      assert.equal(feedRes.items.length, 15);

      // Verify chronological newest-first ordering
      for (let i = 1; i < feedRes.items.length; i += 1) {
        assert.ok(
          Date.parse(feedRes.items[i - 1].createdAt) >= Date.parse(feedRes.items[i].createdAt),
          "Feed items must be sorted newest-first",
        );
      }

      // Verify zero raw base64 blobs and zero em/en dashes anywhere in feed items
      for (const item of feedRes.items) {
        assert.equal(item.body.includes(";base64,"), false);
        assert.equal(/[\u2013\u2014]/.test(item.body), false);
        if (item.subject) assert.equal(/[\u2013\u2014]/.test(item.subject), false);
      }

      // Verify global-feed pure image post (empty caption, gateway /img/ URL)
      const pureImgPost = feedRes.items.find((p) => p.provenance.txSignature === sigPureImg);
      assert.ok(pureImgPost);
      assert.equal(pureImgPost.mediaKind, "photo");
      assert.equal(pureImgPost.imageUrl, `${gwBase}/img/${sigPureImg}.png`);
      assert.equal(pureImgPost.body, "");
      assert.equal(pureImgPost.sourceLabel, "IQ Feed");
      assert.equal(pureImgPost.authorHandle, "@axo6klwd");
      assert.equal(pureImgPost.createdAt, new Date(1798051865 * 1000).toISOString());

      // Verify global-feed named image, text, note, audio, file, and token posts
      const namedImgPost = feedRes.items.find((p) => p.provenance.txSignature === sigNamedImg);
      assert.equal(namedImgPost?.body, "stardew_emerald.png");
      assert.equal(namedImgPost?.mediaKind, "photo");

      const textPost = feedRes.items.find((p) => p.provenance.txSignature === sigText);
      assert.equal(textPost?.body, "A community is the mark you leave - together.");
      assert.equal(textPost?.mediaKind, "text");

      const notePost = feedRes.items.find((p) => p.provenance.txSignature === sigNote);
      assert.equal(notePost?.mediaKind, "note");

      const audioPost = feedRes.items.find((p) => p.provenance.txSignature === sigAudio);
      assert.equal(audioPost?.mediaKind, "audio");
      assert.equal(audioPost?.body, "studio-beat.wav");

      const filePost = feedRes.items.find((p) => p.provenance.txSignature === sigFile);
      assert.equal(filePost?.mediaKind, "file");
      assert.equal(filePost?.body, "On-chain file archive");

      const tokenPost = feedRes.items.find((p) => p.provenance.txSignature === sigToken);
      assert.equal(tokenPost?.mediaKind, "photo");
      assert.equal(tokenPost?.subject, "Solana Dog");
      assert.equal(tokenPost?.imageUrl, `${gwBase}/img/${sigTokenArt}.png`);

      // Verify all 6 BlockChan boards are represented with accurate parsing & image sanitization
      for (const board of BLOCKCHAN_BOARDS) {
        assert.ok(
          feedRes.items.some((p) => p.sourceLabel === board.label),
          `Missing hydrated posts for BlockChan board ${board.label}`,
        );
      }

      const iqPost = feedRes.items.find((p) => p.sourceLabel === "/iq/" && p.subject === "Pepero thread");
      assert.ok(iqPost);
      assert.equal(iqPost.authorName, "AnonBuilder");
      assert.equal(iqPost.authorHandle, "@mbe1eg1h");
      assert.equal(iqPost.body, "Line one\nLine two - clean dash");
      assert.equal(iqPost.mediaKind, "photo");
      assert.equal(iqPost.imageUrl, `${gwBase}/img/${sigBcImgRef}.png`);

      const dupPosts = feedRes.items.filter((p) => p.provenance.txSignature === sigDupShared);
      assert.equal(dupPosts.length, 1);
      assert.equal(dupPosts[0].authorName, "Anonymous");
      assert.equal(dupPosts[0].authorHandle, "@anonymous");

      const bizPost = feedRes.items.find((p) => p.sourceLabel === "/biz/");
      assert.equal(bizPost?.imageUrl, undefined);
      assert.equal(bizPost?.mediaKind, "text");

      const aPost = feedRes.items.find((p) => p.sourceLabel === "/a/");
      assert.equal(aPost?.imageUrl, undefined);
      assert.equal(aPost?.mediaKind, "text");

      const poPost = feedRes.items.find((p) => p.sourceLabel === "/po/");
      assert.equal(poPost?.imageUrl, undefined);
      assert.equal(poPost?.mediaKind, "text");

      const gPost = feedRes.items.find((p) => p.sourceLabel === "/g/");
      assert.equal(gPost?.imageUrl, "https://example.com/archive/weights.png");
      assert.equal(gPost?.mediaKind, "photo");

      // Verify SolTube video post
      const vidPost = feedRes.items.find((p) => p.sourceLabel === "SolTube");
      assert.equal(vidPost?.mediaKind, "video");
      assert.equal(vidPost?.videoUrl, `/api/watch/stream/${sigVideo}`);

      // 3. GET /api/feed?filter=media includes BOTH photo and video posts and excludes non-media
      const mediaRes = (await fetch(`${base}/api/feed?filter=media`).then((r) => r.json())) as {
        items: FeedPost[];
        liveCount: number;
      };
      assert.ok(mediaRes.items.some((p) => p.mediaKind === "video"));
      assert.ok(mediaRes.items.some((p) => p.mediaKind === "photo"));
      for (const item of mediaRes.items) {
        assert.ok(
          item.mediaKind === "photo" || item.mediaKind === "video",
          `Unexpected mediaKind ${item.mediaKind} in media filter`,
        );
      }
      // 3 global-feed photos + 3 BlockChan photos + 1 SolTube video = 7 media items
      assert.equal(mediaRes.items.length, 7);

      // 4. GET /api/watch/image/:sig proxies valid images and blocks invalid sigs / non-images
      const imgRes = await fetch(`${base}/api/watch/image/${sigPureImg}`);
      assert.equal(imgRes.status, 200);
      assert.equal(imgRes.headers.get("content-type"), "image/webp");
      assert.match(imgRes.headers.get("cache-control") || "", /immutable/);
      const imgBuf = Buffer.from(new Uint8Array(await imgRes.arrayBuffer()));
      assert.equal(Buffer.compare(imgBuf, fakeWebpBytes), 0);

      const badSigRes = await fetch(`${base}/api/watch/image/bad!!sig`);
      assert.equal(badSigRes.status, 400);

      const nonImgRes = await fetch(`${base}/api/watch/image/${sigNote}`);
      assert.equal(nonImgRes.status, 502);

      // 5. On-chain author profiles resolve 200 (non-404) across IQ Feed, SolTube, and BlockChan
      const iqAuthorRes = await fetch(`${base}/api/profiles/@axo6klwd`, {
        headers: { Authorization: `Bearer ${user.token}` },
      });
      assert.equal(iqAuthorRes.status, 200);
      const iqAuthor = (await iqAuthorRes.json()) as ProfileDetailResponse;
      assert.equal(iqAuthor.profile.handle, "@axo6klwd");
      assert.equal(iqAuthor.profile.isOnChainAuthor, true);
      assert.equal(
        iqAuthor.profile.walletAddress,
        "Axo6KLwdT9ecCMMT3DMQTh67xxoiGdpusJwZdVoGJGLW",
      );
      assert.equal(iqAuthor.profile.verifiedPermanent, true);
      assert.ok(iqAuthor.posts.length >= 4);
      assert.ok(iqAuthor.mediaPosts.length >= 3);

      const soltubeAuthorRes = await fetch(`${base}/api/profiles/@9xqewvg8`);
      assert.equal(soltubeAuthorRes.status, 200);
      const soltubeAuthor = (await soltubeAuthorRes.json()) as ProfileDetailResponse;
      assert.equal(soltubeAuthor.profile.isOnChainAuthor, true);
      assert.equal(soltubeAuthor.profile.displayName, "Midnight Orchestra");
      assert.equal(
        soltubeAuthor.profile.walletAddress,
        "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
      );
      assert.equal(soltubeAuthor.posts.length, 1);
      assert.equal(soltubeAuthor.mediaPosts.length, 1);

      const blockchanAuthorRes = await fetch(`${base}/api/profiles/@mbe1eg1h`);
      assert.equal(blockchanAuthorRes.status, 200);
      const blockchanAuthor = (await blockchanAuthorRes.json()) as ProfileDetailResponse;
      assert.equal(blockchanAuthor.profile.isOnChainAuthor, true);
      assert.equal(blockchanAuthor.profile.displayName, "AnonBuilder");
      assert.equal(blockchanAuthor.posts.length, 1);

      // Following and tipping an on-chain creator works cleanly without 404
      const followOnChain = await fetch(`${base}/api/profiles/@axo6klwd/follow`, {
        method: "POST",
        headers: { Authorization: `Bearer ${user.token}` },
      });
      assert.equal(followOnChain.status, 200);
      const followJson = (await followOnChain.json()) as FollowToggleResponse;
      assert.equal(followJson.isFollowing, true);
      assert.equal(followJson.followersCount, 1);

      const tipOnChain = await fetch(`${base}/api/profiles/@axo6klwd/tip`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${user.token}`,
        },
        body: JSON.stringify({ amountCents: 200, note: "Great archive!" }),
      });
      assert.equal(tipOnChain.status, 200);
      const tipJson = (await tipOnChain.json()) as TipProfileResponse;
      assert.equal(tipJson.tip.creatorHandle, "@axo6klwd");
      assert.equal(tipJson.tip.creatorShareCents, 180);

      // Genuinely unknown handles still return 404
      const unknownAuthorRes = await fetch(`${base}/api/profiles/@not_onchain_anywhere`);
      assert.equal(unknownAuthorRes.status, 404);
    } finally {
      if (prevGw === undefined) delete process.env.IQ_GATEWAY_URL;
      else process.env.IQ_GATEWAY_URL = prevGw;
      app.server.close();
      mockGateway.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("tightens resolveBlockchanImageUrl to allow only genuine image/media URLs and reject HTML links", () => {
    const gwBase = "https://gateway.iqlabs.dev";
    const validSig = makeSig("GoodPic9");

    assert.equal(resolveBlockchanImageUrl(validSig, gwBase), `${gwBase}/img/${validSig}.png`);
    assert.equal(
      resolveBlockchanImageUrl("https://example.com/archive/weights.png", gwBase),
      "https://example.com/archive/weights.png",
    );
    assert.equal(
      resolveBlockchanImageUrl("https://iqlabs.dev/img/coinlogo.webp", gwBase),
      "https://iqlabs.dev/img/coinlogo.webp",
    );
    assert.equal(
      resolveBlockchanImageUrl("https://i.ibb.co/HD9MbZSN/sample.jpg", gwBase),
      "https://i.ibb.co/HD9MbZSN/sample.jpg",
    );
    assert.equal(
      resolveBlockchanImageUrl("https://files.catbox.moe/m53mny.jpeg", gwBase),
      "https://files.catbox.moe/m53mny.jpeg",
    );
    assert.equal(
      resolveBlockchanImageUrl("https://cdn.example.org/anim.gif", gwBase),
      "https://cdn.example.org/anim.gif",
    );
    assert.equal(
      resolveBlockchanImageUrl("https://cdn.example.org/photo.avif", gwBase),
      "https://cdn.example.org/photo.avif",
    );
    assert.equal(
      resolveBlockchanImageUrl("https://cdn.example.org/vector.svg", gwBase),
      "https://cdn.example.org/vector.svg",
    );
    assert.equal(
      resolveBlockchanImageUrl(`https://gateway.iqlabs.dev/img/${validSig}`, gwBase),
      `https://gateway.iqlabs.dev/img/${validSig}`,
    );
    assert.equal(
      resolveBlockchanImageUrl(`https://gateway.iqlabs.dev/media/${validSig}`, gwBase),
      `https://gateway.iqlabs.dev/media/${validSig}`,
    );
    assert.equal(
      resolveBlockchanImageUrl("https://arweave.net/txid1234567890", gwBase),
      "https://arweave.net/txid1234567890",
    );
    assert.equal(
      resolveBlockchanImageUrl("https://irys.xyz/txid1234567890", gwBase),
      "https://irys.xyz/txid1234567890",
    );
    assert.equal(
      resolveBlockchanImageUrl("https://i.imgur.com/abcdef", gwBase),
      "https://i.imgur.com/abcdef",
    );
    assert.equal(
      resolveBlockchanImageUrl("https://pbs.twimg.com/media/abc123?format=jpg", gwBase),
      "https://pbs.twimg.com/media/abc123?format=jpg",
    );

    // Reject HTML webpage links, defunct extensionless hosts, insecure schemes, and junk
    for (const rejected of [
      "https://ibb.co/kVbTs97y",
      "https://www.ibb.co/kVbTs97y",
      "https://prompthero.com/prompt/b1da1ca9294",
      `https://gateway.defunct-host.invalid/img/${validSig}`,
      "https://example.com/posts/12345",
      "https://gateway.iqlabs.dev/img/",
      "http://example.com/insecure.png",
      "javascript:alert(1)",
      "not-a-valid-img",
      "",
    ]) {
      assert.equal(
        resolveBlockchanImageUrl(rejected, gwBase),
        undefined,
        `Expected ${rejected} to be rejected`,
      );
    }
  });
});
