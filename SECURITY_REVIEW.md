# Aildata Security Review & Cloudflare Hardening Guide

## 1. Executive Summary & Architecture Overview
Aildata implements a defense-in-depth security architecture tailored for edge deployment on Cloudflare Workers, Cloudflare Pages, and D1 SQLite. Key security pillars include:
- **Better Auth + First-Party `HttpOnly` Cookie Sessions:** Powered by **Better Auth** (`better-auth`, `@better-auth/passkey`, `drizzle-orm` on Cloudflare D1) routed through a same-origin Cloudflare Pages Function `/api/*` Service Binding proxy (`functions/api/[[path]].ts` → `API_WORKER`). Eliminates `localStorage` bearer tokens in favor of `HttpOnly; Secure; SameSite=Lax` cookies with a **24-hour TTL**, strictly requiring a >= 32-character `BETTER_AUTH_SECRET` (or `JWT_SECRET` fallback during cutover; fails closed with HTTP `500`).
- **Mandatory MFA (TOTP + Passkeys) on All Roles & Optional Google SSO:** Every account (`penpal`, `viewer`, `penpal_coordinator`, `analyst`, and `admin`) must enroll either authenticator-app TOTP 2FA (with recovery codes) or a phishing-resistant WebAuthn Passkey before accessing any protected API route (`403 MFA_ENROLLMENT_REQUIRED`) or workspace UI. Optional Google OAuth (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`) enforces closed-registration (`disableSignUp: true`, `disableImplicitSignUp: true`, unconditional `databaseHooks.user.create.before`).
- **Step-Up Re-Authentication (10-Minute Freshness Window):** High-risk admin actions (database reset, category deletion, creating/inviting/suspending an `admin`, admin role promotion/demotion, user deletion, direct password reset, and invite/credential reset) require session freshness within 10 minutes (`session.createdAt` or `session.stepUpVerifiedAt`, added in `migrations/0017_session_step_up.sql`). Regular non-admin invites remain unaffected. Admins can re-verify in place via rate-limited `POST /api/auth/step-up` (5 attempts / 15 min) or re-sign in with Passkey/Google.
- **Live DB-Backed Session Revocation:** Every authenticated request validates the Better Auth session cookie against D1 `session` and `user` tables (`status === 'active'`), always enforcing the live database `role` and immediately deleting all D1 `session` rows upon suspension, deletion, role change, password reset, or invite reset. Suspending or deleting a user also automatically deactivates any active linked penpal assignments (`CORRESPONDENCE_AUTO_ENDED`).
- **Role-Based Access Control (RBAC):** Five server-enforced roles (`penpal`, `viewer`, `penpal_coordinator`, `analyst`, `admin`) with strict API route gating, server-side row scoping for `penpal` matches, correspondence-only field enforcement for `penpal_coordinator`, and full admin/analytics isolation.
- **Hardened Password & Invite Flows:** Web Crypto PBKDF2-SHA256 password hashing (100,000 iterations, `pbkdf2_v1:<salt>:<hex>`) with per-user cryptographic salts and constant-time digest comparison (`timingSafeEqual`), 8-character minimum password validation across all endpoints, SHA-256 hashed invite tokens in D1, and URL-fragment invite links (`/#invite=...`) stripped from browser history on load.
- **Distributed D1 Rate Limiting:** Better Auth D1-backed `rateLimit` storage enforces cross-edge rate limits on sign-in, 2FA verification, and auth endpoints across Worker isolates.
- **Strict Origin/CSRF Enforcement & Defensive HTTP Headers:** Exact-origin HTTPS allowlist (`https://aildata-web.pages.dev` + configured `BETTER_AUTH_URL`, no wildcard preview subdomains), server-side `Origin` and `Sec-Fetch-Site: cross-site` rejection (`403`) on all state-changing `/api/*` routes, opt-in `ALLOW_LOCALHOST_CORS=true` for local dev only, defensive Worker headers, and Cloudflare Pages `public/_headers` (`CSP` with `connect-src 'self'`, HSTS, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`).
- **SQL Injection & Resource Exhaustion Defense:** Parameterized D1 queries (`.bind(...)`), runtime allowlists for dynamic `ORDER BY` and lookup tables, bounded pagination (`parseBoundedInt`) preventing `LIMIT -1` bypasses, streaming body-size enforcement (`readJsonWithLimit`: `64 KB` standard JSON / `100 MB` & `50,000` rows for ingestion regardless of `Content-Length`), and opaque `crypto.randomUUID()` entity IDs (no PII embedded in IDs or URLs).
- **Database-Enforced Immutable Audit Logging:** `audit_logs` protected by SQLite `BEFORE UPDATE` / `BEFORE DELETE` abort triggers (`migrations/0012_audit_log_immutability.sql`), trusting only `CF-Connecting-IP` (never spoofable `X-Forwarded-For`), with 4 KB metadata size capping and before/after diffs.

---

## 2. Component-by-Component Security Evaluation

### A. Authentication & Session Management (Better Auth)
- **No Fallback Secret:** `worker/src/auth.ts` has no hardcoded signing secret. Requests fail closed with `500` if neither `env.BETTER_AUTH_SECRET` nor `env.JWT_SECRET` is >= 32 characters. Local `wrangler dev` supplies `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, and `ALLOW_LOCALHOST_CORS=true` via gitignored `.dev.vars` (template in `.dev.vars.example`).
- **First-Party `HttpOnly` Session Cookies:** Production web traffic routes `/api/*` through `functions/api/[[path]].ts` via a Cloudflare Pages Service Binding (`API_WORKER`) to the `aildata` Worker, keeping cookies strictly same-origin on `https://aildata-web.pages.dev` (`HttpOnly; Secure; SameSite=Lax`, 24-hour expiration). Zero session tokens are stored in `localStorage` or readable by JavaScript.
- **Web Crypto PBKDF2 Hashing:** Overrides Better Auth's default scrypt with Web Crypto `PBKDF2` (100,000 iterations, SHA-256, `pbkdf2_v1:<salt>:<hex>`) for Cloudflare Workers CPU safety and seamless zero-reset migration of existing `users` (`migrations/0013_better_auth.sql`), using constant-time byte comparison (`crypto.subtle.timingSafeEqual` with XOR fallback). All password endpoints enforce `>= 8` characters.
- **TOTP 2FA, Passkeys, & Closed-Registration Google SSO:** Users manage authenticator-app TOTP 2FA (with backup recovery codes), WebAuthn Passkeys, and active device sessions from `AccountSecurityModal.tsx`. Google OAuth activates automatically only when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set, uses `disableImplicitSignUp: true` + `accountLinking.trustedProviders: ['google']`, and rejects uninvited accounts via `databaseHooks.user.create.before`.
- **DB-Verified Sessions & Immediate Revocation:** `getAuthenticatedSessionUser()` resolves the signed Better Auth session cookie against D1 `session` and `user` tables, verifying `status === 'active'` and binding the **live database `role`**. Admin role changes, suspensions, invite resets, password resets, and deletions immediately purge all D1 `session` rows (`revokeAllUserSessions`). Suspending a user also revokes any pending `inviteToken`/`inviteExpiresAt`, and `GET /api/auth/invite/:token` / `POST /api/auth/activate` enforce `status !== 'suspended'` (including an atomic SQL guard) so suspended accounts cannot self-reactivate. `POST /api/admin/users/:id/reset-invite` revokes all `account` (password & OAuth), `passkey`, and `session` rows.
- **Hashed Invite Tokens & Fragment Links:** Invite tokens are stored in `user.invite_token` as `SHA-256(inviteToken)` hex digests; the raw token is returned once to the inviting administrator and shared via URL fragment (`/#invite=...`) so tokens are never sent in HTTP requests or logged in server access logs. `AuthView.tsx` clears the invite token from `window.history.replaceState` immediately after reading it.
- **D1 Rate Limiting & Auth Failure Auditing:** Better Auth's D1-backed `rateLimit` table throttles repeated sign-in and 2FA verification attempts globally across Cloudflare edge isolates (`10 / 15m` for sign-in and TOTP, `5 / 15m` for backup codes). Failed email/2FA authentication attempts (`401`/`400`) emit `LOGIN_FAILED` and rate-limit lockouts (`429`) emit `ACCOUNT_LOCKED` into immutable `audit_logs` (never logging passwords or codes). `POST /api/admin/users/:id/unlock` resets 2FA lockout counters and clears only `/sign-in/` and `/two-factor/` rate-limit buckets.

### B. Authorization, Pagination Bounds & Administrative Guards
- **RBAC Enforcement:**
  - `penpal`: Strictly scoped server-side to detainees where `correspondence.penpal_user_id = authUser.id` (active + former matches). Returns `404` on non-matched detainee IDs to prevent ID enumeration; blocked (`403`) from `/api/stats`, `/api/records/categories`, `/api/analytics/*`, `/api/penpals/*`, `/api/export`, `/api/records`, and `PATCH /api/detainees/:id`. May log dated notes via `POST /api/detainees/:id/correspondence-notes` on **active matches only** (`403` on former matches).
  - `viewer`: Read-only access to `/api/detainees`, `/api/detainees/:id`, `/api/stats`, `/api/records/categories`.
  - `penpal_coordinator`: Full roster read access + `/api/stats`, **Advanced Analytics** (`/api/analytics/*`), **Penpal Coordination** (`/api/penpals/volunteers`, `/api/penpals/link-legacy`, formula-safe audited CSV export `POST /api/penpals/export`), correspondence notes (`POST /api/detainees/:id/correspondence-notes`), and **strictly correspondence-only** `PATCH /api/detainees/:id` (`penpal`, `penpal_user_id`, `loc_note`; any other field rejected with `403`). Blocked from raw staging, imports, bulk `/api/export`, legal/booking edits, and admin routes.
  - `analyst` / `admin`: All coordinator capabilities plus raw staging (`GET /api/records`), bulk export (`POST /api/export`), ingestion (`POST /api/records/batch`, `/analyze`, `/commit`), and full in-place edits (`PATCH /api/detainees/:id`).
  - `admin`: Exclusive access to `/api/admin/*`, `/api/auth/invite`, `/api/auth/register`, scoped deletion (`DELETE /api/records*`), and `POST /api/maintenance/purge`. Suspending or deleting a user automatically deactivates their active `correspondence` rows (`CORRESPONDENCE_AUTO_ENDED`).
- **Out-of-Band CLI Admin Bootstrap (Zero Public Signup Surface):** Public first-use registration has been removed entirely. `POST /api/auth/register` strictly requires an authenticated `admin` session at all times, `GET /api/auth/setup-status` only reports `{ googleEnabled }`, and Better Auth's `databaseHooks.user.create.before` unconditionally rejects public user creation even on an empty database. New environments bootstrap their initial administrator out-of-band via authenticated Wrangler CLI (`node scripts/bootstrap_admin.mjs <email> --remote`), which generates a 24-hour one-time `/#invite=...` activation link (or optional masked TTY password prompt) and logs `ADMIN_BOOTSTRAPPED` to `audit_logs`.
- **Bounded Pagination, Streaming Payload Caps & Destructive Guards:** Shared `parseBoundedInt()` clamps `limit` and `offset` across `/api/detainees` (`1..1000`), `/api/admin/audit-logs` (`1..500`), `/api/admin/entities/:table` (`1..100`, strictly allowlisted to the 9 normalized relational tables and never auth/session tables), and `/api/records` (`1..500`), preventing SQLite `LIMIT -1` full-table dumps and `NaN` bindings. `readJsonWithLimit()` enforces true streaming byte caps (`64 KB` on auth/admin/edit/export/analytics routes, `100 MB` + `50,000` rows on ingestion routes) even when `Content-Length` is omitted or spoofed. Both `DELETE /api/records` and `DELETE /api/records/category/:cat` require an explicit `X-Confirm-Destructive: true` header, and `POST /api/export` uses explicit column projections.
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
  - `src/components/WorldHeatMap.tsx` bundles Leaflet CSS and Natural Earth 110m GeoJSON locally, and `src/components/QrCodeSvg.tsx` renders TOTP QR codes 100% offline in SVG — zero external CDN or QR API requests.
  - `public/_headers` (deployed to `dist/_headers`) enforces CSP, HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Permissions-Policy` on Cloudflare Pages.
  - Local SQLite files (`*.db`, `*.sqlite*`) and `.dev.vars` are gitignored; `aildata.db` has been untracked from git.

---

## 3. Audit Logging Subsystem & Before/After Diffs
To ensure accountability, compliance, and non-repudiation, an immutable audit logging system is integrated:
- **Database Schema & Triggers:** `audit_logs` table (`migrations/0007_audit_logs.sql`) protected by `BEFORE UPDATE` and `BEFORE DELETE` `RAISE(ABORT)` triggers (`migrations/0012_audit_log_immutability.sql`), tracking `actor_id`, `actor_email`, `action`, `target_id`, bounded `metadata` (<= 4 KB), `ip_address` (`CF-Connecting-IP` only), and `created_at`.
- **Before/After Diff Tracking:** Captures exact field-level state transitions (`field`, `before`, `after`) for detainee profiles, detention stays, charges, correspondence, legal proceedings, and administrator role/status modifications.
- **Tracked Events:**
  - Auth: `LOGIN_SUCCESS`, `LOGIN_FAILED`, `ACCOUNT_LOCKED`, `ACCOUNT_UNLOCKED`, `STEP_UP_VERIFIED`, `STEP_UP_FAILED`
  - User Lifecycle / RBAC: `ADMIN_BOOTSTRAPPED`, `USER_REGISTERED`, `USER_INVITED`, `USER_ACTIVATED`, `ROLE_CHANGED`, `STATUS_CHANGED`, `INVITE_RESET`, `PASSWORD_RESET`, `USER_DELETED`
  - Record Edits: `DETAINEE_UPDATED`, `DETAINED_RECORD_EDITED`, `CHARGE_MODIFIED`, `LEGAL_PROCEEDING_MODIFIED`, `CORRESPONDENCE_MODIFIED`, `CORRESPONDENCE_NOTE_ADDED`, `CORRESPONDENCE_AUTO_ENDED`, `PENPAL_ACCOUNT_LINKED`
  - System & Maintenance: `INGESTION_ANALYZED`, `CURATED_INGESTION_COMMITTED`, `IMPORT_MANUAL_OVERRIDE`, `BATCH_INGESTION`, `DATA_EXPORTED`, `PENPAL_ROSTER_EXPORTED`, `DATABASE_CLEARED`, `DATABASE_STAGING_PURGED`, `DATABASE_RELATIONAL_CLEARED`, `CATEGORY_DELETED`, `CATEGORY_STAGING_DELETED`, `CATEGORY_RELATIONAL_DELETED`, `RETENTION_PURGE`
- **Admin Access:** `GET /api/admin/audit-logs` protected by strict `admin` RBAC checks with bounded pagination (`1..500`) and action filtering.

---

## 4. Cloudflare Production Deployment Checklist

### 1. Required Worker Secrets, Pages Service Binding & D1 Migrations
- Provision required Worker secrets in Cloudflare before deploying:
  ```bash
  openssl rand -hex 32 | npx wrangler secret put BETTER_AUTH_SECRET
  printf '%s' 'https://aildata-web.pages.dev' | npx wrangler secret put BETTER_AUTH_URL
  ```
- *(Optional)* Enable Sign in with Google by adding Google OAuth credentials (redirect URI: `https://aildata-web.pages.dev/api/auth/callback/google`):
  ```bash
  npx wrangler secret put GOOGLE_CLIENT_ID
  npx wrangler secret put GOOGLE_CLIENT_SECRET
  ```
- The Pages `API_WORKER` → `aildata` Service Binding is declared in code and applied automatically by `./scripts/deploy_pages.sh` (also called by `./scripts/deploy_prod.sh`); no dashboard step is required.
- **D1 Schema & Migrations:**
  - *Fresh database:* Initialize with the consolidated schema `src/database/d1_schema.sql` (includes all tables, indexes, triggers, and Better Auth schema through `0018`).
  - *Upgrading an existing database:* Inspect `SELECT migration_name FROM schema_migrations;` and apply any pending files from `migrations/` (`0002_indexes_and_lifecycle.sql` through `0018_penpal_roles_and_notes.sql`) in numeric order. Remember to apply `migrations/0018_penpal_roles_and_notes.sql` to remote `aildata-db` when deploying the `penpal` and `penpal_coordinator` roles.
- **Do NOT set `ALLOW_LOCALHOST_CORS`** in production `wrangler.toml` or Cloudflare Dashboard variables; keep it exclusively in local gitignored `.dev.vars`.

### 2. Cloudflare WAF Rate Limiting & Edge Settings
- **SSL/TLS:** Set encryption mode to **Full (strict)** and enable **HSTS**.
- **WAF Rate Limiting:** Layer Cloudflare WAF IP rate-limiting rules on `/api/auth/*` on top of Better Auth's D1 rate limiter.
- **Edge Caching:** Authenticated `/api/*` routes return `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate` and `Vary: Origin`.
