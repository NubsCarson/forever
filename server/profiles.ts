import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AuthSessionView,
  FollowToggleResponse,
  ProfileDetailResponse,
  ProfileUpdateRequest,
  StewardAuditEntry,
  UserProfile,
} from "../shared/types.js";
import type { AuthService, UserRecord } from "./auth.js";
import { normalizeHandle, SEEDED_AVATARS_BY_HANDLE } from "./auth.js";
import { encodeBase58 } from "./base58.js";
import type { FeedService } from "./feed.js";
import { IQ_CODE_IN_PROGRAM_ID, StewardPolicyEngine } from "./steward.js";

/**
 * On-Chain Permanent Profiles Service (/api/profiles):
 * - Inspired by IQ Profiles: every handle carries a permanent, Steward-signed profile record
 *   (displayName, bio, location, website, avatarHue, profileTxSignature, walletAddress).
 * - Persists profile edits and follow graphs to data/profiles.json.
 * - Pre-seeds realistic community profiles (@zo, @alex, @blockchan, @mia, @kai) and
 *   auto-provisions a clean profile for every signed-in user.
 */

interface StoredProfileRecord {
  handle: string;
  displayName: string;
  bio: string;
  location: string;
  website: string;
  avatarHue: number;
  avatarUrl?: string;
  joinedAt: string;
  baseFollowersCount: number;
  baseFollowingCount: number;
  verifiedPermanent: boolean;
  profileTxSignature: string;
  walletAddress: string;
}

const MAX_AVATAR_DATA_BYTES = 280 * 1024;
const SAFE_RELATIVE_AVATAR_RE = /^\/avatars\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}\.(webp|png|jpg|jpeg)$/i;
const SAFE_DATA_IMAGE_AVATAR_RE = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i;

export function validateAvatarUrl(
  raw: unknown,
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "Profile picture must be a valid image URL or base64 image." };
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: true, value: "" };
  }
  if (trimmed.includes("..")) {
    return { ok: false, error: "Invalid profile picture path." };
  }
  if (SAFE_RELATIVE_AVATAR_RE.test(trimmed)) {
    return { ok: true, value: trimmed };
  }
  if (trimmed.length > 400_000) {
    return { ok: false, error: "Profile picture exceeds the 280 KB size limit." };
  }
  const dataMatch = trimmed.match(SAFE_DATA_IMAGE_AVATAR_RE);
  if (dataMatch) {
    const b64 = dataMatch[2];
    const decoded = Buffer.from(b64, "base64");
    if (decoded.length === 0) {
      return { ok: false, error: "Profile picture data is empty." };
    }
    if (decoded.length > MAX_AVATAR_DATA_BYTES) {
      return { ok: false, error: "Profile picture exceeds the 280 KB size limit." };
    }
    return { ok: true, value: trimmed };
  }
  return {
    ok: false,
    error: "Profile picture must be a local /avatars/ asset or a PNG, JPEG, or WebP data image up to 280 KB.",
  };
}

interface PersistedProfilesFile {
  profiles: Record<string, StoredProfileRecord>;
  followsByFollower: Record<string, string[]>;
}

function deterministicAddress(seed: string): string {
  const bytes = crypto.createHash("sha256").update(`iq-profile-addr:${seed}`).digest();
  return encodeBase58(new Uint8Array(bytes));
}

function deterministicSig(seed: string): string {
  const h1 = crypto.createHash("sha256").update(`iq-profile-sig-a:${seed}`).digest();
  const h2 = crypto.createHash("sha256").update(`iq-profile-sig-b:${seed}`).digest();
  return encodeBase58(new Uint8Array(Buffer.concat([h1, h2])));
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u2013\u2014]/g, "-").trim().slice(0, maxLen);
}

function sanitizeWebsite(raw: unknown): string {
  const cleaned = cleanText(raw, 120);
  if (!cleaned) return "";
  if (/^https?:\/\//i.test(cleaned)) {
    return cleaned;
  }
  if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(\/.*)?$/.test(cleaned)) {
    return `https://${cleaned}`;
  }
  return "";
}

const SEEDED_PROFILES: StoredProfileRecord[] = [
  {
    handle: "@zo",
    displayName: "Zo",
    bio: "Building on-chain permanent storage, IQ profiles, and mobile apps that stay yours forever.",
    location: "San Francisco, CA",
    website: "https://solanainternet.com",
    avatarHue: 205,
    avatarUrl: SEEDED_AVATARS_BY_HANDLE["@zo"],
    joinedAt: "2026-08-14T18:00:00.000Z",
    baseFollowersCount: 1284,
    baseFollowingCount: 94,
    verifiedPermanent: true,
    profileTxSignature:
      "4R8SnfdLs8bpgJMi3jDnqvGuxDB8zCNSEx2h4U6MxL6c2UXiycjqhsJcE89pp1y8ig3vmSZfaGpeyenvwR1DKreq",
    walletAddress: deterministicAddress("@zo"),
  },
  {
    handle: "@alex",
    displayName: "Alex",
    bio: "Music collector, midnight playlists, and permanent film notes.",
    location: "Brooklyn, NY",
    website: "",
    avatarHue: 158,
    avatarUrl: SEEDED_AVATARS_BY_HANDLE["@alex"],
    joinedAt: "2026-09-02T14:20:00.000Z",
    baseFollowersCount: 318,
    baseFollowingCount: 142,
    verifiedPermanent: true,
    profileTxSignature:
      "2DoAPGXgtvtA8vZeEJoktwwD2wiHQmvke89KeFt6yvH7UYY6sssYDXHXWNzLJbmtQPHq3qGcV4ub45GnFiy1wL43",
    walletAddress: deterministicAddress("@alex"),
  },
  {
    handle: "@blockchan",
    displayName: "BlockChan Archive",
    bio: "Curated music videos, classic screenings, and permanent community threads.",
    location: "Worldwide",
    website: "https://gateway.solanainternet.com",
    avatarHue: 275,
    avatarUrl: SEEDED_AVATARS_BY_HANDLE["@blockchan"],
    joinedAt: "2026-07-28T09:00:00.000Z",
    baseFollowersCount: 2410,
    baseFollowingCount: 38,
    verifiedPermanent: true,
    profileTxSignature:
      "3QN3poFxf2D8dWr2eFq8uNmmEzKfX5v4daSh36xgzLTC7zuAP3UcPHBjNqXPBGwbctPyKHpBb2qh9jLwPoNz5yLE",
    walletAddress: deterministicAddress("@blockchan"),
  },
  {
    handle: "@mia",
    displayName: "Mia",
    bio: "Film stills, choreography breakdowns, and late-night camera roll notes.",
    location: "Los Angeles, CA",
    website: "",
    avatarHue: 332,
    avatarUrl: SEEDED_AVATARS_BY_HANDLE["@mia"],
    joinedAt: "2026-10-11T21:15:00.000Z",
    baseFollowersCount: 512,
    baseFollowingCount: 186,
    verifiedPermanent: true,
    profileTxSignature:
      "52Lwa96qsbcvbdfzPVe9pZBdqg7ogsqDjHovgopyRf4Qzz8zi7aopKaJda7RzwrFzMtryfWwFtjLuVdDXwhKASeZ",
    walletAddress: deterministicAddress("@mia"),
  },
  {
    handle: "@kai",
    displayName: "Kai",
    bio: "Sound design, visual archives, and favorite mixes preserved forever.",
    location: "Seattle, WA",
    website: "",
    avatarHue: 42,
    avatarUrl: SEEDED_AVATARS_BY_HANDLE["@kai"],
    joinedAt: "2026-10-29T16:40:00.000Z",
    baseFollowersCount: 274,
    baseFollowingCount: 121,
    verifiedPermanent: true,
    profileTxSignature:
      "4CFpyS4cWaZUFWPWUisYpgmb2g3m64AeQY8vSN7TL4S3uyBkeejVsY2n4zhnqy18JoxnRyGwA9efKqg8ZZFt19up",
    walletAddress: deterministicAddress("@kai"),
  },
];

export class ProfileService {
  private readonly dataFilePath: string | null;
  private readonly auth: AuthService;
  private readonly feed: FeedService;
  private readonly steward: StewardPolicyEngine;
  private readonly profilesByHandle = new Map<string, StoredProfileRecord>();
  private readonly followsByFollower = new Map<string, Set<string>>();

  constructor(
    auth: AuthService,
    feed: FeedService,
    steward: StewardPolicyEngine,
    dataDir?: string,
  ) {
    this.auth = auth;
    this.feed = feed;
    this.steward = steward;
    this.dataFilePath = dataDir ? path.join(dataDir, "profiles.json") : null;

    for (const seed of SEEDED_PROFILES) {
      this.profilesByHandle.set(seed.handle.toLowerCase(), { ...seed });
    }
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!this.dataFilePath || !fs.existsSync(this.dataFilePath)) return;
    try {
      const raw = fs.readFileSync(this.dataFilePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedProfilesFile>;
      if (parsed.profiles && typeof parsed.profiles === "object") {
        for (const [key, rec] of Object.entries(parsed.profiles)) {
          if (rec && typeof rec.handle === "string") {
            const lowerKey = key.toLowerCase();
            const hydrated: StoredProfileRecord = {
              ...rec,
              avatarUrl:
                rec.avatarUrl !== undefined
                  ? rec.avatarUrl
                  : SEEDED_AVATARS_BY_HANDLE[lowerKey],
            };
            this.profilesByHandle.set(lowerKey, hydrated);
            this.feed.syncUserDisplay(
              hydrated.handle,
              hydrated.displayName,
              hydrated.avatarHue,
              hydrated.avatarUrl || null,
              false,
            );
          }
        }
      }
      if (parsed.followsByFollower && typeof parsed.followsByFollower === "object") {
        for (const [follower, targets] of Object.entries(parsed.followsByFollower)) {
          if (Array.isArray(targets)) {
            this.followsByFollower.set(
              follower.toLowerCase(),
              new Set(targets.map((t) => String(t).toLowerCase())),
            );
          }
        }
      }
    } catch {
      // Ignore corrupt local profiles.json
    }
  }

  private persistToDisk(): void {
    if (!this.dataFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.dataFilePath), { recursive: true });
      const payload: PersistedProfilesFile = {
        profiles: Object.fromEntries(this.profilesByHandle.entries()),
        followsByFollower: Object.fromEntries(
          Array.from(this.followsByFollower.entries()).map(([k, set]) => [k, Array.from(set)]),
        ),
      };
      const tmpPath = `${this.dataFilePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
      fs.renameSync(tmpPath, this.dataFilePath);
    } catch {
      // Ignore disk write failure in read-only environments
    }
  }

  public ensureProfileForUser(user: UserRecord): StoredProfileRecord {
    const key = user.handle.toLowerCase();
    const vault = this.steward.getVault(user.userId);
    const existing = this.profilesByHandle.get(key);
    if (existing) {
      if (vault && existing.walletAddress !== vault.solanaAddress) {
        existing.walletAddress = vault.solanaAddress;
        this.persistToDisk();
      }
      if (existing.avatarUrl !== undefined) {
        this.auth.updateUserProfileMeta(user.userId, {
          avatarUrl: existing.avatarUrl || null,
        });
      }
      return existing;
    }

    const created: StoredProfileRecord = {
      handle: user.handle,
      displayName: user.displayName,
      bio: "Saving favorite posts, photos, and memories permanently on Forever.",
      location: "",
      website: "",
      avatarHue: user.avatarHue,
      ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
      joinedAt: user.createdAt,
      baseFollowersCount: 1,
      baseFollowingCount: 2,
      verifiedPermanent: true,
      profileTxSignature: deterministicSig(`${user.handle}:${user.createdAt}`),
      walletAddress: vault?.solanaAddress || deterministicAddress(user.handle),
    };
    this.profilesByHandle.set(key, created);
    this.persistToDisk();
    return created;
  }

  public getAvatarUrlForHandle(handleRaw: string): string | undefined {
    const normalized = normalizeHandle(handleRaw);
    if (!normalized) return undefined;
    const key = normalized.toLowerCase();
    const rec = this.profilesByHandle.get(key);
    if (rec) {
      return rec.avatarUrl || undefined;
    }
    const user = this.auth.getUserByHandle(normalized);
    if (user?.avatarUrl) {
      return user.avatarUrl;
    }
    return SEEDED_AVATARS_BY_HANDLE[key];
  }

  private countDynamicFollowers(targetHandleLower: string): number {
    let count = 0;
    for (const set of this.followsByFollower.values()) {
      if (set.has(targetHandleLower)) count += 1;
    }
    return count;
  }

  private countDynamicFollowing(handleLower: string): number {
    return this.followsByFollower.get(handleLower)?.size ?? 0;
  }

  private isFollowingHandle(viewerHandleLower: string | null, targetHandleLower: string): boolean {
    if (!viewerHandleLower) return false;
    return Boolean(this.followsByFollower.get(viewerHandleLower)?.has(targetHandleLower));
  }

  private toPublicProfile(
    rec: StoredProfileRecord,
    postsCount: number,
    viewer?: UserRecord | null,
  ): UserProfile {
    const key = rec.handle.toLowerCase();
    const viewerLower = viewer ? viewer.handle.toLowerCase() : null;
    return {
      handle: rec.handle,
      displayName: rec.displayName,
      bio: rec.bio,
      location: rec.location,
      website: rec.website,
      avatarHue: rec.avatarHue,
      ...(rec.avatarUrl ? { avatarUrl: rec.avatarUrl } : {}),
      joinedAt: rec.joinedAt,
      followersCount: rec.baseFollowersCount + this.countDynamicFollowers(key),
      followingCount: rec.baseFollowingCount + this.countDynamicFollowing(key),
      postsCount,
      isFollowing: this.isFollowingHandle(viewerLower, key),
      isOwnProfile: Boolean(viewerLower && viewerLower === key),
      verifiedPermanent: rec.verifiedPermanent,
      profileTxSignature: rec.profileTxSignature,
      walletAddress: rec.walletAddress,
    };
  }

  public async getProfileDetail(
    handleRaw: string,
    viewer?: UserRecord | null,
  ): Promise<ProfileDetailResponse | null> {
    const normalized = normalizeHandle(handleRaw);
    if (!normalized) return null;
    const key = normalized.toLowerCase();

    let rec = this.profilesByHandle.get(key);
    const registeredUser = this.auth.getUserByHandle(normalized);
    if (!rec && registeredUser) {
      rec = this.ensureProfileForUser(registeredUser);
    } else if (rec && registeredUser) {
      rec = this.ensureProfileForUser(registeredUser);
    }
    if (!rec) return null;

    const isOwnProfile = Boolean(viewer && viewer.handle.toLowerCase() === key);
    const { posts, mediaPosts, likedPosts } = await this.feed.getPostsForProfile(
      rec.handle,
      viewer,
      registeredUser?.userId || null,
      isOwnProfile,
    );

    const profile = this.toPublicProfile(rec, posts.length, viewer);
    return {
      profile,
      posts,
      mediaPosts,
      likedPosts: profile.isOwnProfile ? likedPosts : [],
      likesPrivate: true,
    };
  }

  public async updateMyProfile(
    user: UserRecord,
    input: ProfileUpdateRequest,
  ): Promise<
    | {
        ok: true;
        profile: UserProfile;
        session: AuthSessionView;
        auditEntry: StewardAuditEntry;
      }
    | { ok: false; statusCode: number; error: string }
  > {
    const rec = this.ensureProfileForUser(user);

    const nextDisplayName =
      input.displayName !== undefined ? cleanText(input.displayName, 48) : rec.displayName;
    if (nextDisplayName.length === 0) {
      return { ok: false, statusCode: 400, error: "Display name cannot be empty." };
    }
    const nextBio = input.bio !== undefined ? cleanText(input.bio, 220) : rec.bio;
    const nextLocation =
      input.location !== undefined ? cleanText(input.location, 64) : rec.location;
    const nextWebsite =
      input.website !== undefined ? sanitizeWebsite(input.website) : rec.website;
    const nextHue =
      typeof input.avatarHue === "number" && Number.isFinite(input.avatarHue)
        ? Math.abs(Math.round(input.avatarHue)) % 360
        : rec.avatarHue;

    const avatarCheck = validateAvatarUrl(input.avatarUrl);
    if (!avatarCheck.ok) {
      return { ok: false, statusCode: 400, error: avatarCheck.error };
    }
    const nextAvatarUrl =
      input.avatarUrl !== undefined ? (avatarCheck.value ?? "") : (rec.avatarUrl ?? "");
    const avatarUrlHash = nextAvatarUrl
      ? crypto.createHash("sha256").update(nextAvatarUrl, "utf8").digest("hex")
      : "";

    const canonicalProfilePayload = JSON.stringify({
      type: "iq-profile-v1",
      handle: user.handle,
      displayName: nextDisplayName,
      bio: nextBio,
      location: nextLocation,
      website: nextWebsite,
      avatarHue: nextHue,
      avatarUrlHash,
      updatedAt: new Date().toISOString(),
    });
    const payloadHash = crypto
      .createHash("sha256")
      .update(canonicalProfilePayload, "utf8")
      .digest("hex");

    const signed = await this.steward.signIfAllowed(
      {
        userId: user.userId,
        action: "profile.update",
        programId: IQ_CODE_IN_PROGRAM_ID,
        estimatedRentLamports: 0,
        lamportsTransfer: 0,
        payloadHash,
      },
      new Uint8Array(Buffer.from(canonicalProfilePayload, "utf8")),
    );

    if (!signed.evaluation.allowed || !signed.signature) {
      return {
        ok: false,
        statusCode: 403,
        error: signed.evaluation.reason || "Profile signature denied by Steward policy",
      };
    }

    const profileTxSignature = encodeBase58(signed.signature);
    const vault = this.steward.getVault(user.userId);

    rec.displayName = nextDisplayName;
    rec.bio = nextBio;
    rec.location = nextLocation;
    rec.website = nextWebsite;
    rec.avatarHue = nextHue;
    rec.avatarUrl = nextAvatarUrl;
    rec.profileTxSignature = profileTxSignature;
    if (vault) {
      rec.walletAddress = vault.solanaAddress;
    }

    this.profilesByHandle.set(user.handle.toLowerCase(), rec);
    this.auth.updateUserProfileMeta(user.userId, {
      displayName: nextDisplayName,
      avatarHue: nextHue,
      avatarUrl: nextAvatarUrl || null,
    });
    this.feed.syncUserDisplay(
      user.handle,
      nextDisplayName,
      nextHue,
      nextAvatarUrl || null,
    );
    this.persistToDisk();

    const { posts } = await this.feed.getPostsForProfile(user.handle, user, user.userId);
    const session = this.auth.toSessionView(user);

    return {
      ok: true,
      profile: this.toPublicProfile(rec, posts.length, user),
      session,
      auditEntry: signed.evaluation.auditEntry,
    };
  }

  public toggleFollow(
    viewer: UserRecord,
    targetHandleRaw: string,
  ):
    | ({ ok: true } & FollowToggleResponse)
    | { ok: false; statusCode: number; error: string } {
    const normalized = normalizeHandle(targetHandleRaw);
    if (!normalized) {
      return { ok: false, statusCode: 400, error: "Invalid handle" };
    }
    const targetLower = normalized.toLowerCase();
    const viewerLower = viewer.handle.toLowerCase();
    if (targetLower === viewerLower) {
      return { ok: false, statusCode: 400, error: "You cannot follow your own profile" };
    }

    let rec = this.profilesByHandle.get(targetLower);
    const registeredTarget = this.auth.getUserByHandle(normalized);
    if (!rec && registeredTarget) {
      rec = this.ensureProfileForUser(registeredTarget);
    }
    if (!rec) {
      return { ok: false, statusCode: 404, error: "Profile not found" };
    }

    let followSet = this.followsByFollower.get(viewerLower);
    if (!followSet) {
      followSet = new Set<string>();
      this.followsByFollower.set(viewerLower, followSet);
    }

    let isFollowing: boolean;
    if (followSet.has(targetLower)) {
      followSet.delete(targetLower);
      isFollowing = false;
    } else {
      followSet.add(targetLower);
      isFollowing = true;
    }

    this.persistToDisk();

    return {
      ok: true,
      handle: rec.handle,
      isFollowing,
      followersCount: rec.baseFollowersCount + this.countDynamicFollowers(targetLower),
      followingCount: rec.baseFollowingCount + this.countDynamicFollowing(targetLower),
    };
  }
}
