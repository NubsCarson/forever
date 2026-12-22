import crypto from "node:crypto";
import type {
  BillingUsageResponse,
  FeedPost,
  FeedTag,
  RelayerReceipt,
} from "../shared/types.js";
import type { UserRecord } from "./auth.js";
import { BillingEngine } from "./billing.js";
import { GaslessSponsorRelayer } from "./relayer.js";
import { WatchService } from "./watch.js";

/**
 * Live Feed Service (/api/feed):
 * - Hydrates live permanent items from gateway.solanainternet.com (via WatchService / Forever Magnet)
 *   alongside curated BlockChan / Forever community posts (zero crypto jargon, zero em/en dashes!).
 * - Lets signed-in users publish permanent posts in 1 tap (deducts 1 save credit, signed by Steward
 *   via Gasless Sponsor Relayer with 0 SOL required from the user).
 */

const VALID_TAGS: FeedTag[] = ["Community", "Music", "Video", "Photo", "Note"];

const CURATED_COMMUNITY_POSTS: FeedPost[] = [
  {
    id: "feed_curated_blockchan_welcome",
    authorHandle: "@zo",
    authorName: "Zo",
    avatarHue: 205,
    body: "Welcome to Forever! Every post, video, and memory you save here stays yours permanently, with zero setup or extra prompts.",
    tag: "Community",
    savedForever: true,
    createdAt: "2026-12-21T16:45:00.000Z",
    likesCount: 42,
    provenance: {
      source: "live-gateway",
      txSignature: "4R8SnfdLs8bpgJMi3jDnqvGuxDB8zCNSEx2h4U6MxL6c2UXiycjqhsJcE89pp1y8ig3vmSZfaGpeyenvwR1DKreq",
    },
  },
  {
    id: "feed_curated_music_archive",
    authorHandle: "@alex",
    authorName: "Alex",
    avatarHue: 158,
    body: "Just backed up my favorite late-night playlist and camera roll notes. Feels like iCloud that never expires or locks you out.",
    tag: "Music",
    savedForever: true,
    createdAt: "2026-12-21T15:10:00.000Z",
    likesCount: 27,
    provenance: {
      source: "live-gateway",
      txSignature: "2DoAPGXgtvtA8vZeEJoktwwD2wiHQmvke89KeFt6yvH7UYY6sssYDXHXWNzLJbmtQPHq3qGcV4ub45GnFiy1wL43",
    },
  },
  {
    id: "feed_curated_blockchan_cinema",
    authorHandle: "@blockchan",
    authorName: "BlockChan Archive",
    avatarHue: 275,
    body: "Community screening tonight right here in Feed: NewJeans Supernatural, ILLIT, TOOL Schism, and Pokemon 1998 all streaming live in full quality.",
    tag: "Video",
    savedForever: true,
    createdAt: "2026-12-21T12:30:00.000Z",
    likesCount: 64,
    provenance: {
      source: "live-gateway",
      txSignature: "3QN3poFxf2D8dWr2eFq8uNmmEzKfX5v4daSh36xgzLTC7zuAP3UcPHBjNqXPBGwbctPyKHpBb2qh9jLwPoNz5yLE",
    },
  },
];

export class FeedService {
  private readonly localPosts: FeedPost[] = [];
  private readonly likesByPostId = new Map<string, Set<string>>();
  private readonly watchService: WatchService;
  private readonly billing: BillingEngine;
  private readonly relayer: GaslessSponsorRelayer;

  constructor(
    watchService: WatchService,
    billing: BillingEngine,
    relayer: GaslessSponsorRelayer,
  ) {
    this.watchService = watchService;
    this.billing = billing;
    this.relayer = relayer;
  }

  public async getFeed(viewer?: UserRecord | null): Promise<{
    items: FeedPost[];
    liveCount: number;
    source: "live-gateway" | "cached-fallback";
    updatedAt: string;
  }> {
    const watch = await this.watchService.getWatchCatalog();

    // Hydrate top 4 live archive items into crisp consumer-friendly feed cards
    const hydratedLivePosts: FeedPost[] = watch.videos.slice(0, 4).map((video, idx) => ({
      id: `feed_live_${video.id.slice(0, 16)}`,
      authorHandle: idx % 2 === 0 ? "@soltube_picks" : "@forever_archive",
      authorName: idx % 2 === 0 ? "SolTube Picks" : "Forever Archive",
      avatarHue: video.accentHue,
      body: `${video.artist} - ${video.title} (${video.resolution}, ${video.sizeLabel}) is now preserved forever and ready to stream right here in Feed.`,
      mediaUrl: video.posterDataUrl,
      mediaMime: video.posterDataUrl ? "image/webp" : undefined,
      tag: video.category === "Film" ? "Video" : "Music",
      savedForever: true,
      createdAt: video.publishedAt,
      likesCount: 18 + ((idx * 13 + 7) % 35),
      provenance: {
        source: "live-gateway",
        txSignature: video.provenance.soltubeTx || video.provenance.magnetTx || video.id,
      },
    }));

    const combined = [...this.localPosts, ...CURATED_COMMUNITY_POSTS, ...hydratedLivePosts];

    const items = combined.map((post) => {
      const likesSet = this.likesByPostId.get(post.id);
      const extraLikes = likesSet ? likesSet.size : 0;
      const likedByMe = viewer ? Boolean(likesSet?.has(viewer.userId)) : false;
      return {
        ...post,
        likesCount: post.likesCount + extraLikes,
        likedByMe,
        isOwnPost: Boolean(viewer && post.authorHandle === viewer.handle),
      };
    });

    return {
      items,
      liveCount: hydratedLivePosts.length,
      source: watch.source,
      updatedAt: watch.updatedAt,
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

    const cleanBody = rawBody.replace(/[\u2013\u2014]/g, "-");
    const tag: FeedTag = VALID_TAGS.includes(input.tag as FeedTag)
      ? (input.tag as FeedTag)
      : "Community";
    const mediaUrl =
      typeof input.mediaUrl === "string" &&
      (input.mediaUrl.startsWith("/api/vault/") ||
        input.mediaUrl.startsWith("https://gateway.solanainternet.com/"))
        ? input.mediaUrl
        : undefined;

    const payloadBytes = Buffer.byteLength(cleanBody, "utf8");
    const contentSha256 = crypto.createHash("sha256").update(cleanBody, "utf8").digest("hex");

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
      body: cleanBody,
      mediaUrl,
      tag,
      savedForever: true,
      createdAt: new Date().toISOString(),
      likesCount: 1,
      likedByMe: true,
      isOwnPost: true,
      provenance: {
        source: "local-permanent",
        txSignature: sponsored.receipt.txSignature,
        contentSha256,
        receiptId: sponsored.receipt.receiptId,
        auditEntryId: sponsored.receipt.auditEntry.id,
      },
    };

    this.localPosts.unshift(post);
    return { ok: true, post, usage, receipt: sponsored.receipt };
  }

  public toggleLike(
    postId: string,
    actorKey: string,
  ): { id: string; likesCount: number; likedByMe: boolean } {
    let set = this.likesByPostId.get(postId);
    if (!set) {
      set = new Set<string>();
      this.likesByPostId.set(postId, set);
    }
    let likedByMe: boolean;
    if (set.has(actorKey)) {
      set.delete(actorKey);
      likedByMe = false;
    } else {
      set.add(actorKey);
      likedByMe = true;
    }
    const basePost =
      this.localPosts.find((p) => p.id === postId) ||
      CURATED_COMMUNITY_POSTS.find((p) => p.id === postId);
    const baseCount = basePost ? basePost.likesCount : 20;
    return {
      id: postId,
      likesCount: baseCount + set.size,
      likedByMe,
    };
  }
}
