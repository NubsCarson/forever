import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type {
  AccountAdvancedResponse,
  BillingUsageResponse,
  StripeWebhookResponse,
} from "../shared/types.js";
import { createApp } from "../server/app.js";
import { loadEnvFiles, parseEnvContent } from "../server/env.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function signStripePayload(
  rawBody: string,
  secret: string,
  timestampSeconds = Math.floor(Date.now() / 1000),
): string {
  const digest = crypto
    .createHmac("sha256", secret)
    .update(`${timestampSeconds}.${rawBody}`, "utf8")
    .digest("hex");
  return `t=${timestampSeconds},v1=${digest}`;
}

describe("Production Security, Env Loader, Rate Limiting & Stripe Webhooks", () => {
  it("loads .env and .env.local with precedence: process.env > .env.local > .env", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-env-"));
    try {
      fs.writeFileSync(
        path.join(tmpDir, ".env"),
        [
          "# comment line",
          "HOST=0.0.0.0",
          "PORT=4186 # inline comment",
          'FOREVER_MODE="local-dry-run"',
          "export EXTRA_KEY='from-env'",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, ".env.local"),
        [
          "PORT=4200",
          "EXTRA_KEY=from-env-local",
          "LOCAL_ONLY=yes",
        ].join("\n"),
        "utf8",
      );

      const parsed = parseEnvContent('FOO="line1\\nline2"\nBAR=baz # comment\n');
      assert.equal(parsed.FOO, "line1\nline2");
      assert.equal(parsed.BAR, "baz");

      const targetEnv: Record<string, string | undefined> = {
        HOST: "127.0.0.1",
      };
      const { loadedFiles } = loadEnvFiles(tmpDir, targetEnv);
      assert.equal(loadedFiles.length, 2);
      assert.equal(targetEnv.HOST, "127.0.0.1"); // pre-existing env wins
      assert.equal(targetEnv.PORT, "4200"); // .env.local overrides .env
      assert.equal(targetEnv.EXTRA_KEY, "from-env-local");
      assert.equal(targetEnv.FOREVER_MODE, "local-dry-run");
      assert.equal(targetEnv.LOCAL_ONLY, "yes");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("sets HTTP security headers on API and static responses and enforces sliding-window POST rate limits", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-sec-"));
    const app = createApp({
      vaultStorageDir: path.join(tmpDir, "vault"),
      webDistDir: path.join(REPO_ROOT, "web", "dist"),
      writeRpm: 3,
      stripeWebhookSecret: null,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Security headers on API response
      const healthRes = await fetch(`${base}/api/health`);
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(healthRes.headers.get("referrer-policy"), "no-referrer");
      assert.equal(healthRes.headers.get("x-frame-options"), "SAMEORIGIN");

      // Security headers on static response
      const staticRes = await fetch(`${base}/`);
      assert.equal(staticRes.status, 200);
      assert.equal(staticRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(staticRes.headers.get("referrer-policy"), "no-referrer");
      assert.equal(staticRes.headers.get("x-frame-options"), "SAMEORIGIN");

      // Rate limit allows first 3 POST /api/* calls, then rejects 4th with 429 + Retry-After
      for (let i = 1; i <= 3; i += 1) {
        const res = await fetch(`${base}/api/auth/logout`, { method: "POST" });
        assert.equal(res.status, 200);
      }
      const limited = await fetch(`${base}/api/auth/logout`, { method: "POST" });
      assert.equal(limited.status, 429);
      const retryAfter = Number(limited.headers.get("retry-after"));
      assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1 && retryAfter <= 60);
      const limitedJson = (await limited.json()) as { error: string; retryAfterSeconds: number };
      assert.match(limitedJson.error, /Too many write requests/i);
      assert.ok(limitedJson.retryAfterSeconds >= 1);

      // GET routes remain unaffected by POST write limiter
      const getAfterLimit = await fetch(`${base}/api/health`);
      assert.equal(getAfterLimit.status, 200);
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("fails closed with 501 when STRIPE_WEBHOOK_SECRET is not configured", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-stripe-501-"));
    const app = createApp({
      vaultStorageDir: path.join(tmpDir, "vault"),
      stripeWebhookSecret: "",
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const res = await fetch(`${base}/api/billing/webhook/stripe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "evt_unconfigured", type: "checkout.session.completed" }),
      });
      assert.equal(res.status, 501);
      const body = (await res.json()) as { error: string };
      assert.match(body.error, /STRIPE_WEBHOOK_SECRET/i);
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects invalid/missing/expired Stripe signatures with 401 and idempotently credits plans and Extra Usage", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-stripe-ok-"));
    const webhookSecret = "whsec_test_forever_9f8e7d6c5b4a3210";
    const app = createApp({
      vaultStorageDir: path.join(tmpDir, "vault"),
      stripeWebhookSecret: webhookSecret,
      writeRpm: 100,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Create a user so they have a Steward vault & inactive billing state
      const signInRes = await fetch(`${base}/api/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "apple", handle: "@alex" }),
      });
      assert.equal(signInRes.status, 201);
      const signIn = (await signInRes.json()) as {
        token: string;
        session: { userId: string };
        billing: BillingUsageResponse;
      };
      const userId = signIn.session.userId;
      assert.equal(signIn.billing.isSubscribed, false);
      assert.equal(signIn.billing.extraCreditsCents, 0);

      const planPayload = JSON.stringify({
        id: "evt_checkout_plan_001",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_001",
            metadata: {
              userId,
              planId: "plus",
            },
          },
        },
      });

      // 1. Missing signature header -> 401
      const missingSig = await fetch(`${base}/api/billing/webhook/stripe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: planPayload,
      });
      assert.equal(missingSig.status, 401);

      // 2. Wrong secret / invalid HMAC signature -> 401
      const wrongSig = await fetch(`${base}/api/billing/webhook/stripe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": signStripePayload(planPayload, "whsec_wrong_secret"),
        },
        body: planPayload,
      });
      assert.equal(wrongSig.status, 401);

      // 3. Expired timestamp (> 5 minutes old) -> 401
      const expiredTs = Math.floor(Date.now() / 1000) - 360;
      const expiredSig = await fetch(`${base}/api/billing/webhook/stripe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": signStripePayload(planPayload, webhookSecret, expiredTs),
        },
        body: planPayload,
      });
      assert.equal(expiredSig.status, 401);

      // 4. Valid signature activates Forever Plus plan via checkout.session.completed
      const validPlanSig = signStripePayload(planPayload, webhookSecret);
      const planRes = await fetch(`${base}/api/billing/webhook/stripe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": validPlanSig,
        },
        body: planPayload,
      });
      assert.equal(planRes.status, 200);
      const planBody = (await planRes.json()) as StripeWebhookResponse;
      assert.equal(planBody.ok, true);
      assert.equal(planBody.duplicate, false);
      assert.equal(planBody.applied, true);
      assert.equal(planBody.planId, "plus");
      assert.equal(planBody.usage?.isSubscribed, true);
      assert.equal(planBody.usage?.planId, "plus");
      assert.equal(planBody.usage?.savesTotal, 300);

      // 5. Valid signature on invoice.paid credits Extra Usage pack (+$10 = 1000 cents)
      const creditPayload = JSON.stringify({
        id: "evt_invoice_credits_002",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_test_002",
            metadata: {
              userId,
              creditPackId: "credits_10",
            },
          },
        },
      });
      const creditSig = signStripePayload(creditPayload, webhookSecret);
      const creditRes = await fetch(`${base}/api/billing/webhook/stripe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": creditSig,
        },
        body: creditPayload,
      });
      assert.equal(creditRes.status, 200);
      const creditBody = (await creditRes.json()) as StripeWebhookResponse;
      assert.equal(creditBody.ok, true);
      assert.equal(creditBody.duplicate, false);
      assert.equal(creditBody.applied, true);
      assert.equal(creditBody.creditPackId, "credits_10");
      assert.equal(creditBody.usage?.extraCreditsCents, 1000);
      assert.equal(creditBody.usage?.extraCreditsDisplay, "$10.00");

      const advBeforeReplay = await fetch(`${base}/api/account/advanced`, {
        headers: { Authorization: `Bearer ${signIn.token}` },
      }).then((r) => r.json() as Promise<AccountAdvancedResponse>);
      const capBeforeReplay = advBeforeReplay.policy.monthlySpendCapLamports;
      assert.equal(capBeforeReplay, 35_000_000 + 1000 * 30_000);

      // 6. Replay idempotency: delivering the exact same event.id again MUST NOT double-credit!
      const replayRes = await fetch(`${base}/api/billing/webhook/stripe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": signStripePayload(creditPayload, webhookSecret),
        },
        body: creditPayload,
      });
      assert.equal(replayRes.status, 200);
      const replayBody = (await replayRes.json()) as StripeWebhookResponse;
      assert.equal(replayBody.ok, true);
      assert.equal(replayBody.duplicate, true);
      assert.equal(replayBody.applied, false);
      assert.equal(replayBody.usage?.extraCreditsCents, 1000);
      assert.equal(replayBody.usage?.extraCreditsDisplay, "$10.00");

      // Steward monthly spend cap must stay unchanged after duplicate webhook replay
      const advAfterReplay = await fetch(`${base}/api/account/advanced`, {
        headers: { Authorization: `Bearer ${signIn.token}` },
      }).then((r) => r.json() as Promise<AccountAdvancedResponse>);
      assert.equal(advAfterReplay.policy.monthlySpendCapLamports, capBeforeReplay);
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Installable Mobile PWA Assets, Clean-Clone Boot & Repo Hygiene", () => {
  it("serves manifest.webmanifest, sw.js with no-cache, and crisp PNG/SVG PWA icons on a clean temp data dir", async () => {
    const emptyDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-clean-clone-"));
    const vaultDir = path.join(emptyDataDir, "vault");
    // Confirm vault directory does not exist prior to boot (simulates fresh clone)
    assert.equal(fs.existsSync(vaultDir), false);

    const webDistDir = path.join(REPO_ROOT, "web", "dist");
    assert.equal(
      fs.existsSync(path.join(webDistDir, "index.html")),
      true,
      "web/dist/index.html must exist (run web build before tests)",
    );

    const app = createApp({
      vaultStorageDir: vaultDir,
      webDistDir,
    });
    // VaultService creates empty data/vault directory cleanly on boot
    assert.equal(fs.existsSync(vaultDir), true);

    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Clean-clone health defaults to local-dry-run with mainnetBroadcast=false
      const health = await fetch(`${base}/api/health`).then(
        (r) => r.json() as Promise<Record<string, unknown>>,
      );
      assert.equal(health.ok, true);
      assert.equal(health.mode, "local-dry-run");
      assert.equal(health.mainnetBroadcast, false);

      // 2. index.html includes iOS/Android PWA meta and manifest links
      const htmlRes = await fetch(`${base}/`);
      assert.equal(htmlRes.status, 200);
      assert.equal(htmlRes.headers.get("cache-control"), "no-cache");
      const html = await htmlRes.text();
      assert.match(html, /rel="manifest"\s+href="\/manifest\.webmanifest"/);
      assert.match(html, /rel="apple-touch-icon"\s+href="\/apple-touch-icon\.png"/);
      assert.match(html, /name="apple-mobile-web-app-capable"\s+content="yes"/);
      assert.match(html, /name="apple-mobile-web-app-status-bar-style"\s+content="black-translucent"/);
      assert.match(html, /name="apple-mobile-web-app-title"\s+content="Forever"/);
      assert.match(html, /viewport-fit=cover/);
      assert.match(html, /name="theme-color"\s+content="#000000"/);

      // 3. manifest.webmanifest served with exact Content-Type and standalone icons
      const manifestRes = await fetch(`${base}/manifest.webmanifest`);
      assert.equal(manifestRes.status, 200);
      assert.equal(
        manifestRes.headers.get("content-type"),
        "application/manifest+json; charset=utf-8",
      );
      const manifest = (await manifestRes.json()) as {
        name: string;
        short_name: string;
        start_url: string;
        display: string;
        background_color: string;
        theme_color: string;
        icons: Array<{ src: string; sizes: string; type: string; purpose: string }>;
      };
      assert.equal(manifest.name, "Forever");
      assert.equal(manifest.short_name, "Forever");
      assert.equal(manifest.start_url, "/");
      assert.equal(manifest.display, "standalone");
      assert.equal(manifest.background_color, "#000000");
      assert.equal(manifest.theme_color, "#000000");
      assert.ok(
        manifest.icons.some(
          (i) => i.src === "/icon-192.png" && i.sizes === "192x192" && i.purpose === "any maskable",
        ),
      );
      assert.ok(
        manifest.icons.some(
          (i) => i.src === "/icon-512.png" && i.sizes === "512x512" && i.purpose === "any maskable",
        ),
      );

      // 4. sw.js served with Cache-Control: no-cache
      const swRes = await fetch(`${base}/sw.js`);
      assert.equal(swRes.status, 200);
      assert.equal(swRes.headers.get("content-type"), "application/javascript; charset=utf-8");
      assert.equal(swRes.headers.get("cache-control"), "no-cache");
      const swText = await swRes.text();
      assert.match(swText, /addEventListener\('fetch'/);

      // 5. Real PNG icons served with image/png and valid PNG signature + expected dimensions
      const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      for (const [iconPath, expectedSize] of [
        ["/icon-192.png", 192],
        ["/icon-512.png", 512],
        ["/apple-touch-icon.png", 180],
      ] as const) {
        const res = await fetch(`${base}${iconPath}`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("content-type"), "image/png");
        const buf = Buffer.from(new Uint8Array(await res.arrayBuffer()));
        assert.equal(buf.subarray(0, 8).compare(pngMagic), 0, `${iconPath} must have PNG header`);
        const width = buf.readUInt32BE(16);
        const height = buf.readUInt32BE(20);
        assert.equal(width, expectedSize, `${iconPath} width`);
        assert.equal(height, expectedSize, `${iconPath} height`);
      }

      // 6. SVG icon served as image/svg+xml
      const svgRes = await fetch(`${base}/icon.svg`);
      assert.equal(svgRes.status, 200);
      assert.equal(svgRes.headers.get("content-type"), "image/svg+xml");
      const svgBody = await svgRes.text();
      assert.match(svgBody, /<svg[^>]+viewBox="0 0 36 36"/);
    } finally {
      app.server.close();
      fs.rmSync(emptyDataDir, { recursive: true, force: true });
    }
  });

  it("contains zero personal references and zero em-dashes or en-dashes across tracked source and docs", () => {
    // Build forbidden regex dynamically so this test file itself never contains literal blocked terms
    const blockedTerms = [
      ["nu", "bs"].join(""),
      ["/Us", "ers/"].join(""),
      ["win", "-gpu"].join(""),
      ["10.0.0", ".248"].join(""),
      ["dead", "side"].join(""),
      ["layt", "0n"].join(""),
      ["car", "son"].join(""),
      ["ga", "ge"].join(""),
      ["Spar", "kles"].join(""),
    ];
    const personalRe = new RegExp(blockedTerms.map((t) => t.replace(/\./g, "\\.")).join("|"), "i");
    const dashRe = /[\u2013\u2014]/;

    const skipDirs = new Set(["node_modules", "dist", ".git", "data"]);
    const textExts = new Set([
      ".ts",
      ".tsx",
      ".js",
      ".mjs",
      ".cjs",
      ".json",
      ".webmanifest",
      ".html",
      ".css",
      ".svg",
      ".md",
      ".yml",
      ".yaml",
      ".example",
      ".txt",
    ]);
    const exactNames = new Set([
      "Dockerfile",
      "LICENSE",
      ".gitignore",
      ".dockerignore",
      ".env.example",
    ]);

    const filesToScan: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skipDirs.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          if (
            entry.name === "package-lock.json" ||
            entry.name.endsWith(".png") ||
            entry.name.endsWith(".bin")
          ) {
            continue;
          }
          const ext = path.extname(entry.name).toLowerCase();
          if (textExts.has(ext) || exactNames.has(entry.name)) {
            filesToScan.push(full);
          }
        }
      }
    };
    walk(REPO_ROOT);

    const violations: string[] = [];
    for (const filePath of filesToScan) {
      const content = fs.readFileSync(filePath, "utf8");
      const rel = path.relative(REPO_ROOT, filePath);
      const personalMatch = content.match(personalRe);
      if (personalMatch) {
        violations.push(`${rel}: matched personal token "${personalMatch[0]}"`);
      }
      if (dashRe.test(content)) {
        violations.push(`${rel}: contains em-dash or en-dash`);
      }
    }

    assert.deepEqual(violations, [], `Hygiene violations found:\n${violations.join("\n")}`);
  });
});
