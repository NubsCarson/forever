import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  AccountAdvancedResponse,
  BillingUsageResponse,
  StripeWebhookResponse,
} from "../shared/types.js";
import { createApp } from "../server/app.js";
import { loadEnvFiles, parseEnvContent } from "../server/env.js";
import { signInLocalUser, signStripePayload, TEST_STRIPE_WEBHOOK_SECRET } from "./helpers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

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
          'FOREVER_DRY_RUN="false"',
          "export EXTRA_KEY='from-env'",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, ".env.local"),
        ["PORT=4200", "EXTRA_KEY=from-env-local", "LOCAL_ONLY=yes"].join("\n"),
        "utf8",
      );

      const parsed = parseEnvContent('FOO="line1\\nline2"\nBAR=baz # comment\n');
      assert.equal(parsed.FOO, "line1\nline2");
      assert.equal(parsed.BAR, "baz");

      const targetEnv: Record<string, string | undefined> = { HOST: "127.0.0.1" };
      const { loadedFiles } = loadEnvFiles(tmpDir, targetEnv);
      assert.equal(loadedFiles.length, 2);
      assert.equal(targetEnv.HOST, "127.0.0.1");
      assert.equal(targetEnv.PORT, "4200");
      assert.equal(targetEnv.EXTRA_KEY, "from-env-local");
      assert.equal(targetEnv.FOREVER_DRY_RUN, "false");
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
      const healthRes = await fetch(`${base}/api/health`, {
        headers: { Origin: "capacitor://localhost" },
      });
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get("access-control-allow-origin"), "capacitor://localhost");
      assert.equal(healthRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(healthRes.headers.get("referrer-policy"), "no-referrer");
      assert.equal(healthRes.headers.get("x-frame-options"), "SAMEORIGIN");

      const staticRes = await fetch(`${base}/`);
      assert.equal(staticRes.status, 200);
      assert.equal(staticRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(staticRes.headers.get("referrer-policy"), "no-referrer");
      assert.equal(staticRes.headers.get("x-frame-options"), "SAMEORIGIN");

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

      const getAfterLimit = await fetch(`${base}/api/health`);
      assert.equal(getAfterLimit.status, 200);
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("fails closed with 501 when STRIPE_WEBHOOK_SECRET is not configured on both webhook routes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-stripe-501-"));
    const app = createApp({
      vaultStorageDir: path.join(tmpDir, "vault"),
      stripeWebhookSecret: "",
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      for (const route of ["/api/webhooks/stripe", "/api/billing/webhook/stripe"]) {
        const res = await fetch(`${base}${route}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: "evt_unconfigured", type: "checkout.session.completed" }),
        });
        assert.equal(res.status, 501);
        const body = (await res.json()) as { error: string };
        assert.match(body.error, /Webhook verification is not configured/i);
        assert.equal(body.error.includes("STRIPE_WEBHOOK_SECRET"), false);
      }
    } finally {
      app.server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects invalid/missing/expired Stripe signatures with 401 and idempotently credits plans and Extra Usage", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "forever-stripe-ok-"));
    const app = createApp({
      vaultStorageDir: path.join(tmpDir, "vault"),
      stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
      writeRpm: 100,
    });
    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const signIn = await signInLocalUser(base, "@stripe_member");
      const userId = signIn.session.userId;
      assert.equal(signIn.billing.isSubscribed, false);
      assert.equal(signIn.billing.extraCreditsCents, 0);

      const planPayload = JSON.stringify({
        id: "evt_checkout_plan_001",
        type: "checkout.session.completed",
        data: { object: { id: "cs_test_001", metadata: { userId, planId: "plus" } } },
      });

      const missingSig = await fetch(`${base}/api/webhooks/stripe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: planPayload,
      });
      assert.equal(missingSig.status, 401);

      const wrongSig = await fetch(`${base}/api/webhooks/stripe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": signStripePayload(planPayload, "whsec_wrong_secret"),
        },
        body: planPayload,
      });
      assert.equal(wrongSig.status, 401);

      const expiredTs = Math.floor(Date.now() / 1000) - 360;
      const expiredSig = await fetch(`${base}/api/webhooks/stripe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": signStripePayload(planPayload, TEST_STRIPE_WEBHOOK_SECRET, expiredTs),
        },
        body: planPayload,
      });
      assert.equal(expiredSig.status, 401);

      const planRes = await fetch(`${base}/api/webhooks/stripe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": signStripePayload(planPayload, TEST_STRIPE_WEBHOOK_SECRET),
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
      assert.equal(planBody.usage?.savesTotal, 300);

      const creditPayload = JSON.stringify({
        id: "evt_invoice_credits_002",
        type: "invoice.paid",
        data: { object: { id: "in_test_002", metadata: { userId, creditPackId: "credits_10" } } },
      });
      const creditRes = await fetch(`${base}/api/webhooks/stripe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": signStripePayload(creditPayload, TEST_STRIPE_WEBHOOK_SECRET),
        },
        body: creditPayload,
      });
      assert.equal(creditRes.status, 200);
      const creditBody = (await creditRes.json()) as StripeWebhookResponse;
      assert.equal(creditBody.creditPackId, "credits_10");
      assert.equal(creditBody.usage?.extraCreditsCents, 1000);

      const advBeforeReplay = (await fetch(`${base}/api/account/advanced`, {
        headers: { Authorization: `Bearer ${signIn.token}` },
      }).then((r) => r.json())) as AccountAdvancedResponse;
      const capBeforeReplay = advBeforeReplay.policy.monthlySpendCapLamports;
      assert.equal(capBeforeReplay, 35_000_000 + 1000 * 30_000);

      const replayRes = await fetch(`${base}/api/webhooks/stripe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": signStripePayload(creditPayload, TEST_STRIPE_WEBHOOK_SECRET),
        },
        body: creditPayload,
      });
      assert.equal(replayRes.status, 200);
      const replayBody = (await replayRes.json()) as StripeWebhookResponse;
      assert.equal(replayBody.duplicate, true);
      assert.equal(replayBody.applied, false);
      assert.equal(replayBody.usage?.extraCreditsCents, 1000);

      const advAfterReplay = (await fetch(`${base}/api/account/advanced`, {
        headers: { Authorization: `Bearer ${signIn.token}` },
      }).then((r) => r.json())) as AccountAdvancedResponse;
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
    assert.equal(fs.existsSync(vaultDir), false);

    const webDistDir = path.join(REPO_ROOT, "web", "dist");
    assert.equal(
      fs.existsSync(path.join(webDistDir, "index.html")),
      true,
      "web/dist/index.html must exist (run web build before tests)",
    );

    const app = createApp({ vaultStorageDir: vaultDir, webDistDir });
    assert.equal(fs.existsSync(vaultDir), true);

    await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Production fail-closed default when FOREVER_DRY_RUN is unset
      const health = (await fetch(`${base}/api/health`).then((r) => r.json())) as Record<
        string,
        unknown
      >;
      assert.equal(health.ok, true);
      assert.equal(health.mode, "production");
      assert.equal(health.dryRun, false);
      assert.equal(health.mainnetBroadcast, false);

      const htmlRes = await fetch(`${base}/`);
      assert.equal(htmlRes.status, 200);
      assert.equal(htmlRes.headers.get("cache-control"), "no-cache");
      const html = await htmlRes.text();
      assert.match(html, /rel="manifest"\s+href="\.?\/manifest\.webmanifest"/);
      assert.match(html, /rel="apple-touch-icon"\s+href="\.?\/apple-touch-icon\.png"/);
      assert.match(html, /name="apple-mobile-web-app-capable"\s+content="yes"/);
      assert.match(html, /name="theme-color"\s+content="#000000"/);

      const manifestRes = await fetch(`${base}/manifest.webmanifest`);
      assert.equal(manifestRes.status, 200);
      assert.equal(
        manifestRes.headers.get("content-type"),
        "application/manifest+json; charset=utf-8",
      );
      const manifest = (await manifestRes.json()) as {
        name: string;
        display: string;
        icons: Array<{ src: string; sizes: string; purpose: string }>;
      };
      assert.equal(manifest.name, "Forever");
      assert.equal(manifest.display, "standalone");
      assert.ok(manifest.icons.some((i) => i.src === "/icon-192.png" && i.sizes === "192x192"));
      assert.ok(manifest.icons.some((i) => i.src === "/icon-512.png" && i.sizes === "512x512"));

      const swRes = await fetch(`${base}/sw.js`);
      assert.equal(swRes.status, 200);
      assert.equal(swRes.headers.get("cache-control"), "no-cache");

      const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      for (const [iconPath, expectedSize] of [
        ["/icon-192.png", 192],
        ["/icon-512.png", 512],
        ["/apple-touch-icon.png", 180],
      ] as const) {
        const res = await fetch(`${base}${iconPath}`);
        assert.equal(res.status, 200);
        const buf = Buffer.from(new Uint8Array(await res.arrayBuffer()));
        assert.equal(buf.subarray(0, 8).compare(pngMagic), 0);
        assert.equal(buf.readUInt32BE(16), expectedSize);
        assert.equal(buf.readUInt32BE(20), expectedSize);
      }

      const svgRes = await fetch(`${base}/icon.svg`);
      assert.equal(svgRes.status, 200);
      assert.equal(svgRes.headers.get("content-type"), "image/svg+xml");
    } finally {
      app.server.close();
      fs.rmSync(emptyDataDir, { recursive: true, force: true });
    }
  });

  it("contains zero personal references, zero forbidden terms, and zero em-dashes or en-dashes across tracked source and docs", () => {
    const blockedTerms = [
      ["nu", "bs"].join(""),
      ["win", "-gpu"].join(""),
      ["10.0.0", ".248"].join(""),
      ["dead", "side"].join(""),
      ["layt", "0n"].join(""),
      ["car", "son"].join(""),
      ["ga", "ge"].join(""),
      ["Spar", "kles"].join(""),
      ["JSk", "etto"].join(""),
      ["solanain", "ternet"].join(""),
    ];
    const personalRe = new RegExp(blockedTerms.map((t) => t.replace(/\./g, "\\.")).join("|"), "i");
    const macHomeRe = new RegExp(["/Us", "ers/"].join(""));
    const dashRe = /[\u2013\u2014]/;

    const skipDirs = new Set([
      "node_modules",
      "dist",
      ".git",
      "data",
      "build",
      ".gradle",
      "DerivedData",
      "Pods",
      "capacitor-cordova-android-plugins",
      "capacitor-cordova-ios-plugins",
    ]);
    const skipRelDirs = new Set([
      "ios/App/App/public",
      "android/app/src/main/assets/public",
    ]);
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
          const relDir = path.relative(REPO_ROOT, full).replace(/\\/g, "/");
          if (!skipRelDirs.has(relDir)) {
            walk(full);
          }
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
      const personalMatch = content.match(personalRe) || content.match(macHomeRe);
      if (personalMatch) {
        violations.push(`${rel}: matched blocked token "${personalMatch[0]}"`);
      }
      if (dashRe.test(content)) {
        violations.push(`${rel}: contains em-dash or en-dash`);
      }
    }

    assert.deepEqual(violations, [], `Hygiene violations found:\n${violations.join("\n")}`);
  });
});
