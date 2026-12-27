import path from "node:path";
import type {
  AuthSessionView,
  CreatorSubscriptionPriceCents,
  FeedPost,
  FollowToggleResponse,
  ProfileDetailResponse,
  ProfileUpdateRequest,
  StewardAuditEntry,
  UserProfile,
} from "../shared/types.js";
import { isValidX25519PubHex } from "../shared/crypto.js";
import type { AuthService, UserRecord } from "./auth.js";
import { normalizeHandle } from "./auth.js";
import { encodeBase58 } from "./base58.js";
import {
  ALLOWED_SUBSCRIPTION_PRICES_CENTS,
  DEFAULT_SUBSCRIPTION_PRICE_CENTS,
  type CreatorEarningsService,
} from "./earnings.js";
import type { FeedService } from "./feed.js";
import { IQ_CODE_IN_PROGRAM_ID, StewardPolicyEngine } from "./steward.js";
import { readJsonFile, sha256Hex, stripDashes, writeJsonFileAtomic } from "./storage.js";

/**
 * On-Chain Permanent Profiles Service (/api/profiles):
 * - Real user-created profile records only (zero seeded personas or inflated counts).
 * - Profile edits are Steward-signed and persisted cleanly to data/profiles.json.
 */

export interface StoredProfileRecord {
  handle: string;
  displayName: string;
  bio: string;
  location: string;
  website: string;
  avatarHue: number;
  avatarUrl?: string;
  joinedAt: string;
  verifiedPermanent: boolean;
  profileTxSignature: string;
  walletAddress: string;
  dmPublicKeyHex?: string;
  subscriptionsEnabled: boolean;
  subscriptionPriceCents: CreatorSubscriptionPriceCents;
  acceptedTermsAt?: string;
}

const GENERIC_ONCHAIN_NAMES = new Set(["Anonymous", "On-Chain User", "On-Chain Media"]);

function normalizeSubscriptionPrice(raw: unknown): CreatorSubscriptionPriceCents {
  return typeof raw === "number" &&
    ALLOWED_SUBSCRIPTION_PRICES_CENTS.includes(raw as CreatorSubscriptionPriceCents)
    ? (raw as CreatorSubscriptionPriceCents)
    : DEFAULT_SUBSCRIPTION_PRICE_CENTS;
}

const MAX_AVATAR_DATA_BYTES = 280 * 1024;
const SAFE_DATA_IMAGE_AVATAR_RE = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i;

export function validateAvatarUrl(
  raw: unknown,
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "Profile picture must be a valid base64 PNG, JPEG, or WebP image." };
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: true, value: "" };
  }
  if (trimmed.length > 400_000) {
    return { ok: false, error: "Profile picture exceeds the 280 KB size limit." };
  }
  const dataMatch = trimmed.match(SAFE_DATA_IMAGE_AVATAR_RE);
  if (dataMatch) {
    const decoded = Buffer.from(dataMatch[2], "base64");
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
    error: "Profile picture must be a PNG, JPEG, or WebP data image up to 280 KB.",
  };
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return stripDashes(raw).slice(0, maxLen);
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

export class ProfileService {
  private readonly dataFilePath: string | null;
  private readonly auth: AuthService;
  private readonly feed: FeedService;
  private readonly steward: StewardPolicyEngine;
  private readonly earnings?: CreatorEarningsService;
  private readonly profilesByHandle = new Map<string, StoredProfileRecord>();
  private readonly followsByFollower = new Map<string, Set<string>>();

  constructor(
    auth: AuthService,
    feed: FeedService,
    steward: StewardPolicyEngine,
    dataDir?: string,
    earnings?: CreatorEarningsService,
  ) {
    this.auth = auth;
    this.feed = feed;
    this.steward = steward;
    this.earnings = earnings;
    this.dataFilePath = dataDir ? path.join(dataDir, "profiles.json") : null;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const parsed = readJsonFile<{
      profiles?: Record<string, Partial<StoredProfileRecord>>;
      followsByFollower?: Record<string, string[]>;
    }>(this.dataFilePath);
    if (!parsed) return;

    if (parsed.profiles && typeof parsed.profiles === "object") {
      for (const [key, rec] of Object.entries(parsed.profiles)) {
        if (rec && typeof rec.handle === "string") {
          const lowerKey = key.toLowerCase();
          const normalizedRec: StoredProfileRecord = {
            handle: rec.handle,
            displayName: typeof rec.displayName === "string" ? rec.displayName : rec.handle,
            bio: typeof rec.bio === "string" ? rec.bio : "",
            location: typeof rec.location === "string" ? rec.location : "",
            website: typeof rec.website === "string" ? rec.website : "",
            avatarHue: typeof rec.avatarHue === "number" ? rec.avatarHue : 0,
            ...(rec.avatarUrl ? { avatarUrl: rec.avatarUrl } : {}),
            joinedAt: typeof rec.joinedAt === "string" ? rec.joinedAt : new Date().toISOString(),
            verifiedPermanent: Boolean(rec.verifiedPermanent),
            profileTxSignature:
              typeof rec.profileTxSignature === "string" ? rec.profileTxSignature : "",
            walletAddress: typeof rec.walletAddress === "string" ? rec.walletAddress : "",
            ...(isValidX25519PubHex(rec.dmPublicKeyHex)
              ? { dmPublicKeyHex: rec.dmPublicKeyHex.toLowerCase() }
              : {}),
            subscriptionsEnabled: Boolean(rec.subscriptionsEnabled),
            subscriptionPriceCents: normalizeSubscriptionPrice(rec.subscriptionPriceCents),
            ...(typeof rec.acceptedTermsAt === "string" && rec.acceptedTermsAt.trim().length > 0
              ? { acceptedTermsAt: rec.acceptedTermsAt }
              : {}),
          };
          this.profilesByHandle.set(lowerKey, normalizedRec);
          this.feed.syncUserDisplay(
            normalizedRec.handle,
            normalizedRec.displayName,
            normalizedRec.avatarHue,
            normalizedRec.avatarUrl || null,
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
  }

  private persistToDisk(): void {
    writeJsonFileAtomic(this.dataFilePath, {
      profiles: Object.fromEntries(this.profilesByHandle.entries()),
      followsByFollower: Object.fromEntries(
        Array.from(this.followsByFollower.entries()).map(([k, set]) => [k, Array.from(set)]),
      ),
    });
  }

  public ensureProfileForUser(user: UserRecord, acceptedTerms = false): StoredProfileRecord {
    const key = user.handle.toLowerCase();
    const walletAddress = this.auth.getEffectiveSolanaAddress(user);
    const dmPublicKeyHex = this.auth.getEffectiveDmPublicKeyHex(user);
    const validDmKey = isValidX25519PubHex(dmPublicKeyHex) ? dmPublicKeyHex.toLowerCase() : undefined;
    const existing = this.profilesByHandle.get(key);
    if (existing) {
      let dirty = false;
      if (walletAddress && existing.walletAddress !== walletAddress) {
        existing.walletAddress = walletAddress;
        dirty = true;
      }
      if (validDmKey && existing.dmPublicKeyHex !== validDmKey) {
        existing.dmPublicKeyHex = validDmKey;
        dirty = true;
      }
      if (acceptedTerms && !existing.acceptedTermsAt) {
        existing.acceptedTermsAt = new Date().toISOString();
        dirty = true;
      }
      if (dirty) {
        this.persistToDisk();
      }
      this.auth.updateUserProfileMeta(user.userId, {
        displayName: existing.displayName,
        avatarHue: existing.avatarHue,
        ...(existing.avatarUrl !== undefined ? { avatarUrl: existing.avatarUrl || null } : {}),
        ...(existing.acceptedTermsAt ? { acceptedTermsAt: existing.acceptedTermsAt } : {}),
      });
      return existing;
    }

    const acceptedTermsAt = acceptedTerms ? new Date().toISOString() : undefined;
    const created: StoredProfileRecord = {
      handle: user.handle,
      displayName: user.displayName,
      bio: "",
      location: "",
      website: "",
      avatarHue: user.avatarHue,
      ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
      joinedAt: user.createdAt,
      verifiedPermanent: false,
      profileTxSignature: "",
      walletAddress,
      ...(validDmKey ? { dmPublicKeyHex: validDmKey } : {}),
      subscriptionsEnabled: false,
      subscriptionPriceCents: DEFAULT_SUBSCRIPTION_PRICE_CENTS,
      ...(acceptedTermsAt ? { acceptedTermsAt } : {}),
    };
    if (acceptedTermsAt) {
      this.auth.updateUserProfileMeta(user.userId, { acceptedTermsAt });
    }
    this.profilesByHandle.set(key, created);
    this.persistToDisk();
    return created;
  }

  public getPersistedProfile(handleRaw: string): StoredProfileRecord | null {
    const normalized = normalizeHandle(handleRaw);
    if (!normalized) return null;
    return this.profilesByHandle.get(normalized.toLowerCase()) || null;
  }

  public listPersistedProfiles(): StoredProfileRecord[] {
    return Array.from(this.profilesByHandle.values());
  }

  private synthesizeOnChainProfile(
    handle: string,
    authorPosts: FeedPost[],
  ): StoredProfileRecord | null {
    const livePosts = authorPosts.filter((p) => p.provenance.source === "live-gateway");
    if (livePosts.length === 0) return null;

    const namedPost = livePosts.find(
      (p) => p.authorName.trim().length > 0 && !GENERIC_ONCHAIN_NAMES.has(p.authorName.trim()),
    );
    const displayName = namedPost?.authorName || livePosts[0].authorName || handle;
    const sources = Array.from(
      new Set(livePosts.map((p) => p.sourceLabel).filter((s): s is string => Boolean(s))),
    );
    let earliestMs = Date.parse(livePosts[0].createdAt);
    if (!Number.isFinite(earliestMs)) earliestMs = Date.now();
    for (const post of livePosts) {
      const ts = Date.parse(post.createdAt);
      if (Number.isFinite(ts) && ts < earliestMs) {
        earliestMs = ts;
      }
    }

    return {
      handle,
      displayName,
      bio:
        sources.length > 0 ? `On-chain creator on ${sources.join(", ")}.` : "On-chain creator.",
      location: "",
      website: "",
      avatarHue: livePosts[0].avatarHue,
      joinedAt: new Date(earliestMs).toISOString(),
      verifiedPermanent: true,
      profileTxSignature: livePosts[0].provenance.txSignature,
      walletAddress: this.feed.getOnChainAuthorWallet(handle) || "",
      subscriptionsEnabled: false,
      subscriptionPriceCents: DEFAULT_SUBSCRIPTION_PRICE_CENTS,
    };
  }

  public resolveProfile(handleRaw: string): StoredProfileRecord | null {
    const normalized = normalizeHandle(handleRaw);
    if (!normalized) return null;
    const key = normalized.toLowerCase();
    const registeredUser = this.auth.getUserByHandle(normalized);
    if (registeredUser) {
      return this.ensureProfileForUser(registeredUser);
    }
    const persisted = this.profilesByHandle.get(key);
    if (persisted) return persisted;
    return this.synthesizeOnChainProfile(normalized, this.feed.getCachedPostsForAuthor(normalized));
  }

  public async resolveProfileAsync(handleRaw: string): Promise<StoredProfileRecord | null> {
    const sync = this.resolveProfile(handleRaw);
    if (sync) return sync;
    const normalized = normalizeHandle(handleRaw);
    if (!normalized) return null;
    const { posts } = await this.feed.getPostsForProfile(normalized);
    return this.synthesizeOnChainProfile(normalized, posts);
  }

  public getSubscriptionPriceCents(handleRaw: string): CreatorSubscriptionPriceCents {
    const rec = this.resolveProfile(handleRaw);
    return rec ? rec.subscriptionPriceCents : DEFAULT_SUBSCRIPTION_PRICE_CENTS;
  }

  public enableSubscriptionsIfNeeded(user: UserRecord): StoredProfileRecord {
    const rec = this.ensureProfileForUser(user);
    if (!rec.subscriptionsEnabled) {
      rec.subscriptionsEnabled = true;
      this.profilesByHandle.set(user.handle.toLowerCase(), rec);
      this.persistToDisk();
    }
    return rec;
  }

  private countFollowers(targetHandleLower: string): number {
    let count = 0;
    for (const set of this.followsByFollower.values()) {
      if (set.has(targetHandleLower)) count += 1;
    }
    return count;
  }

  private countFollowing(handleLower: string): number {
    return this.followsByFollower.get(handleLower)?.size ?? 0;
  }

  private toPublicProfile(
    rec: StoredProfileRecord,
    postsCount: number,
    viewer?: UserRecord | null,
    isOnChainAuthor = false,
  ): UserProfile {
    const key = rec.handle.toLowerCase();
    const viewerLower = viewer ? viewer.handle.toLowerCase() : null;
    const activeSub =
      viewer && this.earnings ? this.earnings.getActiveSubscription(viewer.handle, rec.handle) : null;
    return {
      handle: rec.handle,
      displayName: rec.displayName,
      bio: rec.bio,
      location: rec.location,
      website: rec.website,
      avatarHue: rec.avatarHue,
      ...(rec.avatarUrl ? { avatarUrl: rec.avatarUrl } : {}),
      joinedAt: rec.joinedAt,
      followersCount: this.countFollowers(key),
      followingCount: this.countFollowing(key),
      postsCount,
      isFollowing: Boolean(viewerLower && this.followsByFollower.get(viewerLower)?.has(key)),
      isOwnProfile: Boolean(viewerLower && viewerLower === key),
      ...(isOnChainAuthor ? { isOnChainAuthor: true } : {}),
      verifiedPermanent: rec.verifiedPermanent,
      profileTxSignature: rec.profileTxSignature,
      walletAddress: rec.walletAddress,
      subscriptionsEnabled: rec.subscriptionsEnabled,
      subscriptionPriceCents: rec.subscriptionPriceCents,
      subscribersCount: this.earnings ? this.earnings.countActiveSubscribers(rec.handle) : 0,
      isSubscribedToCreator: Boolean(activeSub),
      subscriptionExpiresAt: activeSub ? activeSub.expiresAt : null,
      ...(rec.acceptedTermsAt ? { acceptedTermsAt: rec.acceptedTermsAt } : {}),
    };
  }

  public async getProfileDetail(
    handleRaw: string,
    viewer?: UserRecord | null,
  ): Promise<ProfileDetailResponse | null> {
    const normalized = normalizeHandle(handleRaw);
    if (!normalized) return null;
    const key = normalized.toLowerCase();
    const registeredUser = this.auth.getUserByHandle(normalized);
    const localRec = registeredUser
      ? this.ensureProfileForUser(registeredUser)
      : this.profilesByHandle.get(key) || null;

    const { posts, exclusivePosts, mediaPosts, likedPosts } = await this.feed.getPostsForProfile(
      localRec?.handle ?? normalized,
      viewer,
      registeredUser?.userId || null,
    );

    const rec = localRec ?? this.synthesizeOnChainProfile(normalized, posts);
    if (!rec) return null;

    const profile = this.toPublicProfile(rec, posts.length, viewer, !localRec);
    return {
      profile,
      posts,
      exclusivePosts,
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
    const avatarUrlHash = nextAvatarUrl ? sha256Hex(nextAvatarUrl) : "";

    const nextSubscriptionsEnabled =
      input.subscriptionsEnabled !== undefined
        ? Boolean(input.subscriptionsEnabled)
        : rec.subscriptionsEnabled;

    let nextSubscriptionPriceCents = rec.subscriptionPriceCents;
    if (input.subscriptionPriceCents !== undefined) {
      if (
        typeof input.subscriptionPriceCents !== "number" ||
        !ALLOWED_SUBSCRIPTION_PRICES_CENTS.includes(input.subscriptionPriceCents)
      ) {
        return {
          ok: false,
          statusCode: 400,
          error: "Invalid subscription price. Choose $2.99 (299), $4.99 (499), or $9.99 (999).",
        };
      }
      nextSubscriptionPriceCents = input.subscriptionPriceCents;
    }

    const canonicalProfilePayload = JSON.stringify({
      type: "iq-profile-v1",
      handle: user.handle,
      displayName: nextDisplayName,
      bio: nextBio,
      location: nextLocation,
      website: nextWebsite,
      avatarHue: nextHue,
      avatarUrlHash,
      subscriptionsEnabled: nextSubscriptionsEnabled,
      subscriptionPriceCents: nextSubscriptionPriceCents,
      updatedAt: new Date().toISOString(),
    });
    const payloadHash = sha256Hex(canonicalProfilePayload);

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

    rec.displayName = nextDisplayName;
    rec.bio = nextBio;
    rec.location = nextLocation;
    rec.website = nextWebsite;
    rec.avatarHue = nextHue;
    rec.avatarUrl = nextAvatarUrl;
    rec.subscriptionsEnabled = nextSubscriptionsEnabled;
    rec.subscriptionPriceCents = nextSubscriptionPriceCents;
    rec.verifiedPermanent = true;
    rec.profileTxSignature = encodeBase58(signed.signature);
    rec.walletAddress = this.auth.getEffectiveSolanaAddress(user) || rec.walletAddress;

    this.profilesByHandle.set(user.handle.toLowerCase(), rec);
    this.auth.updateUserProfileMeta(user.userId, {
      displayName: nextDisplayName,
      avatarHue: nextHue,
      avatarUrl: nextAvatarUrl || null,
    });
    this.feed.syncUserDisplay(user.handle, nextDisplayName, nextHue, nextAvatarUrl || null);
    this.persistToDisk();

    const { posts } = await this.feed.getPostsForProfile(user.handle, user, user.userId);
    return {
      ok: true,
      profile: this.toPublicProfile(rec, posts.length, user),
      session: this.auth.toSessionView(user),
      auditEntry: signed.evaluation.auditEntry,
    };
  }

  public async toggleFollow(
    viewer: UserRecord,
    targetHandleRaw: string,
  ): Promise<
    | ({ ok: true } & FollowToggleResponse)
    | { ok: false; statusCode: number; error: string }
  > {
    const normalized = normalizeHandle(targetHandleRaw);
    if (!normalized) {
      return { ok: false, statusCode: 400, error: "Invalid handle" };
    }
    const targetLower = normalized.toLowerCase();
    const viewerLower = viewer.handle.toLowerCase();
    if (targetLower === viewerLower) {
      return { ok: false, statusCode: 400, error: "You cannot follow your own profile" };
    }

    const rec = await this.resolveProfileAsync(normalized);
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
      followersCount: this.countFollowers(targetLower),
      followingCount: this.countFollowing(targetLower),
    };
  }
}
