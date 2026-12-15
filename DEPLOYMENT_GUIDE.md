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

[[d1_databases]]
binding = "DB"
database_name = "aildata-db"
database_id = "your-actual-database-id-uuid"

[triggers]
crons = ["0 3 * * *"]
```

### Step 2: Provision `JWT_SECRET` (Required — Fail-Closed)
The Worker refuses API requests (`500`) if `JWT_SECRET` is unset or shorter than 32 characters. Generate and upload a strong random secret before deploying:
```bash
openssl rand -hex 32 | npx wrangler secret put JWT_SECRET
```
> **Do NOT set `ALLOW_LOCALHOST_CORS`** in production. Keep `ALLOW_LOCALHOST_CORS=true` strictly inside your local gitignored `.dev.vars` (see `.dev.vars.example`).

### Step 3: Initialize or Migrate the Remote D1 Database
- **Fresh D1 database:** Execute the consolidated schema:
  ```bash
  npx wrangler d1 execute aildata-db --remote --file=./src/database/d1_schema.sql
  ```
- **Existing D1 database:** Apply pending incremental migrations from `migrations/` in order (e.g. `0009_analytics_indexes.sql`, `0010_security_hardening_sessions.sql`, `0011_correspondence_loc_note.sql`):
  ```bash
  npx wrangler d1 execute aildata-db --remote --file=./migrations/<migration_file>.sql
  ```

### Step 4: Deploy the Worker API Live
Publish the serverless API gateway and daily cron trigger to Cloudflare Workers:
```bash
npx wrangler deploy
```
*Note your live Worker URL (e.g., `https://aildata.<your-subdomain>.workers.dev`).*

---

## Part 2: Web App Frontend Deployment (Cloudflare Pages)

### One-Command Production Deploy
The repository includes `./scripts/deploy_prod.sh`, which runs TypeScript checks (`npx tsc --noEmit`), exports `dist/` with `public/_headers` copied to `dist/_headers`, deploys the Worker, and deploys Cloudflare Pages:
```bash
./scripts/deploy_prod.sh
```

### Manual Steps
1. **Build the Static Web Bundle:**
   ```bash
   EXPO_PUBLIC_API_BASE_URL="https://aildata.khanis.workers.dev" npm run build:web
   cp public/_headers dist/_headers
   ```
   *(Copies `public/_headers` so Cloudflare Pages serves CSP, HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Permissions-Policy`.)*
2. **Deploy to Cloudflare Pages:**
   ```bash
   npx wrangler pages deploy dist --project-name=aildata-web
   ```

---

## Part 3: Local Offline Development

1. Copy `.dev.vars.example` to `.dev.vars` (gitignored) and generate a local secret:
   ```bash
   cp .dev.vars.example .dev.vars
   ```
   Set a `>= 32`-character `JWT_SECRET` and `ALLOW_LOCALHOST_CORS=true` inside `.dev.vars`.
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

### First-Time Web Setup
1. Open your live Cloudflare Pages web application in a browser.
2. When `users` has 0 accounts, the Web UI displays **"First-Time Setup: Create Initial Administrator Account"**.
3. Enter your administrator email and a strong password (`>= 8` characters), then click **Create Administrator Account**.
4. The backend provisions root `admin` permissions, issues a 24-hour DB-validated HMAC session token, and logs you in immediately.

### Permanent Self-Registration Lockout & Fragment Team Invites
- Once the first administrator exists, `/api/auth/setup-status` returns `needsSetup: false` and public self-registration is permanently disabled.
- **No Admin-Managed Passwords:** From the **🛡️ Admin** tab, enter a colleague's email and role (`viewer`, `analyst`, `admin`) to generate a 7-day activation link using a URL fragment (e.g. `https://aildata-web.pages.dev/#invite=inv_...`) so tokens are never sent in HTTP requests or logged in server access logs. Only the `SHA-256` hash of the invite token is stored in D1.
- When the colleague opens the link, `AuthView` strips the token from browser history and prompts them to set their own password (`>= 8` characters).

### Recommended Cloudflare Dashboard Settings
- **SSL/TLS:** Set encryption mode to **Full (strict)** and enable **HSTS**.
- **WAF Rate Limiting:** Configure IP-based rate-limiting rules on `/api/auth/login`, `/api/auth/invite/*`, and `/api/auth/activate`.

---

## Part 5: Automated 1-Year Retention Policy

- **Daily Snapshot:** A Cloudflare Worker Cron Trigger executes daily at 03:00 UTC (`crons = ["0 3 * * *"]`), saving a longitudinal metrics snapshot into `aggregate_rollups`.
- **1-Year Purge Window:** Departed detention records older than 365 days are automatically purged, cascading to associated `charges`, `legal_proceedings`, orphaned `habeas` notes, `correspondence`, and orphaned `detainees`.
- **On-Demand Maintenance:** An administrator can also trigger the sweep manually from the **🛡️ Admin** tab (`POST /api/maintenance/purge`).
