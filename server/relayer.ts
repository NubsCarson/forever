import crypto from "node:crypto";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { contract, setRpcUrl, utils, writer } from "@iqlabs-official/solana-sdk";
import { DEFAULT_IQ_GATEWAYS, normalizeGatewayUrl } from "../shared/iq-gateway.js";
import type { RelayerReceipt } from "../shared/types.js";
import { decodeBase58, encodeBase58 } from "./base58.js";
import {
  ED25519_PKCS8_PREFIX,
  IQ_CODE_IN_PROGRAM_ID,
  StewardPolicyEngine,
  verifyEd25519SignatureHex,
} from "./steward.js";
import { getGatewayPool } from "./watch.js";

/**
 * Gasless Solana Sponsor Relayer.
 *
 * - Steward policy gate ALWAYS runs first (denying non-allowlisted programs, inactive
 *   subscriptions, over-quota saves, and SOL transfers fail-closed before touching Solana).
 * - Uses the treasury sponsor Ed25519 keypair as fee payer so user wallets need 0 SOL.
 * - Live broadcast mode (FOREVER_DRY_RUN=false + SOLANA_RPC_URL):
 *   - Real IQ SDK writes via @iqlabs-official/solana-sdk + @solana/web3.js when real content
 *     (feedRow or payloadText/payloadBytesRaw) is supplied:
 *     - feed.post / feed.comment: writer.writeRow into iq6900-codein-feed-v1 / global-feed
 *       (PDA 3p1BeC2h2YeR51n4yGp4shv21P6QQ6q6phev2JDN54gA) with [userInventoryPda], followed by
 *       best-effort POST <gateway>/table/<feedTablePda>/notify across the gateway pool.
 *     - vault.upload / dm.send / profile.update: writer.codeIn with sponsor Keypair.
 *     - Routes sendTransaction through optional IQLABS_SENDER_URL first with automatic fallback
 *       to SOLANA_RPC_URL. Fails closed with HTTP 503 if SOLANA_RPC_URL or
 *       FOREVER_SPONSOR_SECRET_KEY is unset.
 *   - Legacy raw-envelope JSON-RPC fallback path when no content payload is passed (used by
 *     local JSON-RPC relay tests).
 * - Explicit FOREVER_DRY_RUN=true mode: runs deterministic local dual-sign + Ed25519 verify
 *   with 0 network calls and 0 SOL spent.
 */

export const SOL_PER_MIB = 0.0022;
export const LAMPORTS_PER_SOL = 1_000_000_000;
export const LAMPORTS_PER_MIB = Math.round(SOL_PER_MIB * LAMPORTS_PER_SOL);
export const IQ_CHUNK_BYTES = 900;
const BASE_TX_FEE_LAMPORTS = 5_000;

export const IQ_FEED_DB_ROOT_LABEL = "iq6900-codein-feed-v1";
export const IQ_FEED_TABLE_LABEL = "global-feed";
export const IQ_GLOBAL_FEED_TABLE_PDA = "3p1BeC2h2YeR51n4yGp4shv21P6QQ6q6phev2JDN54gA";

export interface IqFeedTargets {
  programId: PublicKey;
  dbRootSeed: Buffer;
  feedSeed: Buffer;
  dbRootPda: PublicKey;
  feedTablePda: PublicKey;
  userInventoryPda: PublicKey;
}

export interface IqSdkWriterAdapter {
  writeRow: (
    connection: Connection,
    signer: Keypair,
    dbRootSeed: Uint8Array | string,
    tableSeed: Uint8Array | string,
    rowJson: string,
    skipConfirmation?: boolean,
    remainingAccounts?: PublicKey[],
  ) => Promise<string>;
  codeIn: (
    input: { connection: Connection; signer: Keypair },
    data: string | string[],
    filename?: string,
    method?: number,
    filetype?: string,
  ) => Promise<string>;
}

const DEFAULT_IQ_SDK_WRITER: IqSdkWriterAdapter = {
  writeRow: (
    connection,
    signer,
    dbRootSeed,
    tableSeed,
    rowJson,
    skipConfirmation,
    remainingAccounts,
  ) =>
    writer.writeRow(
      connection,
      signer,
      dbRootSeed,
      tableSeed,
      rowJson,
      skipConfirmation,
      remainingAccounts,
    ),
  codeIn: (input, data, filename, method, filetype) =>
    writer.codeIn(input, data, filename, method, filetype),
};

export function getDefaultGatewayPool(): string[] {
  const pool = getGatewayPool();
  return pool.length > 0 ? pool : [...DEFAULT_IQ_GATEWAYS];
}

export function getIqFeedTargets(authorAddress: string): IqFeedTargets {
  const programId = contract.createInstructionBuilder().programId;
  if (programId.toBase58() !== IQ_CODE_IN_PROGRAM_ID) {
    throw new Error(
      `IQ SDK programId mismatch: got ${programId.toBase58()}, expected ${IQ_CODE_IN_PROGRAM_ID}`,
    );
  }
  const dbRootSeed = utils.toSeedBytes(IQ_FEED_DB_ROOT_LABEL);
  const feedSeed = utils.toSeedBytes(IQ_FEED_TABLE_LABEL);
  const dbRootPda = contract.getDbRootPda(dbRootSeed, programId);
  const feedTablePda = contract.getTablePda(dbRootPda, feedSeed, programId);
  if (feedTablePda.toBase58() !== IQ_GLOBAL_FEED_TABLE_PDA) {
    throw new Error(
      `IQ Global Feed table PDA mismatch: got ${feedTablePda.toBase58()}, expected ${IQ_GLOBAL_FEED_TABLE_PDA}`,
    );
  }
  const authorPubkey = new PublicKey(authorAddress);
  const userInventoryPda = contract.getUserInventoryPda(authorPubkey, programId);
  return {
    programId,
    dbRootSeed,
    feedSeed,
    dbRootPda,
    feedTablePda,
    userInventoryPda,
  };
}

export function estimateCodeInRentLamports(payloadBytes: number): {
  chunkCount: number;
  rentLamports: number;
} {
  const safeBytes = Math.max(1, Math.floor(payloadBytes));
  const chunkCount = Math.max(1, Math.ceil(safeBytes / IQ_CHUNK_BYTES));
  const dataRent = Math.ceil((safeBytes / 1_048_576) * LAMPORTS_PER_MIB);
  const rentLamports = Math.max(BASE_TX_FEE_LAMPORTS, dataRent);
  return { chunkCount, rentLamports };
}

function encodeCompactU16(value: number): Uint8Array {
  const out: number[] = [];
  let rem = value;
  while (true) {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem === 0) {
      out.push(elem);
      break;
    }
    elem |= 0x80;
    out.push(elem);
  }
  return new Uint8Array(out);
}

function decodeCompactU16(bytes: Uint8Array, offset: number): { value: number; nextOffset: number } {
  let value = 0;
  let shift = 0;
  let pos = offset;
  while (pos < bytes.length) {
    const byte = bytes[pos];
    pos += 1;
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value, nextOffset: pos };
    }
    shift += 7;
  }
  throw new Error("Truncated compact-u16");
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

const ACTION_CODE_MAP: Record<string, number> = {
  "feed.post": 0x01,
  "vault.upload": 0x02,
  "dm.send": 0x03,
  "feed.comment": 0x04,
  "profile.update": 0x05,
  "pool.inscribe": 0x06,
};

export function verifySerializedSolanaTx(serializedTxBase64: string): {
  numSignatures: number;
  signatures: Uint8Array[];
  feePayerAddress: string;
  authorAddress: string;
  programId: string;
  recentBlockhashBase58: string;
  messageBytes: Uint8Array;
  feePayerSigValid: boolean;
  authorSigValid: boolean;
} {
  const raw = new Uint8Array(Buffer.from(serializedTxBase64, "base64"));
  const sigCountInfo = decodeCompactU16(raw, 0);
  const numSignatures = sigCountInfo.value;
  if (numSignatures !== 2) {
    throw new Error(`Expected 2 signatures (feePayer + author), got ${numSignatures}`);
  }
  let pos = sigCountInfo.nextOffset;
  const signatures: Uint8Array[] = [];
  for (let i = 0; i < numSignatures; i += 1) {
    signatures.push(raw.slice(pos, pos + 64));
    pos += 64;
  }

  const messageBytes = raw.slice(pos);
  const numRequiredSignatures = messageBytes[0];
  if (numRequiredSignatures !== 2) {
    throw new Error(`Unexpected message numRequiredSignatures=${numRequiredSignatures}`);
  }

  const acctCountInfo = decodeCompactU16(messageBytes, 3);
  if (acctCountInfo.value !== 3) {
    throw new Error(`Expected 3 account keys, got ${acctCountInfo.value}`);
  }
  let msgPos = acctCountInfo.nextOffset;
  const feePayerRaw = messageBytes.slice(msgPos, msgPos + 32);
  msgPos += 32;
  const authorRaw = messageBytes.slice(msgPos, msgPos + 32);
  msgPos += 32;
  const programRaw = messageBytes.slice(msgPos, msgPos + 32);
  msgPos += 32;
  const recentBlockhashRaw = messageBytes.slice(msgPos, msgPos + 32);

  const feePayerSigValid = verifyEd25519SignatureHex(
    Buffer.from(feePayerRaw).toString("hex"),
    messageBytes,
    signatures[0],
  );
  const authorSigValid = verifyEd25519SignatureHex(
    Buffer.from(authorRaw).toString("hex"),
    messageBytes,
    signatures[1],
  );

  return {
    numSignatures,
    signatures,
    feePayerAddress: encodeBase58(feePayerRaw),
    authorAddress: encodeBase58(authorRaw),
    programId: encodeBase58(programRaw),
    recentBlockhashBase58: encodeBase58(recentBlockhashRaw),
    messageBytes,
    feePayerSigValid,
    authorSigValid,
  };
}

function buildKeypairMaterialFromSeed(seed: Buffer, configured: boolean): {
  privateKey: crypto.KeyObject;
  publicRaw: Uint8Array;
  solanaKeypair: Keypair;
  configured: boolean;
} {
  const solanaKeypair = Keypair.fromSeed(new Uint8Array(seed));
  const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
  const privateKey = crypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  const publicKey = crypto.createPublicKey(privateKey);
  const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const publicRaw = new Uint8Array(spki.subarray(spki.length - 32));
  seed.fill(0);
  pkcs8.fill(0);
  return { privateKey, publicRaw, solanaKeypair, configured };
}

function loadSponsorKeypair(secretRaw?: string | null): {
  privateKey: crypto.KeyObject;
  publicRaw: Uint8Array;
  solanaKeypair: Keypair;
  configured: boolean;
} {
  const trimmed = (secretRaw || "").trim();
  if (trimmed.length > 0) {
    let seed: Buffer | null = null;
    if (/^[0-9a-f]{64}$/i.test(trimmed)) {
      seed = Buffer.from(trimmed, "hex");
    } else if (/^[0-9a-f]{128}$/i.test(trimmed)) {
      const full = Buffer.from(trimmed, "hex");
      try {
        Keypair.fromSecretKey(new Uint8Array(full));
        seed = Buffer.from(full.subarray(0, 32));
      } catch {
        seed = null;
      } finally {
        full.fill(0);
      }
    } else if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (
          Array.isArray(parsed) &&
          (parsed.length === 32 || parsed.length === 64) &&
          parsed.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 255)
        ) {
          const bytes = Uint8Array.from(parsed);
          if (bytes.length === 64) {
            Keypair.fromSecretKey(bytes);
          }
          seed = Buffer.from(bytes.slice(0, 32));
          bytes.fill(0);
        }
      } catch {
        seed = null;
      }
    } else {
      try {
        const decoded = decodeBase58(trimmed);
        if (decoded.length === 32) {
          seed = Buffer.from(decoded);
        } else if (decoded.length === 64) {
          Keypair.fromSecretKey(decoded);
          seed = Buffer.from(decoded.slice(0, 32));
        }
      } catch {
        seed = null;
      }
    }
    if (!seed || seed.length !== 32) {
      throw new Error(
        "Invalid FOREVER_SPONSOR_SECRET_KEY (expected 32/64-byte hex, Base58, or JSON byte array Ed25519 key)",
      );
    }
    return buildKeypairMaterialFromSeed(seed, true);
  }

  return buildKeypairMaterialFromSeed(crypto.randomBytes(32), false);
}

async function solanaJsonRpc(
  endpointUrl: string,
  method: string,
  params: unknown[],
): Promise<{ ok: true; result: unknown } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(endpointUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    }
    const body = (await res.json()) as {
      result?: unknown;
      error?: { code?: number; message?: string };
    };
    if (body.error) {
      return {
        ok: false,
        status: 502,
        error: body.error.message || `RPC error ${body.error.code ?? ""}`.trim(),
      };
    }
    if (body.result === undefined) {
      return { ok: false, status: 502, error: "RPC response missing result" };
    }
    return { ok: true, result: body.result };
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error: err instanceof Error ? err.message : "Network error",
    };
  }
}

function createSenderAwareConnection(
  rpcUrl: string,
  iqSenderUrl: string | null,
  onEndpointUsed: (endpoint: "iq-sender" | "solana-rpc") => void,
): Connection {
  setRpcUrl(rpcUrl);
  if (!iqSenderUrl) {
    onEndpointUsed("solana-rpc");
    return new Connection(rpcUrl, "confirmed");
  }

  const senderFetch: typeof fetch = async (input, init) => {
    const bodyStr = typeof init?.body === "string" ? init.body : null;
    let isSendTx = false;
    if (bodyStr) {
      try {
        const parsed = JSON.parse(bodyStr) as { method?: unknown };
        isSendTx = parsed?.method === "sendTransaction";
      } catch {
        isSendTx = false;
      }
    }

    if (isSendTx) {
      try {
        const senderRes = await fetch(iqSenderUrl, init);
        if (senderRes.ok) {
          const clone = senderRes.clone();
          try {
            const json = (await clone.json()) as { result?: unknown; error?: unknown };
            if (!json.error && typeof json.result === "string" && json.result.length >= 32) {
              onEndpointUsed("iq-sender");
              return senderRes;
            }
          } catch {
            // Malformed sender response falls back to SOLANA_RPC_URL
          }
        }
      } catch {
        // Sender timeout/network error falls back to SOLANA_RPC_URL
      }
      onEndpointUsed("solana-rpc");
    }

    return fetch(input, init);
  };

  return new Connection(rpcUrl, {
    commitment: "confirmed",
    fetch: senderFetch,
  });
}

async function notifyGatewaysForFeedRow(
  feedTablePda: string,
  txSignature: string,
  row: { kind: string; body: string; who: string },
  gateways: readonly string[],
): Promise<void> {
  const normalized = gateways
    .map((gw) => normalizeGatewayUrl(gw))
    .filter((gw): gw is string => Boolean(gw));
  if (normalized.length === 0) return;

  await Promise.allSettled(
    normalized.map((gateway) =>
      fetch(`${gateway}/table/${encodeURIComponent(feedTablePda)}/notify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ txSignature, row }),
        signal: AbortSignal.timeout(4_000),
      }),
    ),
  );
}

function isTextLikeContentType(contentType?: string): boolean {
  if (!contentType) return true;
  const lower = contentType.toLowerCase();
  return lower.startsWith("text/") || lower.includes("json") || lower.includes("xml");
}

function defaultFilenameForAction(action: string, contentType?: string): string {
  if (action === "dm.send") return "dm-envelope.json";
  if (action === "profile.update") return "profile.json";
  if (contentType?.toLowerCase().includes("png")) return "vault-item.png";
  if (contentType?.toLowerCase().includes("jpeg") || contentType?.toLowerCase().includes("jpg")) {
    return "vault-item.jpg";
  }
  if (contentType?.toLowerCase().includes("webp")) return "vault-item.webp";
  if (contentType?.toLowerCase().startsWith("text/")) return "vault-note.txt";
  return "vault-item.bin";
}

export class GaslessSponsorRelayer {
  private readonly sponsorPrivKey: crypto.KeyObject;
  private readonly sponsorPubRaw: Uint8Array;
  private readonly sponsorSolanaKeypair: Keypair;
  private readonly sponsorKeyConfigured: boolean;
  public readonly sponsorAddress: string;
  private readonly steward: StewardPolicyEngine;
  private readonly explicitDryRun?: boolean;
  private readonly explicitSolanaRpcUrl?: string | null;
  private readonly explicitIqSenderUrl?: string | null;
  private readonly sdkWriter: IqSdkWriterAdapter;
  private readonly explicitGatewayPool?: readonly string[];
  private readonly broadcastMode: "auto" | "iq-sdk" | "raw-envelope";
  private dryRunCounter = 0;

  constructor(
    steward: StewardPolicyEngine,
    options?: {
      dryRun?: boolean;
      solanaRpcUrl?: string | null;
      iqSenderUrl?: string | null;
      sponsorSecretKey?: string | null;
      sdkWriter?: IqSdkWriterAdapter;
      gatewayPool?: readonly string[];
      broadcastMode?: "auto" | "iq-sdk" | "raw-envelope";
    },
  ) {
    this.steward = steward;
    this.explicitDryRun = options?.dryRun;
    this.explicitSolanaRpcUrl = options?.solanaRpcUrl;
    this.explicitIqSenderUrl = options?.iqSenderUrl;
    this.sdkWriter = options?.sdkWriter ?? DEFAULT_IQ_SDK_WRITER;
    this.explicitGatewayPool = options?.gatewayPool;
    this.broadcastMode = options?.broadcastMode ?? "auto";

    const kp = loadSponsorKeypair(
      options?.sponsorSecretKey !== undefined
        ? options.sponsorSecretKey
        : process.env.FOREVER_SPONSOR_SECRET_KEY,
    );
    this.sponsorPrivKey = kp.privateKey;
    this.sponsorPubRaw = kp.publicRaw;
    this.sponsorSolanaKeypair = kp.solanaKeypair;
    this.sponsorKeyConfigured = kp.configured;
    this.sponsorAddress = encodeBase58(this.sponsorPubRaw);
  }

  public isDryRun(): boolean {
    if (this.explicitDryRun !== undefined) {
      return this.explicitDryRun;
    }
    return process.env.FOREVER_DRY_RUN === "true";
  }

  public getSolanaRpcUrl(): string | null {
    const raw =
      this.explicitSolanaRpcUrl !== undefined
        ? this.explicitSolanaRpcUrl
        : process.env.SOLANA_RPC_URL;
    return raw && raw.trim().length > 0 ? raw.trim() : null;
  }

  public getIqSenderUrl(): string | null {
    const raw =
      this.explicitIqSenderUrl !== undefined
        ? this.explicitIqSenderUrl
        : process.env.IQLABS_SENDER_URL;
    return raw && raw.trim().length > 0 ? raw.trim() : null;
  }

  public hasConfiguredSponsorKey(): boolean {
    return this.sponsorKeyConfigured;
  }

  public isBroadcastConfigured(): boolean {
    return !this.isDryRun() && this.getSolanaRpcUrl() !== null;
  }

  public getMode(): "local-dry-run" | "live-broadcast" {
    return this.isDryRun() ? "local-dry-run" : "live-broadcast";
  }

  public buildCodeInEnvelope(params: {
    authorAddress: string;
    programId?: string;
    action: string;
    payloadBytes: number;
    contentSha256: string;
    recentBlockhashBytes?: Uint8Array;
  }): {
    messageBytes: Uint8Array;
    recentBlockhashBase58: string;
    chunkCount: number;
    rentLamports: number;
    contentSha256: string;
  } {
    const programId = params.programId || IQ_CODE_IN_PROGRAM_ID;
    const { chunkCount, rentLamports } = estimateCodeInRentLamports(params.payloadBytes);

    const authorPubRaw = decodeBase58(params.authorAddress);
    const programPubRaw = decodeBase58(programId);

    let recentBlockhashRaw: Uint8Array;
    if (params.recentBlockhashBytes && params.recentBlockhashBytes.length === 32) {
      recentBlockhashRaw = params.recentBlockhashBytes;
    } else {
      this.dryRunCounter += 1;
      recentBlockhashRaw = new Uint8Array(
        crypto
          .createHash("sha256")
          .update(`iq-local-dry-run-blockhash:${this.dryRunCounter}:${params.contentSha256}`)
          .digest(),
      );
    }

    const ixData = Buffer.alloc(4 + 1 + 1 + 32 + 4 + 2);
    ixData.write("IQCI", 0, "ascii");
    ixData.writeUInt8(1, 4);
    ixData.writeUInt8(ACTION_CODE_MAP[params.action] ?? 0x09, 5);
    Buffer.from(params.contentSha256, "hex").copy(ixData, 6, 0, 32);
    ixData.writeUInt32LE(Math.min(0xffffffff, Math.max(0, Math.floor(params.payloadBytes))), 38);
    ixData.writeUInt16LE(Math.min(0xffff, chunkCount), 42);

    const header = new Uint8Array([2, 0, 1]);
    const accountKeys = concatBytes([
      encodeCompactU16(3),
      this.sponsorPubRaw,
      authorPubRaw,
      programPubRaw,
    ]);

    const compiledInstruction = concatBytes([
      new Uint8Array([2]),
      encodeCompactU16(2),
      new Uint8Array([0, 1]),
      encodeCompactU16(ixData.length),
      new Uint8Array(ixData),
    ]);

    const messageBytes = concatBytes([
      header,
      accountKeys,
      recentBlockhashRaw,
      encodeCompactU16(1),
      compiledInstruction,
    ]);

    return {
      messageBytes,
      recentBlockhashBase58: encodeBase58(recentBlockhashRaw),
      chunkCount,
      rentLamports,
      contentSha256: params.contentSha256,
    };
  }

  private async fetchLatestBlockhashBytes(
    rpcUrl: string,
  ): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }> {
    const res = await solanaJsonRpc(rpcUrl, "getLatestBlockhash", [{ commitment: "confirmed" }]);
    if (!res.ok) {
      return { ok: false, error: `Failed to fetch latest blockhash: ${res.error}` };
    }
    const value = (res.result as { value?: { blockhash?: unknown } } | null)?.value;
    if (!value || typeof value.blockhash !== "string") {
      return { ok: false, error: "Solana RPC getLatestBlockhash returned malformed response" };
    }
    try {
      const bytes = decodeBase58(value.blockhash);
      if (bytes.length !== 32) {
        return { ok: false, error: "Solana RPC returned invalid blockhash length" };
      }
      return { ok: true, bytes };
    } catch {
      return { ok: false, error: "Solana RPC returned invalid Base58 blockhash" };
    }
  }

  private async broadcastSignedTx(
    serializedTxBase64: string,
    rpcUrl: string,
    iqSenderUrl: string | null,
  ): Promise<
    | { ok: true; txSignature: string; endpoint: "iq-sender" | "solana-rpc" }
    | { ok: false; statusCode: number; error: string }
  > {
    const sendParams = [
      serializedTxBase64,
      { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" },
    ];

    if (iqSenderUrl) {
      const senderRes = await solanaJsonRpc(iqSenderUrl, "sendTransaction", sendParams);
      if (senderRes.ok && typeof senderRes.result === "string" && senderRes.result.length >= 32) {
        return { ok: true, txSignature: senderRes.result, endpoint: "iq-sender" };
      }
      // Automatic fallback to SOLANA_RPC_URL on 503, 429, network error, or RPC error
    }

    const rpcRes = await solanaJsonRpc(rpcUrl, "sendTransaction", sendParams);
    if (rpcRes.ok && typeof rpcRes.result === "string" && rpcRes.result.length >= 32) {
      return { ok: true, txSignature: rpcRes.result, endpoint: "solana-rpc" };
    }

    return {
      ok: false,
      statusCode: 502,
      error: `Solana broadcast failed: ${rpcRes.ok ? "invalid tx signature response" : rpcRes.error}`,
    };
  }

  private async writeViaIqSdk(params: {
    action: string;
    authorAddress: string;
    rpcUrl: string;
    iqSenderUrl: string | null;
    payloadText?: string;
    payloadBytesRaw?: Buffer;
    filename?: string;
    contentType?: string;
    feedRow?: { kind: string; body: string; authorHandle?: string };
  }): Promise<
    | { ok: true; txSignature: string; endpoint: "iq-sender" | "solana-rpc" }
    | { ok: false; statusCode: number; error: string }
  > {
    let endpointUsed: "iq-sender" | "solana-rpc" = "solana-rpc";
    const connection = createSenderAwareConnection(params.rpcUrl, params.iqSenderUrl, (ep) => {
      endpointUsed = ep;
    });

    try {
      if ((params.action === "feed.post" || params.action === "feed.comment") && params.feedRow) {
        const targets = getIqFeedTargets(params.authorAddress);
        const rowObject = {
          kind: params.feedRow.kind,
          body: params.feedRow.body,
          who: params.authorAddress,
        };
        const rowJson = JSON.stringify(rowObject);
        const txSignature = await this.sdkWriter.writeRow(
          connection,
          this.sponsorSolanaKeypair,
          targets.dbRootSeed,
          targets.feedSeed,
          rowJson,
          false,
          [targets.userInventoryPda],
        );
        if (!txSignature || typeof txSignature !== "string") {
          return { ok: false, statusCode: 502, error: "IQ SDK writeRow returned empty signature" };
        }
        await notifyGatewaysForFeedRow(
          targets.feedTablePda.toBase58(),
          txSignature,
          rowObject,
          this.explicitGatewayPool ?? getDefaultGatewayPool(),
        );
        return { ok: true, txSignature, endpoint: endpointUsed };
      }

      const content =
        typeof params.payloadText === "string" && params.payloadText.length > 0
          ? params.payloadText
          : params.payloadBytesRaw && params.payloadBytesRaw.length > 0
            ? isTextLikeContentType(params.contentType)
              ? params.payloadBytesRaw.toString("utf8")
              : params.payloadBytesRaw.toString("base64")
            : params.feedRow
              ? JSON.stringify({
                  kind: params.feedRow.kind,
                  body: params.feedRow.body,
                  who: params.authorAddress,
                })
              : "";

      if (!content) {
        return {
          ok: false,
          statusCode: 400,
          error: "Missing payload content for on-chain inscription",
        };
      }

      const filename =
        params.filename && params.filename.trim().length > 0
          ? params.filename.trim()
          : defaultFilenameForAction(params.action, params.contentType);
      const contentType =
        params.contentType && params.contentType.trim().length > 0
          ? params.contentType.trim()
          : "text/plain";

      const txSignature = await this.sdkWriter.codeIn(
        { connection, signer: this.sponsorSolanaKeypair },
        content,
        filename,
        0,
        contentType,
      );
      if (!txSignature || typeof txSignature !== "string") {
        return { ok: false, statusCode: 502, error: "IQ SDK codeIn returned empty signature" };
      }
      return { ok: true, txSignature, endpoint: endpointUsed };
    } catch (err) {
      return {
        ok: false,
        statusCode: 502,
        error: `On-chain write failed: ${err instanceof Error ? err.message : "unknown error"}`,
      };
    }
  }

  public async sponsorCodeInAction(params: {
    userId: string;
    action: string;
    payloadBytes: number;
    contentSha256: string;
    programId?: string;
    lamportsTransfer?: number;
    inactiveSubscriptionReason?: string | null;
    quotaExceededReason?: string | null;
    payloadText?: string;
    payloadBytesRaw?: Buffer;
    filename?: string;
    contentType?: string;
    feedRow?: { kind: string; body: string; authorHandle?: string };
  }): Promise<
    | { ok: true; receipt: RelayerReceipt }
    | { ok: false; statusCode: number; error: string; auditEntry?: RelayerReceipt["auditEntry"] }
  > {
    const vault = this.steward.getVault(params.userId);
    if (!vault) {
      throw new Error("Steward vault missing for user");
    }

    const dryRun = this.isDryRun();
    const rpcUrl = this.getSolanaRpcUrl();
    const iqSenderUrl = this.getIqSenderUrl();
    const programId = params.programId || IQ_CODE_IN_PROGRAM_ID;

    const hasRealContent = Boolean(
      params.feedRow ||
        (typeof params.payloadText === "string" && params.payloadText.length > 0) ||
        (params.payloadBytesRaw && params.payloadBytesRaw.length > 0),
    );
    const useIqSdkLive =
      !dryRun &&
      rpcUrl !== null &&
      this.broadcastMode !== "raw-envelope" &&
      (this.broadcastMode === "iq-sdk" || hasRealContent);

    const preBlocked =
      programId !== IQ_CODE_IN_PROGRAM_ID ||
      Boolean(params.inactiveSubscriptionReason) ||
      Boolean(params.quotaExceededReason) ||
      (params.lamportsTransfer ?? 0) > 0;

    // Fail-closed configuration checks apply only when Steward does not immediately deny,
    // ensuring Steward policy ALWAYS runs first for disallowed programs/subscriptions/quotas/transfers.
    if (!preBlocked) {
      if (!dryRun && !rpcUrl) {
        return {
          ok: false,
          statusCode: 503,
          error: "On-chain publishing is not configured on this server yet.",
        };
      }
      if (useIqSdkLive && !this.sponsorKeyConfigured) {
        return {
          ok: false,
          statusCode: 503,
          error: "On-chain publishing is not configured on this server yet.",
        };
      }
    }

    let recentBlockhashBytes: Uint8Array | undefined;
    if (!dryRun && rpcUrl && !preBlocked && !useIqSdkLive) {
      const bh = await this.fetchLatestBlockhashBytes(rpcUrl);
      if (!bh.ok) {
        return { ok: false, statusCode: 502, error: bh.error };
      }
      recentBlockhashBytes = bh.bytes;
    }

    const envelope = this.buildCodeInEnvelope({
      authorAddress: vault.solanaAddress,
      programId,
      action: params.action,
      payloadBytes: params.payloadBytes,
      contentSha256: params.contentSha256,
      recentBlockhashBytes,
    });

    const { evaluation, signature: userSig } = await this.steward.signIfAllowed(
      {
        userId: params.userId,
        action: params.action,
        programId,
        estimatedRentLamports: envelope.rentLamports,
        lamportsTransfer: params.lamportsTransfer ?? 0,
        payloadHash: params.contentSha256,
        inactiveSubscriptionReason: params.inactiveSubscriptionReason ?? null,
        quotaExceededReason: params.quotaExceededReason ?? null,
      },
      envelope.messageBytes,
    );

    if (!evaluation.allowed || !userSig) {
      const statusCode =
        evaluation.ruleId === "plan-quota-exceeded" ||
        evaluation.ruleId === "no-active-subscription"
          ? 402
          : 403;
      return {
        ok: false,
        statusCode,
        error: evaluation.reason,
        auditEntry: evaluation.auditEntry,
      };
    }

    const sponsorSig = new Uint8Array(
      crypto.sign(null, Buffer.from(envelope.messageBytes), this.sponsorPrivKey),
    );

    const fullTxBytes = concatBytes([
      encodeCompactU16(2),
      sponsorSig,
      userSig,
      envelope.messageBytes,
    ]);
    const serializedTxBase64 = Buffer.from(fullTxBytes).toString("base64");

    const verified = verifySerializedSolanaTx(serializedTxBase64);
    if (!verified.feePayerSigValid || !verified.authorSigValid) {
      throw new Error(
        "Fail-closed: local Ed25519 signature verification failed on sponsored envelope",
      );
    }

    if (useIqSdkLive && rpcUrl) {
      const written = await this.writeViaIqSdk({
        action: params.action,
        authorAddress: vault.solanaAddress,
        rpcUrl,
        iqSenderUrl,
        payloadText: params.payloadText,
        payloadBytesRaw: params.payloadBytesRaw,
        filename: params.filename,
        contentType: params.contentType,
        feedRow: params.feedRow,
      });
      if (!written.ok) {
        return {
          ok: false,
          statusCode: written.statusCode,
          error: written.error,
          auditEntry: evaluation.auditEntry,
        };
      }

      return {
        ok: true,
        receipt: {
          receiptId: `rcpt_${crypto.randomBytes(8).toString("hex")}`,
          txSignature: written.txSignature,
          programId,
          feePayer: this.sponsorAddress,
          authorAddress: vault.solanaAddress,
          userSolSpent: 0,
          sponsoredRentLamports: envelope.rentLamports,
          chunkCount: envelope.chunkCount,
          contentSha256: params.contentSha256,
          serializedTxBase64,
          signaturesVerified: true,
          mode: "live-broadcast",
          network: "solana-mainnet",
          broadcasted: true,
          broadcastEndpoint: written.endpoint,
          createdAt: new Date().toISOString(),
          auditEntry: evaluation.auditEntry,
        },
      };
    }

    if (!dryRun && rpcUrl) {
      const sent = await this.broadcastSignedTx(serializedTxBase64, rpcUrl, iqSenderUrl);
      if (!sent.ok) {
        return {
          ok: false,
          statusCode: sent.statusCode,
          error: sent.error,
          auditEntry: evaluation.auditEntry,
        };
      }

      return {
        ok: true,
        receipt: {
          receiptId: `rcpt_${crypto.randomBytes(8).toString("hex")}`,
          txSignature: sent.txSignature,
          programId,
          feePayer: this.sponsorAddress,
          authorAddress: vault.solanaAddress,
          userSolSpent: 0,
          sponsoredRentLamports: envelope.rentLamports,
          chunkCount: envelope.chunkCount,
          contentSha256: params.contentSha256,
          serializedTxBase64,
          signaturesVerified: true,
          mode: "live-broadcast",
          network: "solana-mainnet",
          broadcasted: true,
          broadcastEndpoint: sent.endpoint,
          createdAt: new Date().toISOString(),
          auditEntry: evaluation.auditEntry,
        },
      };
    }

    return {
      ok: true,
      receipt: {
        receiptId: `rcpt_${crypto.randomBytes(8).toString("hex")}`,
        txSignature: encodeBase58(sponsorSig),
        programId,
        feePayer: this.sponsorAddress,
        authorAddress: vault.solanaAddress,
        userSolSpent: 0,
        sponsoredRentLamports: envelope.rentLamports,
        chunkCount: envelope.chunkCount,
        contentSha256: params.contentSha256,
        serializedTxBase64,
        signaturesVerified: true,
        mode: "local-dry-run",
        network: "solana-mainnet-simulated",
        broadcasted: false,
        createdAt: new Date().toISOString(),
        auditEntry: evaluation.auditEntry,
      },
    };
  }
}
