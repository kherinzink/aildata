# Aildata Framework - Deployment Playbook

This guide provides step-by-step instructions for deploying the **Aildata** framework to Cloudflare, including the **Cloudflare D1 Database**, **Cloudflare Worker API Gateway**, **Worker Secrets**, and **Cloudflare Pages Web App Frontend**.

---

## Part 1: Cloudflare D1 Database & Worker Backend Deployment

### Step 1: Confirm your D1 Database ID in `wrangler.toml`
Ensure `wrangler.toml` in the project root has the correct database binding and cron trigger:

```toml
name = "aildata"
main = "worker/index.ts"
compatibility_date = "2026-11-07"
compatibility_flags = ["nodejs_compat"]

[[d1_databases]]
binding = "DB"
database_name = "aildata-db"
database_id = "your-actual-database-id-uuid"

[triggers]
crons = ["0 3 * * *"]
```

### Step 2: Provision Better Auth Secrets (Required — Fail-Closed)
The Worker refuses API requests (`500`) if neither `BETTER_AUTH_SECRET` nor `JWT_SECRET` is >= 32 characters. Configure Better Auth secrets before deploying:
```bash
openssl rand -hex 32 | npx wrangler secret put BETTER_AUTH_SECRET
printf '%s' 'https://aildata-web.pages.dev' | npx wrangler secret put BETTER_AUTH_URL
```
*(Optional — Sign in with Google)* Create a Google OAuth 2.0 Web Client with authorized redirect URI `https://aildata-web.pages.dev/api/auth/callback/google`, then upload:
```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
```
> **Do NOT set `ALLOW_LOCALHOST_CORS`** in production. Keep `ALLOW_LOCALHOST_CORS=true` strictly inside your local gitignored `.dev.vars` (see `.dev.vars.example`).

### Step 3: Initialize or Migrate the Remote D1 Database
- **Fresh D1 database:** Execute the consolidated schema:
  ```bash
  npx wrangler d1 execute aildata-db --remote --file=./src/database/d1_schema.sql
  ```
- **Existing D1 database:** Apply pending incremental migrations from `migrations/` in order (`0012_audit_log_immutability.sql`, `0013_better_auth.sql`):
  ```bash
  npx wrangler d1 execute aildata-db --remote --file=./migrations/0012_audit_log_immutability.sql
  npx wrangler d1 execute aildata-db --remote --file=./migrations/0013_better_auth.sql
  ```
  *(After verifying login in production, optionally apply `migrations/0014_cleanup_legacy_auth.sql` to drop legacy `users` and `failed_logins` tables.)*

### Step 4: Deploy the Worker API Live
Publish the serverless API gateway and daily cron trigger to Cloudflare Workers:
```bash
npx wrangler deploy
```
*Note your live Worker URL (e.g., `https://aildata.<your-subdomain>.workers.dev`).*

---

## Part 2: Web App Frontend Deployment (Cloudflare Pages + `/api/*` Service Binding)

### Pages Service Binding (`API_WORKER` → `aildata`) — Managed as Code
The `API_WORKER` Service Binding is declared in code by `./scripts/deploy_pages.sh`, which stages `dist/` + `functions/` with a Pages `wrangler.toml` (`[[services]] binding = "API_WORKER", service = "aildata"`) and deploys to the project's production branch (`feature/cloudflare-d1-migration`; override with `PAGES_BRANCH`). **Always deploy Pages through this script** — a plain `wrangler pages deploy` omits the binding and `/api/*` will return `503 API proxy misconfigured`. Once deployed this way, the Cloudflare Dashboard shows the binding read-only (rendered under `unsafe.bindings`); change it by editing the script, not the dashboard.

`functions/api/[[path]].ts` automatically proxies all same-origin `/api/*` requests from `https://aildata-web.pages.dev` to the `aildata` Worker so Better Auth's `HttpOnly` cookies remain first-party with zero custom domain cost.

### One-Command Production Deploy
The repository includes `./scripts/deploy_prod.sh`, which runs TypeScript checks (`npx tsc --noEmit`), exports `dist/` with `public/_headers` copied to `dist/_headers`, deploys the Worker, and deploys Cloudflare Pages (including `functions/api/[[path]].ts`):
```bash
./scripts/deploy_prod.sh
```

### Manual Steps
1. **Build the Static Web Bundle** (leave `EXPO_PUBLIC_API_BASE_URL` unset so production web uses same-origin `/api/*`):
   ```bash
   npm run build:web
   cp public/_headers dist/_headers
   ```
   *(Copies `public/_headers` so Cloudflare Pages serves CSP, HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Permissions-Policy`.)*
2. **Deploy to Cloudflare Pages (with the `API_WORKER` binding):**
   ```bash
   ./scripts/deploy_pages.sh
   ```

---

## Part 3: Local Offline Development

1. Copy `.dev.vars.example` to `.dev.vars` (gitignored) and generate a local secret:
   ```bash
   cp .dev.vars.example .dev.vars
   ```
   Set a `>= 32`-character `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL=http://localhost:8787`, and `ALLOW_LOCALHOST_CORS=true` inside `.dev.vars`.
2. Initialize local D1 emulation:
   ```bash
   npx wrangler d1 execute aildata-db --local --file=./src/database/d1_schema.sql
   ```
3. Run the local Worker (`http://localhost:8787`) and Expo Web (`http://localhost:8081`):
   ```bash
   npx wrangler dev worker/index.ts --local
   EXPO_PUBLIC_API_BASE_URL="http://localhost:8787" npm run web
   ```
   *(Or place `EXPO_PUBLIC_API_BASE_URL=http://localhost:8787` inside a gitignored `.env.development.local` file.)*

---

## Part 4: Initial Administrator Onboarding & Security Model

### Out-of-Band Initial Administrator Bootstrap (CLI)
Public first-use web registration is permanently disabled so an empty database can never be claimed over HTTP. On a brand-new environment, bootstrap the initial administrator via your authenticated `wrangler` CLI:
```bash
node scripts/bootstrap_admin.mjs admin@example.org --remote
```
1. The script creates the root `admin` user in D1 with a 24-hour hashed invite token, logs `ADMIN_BOOTSTRAPPED` in `audit_logs`, and prints a one-time activation link (`https://aildata-web.pages.dev/#invite=inv_...`).
2. Open that link in your browser to choose a strong password (`>= 8` characters) — or pass `--with-password` to set a password via a hidden interactive terminal prompt.
3. Once signed in, enroll **TOTP 2FA** and/or a **Passkey** from the header badge (`🔐 email • ADMIN`).

### Permanent Self-Registration Lockout, Fragment Invites, 2FA & Passkeys
- Public self-registration (email/password or uninvited Google OAuth accounts) is unconditionally blocked at all times — even on an empty database.
- **No Admin-Managed Passwords:** From the **🛡️ Admin** tab, enter a colleague's email and role (`viewer`, `analyst`, `admin`) to generate a 7-day activation link using a URL fragment (e.g. `https://aildata-web.pages.dev/#invite=inv_...`) so tokens are never sent in HTTP requests or logged in server access logs. Only the `SHA-256` hash of the invite token is stored in D1.
- Invited colleagues can either open the link to set their own password (`>= 8` characters), or immediately click **Sign in with Google** (if Google OAuth is configured) using their invited email address.
- **Account Security Self-Service:** Signed-in users tap their header badge (`🔐 email • ROLE`) to enable **Authenticator App 2FA (TOTP)** with backup codes, register **Passkeys (Face ID / Touch ID / YubiKey)**, and revoke other active sessions.

### Recommended Cloudflare Dashboard Settings
- **SSL/TLS:** Set encryption mode to **Full (strict)** and enable **HSTS**.
- **WAF Rate Limiting:** Configure IP-based rate-limiting rules on `/api/auth/login`, `/api/auth/invite/*`, and `/api/auth/activate`.

---

## Part 5: Automated 1-Year Retention Policy

- **Daily Snapshot:** A Cloudflare Worker Cron Trigger executes daily at 03:00 UTC (`crons = ["0 3 * * *"]`), saving a longitudinal metrics snapshot into `aggregate_rollups`.
- **1-Year Purge Window:** Departed detention records older than 365 days are automatically purged, cascading to associated `charges`, `legal_proceedings`, orphaned `habeas` notes, `correspondence`, and orphaned `detainees`.
- **On-Demand Maintenance:** An administrator can also trigger the sweep manually from the **🛡️ Admin** tab (`POST /api/maintenance/purge`).
