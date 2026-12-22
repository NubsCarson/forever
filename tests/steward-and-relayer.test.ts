import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import { decodeBase58, encodeBase58 } from "../server/base58.js";
import {
  GaslessSponsorRelayer,
  estimateCodeInRentLamports,
  verifySerializedSolanaTx,
} from "../server/relayer.js";
import {
  IQ_CODE_IN_PROGRAM_ID,
  PLAN_POLICY_CAPS,
  SOLANA_SYSTEM_PROGRAM_ID,
  SPL_TOKEN_2022_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  StewardPolicyEngine,
  verifyStewardAuditChain,
  verifyStewardAuditEntry,
} from "../server/steward.js";

describe("Base58 & Steward Policy Wallet Engine", () => {
  it("round-trips Solana 32-byte addresses including IQ Code-In and System Program", () => {
    const iqBytes = decodeBase58(IQ_CODE_IN_PROGRAM_ID);
    assert.equal(iqBytes.length, 32);
    assert.equal(encodeBase58(iqBytes), IQ_CODE_IN_PROGRAM_ID);

    const sysBytes = decodeBase58(SOLANA_SYSTEM_PROGRAM_ID);
    assert.equal(sysBytes.length, 32);
    assert.ok(sysBytes.every((b) => b === 0));
    assert.equal(encodeBase58(sysBytes), SOLANA_SYSTEM_PROGRAM_ID);
  });

  it("seals Ed25519 and X25519 keys in AES-256-GCM with zero plaintext key exposure and 0 cap when inactive", () => {
    const steward = new StewardPolicyEngine({ vaultSecret: "test-vault-secret-12345" });
    const vault = steward.provisionUserVault("usr_1", "@alex", null);

    assert.equal(decodeBase58(vault.solanaAddress).length, 32);
    assert.match(vault.ed25519PublicKeyHex, /^[0-9a-f]{64}$/);
    assert.match(vault.x25519PublicKeyHex, /^[0-9a-f]{64}$/);
    assert.ok(vault.sealedPrivateMaterial.ciphertextHex.length > 64);

    // Ensure no raw private key field exists anywhere in serialized vault
    const serialized = JSON.stringify(vault);
    assert.equal(serialized.includes("ed25519SeedHex"), false);
    assert.equal(serialized.includes("x25519SeedHex"), false);
    assert.equal(serialized.includes("privateKey"), false);
    assert.deepEqual(vault.policy.programAllowlist, [IQ_CODE_IN_PROGRAM_ID]);
    assert.equal(vault.policy.failClosed, true);
    assert.equal(vault.policy.maxRentPerTxLamports, 0);
    assert.equal(vault.policy.monthlySpendCapLamports, 0);

    // Verify prepaid positive-margin plan policy caps
    assert.deepEqual(PLAN_POLICY_CAPS.forever, {
      maxRentPerTxLamports: 5_000_000,
      monthlySpendCapLamports: 12_000_000,
    });
    assert.deepEqual(PLAN_POLICY_CAPS.plus, {
      maxRentPerTxLamports: 10_000_000,
      monthlySpendCapLamports: 35_000_000,
    });
    assert.deepEqual(PLAN_POLICY_CAPS.pro, {
      maxRentPerTxLamports: 15_000_000,
      monthlySpendCapLamports: 80_000_000,
    });
  });

  it("blocks non-IQ programs, unauthorized transfers, inactive subscriptions, rent caps, and supports Extra Credits cap top-up", async () => {
    const steward = new StewardPolicyEngine({ vaultSecret: "policy-test-secret" });
    steward.provisionUserVault("usr_policy", "@tester", "forever");

    // 1. Block System Program
    const sysDeny = await steward.evaluatePolicy({
      userId: "usr_policy",
      action: "sol.transfer",
      programId: SOLANA_SYSTEM_PROGRAM_ID,
      lamportsTransfer: 100_000,
    });
    assert.equal(sysDeny.allowed, false);
    assert.equal(sysDeny.decision, "DENY");
    assert.equal(sysDeny.ruleId, "program-not-allowlisted");

    // 2. Block SPL Token & Token-2022 programs
    for (const badProgram of [SPL_TOKEN_PROGRAM_ID, SPL_TOKEN_2022_PROGRAM_ID, "not-a-pubkey"]) {
      const denied = await steward.evaluatePolicy({
        userId: "usr_policy",
        action: "token.transfer",
        programId: badProgram,
      });
      assert.equal(denied.allowed, false);
      assert.equal(denied.decision, "DENY");
    }

    // 3. Block native lamports transfer even when programId is IQ Code-In
    const transferDeny = await steward.evaluatePolicy({
      userId: "usr_policy",
      action: "feed.post",
      programId: IQ_CODE_IN_PROGRAM_ID,
      lamportsTransfer: 1,
    });
    assert.equal(transferDeny.allowed, false);
    assert.equal(transferDeny.ruleId, "transfer-blocked");

    // 4. Block inactive subscription fail-closed
    const inactiveDeny = await steward.evaluatePolicy({
      userId: "usr_policy",
      action: "feed.post",
      programId: IQ_CODE_IN_PROGRAM_ID,
      estimatedRentLamports: 5_000,
      inactiveSubscriptionReason: "Active monthly pass required.",
    });
    assert.equal(inactiveDeny.allowed, false);
    assert.equal(inactiveDeny.ruleId, "no-active-subscription");

    // 5. Block over-quota action
    const quotaDeny = await steward.evaluatePolicy({
      userId: "usr_policy",
      action: "feed.post",
      programId: IQ_CODE_IN_PROGRAM_ID,
      estimatedRentLamports: 5_000,
      quotaExceededReason: "Monthly usage reached 100%.",
    });
    assert.equal(quotaDeny.allowed, false);
    assert.equal(quotaDeny.ruleId, "plan-quota-exceeded");

    // 6. Block per-tx rent cap exceeded (> 5,000,000 lamports on Forever plan)
    const perTxDeny = await steward.evaluatePolicy({
      userId: "usr_policy",
      action: "vault.upload",
      programId: IQ_CODE_IN_PROGRAM_ID,
      estimatedRentLamports: 6_000_000,
    });
    assert.equal(perTxDeny.allowed, false);
    assert.equal(perTxDeny.ruleId, "per-tx-rent-cap-exceeded");

    // 7. Block monthly spend cap exceeded after cumulative allowed spends (12,000,000 lamports cap)
    const allow1 = await steward.evaluatePolicy({
      userId: "usr_policy",
      action: "vault.upload",
      programId: IQ_CODE_IN_PROGRAM_ID,
      estimatedRentLamports: 5_000_000,
      recordSpend: true,
    });
    const allow2 = await steward.evaluatePolicy({
      userId: "usr_policy",
      action: "vault.upload",
      programId: IQ_CODE_IN_PROGRAM_ID,
      estimatedRentLamports: 5_000_000,
      recordSpend: true,
    });
    assert.equal(allow1.allowed, true);
    assert.equal(allow2.allowed, true);

    const monthlyDeny = await steward.evaluatePolicy({
      userId: "usr_policy",
      action: "vault.upload",
      programId: IQ_CODE_IN_PROGRAM_ID,
      estimatedRentLamports: 3_000_000,
      recordSpend: true,
    });
    assert.equal(monthlyDeny.allowed, false);
    assert.equal(monthlyDeny.ruleId, "monthly-spend-cap-exceeded");

    // 8. Prepaid Extra Credits top-up raises Steward monthlySpendCapLamports with signed ALLOW audit
    const topupAudit = steward.addExtraCreditsCap(
      "usr_policy",
      15_000_000,
      "Prepaid +$5 Extra Usage cap increase",
    );
    assert.equal(topupAudit.action, "billing.extra_credits_topup");
    assert.equal(topupAudit.decision, "ALLOW");
    assert.equal(verifyStewardAuditEntry(topupAudit), true);
    assert.equal(steward.getVault("usr_policy")?.policy.monthlySpendCapLamports, 27_000_000);

    // Now the 3,000,000 lamport write succeeds under the expanded prepaid cap
    const allowAfterTopup = await steward.evaluatePolicy({
      userId: "usr_policy",
      action: "vault.upload",
      programId: IQ_CODE_IN_PROGRAM_ID,
      estimatedRentLamports: 3_000_000,
      recordSpend: true,
    });
    assert.equal(allowAfterTopup.allowed, true);

    // 9. Verify cryptographic Ed25519 signatures and hash-chain across ALL entries
    const entries = steward.getAuditLog("usr_policy");
    assert.ok(entries.length >= 12);
    assert.equal(verifyStewardAuditChain(entries), true);

    // 10. Tampering with ANY audit entry breaks cryptographic verification immediately
    const tampered = { ...entries[1], decision: "ALLOW" as const };
    assert.equal(verifyStewardAuditEntry(tampered), false);

    const brokenChain = [...entries];
    brokenChain[2] = { ...brokenChain[2], reason: "forged reason" };
    assert.equal(verifyStewardAuditChain(brokenChain), false);
  });

  it("exports passphrase-encrypted vault backup that decrypts only with the right passphrase", () => {
    const steward = new StewardPolicyEngine({ vaultSecret: "backup-secret" });
    const vault = steward.provisionUserVault("usr_backup", "@backup", "forever");

    assert.throws(() => steward.exportEncryptedVaultBackup("usr_backup", "short"));

    const { encryptedBackup, auditEntry } = steward.exportEncryptedVaultBackup(
      "usr_backup",
      "correct horse battery staple",
    );
    assert.equal(encryptedBackup.format, "steward-vault-backup-v1");
    assert.equal(encryptedBackup.solanaAddress, vault.solanaAddress);
    assert.equal(verifyStewardAuditEntry(auditEntry), true);

    // Decrypt using standard PBKDF2-SHA256 + AES-256-GCM
    const key = crypto.pbkdf2Sync(
      "correct horse battery staple",
      Buffer.from(encryptedBackup.saltHex, "hex"),
      encryptedBackup.iterations,
      32,
      "sha256",
    );
    const fullCt = Buffer.from(encryptedBackup.ciphertextHex, "hex");
    const ct = fullCt.subarray(0, fullCt.length - 16);
    const tag = fullCt.subarray(fullCt.length - 16);
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(encryptedBackup.ivHex, "hex"),
    );
    decipher.setAuthTag(tag);
    const plain = JSON.parse(Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8"));
    assert.equal(plain.solanaAddress, vault.solanaAddress);
    assert.match(plain.ed25519SeedHex, /^[0-9a-f]{64}$/);
  });

  it("fails closed when remote STEWARD_API_URL is configured but unreachable", async () => {
    const steward = new StewardPolicyEngine({
      vaultSecret: "remote-fail-closed-test",
      remoteApiUrl: "http://127.0.0.1:1",
      remoteApiKey: "test-key",
    });
    steward.provisionUserVault("usr_remote", "@remote", "forever");
    const result = await steward.evaluatePolicy({
      userId: "usr_remote",
      action: "feed.post",
      programId: IQ_CODE_IN_PROGRAM_ID,
      estimatedRentLamports: 5_000,
    });
    assert.equal(result.allowed, false);
    assert.equal(result.ruleId, "remote-steward-denied");
  });
});

describe("Gasless Solana Sponsor Relayer Simulator", () => {
  it("builds dual-signed Solana IQ Code-In tx envelopes with 0 user SOL and 0 mainnet calls", async () => {
    const steward = new StewardPolicyEngine({ vaultSecret: "relayer-secret" });
    const vault = steward.provisionUserVault("usr_relayer", "@alex", "forever");
    const relayer = new GaslessSponsorRelayer(steward);

    // Spy on globalThis.fetch to prove 0 network / mainnet RPC calls happen
    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("Network call forbidden during local dry-run relayer signing");
    }) as typeof fetch;

    try {
      const content = Buffer.from("Hello permanent Solana world via Steward!");
      const sha256 = crypto.createHash("sha256").update(content).digest("hex");

      const sponsored = await relayer.sponsorCodeInAction({
        userId: "usr_relayer",
        action: "feed.post",
        payloadBytes: content.length,
        contentSha256: sha256,
      });

      assert.equal(fetchCalls, 0);
      assert.equal(sponsored.ok, true);
      if (!sponsored.ok) return;

      const receipt = sponsored.receipt;
      assert.equal(receipt.mode, "local-dry-run");
      assert.equal(receipt.broadcasted, false);
      assert.equal(receipt.userSolSpent, 0);
      assert.equal(receipt.programId, IQ_CODE_IN_PROGRAM_ID);
      assert.equal(receipt.feePayer, relayer.sponsorAddress);
      assert.equal(receipt.authorAddress, vault.solanaAddress);
      assert.notEqual(receipt.feePayer, receipt.authorAddress);
      assert.equal(verifyStewardAuditEntry(receipt.auditEntry), true);

      // Independently parse & verify binary Solana legacy tx wire format and BOTH Ed25519 signatures
      const parsed = verifySerializedSolanaTx(receipt.serializedTxBase64);
      assert.equal(parsed.numSignatures, 2);
      assert.equal(parsed.feePayerAddress, relayer.sponsorAddress);
      assert.equal(parsed.authorAddress, vault.solanaAddress);
      assert.equal(parsed.programId, IQ_CODE_IN_PROGRAM_ID);
      assert.equal(parsed.feePayerSigValid, true);
      assert.equal(parsed.authorSigValid, true);

      // Prove relayer refuses to sign when targeting non-IQ program
      const blocked = await relayer.sponsorCodeInAction({
        userId: "usr_relayer",
        action: "sol.transfer",
        programId: SOLANA_SYSTEM_PROGRAM_ID,
        payloadBytes: 64,
        contentSha256: sha256,
      });
      assert.equal(blocked.ok, false);
      if (!blocked.ok) {
        assert.equal(blocked.statusCode, 403);
        assert.equal(blocked.auditEntry.decision, "DENY");
      }

      // Prove relayer returns 402 when inactiveSubscriptionReason is set
      const inactiveBlocked = await relayer.sponsorCodeInAction({
        userId: "usr_relayer",
        action: "feed.post",
        payloadBytes: 64,
        contentSha256: sha256,
        inactiveSubscriptionReason: "Active monthly pass required.",
      });
      assert.equal(inactiveBlocked.ok, false);
      if (!inactiveBlocked.ok) {
        assert.equal(inactiveBlocked.statusCode, 402);
        assert.equal(inactiveBlocked.auditEntry.ruleId, "no-active-subscription");
      }

      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("calibrates IQ Code-In rent estimates to ~0.0022 SOL/MiB", () => {
    const oneMiB = estimateCodeInRentLamports(1_048_576);
    assert.equal(oneMiB.rentLamports, 2_200_000);
    assert.ok(oneMiB.chunkCount > 1000);
  });
});
