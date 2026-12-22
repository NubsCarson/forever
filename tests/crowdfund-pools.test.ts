import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type {
  CreatePoolResponse,
  PledgePoolResponse,
  PoolDetailResponse,
  PoolsListResponse,
  RefundPoolResponse,
  SimulateExpirePoolResponse,
  WithdrawPoolResponse,
} from "../shared/types.js";
import { createApp } from "../server/app.js";
import { decodeBase58, isValidSolanaPubkey } from "../server/base58.js";
import {
  CrowdfundPoolService,
  computeCurrentCurveMultiplier,
  computePatronCurveShares,
  quoteLargeFileInscription,
  type PoolCreditsLedger,
  type PoolStewardSigner,
} from "../server/pools.js";

class MockPrepaidLedger implements PoolCreditsLedger {
  public readonly balances = new Map<string, number>();
  public readonly events: Array<{
    type: "debit" | "credit";
    userId: string;
    amountCents: number;
    reason: string;
  }> = [];

  public setBalance(userId: string, cents: number): void {
    this.balances.set(userId, cents);
  }

  public getBalance(userId: string): number {
    return this.balances.get(userId) ?? 0;
  }

  public debitExtraCredits(
    userId: string,
    amountCents: number,
    reason: string,
  ): { ok: true; usage: { extraCreditsCents: number } } | { ok: false; statusCode: number; error: string } {
    const current = this.getBalance(userId);
    if (!Number.isInteger(amountCents) || amountCents <= 0 || current < amountCents) {
      return {
        ok: false,
        statusCode: 402,
        error: "Insufficient prepaid Extra Usage credits.",
      };
    }
    const next = current - amountCents;
    this.balances.set(userId, next);
    this.events.push({ type: "debit", userId, amountCents, reason });
    return { ok: true, usage: { extraCreditsCents: next } };
  }

  public creditExtraCredits(
    userId: string,
    amountCents: number,
    reason: string,
  ): { extraCreditsCents: number } {
    const next = this.getBalance(userId) + amountCents;
    this.balances.set(userId, next);
    this.events.push({ type: "credit", userId, amountCents, reason });
    return { extraCreditsCents: next };
  }
}

describe("Crowdfund-to-Inscribe Refundable Escrow & Early-Backer Curve Engine", () => {
  it("computes exact Early-Backer Patron Curve shares (1.50x early -> 1.00x late) and is split-invariant", () => {
    assert.equal(computeCurrentCurveMultiplier(0, 10000), 1.5);
    assert.equal(computeCurrentCurveMultiplier(5000, 10000), 1.25);
    assert.equal(computeCurrentCurveMultiplier(10000, 10000), 1.0);

    // $10 at 0% funded on a $100 target: p0 = 0.0, p1 = 0.1, avg = 1.475 -> 1475 shares
    const early = computePatronCurveShares(0, 1000, 10000);
    assert.equal(early.startMultiplier, 1.5);
    assert.equal(early.endMultiplier, 1.45);
    assert.equal(early.avgMultiplier, 1.475);
    assert.equal(early.patronShares, 1475);

    // $10 at 90% funded on a $100 target: p0 = 0.9, p1 = 1.0, avg = 1.025 -> 1025 shares
    const late = computePatronCurveShares(9000, 1000, 10000);
    assert.equal(late.startMultiplier, 1.05);
    assert.equal(late.endMultiplier, 1.0);
    assert.equal(late.avgMultiplier, 1.025);
    assert.equal(late.patronShares, 1025);

    assert.ok(early.patronShares > late.patronShares);
    assert.ok(early.avgMultiplier > late.avgMultiplier);

    // Split-invariance: funding 0 -> 50% then 50% -> 100% equals funding 0 -> 100% in one shot
    const firstHalf = computePatronCurveShares(0, 5000, 10000);
    const secondHalf = computePatronCurveShares(5000, 5000, 10000);
    const allAtOnce = computePatronCurveShares(0, 10000, 10000);
    assert.equal(firstHalf.patronShares + secondHalf.patronShares, allAtOnce.patronShares);
    assert.equal(allAtOnce.avgMultiplier, 1.25);
    assert.equal(allAtOnce.patronShares, 12500);
  });

  it("quotes IQ Code-In large-file costs with clamping and validates createPool inputs", () => {
    const smallQuote = quoteLargeFileInscription(2);
    assert.equal(smallQuote.fileSizeMb, 10);
    assert.equal(smallQuote.sizeBytes, 10 * 1024 * 1024);
    assert.equal(smallQuote.chunkCount, Math.ceil((10 * 1024 * 1024) / 800));
    assert.equal(smallQuote.estimatedSol, 0.022);
    assert.equal(smallQuote.targetCents, 500);

    const festivalQuote = quoteLargeFileInscription(180);
    assert.equal(festivalQuote.fileSizeMb, 180);
    assert.equal(festivalQuote.chunkCount, Math.ceil((180 * 1024 * 1024) / 800));
    assert.equal(festivalQuote.estimatedSol, 0.396);
    assert.equal(festivalQuote.targetCents, 6800);

    const hugeQuote = quoteLargeFileInscription(99999);
    assert.equal(hugeQuote.fileSizeMb, 5000);
    assert.equal(hugeQuote.estimatedSol, 11);
    assert.equal(hugeQuote.targetCents, 190000);

    const ledger = new MockPrepaidLedger();
    const now = Date.UTC(2026, 11, 22, 12, 0, 0);
    const service = new CrowdfundPoolService(ledger, { nowMs: now });

    // Pre-seeded pools check
    const seeded = service.listPools(null, now);
    assert.equal(seeded.length, 3);
    const concert = seeded.find((p) => p.title === "Full 1080p Live Festival Concert Cut");
    const voice = seeded.find((p) => p.title === "Open-Weight Voice Studio Pack (Lossless)");
    const score = seeded.find((p) => p.title === "90s Ambient Film Score Archive (FLAC)");
    assert.ok(concert && voice && score);
    assert.equal(concert.targetCents, 6800);
    assert.equal(concert.raisedCents, 4400);
    assert.equal(concert.backersCount, 3);
    assert.equal(voice.targetCents, 12000);
    assert.equal(voice.raisedCents, 3500);
    assert.equal(voice.backersCount, 2);
    assert.ok(voice.currentMultiplier > 1.34 && voice.currentMultiplier < 1.37);
    assert.equal(score.targetCents, 3600);
    assert.equal(score.raisedCents, 1500);
    assert.ok(isValidSolanaPubkey(concert.escrowPdaAddress));

    const creator = { userId: "usr_creator", handle: "@nova", displayName: "Nova" };

    // Validation rejections
    const badSize = service.createPool(
      creator,
      {
        title: "Too Small Archive",
        description: "File below the 10 MB minimum threshold.",
        category: "Archive",
        fileSizeMb: 5,
      },
      now,
    );
    assert.equal(badSize.ok, false);
    if (!badSize.ok) assert.equal(badSize.statusCode, 400);

    const badCategory = service.createPool(
      creator,
      {
        title: "Invalid Category Pool",
        description: "Testing strict category validation rules.",
        category: "UnknownType",
        fileSizeMb: 50,
      },
      now,
    );
    assert.equal(badCategory.ok, false);
    if (!badCategory.ok) assert.equal(badCategory.statusCode, 400);

    const badSha = service.createPool(
      creator,
      {
        title: "Bad Hash Pool",
        description: "Testing invalid SHA-256 hex rejection.",
        category: "Archive",
        fileSizeMb: 50,
        contentSha256: "not-a-valid-sha256",
      },
      now,
    );
    assert.equal(badSha.ok, false);
    if (!badSha.ok) assert.equal(badSha.statusCode, 400);

    // Valid creation
    const created = service.createPool(
      creator,
      {
        title: "Independent Short Film Master (ProRes)",
        description: "Master print of an independent short film ready for permanent storage.",
        category: "Video",
        fileSizeMb: 100,
        deadlineHours: 48,
      },
      now,
    );
    assert.equal(created.ok, true);
    if (created.ok) {
      assert.equal(created.pool.status, "funding");
      assert.equal(created.pool.targetCents, 3800);
      assert.equal(created.pool.raisedCents, 0);
      assert.equal(created.pool.currentMultiplier, 1.5);
      assert.equal(created.pool.estimatedChunks, Math.ceil((100 * 1024 * 1024) / 800));
      assert.ok(isValidSolanaPubkey(created.pool.escrowPdaAddress));
      assert.match(created.pool.contentSha256, /^[0-9a-f]{64}$/);
    }
  });

  it("enforces 402 fail-closed debit, caps over-pledging at remaining target, and graduates at 100% with Patron ranks & txSignature", async () => {
    const ledger = new MockPrepaidLedger();
    let signerCalls = 0;
    const signer: PoolStewardSigner = {
      async signInscription(params) {
        signerCalls += 1;
        return {
          txSignature: `SignedTx${params.poolId.slice(-8)}${"1".repeat(60)}`,
          chunkCount: Math.ceil(params.sizeBytes / 800),
        };
      },
    };

    const now = Date.UTC(2026, 11, 22, 12, 0, 0);
    const service = new CrowdfundPoolService(ledger, { signer, nowMs: now });
    const created = service.createPool(
      { userId: "usr_owner", handle: "@owner", displayName: "Owner" },
      {
        title: "Indie Synth Stem Collection",
        description: "Full dry and wet modular synth multitracks for permanent archive.",
        category: "Music",
        fileSizeMb: 50, // target = 1900 cents ($19)
        deadlineHours: 24,
      },
      now,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const poolId = created.pool.id;
    assert.equal(created.pool.targetCents, 1900);

    const alice = { userId: "usr_alice", handle: "@alice", displayName: "Alice" };
    const bob = { userId: "usr_bob", handle: "@bob", displayName: "Bob" };

    // 1. Fail-closed 402 when balance is $0
    const denied = await service.pledgeToPool(alice, poolId, 950, now);
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.statusCode, 402);
    assert.equal(service.getPool(poolId, alice.userId, now)?.raisedCents, 0);

    // 2. Reject pledges below $1.00 minimum
    ledger.setBalance(alice.userId, 5000);
    const tooSmall = await service.pledgeToPool(alice, poolId, 50, now);
    assert.equal(tooSmall.ok, false);
    if (!tooSmall.ok) assert.equal(tooSmall.statusCode, 400);

    // 3. Alice pledges $9.50 (first half: 0% -> 50%, avg 1.375x)
    const p1 = await service.pledgeToPool(alice, poolId, 950, now + 1000);
    assert.equal(p1.ok, true);
    if (!p1.ok) return;
    assert.equal(p1.chargedCents, 950);
    assert.equal(p1.cappedToRemaining, false);
    assert.equal(p1.graduated, false);
    assert.equal(p1.pledge.patronShares, Math.round(950 * 1.375));
    assert.equal(p1.pool.myPledgeCents, 950);
    assert.equal(p1.pool.myPatronRank, 1);
    assert.equal(p1.pool.canWithdraw, true);
    assert.equal(p1.pool.canClaimRefund, false);
    assert.equal(ledger.getBalance(alice.userId), 4050);

    // 4. Bob tries to pledge $25.00 when only $9.50 remains -> capped cleanly to $9.50!
    ledger.setBalance(bob.userId, 3000);
    const p2 = await service.pledgeToPool(bob, poolId, 2500, now + 2000);
    assert.equal(p2.ok, true);
    if (!p2.ok) return;
    assert.equal(p2.requestedCents, 2500);
    assert.equal(p2.chargedCents, 950);
    assert.equal(p2.cappedToRemaining, true);
    assert.equal(p2.graduated, true);
    assert.equal(signerCalls, 1);
    assert.equal(ledger.getBalance(bob.userId), 2050); // Only charged exact remaining 950 cents!

    // Pool is now inscribed, Alice is #1 Patron (higher curve shares for equal $9.50), Bob is #2
    assert.equal(p2.pool.status, "inscribed");
    assert.equal(p2.pool.raisedCents, 1900);
    assert.equal(p2.pool.progressPercent, 100);
    assert.equal(p2.pool.canWithdraw, false);
    assert.equal(p2.pool.canClaimRefund, false);
    assert.ok(p2.pool.inscribedAt);
    assert.ok(p2.pool.inscriptionTxSignature?.startsWith("SignedTx"));
    assert.equal(p2.pool.topPatrons.length, 2);
    assert.equal(p2.pool.topPatrons[0].handle, "@alice");
    assert.equal(p2.pool.topPatrons[0].patronRank, 1);
    assert.equal(p2.pool.topPatrons[1].handle, "@bob");
    assert.equal(p2.pool.topPatrons[1].patronRank, 2);
    assert.ok(p2.pool.topPatrons[0].patronShares > p2.pool.topPatrons[1].patronShares);

    // Verify all pledges transitioned to "inscribed"
    const pledges = service.getPoolPledges(poolId, now + 3000);
    assert.equal(pledges.length, 2);
    assert.ok(pledges.every((p) => p.status === "inscribed"));

    // Late pledge & withdraw after graduation are both blocked
    const latePledge = await service.pledgeToPool(alice, poolId, 500, now + 4000);
    assert.equal(latePledge.ok, false);
    if (!latePledge.ok) assert.equal(latePledge.statusCode, 400);

    const postInscribeWithdraw = service.withdrawPledge(alice, poolId, now + 4000);
    assert.equal(postInscribeWithdraw.ok, false);
    if (!postInscribeWithdraw.ok) assert.equal(postInscribeWithdraw.statusCode, 400);
  });

  it("graduates with deterministic Base58 fallback txSignature when PoolStewardSigner is omitted", async () => {
    const ledger = new MockPrepaidLedger();
    const now = Date.UTC(2026, 11, 22, 12, 0, 0);
    const service = new CrowdfundPoolService(ledger, { nowMs: now });
    const created = service.createPool(
      { userId: "usr_a", handle: "@a", displayName: "A" },
      {
        title: "Compact Research Dataset",
        description: "Open scientific measurements dataset for permanent lookup.",
        category: "Archive",
        fileSizeMb: 10, // target = 500 cents
      },
      now,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;

    ledger.setBalance("usr_a", 1000);
    const res = await service.pledgeToPool(
      { userId: "usr_a", handle: "@a", displayName: "A" },
      created.pool.id,
      500,
      now + 1000,
    );
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.graduated, true);
    assert.equal(res.pool.status, "inscribed");
    assert.ok(res.pool.inscriptionTxSignature);
    assert.equal(decodeBase58(res.pool.inscriptionTxSignature).length, 64);
  });

  it("returns 100% face-value credits on withdrawPledge before graduation, updates ranks, and blocks double-withdraw", async () => {
    const ledger = new MockPrepaidLedger();
    const now = Date.UTC(2026, 11, 22, 12, 0, 0);
    const service = new CrowdfundPoolService(ledger, { nowMs: now });
    const created = service.createPool(
      { userId: "usr_host", handle: "@host", displayName: "Host" },
      {
        title: "Documentary Raw Footage Vault",
        description: "Uncompressed archival B-roll reel saved for public reference.",
        category: "Video",
        fileSizeMb: 100, // target = 3800 cents
      },
      now,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const poolId = created.pool.id;

    const alice = { userId: "usr_alice", handle: "@alice", displayName: "Alice" };
    const bob = { userId: "usr_bob", handle: "@bob", displayName: "Bob" };
    ledger.setBalance(alice.userId, 2000);
    ledger.setBalance(bob.userId, 2000);

    // Alice pledges twice ($6 + $4 = $10 face value, earning > 1400 Patron Shares)
    const a1 = await service.pledgeToPool(alice, poolId, 600, now + 1000);
    const a2 = await service.pledgeToPool(alice, poolId, 400, now + 2000);
    const b1 = await service.pledgeToPool(bob, poolId, 800, now + 3000);
    assert.equal(a1.ok && a2.ok && b1.ok, true);
    assert.equal(ledger.getBalance(alice.userId), 1000);

    const beforeWithdraw = service.getPool(poolId, alice.userId, now + 4000)!;
    assert.equal(beforeWithdraw.raisedCents, 1800);
    assert.equal(beforeWithdraw.myPledgeCents, 1000);
    assert.ok(beforeWithdraw.myPatronShares > 1400);
    assert.equal(beforeWithdraw.myPatronRank, 1);
    assert.equal(beforeWithdraw.canWithdraw, true);

    // Alice withdraws: receives EXACT 100% face-value (1000 cents), NOT discounted or multiplied
    const wd = service.withdrawPledge(alice, poolId, now + 5000);
    assert.equal(wd.ok, true);
    if (!wd.ok) return;
    assert.equal(wd.refundedCents, 1000);
    assert.equal(wd.withdrawnPledgeIds.length, 2);
    assert.equal(ledger.getBalance(alice.userId), 2000); // Exact starting balance restored
    assert.equal(wd.pool.raisedCents, 800);
    assert.equal(wd.pool.backersCount, 1);
    assert.equal(wd.pool.myPledgeCents, 0);
    assert.equal(wd.pool.myPatronRank, null);
    assert.equal(wd.pool.canWithdraw, false);
    assert.equal(wd.pool.topPatrons[0].handle, "@bob");
    assert.equal(wd.pool.topPatrons[0].patronRank, 1);

    // Double-withdraw is blocked
    const wdAgain = service.withdrawPledge(alice, poolId, now + 6000);
    assert.equal(wdAgain.ok, false);
    if (!wdAgain.ok) assert.equal(wdAgain.statusCode, 400);
    assert.equal(ledger.getBalance(alice.userId), 2000);
  });

  it("handles lazy Clock expiry, simulateExpireForLocalTest, 100% claimExpiredRefund, blocks late pledges & double-refunds", async () => {
    const ledger = new MockPrepaidLedger();
    const now = Date.UTC(2026, 11, 22, 12, 0, 0);
    const service = new CrowdfundPoolService(ledger, { nowMs: now });

    const alice = { userId: "usr_alice", handle: "@alice", displayName: "Alice" };
    const bob = { userId: "usr_bob", handle: "@bob", displayName: "Bob" };
    ledger.setBalance(alice.userId, 5000);
    ledger.setBalance(bob.userId, 5000);

    // Pool A: test natural lazy Clock expiry (nowMs >= deadlineAt)
    const createdA = service.createPool(
      alice,
      {
        title: "Natural Expiry Test Pool",
        description: "Testing Solana Clock-style lazy expiration after deadline.",
        category: "Archive",
        fileSizeMb: 40, // target = 1500 cents
        deadlineHours: 2,
      },
      now,
    );
    assert.equal(createdA.ok, true);
    if (!createdA.ok) return;
    const poolAId = createdA.pool.id;

    const pA = await service.pledgeToPool(alice, poolAId, 700, now + 10_000);
    assert.equal(pA.ok, true);
    assert.equal(ledger.getBalance(alice.userId), 4300);

    // Claim refund before expiry fails cleanly
    const earlyRefund = service.claimExpiredRefund(alice, poolAId, now + 60_000);
    assert.equal(earlyRefund.ok, false);
    if (!earlyRefund.ok) assert.equal(earlyRefund.statusCode, 400);

    // Advance time past 2-hour deadline -> lazy transition to "expired"
    const afterDeadline = now + 2 * 3600 * 1000 + 1;
    const expiredPool = service.getPool(poolAId, alice.userId, afterDeadline)!;
    assert.equal(expiredPool.status, "expired");
    assert.equal(expiredPool.canWithdraw, false);
    assert.equal(expiredPool.canClaimRefund, true);
    assert.equal(expiredPool.myPledgeCents, 700);

    // Late pledge after expiry is rejected with exact message
    const latePledge = await service.pledgeToPool(bob, poolAId, 500, afterDeadline + 1000);
    assert.equal(latePledge.ok, false);
    if (!latePledge.ok) {
      assert.equal(latePledge.statusCode, 400);
      assert.equal(latePledge.error, "This pool expired and is in refund-only mode.");
    }

    // Withdraw on expired pool directs to refund claim
    const withdrawExpired = service.withdrawPledge(alice, poolAId, afterDeadline + 1000);
    assert.equal(withdrawExpired.ok, false);
    if (!withdrawExpired.ok) assert.equal(withdrawExpired.statusCode, 400);

    // Claim 100% expired refund -> restores exact 700 cents
    const refund = service.claimExpiredRefund(alice, poolAId, afterDeadline + 2000);
    assert.equal(refund.ok, true);
    if (!refund.ok) return;
    assert.equal(refund.refundedCents, 700);
    assert.equal(ledger.getBalance(alice.userId), 5000);
    assert.equal(refund.pool.canClaimRefund, false);
    assert.equal(refund.pool.myPledgeCents, 0);

    // Second claim is idempotent / blocked with exact message
    const doubleRefund = service.claimExpiredRefund(alice, poolAId, afterDeadline + 3000);
    assert.equal(doubleRefund.ok, false);
    if (!doubleRefund.ok) {
      assert.equal(doubleRefund.statusCode, 400);
      assert.equal(doubleRefund.error, "No refundable pledge found.");
    }
    assert.equal(ledger.getBalance(alice.userId), 5000);

    // Pool B: test simulateExpireForLocalTest on seeded ambient film score pool
    const scorePoolId = "pool_ambient_film_score_flac";
    const pB = await service.pledgeToPool(bob, scorePoolId, 1100, now + 5000);
    assert.equal(pB.ok, true);
    assert.equal(ledger.getBalance(bob.userId), 3900);

    const sim = service.simulateExpireForLocalTest(scorePoolId, bob.userId, now + 6000);
    assert.equal(sim.ok, true);
    if (!sim.ok) return;
    assert.equal(sim.pool.status, "expired");
    assert.equal(sim.pool.canClaimRefund, true);

    const refundBob = service.claimExpiredRefund(bob, scorePoolId, now + 7000);
    assert.equal(refundBob.ok, true);
    if (refundBob.ok) {
      assert.equal(refundBob.refundedCents, 1100);
      assert.equal(ledger.getBalance(bob.userId), 5000);
    }
  });

  it("persists pools, pledges, graduation, and refunds atomically across service restarts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iq-pools-test-"));
    try {
      const now = Date.UTC(2026, 11, 22, 12, 0, 0);
      const ledger1 = new MockPrepaidLedger();
      const service1 = new CrowdfundPoolService(ledger1, { dataDir: tmpDir, nowMs: now });

      const alice = { userId: "usr_alice", handle: "@alice", displayName: "Alice" };
      ledger1.setBalance(alice.userId, 5000);

      const created = service1.createPool(
        alice,
        {
          title: "Persistent Studio Stems Pack",
          description: "Verifying atomic JSON disk persistence across restarts.",
          category: "Music",
          fileSizeMb: 25, // target = 1000 cents
          deadlineHours: 12,
        },
        now,
      );
      assert.equal(created.ok, true);
      if (!created.ok) return;
      const poolId = created.pool.id;

      const pledged = await service1.pledgeToPool(alice, poolId, 400, now + 1000);
      assert.equal(pledged.ok, true);
      assert.equal(fs.existsSync(path.join(tmpDir, "pools.json")), true);
      assert.equal(fs.existsSync(path.join(tmpDir, "pools.json.tmp")), false);

      // Fresh CrowdfundPoolService instance reading the exact same dataDir
      const ledger2 = new MockPrepaidLedger();
      ledger2.setBalance(alice.userId, 4600);
      const service2 = new CrowdfundPoolService(ledger2, { dataDir: tmpDir, nowMs: now + 2000 });

      const reloaded = service2.getPool(poolId, alice.userId, now + 2000);
      assert.ok(reloaded);
      assert.equal(reloaded.title, "Persistent Studio Stems Pack");
      assert.equal(reloaded.raisedCents, 400);
      assert.equal(reloaded.myPledgeCents, 400);
      assert.equal(reloaded.myPatronRank, 1);
      assert.equal(reloaded.canWithdraw, true);

      // Graduate on the restarted instance and verify persistence again
      const finish = await service2.pledgeToPool(alice, poolId, 600, now + 3000);
      assert.equal(finish.ok, true);
      if (!finish.ok) return;
      assert.equal(finish.graduated, true);

      const service3 = new CrowdfundPoolService(ledger2, { dataDir: tmpDir, nowMs: now + 4000 });
      const finalPool = service3.getPool(poolId, alice.userId, now + 4000);
      assert.ok(finalPool);
      assert.equal(finalPool.status, "inscribed");
      assert.equal(finalPool.raisedCents, 1000);
      assert.equal(finalPool.myPledgeCents, 1000);
      assert.equal(finalPool.inscriptionTxSignature, finish.pool.inscriptionTxSignature);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("caps topPatrons to top 5 ranked by Patron Shares while tracking full backersCount and viewer rank", async () => {
    const ledger = new MockPrepaidLedger();
    const now = Date.UTC(2026, 11, 22, 12, 0, 0);
    const service = new CrowdfundPoolService(ledger, { nowMs: now });
    const created = service.createPool(
      { userId: "usr_creator", handle: "@creator", displayName: "Creator" },
      {
        title: "Large Community Archive Set",
        description: "Multi-backer test pool verifying top 5 leaderboard ranking.",
        category: "Archive",
        fileSizeMb: 100, // target = 3800 cents
      },
      now,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const poolId = created.pool.id;

    // 7 distinct backers each pledge the exact same $3.00 -> earlier backers earn more Patron Shares
    for (let i = 1; i <= 7; i += 1) {
      const uid = `usr_backer_${i}`;
      ledger.setBalance(uid, 1000);
      const res = await service.pledgeToPool(
        { userId: uid, handle: `@backer${i}`, displayName: `Backer ${i}` },
        poolId,
        300,
        now + i * 1000,
      );
      assert.equal(res.ok, true);
    }

    const viewAsBacker7 = service.getPool(poolId, "usr_backer_7", now + 10_000)!;
    assert.equal(viewAsBacker7.backersCount, 7);
    assert.equal(viewAsBacker7.topPatrons.length, 5);
    assert.equal(viewAsBacker7.topPatrons[0].handle, "@backer1");
    assert.equal(viewAsBacker7.topPatrons[0].patronRank, 1);
    assert.equal(viewAsBacker7.topPatrons[4].handle, "@backer5");
    assert.equal(viewAsBacker7.topPatrons[4].patronRank, 5);
    assert.equal(viewAsBacker7.myPatronRank, 7);
    assert.ok(
      viewAsBacker7.topPatrons[0].patronShares > viewAsBacker7.topPatrons[4].patronShares,
    );
  });

  it("blocks re-entrant double-withdraw and double-refund attempts and rolls back cleanly on signer failure", async () => {
    const now = Date.UTC(2026, 11, 22, 12, 0, 0);
    let reentrantAttemptStatus: number | null = null;
    let serviceRef: CrowdfundPoolService | null = null;
    let reentrantAction: (() => void) | null = null;

    const baseLedger = new MockPrepaidLedger();
    const adversarialLedger: PoolCreditsLedger = {
      debitExtraCredits: (uid, cents, reason) => baseLedger.debitExtraCredits(uid, cents, reason),
      creditExtraCredits: (uid, cents, reason) => {
        const res = baseLedger.creditExtraCredits(uid, cents, reason);
        if (reentrantAction) {
          const fn = reentrantAction;
          reentrantAction = null;
          fn();
        }
        return res;
      },
    };

    const failingSigner: PoolStewardSigner = {
      async signInscription() {
        throw new Error("Simulated Steward signing fault");
      },
    };

    const service = new CrowdfundPoolService(adversarialLedger, {
      signer: failingSigner,
      nowMs: now,
    });
    serviceRef = service;

    const alice = { userId: "usr_alice", handle: "@alice", displayName: "Alice" };
    const bob = { userId: "usr_bob", handle: "@bob", displayName: "Bob" };
    baseLedger.setBalance(alice.userId, 2000);
    baseLedger.setBalance(bob.userId, 2000);

    const created = service.createPool(
      alice,
      {
        title: "Adversarial Safety Pool",
        description: "Testing re-entrancy protection and signer fault rollback.",
        category: "Archive",
        fileSizeMb: 10, // target = 500 cents
      },
      now,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const poolId = created.pool.id;

    // Alice pledges $3, then Bob tries to finish the remaining $2 -> signer throws -> clean rollback!
    const p1 = await service.pledgeToPool(alice, poolId, 300, now + 1000);
    assert.equal(p1.ok, true);
    assert.equal(baseLedger.getBalance(alice.userId), 1700);

    const p2Fail = await service.pledgeToPool(bob, poolId, 200, now + 2000);
    assert.equal(p2Fail.ok, false);
    if (!p2Fail.ok) assert.equal(p2Fail.statusCode, 500);
    assert.equal(baseLedger.getBalance(bob.userId), 2000); // Bob's $2 was fully refunded
    const afterRollback = service.getPool(poolId, alice.userId, now + 3000)!;
    assert.equal(afterRollback.status, "funding");
    assert.equal(afterRollback.raisedCents, 300);
    assert.equal(afterRollback.myPledgeCents, 300);

    // Re-entrant withdraw attempt inside creditExtraCredits MUST fail closed with 400
    reentrantAction = () => {
      const nested = serviceRef!.withdrawPledge(alice, poolId, now + 4000);
      reentrantAttemptStatus = nested.ok ? 200 : nested.statusCode;
    };
    const wd = service.withdrawPledge(alice, poolId, now + 4000);
    assert.equal(wd.ok, true);
    assert.equal(reentrantAttemptStatus, 400);
    assert.equal(baseLedger.getBalance(alice.userId), 2000); // Credited ONCE, never twice

    // Re-entrant expired refund attempt MUST also fail closed with 400
    const p3 = await service.pledgeToPool(alice, poolId, 300, now + 5000);
    assert.equal(p3.ok, true);
    const sim = service.simulateExpireForLocalTest(poolId, alice.userId, now + 6000);
    assert.equal(sim.ok, true);

    reentrantAttemptStatus = null;
    reentrantAction = () => {
      const nested = serviceRef!.claimExpiredRefund(alice, poolId, now + 7000);
      reentrantAttemptStatus = nested.ok ? 200 : nested.statusCode;
    };
    const rf = service.claimExpiredRefund(alice, poolId, now + 7000);
    assert.equal(rf.ok, true);
    assert.equal(reentrantAttemptStatus, 400);
    assert.equal(baseLedger.getBalance(alice.userId), 2000); // Credited ONCE, never twice
  });
});

describe("Crowdfund Pools HTTP Routes (/api/pools)", () => {
  it("handles list, detail, create, 402/200 pledge, withdraw, expire-test, refund, and production guard over HTTP", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-pools-http-"));
    const app = createApp({ dataDir: tmpDir, writeRpm: 500 });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. GET /api/pools lists the 3 pre-seeded pools with enriched avatars
      const listRes = await fetch(`${base}/api/pools`);
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as PoolsListResponse;
      assert.equal(listBody.count, 3);
      assert.equal(listBody.pools.length, 3);
      const festival = listBody.pools.find((p) => p.id === "pool_festival_concert_1080p");
      assert.ok(festival);
      assert.equal(festival.creatorAvatarUrl, "/avatars/blockchan.webp");
      assert.equal(festival.topPatrons[0]?.avatarUrl, "/avatars/zo.webp");

      // 2. GET /api/pools/:id returns 200 for existing pool and 404 for unknown
      const detailOk = await fetch(`${base}/api/pools/pool_festival_concert_1080p`);
      assert.equal(detailOk.status, 200);
      const detailBody = (await detailOk.json()) as PoolDetailResponse;
      assert.equal(detailBody.pool.id, "pool_festival_concert_1080p");

      const detailMissing = await fetch(`${base}/api/pools/pool_does_not_exist`);
      assert.equal(detailMissing.status, 404);

      // 3. POST /api/pools requires auth (401)
      const unauthCreate = await fetch(`${base}/api/pools`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Unauthenticated Pool",
          description: "This request should fail with 401 unauthorized.",
          category: "Archive",
          fileSizeMb: 20,
        }),
      });
      assert.equal(unauthCreate.status, 401);

      // Sign in a local user
      const signInRes = await fetch(`${base}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "apple", handle: "@nova", displayName: "Nova" }),
      });
      assert.equal(signInRes.status, 201);
      const { token } = (await signInRes.json()) as { token: string };

      // Create a $10 target pool (25 MB -> 950 -> rounded to 1000 cents = $10)
      const createRes = await fetch(`${base}/api/pools`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: "Analog Tape Master Archive",
          description: "High-resolution stereo transfer preserved for the community.",
          category: "Music",
          fileSizeMb: 25,
          deadlineHours: 72,
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as CreatePoolResponse;
      assert.equal(created.ok, true);
      assert.equal(created.pool.targetCents, 1000);
      assert.equal(created.pool.status, "funding");
      const poolId = created.pool.id;

      // 4. POST /api/pools/:id/pledge fails closed 402 when Extra Usage balance is $0
      const pledge402 = await fetch(`${base}/api/pools/${poolId}/pledge`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ amountCents: 500 }),
      });
      assert.equal(pledge402.status, 402);

      // Top up +$10 (1000 cents) Extra Usage via Apple Pay
      const topUpRes = await fetch(`${base}/api/billing/topup`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          packId: "credits_10",
          applePayToken: "apay_pools_test_1234",
          cardLast4: "4242",
          biometricVerified: true,
        }),
      });
      assert.equal(topUpRes.status, 200);

      // Pledge $5 (500 cents) -> 200 with updated pool, pledge, and usage
      const pledge200 = await fetch(`${base}/api/pools/${poolId}/pledge`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ amountCents: 500 }),
      });
      assert.equal(pledge200.status, 200);
      const pledgeBody = (await pledge200.json()) as PledgePoolResponse;
      assert.equal(pledgeBody.ok, true);
      assert.equal(pledgeBody.graduated, false);
      assert.equal(pledgeBody.pledge.amountCents, 500);
      assert.equal(pledgeBody.pool.raisedCents, 500);
      assert.equal(pledgeBody.pool.myPledgeCents, 500);
      assert.equal(pledgeBody.pool.canWithdraw, true);
      assert.equal(pledgeBody.usage.extraCreditsCents, 500);

      // 5. POST /api/pools/:id/withdraw -> 200 with 100% face-value refund
      const withdrawRes = await fetch(`${base}/api/pools/${poolId}/withdraw`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(withdrawRes.status, 200);
      const withdrawBody = (await withdrawRes.json()) as WithdrawPoolResponse;
      assert.equal(withdrawBody.ok, true);
      assert.equal(withdrawBody.refundedCents, 500);
      assert.equal(withdrawBody.pool.raisedCents, 0);
      assert.equal(withdrawBody.pool.myPledgeCents, 0);
      assert.equal(withdrawBody.usage.extraCreditsCents, 1000);

      // 6. Pledge again ($5), trigger local expire-test, then claim 100% refund
      const rePledge = await fetch(`${base}/api/pools/${poolId}/pledge`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ amountCents: 500 }),
      });
      assert.equal(rePledge.status, 200);

      const expireRes = await fetch(`${base}/api/pools/${poolId}/expire-test`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(expireRes.status, 200);
      const expireBody = (await expireRes.json()) as SimulateExpirePoolResponse;
      assert.equal(expireBody.ok, true);
      assert.equal(expireBody.pool.status, "expired");
      assert.equal(expireBody.pool.canClaimRefund, true);

      const refundRes = await fetch(`${base}/api/pools/${poolId}/refund`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(refundRes.status, 200);
      const refundBody = (await refundRes.json()) as RefundPoolResponse;
      assert.equal(refundBody.ok, true);
      assert.equal(refundBody.refundedCents, 500);
      assert.equal(refundBody.pool.canClaimRefund, false);
      assert.equal(refundBody.usage.extraCreditsCents, 1000);

      // Double-refund fails cleanly with 400
      const doubleRefund = await fetch(`${base}/api/pools/${poolId}/refund`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(doubleRefund.status, 400);

      // 7. Auto-graduation over HTTP on a fresh $5 pool (10 MB)
      const gradCreate = await fetch(`${base}/api/pools`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: "Small Field Recording",
          description: "Compact field recording to test 100% graduation over HTTP.",
          category: "Music",
          fileSizeMb: 10,
        }),
      }).then((r) => r.json() as Promise<CreatePoolResponse>);
      const gradPledgeRes = await fetch(`${base}/api/pools/${gradCreate.pool.id}/pledge`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ amountCents: 500 }),
      });
      assert.equal(gradPledgeRes.status, 200);
      const gradPledge = (await gradPledgeRes.json()) as PledgePoolResponse;
      assert.equal(gradPledge.graduated, true);
      assert.equal(gradPledge.pool.status, "inscribed");
      assert.ok(gradPledge.pool.inscriptionTxSignature);
      assert.equal(gradPledge.usage.extraCreditsCents, 500);

      // 8. Verify expire-test is forbidden (403) outside local-dry-run mode
      const prodApp = createApp({ dataDir: tmpDir, mode: "production", writeRpm: 500 });
      await new Promise<void>((resolve) => prodApp.server.listen(0, "127.0.0.1", () => resolve()));
      const prodPort = (prodApp.server.address() as AddressInfo).port;
      const prodBase = `http://127.0.0.1:${prodPort}`;
      try {
        const prodSignIn = await fetch(`${prodBase}/api/auth/session`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: "apple", handle: "@produser" }),
        }).then((r) => r.json() as Promise<{ token: string }>);

        const blockedExpire = await fetch(
          `${prodBase}/api/pools/pool_festival_concert_1080p/expire-test`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${prodSignIn.token}` },
          },
        );
        assert.equal(blockedExpire.status, 403);
      } finally {
        prodApp.server.close();
      }
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
