# Forever

Forever is a mobile-first, installable Progressive Web App (PWA) and zero-dependency Node.js backend for permanent publishing, end-to-end encrypted messaging, and personal media archiving with zero crypto friction.

## Product Overview

- **Feed**: Browse live permanent media and community posts, and publish permanent updates in one tap.
- **Chat**: SolChat-compatible, fail-closed end-to-end encrypted messaging (X25519 key agreement + AES-256-GCM on device). The server stores ciphertext envelopes only and rejects plaintext payloads.
- **Vault**: Save personal notes, photos, and files up to 5 MB with SHA-256 content verification and strict per-owner access control.
- **Safe Default Mode**: Runs in `local-dry-run` mode (`mainnetBroadcast: false`) by default so local development and previews never spend real SOL or require external credentials.

## Prepaid Zero-Fronted-Cost Billing & Extra Usage

Forever enforces a strict prepaid-only economic model designed to maintain positive net margin at 100% plan utilization with zero fronted storage costs:

- New accounts start `inactive` (free read-only browsing; write endpoints fail closed with HTTP `402` until subscribed).
- Monthly passes reset monthly usage to `0%` on activation or plan switch while preserving prepaid Extra Usage credit balances.
- Once monthly saves or media reach `100%`, optional prepaid Extra Usage packs seamlessly cover overage (`$0.05` per save + `$0.50` per MB) and never go negative.

| Plan | Price | Monthly Saves | Permanent Vault Media | Encrypted DMs |
| --- | --- | --- | --- | --- |
| Forever | `$4.99/mo` | 100 | 5 MB | Unlimited |
| Forever Plus | `$9.99/mo` | 300 | 15 MB | Unlimited |
| Forever Pro | `$19.99/mo` | 1,000 | 35 MB | Unlimited |

**Extra Usage Packs (Never Expire)**: `+$5` (`credits_5`), `+$10` (`credits_10`), and `+$25` (`credits_25`).

### Stripe Webhook Verification

`POST /api/billing/webhook/stripe` reads the exact raw request body and verifies `Stripe-Signature` (`t=...,v1=...`) using HMAC-SHA256, `crypto.timingSafeEqual`, and a 5-minute replay tolerance against `STRIPE_WEBHOOK_SECRET`:

- Fails closed with HTTP `501` when `STRIPE_WEBHOOK_SECRET` is unset.
- Rejects missing, malformed, expired, or invalid signatures with HTTP `401`.
- Idempotently handles `checkout.session.completed` and `invoice.paid` events carrying `metadata.userId` plus `metadata.planId` and/or `metadata.creditPackId`, deduplicating by Stripe `event.id` so webhook retries never double-credit.

## Steward.fi Fail-Closed Policy Enforcement

Every user receives an AES-256-GCM sealed Steward policy vault behind the scenes (`plaintextKeysExposed: false`):

- **Strict Program Allowlist**: Only the IQ Code-In program (`9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs`) is permitted; System Program, SPL Token, and arbitrary transfers are denied fail-closed.
- **Hard Spend Caps**: Per-transaction and monthly lamport caps stay bound to each user's prepaid plan and Extra Usage balance.
- **Signed Audit Chain**: Every `ALLOW` and `DENY` decision is appended to a SHA-256 hash-chained, Ed25519-signed audit log verifiable via `/api/steward/audit`.
- **Optional Remote Passthrough**: Set `STEWARD_API_URL` and `STEWARD_API_KEY` to enforce remote Steward policy evaluation alongside local defense-in-depth checks (fails closed if unreachable).

## Installable Mobile PWA

Forever ships with full iOS and Android home-screen install support:

- Monochrome interlocking-link icons (`icon.svg`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`) on `#000000`.
- Web App Manifest (`/manifest.webmanifest`, served as `application/manifest+json; charset=utf-8`) with `display: "standalone"` and `purpose: "any maskable"` icons.
- Production Service Worker (`/sw.js`, served with `Cache-Control: no-cache`): network-first for `/api/*` and HTML navigations, cache-first for immutable `/assets/*` bundles and icons.
- **iOS Safari**: Open Forever, tap Share, then select **Add to Home Screen**.
- **Android Chrome**: Open Forever and tap **Install app** from the browser banner or menu.

## Local Development Quickstart

Requires Node.js 22+.

```bash
# 1. Install backend and frontend dependencies
npm install
npm --prefix web install

# 2. (Optional) Configure local overrides
cp .env.example .env.local

# 3. Build backend and web PWA bundle
npm run build
npm --prefix web run build

# 4. Run full verification suite
npm --prefix web run typecheck
npm test

# 5. Start the local server (defaults to http://127.0.0.1:4186 in local-dry-run mode)
npm start
```

For hot-reloading frontend development alongside the backend:

```bash
# Terminal 1
npm run dev

# Terminal 2
npm --prefix web run dev
```

## Docker Quickstart

Build and run with Docker Compose:

```bash
cp .env.example .env
docker compose up --build
```

Or build and run the multi-stage container directly:

```bash
docker build -t forever:local .
docker run --rm -p 4186:4186 -e FOREVER_MODE=local-dry-run -v "$(pwd)/data:/app/data" forever:local
```

The container runs as the unprivileged `node` user on Node 22 Alpine and monitors `/api/health`.

## Security & Production Checklist

Before exposing Forever publicly:

1. Set a strong, persistent `STEWARD_VAULT_SECRET` (or connect a hosted Steward instance via `STEWARD_API_URL` and `STEWARD_API_KEY`).
2. Configure `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` and point Stripe webhooks for `checkout.session.completed` and `invoice.paid` to `POST /api/billing/webhook/stripe`.
3. Terminate TLS (HTTPS) in front of the Node server (required for Service Workers, Passkeys, and Apple Pay).
4. Tune `FOREVER_WRITE_RPM` (default `90` requests/min per IP on `POST /api/*`) to match your traffic profile.
5. Configure `PRIVY_APP_ID`, `SOLANA_RPC_URL`, and `IQ_GATEWAY_URL` for your production environment.
6. Verify default security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: SAMEORIGIN`) at your reverse proxy layer.
7. Mount persistent storage at `/app/data` and never commit `.env`, `.env.local`, or `data/` runtime files.

## License

MIT License. See [LICENSE](./LICENSE).
