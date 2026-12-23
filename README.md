# Forever

Forever is a mobile-first, installable Progressive Web App (PWA) and zero-dependency Node.js backend for permanent publishing, creator tips and subscriptions, end-to-end encrypted messaging, and personal media archiving.

## Product Overview

- **Feed & Media**: Hydrates real live on-chain media from `IQ_GATEWAY_URL` (default `https://gateway.iqlabs.dev`, with configurable `IQ_SOLTUBE_TABLE_ID` and `IQ_BLOCKCHAN_TABLE_ID`) alongside real posts published by authenticated users. Zero seeded personas, zero fake posts, zero inflated counts.
- **Chat**: SolChat-compatible, fail-closed peer-to-peer end-to-end encrypted messaging (X25519 key agreement + AES-256-GCM on device). The server stores ciphertext envelopes only and rejects plaintext payloads.
- **Vault**: Save personal notes, photos, and files up to 5 MB with SHA-256 content verification and strict per-owner access control.
- **Creator Tips & Subscriptions**: Direct profile tips ($2, $5, $10, $25) and monthly creator subscriptions ($2.99, $4.99, $9.99) with server-enforced subscriber-only posts, funded strictly from prepaid Extra Credits (90% creator / 10% platform fee).

## Authentication (Privy ES256 JWKS + Local Steward Vault)

- **`GET /api/auth/config`**: Reports `{ privyEnabled, privyAppId, billingEnabled, broadcastEnabled }`.
- **`POST /api/auth/privy`**: Verifies Privy ES256 JWTs directly against `https://auth.privy.io/api/v1/apps/<PRIVY_APP_ID>/jwks.json` using native Node.js `node:crypto` (validating `alg === "ES256"`, `iss === "privy.io"`, `aud === PRIVY_APP_ID`, `exp`, and `nbf`) and links the user's embedded Solana wallet.
- **`POST /api/auth/session`**: When `PRIVY_APP_ID` is unset, users sign in with an honest Local Steward Vault backed by a real AES-256-GCM sealed Ed25519 + X25519 keypair.

## Prepaid Zero-Fronted-Cost Billing (Stripe Checkout + Webhooks)

Forever enforces a strict prepaid-only economic model with zero fronted storage costs:

- New accounts start `inactive` (free read-only browsing; write endpoints fail closed with HTTP `402` until subscribed).
- **`POST /api/billing/checkout`**: Creates a real Stripe Checkout Session via `https://api.stripe.com/v1/checkout/sessions` (supporting Card and Apple Pay natively via Stripe). Fails closed with HTTP `503` when `STRIPE_SECRET_KEY` is unset.
- **`POST /api/webhooks/stripe`** (also mounted at `POST /api/billing/webhook/stripe`): Reads the raw request body and verifies `Stripe-Signature` (`t=...,v1=...`) using HMAC-SHA256, `crypto.timingSafeEqual`, and a 5-minute replay tolerance against `STRIPE_WEBHOOK_SECRET`. Credits plans and Extra Usage packs idempotently on `checkout.session.completed` and `invoice.paid` events only.

| Plan | Price | Monthly Saves | Permanent Vault Media | Encrypted DMs |
| --- | --- | --- | --- | --- |
| Forever | `$4.99/mo` | 100 | 5 MB | Unlimited |
| Forever Plus | `$9.99/mo` | 300 | 15 MB | Unlimited |
| Forever Pro | `$19.99/mo` | 1,000 | 35 MB | Unlimited |

**Extra Usage Packs (Never Expire)**: `+$5` (`credits_5`), `+$10` (`credits_10`), and `+$25` (`credits_25`).

## Steward.fi Policy Engine & Real Solana Broadcast

- **Steward Policy Vault**: Every user receives an AES-256-GCM sealed Steward policy vault (`plaintextKeysExposed: false`). Only the IQ Code-In program (`9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs`) is allowlisted; System Program, SPL Token, and arbitrary transfers are denied fail-closed and logged to an Ed25519-signed, SHA-256 hash-chained audit trail.
- **Production Broadcast Default (`FOREVER_DRY_RUN=false`)**: Fetches a real recent blockhash from `SOLANA_RPC_URL`, dual-signs and verifies the Solana transaction, and broadcasts via JSON-RPC 2.0 `sendTransaction` (`encoding: "base64"`), routing through optional `IQLABS_SENDER_URL` first with automatic fallback to `SOLANA_RPC_URL`. Fails closed with HTTP `503` if `SOLANA_RPC_URL` is unset.
- **Explicit Local Dry-Run (`FOREVER_DRY_RUN=true`)**: Runs real local dual-signing and signature verification with zero network calls and zero real SOL spent, clearly labeled `local-dry-run`.

## Installable Mobile PWA

- Monochrome interlocking-link icons (`icon.svg`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`) on `#000000`.
- Web App Manifest (`/manifest.webmanifest`, served as `application/manifest+json; charset=utf-8`) with `display: "standalone"` and `purpose: "any maskable"` icons.
- Production Service Worker (`/sw.js`, served with `Cache-Control: no-cache`): network-first for `/api/*` and HTML navigations, cache-first for immutable `/assets/*` bundles and icons.

## Local Development Quickstart

Requires Node.js 22+.

```bash
# 1. Install backend and frontend dependencies
npm install
npm --prefix web install

# 2. Configure local overrides (set FOREVER_DRY_RUN=true to preview locally with 0 SOL spent)
cp .env.example .env.local

# 3. Build backend and web PWA bundle
npm run build
npm --prefix web run build

# 4. Run full typecheck and test suite
npm run typecheck
npm --prefix web run typecheck
npm test

# 5. Start the server (defaults to http://127.0.0.1:4186)
npm start
```

## Docker Quickstart

```bash
cp .env.example .env
docker compose up --build
```

The container runs as the unprivileged `node` user on Node 22 Alpine and monitors `/api/health`.

## Security & Production Checklist

1. Set a strong, persistent `STEWARD_VAULT_SECRET` (or connect hosted Steward via `STEWARD_API_URL` and `STEWARD_API_KEY`).
2. Configure `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` and point Stripe webhooks for `checkout.session.completed` and `invoice.paid` to `POST /api/webhooks/stripe`.
3. Configure `PRIVY_APP_ID` (and optional `PRIVY_APP_SECRET`) for production Privy embedded Solana wallets.
4. Configure `SOLANA_RPC_URL` (and optional `IQLABS_SENDER_URL` and `FOREVER_SPONSOR_SECRET_KEY`) with `FOREVER_DRY_RUN=false`.
5. Terminate TLS (HTTPS) in front of the Node server and mount persistent storage at `/app/data`.

## License

MIT License. See [LICENSE](./LICENSE).
