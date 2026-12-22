import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import type { WatchVideo } from "../shared/types.js";
import { formatBytesCompact } from "./billing.js";

/**
 * Live Watch Service: hydrates real live SolTube & Forever Magnet MVs from
 * https://gateway.solanainternet.com/media/<sourceSig> with clean consumer metadata
 * (zero crypto jargon, zero em-dashes or en-dashes) and resilient fallback.
 * Also serves GET /api/watch/stream/:id (HTTP 200 & 206 Range) and
 * GET /api/watch/poster/:id using optional FOREVER_VIDEO_DIR or gateway proxy fallback.
 */

export function getGatewayBaseUrl(): string {
  const configured = process.env.IQ_GATEWAY_URL;
  if (configured && configured.trim().length > 0) {
    return configured.trim().replace(/\/+$/, "");
  }
  return "https://gateway.solanainternet.com";
}

export const FOREVER_MAGNET_TABLE_URL =
  "https://gateway.solanainternet.com/table/H1jcnTCaMhN6fsT81QyvpBLiNfXeeGn8j2LGTNHsd3f4/rows?limit=100";
export const SOLTUBE_TABLE_URL =
  "https://gateway.solanainternet.com/table/DUBycn9gVgKcptCKSWmVAUjBRuaVW9T5h8ja6ZsAouXz/rows?limit=50";
export const GATEWAY_MEDIA_BASE = "https://gateway.solanainternet.com/media";
export const IQ_PLEX_URL = "http://127.0.0.1:4185/";

const CACHE_TTL_MS = 5 * 60 * 1000;
const SAFE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{3,128}$/;

export interface VerifiedLocalVideoMapping {
  sourceSig: string;
  slug: string;
  fileName: string;
  posterFile?: string;
  artist: string;
  title: string;
  durationSec: number;
  durationLabel: string;
  resolution: string;
  matchPattern: RegExp;
}

export const VERIFIED_LOCAL_VIDEO_MAPPINGS: VerifiedLocalVideoMapping[] = [
  {
    sourceSig:
      "4b4sBM1JFHhrZKMHuJ8dPJWzxZRsRLx9uncb4nuttoifQ7hn63D7h6gjRGf7tWbs9baec5nnVd6s1iT4U4bve1VT",
    slug: "newjeans-supernatural",
    fileName: "newjeans-supernatural-pt1__1080p-h264.mp4",
    posterFile: "newjeans-supernatural-pt1.webp",
    artist: "NewJeans",
    title: "Supernatural (Official MV Part 1)",
    durationSec: 191,
    durationLabel: "3:11",
    resolution: "1080p",
    matchPattern: /newjeans.*supernatural|supernatural.*newjeans/i,
  },
  {
    sourceSig:
      "9neUZt8VhvWBaQZUKUf5KJcgWRWBexD4EDYrqj7Nv5SPNZ5sGqaM7kUyotpnFGQenCjBL2FuGbkHnAR3WXHNRVE",
    slug: "illit-not-cute-anymore",
    fileName: "illit-not-cute-anymore__1080p-h264.mp4",
    posterFile: "illit-not-cute-anymore.webp",
    artist: "ILLIT",
    title: "NOT CUTE ANYMORE (Official MV)",
    durationSec: 147,
    durationLabel: "2:27",
    resolution: "1080p",
    matchPattern: /illit.*not\s*cute|not\s*cute.*illit/i,
  },
  {
    sourceSig:
      "5HeNsu3jfb9cikWMbcCVdngeZmjnLkfPheRjoqmzwpbMPWB7iNTXf5BW42GWchk3zFutRzNfys7yJC9GjekJNGVa",
    slug: "tool-schism",
    fileName: "tool-schism__h264-universal.mp4",
    posterFile: "tool-schism.webp",
    artist: "TOOL",
    title: "Schism (Official MV)",
    durationSec: 446,
    durationLabel: "7:26",
    resolution: "480p",
    matchPattern: /tool.*schism|schism.*tool/i,
  },
  {
    sourceSig:
      "5U76aZa8RrdssQeV97n2RhW1QaSbSC5pvsJHjgiatYJa48UQEKoq1ZYQxYTSpQhRei5Kq4hskySHTj4xwwW4hvaD",
    slug: "pokemon-first-movie-1998",
    fileName: "pokemon-first-movie-1998__352p-h264.mp4",
    artist: "Pokemon",
    title: "The First Movie (1998)",
    durationSec: 4500,
    durationLabel: "75:00",
    resolution: "HD",
    matchPattern: /pokemon.*(first\s*movie|1998)/i,
  },
  {
    sourceSig:
      "2A4ey3od2ViCGpvGAiqSjhxcQ4qmhEXCrD5PR84g2hLuDKaKdhRSd3CRE1fgHEL4Hf6NETq56wYszuLxrjhWLbsb",
    slug: "illit-youre-under-arrest",
    fileName: "illit-youre-under-arrest__1080p-h264.mp4",
    artist: "ILLIT",
    title: "You're Under Arrest (Official MV)",
    durationSec: 189,
    durationLabel: "3:09",
    resolution: "1080p",
    matchPattern: /illit.*under\s*arrest|under\s*arrest.*illit/i,
  },
  {
    sourceSig:
      "4o9oihBRp9ebCp3sGHqKSYTRwMPV93hCdERAakAfGkwjBeKUNtU5PuYzhfRBGY8YQbp1vND3ret1Dri6r3jywr5H",
    slug: "caramelldansen-hd",
    fileName: "caramelldansen-hd-h264-5mb.mp4",
    artist: "Caramella Girls",
    title: "Caramelldansen HD (Swedish Original)",
    durationSec: 175,
    durationLabel: "2:55",
    resolution: "720p",
    matchPattern: /caramell/i,
  },
];

function stripDashes(text: string): string {
  return text.replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim();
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
  const clean = stripDashes(rawTitle).replace(/\.mp4$/i, "").trim();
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
  return { artist: "Forever Archive", title: clean };
}

function isLowQualityTestTitle(rawTitle: string): boolean {
  return /\b(shit|fixtheaudio|testupload|asdf)\b/i.test(rawTitle) || /shit$/i.test(rawTitle);
}

function hueFromSig(sig: string): number {
  let acc = 0;
  for (let i = 0; i < sig.length; i += 1) {
    acc = (acc * 31 + sig.charCodeAt(i)) % 360;
  }
  return acc;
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
    // Suffix byte range: bytes=-500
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

// Verified live signatures from gateway.solanainternet.com used as resilient fallback
// if the machine is momentarily offline or gateway times out.
export const VERIFIED_LIVE_FALLBACK: WatchVideo[] = [
  {
    id: "4b4sBM1JFHhrZKMHuJ8dPJWzxZRsRLx9uncb4nuttoifQ7hn63D7h6gjRGf7tWbs9baec5nnVd6s1iT4U4bve1VT",
    title: "Supernatural (Official MV Part 1)",
    artist: "NewJeans",
    category: "Music Video",
    durationSec: 191,
    durationLabel: "3:11",
    resolution: "1080p",
    sizeBytes: 36930885,
    sizeLabel: "35.2 MB",
    mime: "video/mp4",
    streamUrl: `${GATEWAY_MEDIA_BASE}/4b4sBM1JFHhrZKMHuJ8dPJWzxZRsRLx9uncb4nuttoifQ7hn63D7h6gjRGf7tWbs9baec5nnVd6s1iT4U4bve1VT`,
    localStreamUrl:
      "/api/watch/stream/4b4sBM1JFHhrZKMHuJ8dPJWzxZRsRLx9uncb4nuttoifQ7hn63D7h6gjRGf7tWbs9baec5nnVd6s1iT4U4bve1VT",
    posterUrl:
      "/api/watch/poster/4b4sBM1JFHhrZKMHuJ8dPJWzxZRsRLx9uncb4nuttoifQ7hn63D7h6gjRGf7tWbs9baec5nnVd6s1iT4U4bve1VT",
    accentHue: 214,
    savedForever: true,
    publishedAt: "2026-12-20T12:00:00.000Z",
    provenance: {
      sourceSig:
        "4b4sBM1JFHhrZKMHuJ8dPJWzxZRsRLx9uncb4nuttoifQ7hn63D7h6gjRGf7tWbs9baec5nnVd6s1iT4U4bve1VT",
      soltubeTx:
        "52Lwa96qsbcvbdfzPVe9pZBdqg7ogsqDjHovgopyRf4Qzz8zi7aopKaJda7RzwrFzMtryfWwFtjLuVdDXwhKASeZ",
      magnetTx:
        "4R8SnfdLs8bpgJMi3jDnqvGuxDB8zCNSEx2h4U6MxL6c2UXiycjqhsJcE89pp1y8ig3vmSZfaGpeyenvwR1DKreq",
    },
  },
  {
    id: "9neUZt8VhvWBaQZUKUf5KJcgWRWBexD4EDYrqj7Nv5SPNZ5sGqaM7kUyotpnFGQenCjBL2FuGbkHnAR3WXHNRVE",
    title: "NOT CUTE ANYMORE (Official MV)",
    artist: "ILLIT",
    category: "Music Video",
    durationSec: 147,
    durationLabel: "2:27",
    resolution: "1080p",
    sizeBytes: 22399321,
    sizeLabel: "21.4 MB",
    mime: "video/mp4",
    streamUrl: `${GATEWAY_MEDIA_BASE}/9neUZt8VhvWBaQZUKUf5KJcgWRWBexD4EDYrqj7Nv5SPNZ5sGqaM7kUyotpnFGQenCjBL2FuGbkHnAR3WXHNRVE`,
    localStreamUrl:
      "/api/watch/stream/9neUZt8VhvWBaQZUKUf5KJcgWRWBexD4EDYrqj7Nv5SPNZ5sGqaM7kUyotpnFGQenCjBL2FuGbkHnAR3WXHNRVE",
    posterUrl:
      "/api/watch/poster/9neUZt8VhvWBaQZUKUf5KJcgWRWBexD4EDYrqj7Nv5SPNZ5sGqaM7kUyotpnFGQenCjBL2FuGbkHnAR3WXHNRVE",
    accentHue: 332,
    savedForever: true,
    publishedAt: "2026-12-20T11:55:00.000Z",
    provenance: {
      sourceSig:
        "9neUZt8VhvWBaQZUKUf5KJcgWRWBexD4EDYrqj7Nv5SPNZ5sGqaM7kUyotpnFGQenCjBL2FuGbkHnAR3WXHNRVE",
      soltubeTx:
        "4CFpyS4cWaZUFWPWUisYpgmb2g3m64AeQY8vSN7TL4S3uyBkeejVsY2n4zhnqy18JoxnRyGwA9efKqg8ZZFt19up",
      magnetTx:
        "2DoAPGXgtvtA8vZeEJoktwwD2wiHQmvke89KeFt6yvH7UYY6sssYDXHXWNzLJbmtQPHq3qGcV4ub45GnFiy1wL43",
    },
  },
  {
    id: "5HeNsu3jfb9cikWMbcCVdngeZmjnLkfPheRjoqmzwpbMPWB7iNTXf5BW42GWchk3zFutRzNfys7yJC9GjekJNGVa",
    title: "Schism (Official MV)",
    artist: "TOOL",
    category: "Music Video",
    durationSec: 446,
    durationLabel: "7:26",
    resolution: "480p",
    sizeBytes: 16214740,
    sizeLabel: "15.5 MB",
    mime: "video/mp4",
    streamUrl: `${GATEWAY_MEDIA_BASE}/5HeNsu3jfb9cikWMbcCVdngeZmjnLkfPheRjoqmzwpbMPWB7iNTXf5BW42GWchk3zFutRzNfys7yJC9GjekJNGVa`,
    localStreamUrl:
      "/api/watch/stream/5HeNsu3jfb9cikWMbcCVdngeZmjnLkfPheRjoqmzwpbMPWB7iNTXf5BW42GWchk3zFutRzNfys7yJC9GjekJNGVa",
    posterUrl:
      "/api/watch/poster/5HeNsu3jfb9cikWMbcCVdngeZmjnLkfPheRjoqmzwpbMPWB7iNTXf5BW42GWchk3zFutRzNfys7yJC9GjekJNGVa",
    accentHue: 28,
    savedForever: true,
    publishedAt: "2026-12-20T11:50:00.000Z",
    provenance: {
      sourceSig:
        "5HeNsu3jfb9cikWMbcCVdngeZmjnLkfPheRjoqmzwpbMPWB7iNTXf5BW42GWchk3zFutRzNfys7yJC9GjekJNGVa",
      soltubeTx:
        "4kU3azBD4Zvcs98aNi9xLQLeMnWgfQpmqpM28GDwVkdRKvX4ZFpU2uhUBiu7wGqCMarXw4ycQSYv5ESxpVd1dnmZ",
      magnetTx:
        "63SZyyf5z3wUsUcYZX9yEdzi3GY2TFQydc3t533qie88uNcUMidrHgimqkVcyVwpE48sGhocu8HHVoSTeNtcCwTC",
    },
  },
  {
    id: "5U76aZa8RrdssQeV97n2RhW1QaSbSC5pvsJHjgiatYJa48UQEKoq1ZYQxYTSpQhRei5Kq4hskySHTj4xwwW4hvaD",
    title: "The First Movie (1998)",
    artist: "Pokemon",
    category: "Film",
    durationSec: 4500,
    durationLabel: "75:00",
    resolution: "HD",
    sizeBytes: 95421303,
    sizeLabel: "91.0 MB",
    mime: "video/mp4",
    streamUrl: `${GATEWAY_MEDIA_BASE}/5U76aZa8RrdssQeV97n2RhW1QaSbSC5pvsJHjgiatYJa48UQEKoq1ZYQxYTSpQhRei5Kq4hskySHTj4xwwW4hvaD`,
    localStreamUrl:
      "/api/watch/stream/5U76aZa8RrdssQeV97n2RhW1QaSbSC5pvsJHjgiatYJa48UQEKoq1ZYQxYTSpQhRei5Kq4hskySHTj4xwwW4hvaD",
    posterUrl:
      "/api/watch/poster/5U76aZa8RrdssQeV97n2RhW1QaSbSC5pvsJHjgiatYJa48UQEKoq1ZYQxYTSpQhRei5Kq4hskySHTj4xwwW4hvaD",
    accentHue: 46,
    savedForever: true,
    publishedAt: "2026-12-12T18:10:00.000Z",
    provenance: {
      sourceSig:
        "5U76aZa8RrdssQeV97n2RhW1QaSbSC5pvsJHjgiatYJa48UQEKoq1ZYQxYTSpQhRei5Kq4hskySHTj4xwwW4hvaD",
      magnetTx:
        "3QN3poFxf2D8dWr2eFq8uNmmEzKfX5v4daSh36xgzLTC7zuAP3UcPHBjNqXPBGwbctPyKHpBb2qh9jLwPoNz5yLE",
    },
  },
  {
    id: "2A4ey3od2ViCGpvGAiqSjhxcQ4qmhEXCrD5PR84g2hLuDKaKdhRSd3CRE1fgHEL4Hf6NETq56wYszuLxrjhWLbsb",
    title: "You're Under Arrest (Official MV)",
    artist: "ILLIT",
    category: "Music Video",
    durationSec: 189,
    durationLabel: "3:09",
    resolution: "1080p",
    sizeBytes: 25720185,
    sizeLabel: "24.5 MB",
    mime: "video/mp4",
    streamUrl: `${GATEWAY_MEDIA_BASE}/2A4ey3od2ViCGpvGAiqSjhxcQ4qmhEXCrD5PR84g2hLuDKaKdhRSd3CRE1fgHEL4Hf6NETq56wYszuLxrjhWLbsb`,
    localStreamUrl:
      "/api/watch/stream/2A4ey3od2ViCGpvGAiqSjhxcQ4qmhEXCrD5PR84g2hLuDKaKdhRSd3CRE1fgHEL4Hf6NETq56wYszuLxrjhWLbsb",
    posterUrl:
      "/api/watch/poster/2A4ey3od2ViCGpvGAiqSjhxcQ4qmhEXCrD5PR84g2hLuDKaKdhRSd3CRE1fgHEL4Hf6NETq56wYszuLxrjhWLbsb",
    accentHue: 286,
    savedForever: true,
    publishedAt: "2026-12-12T18:12:00.000Z",
    provenance: {
      sourceSig:
        "2A4ey3od2ViCGpvGAiqSjhxcQ4qmhEXCrD5PR84g2hLuDKaKdhRSd3CRE1fgHEL4Hf6NETq56wYszuLxrjhWLbsb",
      magnetTx:
        "4X8S3kzYZAf7TEvCnyrzZkqpWXLELb87Ym45faSBnULDW49MCmvXV31jxyVyYQiJEVDMEADyXdpNXhJLNMRHqHN2",
    },
  },
  {
    id: "4o9oihBRp9ebCp3sGHqKSYTRwMPV93hCdERAakAfGkwjBeKUNtU5PuYzhfRBGY8YQbp1vND3ret1Dri6r3jywr5H",
    title: "Caramelldansen HD (Swedish Original)",
    artist: "Caramella Girls",
    category: "Music Video",
    durationSec: 175,
    durationLabel: "2:55",
    resolution: "720p",
    sizeBytes: 26642898,
    sizeLabel: "25.4 MB",
    mime: "video/mp4",
    streamUrl: `${GATEWAY_MEDIA_BASE}/4o9oihBRp9ebCp3sGHqKSYTRwMPV93hCdERAakAfGkwjBeKUNtU5PuYzhfRBGY8YQbp1vND3ret1Dri6r3jywr5H`,
    localStreamUrl:
      "/api/watch/stream/4o9oihBRp9ebCp3sGHqKSYTRwMPV93hCdERAakAfGkwjBeKUNtU5PuYzhfRBGY8YQbp1vND3ret1Dri6r3jywr5H",
    posterUrl:
      "/api/watch/poster/4o9oihBRp9ebCp3sGHqKSYTRwMPV93hCdERAakAfGkwjBeKUNtU5PuYzhfRBGY8YQbp1vND3ret1Dri6r3jywr5H",
    accentHue: 185,
    savedForever: true,
    publishedAt: "2026-12-19T14:00:00.000Z",
    provenance: {
      sourceSig:
        "4o9oihBRp9ebCp3sGHqKSYTRwMPV93hCdERAakAfGkwjBeKUNtU5PuYzhfRBGY8YQbp1vND3ret1Dri6r3jywr5H",
      soltubeTx:
        "3VUsicGoTmj4BX1iH8mJgchKo3AjFvDx6HjMjkoMXzVdEtfJg7qnopVL9V9azdmtbTvaXj6ZDtenB7wTHGm2DcX",
    },
  },
];

interface SolTubeRow {
  __blockTime?: number;
  __txSignature?: string;
  title?: string;
  src?: string;
  dur?: number;
  res?: number;
  size?: number;
  poster?: string;
}

interface MagnetRow {
  __blockTime?: number;
  __txSignature?: string;
  body?: string;
}

export class WatchService {
  private readonly explicitVideoDir?: string | null;
  private cachedVideos: WatchVideo[] | null = null;
  private cachedSource: "live-gateway" | "cached-fallback" = "cached-fallback";
  private lastFetchedAt = 0;
  private gatewayReachable = false;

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

  public findMappingForId(id: string): VerifiedLocalVideoMapping | null {
    const direct = VERIFIED_LOCAL_VIDEO_MAPPINGS.find(
      (m) => m.sourceSig === id || m.slug === id.toLowerCase(),
    );
    if (direct) return direct;

    const cached = (this.cachedVideos || VERIFIED_LIVE_FALLBACK).find((v) => v.id === id);
    if (cached) {
      const combined = `${cached.artist} ${cached.title}`;
      const matched = VERIFIED_LOCAL_VIDEO_MAPPINGS.find((m) => m.matchPattern.test(combined));
      if (matched) return matched;
    }
    return null;
  }

  public resolveLocalVideoPath(id: string): string | null {
    if (!SAFE_VIDEO_ID_RE.test(id)) return null;
    const videoDir = this.getVideoDir();
    if (!videoDir) return null;

    const mapping = this.findMappingForId(id);
    if (!mapping) return null;

    const resolvedBase = path.resolve(videoDir);
    const candidate = path.resolve(resolvedBase, mapping.fileName);
    if (!candidate.startsWith(resolvedBase + path.sep)) return null;
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return candidate;
    } catch {
      return null;
    }
    return null;
  }

  public resolveLocalPosterPath(id: string): string | null {
    if (!SAFE_VIDEO_ID_RE.test(id)) return null;
    const videoDir = this.getVideoDir();
    if (!videoDir) return null;

    const mapping = this.findMappingForId(id);
    if (!mapping?.posterFile) return null;

    const resolvedBase = path.resolve(videoDir, "posters");
    const candidate = path.resolve(resolvedBase, mapping.posterFile);
    if (!candidate.startsWith(resolvedBase + path.sep)) return null;
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return candidate;
    } catch {
      return null;
    }
    return null;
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
      const stat = fs.statSync(localPath);
      const fileSize = stat.size;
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
        const chunkSize = parsed.end - parsed.start + 1;
        res.statusCode = 206;
        res.setHeader("Content-Range", `bytes ${parsed.start}-${parsed.end}/${fileSize}`);
        res.setHeader("Content-Length", String(chunkSize));
        if (method === "HEAD") {
          res.end();
          return;
        }
        const stream = fs.createReadStream(localPath, {
          start: parsed.start,
          end: parsed.end,
        });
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

    // Fallback: proxy directly from configured IQ_GATEWAY_URL forwarding Range headers
    const mapping = this.findMappingForId(id);
    const upstreamId = mapping ? mapping.sourceSig : id;
    const upstreamUrl = `${getGatewayBaseUrl()}/media/${encodeURIComponent(upstreamId)}`;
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
      if (method === "HEAD") {
        res.end();
        return;
      }
      res.end(buf);
      return;
    }

    const cachedVideo = (this.cachedVideos || VERIFIED_LIVE_FALLBACK).find((v) => v.id === id);
    if (cachedVideo?.posterDataUrl) {
      const m = cachedVideo.posterDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (m) {
        const buf = Buffer.from(m[2], "base64");
        res.statusCode = 200;
        res.setHeader("Content-Type", m[1]);
        res.setHeader("Content-Length", String(buf.length));
        res.setHeader("Cache-Control", "public, max-age=86400");
        if (method === "HEAD") {
          res.end();
          return;
        }
        res.end(buf);
        return;
      }
    }

    const mapping = this.findMappingForId(id);
    const meta = cachedVideo || mapping;
    if (!meta) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Poster not found" }));
      return;
    }

    // Minimal crisp monochrome OLED dark poster fallback SVG
    const artist = escapeXml(meta.artist);
    const title = escapeXml(meta.title);
    const resLabel = escapeXml(meta.resolution);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
  <defs>
    <radialGradient id="g" cx="50%" cy="35%" r="70%">
      <stop offset="0%" stop-color="#1c1c20"/>
      <stop offset="100%" stop-color="#050506"/>
    </radialGradient>
  </defs>
  <rect width="640" height="360" fill="url(#g)"/>
  <rect x="20" y="20" width="600" height="320" rx="18" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>
  <text x="42" y="64" fill="rgba(255,255,255,0.45)" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="13" font-weight="600" letter-spacing="1.4">${resLabel}</text>
  <text x="42" y="274" fill="rgba(255,255,255,0.62)" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="18" font-weight="500">${artist}</text>
  <text x="42" y="308" fill="#f5f5f7" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="26" font-weight="700">${title}</text>
</svg>`;
    const buf = Buffer.from(svg, "utf8");
    res.statusCode = 200;
    res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Cache-Control", "public, max-age=3600");
    if (method === "HEAD") {
      res.end();
      return;
    }
    res.end(buf);
  }

  public async getWatchCatalog(forceRefresh = false): Promise<{
    videos: WatchVideo[];
    musicLibraryUrl: string;
    source: "live-gateway" | "cached-fallback";
    updatedAt: string;
  }> {
    const now = Date.now();
    if (!forceRefresh && this.cachedVideos && now - this.lastFetchedAt < CACHE_TTL_MS) {
      return {
        videos: this.cachedVideos,
        musicLibraryUrl: IQ_PLEX_URL,
        source: this.cachedSource,
        updatedAt: new Date(this.lastFetchedAt).toISOString(),
      };
    }

    try {
      const gatewayBase = getGatewayBaseUrl();
      const soltubeUrl = `${gatewayBase}/table/DUBycn9gVgKcptCKSWmVAUjBRuaVW9T5h8ja6ZsAouXz/rows?limit=50`;
      const magnetUrl = `${gatewayBase}/table/H1jcnTCaMhN6fsT81QyvpBLiNfXeeGn8j2LGTNHsd3f4/rows?limit=100`;
      const mediaBase = `${gatewayBase}/media`;
      const [soltubeRes, magnetRes] = await Promise.all([
        fetch(soltubeUrl, { signal: AbortSignal.timeout(6500) }).then((r) =>
          r.ok ? r.json() : null,
        ),
        fetch(magnetUrl, { signal: AbortSignal.timeout(6500) }).then((r) =>
          r.ok ? r.json() : null,
        ),
      ]);

      const bySig = new Map<string, WatchVideo>();

      const soltubeRows = Array.isArray((soltubeRes as { rows?: SolTubeRow[] } | null)?.rows)
        ? (soltubeRes as { rows: SolTubeRow[] }).rows
        : [];

      const seenTitleKeys = new Set<string>();

      for (const row of soltubeRows) {
        if (!row.src || typeof row.src !== "string" || row.src.length < 32) continue;
        // Skip tiny broken test uploads under 2 MB or noisy test titles so Watch shelf stays crisp
        if (typeof row.size === "number" && row.size < 2_000_000) continue;
        if (typeof row.title === "string" && isLowQualityTestTitle(row.title)) continue;
        const { artist, title } = parseArtistAndTitle(row.title || "Untitled Video");
        const titleKey = `${artist.toLowerCase()}::${title.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
        if (seenTitleKeys.has(titleKey)) continue;
        seenTitleKeys.add(titleKey);
        const dur = typeof row.dur === "number" ? row.dur : null;
        const sizeBytes = typeof row.size === "number" ? row.size : 0;
        const resLabel = typeof row.res === "number" && row.res > 0 ? `${row.res}p` : "HD";
        const publishedAt =
          typeof row.__blockTime === "number" && row.__blockTime > 0
            ? new Date(row.__blockTime * 1000).toISOString()
            : new Date().toISOString();

        bySig.set(row.src, {
          id: row.src,
          title,
          artist,
          category: /movie|film|1998/i.test(title) ? "Film" : "Music Video",
          durationSec: dur,
          durationLabel: formatDuration(dur),
          resolution: resLabel,
          sizeBytes,
          sizeLabel: sizeBytes > 0 ? formatBytesCompact(sizeBytes) : "Stream",
          mime: "video/mp4",
          streamUrl: `${mediaBase}/${row.src}`,
          localStreamUrl: `/api/watch/stream/${row.src}`,
          posterUrl: `/api/watch/poster/${row.src}`,
          posterDataUrl:
            typeof row.poster === "string" && row.poster.startsWith("data:image/")
              ? row.poster
              : undefined,
          accentHue: hueFromSig(row.src),
          savedForever: true,
          publishedAt,
          provenance: {
            sourceSig: row.src,
            soltubeTx: row.__txSignature,
          },
        });
      }

      const magnetRows = Array.isArray((magnetRes as { rows?: MagnetRow[] } | null)?.rows)
        ? (magnetRes as { rows: MagnetRow[] }).rows
        : [];

      for (const row of magnetRows) {
        if (!row.body || typeof row.body !== "string") continue;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(Buffer.from(row.body, "base64").toString("utf8")) as Record<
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
        if (!sourceSig || sourceSig.length < 32) continue;

        const existing = bySig.get(sourceSig);
        if (existing) {
          existing.provenance.magnetTx = existing.provenance.magnetTx || row.__txSignature;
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
        const isFilm = /movie|film|pokemon/i.test(rawName);
        const publishedAt =
          typeof row.__blockTime === "number" && row.__blockTime > 0
            ? new Date(row.__blockTime * 1000).toISOString()
            : new Date().toISOString();

        bySig.set(sourceSig, {
          id: sourceSig,
          title,
          artist,
          category: isFilm ? "Film" : "Music Video",
          durationSec: isFilm ? 4500 : null,
          durationLabel: isFilm ? "75:00" : "HD",
          resolution: /1080p/i.test(String(parsed.summary || "")) ? "1080p" : "HD",
          sizeBytes: bytes,
          sizeLabel: bytes > 0 ? formatBytesCompact(bytes) : "Stream",
          mime: mime || "video/mp4",
          streamUrl: `${mediaBase}/${sourceSig}`,
          localStreamUrl: `/api/watch/stream/${sourceSig}`,
          posterUrl: `/api/watch/poster/${sourceSig}`,
          accentHue: hueFromSig(sourceSig),
          savedForever: true,
          publishedAt,
          provenance: {
            sourceSig,
            soltubeTx: typeof parsed.soltube === "string" ? parsed.soltube : undefined,
            magnetTx: row.__txSignature,
          },
        });
      }

      if (bySig.size > 0) {
        const list = Array.from(bySig.values());
        this.cachedVideos = list;
        this.cachedSource = "live-gateway";
        this.lastFetchedAt = now;
        this.gatewayReachable = true;
        return {
          videos: list,
          musicLibraryUrl: IQ_PLEX_URL,
          source: "live-gateway",
          updatedAt: new Date(now).toISOString(),
        };
      }
    } catch {
      // Fall through cleanly to verified fallback
    }

    this.cachedVideos = VERIFIED_LIVE_FALLBACK;
    this.cachedSource = "cached-fallback";
    this.lastFetchedAt = now;
    return {
      videos: VERIFIED_LIVE_FALLBACK,
      musicLibraryUrl: IQ_PLEX_URL,
      source: "cached-fallback",
      updatedAt: new Date(now).toISOString(),
    };
  }
}
