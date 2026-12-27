import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import type { WatchVideo } from "../shared/types.js";
import { formatBytesCompact } from "./billing.js";
import { stripDashes } from "./storage.js";

/**
 * Live Media Watch & Streaming Service:
 * - Hydrates real on-chain media from configurable IQ_GATEWAY_URL (default https://gateway.iqlabs.dev)
 *   using configurable IQ_SOLTUBE_TABLE_ID and IQ_BLOCKCHAN_TABLE_ID table IDs.
 * - Serves GET /api/watch/stream/:id (HTTP 200 & 206 Range) via optional local FOREVER_VIDEO_DIR
 *   file cache (<id>.mp4) or direct gateway Range proxy fallback.
 * - Zero hardcoded mock videos or fake fallback catalogs.
 */

const DEFAULT_GATEWAY_URL = "https://gateway.iqlabs.dev";
const DEFAULT_GLOBAL_FEED_TABLE_ID = "3p1BeC2h2YeR51n4yGp4shv21P6QQ6q6phev2JDN54gA";
const DEFAULT_SOLTUBE_TABLE_ID = "DUBycn9gVgKcptCKSWmVAUjBRuaVW9T5h8ja6ZsAouXz";
const DEFAULT_BLOCKCHAN_TABLE_ID = "H1jcnTCaMhN6fsT81QyvpBLiNfXeeGn8j2LGTNHsd3f4";

export const BLOCKCHAN_BOARDS: readonly { label: string; tableId: string }[] = [
  { label: "/iq/", tableId: "JAiqEaJ9Af5hB7QCgBLkr5LkuYwxJubiEdccYJcNSAYp" },
  { label: "/g/", tableId: "AiUC7hqdjGt4UJDwz7BYnrrPM2xgpEGr5b9sNngLSVsk" },
  { label: "/biz/", tableId: "FFdPdkah2G3irzrdQGhmL6up2naffGhZLdHoujPEiobL" },
  { label: "/a/", tableId: "AT8jAPwuQQqThvsxyqw7HRuCPR2LDY62rth6LNNsWdtm" },
  { label: "/po/", tableId: "FbDqMFc4w4ggRL5oqNBQbZWX8Hi72kxWHhpRJQQfuN3f" },
  { label: "/tranches/", tableId: "5KHWatsUBJDDvQ6ANCyGsEbEB3L4TtyKfg6oZUEpoyQ4" },
];

export function getGatewayBaseUrl(): string {
  const configured = process.env.IQ_GATEWAY_URL;
  if (configured && configured.trim().length > 0) {
    return configured.trim().replace(/\/+$/, "");
  }
  return DEFAULT_GATEWAY_URL;
}

export function getGlobalFeedTableId(): string {
  const configured = process.env.IQ_GLOBAL_FEED_TABLE_ID;
  return configured && configured.trim().length > 0
    ? configured.trim()
    : DEFAULT_GLOBAL_FEED_TABLE_ID;
}

export function getSolTubeTableId(): string {
  const configured = process.env.IQ_SOLTUBE_TABLE_ID;
  return configured && configured.trim().length > 0 ? configured.trim() : DEFAULT_SOLTUBE_TABLE_ID;
}

export function getBlockchanTableId(): string {
  const configured = process.env.IQ_BLOCKCHAN_TABLE_ID;
  return configured && configured.trim().length > 0 ? configured.trim() : DEFAULT_BLOCKCHAN_TABLE_ID;
}

export const CACHE_TTL_MS = 5 * 60 * 1000;
export const OFFLINE_CACHE_TTL_MS = 15 * 1000;
export const GATEWAY_FETCH_TIMEOUT_MS = 12_000;
const SAFE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{3,128}$/;
const SAFE_IMAGE_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{32,128}$/;

export async function fetchGatewayTableRows(
  gatewayBase: string,
  tableId: string,
  limit: number,
): Promise<Record<string, unknown>[] | null> {
  const url = `${gatewayBase}/table/${encodeURIComponent(tableId)}/rows?limit=${limit}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(GATEWAY_FETCH_TIMEOUT_MS) });
    if (!res.ok) return null;
    const data = (await res.json()) as { rows?: unknown } | null;
    return Array.isArray(data?.rows) ? (data.rows as Record<string, unknown>[]) : [];
  } catch {
    return null;
  }
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function formatDuration(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return "HD";
  const mins = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${mins}:${rem.toString().padStart(2, "0")}`;
}

function parseArtistAndTitle(rawTitle: string): { artist: string; title: string } {
  const clean = stripDashes(rawTitle).replace(/\s+/g, " ").replace(/\.mp4$/i, "").trim();
  const dashIdx = clean.indexOf(" - ");
  if (dashIdx > 0 && dashIdx < 40) {
    return {
      artist: clean.slice(0, dashIdx).trim(),
      title: clean.slice(dashIdx + 3).trim(),
    };
  }
  const colonIdx = clean.indexOf(": ");
  if (colonIdx > 0 && colonIdx < 24) {
    return {
      artist: clean.slice(0, colonIdx).trim(),
      title: clean.slice(colonIdx + 2).trim(),
    };
  }
  const quoteMatch = clean.match(/^([^'"]+?)\s+['"]([^'"]+)['"](.*)$/);
  if (quoteMatch) {
    return {
      artist: quoteMatch[1].trim(),
      title: `${quoteMatch[2]}${quoteMatch[3]}`.trim(),
    };
  }
  return { artist: "On-Chain Media", title: clean };
}

function isLowQualityTestTitle(rawTitle: string): boolean {
  return /\b(shit|fixtheaudio|testupload|asdf)\b/i.test(rawTitle) || /shit$/i.test(rawTitle);
}

export function hueFromSig(sig: string): number {
  let acc = 0;
  for (let i = 0; i < sig.length; i += 1) {
    acc = (acc * 31 + sig.charCodeAt(i)) % 360;
  }
  return acc;
}

export function getWatchVideoFeedPostId(videoId: string): string {
  return `feed_live_${videoId.slice(0, 16)}`;
}

export function getWatchVideoAuthorHandle(video: Pick<WatchVideo, "signerAddress">): string {
  return video.signerAddress ? `@${video.signerAddress.slice(0, 8).toLowerCase()}` : "@onchain";
}

function parseByteRange(
  rangeHeader: string,
  fileSize: number,
): { ok: true; start: number; end: number } | { ok: false } {
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) {
    return { ok: false };
  }
  const firstSpec = trimmed.slice(6).split(",")[0]?.trim() || "";
  const dashIdx = firstSpec.indexOf("-");
  if (dashIdx === -1) return { ok: false };

  const startStr = firstSpec.slice(0, dashIdx).trim();
  const endStr = firstSpec.slice(dashIdx + 1).trim();
  if (startStr === "" && endStr === "") return { ok: false };

  let start: number;
  let end: number;

  if (startStr === "") {
    const suffixLen = Number(endStr);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return { ok: false };
    start = Math.max(0, fileSize - suffixLen);
    end = fileSize - 1;
  } else {
    start = Number(startStr);
    if (!Number.isInteger(start) || start < 0) return { ok: false };
    if (endStr === "") {
      end = fileSize - 1;
    } else {
      end = Number(endStr);
      if (!Number.isInteger(end) || end < start) return { ok: false };
      end = Math.min(end, fileSize - 1);
    }
  }

  if (start >= fileSize || end >= fileSize || start > end) {
    return { ok: false };
  }
  return { ok: true, start, end };
}

export class WatchService {
  private readonly explicitVideoDir?: string | null;
  private cachedVideos: WatchVideo[] | null = null;
  private cachedSource: "live-gateway" | "offline" = "offline";
  private cachedGatewayBase = "";
  private lastFetchedAt = 0;
  private gatewayReachable = false;
  private inFlightCatalog: {
    gatewayBase: string;
    promise: Promise<{
      videos: WatchVideo[];
      source: "live-gateway" | "offline";
      updatedAt: string;
    }>;
  } | null = null;

  constructor(options?: { videoDir?: string | null }) {
    this.explicitVideoDir = options?.videoDir;
  }

  public getVideoDir(): string {
    if (this.explicitVideoDir !== undefined) {
      return (this.explicitVideoDir || "").trim();
    }
    return (process.env.FOREVER_VIDEO_DIR || "").trim();
  }

  public isGatewayReachable(): boolean {
    return this.gatewayReachable;
  }

  private resolveSafeFile(baseDir: string, fileName: string): string | null {
    const resolvedBase = path.resolve(baseDir);
    const candidate = path.resolve(resolvedBase, fileName);
    if (!candidate.startsWith(resolvedBase + path.sep)) return null;
    try {
      return fs.statSync(candidate).isFile() ? candidate : null;
    } catch {
      return null;
    }
  }

  public resolveLocalVideoPath(id: string): string | null {
    if (!SAFE_VIDEO_ID_RE.test(id)) return null;
    const videoDir = this.getVideoDir();
    if (!videoDir) return null;
    return this.resolveSafeFile(videoDir, `${id}.mp4`);
  }

  public resolveLocalPosterPath(id: string): string | null {
    if (!SAFE_VIDEO_ID_RE.test(id)) return null;
    const videoDir = this.getVideoDir();
    if (!videoDir) return null;
    return this.resolveSafeFile(path.join(videoDir, "posters"), `${id}.webp`);
  }

  public async streamVideo(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rawId: string,
  ): Promise<void> {
    const id = rawId.trim();
    if (!SAFE_VIDEO_ID_RE.test(id)) {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Invalid video id" }));
      return;
    }

    const method = (req.method || "GET").toUpperCase();
    const localPath = this.resolveLocalVideoPath(id);
    if (localPath) {
      const fileSize = fs.statSync(localPath).size;
      const rangeHeader = req.headers.range;

      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Cache-Control", "public, max-age=3600");

      if (rangeHeader) {
        const parsed = parseByteRange(rangeHeader, fileSize);
        if (!parsed.ok) {
          res.statusCode = 416;
          res.setHeader("Content-Range", `bytes */${fileSize}`);
          res.end();
          return;
        }
        res.statusCode = 206;
        res.setHeader("Content-Range", `bytes ${parsed.start}-${parsed.end}/${fileSize}`);
        res.setHeader("Content-Length", String(parsed.end - parsed.start + 1));
        if (method === "HEAD") {
          res.end();
          return;
        }
        const stream = fs.createReadStream(localPath, { start: parsed.start, end: parsed.end });
        stream.on("error", () => {
          if (!res.headersSent) res.statusCode = 500;
          res.end();
        });
        stream.pipe(res);
        return;
      }

      res.statusCode = 200;
      res.setHeader("Content-Length", String(fileSize));
      if (method === "HEAD") {
        res.end();
        return;
      }
      const stream = fs.createReadStream(localPath);
      stream.on("error", () => {
        if (!res.headersSent) res.statusCode = 500;
        res.end();
      });
      stream.pipe(res);
      return;
    }

    const upstreamUrl = `${getGatewayBaseUrl()}/media/${encodeURIComponent(id)}`;
    const upstreamHeaders: Record<string, string> = {};
    if (typeof req.headers.range === "string" && req.headers.range.trim().length > 0) {
      upstreamHeaders.Range = req.headers.range;
    }

    try {
      const upstreamRes = await fetch(upstreamUrl, {
        method: method === "HEAD" ? "HEAD" : "GET",
        headers: upstreamHeaders,
        signal: AbortSignal.timeout(15_000),
      });

      if (!upstreamRes.ok && upstreamRes.status !== 206) {
        res.statusCode = upstreamRes.status === 404 ? 404 : 502;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "Video stream unavailable" }));
        return;
      }

      res.statusCode = upstreamRes.status;
      res.setHeader("Content-Type", upstreamRes.headers.get("content-type") || "video/mp4");
      res.setHeader("Accept-Ranges", upstreamRes.headers.get("accept-ranges") || "bytes");
      const contentLen = upstreamRes.headers.get("content-length");
      if (contentLen) res.setHeader("Content-Length", contentLen);
      const contentRange = upstreamRes.headers.get("content-range");
      if (contentRange) res.setHeader("Content-Range", contentRange);
      res.setHeader("Cache-Control", "public, max-age=3600");

      if (method === "HEAD" || !upstreamRes.body) {
        res.end();
        return;
      }

      const nodeStream = Readable.fromWeb(
        upstreamRes.body as unknown as import("node:stream/web").ReadableStream,
      );
      nodeStream.on("error", () => {
        if (!res.writableEnded) res.end();
      });
      nodeStream.pipe(res);
    } catch {
      res.statusCode = 502;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Upstream media gateway unreachable" }));
    }
  }

  public async servePoster(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rawId: string,
  ): Promise<void> {
    const id = rawId.trim();
    if (!SAFE_VIDEO_ID_RE.test(id)) {
      res.statusCode = 400;
      res.end("Invalid video id");
      return;
    }
    const method = (req.method || "GET").toUpperCase();

    const localPoster = this.resolveLocalPosterPath(id);
    if (localPoster) {
      const buf = fs.readFileSync(localPoster);
      res.statusCode = 200;
      res.setHeader("Content-Type", "image/webp");
      res.setHeader("Content-Length", String(buf.length));
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.end(method === "HEAD" ? undefined : buf);
      return;
    }

    const cachedVideo = (this.cachedVideos || []).find((v) => v.id === id);
    if (cachedVideo?.posterDataUrl) {
      const m = cachedVideo.posterDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (m) {
        const buf = Buffer.from(m[2], "base64");
        res.statusCode = 200;
        res.setHeader("Content-Type", m[1]);
        res.setHeader("Content-Length", String(buf.length));
        res.setHeader("Cache-Control", "public, max-age=86400");
        res.end(method === "HEAD" ? undefined : buf);
        return;
      }
    }

    if (!cachedVideo) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Poster not found" }));
      return;
    }

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
  <defs>
    <radialGradient id="g" cx="50%" cy="35%" r="70%">
      <stop offset="0%" stop-color="#1c1c20"/>
      <stop offset="100%" stop-color="#050506"/>
    </radialGradient>
  </defs>
  <rect width="640" height="360" fill="url(#g)"/>
  <rect x="20" y="20" width="600" height="320" rx="18" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>
  <text x="42" y="64" fill="rgba(255,255,255,0.45)" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="13" font-weight="600" letter-spacing="1.4">${escapeXml(cachedVideo.resolution)}</text>
  <text x="42" y="274" fill="rgba(255,255,255,0.62)" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="18" font-weight="500">${escapeXml(cachedVideo.artist)}</text>
  <text x="42" y="308" fill="#f5f5f7" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="26" font-weight="700">${escapeXml(cachedVideo.title)}</text>
</svg>`;
    const buf = Buffer.from(svg, "utf8");
    res.statusCode = 200;
    res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.end(method === "HEAD" ? undefined : buf);
  }

  public async serveImage(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rawSig: string,
  ): Promise<void> {
    const sig = rawSig.trim().replace(/\.(png|webp|jpe?g|gif)$/i, "");
    if (!SAFE_IMAGE_SIG_RE.test(sig)) {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Invalid image signature" }));
      return;
    }

    const method = (req.method || "GET").toUpperCase();
    const upstreamUrl = `${getGatewayBaseUrl()}/img/${encodeURIComponent(sig)}.png`;

    try {
      const upstreamRes = await fetch(upstreamUrl, {
        method: method === "HEAD" ? "HEAD" : "GET",
        signal: AbortSignal.timeout(GATEWAY_FETCH_TIMEOUT_MS),
      });

      if (!upstreamRes.ok) {
        res.statusCode = upstreamRes.status === 404 || upstreamRes.status === 400 ? 404 : 502;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "Image unavailable" }));
        return;
      }

      const contentType = upstreamRes.headers.get("content-type") || "";
      if (!contentType.toLowerCase().startsWith("image/")) {
        res.statusCode = 502;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "Upstream response is not an image" }));
        return;
      }

      res.statusCode = 200;
      res.setHeader("Content-Type", contentType);
      const contentLen = upstreamRes.headers.get("content-length");
      if (contentLen) res.setHeader("Content-Length", contentLen);
      res.setHeader("Cache-Control", "public, max-age=86400, immutable");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");

      if (method === "HEAD" || !upstreamRes.body) {
        res.end();
        return;
      }

      const nodeStream = Readable.fromWeb(
        upstreamRes.body as unknown as import("node:stream/web").ReadableStream,
      );
      nodeStream.on("error", () => {
        if (!res.writableEnded) res.end();
      });
      nodeStream.pipe(res);
    } catch {
      res.statusCode = 502;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Upstream media gateway unreachable" }));
    }
  }

  public async getWatchCatalog(forceRefresh = false): Promise<{
    videos: WatchVideo[];
    source: "live-gateway" | "offline";
    updatedAt: string;
  }> {
    const now = Date.now();
    const gatewayBase = getGatewayBaseUrl();
    const ttlMs = this.cachedSource === "offline" ? OFFLINE_CACHE_TTL_MS : CACHE_TTL_MS;
    if (
      !forceRefresh &&
      this.cachedVideos &&
      this.cachedGatewayBase === gatewayBase &&
      now - this.lastFetchedAt < ttlMs
    ) {
      return {
        videos: this.cachedVideos,
        source: this.cachedSource,
        updatedAt: new Date(this.lastFetchedAt).toISOString(),
      };
    }

    if (!forceRefresh && this.inFlightCatalog && this.inFlightCatalog.gatewayBase === gatewayBase) {
      return this.inFlightCatalog.promise;
    }

    const run = this.fetchWatchCatalogFromGateway(gatewayBase, now);
    this.inFlightCatalog = { gatewayBase, promise: run };
    run.finally(() => {
      if (this.inFlightCatalog?.promise === run) {
        this.inFlightCatalog = null;
      }
    });
    return run;
  }

  private async fetchWatchCatalogFromGateway(
    gatewayBase: string,
    now: number,
  ): Promise<{
    videos: WatchVideo[];
    source: "live-gateway" | "offline";
    updatedAt: string;
  }> {

    try {
      const mediaBase = `${gatewayBase}/media`;
      const [soltubeRowsRaw, blockchanRowsRaw] = await Promise.all([
        fetchGatewayTableRows(gatewayBase, getSolTubeTableId(), 50),
        fetchGatewayTableRows(gatewayBase, getBlockchanTableId(), 100),
      ]);

      const bySig = new Map<string, WatchVideo>();
      const seenTitleKeys = new Set<string>();
      const soltubeRows = soltubeRowsRaw ?? [];

      for (const row of soltubeRows) {
        const src = typeof row.src === "string" ? row.src : "";
        if (src.length < 32) continue;
        if (typeof row.size === "number" && row.size < 2_000_000) continue;
        const rawTitle = typeof row.title === "string" ? row.title : "Untitled Video";
        if (isLowQualityTestTitle(rawTitle)) continue;

        const { artist, title } = parseArtistAndTitle(rawTitle);
        const titleKey = `${artist.toLowerCase()}::${title.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
        if (seenTitleKeys.has(titleKey)) continue;
        seenTitleKeys.add(titleKey);

        const dur = typeof row.dur === "number" ? row.dur : null;
        const sizeBytes = typeof row.size === "number" ? row.size : 0;
        const resLabel = typeof row.res === "number" && row.res > 0 ? `${row.res}p` : "HD";
        const blockTime = typeof row.__blockTime === "number" && row.__blockTime > 0 ? row.__blockTime : null;
        const publishedAt = blockTime
          ? new Date(blockTime * 1000).toISOString()
          : new Date().toISOString();
        const signer =
          typeof row.__signer === "string"
            ? row.__signer
            : typeof row.who === "string"
              ? row.who
              : undefined;
        const txSig =
          typeof row.__txSignature === "string"
            ? row.__txSignature
            : typeof row.signature === "string"
              ? row.signature
              : undefined;

        bySig.set(src, {
          id: src,
          title,
          artist,
          category: /movie|film/i.test(title) ? "Film" : "Music Video",
          durationSec: dur,
          durationLabel: formatDuration(dur),
          resolution: resLabel,
          sizeBytes,
          sizeLabel: sizeBytes > 0 ? formatBytesCompact(sizeBytes) : "Stream",
          mime: "video/mp4",
          streamUrl: `${mediaBase}/${src}`,
          localStreamUrl: `/api/watch/stream/${src}`,
          posterUrl: `/api/watch/poster/${src}`,
          posterDataUrl:
            typeof row.poster === "string" && row.poster.startsWith("data:image/")
              ? row.poster
              : undefined,
          signerAddress: signer,
          accentHue: hueFromSig(src),
          savedForever: true,
          publishedAt,
          provenance: {
            sourceSig: src,
            soltubeTx: txSig,
          },
        });
      }

      const blockchanRows = blockchanRowsRaw ?? [];

      for (const row of blockchanRows) {
        // Supports both gateway.iqlabs.dev (`data` + `signature`) and legacy (`body` + `__txSignature`)
        const encodedPayload =
          typeof row.data === "string"
            ? row.data
            : typeof row.body === "string"
              ? row.body
              : "";
        if (!encodedPayload) continue;

        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(Buffer.from(encodedPayload, "base64").toString("utf8")) as Record<
            string,
            unknown
          >;
        } catch {
          continue;
        }

        const mime = typeof parsed.mime === "string" ? parsed.mime : "";
        const category = typeof parsed.category === "string" ? parsed.category : "";
        if (category !== "video" && !mime.startsWith("video/")) continue;

        const sourceSig = typeof parsed.sourceSig === "string" ? parsed.sourceSig : "";
        if (sourceSig.length < 32) continue;

        const txSig =
          typeof row.signature === "string"
            ? row.signature
            : typeof row.__txSignature === "string"
              ? row.__txSignature
              : undefined;
        const signer = typeof row.__signer === "string" ? row.__signer : undefined;

        const existing = bySig.get(sourceSig);
        if (existing) {
          existing.provenance.magnetTx = existing.provenance.magnetTx || txSig;
          if (!existing.signerAddress && signer) existing.signerAddress = signer;
          if (!existing.sizeBytes && typeof parsed.bytes === "number") {
            existing.sizeBytes = parsed.bytes;
            existing.sizeLabel = formatBytesCompact(parsed.bytes);
          }
          continue;
        }

        const rawName = typeof parsed.name === "string" ? parsed.name : "Saved Video";
        if (isLowQualityTestTitle(rawName)) continue;
        const { artist, title } = parseArtistAndTitle(rawName);
        const titleKey = `${artist.toLowerCase()}::${title.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
        if (seenTitleKeys.has(titleKey)) continue;
        seenTitleKeys.add(titleKey);

        const bytes = typeof parsed.bytes === "number" ? parsed.bytes : 0;
        const isFilm = /movie|film/i.test(rawName);
        const blockTime = typeof row.__blockTime === "number" && row.__blockTime > 0 ? row.__blockTime : null;
        const publishedAt = blockTime
          ? new Date(blockTime * 1000).toISOString()
          : new Date().toISOString();

        bySig.set(sourceSig, {
          id: sourceSig,
          title,
          artist,
          category: isFilm ? "Film" : "Music Video",
          durationSec: null,
          durationLabel: "HD",
          resolution: /1080p/i.test(String(parsed.summary || "")) ? "1080p" : "HD",
          sizeBytes: bytes,
          sizeLabel: bytes > 0 ? formatBytesCompact(bytes) : "Stream",
          mime: mime || "video/mp4",
          streamUrl: `${mediaBase}/${sourceSig}`,
          localStreamUrl: `/api/watch/stream/${sourceSig}`,
          posterUrl: `/api/watch/poster/${sourceSig}`,
          signerAddress: signer,
          accentHue: hueFromSig(sourceSig),
          savedForever: true,
          publishedAt,
          provenance: {
            sourceSig,
            soltubeTx: typeof parsed.soltube === "string" ? parsed.soltube : undefined,
            magnetTx: txSig,
          },
        });
      }

      if (soltubeRowsRaw !== null || blockchanRowsRaw !== null) {
        const list = Array.from(bySig.values());
        this.cachedVideos = list;
        this.cachedSource = "live-gateway";
        this.cachedGatewayBase = gatewayBase;
        this.lastFetchedAt = now;
        this.gatewayReachable = true;
        return {
          videos: list,
          source: "live-gateway",
          updatedAt: new Date(now).toISOString(),
        };
      }
    } catch {
      // Fall through cleanly to offline empty state
    }

    this.cachedVideos = [];
    this.cachedSource = "offline";
    this.cachedGatewayBase = gatewayBase;
    this.lastFetchedAt = now;
    this.gatewayReachable = false;
    return {
      videos: [],
      source: "offline",
      updatedAt: new Date(now).toISOString(),
    };
  }
}
