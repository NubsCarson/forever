import crypto from "node:crypto";
import path from "node:path";
import type {
  BillingUsageResponse,
  FeedComment,
  FeedPost,
  FeedTag,
  RelayerReceipt,
  WatchVideo,
} from "../shared/types.js";
import type { UserRecord } from "./auth.js";
import { normalizeHandle } from "./auth.js";
import { BillingEngine } from "./billing.js";
import { GaslessSponsorRelayer } from "./relayer.js";
import { readJsonFile, sha256Hex, stripDashes, writeJsonFileAtomic } from "./storage.js";
import { getGatewayBaseUrl, WatchService } from "./watch.js";

/**
 * Live Feed Service (/api/feed & /api/feed/:postId/comments):
 * - Combines real live on-chain media hydrated from IQ_GATEWAY_URL with real posts
 *   published by authenticated users (zero seeded personas, captions, likes, or replies).
 * - Persists user posts, comments, likes, and boosts cleanly to data/feed.json.
 */

const VALID_TAGS: FeedTag[] = ["Community", "Music", "Video", "Photo", "Note"];

export class FeedService {
  private readonly dataFilePath: string | null;
  private localPosts: FeedPost[] = [];
  private readonly commentsByPostId = new Map<string, FeedComment[]>();
  private readonly likesByPostId = new Map<string, Set<string>>();
  private readonly subscriberLikesByPostId = new Map<string, Set<string>>();
  private readonly boostsByPostId = new Map<string, { boostsCount: number; boostedCents: number }>();
  private readonly displayOverrides = new Map<
    string,
    { displayName: string; avatarHue: number; avatarUrl?: string }
  >();
  private readonly watchService: WatchService;
  private readonly billing: BillingEngine;
  private readonly relayer: GaslessSponsorRelayer;

  constructor(
    watchService: WatchService,
    billing: BillingEngine,
    relayer: GaslessSponsorRelayer,
    dataDir?: string,
  ) {
    this.watchService = watchService;
    this.billing = billing;
    this.relayer = relayer;
    this.dataFilePath = dataDir ? path.join(dataDir, "feed.json") : null;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const parsed = readJsonFile<{
      localPosts?: FeedPost[];
      commentsByPostId?: Record<string, FeedComment[]>;
      likesByPostId?: Record<string, string[]>;
      subscriberLikesByPostId?: Record<string, string[]>;
      boostsByPostId?: Record<string, { boostsCount: number; boostedCents: number }>;
    }>(this.dataFilePath);
    if (!parsed) return;

    if (Array.isArray(parsed.localPosts)) {
      this.localPosts = parsed.localPosts.map((p) => ({
        ...p,
        likesCount: typeof p.likesCount === "number" ? Math.max(0, p.likesCount) : 0,
        commentsCount: typeof p.commentsCount === "number" ? Math.max(0, p.commentsCount) : 0,
        boostsCount: typeof p.boostsCount === "number" ? Math.max(0, p.boostsCount) : 0,
        boostedCents: typeof p.boostedCents === "number" ? Math.max(0, p.boostedCents) : 0,
      }));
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
    if (parsed.boostsByPostId && typeof parsed.boostsByPostId === "object") {
      for (const [postId, stats] of Object.entries(parsed.boostsByPostId)) {
        if (
          stats &&
          typeof stats === "object" &&
          typeof stats.boostsCount === "number" &&
          typeof stats.boostedCents === "number"
        ) {
          this.boostsByPostId.set(postId, {
            boostsCount: Math.max(0, Math.floor(stats.boostsCount)),
            boostedCents: Math.max(0, Math.floor(stats.boostedCents)),
          });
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
      boostsByPostId: Object.fromEntries(this.boostsByPostId.entries()),
    });
  }

  private buildLiveVideoPost(video: WatchVideo): FeedPost {
    const postId = `feed_live_${video.id.slice(0, 16)}`;
    const signerShort = video.signerAddress
      ? `@${video.signerAddress.slice(0, 8).toLowerCase()}`
      : "@onchain";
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
      boostsCount: 0,
      boostedCents: 0,
      provenance: {
        source: "live-gateway",
        txSignature: txSig,
      },
    };
  }

  private getCommentsForPost(postId: string): FeedComment[] {
    const persisted = this.commentsByPostId.get(postId) || [];
    return persisted.map((c) => {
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

  public async getFeed(viewer?: UserRecord | null): Promise<{
    items: FeedPost[];
    liveCount: number;
    source: "live-gateway" | "offline";
    updatedAt: string;
  }> {
    const watch = await this.watchService.getWatchCatalog();
    const livePosts = watch.videos.slice(0, 12).map((v) => this.buildLiveVideoPost(v));
    const combined = [...this.localPosts, ...livePosts];

    const items = combined.map((post) => {
      const likesSet = this.likesByPostId.get(post.id);
      const likedByMe = viewer
        ? Boolean(likesSet?.has(viewer.userId) || likesSet?.has(viewer.handle.toLowerCase()))
        : false;
      const comments = this.getCommentsForPost(post.id);
      const ov = this.displayOverrides.get(post.authorHandle.toLowerCase());
      const resolvedAvatarUrl = ov ? ov.avatarUrl : post.avatarUrl || undefined;
      const boostStats = this.boostsByPostId.get(post.id);
      return {
        ...post,
        authorName: ov ? ov.displayName : post.authorName,
        avatarHue: ov ? ov.avatarHue : post.avatarHue,
        ...(resolvedAvatarUrl ? { avatarUrl: resolvedAvatarUrl } : { avatarUrl: undefined }),
        likesCount: likesSet ? likesSet.size : 0,
        commentsCount: comments.length,
        boostsCount: boostStats?.boostsCount ?? 0,
        boostedCents: boostStats?.boostedCents ?? 0,
        likedByMe,
        isOwnPost: Boolean(
          viewer && post.authorHandle.toLowerCase() === viewer.handle.toLowerCase(),
        ),
      };
    });

    return {
      items,
      liveCount: livePosts.length,
      source: watch.source,
      updatedAt: watch.updatedAt,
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
    const comments = this.getCommentsForPost(postId);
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

    const cleanBody = stripDashes(rawBody);
    const payloadBytes = Buffer.byteLength(cleanBody, "utf8");
    const contentSha256 = sha256Hex(`${postId}:${cleanBody}`);

    const quota = this.billing.checkQuotaForSave(user.userId, 1, 0);
    const sponsored = await this.relayer.sponsorCodeInAction({
      userId: user.userId,
      action: "feed.comment",
      payloadBytes,
      contentSha256,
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
    input: { body: string; tag?: string; mediaUrl?: string },
  ): Promise<
    | { ok: true; post: FeedPost; usage: BillingUsageResponse; receipt: RelayerReceipt }
    | { ok: false; statusCode: number; error: string }
  > {
    const rawBody = typeof input.body === "string" ? input.body.trim() : "";
    if (rawBody.length === 0) {
      return { ok: false, statusCode: 400, error: "Write a short message before saving forever." };
    }
    if (rawBody.length > 2000) {
      return { ok: false, statusCode: 400, error: "Posts must be 2,000 characters or shorter." };
    }

    const cleanBody = stripDashes(rawBody);
    const tag: FeedTag = VALID_TAGS.includes(input.tag as FeedTag)
      ? (input.tag as FeedTag)
      : "Community";
    const gatewayPrefix = `${getGatewayBaseUrl()}/`;
    const mediaUrl =
      typeof input.mediaUrl === "string" &&
      (input.mediaUrl.startsWith("/api/vault/") || input.mediaUrl.startsWith(gatewayPrefix))
        ? input.mediaUrl
        : undefined;

    const payloadBytes = Buffer.byteLength(cleanBody, "utf8");
    const contentSha256 = sha256Hex(cleanBody);

    const quota = this.billing.checkQuotaForSave(user.userId, 1, 0);
    const sponsored = await this.relayer.sponsorCodeInAction({
      userId: user.userId,
      action: "feed.post",
      payloadBytes,
      contentSha256,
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
      mediaUrl,
      tag,
      savedForever: true,
      createdAt: new Date().toISOString(),
      likesCount: 0,
      commentsCount: 0,
      boostsCount: 0,
      boostedCents: 0,
      likedByMe: false,
      isOwnPost: true,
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

  public recordBoostOnPost(
    postId: string,
    amountCents: number,
  ): { boostsCount: number; boostedCents: number } {
    const existing = this.boostsByPostId.get(postId) || { boostsCount: 0, boostedCents: 0 };
    const updated = {
      boostsCount: existing.boostsCount + 1,
      boostedCents: existing.boostedCents + Math.max(0, Math.floor(amountCents)),
    };
    this.boostsByPostId.set(postId, updated);
    this.persistToDisk();
    return { ...updated };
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
    mediaPosts: FeedPost[];
    likedPosts: FeedPost[];
  }> {
    const normalized = normalizeHandle(handleRaw);
    if (!normalized) {
      return { posts: [], mediaPosts: [], likedPosts: [] };
    }
    const targetLower = normalized.toLowerCase();
    const { items } = await this.getFeed(viewer);

    const posts = items.filter((p) => p.authorHandle.toLowerCase() === targetLower);
    const mediaPosts = posts.filter((p) => Boolean(p.videoUrl || p.mediaUrl));

    const isOwner = Boolean(viewer && viewer.handle.toLowerCase() === targetLower);
    if (!isOwner) {
      return { posts, mediaPosts, likedPosts: [] };
    }

    const likedPosts = items.filter((p) => {
      const set = this.likesByPostId.get(p.id);
      return Boolean(set && (set.has(targetLower) || (targetUserId && set.has(targetUserId))));
    });

    return { posts, mediaPosts, likedPosts };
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
