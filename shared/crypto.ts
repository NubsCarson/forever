import type { DmRecipientTuple, EncryptedDmEnvelope } from "./types.js";

/**
 * Universal WebCrypto X25519 + HKDF-SHA256 + AES-256-GCM E2E DM encryption.
 * Compatible with SolChat's fail-closed multi-recipient DM envelope format:
 *   { m: "dm", r: [[recipientPubHex, ephemeralPubHex, wrappedKeyHex, wrapIvHex]], i: ivHex, c: ciphertextHex }
 *
 * Works natively in both modern browsers (Chrome 113+, Safari 17+, Firefox 130+)
 * and Node.js 20+ via globalThis.crypto.subtle with zero external dependencies.
 */

export const DM_PROTOCOL_VERSION = "iq-dm-v1" as const;
export const DM_PROTOCOL_NAME = "solchat-x25519-aes256gcm" as const;
export const DM_HKDF_SALT = "iq-solchat-dm-v1";

// ASN.1 DER PKCS8 prefix for a 32-byte raw X25519 private key (RFC 8410)
const X25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
  0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
]);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) {
    throw new Error("Invalid hex encoding");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function isValidX25519PubHex(hex: unknown): hex is string {
  return typeof hex === "string" && /^[0-9a-f]{64}$/i.test(hex.trim());
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export interface DeviceX25519Keypair {
  publicKeyHex: string;
  privateKeySeedHex: string;
}

export async function generateDeviceX25519Keypair(): Promise<DeviceX25519Keypair> {
  const keyPair = (await globalThis.crypto.subtle.generateKey(
    { name: "X25519" },
    true,
    ["deriveBits"],
  )) as CryptoKeyPair;

  const rawPub = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", keyPair.publicKey));
  const pkcs8Priv = new Uint8Array(await globalThis.crypto.subtle.exportKey("pkcs8", keyPair.privateKey));
  const rawPrivSeed = pkcs8Priv.slice(pkcs8Priv.length - 32);

  return {
    publicKeyHex: bytesToHex(rawPub),
    privateKeySeedHex: bytesToHex(rawPrivSeed),
  };
}

export async function importX25519PublicKey(pubHex: string): Promise<CryptoKey> {
  if (!isValidX25519PubHex(pubHex)) {
    throw new Error("Fail-closed: invalid X25519 public key (expected 64 hex chars)");
  }
  const raw = hexToBytes(pubHex);
  return globalThis.crypto.subtle.importKey(
    "raw",
    toArrayBuffer(raw),
    { name: "X25519" },
    true,
    [],
  );
}

export async function importX25519PrivateKey(privateKeySeedHex: string): Promise<CryptoKey> {
  if (!isValidX25519PubHex(privateKeySeedHex)) {
    throw new Error("Fail-closed: invalid X25519 private key seed");
  }
  const seed = hexToBytes(privateKeySeedHex);
  const pkcs8 = new Uint8Array(X25519_PKCS8_PREFIX.length + seed.length);
  pkcs8.set(X25519_PKCS8_PREFIX, 0);
  pkcs8.set(seed, X25519_PKCS8_PREFIX.length);
  return globalThis.crypto.subtle.importKey(
    "pkcs8",
    toArrayBuffer(pkcs8),
    { name: "X25519" },
    false,
    ["deriveBits"],
  );
}

async function deriveKeyWrappingKey(
  sharedSecretBytes: Uint8Array,
  recipientPubHex: string,
): Promise<CryptoKey> {
  const hkdfKey = await globalThis.crypto.subtle.importKey(
    "raw",
    toArrayBuffer(sharedSecretBytes),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return globalThis.crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(textEncoder.encode(DM_HKDF_SALT)),
      info: toArrayBuffer(textEncoder.encode(`wrap:${recipientPubHex.toLowerCase()}`)),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * Encrypts a DM for BOTH sender and recipient using SolChat's fail-closed multi-recipient pattern.
 * Fresh random CEK + fresh ephemeral X25519 keypair per recipient ensures forward-looking semantic security.
 */
export async function encryptDmEnvelope(
  senderPubHex: string,
  recipientPubHex: string,
  plaintext: string,
): Promise<EncryptedDmEnvelope> {
  if (!isValidX25519PubHex(senderPubHex) || !isValidX25519PubHex(recipientPubHex)) {
    throw new Error(
      "Fail-closed: encryption keys are not ready for sender or recipient. Never sending plaintext.",
    );
  }

  const normalizedSender = senderPubHex.toLowerCase();
  const normalizedRecipient = recipientPubHex.toLowerCase();
  const uniqueRecipients = Array.from(new Set([normalizedSender, normalizedRecipient]));

  const cekRaw = new Uint8Array(32);
  globalThis.crypto.getRandomValues(cekRaw);
  const contentIv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(contentIv);

  const cekKey = await globalThis.crypto.subtle.importKey(
    "raw",
    toArrayBuffer(cekRaw),
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );

  const ciphertextBuf = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(contentIv) },
    cekKey,
    toArrayBuffer(textEncoder.encode(plaintext)),
  );
  const ciphertextHex = bytesToHex(new Uint8Array(ciphertextBuf));
  const ivHex = bytesToHex(contentIv);

  const tuples: DmRecipientTuple[] = [];
  let recipientEphemeralPubHex = "";

  for (const targetPubHex of uniqueRecipients) {
    const ephemeral = (await globalThis.crypto.subtle.generateKey(
      { name: "X25519" },
      true,
      ["deriveBits"],
    )) as CryptoKeyPair;

    const ephemeralPubRaw = new Uint8Array(
      await globalThis.crypto.subtle.exportKey("raw", ephemeral.publicKey),
    );
    const ephemeralPubHex = bytesToHex(ephemeralPubRaw);

    const targetPubKey = await importX25519PublicKey(targetPubHex);
    const sharedBits = new Uint8Array(
      await globalThis.crypto.subtle.deriveBits(
        { name: "X25519", public: targetPubKey },
        ephemeral.privateKey,
        256,
      ),
    );

    const kwk = await deriveKeyWrappingKey(sharedBits, targetPubHex);
    const wrapIv = new Uint8Array(12);
    globalThis.crypto.getRandomValues(wrapIv);
    const wrappedBuf = await globalThis.crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(wrapIv) },
      kwk,
      toArrayBuffer(cekRaw),
    );

    tuples.push([
      targetPubHex,
      ephemeralPubHex,
      bytesToHex(new Uint8Array(wrappedBuf)),
      bytesToHex(wrapIv),
    ]);

    if (targetPubHex === normalizedRecipient) {
      recipientEphemeralPubHex = ephemeralPubHex;
    }
  }

  return {
    version: DM_PROTOCOL_VERSION,
    protocol: DM_PROTOCOL_NAME,
    m: "dm",
    r: tuples,
    i: ivHex,
    c: ciphertextHex,
    senderPublicKey: normalizedSender,
    ephemeralPublicKey: recipientEphemeralPubHex || tuples[0][1],
    nonce: ivHex,
    ciphertext: ciphertextHex,
  };
}

/**
 * Decrypts a SolChat-compatible multi-recipient DM envelope on the client device.
 */
export async function decryptDmEnvelope(
  myPrivateKeySeedHex: string,
  myPublicKeyHex: string,
  envelope: EncryptedDmEnvelope,
): Promise<string> {
  if (!isValidX25519PubHex(myPublicKeyHex)) {
    throw new Error("Fail-closed: invalid local public key");
  }
  const normalizedMe = myPublicKeyHex.toLowerCase();
  const tuple = envelope.r.find((entry) => entry[0].toLowerCase() === normalizedMe);
  if (!tuple) {
    throw new Error("Fail-closed: this message is not encrypted for your device key");
  }

  const [, ephemeralPubHex, wrappedKeyHex, wrapIvHex] = tuple;
  const myPrivKey = await importX25519PrivateKey(myPrivateKeySeedHex);
  const ephemeralPubKey = await importX25519PublicKey(ephemeralPubHex);

  const sharedBits = new Uint8Array(
    await globalThis.crypto.subtle.deriveBits(
      { name: "X25519", public: ephemeralPubKey },
      myPrivKey,
      256,
    ),
  );

  const kwk = await deriveKeyWrappingKey(sharedBits, normalizedMe);
  const cekRawBuf = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(hexToBytes(wrapIvHex)) },
    kwk,
    toArrayBuffer(hexToBytes(wrappedKeyHex)),
  );

  const cekKey = await globalThis.crypto.subtle.importKey(
    "raw",
    cekRawBuf,
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );

  const ivHex = envelope.i || envelope.nonce;
  const ctHex = envelope.c || envelope.ciphertext;
  const plaintextBuf = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(hexToBytes(ivHex)) },
    cekKey,
    toArrayBuffer(hexToBytes(ctHex)),
  );

  return textDecoder.decode(plaintextBuf);
}

/**
 * Structural fail-closed validator used by the server before storing an encrypted envelope.
 */
export function validateEncryptedDmEnvelope(input: unknown): {
  valid: boolean;
  reason?: string;
} {
  if (!input || typeof input !== "object") {
    return { valid: false, reason: "Envelope must be a JSON object" };
  }
  const env = input as Record<string, unknown>;
  if ("plaintext" in env || "text" in env || "body" in env) {
    return { valid: false, reason: "Fail-closed: plaintext fields are forbidden in DM envelopes" };
  }
  if (env.m !== "dm" || env.version !== DM_PROTOCOL_VERSION) {
    return { valid: false, reason: "Unsupported DM envelope version or marker" };
  }
  if (!isValidX25519PubHex(env.senderPublicKey)) {
    return { valid: false, reason: "Invalid senderPublicKey (expected 64-char hex X25519 pubkey)" };
  }
  if (!isValidX25519PubHex(env.ephemeralPublicKey)) {
    return { valid: false, reason: "Invalid ephemeralPublicKey (expected 64-char hex X25519 pubkey)" };
  }
  const iv = typeof env.i === "string" ? env.i : "";
  const ct = typeof env.c === "string" ? env.c : "";
  if (!/^[0-9a-f]{24}$/i.test(iv)) {
    return { valid: false, reason: "Invalid AES-GCM nonce/iv (expected 24 hex chars / 12 bytes)" };
  }
  if (!/^[0-9a-f]{32,}$/i.test(ct) || ct.length % 2 !== 0) {
    return { valid: false, reason: "Invalid AES-GCM ciphertext (expected hex with 16-byte GCM tag)" };
  }
  if (env.nonce !== iv || env.ciphertext !== ct) {
    return { valid: false, reason: "Envelope nonce/ciphertext aliases must match i/c" };
  }
  if (!Array.isArray(env.r) || env.r.length === 0 || env.r.length > 8) {
    return { valid: false, reason: "Envelope must contain 1 to 8 recipient key-wrap tuples" };
  }
  for (const tuple of env.r) {
    if (!Array.isArray(tuple) || tuple.length !== 4) {
      return { valid: false, reason: "Each recipient tuple must have 4 hex elements" };
    }
    const [recPub, ephPub, wrappedKey, wrapIv] = tuple;
    if (!isValidX25519PubHex(recPub) || !isValidX25519PubHex(ephPub)) {
      return { valid: false, reason: "Invalid recipient or ephemeral public key in tuple" };
    }
    if (typeof wrappedKey !== "string" || !/^[0-9a-f]{96}$/i.test(wrappedKey)) {
      return { valid: false, reason: "Invalid wrapped CEK (expected 96 hex chars / 48 bytes)" };
    }
    if (typeof wrapIv !== "string" || !/^[0-9a-f]{24}$/i.test(wrapIv)) {
      return { valid: false, reason: "Invalid wrap IV (expected 24 hex chars / 12 bytes)" };
    }
  }
  return { valid: true };
}
