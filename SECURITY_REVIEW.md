# Aildata Security Review & Cloudflare Hardening Guide

## 1. Executive Summary & Architecture Overview
Aildata implements a defense-in-depth security architecture tailored for edge deployment on Cloudflare Workers, Cloudflare Pages, and D1 SQLite. Key security pillars include:
- **Fail-Closed Cryptographic Sessions:** HMAC-SHA256 signed session tokens with a **24-hour TTL**, strictly requiring a >= 32-character `JWT_SECRET` environment secret (zero hardcoded fallbacks; fails closed with HTTP `500`).
- **Live DB-Backed Session Revocation (`token_version`):** Every authenticated request performs a primary-key lookup in `users` (`status`, `role`, `token_version`), immediately invalidating tokens upon suspension, deletion, role change, password reset, or invite reset, and always enforcing the live database role.
- **Role-Based Access Control (RBAC):** Three privilege tiers (`viewer`, `analyst`, `admin`) with strict API route gating across `/api/records`, `/api/export`, `/api/analytics/*`, and `/api/admin/*`.
- **Hardened Password & Invite Flows:** PBKDF2-SHA256 password hashing (100,000 iterations) with per-user cryptographic salts, dummy-hash timing-oracle mitigation, constant-time hash comparison (`timingSafeEqual`), 8-character minimum password validation across all endpoints, SHA-256 hashed invite tokens in D1, and URL-fragment invite links (`/#invite=...`) stripped from browser history on load.
- **Brute-Force Protection:** Dedicated `failed_logins` table storing UTC ISO-8601 lockout timestamps (`locked_until`), automatic counter reset after lock expiry, and immutable `ACCOUNT_LOCKED` / `ACCOUNT_UNLOCKED` audit logs.
- **Strict CORS & Defensive HTTP Headers:** Scheme-validated HTTPS CORS matching (`https://aildata-web.pages.dev` and `https://*.aildata-web.pages.dev`), opt-in `ALLOW_LOCALHOST_CORS=true` for local dev only, defensive Worker headers, and Cloudflare Pages `public/_headers` (CSP, HSTS, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`).
- **SQL Injection & Resource Exhaustion Defense:** Parameterized D1 queries (`.bind(...)`), runtime allowlists for dynamic `ORDER BY` and lookup tables, bounded pagination (`parseBoundedInt`) preventing `LIMIT -1` bypasses, and ingestion payload caps (`50,000` rows / `100 MB`).
- **Immutable Audit Logging with Before/After Diffs:** Dedicated `audit_logs` table covering all auth, user lifecycle, admin security, ingestion, export, and record-edit events.

---

## 2. Component-by-Component Security Evaluation

### A. Authentication & Session Management
- **No Fallback Secret:** `worker/index.ts` has no hardcoded JWT secret. Requests fail closed with `500` if `env.JWT_SECRET` is unset or shorter than 32 characters. Local `wrangler dev` supplies `JWT_SECRET` and `ALLOW_LOCALHOST_CORS=true` via gitignored `.dev.vars` (template in `.dev.vars.example`).
- **Password Hashing & Timing Resistance:** Uses Web Crypto `PBKDF2` (100,000 iterations, SHA-256) with unique 16-byte random salts (`migrations/0005_security_hardening.sql`), runs a dummy PBKDF2 derivation when an email does not exist to prevent timing-based account enumeration, and compares digests using constant-time byte comparison (`crypto.subtle.timingSafeEqual` with XOR fallback). All account creation/password endpoints (`/api/auth/register`, `/api/auth/activate`, `/api/admin/users/:id/password`) enforce `typeof password === 'string' && password.length >= 8`.
- **DB-Verified 24-Hour Sessions:** `verifySignedToken()` requires a valid HMAC-SHA256 signature, strict finite numeric `exp > Date.now()`, and integer `tv >= 1`. `getAuthenticatedUser()` validates `(id, status === 'active', token_version === payload.tv)` against D1 (`migrations/0010_security_hardening_sessions.sql`) and binds the **live database `role`** rather than trusting the token's cached role. `token_version` increments automatically on role change, status change, invite reset, password reset, and account activation.
- **Hashed Invite Tokens & Fragment Links:** Invite tokens are stored in `users.invite_token` as `SHA-256(inviteToken)` hex digests; the raw token is returned once to the inviting administrator and shared via URL fragment (`/#invite=...`) so tokens are never sent in HTTP requests or logged in server access logs. `AuthView.tsx` clears the invite token from `window.history.replaceState` immediately after reading it.
- **Brute-Force Protection:** `failed_logins` stores UTC ISO-8601 `locked_until` strings (with backward-compatible UTC parsing for legacy SQLite `datetime()` rows), resets `attempt_count` cleanly once a lock window expires, and records `ACCOUNT_LOCKED` on lockout threshold (`attempts >= 5`).

### B. Authorization, Pagination Bounds & Administrative Guards
- **RBAC Enforcement:**
  - `viewer`: Read-only access to `/api/detainees`, `/api/detainees/:id`, `/api/stats`, `/api/records/categories`.
  - `analyst` / `admin`: Access to raw staging (`GET /api/records`), bulk export (`POST /api/export`), ingestion (`POST /api/records/batch`, `/analyze`, `/commit`), in-place edits (`PATCH /api/detainees/:id`), and the **Advanced Analytics** tab (`/api/analytics/*`).
  - `admin`: Exclusive access to `/api/admin/*`, `/api/auth/invite`, scoped deletion (`DELETE /api/records*`), and `POST /api/maintenance/purge`.
- **Bounded Pagination & Payload Caps:** Shared `parseBoundedInt()` clamps `limit` and `offset` across `/api/detainees` (`1..1000`), `/api/admin/audit-logs` (`1..500`), and `/api/records` (`1..500`), preventing SQLite `LIMIT -1` full-table dumps and `NaN` bindings. Batch/curated ingestion routes enforce a `50,000`-row and `100 MB` per-request cap (`413 Payload Too Large`).
- **Critical Administrative Safeguards:**
  - Prevents an administrator from self-suspending or self-deleting.
  - Prevents demoting, suspending, or deleting the **last remaining active administrator**.

### C. Data Access, Relational Ownership & Frontend Hardening
- **Parameterized Queries & Allowlisted Identifiers:** All SQL statements use D1 `.bind(...)`, `Object.prototype.hasOwnProperty` validation for dynamic `ORDER BY` sort keys, runtime table allowlists in `worker/src/lookupResolver.ts`, and dimension allowlists (`ALLOWED_DIMENSIONS`) in `worker/src/analytics.ts`.
- **Relational Ownership Enforcement:**
  - `PATCH /api/detainees/:id` verifies that any caller-supplied `detention_id` belongs to `detaineeId`, scopes `legal_proceedings` / `habeas` updates strictly to `targetDetentionId`, and coalesces multi-field legal updates into a single `INSERT`/`UPDATE` to prevent duplicate or cross-stay writes.
  - `commitCuratedIngestion` (`worker/src/deduplicator.ts`) pre-validates `(targetDetentionId, targetDetaineeId)` ownership in D1 before any lookup/habeas/record mutations and enforces `WHERE id = ? AND detainee_id = ?` on `UPDATE detentions`.
  - `POST /api/records/commit` re-normalizes `cleanRows` and `curatedDecisions` server-side before writing to D1.
- **Data Isolation & 1-Year Retention Purge:** `worker/src/retention.ts` enforces strict ISO date validation (`GLOB`) before purging expired detentions and prunes orphaned `habeas` legal notes alongside expired records.
- **Client Supply Chain & Asset Security:**
  - Replaced vulnerable npm `xlsx@0.18.5` (Prototype Pollution `GHSA-4r6h-8v6p-xvw6` and ReDoS `GHSA-5pgg-2g8v-p4x9`) with SheetJS `0.20.3` and applied non-breaking `npm audit fix` patches eliminating all Critical and High vulnerabilities (`cross-spawn`, `ws`, `terser`, `node-forge`, `glob`). Remaining 6 moderate transitive dev/UI advisories (`css-what`/`css-select` via `react-native-svg` and `minimatch` via `@expo/fingerprint`/`expo`) require upstream Expo SDK / `react-native-svg` releases.
  - `src/components/WorldHeatMap.tsx` bundles Leaflet CSS and Natural Earth 110m GeoJSON locally with zero external CDN requests.
  - `public/_headers` (deployed to `dist/_headers`) enforces CSP, HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Permissions-Policy` on Cloudflare Pages.
  - Local SQLite files (`*.db`, `*.sqlite*`) and `.dev.vars` are gitignored; `aildata.db` has been untracked from git.

---

## 3. Audit Logging Subsystem & Before/After Diffs
To ensure accountability, compliance, and non-repudiation, an immutable audit logging system is integrated:
- **Database Schema:** `audit_logs` table (`migrations/0007_audit_logs.sql`) tracking `actor_id`, `actor_email`, `action`, `target_id`, `metadata`, `ip_address`, and `created_at`.
- **Before/After Diff Tracking:** Captures exact field-level state transitions (`field`, `before`, `after`) for detainee profiles, detention stays, charges, correspondence, legal proceedings, and administrator role/status modifications.
- **Tracked Events:**
  - Auth: `LOGIN_SUCCESS`, `LOGIN_FAILED`, `ACCOUNT_LOCKED`, `ACCOUNT_UNLOCKED`
  - User Lifecycle / RBAC: `USER_REGISTERED`, `USER_INVITED`, `USER_ACTIVATED`, `ROLE_CHANGED`, `STATUS_CHANGED`, `INVITE_RESET`, `PASSWORD_RESET`, `USER_DELETED`
  - Record Edits: `DETAINEE_UPDATED`, `DETAINED_RECORD_EDITED`, `CHARGE_MODIFIED`, `LEGAL_PROCEEDING_MODIFIED`, `CORRESPONDENCE_MODIFIED`
  - Analytics & Sensitive Reads: `SENSITIVE_RECORD_ACCESSED`, `ANALYTICS_DRILLDOWN_ACCESSED`
  - System & Maintenance: `INGESTION_ANALYZED`, `CURATED_INGESTION_COMMITTED`, `BATCH_INGESTION`, `DATA_EXPORTED`, `DATABASE_CLEARED`, `DATABASE_STAGING_PURGED`, `DATABASE_RELATIONAL_CLEARED`, `CATEGORY_DELETED`, `CATEGORY_STAGING_DELETED`, `CATEGORY_RELATIONAL_DELETED`, `RETENTION_PURGE`
- **Admin Access:** `GET /api/admin/audit-logs` protected by strict `admin` RBAC checks with bounded pagination (`1..500`) and action filtering.

---

## 4. Cloudflare Production Deployment Checklist

### 1. Required Worker Secret (`JWT_SECRET`) & D1 Migration
- Provision a >= 32-character random secret in Cloudflare before deploying:
  ```bash
  openssl rand -hex 32 | npx wrangler secret put JWT_SECRET
  ```
- Apply migration `0010_security_hardening_sessions.sql` to remote D1 before deploying the updated Worker:
  ```bash
  npx wrangler d1 execute aildata-db --remote --file=migrations/0010_security_hardening_sessions.sql
  ```
- **Do NOT set `ALLOW_LOCALHOST_CORS`** in production `wrangler.toml` or Cloudflare Dashboard variables; keep it exclusively in local gitignored `.dev.vars`.

### 2. Cloudflare WAF Rate Limiting & Edge Settings
- **SSL/TLS:** Set encryption mode to **Full (strict)** and enable **HSTS**.
- **WAF Rate Limiting:** Configure IP-based Cloudflare WAF Rate Limiting rules on `/api/auth/login`, `/api/auth/invite/*`, and `/api/auth/activate` to prevent distributed account-lockout DoS and token guessing.
- **Edge Caching:** Authenticated `/api/*` routes return `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate` and `Vary: Origin`.

### 3. Longer-Term Session Cookie Roadmap
- Web sessions currently use 24-hour DB-validated HMAC bearer tokens in `localStorage` to support cross-origin `pages.dev` -> `workers.dev` and React Native clients. Once a custom shared domain (e.g. `app.aildata.org` + `api.aildata.org`) is configured, migrate web sessions to **`HttpOnly; Secure; SameSite=Strict`** cookies so JavaScript cannot access session credentials.
