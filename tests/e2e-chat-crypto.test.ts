import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import {
  decryptDmEnvelope,
  encryptDmEnvelope,
  generateDeviceX25519Keypair,
} from "../shared/crypto.js";
import type { ChatConversationSummary, ChatMessageRecord } from "../shared/types.js";
import { createApp } from "../server/app.js";
import {
  TEST_STRIPE_WEBHOOK_SECRET,
  creditViaStripeWebhook,
  signInLocalUser,
} from "./helpers.js";

describe("SolChat-Compatible Fail-Closed E2E DM Crypto", () => {
  it("encrypts with fresh randomness, decrypts for sender & recipient, rejects outsider & tampering", async () => {
    const [alice, bob, mallory] = await Promise.all([
      generateDeviceX25519Keypair(),
      generateDeviceX25519Keypair(),
      generateDeviceX25519Keypair(),
    ]);

    const secret = "Meet at 9pm! Unicode check: 안녕하세요";
    const env1 = await encryptDmEnvelope(alice.publicKeyHex, bob.publicKeyHex, secret);
    const env2 = await encryptDmEnvelope(alice.publicKeyHex, bob.publicKeyHex, secret);

    assert.equal(env1.m, "dm");
    assert.equal(env1.r.length, 2);
    assert.notEqual(env1.i, env2.i);
    assert.notEqual(env1.c, env2.c);

    assert.equal(await decryptDmEnvelope(alice.privateKeySeedHex, alice.publicKeyHex, env1), secret);
    assert.equal(await decryptDmEnvelope(bob.privateKeySeedHex, bob.publicKeyHex, env1), secret);

    await assert.rejects(() =>
      decryptDmEnvelope(mallory.privateKeySeedHex, mallory.publicKeyHex, env1),
    );

    const flipped = (env1.c[0] === "a" ? "b" : "a") + env1.c.slice(1);
    await assert.rejects(() =>
      decryptDmEnvelope(bob.privateKeySeedHex, bob.publicKeyHex, {
        ...env1,
        c: flipped,
        ciphertext: flipped,
      }),
    );

    await assert.rejects(() => encryptDmEnvelope("", bob.publicKeyHex, secret));
    await assert.rejects(() => encryptDmEnvelope(alice.publicKeyHex, "badkey", secret));
  });

  it("starts with zero seeded bots, stores ONLY ciphertext on disk, rejects plaintext, and supports real P2P E2E", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iq-pass-chat-"));
    const app = createApp({
      dataDir: tmpDir,
      dryRun: true,
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
    });

    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const aliceDevice = await generateDeviceX25519Keypair();
      const bobDevice = await generateDeviceX25519Keypair();

      const aliceLogin = await signInLocalUser(base, "@alice_test", "Alice", aliceDevice.publicKeyHex);
      const bobLogin = await signInLocalUser(base, "@bob_test", "Bob", bobDevice.publicKeyHex);

      // 1. Fresh account starts with ZERO fake bots or seeded welcome messages
      const overview = await fetch(`${base}/api/chat`, {
        headers: { Authorization: `Bearer ${aliceLogin.token}` },
      }).then((r) => r.json() as Promise<{ conversations: ChatConversationSummary[] }>);
      assert.equal(overview.conversations.length, 0);

      // Directory returns ONLY real registered peers (Bob), never fake bots
      const directory = await fetch(`${base}/api/chat/directory`, {
        headers: { Authorization: `Bearer ${aliceLogin.token}` },
      }).then((r) => r.json() as Promise<{ users: Array<{ handle: string; dmPublicKeyHex: string }> }>);
      assert.equal(directory.users.length, 1);
      assert.equal(directory.users[0].handle, "@bob_test");
      assert.equal(directory.users[0].dmPublicKeyHex, bobDevice.publicKeyHex);

      // 2. Fail-closed: unsubscribed user CANNOT send messages (402, zero fronted cost)
      const unpaidEnv = await encryptDmEnvelope(
        aliceDevice.publicKeyHex,
        bobDevice.publicKeyHex,
        "Blocked before subscription",
      );
      const unpaidRes = await fetch(`${base}/api/chat/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${aliceLogin.token}`,
        },
        body: JSON.stringify({
          recipientHandle: "@bob_test",
          envelope: unpaidEnv,
        }),
      });
      assert.equal(unpaidRes.status, 402);

      // Activate Alice via real Stripe webhook
      await creditViaStripeWebhook(base, {
        userId: aliceLogin.session.userId,
        planId: "forever",
      });

      // 3. Fail-closed: server REJECTS plaintext messages
      const plaintextRes = await fetch(`${base}/api/chat/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${aliceLogin.token}`,
        },
        body: JSON.stringify({
          recipientHandle: "@bob_test",
          text: "this must be rejected!",
        }),
      });
      assert.equal(plaintextRes.status, 400);

      // 4. Fail-closed: server REJECTS unknown/unkeyed recipient
      const unknownRes = await fetch(`${base}/api/chat/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${aliceLogin.token}`,
        },
        body: JSON.stringify({
          recipientHandle: "@nobody_exists_999",
          envelope: unpaidEnv,
        }),
      });
      assert.equal(unknownRes.status, 400);

      // 5. True peer-to-peer E2E between @alice_test and @bob_test (server has neither private key)
      const canaryP2P = "CANARY_SECRET_P2P_882411_ZERO_SERVER_VISIBILITY";
      const envToBob = await encryptDmEnvelope(
        aliceDevice.publicKeyHex,
        bobDevice.publicKeyHex,
        canaryP2P,
      );
      const sendBobRes = await fetch(`${base}/api/chat/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${aliceLogin.token}`,
        },
        body: JSON.stringify({
          recipientHandle: "@bob_test",
          envelope: envToBob,
        }),
      });
      assert.equal(sendBobRes.status, 201);
      const sendBobBody = (await sendBobRes.json()) as {
        message: ChatMessageRecord;
        reply?: ChatMessageRecord;
      };
      assert.equal(sendBobBody.reply, undefined, "No fake bot auto-reply should be generated");

      // Bob fetches ciphertext from server and decrypts locally
      const bobThread = await fetch(`${base}/api/chat/messages?peer=@alice_test`, {
        headers: { Authorization: `Bearer ${bobLogin.token}` },
      }).then((r) => r.json() as Promise<{ messages: ChatMessageRecord[] }>);
      assert.equal(bobThread.messages.length, 1);
      const bobDecrypted = await decryptDmEnvelope(
        bobDevice.privateKeySeedHex,
        bobDevice.publicKeyHex,
        bobThread.messages[0].envelope,
      );
      assert.equal(bobDecrypted, canaryP2P);

      // 6. CRITICAL PROOF: Plaintext NEVER exists in memory OR persisted data/chat.json
      const rawServerDump = JSON.stringify(app.chat.dumpRawStoredMessages());
      assert.equal(rawServerDump.includes(canaryP2P), false);
      const chatJsonPath = path.join(tmpDir, "chat.json");
      assert.equal(fs.existsSync(chatJsonPath), true);
      const chatDiskRaw = fs.readFileSync(chatJsonPath, "utf8");
      assert.equal(chatDiskRaw.includes(canaryP2P), false);

      // 7. Encrypted thread persists across server restart and decrypts cleanly
      const app2 = createApp({ dataDir: tmpDir, dryRun: true });
      await new Promise<void>((resolve) => app2.server.listen(0, "127.0.0.1", () => resolve()));
      const port2 = (app2.server.address() as AddressInfo).port;
      const base2 = `http://127.0.0.1:${port2}`;
      try {
        await signInLocalUser(base2, "@alice_test", "Alice", aliceDevice.publicKeyHex);
        const bobReloaded = await signInLocalUser(base2, "@bob_test", "Bob", bobDevice.publicKeyHex);
        const reloadedThread = await fetch(`${base2}/api/chat/messages?peer=@alice_test`, {
          headers: { Authorization: `Bearer ${bobReloaded.token}` },
        }).then((r) => r.json() as Promise<{ messages: ChatMessageRecord[] }>);
        assert.equal(reloadedThread.messages.length, 1);
        const decryptedAfterRestart = await decryptDmEnvelope(
          bobDevice.privateKeySeedHex,
          bobDevice.publicKeyHex,
          reloadedThread.messages[0].envelope,
        );
        assert.equal(decryptedAfterRestart, canaryP2P);
      } finally {
        app2.server.close();
      }
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
