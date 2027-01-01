# Forever

**Live app:** [https://keepforever.app](https://keepforever.app)

Forever is a responsive web app, installable PWA, and Capacitor iOS/Android app for permanent posts, end-to-end encrypted direct messages, and personal media archiving powered by Solana and IQ Code-In (`@iqlabs-official/solana-sdk`). Users pay with Apple Pay or card through Stripe with zero wallets, seed phrases, or SOL top-ups required.

## Highlights

- **Responsive Desktop & Mobile UI**: Adapts cleanly from a full-width multi-column desktop workspace (left navigation rail, centered feed/profile/vault column, split-pane encrypted chat, centered native `<dialog>` modals) to a full-bleed native mobile app on iOS, Android, and mobile browsers.
- **Permanent Feed & Media**: Reads live on-chain IQ Global Feed, SolTube, and BlockChan media across redundant gateways (`gateway.solanainternet.com` and `gateway.iqlabs.dev`) with automatic failover, alongside posts published by Forever members. Zero seeded personas or fake content.
- **Encrypted Direct Messages**: SolChat-compatible peer-to-peer end-to-end encryption (X25519 + AES-256-GCM on device). The server stores ciphertext envelopes only and rejects plaintext payloads.
- **Personal Media Vault**: Archive permanent notes, photos, and files up to 5 MB with SHA-256 content verification and official IQ Code-In inscriptions (`writer.codeIn`).
- **Simple Flat Pricing**:
  - **Forever Membership**: `$4.99/mo` via Stripe Checkout (Apple Pay, Link, and Card) for 100 permanent saves/mo, 5 MB permanent vault storage, and unlimited encrypted chats, plus optional one-time **Extra Credits** (`$5`, `$10`, `$25`) that never expire.
  - **Creator Subscriptions & Tips**: Flat `$4.99/mo` subscriber-only posts with server-enforced redaction and direct profile tips (`$2`, `$5`, `$10`, `$25`), with 90% going to the creator.
- **Privy Auth & Steward Policy Vault**: Sign in with Google, Email, or Passkey via Privy (ES256 JWKS verification + embedded Solana wallets), or run self-hosted Local Steward Vault mode when `PRIVY_APP_ID` is unset. Every on-chain write passes through the AES-256-GCM sealed Steward policy engine before Solana submission, allowlisting only the IQ Code-In program (`9KLLchQVJpGkw4jPuUmnvqESdR7mtNCYr3qS4iQLabs`).
- **Safety & Moderation**: Terms & Community Guidelines consent, post and user reporting (`POST /api/reports`), instant blocking across feed/comments/profiles/chat (`403` on blocked DMs), and app-level admin moderation (`POST /api/admin/hide-post`).

## Architecture

| Layer | Technology |
| --- | --- |
| Web & Mobile Client | React 19, TypeScript, Tailwind CSS v4, Vite, Capacitor 8 (`web/`) |
| API & Relayer | Node.js 22, TypeScript, `@iqlabs-official/solana-sdk`, `@solana/web3.js` (`server/`) |
| Auth | Privy (`@privy-io/react-auth` + native Node `ES256` JWKS verification) or Local Steward Vault |
| Billing | Stripe Checkout (Apple Pay, Link, Card), Billing Portal, HMAC-verified webhooks |
| Persistence | Atomic `0600` JSON stores under `data/` (`/app/data` in Docker) |

## Quickstart (Local Development)

Requires Node.js 22+.

```bash
# 1. Install dependencies
npm install
npm --prefix web install

# 2. Configure local env (FOREVER_DRY_RUN=true runs locally with 0 SOL spent)
cp .env.example .env.local

# 3. Build, typecheck, and test
npm run build
npm --prefix web run build
npm run typecheck
npm --prefix web run typecheck
npm test

# 4. Run locally on http://127.0.0.1:4186
npm start
```

## Production Deployment

### Docker Compose / Linux VPS

```bash
cp .env.example .env
# Configure STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, PRIVY_APP_ID,
# SOLANA_RPC_URL, FOREVER_SPONSOR_SECRET_KEY, STEWARD_VAULT_SECRET,
# FOREVER_ADMIN_TOKEN, and FOREVER_DRY_RUN=false
docker compose up -d --build
```

Put HTTPS TLS termination (Traefik, Caddy, or Nginx) in front of `127.0.0.1:4186`, mount persistent storage at `/app/data`, place your Stripe Apple Pay verification file at `/app/data/apple-developer-merchantid-domain-association` (served automatically at `/.well-known/apple-developer-merchantid-domain-association`), and point Stripe webhooks (`checkout.session.completed`, `invoice.paid`) to `POST /api/webhooks/stripe`.

Verify live status at `GET /api/health`.

### Native iOS & Android (Capacitor)

```bash
VITE_API_BASE_URL=https://keepforever.app npm run mobile:sync
```

See [MOBILE_RELEASE.md](./MOBILE_RELEASE.md) for Xcode TestFlight/App Store, Google Play `.aab`, and Solana Mobile `.apk` build instructions.

### Static Read-Only Mode (GitHub Pages / IQ Git Pages)

Forever can also build as a zero-backend static bundle reading live IQ gateways directly:

```bash
npm run build:pages
```

## Key Environment Variables

See [.env.example](./.env.example) for the complete reference:

- `PRIVY_APP_ID`, `PRIVY_APP_SECRET`: Enables Privy authentication and disables passwordless handle login in production.
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`: Enables live Stripe Checkout (Apple Pay + Card), Customer Billing Portal, and webhook crediting. Keep `FOREVER_ALLOW_LOCAL_TEST_BILLING=false` in production.
- `SOLANA_RPC_URL`, `FOREVER_SPONSOR_SECRET_KEY`, `FOREVER_DRY_RUN=false`: Enables sponsored mainnet IQ Code-In writes (`0 SOL` required in user wallets).
- `STEWARD_VAULT_SECRET`, `FOREVER_ADMIN_TOKEN`: Seals local Steward vaults and protects moderation endpoints.
- `IQ_GATEWAY_URLS`: Redundant IQ gateway pool (defaults to `https://gateway.solanainternet.com,https://gateway.iqlabs.dev`).

## License

MIT License. See [LICENSE](./LICENSE).
