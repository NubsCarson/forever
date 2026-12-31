import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import { contract, utils } from "@iqlabs-official/solana-sdk";
import type { UserRecord } from "../server/auth.js";
import { encodeBase58 } from "../server/base58.js";
import { BillingEngine } from "../server/billing.js";
import { FeedService } from "../server/feed.js";
import {
  GaslessSponsorRelayer,
  IQ_FEED_DB_ROOT_LABEL,
  IQ_FEED_TABLE_LABEL,
  IQ_GLOBAL_FEED_TABLE_PDA,
  getIqFeedTargets,
  type IqSdkWriterAdapter,
} from "../server/relayer.js";
import {
  IQ_CODE_IN_PROGRAM_ID,
  SOLANA_SYSTEM_PROGRAM_ID,
  StewardPolicyEngine,
  verifyStewardAuditEntry,
} from "../server/steward.js";
import { VaultService } from "../server/vault.js";
import { WatchService } from "../server/watch.js";

function makeTestUser(userId: string, handle: string): UserRecord {
  return {
    userId,
    handle,
    displayName: "SDK Tester",
    provider: "steward-local",
    avatarHue: 210,
    deviceDmPublicKeyHex: null,
    createdAt: new Date().toISOString(),
  };
}

describe("Official @iqlabs-official/solana-sdk Relayer Integration", () => {
  it("derives exact mainnet IQ Code-In programId, Global Feed table PDA, and userInventoryPda via getIqFeedTargets", () => {
    const author = Keypair.generate().publicKey;
    const targets = getIqFeedTargets(author.toBase58());

    assert.equal(targets.programId.toBase58(), IQ_CODE_IN_PROGRAM_ID);
    assert.equal(targets.programId.toBase58(), "9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs");
    assert.equal(targets.feedTablePda.toBase58(), IQ_GLOBAL_FEED_TABLE_PDA);
    assert.equal(targets.feedTablePda.toBase58(), "3p1BeC2h2YeR51n4yGp4shv21P6QQ6q6phev2JDN54gA");

    const expectedDbRootSeed = utils.toSeedBytes(IQ_FEED_DB_ROOT_LABEL);
    const expectedFeedSeed = utils.toSeedBytes(IQ_FEED_TABLE_LABEL);
    assert.equal(Buffer.compare(targets.dbRootSeed, expectedDbRootSeed), 0);
    assert.equal(Buffer.compare(targets.feedSeed, expectedFeedSeed), 0);

    const expectedInvPda = contract.getUserInventoryPda(author, targets.programId);
    assert.equal(targets.userInventoryPda.toBase58(), expectedInvPda.toBase58());
    assert.equal(PublicKey.isOnCurve(targets.userInventoryPda.toBytes()), false);

    assert.throws(() => getIqFeedTargets("not-a-valid-solana-address"));
  });

  it("loads sponsor Keypair identically from 32-byte hex, Base58, and Solana CLI JSON byte array", () => {
    const steward = new StewardPolicyEngine({ vaultSecret: "key-format-secret" });
    const seed = crypto.randomBytes(32);
    const expectedKp = Keypair.fromSeed(new Uint8Array(seed));
    const expectedAddr = expectedKp.publicKey.toBase58();

    const fromHex = new GaslessSponsorRelayer(steward, {
      dryRun: true,
      sponsorSecretKey: seed.toString("hex"),
    });
    const fromBase58 = new GaslessSponsorRelayer(steward, {
      dryRun: true,
      sponsorSecretKey: encodeBase58(expectedKp.secretKey),
    });
    const fromJson = new GaslessSponsorRelayer(steward, {
      dryRun: true,
      sponsorSecretKey: JSON.stringify(Array.from(expectedKp.secretKey)),
    });

    assert.equal(fromHex.sponsorAddress, expectedAddr);
    assert.equal(fromBase58.sponsorAddress, expectedAddr);
    assert.equal(fromJson.sponsorAddress, expectedAddr);
    assert.equal(fromHex.hasConfiguredSponsorKey(), true);
    assert.equal(fromBase58.hasConfiguredSponsorKey(), true);
    assert.equal(fromJson.hasConfiguredSponsorKey(), true);
  });

  it("enforces Steward policy fail-closed BEFORE calling SDK writer for non-IQ programs, inactive subscriptions, over-quota saves, SOL transfers, and missing sponsor key", async () => {
    const steward = new StewardPolicyEngine({ vaultSecret: "sdk-gate-secret" });
    steward.provisionUserVault("usr_gate", "@gatekeeper", "forever");
    const sponsorKey = Keypair.generate();

    let writeRowCalls = 0;
    let codeInCalls = 0;
    const mockWriter: IqSdkWriterAdapter = {
      writeRow: async () => {
        writeRowCalls += 1;
        return encodeBase58(crypto.randomBytes(64));
      },
      codeIn: async () => {
        codeInCalls += 1;
        return encodeBase58(crypto.randomBytes(64));
      },
    };

    const relayer = new GaslessSponsorRelayer(steward, {
      dryRun: false,
      solanaRpcUrl: "https://rpc.solana.test",
      sponsorSecretKey: JSON.stringify(Array.from(sponsorKey.secretKey)),
      sdkWriter: mockWriter,
    });

    const sha = crypto.createHash("sha256").update("blocked-payload").digest("hex");

    // 1. Non-IQ program ID denied BEFORE SDK call
    const badProgram = await relayer.sponsorCodeInAction({
      userId: "usr_gate",
      action: "sol.transfer",
      programId: SOLANA_SYSTEM_PROGRAM_ID,
      payloadBytes: 32,
      contentSha256: sha,
      payloadText: "blocked",
      feedRow: { kind: "text", body: "blocked" },
    });
    assert.equal(badProgram.ok, false);
    if (!badProgram.ok) {
      assert.equal(badProgram.statusCode, 403);
      assert.equal(badProgram.auditEntry?.ruleId, "program-not-allowlisted");
    }

    // 2. Inactive subscription denied BEFORE SDK call
    const inactive = await relayer.sponsorCodeInAction({
      userId: "usr_gate",
      action: "feed.post",
      payloadBytes: 32,
      contentSha256: sha,
      payloadText: "unpaid post",
      feedRow: { kind: "text", body: "unpaid post" },
      inactiveSubscriptionReason: "Active monthly pass required.",
    });
    assert.equal(inactive.ok, false);
    if (!inactive.ok) {
      assert.equal(inactive.statusCode, 402);
      assert.equal(inactive.auditEntry?.ruleId, "no-active-subscription");
    }

    // 3. Over-quota denied BEFORE SDK call
    const overQuota = await relayer.sponsorCodeInAction({
      userId: "usr_gate",
      action: "vault.upload",
      payloadBytes: 64,
      contentSha256: sha,
      payloadText: "over quota note",
      filename: "note.txt",
      contentType: "text/plain",
      quotaExceededReason: "Monthly usage reached 100%.",
    });
    assert.equal(overQuota.ok, false);
    if (!overQuota.ok) {
      assert.equal(overQuota.statusCode, 402);
      assert.equal(overQuota.auditEntry?.ruleId, "plan-quota-exceeded");
    }

    // 4. Unauthorized SOL transfer denied BEFORE SDK call
    const transferBlocked = await relayer.sponsorCodeInAction({
      userId: "usr_gate",
      action: "feed.post",
      payloadBytes: 32,
      contentSha256: sha,
      lamportsTransfer: 10_000,
      payloadText: "transfer attempt",
      feedRow: { kind: "text", body: "transfer attempt" },
    });
    assert.equal(transferBlocked.ok, false);
    if (!transferBlocked.ok) {
      assert.equal(transferBlocked.statusCode, 403);
      assert.equal(transferBlocked.auditEntry?.ruleId, "transfer-blocked");
    }

    // 5. Missing FOREVER_SPONSOR_SECRET_KEY fails closed with HTTP 503 in live IQ SDK mode
    const noKeyRelayer = new GaslessSponsorRelayer(steward, {
      dryRun: false,
      solanaRpcUrl: "https://rpc.solana.test",
      sponsorSecretKey: "",
      sdkWriter: mockWriter,
    });
    assert.equal(noKeyRelayer.hasConfiguredSponsorKey(), false);
    const missingSponsorRes = await noKeyRelayer.sponsorCodeInAction({
      userId: "usr_gate",
      action: "feed.post",
      payloadBytes: 32,
      contentSha256: sha,
      payloadText: "needs sponsor key",
      feedRow: { kind: "text", body: "needs sponsor key" },
    });
    assert.equal(missingSponsorRes.ok, false);
    if (!missingSponsorRes.ok) {
      assert.equal(missingSponsorRes.statusCode, 503);
      assert.equal(missingSponsorRes.error.includes("FOREVER_SPONSOR_SECRET_KEY"), false);
    }

    assert.equal(writeRowCalls, 0, "SDK writeRow must never be called when Steward or config blocks");
    assert.equal(codeInCalls, 0, "SDK codeIn must never be called when Steward or config blocks");
  });

  it("wires FeedService posts and comments through SDK writer.writeRow + gateway notify and VaultService uploads through SDK writer.codeIn (0 SOL spent)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-iq-sdk-"));
    const vaultDir = path.join(tmpDir, "vault");

    // Local mock IQ Gateway to verify best-effort /table/<feedTablePda>/notify calls
    const notifyCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
    const gatewayServer = http.createServer(async (req, res) => {
      const urlPath = (req.url || "").split("?")[0];
      if (req.method === "POST" && urlPath === `/table/${IQ_GLOBAL_FEED_TABLE_PDA}/notify`) {
        const chunks: Buffer[] = [];
        for await (const c of req) {
          chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        }
        notifyCalls.push({
          path: urlPath,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
        });
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ rows: [] }));
    });
    await new Promise<void>((resolve) => gatewayServer.listen(0, "127.0.0.1", () => resolve()));
    const gwPort = (gatewayServer.address() as AddressInfo).port;
    const gwBase = `http://127.0.0.1:${gwPort}`;

    const sponsorKey = Keypair.generate();
    const writeRowCalls: Array<{
      signerPubkey: string;
      dbRootSeed: Buffer;
      feedSeed: Buffer;
      rowJson: string;
      skipConfirmation: boolean | undefined;
      remainingAccounts: string[];
    }> = [];
    const codeInCalls: Array<{
      signerPubkey: string;
      data: string | string[];
      filename?: string;
      method?: number;
      filetype?: string;
    }> = [];

    const mockFeedSig = encodeBase58(crypto.randomBytes(64));
    const mockCommentSig = encodeBase58(crypto.randomBytes(64));
    const mockImagePostSig = encodeBase58(crypto.randomBytes(64));
    const mockNoteSig = encodeBase58(crypto.randomBytes(64));
    const mockPhotoSig = encodeBase58(crypto.randomBytes(64));
    const feedSigs = [mockFeedSig, mockCommentSig, mockImagePostSig];
    const vaultSigs = [mockNoteSig, mockPhotoSig];

    const mockWriter: IqSdkWriterAdapter = {
      writeRow: async (
        _connection,
        signer,
        dbRootSeed,
        tableSeed,
        rowJson,
        skipConfirmation,
        remainingAccounts,
      ) => {
        writeRowCalls.push({
          signerPubkey: signer.publicKey.toBase58(),
          dbRootSeed: Buffer.from(dbRootSeed),
          feedSeed: Buffer.from(tableSeed),
          rowJson,
          skipConfirmation,
          remainingAccounts: (remainingAccounts ?? []).map((p) => p.toBase58()),
        });
        return feedSigs.shift() || encodeBase58(crypto.randomBytes(64));
      },
      codeIn: async (input, data, filename, method, filetype) => {
        codeInCalls.push({
          signerPubkey: input.signer.publicKey.toBase58(),
          data,
          filename,
          method,
          filetype,
        });
        return vaultSigs.shift() || encodeBase58(crypto.randomBytes(64));
      },
    };

    try {
      const steward = new StewardPolicyEngine({ vaultSecret: "sdk-live-test-secret" });
      const billing = new BillingEngine(steward);
      const user = makeTestUser("usr_sdk_1", "@iq_author");
      const vaultRecord = steward.provisionUserVault(user.userId, user.handle, "forever");
      billing.initializeUser(user.userId, "forever");

      const relayer = new GaslessSponsorRelayer(steward, {
        dryRun: false,
        solanaRpcUrl: "https://rpc.solana.test",
        sponsorSecretKey: JSON.stringify(Array.from(sponsorKey.secretKey)),
        sdkWriter: mockWriter,
        gatewayPool: [gwBase],
      });

      const watch = new WatchService();
      const feed = new FeedService(watch, billing, relayer, tmpDir);
      const vault = new VaultService(vaultDir, billing, relayer);
      const targets = getIqFeedTargets(vaultRecord.solanaAddress);

      // 1. Feed text post -> writer.writeRow + gateway notify
      const postRes = await feed.createPost(user, {
        body: "Hello real IQ Global Feed on Solana!",
        tag: "Community",
      });
      assert.equal(postRes.ok, true);
      if (!postRes.ok) return;
      assert.equal(postRes.receipt.mode, "live-broadcast");
      assert.equal(postRes.receipt.network, "solana-mainnet");
      assert.equal(postRes.receipt.broadcasted, true);
      assert.equal(postRes.receipt.txSignature, mockFeedSig);
      assert.equal(postRes.receipt.userSolSpent, 0);
      assert.equal(verifyStewardAuditEntry(postRes.receipt.auditEntry), true);

      // 2. Feed comment -> writer.writeRow + gateway notify
      const commentRes = await feed.createComment(user, postRes.post.id, {
        body: "Reply inscribed permanently!",
      });
      assert.equal(commentRes.ok, true);
      if (!commentRes.ok) return;
      assert.equal(commentRes.receipt.txSignature, mockCommentSig);
      assert.equal(commentRes.receipt.broadcasted, true);

      // 3. Feed image post with mediaDataUrl -> kind: "image"
      const tinyPngDataUrl =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
      const imgPostRes = await feed.createPost(user, {
        body: "On-chain pixel",
        mediaDataUrl: tinyPngDataUrl,
      });
      assert.equal(imgPostRes.ok, true);
      if (!imgPostRes.ok) return;
      assert.equal(imgPostRes.receipt.txSignature, mockImagePostSig);

      assert.equal(writeRowCalls.length, 3);
      assert.equal(writeRowCalls[0].signerPubkey, sponsorKey.publicKey.toBase58());
      assert.equal(Buffer.compare(writeRowCalls[0].dbRootSeed, targets.dbRootSeed), 0);
      assert.equal(Buffer.compare(writeRowCalls[0].feedSeed, targets.feedSeed), 0);
      assert.equal(writeRowCalls[0].skipConfirmation, false);
      assert.deepEqual(writeRowCalls[0].remainingAccounts, [targets.userInventoryPda.toBase58()]);
      assert.deepEqual(JSON.parse(writeRowCalls[0].rowJson), {
        kind: "text",
        body: "Hello real IQ Global Feed on Solana!",
        who: vaultRecord.solanaAddress,
      });
      assert.deepEqual(JSON.parse(writeRowCalls[1].rowJson), {
        kind: "text",
        body: "Reply inscribed permanently!",
        who: vaultRecord.solanaAddress,
      });
      assert.deepEqual(JSON.parse(writeRowCalls[2].rowJson), {
        kind: "image",
        body: tinyPngDataUrl,
        who: vaultRecord.solanaAddress,
      });

      assert.equal(notifyCalls.length, 3);
      assert.equal(notifyCalls[0].body.txSignature, mockFeedSig);
      assert.deepEqual(notifyCalls[0].body.row, {
        kind: "text",
        body: "Hello real IQ Global Feed on Solana!",
        who: vaultRecord.solanaAddress,
      });

      // 4. Vault note upload -> writer.codeIn with UTF-8 content, filename, and contentType
      const noteRes = await vault.uploadItem(user, {
        kind: "note",
        title: "Recovery Notes",
        textContent: "Permanent field journal entry.",
        fileName: "journal.txt",
      });
      assert.equal(noteRes.ok, true);
      if (!noteRes.ok) return;
      assert.equal(noteRes.receipt.mode, "live-broadcast");
      assert.equal(noteRes.receipt.broadcasted, true);
      assert.equal(noteRes.receipt.txSignature, mockNoteSig);
      assert.equal(noteRes.item.txSignature, mockNoteSig);

      // 5. Vault photo upload -> writer.codeIn with base64 content, filename, and image/png
      const rawPng = Buffer.from(tinyPngDataUrl.split(",")[1], "base64");
      const photoRes = await vault.uploadItem(user, {
        kind: "photo",
        title: "Sunset",
        dataBase64: tinyPngDataUrl,
        fileName: "sunset.png",
      });
      assert.equal(photoRes.ok, true);
      if (!photoRes.ok) return;
      assert.equal(photoRes.receipt.txSignature, mockPhotoSig);

      assert.equal(codeInCalls.length, 2);
      assert.equal(codeInCalls[0].signerPubkey, sponsorKey.publicKey.toBase58());
      assert.equal(codeInCalls[0].data, "Permanent field journal entry.");
      assert.equal(codeInCalls[0].filename, "journal.txt");
      assert.equal(codeInCalls[0].method, 0);
      assert.equal(codeInCalls[0].filetype, "text/plain; charset=utf-8");

      assert.equal(codeInCalls[1].signerPubkey, sponsorKey.publicKey.toBase58());
      assert.equal(codeInCalls[1].data, rawPng.toString("base64"));
      assert.equal(codeInCalls[1].filename, "sunset.png");
      assert.equal(codeInCalls[1].method, 0);
      assert.equal(codeInCalls[1].filetype, "image/png");

      // 6. Vault index persists across service restarts on the same directory
      const reloadedVault = new VaultService(vaultDir, billing, relayer);
      const listed = reloadedVault.listItems(user);
      assert.equal(listed.items.length, 2);
      const reloadedNote = reloadedVault.getRawItemForUser(user, noteRes.item.id);
      assert.equal(reloadedNote.ok, true);
      if (reloadedNote.ok) {
        assert.equal(reloadedNote.buffer.toString("utf8"), "Permanent field journal entry.");
      }
    } finally {
      gatewayServer.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
