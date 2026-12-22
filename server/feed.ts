import crypto from "node:crypto";
import fs from "node:fs";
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
import { normalizeHandle, SEEDED_AVATARS_BY_HANDLE } from "./auth.js";
import { BillingEngine } from "./billing.js";
import { GaslessSponsorRelayer } from "./relayer.js";
import { WatchService } from "./watch.js";

/**
 * Live Feed Service (/api/feed & /api/feed/:postId/comments):
 * - Hydrates live verified inline playable video posts alongside curated community posts
 *   with natural human captions (zero robotic copy, zero crypto jargon, zero em/en dashes).
 * - Persists user posts, comments, and likes cleanly to data/feed.json.
 * - Uses fail-closed prepaid billing + Steward-signed inscription flow for posts and replies.
 */

const VALID_TAGS: FeedTag[] = ["Community", "Music", "Video", "Photo", "Note"];

const CURATED_COMMUNITY_POSTS: FeedPost[] = [
  {
    id: "feed_curated_blockchan_welcome",
    authorHandle: "@zo",
    authorName: "Zo",
    avatarHue: 205,
    avatarUrl: SEEDED_AVATARS_BY_HANDLE["@zo"],
    body: "Welcome to Forever. Every post, video, and note you keep here stays yours permanently, with zero setup screens or extra prompts.",
    tag: "Community",
    savedForever: true,
    createdAt: "2026-12-21T16:45:00.000Z",
    likesCount: 42,
    commentsCount: 0,
    boostsCount: 0,
    boostedCents: 0,
    provenance: {
      source: "live-gateway",
      txSignature:
        "4R8SnfdLs8bpgJMi3jDnqvGuxDB8zCNSEx2h4U6MxL6c2UXiycjqhsJcE89pp1y8ig3vmSZfaGpeyenvwR1DKreq",
    },
  },
  {
    id: "feed_curated_music_archive",
    authorHandle: "@alex",
    authorName: "Alex",
    avatarHue: 158,
    avatarUrl: SEEDED_AVATARS_BY_HANDLE["@alex"],
    body: "Just backed up my favorite late-night playlist and camera roll notes. Feels like iCloud that never expires or locks you out.",
    tag: "Music",
    savedForever: true,
    createdAt: "2026-12-21T15:10:00.000Z",
    likesCount: 27,
    commentsCount: 0,
    boostsCount: 0,
    boostedCents: 0,
    provenance: {
      source: "live-gateway",
      txSignature:
        "2DoAPGXgtvtA8vZeEJoktwwD2wiHQmvke89KeFt6yvH7UYY6sssYDXHXWNzLJbmtQPHq3qGcV4ub45GnFiy1wL43",
    },
  },
  {
    id: "feed_curated_blockchan_cinema",
    authorHandle: "@blockchan",
    authorName: "BlockChan Archive",
    avatarHue: 275,
    avatarUrl: SEEDED_AVATARS_BY_HANDLE["@blockchan"],
    body: "Community screening tonight right here in Feed: NewJeans Supernatural, ILLIT, TOOL Schism, and Pokemon 1998 all playing in full quality.",
    tag: "Video",
    savedForever: true,
    createdAt: "2026-12-21T12:30:00.000Z",
    likesCount: 64,
    commentsCount: 0,
    boostsCount: 0,
    boostedCents: 0,
    provenance: {
      source: "live-gateway",
      txSignature:
        "3QN3poFxf2D8dWr2eFq8uNmmEzKfX5v4daSh36xgzLTC7zuAP3UcPHBjNqXPBGwbctPyKHpBb2qh9jLwPoNz5yLE",
    },
  },
];

interface CuratedVideoPostCopy {
  match: RegExp;
  authorHandle: string;
  authorName: string;
  avatarHue: number;
  caption: string;
  durationFallback: string;
  seededReplies: Array<{
    idSuffix: string;
    authorHandle: string;
    authorName: string;
    avatarHue: number;
    body: string;
    createdAt: string;
  }>;
}

const CURATED_VIDEO_COPY: CuratedVideoPostCopy[] = [
  {
    match: /newjeans.*supernatural|supernatural.*newjeans/i,
    authorHandle: "@mia",
    authorName: "Mia",
    avatarHue: 332,
    caption:
      "Still cannot get over the choreography and 90s city pop groove on NewJeans Supernatural. Full 1080p cut archived cleanly.",
    durationFallback: "3:11",
    seededReplies: [
      {
        idSuffix: "nj_1",
        authorHandle: "@zo",
        authorName: "Zo",
        avatarHue: 205,
        body: "That chorus hits every single time. Instant playback right in the timeline feels so clean.",
        createdAt: "2026-12-20T12:18:00.000Z",
      },
      {
        idSuffix: "nj_2",
        authorHandle: "@kai",
        authorName: "Kai",
        avatarHue: 42,
        body: "Pharrell's bridge production on this track is unreal in lossless audio too.",
        createdAt: "2026-12-20T12:41:00.000Z",
      },
    ],
  },
  {
    match: /illit.*not\s*cute|not\s*cute.*illit/i,
    authorHandle: "@kai",
    authorName: "Kai",
    avatarHue: 42,
    caption:
      "Late night replay on ILLIT - NOT CUTE ANYMORE. The lighting and editing on this cut hold up so well in 1080p.",
    durationFallback: "2:27",
    seededReplies: [
      {
        idSuffix: "illit_nc_1",
        authorHandle: "@mia",
        authorName: "Mia",
        avatarHue: 332,
        body: "The camera framing around the 1:10 mark is my favorite shot in the whole video.",
        createdAt: "2026-12-20T12:09:00.000Z",
      },
      {
        idSuffix: "illit_nc_2",
        authorHandle: "@alex",
        authorName: "Alex",
        avatarHue: 158,
        body: "Added this straight to the midnight rotation.",
        createdAt: "2026-12-20T12:24:00.000Z",
      },
    ],
  },
  {
    match: /tool.*schism|schism.*tool/i,
    authorHandle: "@alex",
    authorName: "Alex",
    avatarHue: 158,
    caption:
      "Nothing beats throwing TOOL Schism on after midnight with good headphones. Kept a crisp permanent copy right here.",
    durationFallback: "7:26",
    seededReplies: [
      {
        idSuffix: "tool_1",
        authorHandle: "@blockchan",
        authorName: "BlockChan Archive",
        avatarHue: 275,
        body: "Still one of the best basslines and music videos ever put on film.",
        createdAt: "2026-12-20T12:05:00.000Z",
      },
      {
        idSuffix: "tool_2",
        authorHandle: "@zo",
        authorName: "Zo",
        avatarHue: 205,
        body: "That 5/8 into 7/8 riff transition never gets old.",
        createdAt: "2026-12-20T12:32:00.000Z",
      },
    ],
  },
  {
    match: /pokemon.*(first\s*movie|1998)/i,
    authorHandle: "@blockchan",
    authorName: "BlockChan Archive",
    avatarHue: 275,
    caption:
      "Weekend screening: Pokemon The First Movie (1998). Full feature preserved and ready to scrub right inside Feed.",
    durationFallback: "75:00",
    seededReplies: [
      {
        idSuffix: "pkmn_1",
        authorHandle: "@alex",
        authorName: "Alex",
        avatarHue: 158,
        body: "Mewtwo's opening monologue still hits way harder than it had any right to in 1998.",
        createdAt: "2026-12-12T18:45:00.000Z",
      },
      {
        idSuffix: "pkmn_2",
        authorHandle: "@mia",
        authorName: "Mia",
        avatarHue: 332,
        body: "Scrubbing right to the stadium battle works instantly on mobile.",
        createdAt: "2026-12-12T19:12:00.000Z",
      },
    ],
  },
  {
    match: /illit.*under\s*arrest|under\s*arrest.*illit/i,
    authorHandle: "@zo",
    authorName: "Zo",
    avatarHue: 205,
    caption:
      "Dropping ILLIT - You're Under Arrest into the media timeline. Clean 1080p stream with instant start.",
    durationFallback: "3:09",
    seededReplies: [
      {
        idSuffix: "illit_ua_1",
        authorHandle: "@kai",
        authorName: "Kai",
        avatarHue: 42,
        body: "Zero buffering on scrub. Love having full MVs directly in the feed.",
        createdAt: "2026-12-12T18:36:00.000Z",
      },
    ],
  },
  {
    match: /caramell/i,
    authorHandle: "@kai",
    authorName: "Kai",
    avatarHue: 42,
    caption:
      "Classic internet history deserves a permanent home. Caramelldansen original HD cut, preserved and playable in one tap.",
    durationFallback: "2:55",
    seededReplies: [
      {
        idSuffix: "caramell_1",
        authorHandle: "@mia",
        authorName: "Mia",
        avatarHue: 332,
        body: "Instant 2008 nostalgia unlocked.",
        createdAt: "2026-12-19T14:22:00.000Z",
      },
    ],
  },
];

const SEEDED_CURATED_COMMENTS: Record<string, FeedComment[]> = {
  feed_curated_blockchan_welcome: [
    {
      id: "cmt_seed_welcome_1",
      postId: "feed_curated_blockchan_welcome",
      authorHandle: "@mia",
      authorName: "Mia",
      avatarHue: 332,
      body: "Finally a feed that feels fast, dark, and quiet without algorithmic clutter everywhere.",
      createdAt: "2026-12-21T16:52:00.000Z",
      provenance: {
        source: "live-gateway",
        txSignature:
          "52Lwa96qsbcvbdfzPVe9pZBdqg7ogsqDjHovgopyRf4Qzz8zi7aopKaJda7RzwrFzMtryfWwFtjLuVdDXwhKASeZ",
      },
    },
    {
      id: "cmt_seed_welcome_2",
      postId: "feed_curated_blockchan_welcome",
      authorHandle: "@kai",
      authorName: "Kai",
      avatarHue: 42,
      body: "Backed up my studio notes and pinned my profile handle in ten seconds flat.",
      createdAt: "2026-12-21T17:04:00.000Z",
      provenance: {
        source: "live-gateway",
        txSignature:
          "4CFpyS4cWaZUFWPWUisYpgmb2g3m64AeQY8vSN7TL4S3uyBkeejVsY2n4zhnqy18JoxnRyGwA9efKqg8ZZFt19up",
      },
    },
    {
      id: "cmt_seed_welcome_3",
      postId: "feed_curated_blockchan_welcome",
      authorHandle: "@alex",
      authorName: "Alex",
      avatarHue: 158,
      body: "Inline video playback right inside the feed is a huge upgrade.",
      createdAt: "2026-12-21T17:19:00.000Z",
      provenance: {
        source: "live-gateway",
        txSignature:
          "4kU3azBD4Zvcs98aNi9xLQLeMnWgfQpmqpM28GDwVkdRKvX4ZFpU2uhUBiu7wGqCMarXw4ycQSYv5ESxpVd1dnmZ",
      },
    },
  ],
  feed_curated_music_archive: [
    {
      id: "cmt_seed_music_1",
      postId: "feed_curated_music_archive",
      authorHandle: "@zo",
      authorName: "Zo",
      avatarHue: 205,
      body: "Drop the tracklist in a reply if you want others to save copies too.",
      createdAt: "2026-12-21T15:28:00.000Z",
      provenance: {
        source: "live-gateway",
        txSignature:
          "4X8S3kzYZAf7TEvCnyrzZkqpWXLELb87Ym45faSBnULDW49MCmvXV31jxyVyYQiJEVDMEADyXdpNXhJLNMRHqHN2",
      },
    },
    {
      id: "cmt_seed_music_2",
      postId: "feed_curated_music_archive",
      authorHandle: "@mia",
      authorName: "Mia",
      avatarHue: 332,
      body: "Been using Vault for voice memos and travel notes all week, zero friction.",
      createdAt: "2026-12-21T15:44:00.000Z",
      provenance: {
        source: "live-gateway",
        txSignature:
          "63SZyyf5z3wUsUcYZX9yEdzi3GY2TFQydc3t533qie88uNcUMidrHgimqkVcyVwpE48sGhocu8HHVoSTeNtcCwTC",
      },
    },
  ],
  feed_curated_blockchan_cinema: [
    {
      id: "cmt_seed_cinema_1",
      postId: "feed_curated_blockchan_cinema",
      authorHandle: "@kai",
      authorName: "Kai",
      avatarHue: 42,
      body: "Queueing Supernatural and Schism back to back tonight.",
      createdAt: "2026-12-21T12:48:00.000Z",
      provenance: {
        source: "live-gateway",
        txSignature:
          "3VUsicGoTmj4BX1iH8mJgchKo3AjFvDx6HjMjkoMXzVdEtfJg7qnopVL9V9azdmtbTvaXj6ZDtenB7wTHGm2DcX",
      },
    },
    {
      id: "cmt_seed_cinema_2",
      postId: "feed_curated_blockchan_cinema",
      authorHandle: "@zo",
      authorName: "Zo",
      avatarHue: 205,
      body: "Tap Media at the top to flip straight into the video-only timeline.",
      createdAt: "2026-12-21T13:05:00.000Z",
      provenance: {
        source: "live-gateway",
        txSignature:
          "4R8SnfdLs8bpgJMi3jDnqvGuxDB8zCNSEx2h4U6MxL6c2UXiycjqhsJcE89pp1y8ig3vmSZfaGpeyenvwR1DKreq",
      },
    },
  ],
};

// Default seeded likes so curated profiles have realistic Likes tabs out of the box
const SEEDED_LIKES_BY_HANDLE: Record<string, string[]> = {
  "@zo": ["feed_curated_music_archive", "feed_curated_blockchan_cinema"],
  "@alex": ["feed_curated_blockchan_welcome", "feed_curated_blockchan_cinema"],
  "@mia": ["feed_curated_blockchan_welcome", "feed_curated_music_archive"],
  "@kai": ["feed_curated_blockchan_welcome", "feed_curated_blockchan_cinema"],
  "@blockchan": ["feed_curated_blockchan_welcome"],
};

interface PersistedFeedFile {
  localPosts: FeedPost[];
  commentsByPostId: Record<string, FeedComment[]>;
  likesByPostId: Record<string, string[]>;
  subscriberLikesByPostId?: Record<string, string[]>;
  boostsByPostId?: Record<string, { boostsCount: number; boostedCents: number }>;
}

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
    if (!this.dataFilePath || !fs.existsSync(this.dataFilePath)) return;
    try {
      const raw = fs.readFileSync(this.dataFilePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedFeedFile>;
      if (Array.isArray(parsed.localPosts)) {
        this.localPosts = parsed.localPosts.map((p) => ({
          ...p,
          commentsCount: typeof p.commentsCount === "number" ? p.commentsCount : 0,
          boostsCount: typeof p.boostsCount === "number" ? p.boostsCount : 0,
          boostedCents: typeof p.boostedCents === "number" ? p.boostedCents : 0,
        }));
      }
      if (parsed.commentsByPostId && typeof parsed.commentsByPostId === "object") {
        for (const [postId, list] of Object.entries(parsed.commentsByPostId)) {
          if (Array.isArray(list)) {
            this.commentsByPostId.set(postId, list);
          }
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
    } catch {
      // Start fresh if feed.json is unreadable
    }
  }

  private persistToDisk(): void {
    if (!this.dataFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.dataFilePath), { recursive: true });
      const payload: PersistedFeedFile = {
        localPosts: this.localPosts,
        commentsByPostId: Object.fromEntries(this.commentsByPostId.entries()),
        likesByPostId: Object.fromEntries(
          Array.from(this.likesByPostId.entries()).map(([k, set]) => [k, Array.from(set)]),
        ),
        subscriberLikesByPostId: Object.fromEntries(
          Array.from(this.subscriberLikesByPostId.entries()).map(([k, set]) => [k, Array.from(set)]),
        ),
        boostsByPostId: Object.fromEntries(this.boostsByPostId.entries()),
      };
      const tmpPath = `${this.dataFilePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
      fs.renameSync(tmpPath, this.dataFilePath);
    } catch {
      // Ignore disk write failure in read-only environments
    }
  }

  private matchVideoCopy(video: WatchVideo): CuratedVideoPostCopy | null {
    const combined = `${video.artist} ${video.title}`;
    return CURATED_VIDEO_COPY.find((entry) => entry.match.test(combined)) || null;
  }

  private buildHydratedVideoPosts(videos: WatchVideo[]): {
    posts: FeedPost[];
    seededComments: Map<string, FeedComment[]>;
  } {
    const seededComments = new Map<string, FeedComment[]>();
    // Prioritize verified curated videos first so instant local-mapped HD streams lead Feed
    const curatedFirst = [
      ...videos.filter((v) => this.matchVideoCopy(v) !== null),
      ...videos.filter((v) => this.matchVideoCopy(v) === null),
    ];
    const posts: FeedPost[] = curatedFirst.slice(0, 6).map((video, idx) => {
      const postId = `feed_live_${video.id.slice(0, 16)}`;
      const copy = this.matchVideoCopy(video);
      const authorHandle = copy
        ? copy.authorHandle
        : idx % 2 === 0
          ? "@blockchan"
          : "@alex";
      const authorName = copy
        ? copy.authorName
        : idx % 2 === 0
          ? "BlockChan Archive"
          : "Alex";
      const avatarHue = copy ? copy.avatarHue : video.accentHue;
      const body = copy
        ? copy.caption
        : `${video.artist} - ${video.title}. Playing cleanly in ${video.resolution}.`;
      const duration =
        video.durationLabel && video.durationLabel !== "HD"
          ? video.durationLabel
          : copy?.durationFallback || video.durationLabel;
      const posterUrl = video.posterDataUrl || video.posterUrl || `/api/watch/poster/${video.id}`;
      const txSig = video.provenance.soltubeTx || video.provenance.magnetTx || video.id;

      if (copy && copy.seededReplies.length > 0) {
        seededComments.set(
          postId,
          copy.seededReplies.map((r) => ({
            id: `cmt_seed_${r.idSuffix}`,
            postId,
            authorHandle: r.authorHandle,
            authorName: r.authorName,
            avatarHue: r.avatarHue,
            avatarUrl: SEEDED_AVATARS_BY_HANDLE[r.authorHandle.toLowerCase()],
            body: r.body,
            createdAt: r.createdAt,
            provenance: {
              source: "live-gateway",
              txSignature: txSig,
            },
          })),
        );
      }

      return {
        id: postId,
        authorHandle,
        authorName,
        avatarHue,
        avatarUrl: SEEDED_AVATARS_BY_HANDLE[authorHandle.toLowerCase()],
        body,
        mediaUrl: posterUrl,
        mediaMime: "video/mp4",
        videoUrl: `/api/watch/stream/${video.id}`,
        videoPosterUrl: posterUrl,
        videoTitle: video.title,
        videoArtist: video.artist,
        videoDuration: duration,
        videoResolution: video.resolution,
        tag: video.category === "Film" ? "Video" : "Music",
        savedForever: true,
        createdAt: video.publishedAt,
        likesCount: 18 + ((idx * 13 + 7) % 35),
        commentsCount: 0,
        boostsCount: 0,
        boostedCents: 0,
        provenance: {
          source: "live-gateway",
          txSignature: txSig,
        },
      };
    });

    return { posts, seededComments };
  }

  private getCommentsForPost(
    postId: string,
    seededVideoComments: Map<string, FeedComment[]>,
  ): FeedComment[] {
    const seeded =
      SEEDED_CURATED_COMMENTS[postId] || seededVideoComments.get(postId) || [];
    const persisted = this.commentsByPostId.get(postId) || [];
    return [...seeded, ...persisted].map((c) => {
      const handleLower = c.authorHandle.toLowerCase();
      const ov = this.displayOverrides.get(handleLower);
      const resolvedAvatarUrl = ov
        ? ov.avatarUrl
        : c.avatarUrl !== undefined
          ? c.avatarUrl || undefined
          : SEEDED_AVATARS_BY_HANDLE[handleLower];
      return {
        ...c,
        authorName: ov ? ov.displayName : c.authorName,
        avatarHue: ov ? ov.avatarHue : c.avatarHue,
        ...(resolvedAvatarUrl ? { avatarUrl: resolvedAvatarUrl } : { avatarUrl: undefined }),
      };
    });
  }

  private async assembleAllPosts(viewer?: UserRecord | null): Promise<{
    items: FeedPost[];
    liveCount: number;
    source: "live-gateway" | "cached-fallback";
    updatedAt: string;
    seededVideoComments: Map<string, FeedComment[]>;
  }> {
    const watch = await this.watchService.getWatchCatalog();
    const { posts: hydratedVideoPosts, seededComments: seededVideoComments } =
      this.buildHydratedVideoPosts(watch.videos);

    // Interleave curated community posts & inline playable video posts for a lively mobile timeline
    const featuredStream: FeedPost[] = [];
    if (CURATED_COMMUNITY_POSTS[0]) featuredStream.push(CURATED_COMMUNITY_POSTS[0]);
    if (hydratedVideoPosts[0]) featuredStream.push(hydratedVideoPosts[0]);
    if (hydratedVideoPosts[1]) featuredStream.push(hydratedVideoPosts[1]);
    if (CURATED_COMMUNITY_POSTS[1]) featuredStream.push(CURATED_COMMUNITY_POSTS[1]);
    if (hydratedVideoPosts[2]) featuredStream.push(hydratedVideoPosts[2]);
    if (CURATED_COMMUNITY_POSTS[2]) featuredStream.push(CURATED_COMMUNITY_POSTS[2]);
    for (let i = 3; i < hydratedVideoPosts.length; i += 1) {
      featuredStream.push(hydratedVideoPosts[i]);
    }

    const combined = [...this.localPosts, ...featuredStream];

    const items = combined.map((post) => {
      const likesSet = this.likesByPostId.get(post.id);
      const extraLikes = likesSet ? likesSet.size : 0;
      const likedByMe = viewer
        ? Boolean(likesSet?.has(viewer.userId) || likesSet?.has(viewer.handle.toLowerCase()))
        : false;
      const comments = this.getCommentsForPost(post.id, seededVideoComments);
      const handleLower = post.authorHandle.toLowerCase();
      const ov = this.displayOverrides.get(handleLower);
      const resolvedAvatarUrl = ov
        ? ov.avatarUrl
        : post.avatarUrl !== undefined
          ? post.avatarUrl || undefined
          : SEEDED_AVATARS_BY_HANDLE[handleLower];
      const boostStats = this.boostsByPostId.get(post.id);
      const boostsCount = (post.boostsCount || 0) + (boostStats?.boostsCount || 0);
      const boostedCents = (post.boostedCents || 0) + (boostStats?.boostedCents || 0);
      return {
        ...post,
        authorName: ov ? ov.displayName : post.authorName,
        avatarHue: ov ? ov.avatarHue : post.avatarHue,
        ...(resolvedAvatarUrl ? { avatarUrl: resolvedAvatarUrl } : { avatarUrl: undefined }),
        likesCount: post.likesCount + extraLikes,
        commentsCount: comments.length,
        boostsCount,
        boostedCents,
        likedByMe,
        isOwnPost: Boolean(
          viewer && post.authorHandle.toLowerCase() === viewer.handle.toLowerCase(),
        ),
      };
    });

    return {
      items,
      liveCount: hydratedVideoPosts.length,
      source: watch.source,
      updatedAt: watch.updatedAt,
      seededVideoComments,
    };
  }

  public async getFeed(viewer?: UserRecord | null): Promise<{
    items: FeedPost[];
    liveCount: number;
    source: "live-gateway" | "cached-fallback";
    updatedAt: string;
  }> {
    const { items, liveCount, source, updatedAt } = await this.assembleAllPosts(viewer);
    return { items, liveCount, source, updatedAt };
  }

  public async getPostById(postId: string, viewer?: UserRecord | null): Promise<FeedPost | null> {
    const { items } = await this.assembleAllPosts(viewer);
    return items.find((p) => p.id === postId) || null;
  }

  public async getComments(
    postId: string,
    viewer?: UserRecord | null,
  ): Promise<
    | { ok: true; post: FeedPost; comments: FeedComment[]; total: number }
    | { ok: false; statusCode: number; error: string }
  > {
    const { items, seededVideoComments } = await this.assembleAllPosts(viewer);
    const post = items.find((p) => p.id === postId);
    if (!post) {
      return { ok: false, statusCode: 404, error: "Post not found" };
    }
    const comments = this.getCommentsForPost(postId, seededVideoComments);
    return {
      ok: true,
      post,
      comments,
      total: comments.length,
    };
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

    const { items, seededVideoComments } = await this.assembleAllPosts(user);
    const targetPost = items.find((p) => p.id === postId);
    if (!targetPost) {
      return { ok: false, statusCode: 404, error: "Post not found" };
    }

    const cleanBody = rawBody.replace(/[\u2013\u2014]/g, "-");
    const payloadBytes = Buffer.byteLength(cleanBody, "utf8");
    const contentSha256 = crypto
      .createHash("sha256")
      .update(`${postId}:${cleanBody}`, "utf8")
      .digest("hex");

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
        source: "local-permanent",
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

    const totalComments = this.getCommentsForPost(postId, seededVideoComments).length;
    return {
      ok: true,
      comment,
      commentsCount: totalComments,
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
      ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
      body: cleanBody,
      mediaUrl,
      tag,
      savedForever: true,
      createdAt: new Date().toISOString(),
      likesCount: 1,
      commentsCount: 0,
      boostsCount: 0,
      boostedCents: 0,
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
    const { items } = await this.assembleAllPosts(null);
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
    includeLikes?: boolean,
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
    const { items } = await this.assembleAllPosts(viewer);

    const posts = items.filter((p) => p.authorHandle.toLowerCase() === targetLower);
    const mediaPosts = posts.filter((p) => Boolean(p.videoUrl || p.mediaUrl));

    const isOwner = Boolean(viewer && viewer.handle.toLowerCase() === targetLower);
    const allowLikes = includeLikes !== undefined ? includeLikes && isOwner : isOwner;
    if (!allowLikes) {
      return { posts, mediaPosts, likedPosts: [] };
    }

    const seededLikedIds = new Set(SEEDED_LIKES_BY_HANDLE[targetLower] || []);
    const likedPosts = items.filter((p) => {
      const set = this.likesByPostId.get(p.id);
      if (set && (set.has(targetLower) || (targetUserId && set.has(targetUserId)))) {
        return true;
      }
      if (seededLikedIds.has(p.id)) {
        return true;
      }
      return false;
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
          if (avatarUrl !== undefined) {
            post.avatarUrl = nextAvatarUrl;
          }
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
            if (avatarUrl !== undefined) {
              c.avatarUrl = nextAvatarUrl;
            }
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
