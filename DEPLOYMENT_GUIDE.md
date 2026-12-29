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

workers_dev = false
preview_urls = false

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
- **Fresh D1 database:** Execute the consolidated schema (includes all tables, indexes, triggers, and Better Auth schema through `0030`):
  ```bash
  npx wrangler d1 execute aildata-db --remote --file=./src/database/d1_schema.sql
  ```
- **Existing D1 database:** Check applied migrations (`npx wrangler d1 execute aildata-db --remote --command="SELECT migration_name FROM schema_migrations ORDER BY migration_name;"`) and run any pending files in `migrations/` (`0002_indexes_and_lifecycle.sql` through `0030_monthly_rollups.sql`) in numeric order *(note: for zero-downtime deployment, run `0023_add_detentions_jacket_number.sql` before `wrangler deploy`, then `0024_drop_detainees_jacket_number.sql` after)*:
  ```bash
  npx wrangler d1 execute aildata-db --remote --file=./migrations/<next_migration>.sql
  ```

### Step 4: Deploy the Worker API Live
Publish the serverless API gateway and daily cron trigger to Cloudflare Workers:
```bash
npx wrangler deploy
```
*(With `workers_dev = false` and `preview_urls = false`, the Worker is intentionally unreachable on `*.workers.dev` and serves traffic exclusively through the Cloudflare Pages `API_WORKER` Service Binding.)*

---

## Part 2: Web App Frontend Deployment (Cloudflare Pages + `/api/*` Service Binding)

### Pages Service Binding (`API_WORKER` → `aildata`) — Managed as Code
The `API_WORKER` Service Binding is declared in code by `./scripts/deploy_pages.sh`, which stages `dist/` + `functions/` with a Pages `wrangler.toml` (`[[services]] binding = "API_WORKER", service = "aildata"`) and deploys to the project's production branch (`main`; override with `PAGES_BRANCH` — ensure `aildata-web`'s **Production branch** in the Cloudflare Pages dashboard is also set to `main`). **Always deploy Pages through this script** — a plain `wrangler pages deploy` omits the binding and `/api/*` will return `503 API proxy misconfigured`. Once deployed this way, the Cloudflare Dashboard shows the binding read-only (rendered under `unsafe.bindings`); change it by editing the script, not the dashboard.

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
   *(Or place `EXPO_PUBLIC_API_BASE_URL=http://localhost:8787` inside a gitignored `.env.development.local` file. Always access the web app via `http://localhost:8081` rather than `127.0.0.1` or a LAN IP when testing WebAuthn Passkeys so the browser origin matches `rpID: "localhost"`.)*

---

## Part 4: Initial Administrator Onboarding & Security Model

### Out-of-Band Initial Administrator Bootstrap (CLI)
Public first-use web registration is permanently disabled so an empty database can never be claimed over HTTP. On a brand-new environment, bootstrap the initial administrator via your authenticated `wrangler` CLI:
```bash
node scripts/bootstrap_admin.mjs admin@example.org --remote
```
1. The script creates the root `admin` user in D1 with a 24-hour hashed invite token, logs `ADMIN_BOOTSTRAPPED` in `audit_logs`, and prints a one-time activation link (`https://aildata-web.pages.dev/#invite=inv_...`).
2. Open that link in your browser to choose a strong password (`>= 8` characters) — or pass `--with-password` to set a password via a hidden interactive terminal prompt.
3. On first sign-in, Aildata's **Mandatory MFA Gate** prompts you to enroll either a 1-click **Passkey** or **Authenticator App 2FA (TOTP)** (scannable offline QR code) before unlocking the workspace.

### Permanent Self-Registration Lockout, Mandatory MFA, Step-Up Re-Auth & Fragment Invites
- Public self-registration (email/password or uninvited Google OAuth accounts) is unconditionally blocked at all times — even on an empty database.
- **Mandatory MFA on All Roles:** Every `penpal`, `viewer`, `penpal_coordinator`, `analyst`, and `admin` must enroll either a Passkey or TOTP 2FA before any data or admin endpoint unlocks (`403 MFA_ENROLLMENT_REQUIRED`).
- **10-Minute Step-Up Re-Authentication:** High-risk admin actions (DB reset, import batch/category delete, creating/inviting/promoting/demoting/suspending an `admin`, terminating an `admin` session, user deletion, and password/credential resets) require a session authenticated within the last 10 minutes (in-session Passkey confirmation, `POST /api/auth/step-up` password confirmation for TOTP+password accounts, or fresh re-sign-in).
- **No Admin-Managed Passwords:** From the **🛡️ Admin** tab, enter a colleague's email and role (`penpal`, `viewer`, `penpal_coordinator`, `analyst`, `admin`) to generate a 7-day activation link using a URL fragment (e.g. `https://aildata-web.pages.dev/#invite=inv_...`) so tokens are never sent in HTTP requests or logged in server access logs. Only the `SHA-256` hash of the invite token is stored in D1.
- Invited colleagues can either open the link to set their own friendly display name and password (`>= 8` characters), or immediately click **Sign in with Google** (if Google OAuth is configured) using their invited email address.
- **Account Security Self-Service:** Signed-in users tap their header badge (`👤 display name • ROLE`) to update their friendly display name and manage **Passkeys (Face ID / Touch ID / Windows Hello / YubiKey)**, **Authenticator App 2FA (TOTP QR + backup codes)**, and active sessions.

### Recommended Cloudflare Dashboard Settings (Custom Domain)
- **SSL/TLS:** Set encryption mode to **Full (strict)** and enable **Always Use HTTPS** + **HSTS**.
- **WAF Rate Limiting:** With a custom domain on Cloudflare DNS, add a free Cloudflare WAF rate-limiting rule on `/api/auth/*` on top of Better Auth's D1 rate limiter.

---

## Part 5: Automated 3-Year Retention Policy

- **Daily & Monthly Zero-PII Rollups:** A Cloudflare Worker Cron Trigger executes daily at 03:00 UTC (`crons = ["0 3 * * *"]`), updating active-custody daily snapshots in `aggregate_rollups` (including historical `home_max_capacity`) and monthly longitudinal summaries in `monthly_rollups` (`migrations/0030_monthly_rollups.sql` — bookings, departures, exit outcomes, LOS/post-decision wait medians, 4-year age groups, demographics, penpal coverage, capacity ceiling, and aggregate support totals) with `< 5` small-cell suppression.
- **3-Year Cascading Purge Window:** Completed detention records where the person left the facility more than 3 years ago are automatically purged, cascading to associated `charges`, `legal_proceedings`, orphaned `habeas` notes, `penpal_support_reports`, `penpal_change_reports`, `correspondence_notes`, `correspondence`, orphaned `detainees`, and `dynamic_records` older than 3 years.
- **Archive Health & Reset Protection:** Permanent rollups are preserved by default during database resets (`DELETE /api/records`) unless `&includeRollups=true` is explicitly requested, and administrators can inspect rollup archive health (`GET /api/admin/rollups/status`) or trigger the sweep manually from the **🛡️ Admin** tab (`POST /api/maintenance/purge`).
