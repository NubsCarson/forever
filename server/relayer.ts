import crypto from "node:crypto";
import type { RelayerReceipt } from "../shared/types.js";
import { decodeBase58, encodeBase58 } from "./base58.js";
import {
  IQ_CODE_IN_PROGRAM_ID,
  StewardPolicyEngine,
  verifyEd25519SignatureHex,
} from "./steward.js";

/**
 * Gasless Solana Sponsor Relayer.
 *
 * - Builds real binary Solana Legacy Transaction wire envelopes targeting the IQLabs Code-In
 *   program (9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs).
 * - Uses the treasury sponsor Ed25519 keypair as Account 0 (fee payer), so user wallets need 0 SOL.
 * - Signs with BOTH treasury sponsor and user's sealed Steward vault (only when Steward policy allows).
 * - Cryptographically verifies both Ed25519 signatures over the exact serialized Solana message.
 * - Production default (FOREVER_DRY_RUN !== "true"): requires SOLANA_RPC_URL and broadcasts via
 *   Solana JSON-RPC 2.0 (routing through optional IQLABS_SENDER_URL first with automatic fallback
 *   to SOLANA_RPC_URL). Fails closed with HTTP 503 if SOLANA_RPC_URL is unset.
 * - Explicit FOREVER_DRY_RUN=true mode: runs local dual-sign + verify with 0 network calls.
 */

export const SOL_PER_MIB = 0.0022;
export const LAMPORTS_PER_SOL = 1_000_000_000;
export const LAMPORTS_PER_MIB = Math.round(SOL_PER_MIB * LAMPORTS_PER_SOL);
export const IQ_CHUNK_BYTES = 900;
const BASE_TX_FEE_LAMPORTS = 5_000;
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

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

function loadSponsorKeypair(secretRaw?: string | null): {
  privateKey: crypto.KeyObject;
  publicRaw: Uint8Array;
} {
  const trimmed = (secretRaw || "").trim();
  if (trimmed.length > 0) {
    let seed: Buffer | null = null;
    if (/^[0-9a-f]{64}$/i.test(trimmed)) {
      seed = Buffer.from(trimmed, "hex");
    } else if (/^[0-9a-f]{128}$/i.test(trimmed)) {
      seed = Buffer.from(trimmed.slice(0, 64), "hex");
    } else {
      try {
        const decoded = decodeBase58(trimmed);
        if (decoded.length === 32 || decoded.length === 64) {
          seed = Buffer.from(decoded.slice(0, 32));
        }
      } catch {
        // Invalid secret format falls through to throw below
      }
    }
    if (!seed || seed.length !== 32) {
      throw new Error("Invalid FOREVER_SPONSOR_SECRET_KEY (expected 32-byte hex or Base58 Ed25519 key)");
    }
    const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
    const privateKey = crypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
    const publicKey = crypto.createPublicKey(privateKey);
    const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
    seed.fill(0);
    pkcs8.fill(0);
    return { privateKey, publicRaw: new Uint8Array(spki.subarray(spki.length - 32)) };
  }

  const kp = crypto.generateKeyPairSync("ed25519");
  const spki = kp.publicKey.export({ format: "der", type: "spki" }) as Buffer;
  return { privateKey: kp.privateKey, publicRaw: new Uint8Array(spki.subarray(spki.length - 32)) };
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

export class GaslessSponsorRelayer {
  private readonly sponsorPrivKey: crypto.KeyObject;
  private readonly sponsorPubRaw: Uint8Array;
  public readonly sponsorAddress: string;
  private readonly steward: StewardPolicyEngine;
  private readonly explicitDryRun?: boolean;
  private readonly explicitSolanaRpcUrl?: string | null;
  private readonly explicitIqSenderUrl?: string | null;
  private dryRunCounter = 0;

  constructor(
    steward: StewardPolicyEngine,
    options?: {
      dryRun?: boolean;
      solanaRpcUrl?: string | null;
      iqSenderUrl?: string | null;
      sponsorSecretKey?: string | null;
    },
  ) {
    this.steward = steward;
    this.explicitDryRun = options?.dryRun;
    this.explicitSolanaRpcUrl = options?.solanaRpcUrl;
    this.explicitIqSenderUrl = options?.iqSenderUrl;

    const kp = loadSponsorKeypair(
      options?.sponsorSecretKey !== undefined
        ? options.sponsorSecretKey
        : process.env.FOREVER_SPONSOR_SECRET_KEY,
    );
    this.sponsorPrivKey = kp.privateKey;
    this.sponsorPubRaw = kp.publicRaw;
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

  public async sponsorCodeInAction(params: {
    userId: string;
    action: string;
    payloadBytes: number;
    contentSha256: string;
    programId?: string;
    lamportsTransfer?: number;
    inactiveSubscriptionReason?: string | null;
    quotaExceededReason?: string | null;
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

    if (!dryRun && !rpcUrl) {
      return {
        ok: false,
        statusCode: 503,
        error:
          "On-chain broadcast is not configured. Set SOLANA_RPC_URL (or FOREVER_DRY_RUN=true for local dry-run).",
      };
    }

    const programId = params.programId || IQ_CODE_IN_PROGRAM_ID;
    const preBlocked =
      programId !== IQ_CODE_IN_PROGRAM_ID ||
      Boolean(params.inactiveSubscriptionReason) ||
      Boolean(params.quotaExceededReason) ||
      (params.lamportsTransfer ?? 0) > 0;

    let recentBlockhashBytes: Uint8Array | undefined;
    if (!dryRun && rpcUrl && !preBlocked) {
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
      throw new Error("Fail-closed: local Ed25519 signature verification failed on sponsored envelope");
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
