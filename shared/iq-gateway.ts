/**
 * Shared zero-dependency IQ Gateway pool & failover utilities.
 * Compatible with both Node 22 ESM and browser ESM bundles.
 */

export const DEFAULT_IQ_GATEWAYS: readonly string[] = [
  "https://gateway.solanainternet.com",
  "https://gateway.iqlabs.dev",
];

export const DEFAULT_GLOBAL_FEED_TABLE_ID = "3p1BeC2h2YeR51n4yGp4shv21P6QQ6q6phev2JDN54gA";
export const DEFAULT_SOLTUBE_TABLE_ID = "DUBycn9gVgKcptCKSWmVAUjBRuaVW9T5h8ja6ZsAouXz";
export const DEFAULT_BLOCKCHAN_TABLE_ID = "H1jcnTCaMhN6fsT81QyvpBLiNfXeeGn8j2LGTNHsd3f4";

export const IQ_BLOCKCHAN_BOARDS: readonly { readonly label: string; readonly tableId: string }[] = [
  { label: "/iq/", tableId: "JAiqEaJ9Af5hB7QCgBLkr5LkuYwxJubiEdccYJcNSAYp" },
  { label: "/g/", tableId: "AiUC7hqdjGt4UJDwz7BYnrrPM2xgpEGr5b9sNngLSVsk" },
  { label: "/biz/", tableId: "FFdPdkah2G3irzrdQGhmL6up2naffGhZLdHoujPEiobL" },
  { label: "/a/", tableId: "AT8jAPwuQQqThvsxyqw7HRuCPR2LDY62rth6LNNsWdtm" },
  { label: "/po/", tableId: "FbDqMFc4w4ggRL5oqNBQbZWX8Hi72kxWHhpRJQQfuN3f" },
  { label: "/tranches/", tableId: "5KHWatsUBJDDvQ6ANCyGsEbEB3L4TtyKfg6oZUEpoyQ4" },
];

const DEFAULT_GATEWAY_TIMEOUT_MS = 12_000;

export function normalizeGatewayUrl(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    const pathname = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin}${pathname}`;
  } catch {
    return null;
  }
}

function dedupeGateways(entries: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const normalized = normalizeGatewayUrl(entry);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
  }
  return result;
}

export function parseGatewayList(
  raw?: string | null,
  fallback?: readonly string[],
): string[] {
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = dedupeGateways(raw.split(/[\s,]+/));
    if (parsed.length > 0) {
      return parsed;
    }
  }
  const fb = fallback ?? DEFAULT_IQ_GATEWAYS;
  return dedupeGateways(fb);
}

export function isAllowedGatewayHost(host: string, pool: readonly string[]): boolean {
  if (typeof host !== "string") return false;
  const cleanHost = host.trim().toLowerCase();
  if (!cleanHost) return false;

  for (const entry of pool) {
    const normalized = normalizeGatewayUrl(entry);
    if (!normalized) continue;
    try {
      const parsed = new URL(normalized);
      if (
        parsed.hostname.toLowerCase() === cleanHost ||
        parsed.host.toLowerCase() === cleanHost
      ) {
        return true;
      }
    } catch {
      // Ignore malformed entries
    }
  }
  return false;
}

export function buildGatewayMediaUrls(
  sig: string,
  pool?: readonly string[],
  kind: "media" | "img" = "media",
): string[] {
  if (typeof sig !== "string") return [];
  const cleanSig = sig.trim();
  if (!cleanSig) return [];

  const resolvedPool = pool ? dedupeGateways(pool) : dedupeGateways(DEFAULT_IQ_GATEWAYS);
  const gateways = resolvedPool.length > 0 ? resolvedPool : dedupeGateways(DEFAULT_IQ_GATEWAYS);

  if (kind === "img") {
    const imgSig = cleanSig.replace(/\.png$/i, "");
    if (!imgSig) return [];
    const encoded = encodeURIComponent(imgSig);
    return gateways.map((gw) => `${gw}/img/${encoded}.png`);
  }

  const encoded = encodeURIComponent(cleanSig);
  return gateways.map((gw) => `${gw}/media/${encoded}`);
}

function isFailoverStatus(status: number): boolean {
  return (
    status === 202 ||
    status === 404 ||
    status === 408 ||
    status === 415 ||
    status === 429 ||
    status === 451 ||
    (status >= 500 && status <= 599)
  );
}

function hasRangeHeader(init?: RequestInit): boolean {
  if (!init?.headers) return false;
  const headers = new Headers(init.headers);
  const range = headers.get("range");
  return typeof range === "string" && range.trim().length > 0;
}

function createAttemptSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal | null,
): { signal: AbortSignal; clearTimer: () => void; cleanup: () => void } {
  const controller = new AbortController();
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const effectiveTimeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_GATEWAY_TIMEOUT_MS;
  const timer = setTimeout(() => {
    controller.abort(new Error(`Gateway request timed out after ${effectiveTimeout}ms`));
  }, effectiveTimeout);

  return {
    signal: controller.signal,
    clearTimer: () => clearTimeout(timer),
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    },
  };
}

function cancelResponseBody(response: Response): void {
  try {
    response.body?.cancel?.().catch(() => {});
  } catch {
    // Ignore body cancellation failures
  }
}

export async function fetchGatewayWithFailover(
  path: string,
  options?: {
    gateways?: readonly string[];
    timeoutMs?: number;
    init?: RequestInit;
    fetchImpl?: typeof fetch;
  },
): Promise<{ response: Response; gateway: string; url: string } | null> {
  if (typeof path !== "string" || path.trim().length === 0) return null;
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") return null;

  const gateways =
    options?.gateways !== undefined
      ? dedupeGateways(options.gateways)
      : dedupeGateways(DEFAULT_IQ_GATEWAYS);
  if (gateways.length === 0) return null;

  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS;
  const init = options?.init;
  const externalSignal = init?.signal;
  const allowPartial = hasRangeHeader(init);

  for (const gateway of gateways) {
    if (externalSignal?.aborted) return null;

    const url = `${gateway}${normalizedPath}`;
    const attempt = createAttemptSignal(timeoutMs, externalSignal);

    try {
      const response = await fetchImpl(url, {
        ...init,
        signal: attempt.signal,
      });

      if (response.status === 200 || (allowPartial && response.status === 206)) {
        if (externalSignal) {
          attempt.clearTimer();
        } else {
          attempt.cleanup();
        }
        return { response, gateway, url };
      }

      attempt.cleanup();
      cancelResponseBody(response);

      if (isFailoverStatus(response.status)) {
        continue;
      }
      return null;
    } catch {
      attempt.cleanup();
      if (externalSignal?.aborted) {
        return null;
      }
    }
  }

  return null;
}

export async function fetchTableRowsWithFailover(
  tableId: string,
  limit: number,
  options?: {
    gateways?: readonly string[];
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  },
): Promise<{ rows: Record<string, unknown>[]; gateway: string } | null> {
  if (typeof tableId !== "string") return null;
  const cleanTableId = tableId.trim();
  if (!cleanTableId) return null;

  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") return null;

  const gateways =
    options?.gateways !== undefined
      ? dedupeGateways(options.gateways)
      : dedupeGateways(DEFAULT_IQ_GATEWAYS);
  if (gateways.length === 0) return null;

  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 50;
  const reqPath = `/table/${encodeURIComponent(cleanTableId)}/rows?limit=${safeLimit}`;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS;

  for (const gateway of gateways) {
    const attempt = createAttemptSignal(timeoutMs);

    try {
      const response = await fetchImpl(`${gateway}${reqPath}`, {
        signal: attempt.signal,
      });

      if (response.status !== 200) {
        cancelResponseBody(response);
        if (isFailoverStatus(response.status)) {
          continue;
        }
        return null;
      }

      const data = (await response.json()) as { rows?: unknown } | null;
      if (data && typeof data === "object" && !Array.isArray(data) && Array.isArray(data.rows)) {
        return { rows: data.rows as Record<string, unknown>[], gateway };
      }
    } catch {
      // Network error, timeout, or invalid JSON payload: fail over to next gateway
    } finally {
      attempt.cleanup();
    }
  }

  return null;
}
