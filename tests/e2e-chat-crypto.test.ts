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

describe("SolChat-Compatible Fail-Closed E2E DM Crypto", () => {
  it("encrypts with fresh randomness, decrypts for sender & recipient, rejects outsider & tampering", async () => {
    const [alice, bob, mallory] = await Promise.all([
      generateDeviceX25519Keypair(),
      generateDeviceX25519Keypair(),
      generateDeviceX25519Keypair(),
    ]);

    const secret = "Meet at 9pm! Unicode check: 안녕하세요 🎵";
    const env1 = await encryptDmEnvelope(alice.publicKeyHex, bob.publicKeyHex, secret);
    const env2 = await encryptDmEnvelope(alice.publicKeyHex, bob.publicKeyHex, secret);

    assert.equal(env1.m, "dm");
    assert.equal(env1.r.length, 2);
    assert.notEqual(env1.i, env2.i);
    assert.notEqual(env1.c, env2.c);

    // Both sender and recipient decrypt exact plaintext
    assert.equal(await decryptDmEnvelope(alice.privateKeySeedHex, alice.publicKeyHex, env1), secret);
    assert.equal(await decryptDmEnvelope(bob.privateKeySeedHex, bob.publicKeyHex, env1), secret);

    // Outsider fails closed
    await assert.rejects(() =>
      decryptDmEnvelope(mallory.privateKeySeedHex, mallory.publicKeyHex, env1),
    );

    // Tampered ciphertext fails AES-GCM authentication
    const flipped = (env1.c[0] === "a" ? "b" : "a") + env1.c.slice(1);
    await assert.rejects(() =>
      decryptDmEnvelope(bob.privateKeySeedHex, bob.publicKeyHex, {
        ...env1,
        c: flipped,
        ciphertext: flipped,
      }),
    );

    // Missing or invalid keys fail closed
    await assert.rejects(() => encryptDmEnvelope("", bob.publicKeyHex, secret));
    await assert.rejects(() => encryptDmEnvelope(alice.publicKeyHex, "badkey", secret));
  });

  it("stores ONLY ciphertext on the server, rejects plaintext, and supports real E2E with @zo/@alex and peers", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "iq-pass-chat-"));
    const app = createApp({ vaultStorageDir: tmpDir });

    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const aliceDevice = await generateDeviceX25519Keypair();
      const bobDevice = await generateDeviceX25519Keypair();

      // Sign in Alice with her on-device X25519 public key (private key stays strictly on device!)
      const aliceLogin = await fetch(`${base}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "apple",
          handle: "@alice_test",
          dmPublicKeyHex: aliceDevice.publicKeyHex,
        }),
      }).then((r) => r.json() as Promise<{ token: string }>);

      const bobLogin = await fetch(`${base}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "passkey",
          handle: "@bob_test",
          dmPublicKeyHex: bobDevice.publicKeyHex,
        }),
      }).then((r) => r.json() as Promise<{ token: string }>);

      // 1. Alice immediately receives real encrypted welcome messages from @zo and @alex (free read-only, 0 SOL cost)
      const overview = await fetch(`${base}/api/chat`, {
        headers: { Authorization: `Bearer ${aliceLogin.token}` },
      }).then((r) => r.json() as Promise<{ conversations: ChatConversationSummary[] }>);

      const zoConvo = overview.conversations.find((c) => c.peer.handle === "@zo");
      const alexConvo = overview.conversations.find((c) => c.peer.handle === "@alex");
      assert.ok(zoConvo && zoConvo.messages.length === 1);
      assert.ok(alexConvo && alexConvo.messages.length === 1);

      const zoWelcomePlain = await decryptDmEnvelope(
        aliceDevice.privateKeySeedHex,
        aliceDevice.publicKeyHex,
        zoConvo.messages[0].envelope,
      );
      assert.match(zoWelcomePlain, /Forever Chat/i);

      const alexWelcomePlain = await decryptDmEnvelope(
        aliceDevice.privateKeySeedHex,
        aliceDevice.publicKeyHex,
        alexConvo.messages[0].envelope,
      );
      assert.match(alexWelcomePlain, /NewJeans/i);

      // 2. Fail-closed: unsubscribed user CANNOT send messages (402, zero fronted cost)
      const unpaidEnv = await encryptDmEnvelope(
        aliceDevice.publicKeyHex,
        zoConvo.peer.dmPublicKeyHex,
        "Blocked before Apple Pay subscription",
      );
      const unpaidRes = await fetch(`${base}/api/chat/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${aliceLogin.token}`,
        },
        body: JSON.stringify({
          recipientHandle: "@zo",
          envelope: unpaidEnv,
        }),
      });
      assert.equal(unpaidRes.status, 402);

      // Subscribe Alice to Forever ($4.99/mo) via Apple Pay to unlock unlimited encrypted chats
      const subRes = await fetch(`${base}/api/billing/apple-pay`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${aliceLogin.token}`,
        },
        body: JSON.stringify({
          planId: "forever",
          applePayToken: "apay_tok_alice_chat_001",
          biometricVerified: true,
        }),
      });
      assert.equal(subRes.status, 200);

      // 3. Fail-closed: server REJECTS plaintext messages
      const plaintextRes = await fetch(`${base}/api/chat/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${aliceLogin.token}`,
        },
        body: JSON.stringify({
          recipientHandle: "@zo",
          text: "this must be rejected!",
        }),
      });
      assert.equal(plaintextRes.status, 400);

      // 3. Fail-closed: server REJECTS unknown/unkeyed recipient
      const unkeyedEnv = await encryptDmEnvelope(
        aliceDevice.publicKeyHex,
        zoConvo.peer.dmPublicKeyHex,
        "test",
      );
      const unknownRes = await fetch(`${base}/api/chat/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${aliceLogin.token}`,
        },
        body: JSON.stringify({
          recipientHandle: "@nobody_exists_999",
          envelope: unkeyedEnv,
        }),
      });
      assert.equal(unknownRes.status, 400);

      // 4. Send real client-encrypted message to @zo with unique secret canary
      const canaryToZo = "CANARY_SECRET_ZO_739104_NEVER_STORED_AS_PLAINTEXT";
      const envToZo = await encryptDmEnvelope(
        aliceDevice.publicKeyHex,
        zoConvo.peer.dmPublicKeyHex,
        canaryToZo,
      );
      const sendZoRes = await fetch(`${base}/api/chat/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${aliceLogin.token}`,
        },
        body: JSON.stringify({
          recipientHandle: "@zo",
          envelope: envToZo,
        }),
      });
      assert.equal(sendZoRes.status, 201);
      const sendZoBody = (await sendZoRes.json()) as {
        message: ChatMessageRecord;
        reply?: ChatMessageRecord;
      };
      assert.ok(sendZoBody.reply, "Demo peer @zo should send a real encrypted reply");

      // Alice decrypts @zo's encrypted reply locally
      const zoReplyPlain = await decryptDmEnvelope(
        aliceDevice.privateKeySeedHex,
        aliceDevice.publicKeyHex,
        sendZoBody.reply.envelope,
      );
      assert.ok(zoReplyPlain.length > 10);

      // 5. True peer-to-peer E2E between @alice_test and @bob_test (server has neither private key!)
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
          autoReply: false,
        }),
      });
      assert.equal(sendBobRes.status, 201);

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

      // 6. CRITICAL PROOF: Plaintext NEVER exists anywhere in raw server message storage!
      const rawServerDump = JSON.stringify(app.chat.dumpRawStoredMessages());
      assert.equal(rawServerDump.includes(canaryToZo), false);
      assert.equal(rawServerDump.includes(canaryP2P), false);
      assert.equal(rawServerDump.includes("Welcome to Forever Chat"), false);
      assert.equal(rawServerDump.includes(zoReplyPlain), false);
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
