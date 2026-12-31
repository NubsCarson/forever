import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  EncryptedKeyBackup,
  PlanId,
  StewardAuditEntry,
  StewardPolicyConfig,
} from "../shared/types.js";
import { encodeBase58, isValidSolanaPubkey } from "./base58.js";
import { readJsonFile, sha256Hex, writeJsonFileAtomic } from "./storage.js";

/**
 * Local Self-Hosted Steward Policy Wallet Engine (compatible with @stwd/sdk / Steward-Fi/steward).
 *
 * Key design invariants:
 * - Ed25519 Solana signing keypair + X25519 DM keypair are sealed in an AES-256-GCM vault.
 * - Zero plaintext private keys are ever returned, serialized, or logged.
 * - Optional STEWARD_API_URL / STEWARD_API_KEY passthrough with local defense-in-depth checks.
 * - Strict fail-closed policy evaluator: ONLY IQLabs Code-In program
 *   9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs is allowlisted.
 * - Every decision (ALLOW or DENY) is appended to a hash-chained, Ed25519-signed audit log.
 */

export const IQ_CODE_IN_PROGRAM_ID = "9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs";
export const SOLANA_SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const SPL_TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const SPL_TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export const DEFAULT_DENIED_PROGRAMS = [
  SOLANA_SYSTEM_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  SPL_TOKEN_2022_PROGRAM_ID,
];

// ASN.1 DER prefixes for 32-byte raw Ed25519 keys (RFC 8410)
export const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export interface StewardVaultRecord {
  vaultId: string;
  userId: string;
  handle: string;
  solanaAddress: string;
  linkedPrivySolanaAddress?: string;
  ed25519PublicKeyHex: string;
  x25519PublicKeyHex: string;
  sealedPrivateMaterial: {
    ivHex: string;
    tagHex: string;
    ciphertextHex: string;
  };
  policy: StewardPolicyConfig;
  createdAt: string;
}

export interface PolicyEvaluationInput {
  userId: string;
  action: string;
  programId: string;
  estimatedRentLamports?: number;
  lamportsTransfer?: number;
  payloadHash?: string;
  inactiveSubscriptionReason?: string | null;
  quotaExceededReason?: string | null;
  recordSpend?: boolean;
}

export interface PolicyEvaluationResult {
  allowed: boolean;
  decision: "ALLOW" | "DENY";
  ruleId: string;
  reason: string;
  auditEntry: StewardAuditEntry;
}

export const INACTIVE_POLICY_CAPS = {
  maxRentPerTxLamports: 0,
  monthlySpendCapLamports: 0,
};

export const PLAN_POLICY_CAPS: Record<
  PlanId,
  { maxRentPerTxLamports: number; monthlySpendCapLamports: number }
> = {
  forever: {
    maxRentPerTxLamports: 5_000_000,
    monthlySpendCapLamports: 12_000_000,
  },
  plus: {
    maxRentPerTxLamports: 10_000_000,
    monthlySpendCapLamports: 35_000_000,
  },
  pro: {
    maxRentPerTxLamports: 15_000_000,
    monthlySpendCapLamports: 80_000_000,
  },
};

function computePolicyHash(policy: Omit<StewardPolicyConfig, "policyHash">): string {
  const canonical = JSON.stringify({
    policyId: policy.policyId,
    version: policy.version,
    programAllowlist: policy.programAllowlist,
    deniedPrograms: policy.deniedPrograms,
    denySystemTransfers: policy.denySystemTransfers,
    maxRentPerTxLamports: policy.maxRentPerTxLamports,
    monthlySpendCapLamports: policy.monthlySpendCapLamports,
    failClosed: policy.failClosed,
  });
  return sha256Hex(canonical);
}

function canonicalAuditSignable(entry: Omit<StewardAuditEntry, "entryHash" | "signatureHex">): string {
  return JSON.stringify({
    id: entry.id,
    seq: entry.seq,
    timestamp: entry.timestamp,
    userId: entry.userId,
    handle: entry.handle,
    action: entry.action,
    programId: entry.programId,
    decision: entry.decision,
    ruleId: entry.ruleId,
    reason: entry.reason,
    estimatedRentLamports: entry.estimatedRentLamports,
    lamportsTransfer: entry.lamportsTransfer,
    policyHash: entry.policyHash,
    payloadHash: entry.payloadHash,
    prevEntryHash: entry.prevEntryHash,
    signerPublicKeyHex: entry.signerPublicKeyHex,
  });
}

export function verifyEd25519SignatureHex(
  publicKeyHex: string,
  message: Uint8Array | Buffer,
  signature: Uint8Array | Buffer,
): boolean {
  try {
    const pubRaw = Buffer.from(publicKeyHex, "hex");
    if (pubRaw.length !== 32 || signature.length !== 64) {
      return false;
    }
    const spki = Buffer.concat([ED25519_SPKI_PREFIX, pubRaw]);
    const pubKeyObj = crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
    return crypto.verify(null, Buffer.from(message), pubKeyObj, Buffer.from(signature));
  } catch {
    return false;
  }
}

export function verifyStewardAuditEntry(entry: StewardAuditEntry): boolean {
  try {
    const signable = canonicalAuditSignable(entry);
    if (sha256Hex(signable) !== entry.entryHash) {
      return false;
    }
    return verifyEd25519SignatureHex(
      entry.signerPublicKeyHex,
      Buffer.from(signable, "utf8"),
      Buffer.from(entry.signatureHex, "hex"),
    );
  } catch {
    return false;
  }
}

export function verifyStewardAuditChain(entries: StewardAuditEntry[]): boolean {
  let prevHash = "0".repeat(64);
  for (const entry of entries) {
    if (entry.prevEntryHash !== prevHash || !verifyStewardAuditEntry(entry)) {
      return false;
    }
    prevHash = entry.entryHash;
  }
  return true;
}

interface SealedBlob {
  ivHex: string;
  tagHex: string;
  ciphertextHex: string;
}

interface PersistedStewardState {
  version: 1;
  authorityPublicKeyHex: string;
  sealedAuthorityPrivateKey: SealedBlob;
  globalAuditSeq: number;
  vaults: Record<string, StewardVaultRecord>;
  auditLogs: Record<string, StewardAuditEntry[]>;
}

const STEWARD_VAULTS_FILENAME = "steward-vaults.json";
const STEWARD_KEY_FILENAME = ".steward-vault.key";

function isSealedBlob(value: unknown): value is SealedBlob {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const blob = value as Record<string, unknown>;
  return (
    typeof blob.ivHex === "string" &&
    blob.ivHex.length > 0 &&
    typeof blob.tagHex === "string" &&
    blob.tagHex.length > 0 &&
    typeof blob.ciphertextHex === "string" &&
    blob.ciphertextHex.length > 0
  );
}

function resolveOrCreateVaultSecret(dataDir: string | null, explicitSecret?: string): string {
  const fromOption = typeof explicitSecret === "string" ? explicitSecret.trim() : "";
  if (fromOption.length > 0) {
    return fromOption;
  }
  const fromEnv =
    typeof process.env.STEWARD_VAULT_SECRET === "string"
      ? process.env.STEWARD_VAULT_SECRET.trim()
      : "";
  if (fromEnv.length > 0) {
    return fromEnv;
  }
  if (!dataDir) {
    return crypto.randomBytes(32).toString("hex");
  }

  const keyPath = path.join(dataDir, STEWARD_KEY_FILENAME);
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(keyPath)) {
      const existing = fs.readFileSync(keyPath, "utf8").trim();
      if (existing.length > 0) {
        return existing;
      }
    }
    const generated = crypto.randomBytes(32).toString("hex");
    try {
      fs.writeFileSync(keyPath, `${generated}\n`, {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      });
      fs.chmodSync(keyPath, 0o600);
      return generated;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === "EEXIST" && fs.existsSync(keyPath)) {
        const raced = fs.readFileSync(keyPath, "utf8").trim();
        if (raced.length > 0) {
          return raced;
        }
      }
      const tmpPath = `${keyPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      fs.writeFileSync(tmpPath, `${generated}\n`, { encoding: "utf8", mode: 0o600 });
      fs.chmodSync(tmpPath, 0o600);
      fs.renameSync(tmpPath, keyPath);
      return generated;
    }
  } catch {
    return crypto.randomBytes(32).toString("hex");
  }
}

export class StewardPolicyEngine {
  private readonly masterVaultKey: Buffer;
  private readonly dataFilePath: string | null;
  private readonly authorityPrivKey: crypto.KeyObject;
  private readonly sealedAuthorityPrivateKey: SealedBlob;
  public readonly authorityPublicKeyHex: string;
  public readonly remoteApiUrl: string | null;
  private readonly remoteApiKey: string | null;

  private readonly vaults = new Map<string, StewardVaultRecord>();
  private readonly auditLogs = new Map<string, StewardAuditEntry[]>();
  private globalAuditSeq = 0;

  constructor(options?: {
    vaultSecret?: string;
    dataDir?: string;
    remoteApiUrl?: string | null;
    remoteApiKey?: string | null;
  }) {
    const cleanDataDir =
      typeof options?.dataDir === "string" && options.dataDir.trim().length > 0
        ? options.dataDir.trim()
        : null;
    this.dataFilePath = cleanDataDir ? path.join(cleanDataDir, STEWARD_VAULTS_FILENAME) : null;

    const secret = resolveOrCreateVaultSecret(cleanDataDir, options?.vaultSecret);
    this.masterVaultKey = crypto.scryptSync(secret, "steward-local-vault-v1", 32);

    const hydrated = this.loadFromDisk();
    if (hydrated) {
      this.authorityPrivKey = hydrated.authorityPrivKey;
      this.authorityPublicKeyHex = hydrated.authorityPublicKeyHex;
      this.sealedAuthorityPrivateKey = hydrated.sealedAuthorityPrivateKey;
    } else {
      const authority = crypto.generateKeyPairSync("ed25519");
      this.authorityPrivKey = authority.privateKey;
      const authSpki = authority.publicKey.export({ format: "der", type: "spki" }) as Buffer;
      this.authorityPublicKeyHex = authSpki.subarray(authSpki.length - 32).toString("hex");

      const authPkcs8 = authority.privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
      const authSeedRaw = Buffer.from(authPkcs8.subarray(authPkcs8.length - 32));
      try {
        this.sealedAuthorityPrivateKey = this.sealMaterial(
          JSON.stringify({ authoritySeedHex: authSeedRaw.toString("hex") }),
        );
      } finally {
        authSeedRaw.fill(0);
        authPkcs8.fill(0);
      }
      this.persistToDisk();
    }

    const envUrl = options?.remoteApiUrl !== undefined ? options.remoteApiUrl : process.env.STEWARD_API_URL;
    const envKey = options?.remoteApiKey !== undefined ? options.remoteApiKey : process.env.STEWARD_API_KEY;
    this.remoteApiUrl = envUrl && envUrl.trim().length > 0 ? envUrl.trim().replace(/\/+$/, "") : null;
    this.remoteApiKey = envKey && envKey.trim().length > 0 ? envKey.trim() : null;
  }

  private loadFromDisk(): {
    authorityPrivKey: crypto.KeyObject;
    authorityPublicKeyHex: string;
    sealedAuthorityPrivateKey: SealedBlob;
  } | null {
    const parsed = readJsonFile<Partial<PersistedStewardState>>(this.dataFilePath);
    if (
      !parsed ||
      typeof parsed.authorityPublicKeyHex !== "string" ||
      !/^[0-9a-f]{64}$/i.test(parsed.authorityPublicKeyHex) ||
      !isSealedBlob(parsed.sealedAuthorityPrivateKey)
    ) {
      return null;
    }

    const unsealedAuth = this.unsealJson<{ authoritySeedHex?: string }>(
      parsed.sealedAuthorityPrivateKey,
    );
    if (
      !unsealedAuth ||
      typeof unsealedAuth.authoritySeedHex !== "string" ||
      !/^[0-9a-f]{64}$/i.test(unsealedAuth.authoritySeedHex)
    ) {
      throw new Error("Failed to unseal persisted Steward authority key");
    }

    const seedBuf = Buffer.from(unsealedAuth.authoritySeedHex, "hex");
    const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, seedBuf]);
    let authorityPrivKey: crypto.KeyObject;
    let derivedPubHex: string;
    try {
      authorityPrivKey = crypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
      const pubKey = crypto.createPublicKey(authorityPrivKey);
      const spki = pubKey.export({ format: "der", type: "spki" }) as Buffer;
      derivedPubHex = spki.subarray(spki.length - 32).toString("hex");
    } finally {
      seedBuf.fill(0);
      pkcs8.fill(0);
    }

    if (derivedPubHex.toLowerCase() !== parsed.authorityPublicKeyHex.toLowerCase()) {
      throw new Error("Persisted Steward authority public key mismatch");
    }

    if (
      typeof parsed.globalAuditSeq === "number" &&
      Number.isFinite(parsed.globalAuditSeq) &&
      parsed.globalAuditSeq >= 0
    ) {
      this.globalAuditSeq = Math.floor(parsed.globalAuditSeq);
    }

    if (parsed.vaults && typeof parsed.vaults === "object") {
      for (const [userId, rec] of Object.entries(parsed.vaults)) {
        if (
          rec &&
          typeof rec === "object" &&
          typeof rec.userId === "string" &&
          typeof rec.vaultId === "string" &&
          typeof rec.solanaAddress === "string" &&
          isSealedBlob(rec.sealedPrivateMaterial) &&
          rec.policy &&
          typeof rec.policy === "object"
        ) {
          this.vaults.set(userId, rec as StewardVaultRecord);
        }
      }
    }

    if (parsed.auditLogs && typeof parsed.auditLogs === "object") {
      for (const [userId, entries] of Object.entries(parsed.auditLogs)) {
        if (Array.isArray(entries)) {
          this.auditLogs.set(userId, entries as StewardAuditEntry[]);
        }
      }
    }

    return {
      authorityPrivKey,
      authorityPublicKeyHex: derivedPubHex,
      sealedAuthorityPrivateKey: parsed.sealedAuthorityPrivateKey,
    };
  }

  private persistToDisk(): void {
    if (!this.dataFilePath) return;
    const payload: PersistedStewardState = {
      version: 1,
      authorityPublicKeyHex: this.authorityPublicKeyHex,
      sealedAuthorityPrivateKey: this.sealedAuthorityPrivateKey,
      globalAuditSeq: this.globalAuditSeq,
      vaults: Object.fromEntries(this.vaults.entries()),
      auditLogs: Object.fromEntries(this.auditLogs.entries()),
    };
    writeJsonFileAtomic(this.dataFilePath, payload, { mode: 0o600 });
  }

  public getMode(): "local-self-hosted" | "remote-passthrough" {
    return this.remoteApiUrl ? "remote-passthrough" : "local-self-hosted";
  }

  public getEndpointLabel(): string {
    return this.remoteApiUrl || "local://steward-policy-engine";
  }

  private sealMaterial(plaintextJson: string): StewardVaultRecord["sealedPrivateMaterial"] {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.masterVaultKey, iv);
    const ct = Buffer.concat([cipher.update(plaintextJson, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      ivHex: iv.toString("hex"),
      tagHex: tag.toString("hex"),
      ciphertextHex: ct.toString("hex"),
    };
  }

  private unsealJson<T>(blob: SealedBlob): T {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      this.masterVaultKey,
      Buffer.from(blob.ivHex, "hex"),
    );
    decipher.setAuthTag(Buffer.from(blob.tagHex, "hex"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(blob.ciphertextHex, "hex")),
      decipher.final(),
    ]);
    try {
      return JSON.parse(plain.toString("utf8")) as T;
    } finally {
      plain.fill(0);
    }
  }

  private unsealMaterial(blob: StewardVaultRecord["sealedPrivateMaterial"]): {
    ed25519SeedHex: string;
    x25519SeedHex: string;
  } {
    return this.unsealJson<{
      ed25519SeedHex: string;
      x25519SeedHex: string;
    }>(blob);
  }

  public provisionUserVault(
    userId: string,
    handle: string,
    planId: PlanId | null = null,
    linkedPrivySolanaAddress?: string | null,
  ): StewardVaultRecord {
    const existing = this.vaults.get(userId);
    if (existing) {
      if (
        linkedPrivySolanaAddress &&
        isValidSolanaPubkey(linkedPrivySolanaAddress) &&
        existing.linkedPrivySolanaAddress !== linkedPrivySolanaAddress
      ) {
        existing.linkedPrivySolanaAddress = linkedPrivySolanaAddress;
        this.persistToDisk();
      }
      return existing;
    }

    const ed = crypto.generateKeyPairSync("ed25519");
    const edPubDer = ed.publicKey.export({ format: "der", type: "spki" }) as Buffer;
    const edPrivDer = ed.privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
    const edPubRaw = edPubDer.subarray(edPubDer.length - 32);
    const edSeedRaw = Buffer.from(edPrivDer.subarray(edPrivDer.length - 32));

    const x2 = crypto.generateKeyPairSync("x25519");
    const x2PubDer = x2.publicKey.export({ format: "der", type: "spki" }) as Buffer;
    const x2PrivDer = x2.privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
    const x2PubRaw = x2PubDer.subarray(x2PubDer.length - 32);
    const x2SeedRaw = Buffer.from(x2PrivDer.subarray(x2PrivDer.length - 32));

    const sealed = this.sealMaterial(
      JSON.stringify({
        ed25519SeedHex: edSeedRaw.toString("hex"),
        x25519SeedHex: x2SeedRaw.toString("hex"),
      }),
    );

    edSeedRaw.fill(0);
    x2SeedRaw.fill(0);

    const caps = planId ? PLAN_POLICY_CAPS[planId] : INACTIVE_POLICY_CAPS;
    const basePolicy = {
      policyId: `pol_${crypto.randomBytes(8).toString("hex")}`,
      version: "steward-iq-policy-v1",
      programAllowlist: [IQ_CODE_IN_PROGRAM_ID],
      deniedPrograms: [...DEFAULT_DENIED_PROGRAMS],
      denySystemTransfers: true,
      maxRentPerTxLamports: caps.maxRentPerTxLamports,
      monthlySpendCapLamports: caps.monthlySpendCapLamports,
      monthlySpentLamports: 0,
      failClosed: true as const,
    };

    const record: StewardVaultRecord = {
      vaultId: `stwd_${crypto.randomBytes(10).toString("hex")}`,
      userId,
      handle,
      solanaAddress: encodeBase58(edPubRaw),
      ...(linkedPrivySolanaAddress && isValidSolanaPubkey(linkedPrivySolanaAddress)
        ? { linkedPrivySolanaAddress }
        : {}),
      ed25519PublicKeyHex: edPubRaw.toString("hex"),
      x25519PublicKeyHex: x2PubRaw.toString("hex"),
      sealedPrivateMaterial: sealed,
      policy: {
        ...basePolicy,
        policyHash: computePolicyHash(basePolicy),
      },
      createdAt: new Date().toISOString(),
    };

    this.vaults.set(userId, record);
    this.auditLogs.set(userId, []);

    this.appendAuditEntry(record, {
      action: "identity.provision",
      programId: IQ_CODE_IN_PROGRAM_ID,
      decision: "ALLOW",
      ruleId: "vault-provision-sealed",
      reason: "Provisioned AES-256-GCM sealed Ed25519 and X25519 Steward vault with IQ Code-In allowlist",
      estimatedRentLamports: 0,
      lamportsTransfer: 0,
      payloadHash: sha256Hex(`${userId}:${record.solanaAddress}`),
    });

    return record;
  }

  public getVault(userId: string): StewardVaultRecord | null {
    return this.vaults.get(userId) || null;
  }

  public linkPrivySolanaAddress(userId: string, solanaAddress: string): void {
    const vault = this.vaults.get(userId);
    if (!vault || !isValidSolanaPubkey(solanaAddress)) return;
    if (vault.linkedPrivySolanaAddress !== solanaAddress) {
      vault.linkedPrivySolanaAddress = solanaAddress;
      this.persistToDisk();
    }
  }

  public updatePolicyForPlan(
    userId: string,
    planId: PlanId,
    reason: string,
    extraCreditsCapLamports = 0,
  ): StewardAuditEntry {
    const vault = this.vaults.get(userId);
    if (!vault) {
      throw new Error("Steward vault not found for user");
    }
    const caps = PLAN_POLICY_CAPS[planId];
    const safeExtra = Math.max(0, Math.floor(extraCreditsCapLamports));
    const updatedBase = {
      policyId: vault.policy.policyId,
      version: vault.policy.version,
      programAllowlist: [IQ_CODE_IN_PROGRAM_ID],
      deniedPrograms: [...DEFAULT_DENIED_PROGRAMS],
      denySystemTransfers: true,
      maxRentPerTxLamports: caps.maxRentPerTxLamports,
      monthlySpendCapLamports: caps.monthlySpendCapLamports + safeExtra,
      monthlySpentLamports: 0,
      failClosed: true as const,
    };
    vault.policy = {
      ...updatedBase,
      policyHash: computePolicyHash(updatedBase),
    };

    return this.appendAuditEntry(vault, {
      action: "billing.plan_activate",
      programId: IQ_CODE_IN_PROGRAM_ID,
      decision: "ALLOW",
      ruleId: "billing-plan-policy-refill",
      reason,
      estimatedRentLamports: 0,
      lamportsTransfer: 0,
      payloadHash: sha256Hex(`${userId}:${planId}:${safeExtra}:${vault.policy.policyHash}`),
    });
  }

  public addExtraCreditsCap(
    userId: string,
    extraLamports: number,
    reason: string,
  ): StewardAuditEntry {
    const vault = this.vaults.get(userId);
    if (!vault) {
      throw new Error("Steward vault not found for user");
    }
    const safeExtra = Math.max(0, Math.floor(extraLamports));
    const nextMonthlyCap = vault.policy.monthlySpendCapLamports + safeExtra;
    const nextPerTxCap =
      nextMonthlyCap > 0
        ? Math.max(
            vault.policy.maxRentPerTxLamports,
            Math.min(PLAN_POLICY_CAPS.forever.maxRentPerTxLamports, nextMonthlyCap),
          )
        : vault.policy.maxRentPerTxLamports;
    const updatedBase = {
      policyId: vault.policy.policyId,
      version: vault.policy.version,
      programAllowlist: [IQ_CODE_IN_PROGRAM_ID],
      deniedPrograms: [...DEFAULT_DENIED_PROGRAMS],
      denySystemTransfers: true,
      maxRentPerTxLamports: nextPerTxCap,
      monthlySpendCapLamports: nextMonthlyCap,
      monthlySpentLamports: vault.policy.monthlySpentLamports,
      failClosed: true as const,
    };
    vault.policy = {
      ...updatedBase,
      policyHash: computePolicyHash(updatedBase),
    };

    return this.appendAuditEntry(vault, {
      action: "billing.extra_credits_topup",
      programId: IQ_CODE_IN_PROGRAM_ID,
      decision: "ALLOW",
      ruleId: "billing-extra-credits-cap-topup",
      reason,
      estimatedRentLamports: 0,
      lamportsTransfer: 0,
      payloadHash: sha256Hex(`${userId}:extra:${safeExtra}:${vault.policy.policyHash}`),
    });
  }

  public getAuditLog(userId: string): StewardAuditEntry[] {
    return [...(this.auditLogs.get(userId) || [])];
  }

  private appendAuditEntry(
    vault: StewardVaultRecord,
    input: {
      action: string;
      programId: string;
      decision: "ALLOW" | "DENY";
      ruleId: string;
      reason: string;
      estimatedRentLamports: number;
      lamportsTransfer: number;
      payloadHash: string;
    },
  ): StewardAuditEntry {
    const existing = this.auditLogs.get(vault.userId) || [];
    const prevEntryHash =
      existing.length > 0 ? existing[existing.length - 1].entryHash : "0".repeat(64);
    this.globalAuditSeq += 1;

    const unsigned = {
      id: `aud_${crypto.randomBytes(8).toString("hex")}`,
      seq: this.globalAuditSeq,
      timestamp: new Date().toISOString(),
      userId: vault.userId,
      handle: vault.handle,
      action: input.action,
      programId: input.programId,
      decision: input.decision,
      ruleId: input.ruleId,
      reason: input.reason,
      estimatedRentLamports: input.estimatedRentLamports,
      lamportsTransfer: input.lamportsTransfer,
      policyHash: vault.policy.policyHash,
      payloadHash: input.payloadHash,
      prevEntryHash,
      signerPublicKeyHex: this.authorityPublicKeyHex,
    };

    const signable = canonicalAuditSignable(unsigned);
    const entryHash = sha256Hex(signable);
    const signatureHex = crypto
      .sign(null, Buffer.from(signable, "utf8"), this.authorityPrivKey)
      .toString("hex");

    const signed: StewardAuditEntry = {
      ...unsigned,
      entryHash,
      signatureHex,
    };

    existing.push(signed);
    this.auditLogs.set(vault.userId, existing);
    this.persistToDisk();
    return signed;
  }

  private async evaluateRemotePassthrough(
    vault: StewardVaultRecord,
    input: PolicyEvaluationInput,
  ): Promise<{ allowed: boolean; reason: string } | null> {
    if (!this.remoteApiUrl) {
      return null;
    }
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (this.remoteApiKey) {
        headers.Authorization = `Bearer ${this.remoteApiKey}`;
      }
      const res = await fetch(`${this.remoteApiUrl}/v1/policies/evaluate`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          vaultId: vault.vaultId,
          walletAddress: vault.linkedPrivySolanaAddress || vault.solanaAddress,
          action: input.action,
          programId: input.programId,
          estimatedRentLamports: input.estimatedRentLamports ?? 0,
          lamportsTransfer: input.lamportsTransfer ?? 0,
        }),
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) {
        return {
          allowed: false,
          reason: `Fail-closed: remote Steward API returned HTTP ${res.status}`,
        };
      }
      const body = (await res.json()) as { allowed?: boolean; reason?: string };
      if (body.allowed !== true) {
        return {
          allowed: false,
          reason: body.reason || "Fail-closed: denied by remote Steward policy engine",
        };
      }
      return { allowed: true, reason: body.reason || "Approved by remote Steward policy engine" };
    } catch (err) {
      return {
        allowed: false,
        reason: `Fail-closed: remote Steward API unreachable (${err instanceof Error ? err.message : "error"})`,
      };
    }
  }

  public async evaluatePolicy(input: PolicyEvaluationInput): Promise<PolicyEvaluationResult> {
    const vault = this.vaults.get(input.userId);
    if (!vault) {
      throw new Error("Fail-closed: Steward vault does not exist for user");
    }

    const action = (input.action || "").trim() || "unknown";
    const programId = (input.programId || "").trim();
    const estimatedRent = Number(input.estimatedRentLamports ?? 0);
    const lamportsTransfer = Number(input.lamportsTransfer ?? 0);
    const payloadHash = input.payloadHash || sha256Hex(`${action}:${programId}:${estimatedRent}:${lamportsTransfer}`);

    const deny = (ruleId: string, reason: string): PolicyEvaluationResult => {
      const auditEntry = this.appendAuditEntry(vault, {
        action,
        programId: programId || "<missing>",
        decision: "DENY",
        ruleId,
        reason,
        estimatedRentLamports: Number.isFinite(estimatedRent) ? estimatedRent : 0,
        lamportsTransfer: Number.isFinite(lamportsTransfer) ? lamportsTransfer : 0,
        payloadHash,
      });
      return {
        allowed: false,
        decision: "DENY",
        ruleId,
        reason,
        auditEntry,
      };
    };

    if (!isValidSolanaPubkey(programId)) {
      return deny("invalid-program-id", "Fail-closed: target programId is missing or invalid Solana address");
    }

    if (!vault.policy.programAllowlist.includes(programId)) {
      return deny(
        "program-not-allowlisted",
        `Fail-closed: program ${programId} is blocked; only IQ Code-In (${IQ_CODE_IN_PROGRAM_ID}) is allowed`,
      );
    }

    if (!Number.isFinite(lamportsTransfer) || lamportsTransfer < 0) {
      return deny("invalid-transfer-amount", "Fail-closed: invalid transfer amount");
    }
    if (vault.policy.denySystemTransfers && lamportsTransfer > 0) {
      return deny(
        "transfer-blocked",
        `Fail-closed: unauthorized native transfer of ${lamportsTransfer} lamports blocked by Steward policy`,
      );
    }

    if (input.inactiveSubscriptionReason) {
      return deny("no-active-subscription", input.inactiveSubscriptionReason);
    }

    if (input.quotaExceededReason) {
      return deny("plan-quota-exceeded", input.quotaExceededReason);
    }

    if (!Number.isFinite(estimatedRent) || estimatedRent < 0) {
      return deny("invalid-rent-estimate", "Fail-closed: invalid rent estimate");
    }
    if (estimatedRent > vault.policy.maxRentPerTxLamports) {
      return deny(
        "per-tx-rent-cap-exceeded",
        `Fail-closed: tx rent ${estimatedRent} lamports exceeds per-tx cap of ${vault.policy.maxRentPerTxLamports} lamports`,
      );
    }

    if (vault.policy.monthlySpentLamports + estimatedRent > vault.policy.monthlySpendCapLamports) {
      return deny(
        "monthly-spend-cap-exceeded",
        `Fail-closed: action would exceed monthly Steward cap (${vault.policy.monthlySpendCapLamports} lamports)`,
      );
    }

    const remoteResult = await this.evaluateRemotePassthrough(vault, input);
    if (remoteResult && !remoteResult.allowed) {
      return deny("remote-steward-denied", remoteResult.reason);
    }

    if (input.recordSpend && estimatedRent > 0) {
      vault.policy.monthlySpentLamports += estimatedRent;
    }

    const auditEntry = this.appendAuditEntry(vault, {
      action,
      programId,
      decision: "ALLOW",
      ruleId: "iq-code-in-allowlist-pass",
      reason: `Approved ${action} on IQ Code-In program within per-tx and monthly caps`,
      estimatedRentLamports: estimatedRent,
      lamportsTransfer: 0,
      payloadHash,
    });

    return {
      allowed: true,
      decision: "ALLOW",
      ruleId: "iq-code-in-allowlist-pass",
      reason: auditEntry.reason,
      auditEntry,
    };
  }

  public async signIfAllowed(
    input: PolicyEvaluationInput,
    messageBytes: Uint8Array,
  ): Promise<{ evaluation: PolicyEvaluationResult; signature: Uint8Array | null }> {
    const evaluation = await this.evaluatePolicy({
      ...input,
      recordSpend: true,
      payloadHash: input.payloadHash || sha256Hex(messageBytes),
    });

    if (!evaluation.allowed) {
      return { evaluation, signature: null };
    }

    const vault = this.vaults.get(input.userId);
    if (!vault) {
      throw new Error("Steward vault missing");
    }

    const unsealed = this.unsealMaterial(vault.sealedPrivateMaterial);
    const seedBuf = Buffer.from(unsealed.ed25519SeedHex, "hex");
    const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, seedBuf]);
    try {
      const privKey = crypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
      const sig = crypto.sign(null, Buffer.from(messageBytes), privKey);
      return { evaluation, signature: new Uint8Array(sig) };
    } finally {
      seedBuf.fill(0);
      pkcs8.fill(0);
    }
  }

  public exportEncryptedVaultBackup(
    userId: string,
    passphrase: string,
  ): { encryptedBackup: EncryptedKeyBackup; auditEntry: StewardAuditEntry } {
    if (typeof passphrase !== "string" || passphrase.trim().length < 8) {
      throw new Error("Passphrase must be at least 8 characters");
    }
    const vault = this.vaults.get(userId);
    if (!vault) {
      throw new Error("Steward vault not found");
    }

    const unsealed = this.unsealMaterial(vault.sealedPrivateMaterial);
    const payloadBuf = Buffer.from(
      JSON.stringify({
        vaultId: vault.vaultId,
        solanaAddress: vault.solanaAddress,
        ed25519SeedHex: unsealed.ed25519SeedHex,
        x25519SeedHex: unsealed.x25519SeedHex,
      }),
      "utf8",
    );

    const iterations = 120_000;
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const derivedKey = crypto.pbkdf2Sync(passphrase.trim(), salt, iterations, 32, "sha256");

    try {
      const cipher = crypto.createCipheriv("aes-256-gcm", derivedKey, iv);
      const ct = Buffer.concat([cipher.update(payloadBuf), cipher.final(), cipher.getAuthTag()]);

      const encryptedBackup: EncryptedKeyBackup = {
        format: "steward-vault-backup-v1",
        kdf: "PBKDF2-SHA256",
        iterations,
        cipher: "AES-256-GCM",
        saltHex: salt.toString("hex"),
        ivHex: iv.toString("hex"),
        ciphertextHex: ct.toString("hex"),
        solanaAddress: vault.solanaAddress,
        exportedAt: new Date().toISOString(),
      };

      const auditEntry = this.appendAuditEntry(vault, {
        action: "vault.export_encrypted",
        programId: IQ_CODE_IN_PROGRAM_ID,
        decision: "ALLOW",
        ruleId: "encrypted-backup-only",
        reason: "Exported passphrase-encrypted Steward vault backup (zero plaintext key exposure)",
        estimatedRentLamports: 0,
        lamportsTransfer: 0,
        payloadHash: sha256Hex(encryptedBackup.ciphertextHex),
      });

      return { encryptedBackup, auditEntry };
    } finally {
      payloadBuf.fill(0);
      derivedKey.fill(0);
    }
  }
}
