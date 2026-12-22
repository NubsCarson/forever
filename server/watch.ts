import type { WatchVideo } from "../shared/types.js";
import { formatBytesCompact } from "./billing.js";

/**
 * Live Watch Service: hydrates real live SolTube & Forever Magnet MVs from
 * https://gateway.solanainternet.com/media/<sourceSig> with clean consumer metadata
 * (zero crypto jargon, zero em-dashes or en-dashes) and resilient fallback.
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

function stripDashes(text: string): string {
  return text.replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim();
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

// Verified live signatures from gateway.solanainternet.com used as resilient fallback
// if the machine is momentarily offline or gateway times out.
const VERIFIED_LIVE_FALLBACK: WatchVideo[] = [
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
    accentHue: 214,
    savedForever: true,
    publishedAt: "2026-12-20T12:00:00.000Z",
    provenance: {
      sourceSig: "4b4sBM1JFHhrZKMHuJ8dPJWzxZRsRLx9uncb4nuttoifQ7hn63D7h6gjRGf7tWbs9baec5nnVd6s1iT4U4bve1VT",
      soltubeTx: "52Lwa96qsbcvbdfzPVe9pZBdqg7ogsqDjHovgopyRf4Qzz8zi7aopKaJda7RzwrFzMtryfWwFtjLuVdDXwhKASeZ",
      magnetTx: "4R8SnfdLs8bpgJMi3jDnqvGuxDB8zCNSEx2h4U6MxL6c2UXiycjqhsJcE89pp1y8ig3vmSZfaGpeyenvwR1DKreq",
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
    accentHue: 332,
    savedForever: true,
    publishedAt: "2026-12-20T11:55:00.000Z",
    provenance: {
      sourceSig: "9neUZt8VhvWBaQZUKUf5KJcgWRWBexD4EDYrqj7Nv5SPNZ5sGqaM7kUyotpnFGQenCjBL2FuGbkHnAR3WXHNRVE",
      soltubeTx: "4CFpyS4cWaZUFWPWUisYpgmb2g3m64AeQY8vSN7TL4S3uyBkeejVsY2n4zhnqy18JoxnRyGwA9efKqg8ZZFt19up",
      magnetTx: "2DoAPGXgtvtA8vZeEJoktwwD2wiHQmvke89KeFt6yvH7UYY6sssYDXHXWNzLJbmtQPHq3qGcV4ub45GnFiy1wL43",
    },
  },
  {
    id: "2A4ey3od2ViCGpvGAiqSjhxcQ4qmhEXCrD5PR84g2hLuDKaKdhRSd3CRE1fgHEL4Hf6NETq56wYszuLxrjhWLbsb",
    title: "You're Under Arrest (Official MV)",
    artist: "ILLIT",
    category: "Music Video",
    durationSec: 185,
    durationLabel: "3:05",
    resolution: "1080p",
    sizeBytes: 25720185,
    sizeLabel: "24.5 MB",
    mime: "video/mp4",
    streamUrl: `${GATEWAY_MEDIA_BASE}/2A4ey3od2ViCGpvGAiqSjhxcQ4qmhEXCrD5PR84g2hLuDKaKdhRSd3CRE1fgHEL4Hf6NETq56wYszuLxrjhWLbsb`,
    accentHue: 286,
    savedForever: true,
    publishedAt: "2026-12-12T18:12:00.000Z",
    provenance: {
      sourceSig: "2A4ey3od2ViCGpvGAiqSjhxcQ4qmhEXCrD5PR84g2hLuDKaKdhRSd3CRE1fgHEL4Hf6NETq56wYszuLxrjhWLbsb",
      magnetTx: "4X8S3kzYZAf7TEvCnyrzZkqpWXLELb87Ym45faSBnULDW49MCmvXV31jxyVyYQiJEVDMEADyXdpNXhJLNMRHqHN2",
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
    accentHue: 28,
    savedForever: true,
    publishedAt: "2026-12-20T11:50:00.000Z",
    provenance: {
      sourceSig: "5HeNsu3jfb9cikWMbcCVdngeZmjnLkfPheRjoqmzwpbMPWB7iNTXf5BW42GWchk3zFutRzNfys7yJC9GjekJNGVa",
      soltubeTx: "4kU3azBD4Zvcs98aNi9xLQLeMnWgfQpmqpM28GDwVkdRKvX4ZFpU2uhUBiu7wGqCMarXw4ycQSYv5ESxpVd1dnmZ",
      magnetTx: "63SZyyf5z3wUsUcYZX9yEdzi3GY2TFQydc3t533qie88uNcUMidrHgimqkVcyVwpE48sGhocu8HHVoSTeNtcCwTC",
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
    accentHue: 46,
    savedForever: true,
    publishedAt: "2026-12-12T18:10:00.000Z",
    provenance: {
      sourceSig: "5U76aZa8RrdssQeV97n2RhW1QaSbSC5pvsJHjgiatYJa48UQEKoq1ZYQxYTSpQhRei5Kq4hskySHTj4xwwW4hvaD",
      magnetTx: "3QN3poFxf2D8dWr2eFq8uNmmEzKfX5v4daSh36xgzLTC7zuAP3UcPHBjNqXPBGwbctPyKHpBb2qh9jLwPoNz5yLE",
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
    accentHue: 185,
    savedForever: true,
    publishedAt: "2026-12-19T14:00:00.000Z",
    provenance: {
      sourceSig: "4o9oihBRp9ebCp3sGHqKSYTRwMPV93hCdERAakAfGkwjBeKUNtU5PuYzhfRBGY8YQbp1vND3ret1Dri6r3jywr5H",
      soltubeTx: "3VUsicGoTmj4BX1iH8mJgchKo3AjFvDx6HjMjkoMXzVdEtfJg7qnopVL9V9azdmtbTvaXj6ZDtenB7wTHGm2DcX",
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
  private cachedVideos: WatchVideo[] | null = null;
  private cachedSource: "live-gateway" | "cached-fallback" = "cached-fallback";
  private lastFetchedAt = 0;
  private gatewayReachable = false;

  public isGatewayReachable(): boolean {
    return this.gatewayReachable;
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
        ? ((soltubeRes as { rows: SolTubeRow[] }).rows)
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
        ? ((magnetRes as { rows: MagnetRow[] }).rows)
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
