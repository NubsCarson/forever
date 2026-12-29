# Forever

Forever is a mobile-first Progressive Web App (PWA), Capacitor 8 iOS/Android app, and zero-dependency Node.js backend for permanent publishing, creator tips and subscriptions, end-to-end encrypted messaging, and personal media archiving.

## Product Overview

- **Feed & Media**: Hydrates live on-chain media with automatic multi-gateway failover across `IQ_GATEWAY_URLS` / `IQ_GATEWAY_URL` (default pool: `https://gateway.solanainternet.com` and `https://gateway.iqlabs.dev`, using configurable `IQ_GLOBAL_FEED_TABLE_ID`, `IQ_SOLTUBE_TABLE_ID`, and `IQ_BLOCKCHAN_TABLE_ID`) alongside posts published by authenticated users. Zero seeded personas, zero fake posts, zero inflated counts.
- **Static On-Chain IQ Mode**: Runs 100% live on GitHub Pages or IQ Git Pages with zero backend server, reading live IQ Global Feed, SolTube, and BlockChan boards directly from the multi-gateway pool with automatic image and video failover, instant on-device browsing (`@explorer`), Web Crypto SHA-256 Device Vault storage up to 5 MB, and customizable gateway controls in Settings.
- **Chat**: SolChat-compatible, fail-closed peer-to-peer end-to-end encrypted messaging (X25519 key agreement + AES-256-GCM on device). The server stores ciphertext envelopes only and rejects plaintext payloads.
- **Vault**: Save personal notes, photos, and files up to 5 MB with SHA-256 content verification and strict per-owner access control.
- **Creator Tips & Subscriptions**: Direct profile tips ($2, $5, $10, $25) and monthly creator subscriptions ($2.99, $4.99, $9.99) with server-enforced subscriber-only posts, funded strictly from prepaid Extra Credits (90% creator / 10% platform fee).
- **Moderation & Safety (Apple Guideline 1.2)**: Signup Terms & Community Guidelines consent (`acceptedTermsAt`), per-user post/account reporting (`POST /api/reports`), instant blocking (`GET /api/blocks`, `POST /api/blocks/:handle`, `DELETE /api/blocks/:handle`) enforced immediately across feed, comments, watch, profiles, and chat (`403` on blocked DMs), and fail-closed app-level admin hide (`POST /api/admin/hide-post`, `DELETE /api/admin/hide-post/:postId`, `GET /api/admin/reports`) without touching immutable on-chain IQ data.

## Authentication (Privy ES256 JWKS + Local Steward Vault)

- **`GET /api/auth/config`**: Reports `{ privyEnabled, privyAppId, billingEnabled, localBillingEnabled, broadcastEnabled }`.
- **`POST /api/auth/privy`**: Verifies Privy ES256 JWTs directly against `https://auth.privy.io/api/v1/apps/<PRIVY_APP_ID>/jwks.json` using native Node.js `node:crypto` (validating `alg === "ES256"`, `iss === "privy.io"`, `aud === PRIVY_APP_ID`, `exp`, and `nbf`) and links the user's embedded Solana wallet.
- **`POST /api/auth/session`**: When `PRIVY_APP_ID` is unset, users sign in with a Local Steward Vault backed by an AES-256-GCM sealed Ed25519 + X25519 keypair and persist Terms consent (`acceptedTerms: true`).

## Prepaid Zero-Fronted-Cost Billing (Stripe Checkout + Webhooks)

Forever enforces a strict prepaid-only economic model with zero fronted storage costs:

- New accounts start `inactive` (free read-only browsing; write endpoints fail closed with HTTP `402` until subscribed).
- **`POST /api/billing/checkout`**: Creates a Stripe Checkout Session via `https://api.stripe.com/v1/checkout/sessions`. Fails closed with HTTP `503` when `STRIPE_SECRET_KEY` is unset. On native Capacitor iOS and Android builds, Stripe Checkout opens in the system external browser.
- **`POST /api/webhooks/stripe`** (also mounted at `POST /api/billing/webhook/stripe`): Verifies `Stripe-Signature` (`t=...,v1=...`) using HMAC-SHA256, `crypto.timingSafeEqual`, and a 5-minute replay tolerance against `STRIPE_WEBHOOK_SECRET`. Credits plans and Extra Credits packs idempotently on `checkout.session.completed` and `invoice.paid` events only.

| Plan | Price | Monthly Saves | Permanent Vault Media | Encrypted DMs |
| --- | --- | --- | --- | --- |
| Forever | `$4.99/mo` | 100 | 5 MB | Unlimited |
| Forever Plus | `$9.99/mo` | 300 | 15 MB | Unlimited |
| Forever Pro | `$19.99/mo` | 1,000 | 35 MB | Unlimited |

**Extra Credits Packs (Never Expire)**: `+$5` (`credits_5`), `+$10` (`credits_10`), and `+$25` (`credits_25`).

## Steward.fi Policy Engine & Real Solana Broadcast

- **Steward Policy Vault**: Every user receives an AES-256-GCM sealed Steward policy vault (`plaintextKeysExposed: false`). Only the IQ Code-In program (`9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs`) is allowlisted; System Program, SPL Token, and arbitrary transfers are denied fail-closed and logged to an Ed25519-signed, SHA-256 hash-chained audit trail.
- **Production Broadcast Default (`FOREVER_DRY_RUN=false`)**: Fetches a recent blockhash from `SOLANA_RPC_URL`, dual-signs and verifies the Solana transaction, and broadcasts via JSON-RPC 2.0 `sendTransaction` (`encoding: "base64"`), routing through optional `IQLABS_SENDER_URL` first with automatic fallback to `SOLANA_RPC_URL`. Fails closed with HTTP `503` if `SOLANA_RPC_URL` is unset.
- **Explicit Local Dry-Run (`FOREVER_DRY_RUN=true`)**: Runs local dual-signing and signature verification with zero network calls and zero real SOL spent, labeled `local-dry-run`.

## Static On-Chain IQ Mode & Multi-Gateway Failover (GitHub Pages / IQ Git Pages)

Forever works 100% live with zero backend server when deployed as a static site (GitHub Pages or IQ Git Pages). Both the Node backend (`server/watch.ts`, `server/feed.ts`) and the browser frontend (`web/src/lib/static-iq.ts`) share `shared/iq-gateway.ts` for automatic multi-gateway failover:

- **Default Gateway Pool**: `https://gateway.solanainternet.com` with automatic failover to `https://gateway.iqlabs.dev` on network errors, timeouts, `404`, `408`, `415`, `429`, `451`, or `5xx` responses, plus automatic one-shot image and video failover in `PostCard.tsx`.
- **Activation**: Enabled automatically on `npm run build:pages` (`VITE_PAGES_BUILD=1 VITE_STATIC_PAGES=1`) when `VITE_API_BASE_URL` is unset, or via runtime fallback detection if `VITE_API_BASE_URL` is empty and `/api/auth/config` returns `404` or non-JSON.
- **Custom Gateway Override**: Visitors can inspect the active gateway pool and save or reset a preferred IQ Gateway URL inside **Settings -> IQ Gateway** (stored locally in `localStorage` under `forever_iq_gateway_v1`). Build-time defaults can also be set via `VITE_IQ_GATEWAY_URL` or `VITE_IQ_GATEWAY_URLS`.
- **GitHub Pages Workflow**: `.github/workflows/pages.yml` runs `npm run typecheck`, `npm --prefix web run build`, `npm test`, and `npm run build:pages`, then deploys `web/dist` via `actions/deploy-pages@v4` to `https://<YOUR_GITHUB_USER>.github.io/<YOUR_REPO>/`.

## Hybrid Production Deployment (IQ Git Pages + Akash API + Mobile)

Forever also separates the static OLED frontend from the stateful API backend so you can host the UI permanently on-chain while running the Node.js API on decentralized compute:

### 1. Akash Backend API (Docker + Persistent `/app/data`)

Build and publish the multi-stage container (`Dockerfile` runs as unprivileged `node` on Node 22 Alpine, exposes port `4186`, and monitors `/api/health`):

```bash
docker build -t ghcr.io/<YOUR_ORG>/forever-api:latest .
docker push ghcr.io/<YOUR_ORG>/forever-api:latest
```

Fill in the `<YOUR_...>` placeholders in `deploy/akash/forever-api.sdl.yaml` (keeping all real secrets out of git), ensure `FOREVER_CORS_ORIGINS=https://forever.sol.site` matches your static Pages origin, and deploy to Akash with the persistent `/app/data` volume mounted. Verify `GET https://<YOUR_API_DOMAIN>/api/health` returns `{"ok":true}`.

For single-host Docker Compose deployments:

```bash
cp .env.example .env
docker compose up --build
```

### 2. Static Frontend on GitHub Pages or IQ Git Pages (`forever.sol.site`)

For a zero-backend Static On-Chain IQ Mode bundle (`base: './'`):

```bash
npm run build:pages
```

To point the same static bundle at a deployed Akash API backend instead:

```bash
VITE_API_BASE_URL=https://<YOUR_API_DOMAIN> npm run build:pages
```

Publish the resulting `web/dist` directory to GitHub Pages or your IQ Git Pages site (`forever.sol.site`). Static assets resolve relative to the bundle root (`./assets/`).

### 3. Native Capacitor iOS & Android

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
4. Configure `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, keep `FOREVER_ALLOW_LOCAL_TEST_BILLING=false`, and point Stripe webhooks for `checkout.session.completed` and `invoice.paid` to `POST /api/webhooks/stripe`.
5. Configure `PRIVY_APP_ID` (and optional `PRIVY_APP_SECRET`) for production Privy embedded Solana wallets.
6. Configure `SOLANA_RPC_URL` (and optional `IQLABS_SENDER_URL` and `FOREVER_SPONSOR_SECRET_KEY`) with `FOREVER_DRY_RUN=false`.
7. Terminate TLS (HTTPS) in front of the Node server and mount persistent storage at `/app/data`.

## License

MIT License. See [LICENSE](./LICENSE).
