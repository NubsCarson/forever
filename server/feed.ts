import crypto from "node:crypto";
import path from "node:path";
import {
  DEFAULT_IQ_GATEWAYS,
  fetchTableRowsWithFailover,
  isAllowedGatewayHost,
  normalizeGatewayUrl,
} from "../shared/iq-gateway.js";
import type {
  BillingUsageResponse,
  FeedComment,
  FeedMediaKind,
  FeedPost,
  FeedTag,
  RelayerReceipt,
  WatchVideo,
} from "../shared/types.js";
import type { UserRecord } from "./auth.js";
import { normalizeHandle } from "./auth.js";
import { isValidSolanaPubkey } from "./base58.js";
import { BillingEngine } from "./billing.js";
import type { ModerationService } from "./moderation.js";
import { GaslessSponsorRelayer } from "./relayer.js";
import { readJsonFile, sha256Hex, stripDashes, writeJsonFileAtomic } from "./storage.js";
import {
  BLOCKCHAN_BOARDS,
  CACHE_TTL_MS,
  GATEWAY_FETCH_TIMEOUT_MS,
  OFFLINE_CACHE_TTL_MS,
  WatchService,
  getGatewayPool,
  getGlobalFeedTableId,
  getWatchVideoAuthorHandle,
  getWatchVideoFeedPostId,
  hueFromSig,
} from "./watch.js";

/**
 * Live Feed Service (/api/feed & /api/feed/:postId/comments):
 * - Aggregates real live on-chain IQ feeds from the IQ Gateway failover pool in parallel
 *   (IQ Global Feed + all 6 BlockChan boards + SolTube/media catalog) alongside
 *   real posts published by authenticated users (zero seeded personas or fake posts).
 * - Persists user posts, comments, and likes cleanly to data/feed.json.
 * - Enforces server-side redaction on subscribers-only posts for non-subscribers.
 */

const VALID_TAGS: FeedTag[] = ["Community", "Music", "Video", "Photo", "Note"];
const DEFAULT_SUBSCRIPTION_PRICE_CENTS = 499;
const MAX_LIVE_ONCHAIN_POSTS = 120;
const BASE58_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,128}$/;
const DIRECT_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|avif|svg)$/i;
const IQ_GATEWAY_MEDIA_PATH_RE = /^\/(img|media)\/[^/]+/i;
const HTML_VIEWER_HOSTS = new Set(["ibb.co", "www.ibb.co", "prompthero.com", "www.prompthero.com"]);
const EXTENSIONLESS_IMAGE_HOSTS = new Set([
  "arweave.net",
  "gateway.irys.xyz",
  "irys.xyz",
  "i.imgur.com",
  "i.ibb.co",
  "pbs.twimg.com",
]);

function isValidBase58Signature(value: string): boolean {
  return BASE58_SIG_RE.test(value.trim());
}

export function resolveBlockchanImageUrl(
  rawImg: unknown,
  gatewayBase: string,
  gatewayPool?: readonly string[],
): string | undefined {
  if (typeof rawImg !== "string") return undefined;
  const trimmed = rawImg.trim();
  if (!trimmed) return undefined;
  const normalizedBase =
    normalizeGatewayUrl(gatewayBase) || gatewayBase.trim().replace(/\/+$/, "");
  if (isValidBase58Signature(trimmed)) {
    return `${normalizedBase}/img/${encodeURIComponent(trimmed)}.png`;
  }
  if (!trimmed.startsWith("https://")) return undefined;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.hostname.length === 0) {
      return undefined;
    }
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname;
    if (HTML_VIEWER_HOSTS.has(host)) {
      return undefined;
    }

    const allowedPool = [
      ...(gatewayPool ?? getGatewayPool()),
      gatewayBase,
      ...DEFAULT_IQ_GATEWAYS,
    ];

    if (isAllowedGatewayHost(host, allowedPool) && IQ_GATEWAY_MEDIA_PATH_RE.test(pathname)) {
      return parsed.toString();
    }

    if (DIRECT_IMAGE_EXT_RE.test(pathname)) {
      return parsed.toString();
    }

    if ((EXTENSIONLESS_IMAGE_HOSTS.has(host) || host.endsWith(".arweave.net")) && pathname.length > 1) {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function toIsoTimestamp(primary: unknown, fallback?: unknown): string {
  for (const candidate of [primary, fallback]) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
      const ms = candidate > 1_000_000_000_000 ? candidate : candidate * 1000;
      const date = new Date(ms);
      if (!Number.isNaN(date.getTime())) {
        return date.toISOString();
      }
    }
  }
  return new Date().toISOString();
}

function shortHandleFromAddress(address: unknown, fallback: string): string {
  if (typeof address !== "string") return fallback;
  const clean = address.trim().replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  if (clean.length < 4) return fallback;
  return `@${clean.slice(0, 8)}`;
}

function shortDisplayFromAddress(address: unknown, fallback: string): string {
  if (typeof address !== "string") return fallback;
  const trimmed = address.trim();
  if (trimmed.length < 8) return fallback;
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

function extractDataUriFilename(raw: string): string | null {
  const match = raw.match(/^data:[^;,]+;[^,]*\bname=([^;,]+)/i);
  if (!match?.[1]) return null;
  let decoded = match[1];
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Keep raw filename if not URI-encoded
  }
  const clean = stripDashes(decoded).slice(0, 120);
  return clean.length > 0 ? clean : null;
}

function hasDataUriBlob(text: string): boolean {
  return /^\s*data:[^,]+;base64,/i.test(text) || (text.includes(";base64,") && text.length > 512);
}

function inferMediaKind(post: FeedPost): FeedMediaKind {
  if (post.mediaKind) return post.mediaKind;
  if (post.videoUrl) return "video";
  if (post.imageUrl || post.mediaUrl) return "photo";
  if (post.tag === "Note") return "note";
  return "text";
}

function isMediaPost(post: FeedPost): boolean {
  if (post.lockedForViewer) return false;
  const kind = inferMediaKind(post);
  return (
    kind === "video" ||
    kind === "photo" ||
    Boolean(post.videoUrl || post.imageUrl || post.mediaUrl)
  );
}

function parseGlobalFeedRow(row: Record<string, unknown>, gatewayBase: string): FeedPost | null {
  const txSig =
    typeof row.__txSignature === "string"
      ? row.__txSignature.trim()
      : typeof row.signature === "string"
        ? row.signature.trim()
        : "";
  if (txSig.length < 32) return null;

  const who =
    typeof row.who === "string" && row.who.trim().length > 0
      ? row.who.trim()
      : typeof row.__signer === "string"
        ? row.__signer.trim()
        : "";
  const authorHandle = shortHandleFromAddress(who, "@onchain");
  const authorName = shortDisplayFromAddress(who, "On-Chain User");
  const createdAt = toIsoTimestamp(row.__blockTime, row.time);
  const avatarHue = hueFromSig(who || txSig);
  const kind = typeof row.kind === "string" ? row.kind.trim().toLowerCase() : "";
  const rawBody = typeof row.body === "string" ? row.body : "";
  const id = `feed_iq_${sha256Hex(txSig).slice(0, 16)}`;

  const explicitCaption =
    typeof row.caption === "string" && row.caption.trim()
      ? stripDashes(row.caption).slice(0, 500)
      : typeof row.title === "string" && row.title.trim()
        ? stripDashes(row.title).slice(0, 500)
        : typeof row.name === "string" && row.name.trim()
          ? stripDashes(row.name).slice(0, 500)
          : "";

  const basePost = {
    id,
    authorHandle,
    authorName,
    avatarHue,
    sourceLabel: "IQ Feed",
    savedForever: true as const,
    createdAt,
    likesCount: 0,
    commentsCount: 0,
    provenance: {
      source: "live-gateway" as const,
      txSignature: txSig,
    },
  };

  if (kind === "image") {
    const imageUrl = `${gatewayBase}/img/${encodeURIComponent(txSig)}.png`;
    let caption = explicitCaption;
    if (!caption) {
      if (rawBody.startsWith("data:")) {
        caption = extractDataUriFilename(rawBody) || "";
      } else if (!hasDataUriBlob(rawBody) && rawBody.trim().length > 0) {
        caption = stripDashes(rawBody).slice(0, 2000);
      }
    }
    return {
      ...basePost,
      body: caption,
      mediaKind: "photo",
      imageUrl,
      mediaUrl: imageUrl,
      mediaMime: "image/png",
      tag: "Photo",
    };
  }

  if (kind === "text" || kind === "note") {
    if (hasDataUriBlob(rawBody)) return null;
    const body = stripDashes(rawBody).slice(0, 4000);
    if (!body) return null;
    return {
      ...basePost,
      body,
      mediaKind: kind === "note" ? "note" : "text",
      tag: kind === "note" ? "Note" : "Community",
    };
  }

  if (kind === "audio" || kind === "file") {
    const fallbackLabel = kind === "audio" ? "On-chain audio clip" : "On-chain file archive";
    let body = explicitCaption;
    if (!body) {
      if (rawBody.startsWith("data:")) {
        body = extractDataUriFilename(rawBody) || fallbackLabel;
      } else if (!hasDataUriBlob(rawBody) && rawBody.trim().length > 0) {
        body = stripDashes(rawBody).slice(0, 500);
      } else {
        body = fallbackLabel;
      }
    }
    return {
      ...basePost,
      body,
      mediaKind: kind,
      tag: kind === "audio" ? "Music" : "Note",
    };
  }

  if (kind === "token") {
    if (!rawBody || hasDataUriBlob(rawBody)) return null;
    try {
      const parsed = JSON.parse(rawBody) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      const name = typeof parsed.name === "string" ? stripDashes(parsed.name).slice(0, 80) : "";
      const symbol =
        typeof parsed.symbol === "string" ? stripDashes(parsed.symbol).slice(0, 32) : "";
      const srcSig = typeof parsed.src === "string" ? parsed.src.trim() : "";
      const imageUrl = isValidBase58Signature(srcSig)
        ? `${gatewayBase}/img/${encodeURIComponent(srcSig)}.png`
        : undefined;
      if (!imageUrl && !name && !symbol) return null;
      const subject = name || symbol || undefined;
      const body =
        symbol && name && symbol.toLowerCase() !== name.toLowerCase() ? `$${symbol}` : "";
      return {
        ...basePost,
        ...(subject ? { subject } : {}),
        body,
        mediaKind: imageUrl ? "photo" : "text",
        ...(imageUrl ? { imageUrl, mediaUrl: imageUrl, mediaMime: "image/png" } : {}),
        tag: imageUrl ? "Photo" : "Community",
      };
    } catch {
      return null;
    }
  }

  return null;
}

function parseBlockchanRow(
  row: Record<string, unknown>,
  boardLabel: string,
  gatewayBase: string,
): FeedPost | null {
  const txSig =
    typeof row.__txSignature === "string"
      ? row.__txSignature.trim()
      : typeof row.signature === "string"
        ? row.signature.trim()
        : "";
  if (txSig.length < 32) return null;

  const subject = typeof row.sub === "string" ? stripDashes(row.sub).slice(0, 160) : "";
  const body =
    typeof row.com === "string" && !hasDataUriBlob(row.com)
      ? stripDashes(row.com).slice(0, 4000)
      : "";
  const imageUrl = resolveBlockchanImageUrl(row.img, gatewayBase);
  if (!subject && !body && !imageUrl) return null;

  const rawName = typeof row.name === "string" ? stripDashes(row.name).slice(0, 48) : "";
  const authorName = rawName.length > 0 ? rawName : "Anonymous";
  const signer = typeof row.__signer === "string" ? row.__signer.trim() : "";
  const authorHandle = shortHandleFromAddress(signer, "@anonymous");
  const createdAt = toIsoTimestamp(row.time, row.__blockTime);
  const mediaKind: FeedMediaKind = imageUrl ? "photo" : "text";

  return {
    id: `feed_bc_${sha256Hex(txSig).slice(0, 16)}`,
    authorHandle,
    authorName,
    avatarHue: hueFromSig(signer || txSig),
    ...(subject ? { subject } : {}),
    body,
    mediaKind,
    ...(imageUrl ? { imageUrl, mediaUrl: imageUrl } : {}),
    sourceLabel: boardLabel,
    tag: imageUrl ? "Photo" : "Community",
    savedForever: true,
    createdAt,
    likesCount: 0,
    commentsCount: 0,
    provenance: {
      source: "live-gateway",
      txSignature: txSig,
    },
  };
}

export class FeedService {
  private readonly dataFilePath: string | null;
  private localPosts: FeedPost[] = [];
  private readonly commentsByPostId = new Map<string, FeedComment[]>();
  private readonly likesByPostId = new Map<string, Set<string>>();
  private readonly subscriberLikesByPostId = new Map<string, Set<string>>();
  private readonly displayOverrides = new Map<
    string,
    { displayName: string; avatarHue: number; avatarUrl?: string }
  >();
  private subscriptionAccess:
    | ((viewerHandle: string | null, creatorHandle: string) => {
        subscribed: boolean;
        priceCents: number;
      })
    | null = null;
  private readonly watchService: WatchService;
  private readonly billing: BillingEngine;
  private readonly relayer: GaslessSponsorRelayer;
  private readonly moderation?: ModerationService;
  private cachedSocialPosts: FeedPost[] | null = null;
  private cachedSocialSource: "live-gateway" | "offline" = "offline";
  private cachedSocialGatewayBase = "";
  private lastSocialFetchedAt = 0;
  private gatewayReachable = false;
  private lastLiveOnChainPosts: FeedPost[] = [];
  private readonly onChainWalletByHandle = new Map<string, string>();
  private inFlightSocialFetch: {
    gatewayBase: string;
    promise: Promise<{
      posts: FeedPost[];
      source: "live-gateway" | "offline";
      updatedAt: string;
    }>;
  } | null = null;

  constructor(
    watchService: WatchService,
    billing: BillingEngine,
    relayer: GaslessSponsorRelayer,
    dataDir?: string,
    moderation?: ModerationService,
  ) {
    this.watchService = watchService;
    this.billing = billing;
    this.relayer = relayer;
    this.moderation = moderation;
    this.dataFilePath = dataDir ? path.join(dataDir, "feed.json") : null;
    this.loadFromDisk();
  }

  public setSubscriptionAccess(
    resolver: (viewerHandle: string | null, creatorHandle: string) => {
      subscribed: boolean;
      priceCents: number;
    },
  ): void {
    this.subscriptionAccess = resolver;
  }

  private loadFromDisk(): void {
    const parsed = readJsonFile<{
      localPosts?: FeedPost[];
      commentsByPostId?: Record<string, FeedComment[]>;
      likesByPostId?: Record<string, string[]>;
      subscriberLikesByPostId?: Record<string, string[]>;
    }>(this.dataFilePath);
    if (!parsed) return;

    if (Array.isArray(parsed.localPosts)) {
      this.localPosts = parsed.localPosts.map((p) => {
        const clean = { ...p } as FeedPost & Record<string, unknown>;
        delete clean.boostsCount;
        delete clean.boostedCents;
        return {
          ...clean,
          likesCount: typeof p.likesCount === "number" ? Math.max(0, p.likesCount) : 0,
          commentsCount: typeof p.commentsCount === "number" ? Math.max(0, p.commentsCount) : 0,
          ...(p.subscribersOnly ? { subscribersOnly: true } : {}),
        };
      });
    }
    if (parsed.commentsByPostId && typeof parsed.commentsByPostId === "object") {
      for (const [postId, list] of Object.entries(parsed.commentsByPostId)) {
        if (Array.isArray(list)) this.commentsByPostId.set(postId, list);
      }
    }
    if (parsed.likesByPostId && typeof parsed.likesByPostId === "object") {
      for (const [postId, actors] of Object.entries(parsed.likesByPostId)) {
        if (Array.isArray(actors)) {
          this.likesByPostId.set(postId, new Set(actors.filter((a) => typeof a === "string")));
        }
      }
    }
    if (parsed.subscriberLikesByPostId && typeof parsed.subscriberLikesByPostId === "object") {
      for (const [postId, actors] of Object.entries(parsed.subscriberLikesByPostId)) {
        if (Array.isArray(actors)) {
          this.subscriberLikesByPostId.set(
            postId,
            new Set(actors.filter((a) => typeof a === "string")),
          );
        }
      }
    }
  }

  private persistToDisk(): void {
    writeJsonFileAtomic(this.dataFilePath, {
      localPosts: this.localPosts,
      commentsByPostId: Object.fromEntries(this.commentsByPostId.entries()),
      likesByPostId: Object.fromEntries(
        Array.from(this.likesByPostId.entries()).map(([k, set]) => [k, Array.from(set)]),
      ),
      subscriberLikesByPostId: Object.fromEntries(
        Array.from(this.subscriberLikesByPostId.entries()).map(([k, set]) => [k, Array.from(set)]),
      ),
    });
  }

  public isGatewayReachable(): boolean {
    return this.gatewayReachable;
  }

  public getOnChainAuthorWallet(handleRaw: string): string | null {
    const normalized = normalizeHandle(handleRaw);
    if (!normalized) return null;
    return this.onChainWalletByHandle.get(normalized.toLowerCase()) || null;
  }

  public getCachedPostsForAuthor(handleRaw: string): FeedPost[] {
    const normalized = normalizeHandle(handleRaw);
    if (!normalized) return [];
    const targetLower = normalized.toLowerCase();
    return this.lastLiveOnChainPosts.filter((p) => p.authorHandle.toLowerCase() === targetLower);
  }

  private recordOnChainWallet(handle: string, rawAddress: unknown): void {
    if (typeof rawAddress !== "string") return;
    const addr = rawAddress.trim();
    if (isValidSolanaPubkey(addr)) {
      this.onChainWalletByHandle.set(handle.toLowerCase(), addr);
    }
  }

  private async fetchOnChainSocialPosts(forceRefresh = false): Promise<{
    posts: FeedPost[];
    source: "live-gateway" | "offline";
    updatedAt: string;
  }> {
    const now = Date.now();
    const gatewayPool = getGatewayPool();
    const gatewayPoolKey = gatewayPool.join(",");
    const ttlMs = this.cachedSocialSource === "offline" ? OFFLINE_CACHE_TTL_MS : CACHE_TTL_MS;
    if (
      !forceRefresh &&
      this.cachedSocialPosts &&
      this.cachedSocialGatewayBase === gatewayPoolKey &&
      now - this.lastSocialFetchedAt < ttlMs
    ) {
      return {
        posts: this.cachedSocialPosts,
        source: this.cachedSocialSource,
        updatedAt: new Date(this.lastSocialFetchedAt).toISOString(),
      };
    }

    if (
      !forceRefresh &&
      this.inFlightSocialFetch &&
      this.inFlightSocialFetch.gatewayBase === gatewayPoolKey
    ) {
      return this.inFlightSocialFetch.promise;
    }

    const run = (async () => {
      const [globalResult, ...boardResults] = await Promise.all([
        fetchTableRowsWithFailover(getGlobalFeedTableId(), 60, {
          gateways: gatewayPool,
          timeoutMs: GATEWAY_FETCH_TIMEOUT_MS,
        }),
        ...BLOCKCHAN_BOARDS.map((board) =>
          fetchTableRowsWithFailover(board.tableId, 25, {
            gateways: gatewayPool,
            timeoutMs: GATEWAY_FETCH_TIMEOUT_MS,
          }),
        ),
      ]);

      const anyReachable = globalResult !== null || boardResults.some((res) => res !== null);
      const posts: FeedPost[] = [];

      for (let i = 0; i < BLOCKCHAN_BOARDS.length; i += 1) {
        const board = BLOCKCHAN_BOARDS[i];
        const boardRes = boardResults[i];
        if (!boardRes) continue;
        for (const row of boardRes.rows) {
          const parsed = parseBlockchanRow(row, board.label, boardRes.gateway);
          if (parsed) {
            this.recordOnChainWallet(parsed.authorHandle, row.__signer);
            posts.push(parsed);
          }
        }
      }

      if (globalResult) {
        for (const row of globalResult.rows) {
          const parsed = parseGlobalFeedRow(row, globalResult.gateway);
          if (parsed) {
            const addr =
              typeof row.who === "string" && row.who.trim().length > 0 ? row.who : row.__signer;
            this.recordOnChainWallet(parsed.authorHandle, addr);
            posts.push(parsed);
          }
        }
      }

      this.cachedSocialPosts = posts;
      this.cachedSocialSource = anyReachable ? "live-gateway" : "offline";
      this.cachedSocialGatewayBase = gatewayPoolKey;
      this.lastSocialFetchedAt = now;
      this.gatewayReachable = anyReachable;

      return {
        posts,
        source: this.cachedSocialSource,
        updatedAt: new Date(now).toISOString(),
      };
    })();

    this.inFlightSocialFetch = { gatewayBase: gatewayPoolKey, promise: run };
    run.finally(() => {
      if (this.inFlightSocialFetch?.promise === run) {
        this.inFlightSocialFetch = null;
      }
    });
    return run;
  }

  private buildLiveVideoPost(video: WatchVideo): FeedPost {
    const postId = getWatchVideoFeedPostId(video.id);
    const signerShort = getWatchVideoAuthorHandle(video);
    this.recordOnChainWallet(signerShort, video.signerAddress);
    const authorName =
      video.artist && video.artist !== "On-Chain Media"
        ? video.artist
        : video.signerAddress
          ? `${video.signerAddress.slice(0, 4)}...${video.signerAddress.slice(-4)}`
          : "On-Chain Media";
    const body =
      video.artist && video.artist !== "On-Chain Media"
        ? `${video.artist} - ${video.title}`
        : video.title;
    const posterUrl = video.posterDataUrl || video.posterUrl || `/api/watch/poster/${video.id}`;
    const txSig = video.provenance.soltubeTx || video.provenance.magnetTx || video.id;

    return {
      id: postId,
      authorHandle: signerShort,
      authorName,
      avatarHue: video.accentHue,
      body,
      mediaKind: "video",
      sourceLabel: "SolTube",
      mediaUrl: posterUrl,
      mediaMime: "video/mp4",
      videoUrl: `/api/watch/stream/${video.id}`,
      videoPosterUrl: posterUrl,
      videoTitle: video.title,
      videoArtist: video.artist,
      videoDuration: video.durationLabel,
      videoResolution: video.resolution,
      tag: video.category === "Film" ? "Video" : "Music",
      savedForever: true,
      createdAt: video.publishedAt,
      likesCount: 0,
      commentsCount: 0,
      provenance: {
        source: "live-gateway",
        txSignature: txSig,
      },
    };
  }

  private getCommentsForPost(postId: string, viewer?: UserRecord | null): FeedComment[] {
    const persisted = this.commentsByPostId.get(postId) || [];
    const visible =
      viewer && this.moderation
        ? persisted.filter((c) => !this.moderation!.isBlockedBy(viewer.handle, c.authorHandle))
        : persisted;
    return visible.map((c) => {
      const ov = this.displayOverrides.get(c.authorHandle.toLowerCase());
      const resolvedAvatarUrl = ov ? ov.avatarUrl : c.avatarUrl || undefined;
      return {
        ...c,
        authorName: ov ? ov.displayName : c.authorName,
        avatarHue: ov ? ov.avatarHue : c.avatarHue,
        ...(resolvedAvatarUrl ? { avatarUrl: resolvedAvatarUrl } : { avatarUrl: undefined }),
      };
    });
  }

  public async getFeed(
    viewer?: UserRecord | null,
    options?: { filter?: "all" | "media"; limit?: number; forceRefresh?: boolean },
  ): Promise<{
    items: FeedPost[];
    liveCount: number;
    source: "live-gateway" | "offline";
    updatedAt: string;
  }> {
    const [watch, social] = await Promise.all([
      this.watchService.getWatchCatalog(options?.forceRefresh),
      this.fetchOnChainSocialPosts(options?.forceRefresh),
    ]);

    const seenTx = new Set<string>();
    const seenId = new Set<string>();
    for (const local of this.localPosts) {
      if (local.provenance.txSignature) seenTx.add(local.provenance.txSignature);
      seenId.add(local.id);
    }

    const dedupedOnChain: FeedPost[] = [];
    const onChainCandidates = [
      ...watch.videos.map((v) => this.buildLiveVideoPost(v)),
      ...social.posts,
    ];
    for (const candidate of onChainCandidates) {
      const tx = candidate.provenance.txSignature;
      if ((tx && seenTx.has(tx)) || seenId.has(candidate.id)) continue;
      if (tx) seenTx.add(tx);
      seenId.add(candidate.id);
      dedupedOnChain.push(candidate);
    }

    dedupedOnChain.sort(
      (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0),
    );
    const livePosts = dedupedOnChain.slice(0, MAX_LIVE_ONCHAIN_POSTS);
    this.lastLiveOnChainPosts = livePosts;

    const combined = [...this.localPosts, ...livePosts].filter((post) => {
      if (this.moderation?.isPostHidden(post.id)) return false;
      if (viewer && this.moderation?.isBlockedBy(viewer.handle, post.authorHandle)) return false;
      return true;
    });
    combined.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));

    let items = combined.map((post) => this.projectPostForViewer(post, viewer));

    if (options?.filter === "media") {
      items = items.filter(isMediaPost);
    }
    if (typeof options?.limit === "number" && options.limit > 0) {
      items = items.slice(0, options.limit);
    }

    const liveCount = items.filter((p) => p.provenance.source === "live-gateway").length;
    const source: "live-gateway" | "offline" =
      watch.source === "live-gateway" || social.source === "live-gateway"
        ? "live-gateway"
        : "offline";
    const updatedAt =
      Date.parse(social.updatedAt) >= Date.parse(watch.updatedAt)
        ? social.updatedAt
        : watch.updatedAt;

    return {
      items,
      liveCount,
      source,
      updatedAt,
    };
  }

  private projectPostForViewer(post: FeedPost, viewer?: UserRecord | null): FeedPost {
    const likesSet = this.likesByPostId.get(post.id);
    const likedByMe = viewer
      ? Boolean(likesSet?.has(viewer.userId) || likesSet?.has(viewer.handle.toLowerCase()))
      : false;
    const comments = this.getCommentsForPost(post.id, viewer);
    const ov = this.displayOverrides.get(post.authorHandle.toLowerCase());
    const resolvedAvatarUrl = ov ? ov.avatarUrl : post.avatarUrl || undefined;
    const authorName = ov ? ov.displayName : post.authorName;
    const avatarHue = ov ? ov.avatarHue : post.avatarHue;
    const isOwnPost = Boolean(
      viewer && post.authorHandle.toLowerCase() === viewer.handle.toLowerCase(),
    );

    if (post.subscribersOnly && !isOwnPost) {
      const access = this.subscriptionAccess?.(viewer?.handle ?? null, post.authorHandle) ?? {
        subscribed: false,
        priceCents: DEFAULT_SUBSCRIPTION_PRICE_CENTS,
      };
      if (!access.subscribed) {
        return {
          id: post.id,
          authorHandle: post.authorHandle,
          authorName,
          avatarHue,
          ...(resolvedAvatarUrl ? { avatarUrl: resolvedAvatarUrl } : {}),
          body: "",
          tag: post.tag,
          savedForever: true,
          createdAt: post.createdAt,
          likesCount: likesSet ? likesSet.size : 0,
          commentsCount: comments.length,
          likedByMe,
          isOwnPost: false,
          subscribersOnly: true,
          lockedForViewer: true,
          requiredSubscriptionPriceCents: access.priceCents,
          provenance: {
            source: post.provenance.source,
            txSignature: post.provenance.txSignature,
          },
        };
      }
    }

    return {
      ...post,
      mediaKind: inferMediaKind(post),
      authorName,
      avatarHue,
      ...(resolvedAvatarUrl ? { avatarUrl: resolvedAvatarUrl } : { avatarUrl: undefined }),
      likesCount: likesSet ? likesSet.size : 0,
      commentsCount: comments.length,
      likedByMe,
      isOwnPost,
      ...(post.subscribersOnly ? { subscribersOnly: true, lockedForViewer: false } : {}),
    };
  }

  public async getPostById(postId: string, viewer?: UserRecord | null): Promise<FeedPost | null> {
    const { items } = await this.getFeed(viewer);
    return items.find((p) => p.id === postId) || null;
  }

  public async getComments(
    postId: string,
    viewer?: UserRecord | null,
  ): Promise<
    | { ok: true; post: FeedPost; comments: FeedComment[]; total: number }
    | { ok: false; statusCode: number; error: string }
  > {
    const post = await this.getPostById(postId, viewer);
    if (!post) {
      return { ok: false, statusCode: 404, error: "Post not found" };
    }
    if (post.lockedForViewer) {
      return {
        ok: false,
        statusCode: 403,
        error: `Subscribe to ${post.authorHandle} to view this subscribers-only post and its replies.`,
      };
    }
    const comments = this.getCommentsForPost(postId, viewer);
    return { ok: true, post, comments, total: comments.length };
  }

  public async createComment(
    user: UserRecord,
    postId: string,
    input: { body: string },
  ): Promise<
    | {
        ok: true;
        comment: FeedComment;
        commentsCount: number;
        usage: BillingUsageResponse;
        receipt: RelayerReceipt;
      }
    | { ok: false; statusCode: number; error: string }
  > {
    const rawBody = typeof input.body === "string" ? input.body.trim() : "";
    if (rawBody.length === 0) {
      return { ok: false, statusCode: 400, error: "Write a reply before posting." };
    }
    if (rawBody.length > 1000) {
      return { ok: false, statusCode: 400, error: "Replies must be 1,000 characters or shorter." };
    }

    const targetPost = await this.getPostById(postId, user);
    if (!targetPost) {
      return { ok: false, statusCode: 404, error: "Post not found" };
    }
    if (targetPost.lockedForViewer) {
      return {
        ok: false,
        statusCode: 403,
        error: `Subscribe to ${targetPost.authorHandle} to reply to this subscribers-only post.`,
      };
    }

    const cleanBody = stripDashes(rawBody);
    const payloadBytes = Buffer.byteLength(cleanBody, "utf8");
    const contentSha256 = sha256Hex(`${postId}:${cleanBody}`);

    const quota = this.billing.checkQuotaForSave(user.userId, 1, 0);
    const sponsored = await this.relayer.sponsorCodeInAction({
      userId: user.userId,
      action: "feed.comment",
      payloadBytes,
      contentSha256,
      payloadText: cleanBody,
      feedRow: {
        kind: "text",
        body: cleanBody,
        authorHandle: user.handle,
      },
      inactiveSubscriptionReason:
        !quota.ok && quota.code === "no-active-subscription" ? quota.reason : null,
      quotaExceededReason:
        !quota.ok && quota.code === "plan-quota-exceeded" ? quota.reason : null,
    });

    if (!sponsored.ok) {
      return { ok: false, statusCode: sponsored.statusCode, error: sponsored.error };
    }

    const usage = this.billing.consumeSaveCredits(user.userId, 1, 0);

    const comment: FeedComment = {
      id: `cmt_${crypto.randomBytes(8).toString("hex")}`,
      postId,
      authorHandle: user.handle,
      authorName: user.displayName,
      avatarHue: user.avatarHue,
      ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
      body: cleanBody,
      createdAt: new Date().toISOString(),
      subscriberVerified: this.billing.isActiveSubscriber(user.userId),
      provenance: {
        source: sponsored.receipt.broadcasted ? "solana-mainnet" : "local-dry-run",
        txSignature: sponsored.receipt.txSignature,
        contentSha256,
        receiptId: sponsored.receipt.receiptId,
        auditEntryId: sponsored.receipt.auditEntry.id,
      },
    };

    const existing = this.commentsByPostId.get(postId) || [];
    existing.push(comment);
    this.commentsByPostId.set(postId, existing);
    this.persistToDisk();

    return {
      ok: true,
      comment,
      commentsCount: existing.length,
      usage,
      receipt: sponsored.receipt,
    };
  }

  public async createPost(
    user: UserRecord,
    input: {
      body: string;
      tag?: string;
      mediaUrl?: string;
      mediaDataUrl?: string;
      subscribersOnly?: boolean;
    },
  ): Promise<
    | { ok: true; post: FeedPost; usage: BillingUsageResponse; receipt: RelayerReceipt }
    | { ok: false; statusCode: number; error: string }
  > {
    const rawBody = typeof input.body === "string" ? input.body.trim() : "";
    const gatewayPrefixes = getGatewayPool().map((gw) => `${gw}/`);
    const mediaUrl =
      typeof input.mediaUrl === "string" &&
      (input.mediaUrl.startsWith("/api/vault/") ||
        input.mediaUrl.startsWith("/api/watch/image/") ||
        gatewayPrefixes.some((prefix) => input.mediaUrl!.startsWith(prefix)))
        ? input.mediaUrl
        : undefined;
    const mediaDataUrl =
      typeof input.mediaDataUrl === "string" &&
      /^data:image\/[a-z0-9.+-]+;base64,/i.test(input.mediaDataUrl.trim())
        ? input.mediaDataUrl.trim()
        : undefined;

    if (rawBody.length === 0 && !mediaUrl && !mediaDataUrl) {
      return { ok: false, statusCode: 400, error: "Write a short message before saving forever." };
    }
    if (rawBody.length > 2000) {
      return { ok: false, statusCode: 400, error: "Posts must be 2,000 characters or shorter." };
    }

    const cleanBody = stripDashes(rawBody);
    const hasMedia = Boolean(mediaUrl || mediaDataUrl);
    const tag: FeedTag = VALID_TAGS.includes(input.tag as FeedTag)
      ? (input.tag as FeedTag)
      : hasMedia
        ? "Photo"
        : "Community";
    const mediaKind: FeedMediaKind = hasMedia
      ? tag === "Video"
        ? "video"
        : "photo"
      : tag === "Note"
        ? "note"
        : "text";

    const resolvedMediaUrl = mediaUrl || mediaDataUrl;
    const hashInput = cleanBody || mediaDataUrl || mediaUrl || "";
    const payloadBytes = Buffer.byteLength(hashInput, "utf8");
    const contentSha256 = sha256Hex(hashInput);
    const feedRowKind = mediaDataUrl || (mediaKind === "photo" && mediaUrl) ? "image" : "text";
    const feedRowBody = mediaDataUrl ? mediaDataUrl : cleanBody || mediaUrl || "";

    const quota = this.billing.checkQuotaForSave(user.userId, 1, 0);
    const sponsored = await this.relayer.sponsorCodeInAction({
      userId: user.userId,
      action: "feed.post",
      payloadBytes,
      contentSha256,
      payloadText: feedRowBody,
      feedRow: {
        kind: feedRowKind,
        body: feedRowBody,
        authorHandle: user.handle,
      },
      inactiveSubscriptionReason:
        !quota.ok && quota.code === "no-active-subscription" ? quota.reason : null,
      quotaExceededReason:
        !quota.ok && quota.code === "plan-quota-exceeded" ? quota.reason : null,
    });

    if (!sponsored.ok) {
      return { ok: false, statusCode: sponsored.statusCode, error: sponsored.error };
    }

    const usage = this.billing.consumeSaveCredits(user.userId, 1, 0);

    const post: FeedPost = {
      id: `post_${crypto.randomBytes(8).toString("hex")}`,
      authorHandle: user.handle,
      authorName: user.displayName,
      avatarHue: user.avatarHue,
      ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
      body: cleanBody,
      mediaKind,
      ...(mediaKind === "photo" && resolvedMediaUrl ? { imageUrl: resolvedMediaUrl } : {}),
      mediaUrl: resolvedMediaUrl,
      tag,
      savedForever: true,
      createdAt: new Date().toISOString(),
      likesCount: 0,
      commentsCount: 0,
      likedByMe: false,
      isOwnPost: true,
      ...(input.subscribersOnly ? { subscribersOnly: true, lockedForViewer: false } : {}),
      provenance: {
        source: sponsored.receipt.broadcasted ? "solana-mainnet" : "local-dry-run",
        txSignature: sponsored.receipt.txSignature,
        contentSha256,
        receiptId: sponsored.receipt.receiptId,
        auditEntryId: sponsored.receipt.auditEntry.id,
      },
    };

    this.localPosts.unshift(post);
    this.persistToDisk();
    return { ok: true, post, usage, receipt: sponsored.receipt };
  }

  public toggleLike(
    postId: string,
    actorKey: string,
    actorHandle?: string | null,
    isActiveSubscriber?: boolean,
  ): { id: string; likesCount: number; likedByMe: boolean } {
    let set = this.likesByPostId.get(postId);
    if (!set) {
      set = new Set<string>();
      this.likesByPostId.set(postId, set);
    }
    let subSet = this.subscriberLikesByPostId.get(postId);
    if (!subSet) {
      subSet = new Set<string>();
      this.subscriberLikesByPostId.set(postId, subSet);
    }
    const key = actorHandle ? actorHandle.toLowerCase() : actorKey;
    let likedByMe: boolean;
    if (set.has(key) || set.has(actorKey)) {
      set.delete(key);
      set.delete(actorKey);
      subSet.delete(key);
      subSet.delete(actorKey);
      likedByMe = false;
    } else {
      set.add(key);
      likedByMe = true;
      const verifiedSub =
        isActiveSubscriber !== undefined
          ? isActiveSubscriber
          : this.billing.isActiveSubscriber(actorKey);
      if (verifiedSub) {
        subSet.add(key);
      } else {
        subSet.delete(key);
        subSet.delete(actorKey);
      }
    }
    this.persistToDisk();

    return {
      id: postId,
      likesCount: set.size,
      likedByMe,
    };
  }

  public async getSubscriberVerifiedStats(): Promise<{
    byCreatorHandle: Map<string, { likes: number; replies: number }>;
    totalLikes: number;
    totalReplies: number;
  }> {
    const { items } = await this.getFeed(null);
    const byCreatorHandle = new Map<string, { likes: number; replies: number }>();
    let totalLikes = 0;
    let totalReplies = 0;

    for (const post of items) {
      const creatorKey = post.authorHandle.toLowerCase();
      let postSubLikes = 0;
      const subLikes = this.subscriberLikesByPostId.get(post.id);
      if (subLikes) {
        for (const actor of subLikes) {
          if (actor.toLowerCase() !== creatorKey) {
            postSubLikes += 1;
          }
        }
      }

      let postSubReplies = 0;
      const persistedComments = this.commentsByPostId.get(post.id) || [];
      for (const comment of persistedComments) {
        if (
          comment.authorHandle.toLowerCase() !== creatorKey &&
          comment.subscriberVerified !== false
        ) {
          postSubReplies += 1;
        }
      }

      if (postSubLikes > 0 || postSubReplies > 0) {
        const cur = byCreatorHandle.get(creatorKey) || { likes: 0, replies: 0 };
        cur.likes += postSubLikes;
        cur.replies += postSubReplies;
        byCreatorHandle.set(creatorKey, cur);
        totalLikes += postSubLikes;
        totalReplies += postSubReplies;
      }
    }

    return { byCreatorHandle, totalLikes, totalReplies };
  }

  public async getPostsForProfile(
    handleRaw: string,
    viewer?: UserRecord | null,
    targetUserId?: string | null,
  ): Promise<{
    posts: FeedPost[];
    exclusivePosts: FeedPost[];
    mediaPosts: FeedPost[];
    likedPosts: FeedPost[];
  }> {
    const normalized = normalizeHandle(handleRaw);
    if (!normalized) {
      return { posts: [], exclusivePosts: [], mediaPosts: [], likedPosts: [] };
    }
    const targetLower = normalized.toLowerCase();
    const { items } = await this.getFeed(viewer);

    const posts = items.filter((p) => p.authorHandle.toLowerCase() === targetLower);
    const exclusivePosts = posts.filter((p) => Boolean(p.subscribersOnly));
    const mediaPosts = posts.filter(isMediaPost);

    const isOwner = Boolean(viewer && viewer.handle.toLowerCase() === targetLower);
    if (!isOwner) {
      return { posts, exclusivePosts, mediaPosts, likedPosts: [] };
    }

    const likedPosts = items.filter((p) => {
      const set = this.likesByPostId.get(p.id);
      return Boolean(set && (set.has(targetLower) || (targetUserId && set.has(targetUserId))));
    });

    return { posts, exclusivePosts, mediaPosts, likedPosts };
  }

  public syncUserDisplay(
    handle: string,
    displayName: string,
    avatarHue: number,
    avatarUrl?: string | null,
    persist = true,
  ): void {
    const target = handle.toLowerCase();
    const prev = this.displayOverrides.get(target);
    const nextAvatarUrl =
      avatarUrl !== undefined ? (avatarUrl ? avatarUrl : undefined) : prev?.avatarUrl;
    this.displayOverrides.set(target, { displayName, avatarHue, avatarUrl: nextAvatarUrl });
    let changed = false;
    for (const post of this.localPosts) {
      if (post.authorHandle.toLowerCase() === target) {
        if (
          post.authorName !== displayName ||
          post.avatarHue !== avatarHue ||
          (avatarUrl !== undefined && post.avatarUrl !== nextAvatarUrl)
        ) {
          post.authorName = displayName;
          post.avatarHue = avatarHue;
          if (avatarUrl !== undefined) post.avatarUrl = nextAvatarUrl;
          changed = true;
        }
      }
    }
    for (const comments of this.commentsByPostId.values()) {
      for (const c of comments) {
        if (c.authorHandle.toLowerCase() === target) {
          if (
            c.authorName !== displayName ||
            c.avatarHue !== avatarHue ||
            (avatarUrl !== undefined && c.avatarUrl !== nextAvatarUrl)
          ) {
            c.authorName = displayName;
            c.avatarHue = avatarHue;
            if (avatarUrl !== undefined) c.avatarUrl = nextAvatarUrl;
            changed = true;
          }
        }
      }
    }
    if (persist && changed) {
      this.persistToDisk();
    }
  }
}
