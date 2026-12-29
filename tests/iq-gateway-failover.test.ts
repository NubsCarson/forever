import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import {
  DEFAULT_BLOCKCHAN_TABLE_ID,
  DEFAULT_GLOBAL_FEED_TABLE_ID,
  DEFAULT_IQ_GATEWAYS,
  DEFAULT_SOLTUBE_TABLE_ID,
  IQ_BLOCKCHAN_BOARDS,
  buildGatewayMediaUrls,
  fetchGatewayWithFailover,
  fetchTableRowsWithFailover,
  isAllowedGatewayHost,
  normalizeGatewayUrl,
  parseGatewayList,
} from "../shared/iq-gateway.js";
import { resolveBlockchanImageUrl } from "../server/feed.js";
import {
  WatchService,
  fetchGatewayTableRows,
  getGatewayBaseUrl,
  getGatewayPool,
  getSolTubeTableId,
} from "../server/watch.js";

const SAMPLE_SIG = "GoodPic95LmyGhQgqbtVE6NXNMfLEAbCz3DiAYMk567wSjx16F5cZDLMQYzjUTfaJ9VDZubakLiWNV6C37XjHFbY";

describe("Shared IQ Gateway Pool, Failover & Host Validation", () => {
  it("normalizes gateway URLs, deduplicates parseGatewayList preserving order, and honors IQ_GATEWAY_URL precedence", () => {
    assert.deepEqual(DEFAULT_IQ_GATEWAYS, [
      "https://gateway.solanainternet.com",
      "https://gateway.iqlabs.dev",
    ]);
    assert.equal(DEFAULT_GLOBAL_FEED_TABLE_ID.length > 30, true);
    assert.equal(DEFAULT_SOLTUBE_TABLE_ID.length > 30, true);
    assert.equal(DEFAULT_BLOCKCHAN_TABLE_ID.length > 30, true);
    assert.equal(IQ_BLOCKCHAN_BOARDS.length, 6);

    assert.equal(normalizeGatewayUrl("  https://gateway.iqlabs.dev/// "), "https://gateway.iqlabs.dev");
    assert.equal(normalizeGatewayUrl("HTTP://127.0.0.1:4186/"), "http://127.0.0.1:4186");
    assert.equal(normalizeGatewayUrl("https://proxy.example.com/iq/"), "https://proxy.example.com/iq");
    assert.equal(normalizeGatewayUrl("gateway.iqlabs.dev"), null);
    assert.equal(normalizeGatewayUrl("ftp://gateway.iqlabs.dev"), null);
    assert.equal(normalizeGatewayUrl("javascript:alert(1)"), null);
    assert.equal(normalizeGatewayUrl("https://user:pass@gateway.iqlabs.dev"), null);
    assert.equal(normalizeGatewayUrl("https://gateway.iqlabs.dev?x=1"), null);

    // parseGatewayList splits comma/whitespace, deduplicates preserving order, falls back cleanly
    assert.deepEqual(
      parseGatewayList(
        "https://gw-a.example/, https://gw-b.example///  HTTPS://GW-A.EXAMPLE\nhttps://gw-c.example, not-a-url",
      ),
      ["https://gw-a.example", "https://gw-b.example", "https://gw-c.example"],
    );
    assert.deepEqual(parseGatewayList(""), [...DEFAULT_IQ_GATEWAYS]);
    assert.deepEqual(parseGatewayList(null), [...DEFAULT_IQ_GATEWAYS]);
    assert.deepEqual(parseGatewayList("invalid-only", ["https://backup.example/"]), [
      "https://backup.example",
    ]);

    assert.equal(isAllowedGatewayHost("gateway.solanainternet.com", DEFAULT_IQ_GATEWAYS), true);
    assert.equal(isAllowedGatewayHost("GATEWAY.IQLABS.DEV", DEFAULT_IQ_GATEWAYS), true);
    assert.equal(isAllowedGatewayHost("evil-gateway.iqlabs.dev", DEFAULT_IQ_GATEWAYS), false);
    assert.equal(isAllowedGatewayHost("ibb.co", DEFAULT_IQ_GATEWAYS), false);

    assert.deepEqual(buildGatewayMediaUrls(SAMPLE_SIG), [
      `https://gateway.solanainternet.com/media/${SAMPLE_SIG}`,
      `https://gateway.iqlabs.dev/media/${SAMPLE_SIG}`,
    ]);
    assert.deepEqual(buildGatewayMediaUrls(SAMPLE_SIG, undefined, "img"), [
      `https://gateway.solanainternet.com/img/${SAMPLE_SIG}.png`,
      `https://gateway.iqlabs.dev/img/${SAMPLE_SIG}.png`,
    ]);

    const prevSingle = process.env.IQ_GATEWAY_URL;
    const prevList = process.env.IQ_GATEWAY_URLS;
    try {
      delete process.env.IQ_GATEWAY_URL;
      delete process.env.IQ_GATEWAY_URLS;
      assert.deepEqual(getGatewayPool(), [...DEFAULT_IQ_GATEWAYS]);
      assert.equal(getGatewayBaseUrl(), DEFAULT_IQ_GATEWAYS[0]);

      process.env.IQ_GATEWAY_URLS = "https://gw1.example/, https://gw2.example, https://gw1.example";
      assert.deepEqual(getGatewayPool(), ["https://gw1.example", "https://gw2.example"]);
      assert.equal(getGatewayBaseUrl(), "https://gw1.example");

      // Single override is placed first and deduplicated against IQ_GATEWAY_URLS
      process.env.IQ_GATEWAY_URL = "https://gw2.example/";
      assert.deepEqual(getGatewayPool(), ["https://gw2.example", "https://gw1.example"]);
      assert.equal(getGatewayBaseUrl(), "https://gw2.example");

      // Isolated local mock override does not append public gateways
      delete process.env.IQ_GATEWAY_URLS;
      process.env.IQ_GATEWAY_URL = "http://127.0.0.1:4199";
      assert.deepEqual(getGatewayPool(), ["http://127.0.0.1:4199"]);
      assert.equal(getGatewayBaseUrl(), "http://127.0.0.1:4199");

      // Known default peer override keeps backup peer for failover
      process.env.IQ_GATEWAY_URL = "https://gateway.iqlabs.dev";
      assert.deepEqual(getGatewayPool(), [
        "https://gateway.iqlabs.dev",
        "https://gateway.solanainternet.com",
      ]);
      assert.equal(getGatewayBaseUrl(), "https://gateway.iqlabs.dev");
    } finally {
      if (prevSingle === undefined) delete process.env.IQ_GATEWAY_URL;
      else process.env.IQ_GATEWAY_URL = prevSingle;
      if (prevList === undefined) delete process.env.IQ_GATEWAY_URLS;
      else process.env.IQ_GATEWAY_URLS = prevList;
    }
  });

  it("fails over in fetchTableRowsWithFailover across HTTP 502, 415, 202, and timeouts to a healthy backup gateway", async () => {
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push(url);

      if (url.startsWith("https://gw-502.test/")) {
        return new Response("bad gateway", { status: 502 });
      }
      if (url.startsWith("https://gw-415.test/")) {
        return new Response("unsupported media type", { status: 415 });
      }
      if (url.startsWith("https://gw-202.test/")) {
        return new Response(JSON.stringify({ status: "indexing" }), { status: 202 });
      }
      if (url.startsWith("https://gw-timeout.test/")) {
        return await new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const abortErr = () => reject(new Error("aborted"));
          if (signal?.aborted) {
            abortErr();
            return;
          }
          signal?.addEventListener("abort", abortErr, { once: true });
        });
      }
      if (url.startsWith("https://gw-healthy.test/")) {
        return new Response(JSON.stringify({ rows: [{ id: "row-1", title: "Live Row" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("unexpected", { status: 500 });
    };

    const result = await fetchTableRowsWithFailover("Table12345", 25, {
      gateways: [
        "https://gw-502.test",
        "https://gw-415.test",
        "https://gw-202.test",
        "https://gw-timeout.test",
        "https://gw-healthy.test",
      ],
      timeoutMs: 40,
      fetchImpl: mockFetch,
    });

    assert.ok(result);
    assert.equal(result.gateway, "https://gw-healthy.test");
    assert.deepEqual(result.rows, [{ id: "row-1", title: "Live Row" }]);
    assert.deepEqual(calls, [
      "https://gw-502.test/table/Table12345/rows?limit=25",
      "https://gw-415.test/table/Table12345/rows?limit=25",
      "https://gw-202.test/table/Table12345/rows?limit=25",
      "https://gw-timeout.test/table/Table12345/rows?limit=25",
      "https://gw-healthy.test/table/Table12345/rows?limit=25",
    ]);

    // When all gateways fail, returns null
    const allFailed = await fetchTableRowsWithFailover("Table12345", 10, {
      gateways: ["https://gw-502.test", "https://gw-415.test"],
      timeoutMs: 40,
      fetchImpl: mockFetch,
    });
    assert.equal(allFailed, null);
  });

  it("fails over in fetchGatewayWithFailover for Range 206 streams and proxies WatchService across local mock gateways", async () => {
    const sampleMp4 = crypto.randomBytes(1024);
    const sampleWebp = Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 failoverimg", "binary");
    const videoId = "FailoverVideoSig1234567890abcdefghijk";
    const soltubeId = getSolTubeTableId();

    // Verify fetchGatewayWithFailover accepts 206 for Range after 502 and 415
    const seenUrls: string[] = [];
    const rangeMockFetch: typeof fetch = async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.startsWith("https://primary-502.test/")) {
        return new Response("down", { status: 502 });
      }
      if (url.startsWith("https://secondary-415.test/")) {
        return new Response("unsupported", { status: 415 });
      }
      return new Response(sampleMp4.subarray(0, 128), {
        status: 206,
        headers: {
          "Content-Type": "video/mp4",
          "Content-Range": `bytes 0-127/${sampleMp4.length}`,
          "Content-Length": "128",
        },
      });
    };

    const gwRes = await fetchGatewayWithFailover(`/media/${videoId}`, {
      gateways: [
        "https://primary-502.test",
        "https://secondary-415.test",
        "https://healthy-backup.test",
      ],
      init: { headers: { Range: "bytes=0-127" } },
      fetchImpl: rangeMockFetch,
    });
    assert.ok(gwRes);
    assert.equal(gwRes.gateway, "https://healthy-backup.test");
    assert.equal(gwRes.response.status, 206);
    assert.equal(seenUrls.length, 3);

    // Live WatchService failover across two local HTTP mock gateways
    const primaryServer = http.createServer((req, res) => {
      const urlPath = (req.url || "").split("?")[0];
      res.statusCode = urlPath.startsWith("/media/") ? 415 : 502;
      res.end("primary degraded");
    });

    const backupServer = http.createServer((req, res) => {
      const urlPath = (req.url || "").split("?")[0];
      if (urlPath === `/table/${soltubeId}/rows`) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            rows: [
              {
                src: videoId,
                title: "Failover Artist - Backup Cut",
                dur: 90,
                res: 1080,
                size: 5_000_000,
              },
            ],
          }),
        );
        return;
      }
      if (urlPath === `/media/${videoId}`) {
        res.statusCode = 206;
        res.setHeader("Content-Type", "video/mp4");
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Content-Range", `bytes 0-63/${sampleMp4.length}`);
        res.setHeader("Content-Length", "64");
        res.end(sampleMp4.subarray(0, 64));
        return;
      }
      if (urlPath === `/img/${SAMPLE_SIG}.png`) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "image/webp");
        res.setHeader("Content-Length", String(sampleWebp.length));
        res.end(sampleWebp);
        return;
      }
      res.statusCode = 404;
      res.end("not found");
    });

    await new Promise<void>((resolve) => primaryServer.listen(0, "127.0.0.1", () => resolve()));
    await new Promise<void>((resolve) => backupServer.listen(0, "127.0.0.1", () => resolve()));

    const primaryBase = `http://127.0.0.1:${(primaryServer.address() as AddressInfo).port}`;
    const backupBase = `http://127.0.0.1:${(backupServer.address() as AddressInfo).port}`;

    const watch = new WatchService({ videoDir: "" });
    const proxyServer = http.createServer((req, res) => {
      const urlPath = (req.url || "").split("?")[0];
      if (urlPath.startsWith("/stream/")) {
        void watch.streamVideo(req, res, urlPath.slice("/stream/".length));
        return;
      }
      if (urlPath.startsWith("/image/")) {
        void watch.serveImage(req, res, urlPath.slice("/image/".length));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", () => resolve()));
    const proxyBase = `http://127.0.0.1:${(proxyServer.address() as AddressInfo).port}`;

    const prevSingle = process.env.IQ_GATEWAY_URL;
    const prevList = process.env.IQ_GATEWAY_URLS;
    try {
      delete process.env.IQ_GATEWAY_URL;
      process.env.IQ_GATEWAY_URLS = `${primaryBase},${backupBase}`;

      // Catalog hydrates from backup after primary returns 502
      const catalog = await watch.getWatchCatalog(true);
      assert.equal(catalog.source, "live-gateway");
      assert.equal(catalog.videos.length, 1);
      assert.equal(catalog.videos[0]?.id, videoId);
      assert.equal(catalog.videos[0]?.streamUrl, `${backupBase}/media/${videoId}`);

      // Video stream fails over from primary 415 to backup 206 Range
      const streamRes = await fetch(`${proxyBase}/stream/${videoId}`, {
        headers: { Range: "bytes=0-63" },
      });
      assert.equal(streamRes.status, 206);
      assert.equal(streamRes.headers.get("content-range"), `bytes 0-63/${sampleMp4.length}`);
      const streamBuf = Buffer.from(new Uint8Array(await streamRes.arrayBuffer()));
      assert.equal(Buffer.compare(streamBuf, sampleMp4.subarray(0, 64)), 0);

      // Image proxy fails over from primary 502 to backup 200 image/webp
      const imgRes = await fetch(`${proxyBase}/image/${SAMPLE_SIG}`);
      assert.equal(imgRes.status, 200);
      assert.equal(imgRes.headers.get("content-type"), "image/webp");
      const imgBuf = Buffer.from(new Uint8Array(await imgRes.arrayBuffer()));
      assert.equal(Buffer.compare(imgBuf, sampleWebp), 0);

      // Explicit custom gatewayBase not in pool stays isolated and does not hit public internet
      const isolated = await fetchGatewayTableRows("http://127.0.0.1:1", soltubeId, 5);
      assert.equal(isolated, null);
    } finally {
      if (prevSingle === undefined) delete process.env.IQ_GATEWAY_URL;
      else process.env.IQ_GATEWAY_URL = prevSingle;
      if (prevList === undefined) delete process.env.IQ_GATEWAY_URLS;
      else process.env.IQ_GATEWAY_URLS = prevList;
      proxyServer.close();
      primaryServer.close();
      backupServer.close();
    }
  });

  it("allows both gateway.iqlabs.dev and gateway.solanainternet.com (plus configured pool hosts) in resolveBlockchanImageUrl while rejecting HTML viewer hosts", () => {
    const gwBase = "https://gateway.solanainternet.com";

    // Both official failover gateways work for /img/ and /media/
    assert.equal(
      resolveBlockchanImageUrl(`https://gateway.iqlabs.dev/img/${SAMPLE_SIG}`, gwBase),
      `https://gateway.iqlabs.dev/img/${SAMPLE_SIG}`,
    );
    assert.equal(
      resolveBlockchanImageUrl(`https://gateway.iqlabs.dev/media/${SAMPLE_SIG}`, gwBase),
      `https://gateway.iqlabs.dev/media/${SAMPLE_SIG}`,
    );
    assert.equal(
      resolveBlockchanImageUrl(`https://gateway.solanainternet.com/img/${SAMPLE_SIG}`, gwBase),
      `https://gateway.solanainternet.com/img/${SAMPLE_SIG}`,
    );
    assert.equal(
      resolveBlockchanImageUrl(`https://gateway.solanainternet.com/media/${SAMPLE_SIG}`, gwBase),
      `https://gateway.solanainternet.com/media/${SAMPLE_SIG}`,
    );

    // Custom host in configured IQ_GATEWAY_URLS pool is accepted for /img/ and /media/
    const prevList = process.env.IQ_GATEWAY_URLS;
    try {
      process.env.IQ_GATEWAY_URLS = "https://gw-custom.example.org,https://gateway.iqlabs.dev";
      assert.equal(
        resolveBlockchanImageUrl(`https://gw-custom.example.org/img/${SAMPLE_SIG}`, gwBase),
        `https://gw-custom.example.org/img/${SAMPLE_SIG}`,
      );
      assert.equal(
        resolveBlockchanImageUrl(`https://gw-custom.example.org/media/${SAMPLE_SIG}`, gwBase),
        `https://gw-custom.example.org/media/${SAMPLE_SIG}`,
      );
    } finally {
      if (prevList === undefined) delete process.env.IQ_GATEWAY_URLS;
      else process.env.IQ_GATEWAY_URLS = prevList;
    }

    // HTML viewer hosts and unsafe inputs remain strictly rejected
    for (const rejected of [
      "https://ibb.co/kVbTs97y",
      "https://www.ibb.co/kVbTs97y",
      "https://prompthero.com/prompt/b1da1ca9294",
      "https://www.prompthero.com/prompt/b1da1ca9294",
      `https://gateway.solanainternet.com/img/`,
      `https://gateway.iqlabs.dev/posts/123`,
      `https://unlisted.example.invalid/img/${SAMPLE_SIG}`,
      "http://gateway.solanainternet.com/img/insecure.png",
      "javascript:alert(1)",
    ]) {
      assert.equal(
        resolveBlockchanImageUrl(rejected, gwBase),
        undefined,
        `Expected ${rejected} to be rejected`,
      );
    }
  });
});
