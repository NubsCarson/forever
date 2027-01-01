import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AuthConfigResponse, AuthSessionView } from "../shared/types.js";
import { createApp } from "../server/app.js";
import { clearSessionCookie, setSessionCookie } from "../server/auth.js";
import { encodeBase58 } from "../server/base58.js";
import { clearPrivyJwksCache } from "../server/privy.js";

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function signEs256Jwt(
  privateKey: crypto.KeyObject,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): string {
  const headerB64 = toBase64Url(JSON.stringify(header));
  const payloadB64 = toBase64Url(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto.sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${toBase64Url(sig)}`;
}

describe("Production Auth Lockout, Privy Handle Protection, HTTPS Secure Cookies & Apple Pay Domain Verification", () => {
  it("locks out passwordless handle login when Privy is enabled and blocks Privy handle takeover even when handle login is allowed", async () => {
    clearPrivyJwksCache();
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = {
      ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "privy-lockout-kid-1",
      use: "sig",
      alg: "ES256",
    };

    const jwksServer = http.createServer((req, res) => {
      if (req.url === "/jwks.json") {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ keys: [jwk] }));
        return;
      }
      res.statusCode = 404;
      res.end("not found");
    });
    await new Promise<void>((resolve) => jwksServer.listen(0, "127.0.0.1", () => resolve()));
    const jwksPort = (jwksServer.address() as AddressInfo).port;
    const jwksUrl = `http://127.0.0.1:${jwksPort}/jwks.json`;

    const appId = "clp_prod_lockout_app_999";
    const embeddedSolana = encodeBase58(crypto.randomBytes(32));
    const nowSec = Math.floor(Date.now() / 1000);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-auth-lockout-"));
    const prevAllowEnv = process.env.FOREVER_ALLOW_HANDLE_LOGIN;
    delete process.env.FOREVER_ALLOW_HANDLE_LOGIN;

    const lockedApp = createApp({
      dataDir: path.join(tmpDir, "locked"),
      privyAppId: appId,
      privyJwksUrl: jwksUrl,
      dryRun: true,
      writeRpm: 100,
    });
    const hybridApp = createApp({
      dataDir: path.join(tmpDir, "hybrid"),
      privyAppId: appId,
      privyJwksUrl: jwksUrl,
      allowHandleLogin: true,
      dryRun: true,
      writeRpm: 100,
    });
    const envOverrideApp = createApp({
      dataDir: path.join(tmpDir, "env-override"),
      privyAppId: appId,
      privyJwksUrl: jwksUrl,
      dryRun: true,
      writeRpm: 100,
    });

    await new Promise<void>((resolve) => lockedApp.server.listen(0, "127.0.0.1", () => resolve()));
    await new Promise<void>((resolve) => hybridApp.server.listen(0, "127.0.0.1", () => resolve()));
    await new Promise<void>((resolve) =>
      envOverrideApp.server.listen(0, "127.0.0.1", () => resolve()),
    );

    const lockedBase = `http://127.0.0.1:${(lockedApp.server.address() as AddressInfo).port}`;
    const hybridBase = `http://127.0.0.1:${(hybridApp.server.address() as AddressInfo).port}`;
    const envOverrideBase = `http://127.0.0.1:${(envOverrideApp.server.address() as AddressInfo).port}`;

    try {
      // 1. Privy enabled with allowHandleLogin unset -> handleLoginEnabled: false and POST /api/auth/session returns 403
      const lockedCfg = (await fetch(`${lockedBase}/api/auth/config`).then((r) =>
        r.json(),
      )) as AuthConfigResponse;
      assert.equal(lockedCfg.privyEnabled, true);
      assert.equal(lockedCfg.handleLoginEnabled, false);

      const deniedSession = await fetch(`${lockedBase}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle: "@anyone" }),
      });
      assert.equal(deniedSession.status, 403);
      const deniedBody = (await deniedSession.json()) as { error: string };
      assert.equal(deniedBody.error, "Sign in with Apple, Google, or Email to continue.");

      // 2. Env var FOREVER_ALLOW_HANDLE_LOGIN=true unlocks handle login dynamically
      process.env.FOREVER_ALLOW_HANDLE_LOGIN = "true";
      const envCfg = (await fetch(`${envOverrideBase}/api/auth/config`).then((r) =>
        r.json(),
      )) as AuthConfigResponse;
      assert.equal(envCfg.handleLoginEnabled, true);
      const envSignIn = await fetch(`${envOverrideBase}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle: "@local_dev_user" }),
      });
      assert.equal(envSignIn.status, 201);
      delete process.env.FOREVER_ALLOW_HANDLE_LOGIN;

      // 3. Even when allowHandleLogin: true, a Privy-owned handle can NEVER be hijacked via POST /api/auth/session
      const hybridCfg = (await fetch(`${hybridBase}/api/auth/config`).then((r) =>
        r.json(),
      )) as AuthConfigResponse;
      assert.equal(hybridCfg.privyEnabled, true);
      assert.equal(hybridCfg.handleLoginEnabled, true);

      const validPrivyJwt = signEs256Jwt(
        privateKey,
        { alg: "ES256", typ: "JWT", kid: "privy-lockout-kid-1" },
        {
          iss: "privy.io",
          aud: appId,
          sub: "did:privy:verified_owner_001",
          exp: nowSec + 600,
          linked_accounts: JSON.stringify([
            { type: "wallet", chain_type: "solana", address: embeddedSolana },
          ]),
        },
      );

      const privyRes = await fetch(`${hybridBase}/api/auth/privy`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-Proto": "https",
        },
        body: JSON.stringify({
          identityToken: validPrivyJwt,
          handle: "@verified_creator",
          displayName: "Verified Creator",
        }),
      });
      assert.equal(privyRes.status, 201);
      assert.equal((privyRes.headers.get("set-cookie") || "").includes("; Secure"), true);
      const privyBody = (await privyRes.json()) as { token: string; session: AuthSessionView };
      assert.equal(privyBody.session.provider, "privy");
      assert.equal(privyBody.session.handle, "@verified_creator");

      // Attempt hijack with different casing and missing @ prefix
      const hijackRes = await fetch(`${hybridBase}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          handle: "Verified_Creator",
          displayName: "Attacker Name",
        }),
      });
      assert.equal(hijackRes.status, 403);
      const hijackBody = (await hijackRes.json()) as { error: string };
      assert.equal(
        hijackBody.error,
        "This handle belongs to a verified account. Sign in with Apple, Google, or Email.",
      );

      // Confirm original Privy user displayName was NOT mutated
      const sessionCheck = (await fetch(`${hybridBase}/api/auth/session`, {
        headers: { Authorization: `Bearer ${privyBody.token}` },
      }).then((r) => r.json())) as { authenticated: boolean; session: AuthSessionView };
      assert.equal(sessionCheck.authenticated, true);
      assert.equal(sessionCheck.session.displayName, "Verified Creator");

      // Non-Privy handle still works when allowHandleLogin: true
      const localRes = await fetch(`${hybridBase}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle: "@local_peer" }),
      });
      assert.equal(localRes.status, 201);
    } finally {
      if (prevAllowEnv === undefined) delete process.env.FOREVER_ALLOW_HANDLE_LOGIN;
      else process.env.FOREVER_ALLOW_HANDLE_LOGIN = prevAllowEnv;
      lockedApp.server.close();
      hybridApp.server.close();
      envOverrideApp.server.close();
      jwksServer.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("appends ; Secure to session cookies on HTTPS / X-Forwarded-Proto: https and omits it on plain HTTP localhost", async () => {
    // 1. Unit checks for direct TLS socket.encrypted and header variants
    const capturedHeaders: string[] = [];
    const mockRes = {
      setHeader(name: string, value: string) {
        if (name.toLowerCase() === "set-cookie") {
          capturedHeaders.push(value);
        }
      },
    } as unknown as http.ServerResponse;

    setSessionCookie(mockRes, "tok_plain");
    assert.equal(capturedHeaders[0].includes("HttpOnly; SameSite=Lax; Path=/"), true);
    assert.equal(capturedHeaders[0].includes("; Secure"), false);

    setSessionCookie(mockRes, "tok_tls", {
      headers: {},
      socket: { encrypted: true },
    } as unknown as http.IncomingMessage);
    assert.equal(capturedHeaders[1].includes("HttpOnly; SameSite=Lax; Path=/"), true);
    assert.equal(capturedHeaders[1].includes("; Secure"), true);

    clearSessionCookie(mockRes, {
      headers: { "x-forwarded-proto": "https, http" },
      socket: {},
    } as unknown as http.IncomingMessage);
    assert.equal(capturedHeaders[2].includes("Max-Age=0"), true);
    assert.equal(capturedHeaders[2].includes("; Secure"), true);

    clearSessionCookie(mockRes, {
      headers: { "x-forwarded-proto": "http" },
      socket: {},
    } as unknown as http.IncomingMessage);
    assert.equal(capturedHeaders[3].includes("Max-Age=0"), true);
    assert.equal(capturedHeaders[3].includes("; Secure"), false);

    // 2. HTTP integration checks on POST /api/auth/session and POST /api/auth/logout
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-cookie-secure-"));
    const app = createApp({ dataDir: tmpDir, dryRun: true, writeRpm: 100 });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

    try {
      const httpSignIn = await fetch(`${base}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle: "@http_local_user" }),
      });
      assert.equal(httpSignIn.status, 201);
      const httpCookie = httpSignIn.headers.get("set-cookie") || "";
      assert.equal(httpCookie.includes("HttpOnly; SameSite=Lax; Path=/"), true);
      assert.equal(httpCookie.includes("; Secure"), false);

      const httpsSignIn = await fetch(`${base}/api/auth/session`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-Proto": "https",
        },
        body: JSON.stringify({ handle: "@https_proxy_user" }),
      });
      assert.equal(httpsSignIn.status, 201);
      const httpsCookie = httpsSignIn.headers.get("set-cookie") || "";
      assert.equal(httpsCookie.includes("HttpOnly; SameSite=Lax; Path=/"), true);
      assert.equal(httpsCookie.includes("; Secure"), true);

      const httpLogout = await fetch(`${base}/api/auth/logout`, { method: "POST" });
      assert.equal(httpLogout.status, 200);
      assert.equal((httpLogout.headers.get("set-cookie") || "").includes("; Secure"), false);

      const httpsLogout = await fetch(`${base}/api/auth/logout`, {
        method: "POST",
        headers: { "X-Forwarded-Proto": "https" },
      });
      assert.equal(httpsLogout.status, 200);
      assert.equal((httpsLogout.headers.get("set-cookie") || "").includes("; Secure"), true);
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("serves /.well-known/apple-developer-merchantid-domain-association from env or disk file, and returns 404 plain text when unset", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-apple-pay-"));
    const dataDir = path.join(tmpDir, "data");
    const fakeWebDist = path.join(tmpDir, "web-dist");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(fakeWebDist, { recursive: true });
    fs.writeFileSync(
      path.join(fakeWebDist, "index.html"),
      "<!doctype html><html><body>SPA INDEX</body></html>",
      "utf8",
    );

    const prevEnv = process.env.STRIPE_APPLE_PAY_DOMAIN_VERIFICATION;
    delete process.env.STRIPE_APPLE_PAY_DOMAIN_VERIFICATION;

    const app = createApp({
      dataDir,
      webDistDir: fakeWebDist,
      dryRun: true,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const wellKnownUrl = `${base}/.well-known/apple-developer-merchantid-domain-association`;

    try {
      // 1. Unset -> 404 plain text, MUST NOT fall through to SPA index.html
      const missingRes = await fetch(wellKnownUrl);
      assert.equal(missingRes.status, 404);
      assert.equal(missingRes.headers.get("content-type"), "text/plain; charset=utf-8");
      const missingText = await missingRes.text();
      assert.equal(missingText.includes("SPA INDEX"), false);

      const missingHead = await fetch(wellKnownUrl, { method: "HEAD" });
      assert.equal(missingHead.status, 404);
      assert.equal(missingHead.headers.get("content-type"), "text/plain; charset=utf-8");

      // 2. Configured via file on disk -> 200 text/plain + Cache-Control: public, max-age=3600 (GET and HEAD)
      const fileToken = "7b2276657273696f6e223a312c22736f75726365223a226469736b227d";
      fs.writeFileSync(
        path.join(dataDir, "apple-developer-merchantid-domain-association"),
        `  ${fileToken}\n`,
        "utf8",
      );

      const fileGet = await fetch(wellKnownUrl);
      assert.equal(fileGet.status, 200);
      assert.equal(fileGet.headers.get("content-type"), "text/plain; charset=utf-8");
      assert.equal(fileGet.headers.get("cache-control"), "public, max-age=3600");
      assert.equal(await fileGet.text(), fileToken);

      const fileHead = await fetch(wellKnownUrl, { method: "HEAD" });
      assert.equal(fileHead.status, 200);
      assert.equal(fileHead.headers.get("content-type"), "text/plain; charset=utf-8");
      assert.equal(fileHead.headers.get("cache-control"), "public, max-age=3600");
      assert.equal(await fileHead.text(), "");

      // 3. Configured via env var -> takes precedence over disk file
      const envToken = "7b2276657273696f6e223a312c22736f75726365223a22656e76227d";
      process.env.STRIPE_APPLE_PAY_DOMAIN_VERIFICATION = ` ${envToken} \n`;

      const envGet = await fetch(wellKnownUrl);
      assert.equal(envGet.status, 200);
      assert.equal(envGet.headers.get("content-type"), "text/plain; charset=utf-8");
      assert.equal(envGet.headers.get("cache-control"), "public, max-age=3600");
      assert.equal(await envGet.text(), envToken);

      const envHead = await fetch(wellKnownUrl, { method: "HEAD" });
      assert.equal(envHead.status, 200);
      assert.equal(envHead.headers.get("content-type"), "text/plain; charset=utf-8");
      assert.equal(envHead.headers.get("cache-control"), "public, max-age=3600");

      // 4. Non-GET/HEAD method returns 405
      const postRes = await fetch(wellKnownUrl, { method: "POST" });
      assert.equal(postRes.status, 405);
    } finally {
      if (prevEnv === undefined) delete process.env.STRIPE_APPLE_PAY_DOMAIN_VERIFICATION;
      else process.env.STRIPE_APPLE_PAY_DOMAIN_VERIFICATION = prevEnv;
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
