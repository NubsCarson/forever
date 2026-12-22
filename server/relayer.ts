import crypto from "node:crypto";
import type { RelayerReceipt } from "../shared/types.js";
import { decodeBase58, encodeBase58 } from "./base58.js";
import {
  IQ_CODE_IN_PROGRAM_ID,
  StewardPolicyEngine,
  verifyEd25519SignatureHex,
} from "./steward.js";

/**
 * Gasless Solana Sponsor Relayer Simulator (100% LOCAL DRY-RUN ONLY).
 *
 * - Builds real binary Solana Legacy Transaction wire envelopes targeting the IQLabs Code-In
 *   program (9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs).
 * - Uses a dedicated local treasury sponsor Ed25519 keypair as Account 0 (fee payer),
 *   so the user's Steward wallet requires 0 SOL.
 * - Signs with BOTH treasury sponsor and user's sealed Steward vault (only if Steward policy allows).
 * - Cryptographically verifies both Ed25519 signatures over the exact serialized Solana message.
 * - NEVER broadcasts to Solana mainnet or any RPC endpoint (0 real SOL spent).
 */

export const SOL_PER_MIB = 0.0022;
export const LAMPORTS_PER_SOL = 1_000_000_000;
export const LAMPORTS_PER_MIB = Math.round(SOL_PER_MIB * LAMPORTS_PER_SOL); // 2,200,000 lamports/MiB
export const IQ_CHUNK_BYTES = 900;
const BASE_TX_FEE_LAMPORTS = 5_000;

export function estimateCodeInRentLamports(payloadBytes: number): {
  chunkCount: number;
  rentLamports: number;
} {
  const safeBytes = Math.max(1, Math.floor(payloadBytes));
  const chunkCount = Math.max(1, Math.ceil(safeBytes / IQ_CHUNK_BYTES));
  // Calibrated directly to ~0.0022 SOL/MiB total IQ Code-In cost (min 1 base tx fee)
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
};

export interface BuiltSolanaEnvelope {
  messageBytes: Uint8Array;
  recentBlockhashBase58: string;
  chunkCount: number;
  rentLamports: number;
  contentSha256: string;
}

export interface ParsedSolanaEnvelope {
  numSignatures: number;
  signatures: Uint8Array[];
  feePayerAddress: string;
  authorAddress: string;
  programId: string;
  recentBlockhashBase58: string;
  messageBytes: Uint8Array;
  feePayerSigValid: boolean;
  authorSigValid: boolean;
}

export function verifySerializedSolanaTx(serializedTxBase64: string): ParsedSolanaEnvelope {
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
  // Message header: [numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts]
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

export class GaslessSponsorRelayer {
  private readonly sponsorPrivKey: crypto.KeyObject;
  private readonly sponsorPubRaw: Uint8Array;
  public readonly sponsorAddress: string;
  private readonly steward: StewardPolicyEngine;
  private dryRunCounter = 0;

  constructor(steward: StewardPolicyEngine) {
    this.steward = steward;
    const kp = crypto.generateKeyPairSync("ed25519");
    this.sponsorPrivKey = kp.privateKey;
    const spki = kp.publicKey.export({ format: "der", type: "spki" }) as Buffer;
    this.sponsorPubRaw = new Uint8Array(spki.subarray(spki.length - 32));
    this.sponsorAddress = encodeBase58(this.sponsorPubRaw);
  }

  public buildCodeInEnvelope(params: {
    authorAddress: string;
    programId?: string;
    action: string;
    payloadBytes: number;
    contentSha256: string;
  }): BuiltSolanaEnvelope {
    const programId = params.programId || IQ_CODE_IN_PROGRAM_ID;
    const { chunkCount, rentLamports } = estimateCodeInRentLamports(params.payloadBytes);

    const authorPubRaw = decodeBase58(params.authorAddress);
    const programPubRaw = decodeBase58(programId);

    // Deterministic local dry-run recent blockhash (zero mainnet RPC calls!)
    this.dryRunCounter += 1;
    const recentBlockhashRaw = new Uint8Array(
      crypto
        .createHash("sha256")
        .update(`iq-local-dry-run-blockhash:${this.dryRunCounter}:${params.contentSha256}`)
        .digest(),
    );

    // Instruction data: "IQCI" + v1 + actionByte + sha256(32) + byteLen(u32LE) + chunks(u16LE)
    const ixData = Buffer.alloc(4 + 1 + 1 + 32 + 4 + 2);
    ixData.write("IQCI", 0, "ascii");
    ixData.writeUInt8(1, 4);
    ixData.writeUInt8(ACTION_CODE_MAP[params.action] ?? 0x09, 5);
    Buffer.from(params.contentSha256, "hex").copy(ixData, 6, 0, 32);
    ixData.writeUInt32LE(Math.min(0xffffffff, Math.max(0, Math.floor(params.payloadBytes))), 38);
    ixData.writeUInt16LE(Math.min(0xffff, chunkCount), 42);

    // Solana Legacy Message binary format:
    // header: [numRequiredSignatures=2, numReadonlySigned=0, numReadonlyUnsigned=1]
    const header = new Uint8Array([2, 0, 1]);
    const accountKeys = concatBytes([
      encodeCompactU16(3),
      this.sponsorPubRaw, // index 0: fee payer (writable signer)
      authorPubRaw, // index 1: user Steward wallet (writable signer)
      programPubRaw, // index 2: IQ Code-In program (readonly unsigned)
    ]);

    const compiledInstruction = concatBytes([
      new Uint8Array([2]), // programIdIndex = 2
      encodeCompactU16(2), // 2 account indices
      new Uint8Array([0, 1]), // [feePayer, author]
      encodeCompactU16(ixData.length),
      new Uint8Array(ixData),
    ]);

    const messageBytes = concatBytes([
      header,
      accountKeys,
      recentBlockhashRaw,
      encodeCompactU16(1), // 1 instruction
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

  public async sponsorCodeInAction(params: {
    userId: string;
    action: string;
    payloadBytes: number;
    contentSha256: string;
    programId?: string;
    lamportsTransfer?: number;
    inactiveSubscriptionReason?: string | null;
    quotaExceededReason?: string | null;
  }): Promise<{ ok: true; receipt: RelayerReceipt } | { ok: false; statusCode: number; error: string; auditEntry: RelayerReceipt["auditEntry"] }> {
    const vault = this.steward.getVault(params.userId);
    if (!vault) {
      throw new Error("Steward vault missing for user");
    }

    const programId = params.programId || IQ_CODE_IN_PROGRAM_ID;
    const envelope = this.buildCodeInEnvelope({
      authorAddress: vault.solanaAddress,
      programId,
      action: params.action,
      payloadBytes: params.payloadBytes,
      contentSha256: params.contentSha256,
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

    // Treasury sponsor signs the exact same Solana message as Account 0 (Fee Payer)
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

    // Independent cryptographic verification before returning receipt
    const verified = verifySerializedSolanaTx(serializedTxBase64);
    if (!verified.feePayerSigValid || !verified.authorSigValid) {
      throw new Error("Fail-closed: local Ed25519 signature verification failed on sponsored envelope");
    }

    const receipt: RelayerReceipt = {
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
    };

    return { ok: true, receipt };
  }
}
