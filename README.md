# Forever

Forever is a mobile-first Progressive Web App (PWA), Capacitor 8 iOS/Android app, and Node.js backend wired to the official `@iqlabs-official/solana-sdk` for permanent Solana IQ Code-In publishing, creator tips and subscriptions, end-to-end encrypted messaging, and personal media archiving.

## Product Overview

- **Feed & Media**: Hydrates live on-chain media with automatic multi-gateway failover across `IQ_GATEWAY_URLS` / `IQ_GATEWAY_URL` (default pool: `https://gateway.solanainternet.com` and `https://gateway.iqlabs.dev`, using configurable `IQ_GLOBAL_FEED_TABLE_ID`, `IQ_SOLTUBE_TABLE_ID`, and `IQ_BLOCKCHAN_TABLE_ID`) alongside posts published by authenticated users. Zero seeded personas, zero fake posts, zero inflated counts.
- **Static On-Chain IQ Mode**: Runs 100% live on GitHub Pages or IQ Git Pages with zero backend server, reading live IQ Global Feed, SolTube, and BlockChan boards directly from the multi-gateway pool with automatic image and video failover, instant on-device browsing (`@explorer`), Web Crypto SHA-256 Device Vault storage up to 5 MB, and customizable gateway controls in Settings.
- **Chat**: SolChat-compatible, fail-closed peer-to-peer end-to-end encrypted messaging (X25519 key agreement + AES-256-GCM on device). The server stores ciphertext envelopes only and rejects plaintext payloads.
- **Vault**: Save personal notes, photos, and files up to 5 MB with SHA-256 content verification, official IQ Code-In inscriptions (`writer.codeIn`), and strict per-owner access control.
- **Creator Tips & Subscriptions**: Direct profile tips ($2, $5, $10, $25) and monthly creator subscriptions ($2.99, $4.99, $9.99) with server-enforced subscriber-only posts, funded strictly from prepaid Extra Credits (90% creator / 10% platform fee).
- **Moderation & Safety (Apple Guideline 1.2)**: Signup Terms & Community Guidelines consent (`acceptedTermsAt`), per-user post/account reporting (`POST /api/reports`), instant blocking (`GET /api/blocks`, `POST /api/blocks/:handle`, `DELETE /api/blocks/:handle`) enforced immediately across feed, comments, watch, profiles, and chat (`403` on blocked DMs), and fail-closed app-level admin hide (`POST /api/admin/hide-post`, `DELETE /api/admin/hide-post/:postId`, `GET /api/admin/reports`) without touching immutable on-chain IQ data.
- **Durable Atomic Persistence**: Steward policy vaults and hash-chained audit logs (`steward-vaults.json`), Stripe subscriptions and webhook replay history (`billing-state.json`), auth sessions (`auth-sessions.json`), feed posts, profiles, moderation records, and encrypted chats persist atomically under `data/` (`/app/data` in containers) with `0600` permissions on sensitive files.

## Authentication (Privy Modal + ES256 JWKS or Local Steward Vault)

- **`GET /api/auth/config`**: Reports `{ privyEnabled, privyAppId, billingEnabled, localBillingEnabled, broadcastEnabled, portalEnabled }`.
- **`POST /api/auth/privy`**: When `PRIVY_APP_ID` is configured, the web UI loads `@privy-io/react-auth` (`Apple, Google, Email, Passkey` + embedded Solana wallet). The backend verifies Privy ES256 JWTs directly against `https://auth.privy.io/api/v1/apps/<PRIVY_APP_ID>/jwks.json` using native Node.js `node:crypto` (validating `alg === "ES256"`, `iss === "privy.io"`, `aud === PRIVY_APP_ID`, `exp`, and `nbf`) and links the user's embedded Solana wallet.
- **`POST /api/auth/session`**: When `PRIVY_APP_ID` is unset, users sign in cleanly with a self-hosted Local Steward Vault backed by an AES-256-GCM sealed Ed25519 + X25519 keypair and persist Terms consent (`acceptedTerms: true`).

## Prepaid Zero-Fronted-Cost Billing (Stripe Checkout, Apple Pay & Portal)

Forever enforces a strict prepaid-only economic model with zero fronted storage costs:

- New accounts start `inactive` (free read-only browsing; write endpoints fail closed with HTTP `402` until subscribed).
- **`POST /api/billing/checkout`**: Creates a Stripe Checkout Session via `https://api.stripe.com/v1/checkout/sessions` supporting Card and Apple Pay (when enabled in Stripe Dashboard). Fails closed with HTTP `503` when `STRIPE_SECRET_KEY` is unset. On native Capacitor iOS and Android builds, Stripe Checkout opens in the system external browser.
- **`POST /api/billing/portal`**: Opens a Stripe Customer Billing Portal session (`https://api.stripe.com/v1/billing_portal/sessions`) so active subscribers can manage cards or cancel directly.
- **`POST /api/webhooks/stripe`** (also mounted at `POST /api/billing/webhook/stripe`): Verifies `Stripe-Signature` (`t=...,v1=...`) using HMAC-SHA256, `crypto.timingSafeEqual`, and a 5-minute replay tolerance against `STRIPE_WEBHOOK_SECRET`. Credits plans and Extra Credits packs idempotently on `checkout.session.completed` and `invoice.paid` events only.

| Plan | Price | Monthly Saves | Permanent Vault Media | Encrypted DMs |
| --- | --- | --- | --- | --- |
| Forever | `$4.99/mo` | 100 | 5 MB | Unlimited |
| Forever Plus | `$9.99/mo` | 300 | 15 MB | Unlimited |
| Forever Pro | `$19.99/mo` | 1,000 | 35 MB | Unlimited |

**Extra Credits Packs (Never Expire)**: `+$5` (`credits_5`), `+$10` (`credits_10`), and `+$25` (`credits_25`).

## Steward.fi Policy Engine & Official IQ SDK Solana Writer

- **Steward Policy Gate First**: Every user receives an AES-256-GCM sealed Steward policy vault (`plaintextKeysExposed: false`). Steward ALWAYS evaluates policy BEFORE touching Solana: only the IQ Code-In program (`9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs`) is allowlisted; System Program, SPL Token, inactive subscriptions, over-quota saves, and arbitrary transfers are denied fail-closed and logged to an Ed25519-signed, SHA-256 hash-chained audit trail.
- **Official `@iqlabs-official/solana-sdk` Mainnet Writer (`FOREVER_DRY_RUN=false`)**:
  - Uses `@iqlabs-official/solana-sdk` + `@solana/web3.js` with your funded sponsor `Keypair` (`FOREVER_SPONSOR_SECRET_KEY`) as fee payer so user wallets need `0 SOL`.
  - **Feed posts & comments (`feed.post`, `feed.comment`)**: Calls `writer.writeRow(connection, sponsorKeypair, dbRootSeed, feedSeed, JSON.stringify({ kind, body, who }), false, [userInventoryPda])` into the official IQ Global Feed table (`iq6900-codein-feed-v1` / `global-feed`, PDA `3p1BeC2h2YeR51n4yGp4shv21P6QQ6q6phev2JDN54gA`), then sends a best-effort `POST <gateway>/table/<feedTablePda>/notify` across the IQ Gateway pool so posts appear immediately on Forever and `iqlabs.dev`.
  - **Vault & permanent payloads (`vault.upload`, `dm.send`, `profile.update`)**: Calls `writer.codeIn({ connection, signer: sponsorKeypair }, content, filename, 0, contentType)`.
  - Routes through optional `IQLABS_SENDER_URL` first with automatic fallback to `SOLANA_RPC_URL`. Fails closed with HTTP `503` if `SOLANA_RPC_URL` or `FOREVER_SPONSOR_SECRET_KEY` is missing for live IQ SDK writes.
- **Explicit Local Dry-Run (`FOREVER_DRY_RUN=true`)**: Runs deterministic local dual-signing and Ed25519 signature verification with zero network calls and zero real SOL spent, labeled `local-dry-run`.

## Static On-Chain IQ Mode & Multi-Gateway Failover (GitHub Pages / IQ Git Pages)

Forever works 100% live with zero backend server when deployed as a static site (GitHub Pages or IQ Git Pages). Both the Node backend (`server/watch.ts`, `server/feed.ts`) and the browser frontend (`web/src/lib/static-iq.ts`) share `shared/iq-gateway.ts` for automatic multi-gateway failover:

- **Default Gateway Pool**: `https://gateway.solanainternet.com` with automatic failover to `https://gateway.iqlabs.dev` on network errors, timeouts, `404`, `408`, `415`, `429`, `451`, or `5xx` responses, plus automatic one-shot image and video failover in `PostCard.tsx`.
- **Activation**: Enabled automatically on `npm run build:pages` (`VITE_PAGES_BUILD=1 VITE_STATIC_PAGES=1`) when `VITE_API_BASE_URL` is unset, or via runtime fallback detection if `VITE_API_BASE_URL` is empty and `/api/auth/config` returns `404` or non-JSON.
- **Custom Gateway Override**: Visitors can inspect the active gateway pool and save or reset a preferred IQ Gateway URL inside **Settings -> IQ Gateway** (stored locally in `localStorage` under `forever_iq_gateway_v1`). Build-time defaults can also be set via `VITE_IQ_GATEWAY_URL` or `VITE_IQ_GATEWAY_URLS`.
- **GitHub Pages Workflow**: `.github/workflows/pages.yml` runs `npm run typecheck`, `npm --prefix web run build`, `npm test`, and `npm run build:pages`, then deploys `web/dist` via `actions/deploy-pages@v4` to `https://<YOUR_GITHUB_USER>.github.io/<YOUR_REPO>/`.

## Live Production Setup Guide

Follow these four steps before launching live traffic on Docker Compose, a VPS, or Akash:

### 1. Stripe Checkout, Apple Pay & Webhooks

1. Create a Stripe account and copy your live secret key (`sk_live_...`) into `STRIPE_SECRET_KEY`.
2. In Stripe Dashboard under **Settings -> Payments -> Payment methods**, enable **Card** and **Apple Pay** for Checkout.
3. Under **Settings -> Payments -> Payment method domains**, add your production HTTPS domain so Apple Pay appears automatically in Safari on iPhone and Mac.
4. Under **Settings -> Billing -> Customer portal**, activate the Customer Portal so the in-app **Manage subscription** button (`POST /api/billing/portal`) works for active subscribers.
5. Under **Developers -> Webhooks**, add an endpoint pointing to `https://<YOUR_API_DOMAIN>/api/webhooks/stripe`, subscribe to `checkout.session.completed` and `invoice.paid`, and copy the signing secret (`whsec_...`) into `STRIPE_WEBHOOK_SECRET`.
6. Keep `FOREVER_ALLOW_LOCAL_TEST_BILLING=false`.

### 2. Privy App ID (or Self-Hosted Steward Mode)

- **Privy Mode (Apple, Google, Email, Passkey + embedded Solana wallet)**: Create an app at [dashboard.privy.io](https://dashboard.privy.io), enable Apple, Google, Email, and Passkey login methods, enable Solana embedded wallets (`createOnLogin: users-without-wallets`), add your web origin to Allowed Origins, and set `PRIVY_APP_ID` (plus optional `PRIVY_APP_SECRET`).
- **Self-Hosted Steward Mode**: Leave `PRIVY_APP_ID` empty. Users sign in with a handle and automatically receive a persisted, AES-256-GCM sealed Steward policy vault with zero external auth dependency.

### 3. Funded Solana Sponsor Keypair & RPC

1. Create a dedicated Solana fee-payer keypair for sponsoring user Code-In writes:

```bash
solana-keygen new --no-bip39-passphrase -o sponsor-keypair.json
solana-keygen pubkey sponsor-keypair.json
```

2. Fund that sponsor public address with mainnet SOL (permanent Code-In rent is approximately `0.0022 SOL` per MiB; keep a working balance matched to your active subscriber volume).
3. Set `FOREVER_SPONSOR_SECRET_KEY` to the contents of `sponsor-keypair.json` (JSON byte array), Base58 private key, or 32/64-byte hex seed. Delete the temporary key file after storing it in your secret manager.
4. Set `SOLANA_RPC_URL` to a dedicated Solana mainnet RPC URL (for example Helius, Triton, or QuickNode), optionally set `IQLABS_SENDER_URL` for fast first-hop submission with automatic fallback to `SOLANA_RPC_URL`, and set `FOREVER_DRY_RUN=false`.

### 4. Launch (Docker Compose, VPS, or Akash)

#### Option A: Single-Host Docker Compose / Linux VPS

```bash
cp .env.example .env
# Edit .env with your live Stripe, Solana RPC, funded sponsor key, STEWARD_VAULT_SECRET, and FOREVER_ADMIN_TOKEN
docker compose up -d --build
```

Place a TLS reverse proxy (Caddy or Nginx) in front of `http://127.0.0.1:4186` for HTTPS, ensure `./data:/app/data` is backed up, and verify `GET https://<YOUR_API_DOMAIN>/api/health` returns `{"ok":true,"persistenceEnabled":true,"mainnetBroadcast":true,...}`.

#### Option B: Akash Network Decentralized Cloud

Build and push the multi-stage container (`Dockerfile` runs as unprivileged `node` on Node 22 Alpine, exposes port `4186`, and monitors `/api/health`):

```bash
docker build -t ghcr.io/<YOUR_ORG>/forever-api:latest .
docker push ghcr.io/<YOUR_ORG>/forever-api:latest
```

Fill in the `<YOUR_...>` placeholders in `deploy/akash/forever-api.sdl.yaml` (keeping all real secrets out of git), ensure `FOREVER_CORS_ORIGINS=https://forever.sol.site` matches your static Pages origin, and deploy to Akash with the persistent `/app/data` volume mounted. Verify `GET https://<YOUR_API_DOMAIN>/api/health` returns `{"ok":true}`.

#### Option C: Static Frontend on GitHub Pages or IQ Git Pages (`forever.sol.site`)

For a zero-backend Static On-Chain IQ Mode bundle (`base: './'`):

```bash
npm run build:pages
```

To point the same static bundle at a deployed VPS or Akash API backend instead:

```bash
VITE_API_BASE_URL=https://<YOUR_API_DOMAIN> npm run build:pages
```

Publish the resulting `web/dist` directory to GitHub Pages or your IQ Git Pages site (`forever.sol.site`). Static assets resolve relative to the bundle root (`./assets/`).

#### Native Capacitor iOS & Android

Build `web/dist` against your HTTPS API backend and sync both native projects:

```bash
VITE_API_BASE_URL=https://<YOUR_API_DOMAIN> npm run mobile:sync
```

See [MOBILE_RELEASE.md](./MOBILE_RELEASE.md) for Xcode TestFlight/App Store, Google Play `.aab`, and Solana Mobile dApp Store `.apk` signing instructions.

## Local Development Quickstart

Requires Node.js 22+.

```bash
# 1. Install backend and frontend dependencies
npm install
npm --prefix web install

# 2. Configure local overrides (set FOREVER_DRY_RUN=true to preview locally with 0 SOL spent)
cp .env.example .env.local

# 3. Build backend, web bundle, and static IQ Git Pages bundle
npm run build
npm --prefix web run build
npm run build:pages

# 4. Run full typecheck and test suite
npm run typecheck
npm --prefix web run typecheck
npm test

# 5. Start the server (defaults to http://127.0.0.1:4186)
npm start
```

## Security & Production Checklist

1. Set a strong, persistent `STEWARD_VAULT_SECRET` (or connect hosted Steward via `STEWARD_API_URL` and `STEWARD_API_KEY`).
2. Set a strong `FOREVER_ADMIN_TOKEN` for `/api/admin/reports` and `/api/admin/hide-post` (fails closed with HTTP `503` when unset).
3. Set `FOREVER_CORS_ORIGINS` to your exact static frontend origin (for example `https://forever.sol.site`).
4. Configure `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, enable Apple Pay and Customer Portal in Stripe Dashboard, keep `FOREVER_ALLOW_LOCAL_TEST_BILLING=false`, and point Stripe webhooks for `checkout.session.completed` and `invoice.paid` to `POST /api/webhooks/stripe`.
5. Configure `PRIVY_APP_ID` (and optional `PRIVY_APP_SECRET`) for production Privy embedded Solana wallets, or leave empty for Local Steward Vault mode.
6. Configure `SOLANA_RPC_URL` and a funded `FOREVER_SPONSOR_SECRET_KEY` (plus optional `IQLABS_SENDER_URL`) with `FOREVER_DRY_RUN=false`.
7. Terminate TLS (HTTPS) in front of the Node server and mount persistent storage at `/app/data`.

## License

MIT License. See [LICENSE](./LICENSE).
