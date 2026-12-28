# Aildata Framework - Technical Architecture Documentation

This document provides a comprehensive technical specification of the **Aildata** framework, detailing its cloud-native architecture, dual-tier relational database schema, Cloudflare Worker backend, hardened Better Auth authentication with out-of-band CLI admin bootstrap, mandatory MFA, and step-up re-authentication, deterministic ingestion normalizer, and 3-year automated retention governance.

---

## 1. System Architecture & Overview

Aildata is built as a cloud-native application running on a pure serverless edge architecture powered by **Cloudflare D1** and **Cloudflare Workers**:

- **Frontend Application:** React Native (Expo SDK 58 / React Native Web) providing responsive desktop and mobile workspaces (`DashboardView`, `MyPenpalsView`, `PenpalCoordinatorView`, `ChangeReportsView`, `AnalyticsView`, `SpreadsheetView`, `ImportFileView`, `AddRecordView`, `AdminView`, `AuthView`) branded **Abide In Love - Database** in the app header and styled with a centralized Light/Dark two-tone deep teal & ice aqua theme (`src/theme/colors.ts` & `src/theme/ThemeContext.tsx`: `#1c576d` / `#b4edf4` chrome and blue-tinted borders across both modes, defaulting to Light Mode with a per-user browser `localStorage` toggle [`aildata_theme_mode:user:<userId>` + global login fallback `aildata_theme_mode`], zero database storage, `WorldHeatMap` red choropleth preserved, and `QrCodeSvg` kept dark-on-white for camera scanning).
- **Backend Edge Gateway:** Cloudflare Worker (`worker/index.ts`) handling REST endpoints, RBAC security middleware, D1 batch transactions, and scheduled cron jobs.
- **Database Engine:** Serverless SQLite at the edge via **Cloudflare D1** (`aildata-db`).
- **Security & RBAC:** **Better Auth** (`worker/src/auth.ts`, `worker/src/authSchema.ts`) with same-origin `HttpOnly` cookies via Cloudflare Pages Function proxy (`functions/api/[[path]].ts`), PBKDF2 Web Crypto password hashing, TOTP 2FA, WebAuthn Passkeys, optional Google OAuth, initial admin bootstrapping with permanent closed-registration enforcement, and live D1 role enforcement (`penpal`, `viewer`, `penpal_coordinator`, `analyst`, `admin`).
- **Data Lifecycle Governance:** Ephemeral 3-year retention policy with daily summary metric rollups and cascading deletion of expired custody detentions, correspondence, and outreach notes.

---

## 2. Database Schema Design (`src/database/d1_schema.sql`)

The database architecture employs a **Dual-Tier Storage Strategy**:

### Tier 1 — Raw Dynamic Staging (`dynamic_records`)
Stores immutable JSON snapshots of imported spreadsheet/CSV rows keyed by a per-upload batch label (`category = "<fileName> (<YYYY-MM-DD HH:MM:SS>)"`, or `"<fileName> [<sheetName>] (<YYYY-MM-DD HH:MM:SS>)"` for multi-sheet/custom-tab workbooks), guaranteeing auditability and zero data loss regardless of source schema variance while keeping periodic re-uploads of the same file distinct. Per-row staging import report columns (`import_run_id`, `source_row_index`, `import_outcome`, `match_type`, `match_reason`, `target_detainee_id`, `target_detention_id`, `report_json` — added in `migrations/0019_staging_import_report.sql`) record the exact ingestion outcome and `before -> after` diffs for every row (including `SKIPPED` rows) and are automatically cleared when staging is deleted or purged.

### Tier 2 — Normalized Relational Core
Structured relational tables populated deterministically during batch/curated ingestion:
- **`detainees`:** Core subject profiles (`id`, `name`, `age`, `race`, `sex`, `country`, `ice_case_number`, `is_uncharged`, `created_at`, `updated_at`).
- **`facilities`:** Normalized holding and transfer facilities (`id`, `name`).
- **`agencies`:** Normalized delivering/arresting agencies (`id`, `name`).
- **`habeas`:** Normalized habeas corpus and ongoing legal remarks (`id`, `notes`).
- **`detentions`:** Facility stays and bookings (`id`, `detainee_id`, `category`, `jacket_number` [moved from `detainees` in `migrations/0023_add_detentions_jacket_number.sql` & `0024_drop_detainees_jacket_number.sql` so repeat bookings preserve per-stay Jacket #s], `book_date_gcj`, `departure_date`, `cell`, `days_prior_facility`, `came_from` FK → `facilities`, `sent_to` FK → `facilities`, `delivering_agency` FK → `agencies`).
- **`charges`:** Child offenses linked to detentions (`id`, `detention_id`, `charge_description`).
- **`legal_proceedings`:** Judicial rulings and orders linked to detentions (`id`, `detention_id`, `habeus_id` FK → `habeas`, `judge_ordered`, `decision_date`).
- **`correspondence`:** Active penpal assignments (`penpal`, nullable `penpal_user_id` FK → `user(id)` added in `migrations/0018_penpal_roles_and_notes.sql`, `is_active = 1`, `assigned_at`), disabled former penpal history (`is_active = 0`, `ended_at`, added in `migrations/0016_correspondence_history.sql`), and prior-facility location / former penpal notes (`loc_note`, added in `migrations/0011_correspondence_loc_note.sql`). Changing or clearing a penpal automatically deactivates the prior row into history while keeping `"Current with Penpal"` metrics strictly scoped to `is_active = 1`.
- **`correspondence_notes`:** Dated correspondence check-in and outreach notes (`id`, `detainee_id`, `correspondence_id`, `author_user_id`, `author_email`, `author_name`, `note`, `is_hidden`, `hidden_at`, `hidden_by_user_id`, `hidden_by_email`, `hidden_reason`, `created_at`, added in `migrations/0018_penpal_roles_and_notes.sql` and extended in `migrations/0020_correspondence_note_hiding.sql`) enabling `penpal` volunteers (on active matches) and coordinators/analysts/admins to log updates without overwriting legacy `loc_note` values, while allowing **admins** to hide notes containing sensitive or unsafe information from all non-admin roles (including the original author).
- **`penpal_change_reports`:** Structured data change suggestions submitted by penpals on active matches (or coordinators/staff) for `ice_case_number` (A#), `country` (Country of Origin), and `judge_ordered` (EOIR Case Status), reviewed and atomically applied or rejected by `analyst`/`admin` users (`migrations/0021_penpal_change_reports.sql`).
- **`penpal_support_reports`:** Commissary / IC Solutions / Goldpass / Other dollar support reports (`amount_cents`, `product_type`, optional `product_other_detail`, selectable `report_date`, optional `notes`) logged by matched penpals or staff (`migrations/0022_penpal_support_reports.sql`).
- **`penpal_groups` & `penpal_group_members`:** Color-themed outreach groups (`id`, case-insensitively unique `name`, `color` ∈ `blue`/`orange`/`green`/`purple`/`red`/`teal`/`pink`/`yellow`, `created_by_user_id`) and memberships (`(group_id, user_id)` composite PK, covering index `(user_id, group_id)`, cascading FKs; added in `migrations/0025_penpal_groups.sql`). A `penpal` belongs to at most one group; a `penpal_coordinator` may belong to several and is scoped strictly to detainees actively matched to members of their group(s).

### Tier 3 — Better Auth Identity, Sessions & Retention Rollups
- **`user`, `session`, `account`, `verification`, `twoFactor`, `passkey`, `rateLimit`:** Better Auth relational tables (`migrations/0013_better_auth.sql`, Drizzle schema in `worker/src/authSchema.ts`) storing accounts (`role`, `status`, `inviteToken` [SHA-256 hash], `inviteExpiresAt`, `lastLogin`, `twoFactorEnabled`), D1-backed sessions (`stepUpVerifiedAt` added in `0017`), PBKDF2 credential & Google OAuth links, TOTP secrets/backup codes, WebAuthn passkeys, and cross-edge rate-limit counters.
- **`aggregate_rollups`:** Permanent daily metric snapshots (`snapshot_date`, `total_active`, `total_released`, `with_penpal`, `by_country_json`, `by_agency_json`, `by_sex_json`).

---

## 3. Security, Authentication & Initial Admin Setup (Better Auth)

### Out-of-Band Initial Admin Bootstrap (`scripts/bootstrap_admin.mjs`)
1. On boot, the client hydrates session state via `GET /api/auth/me` (with `credentials: 'include'`) and checks `GET /api/auth/setup-status` (`{ googleEnabled }`). Public first-use web registration is permanently disabled (zero unauthenticated bootstrap window even on an empty DB).
2. On a brand-new environment, an operator with authenticated Cloudflare D1 access runs:
   ```bash
   node scripts/bootstrap_admin.mjs admin@example.org --remote
   ```
   This inserts the initial `admin` row directly into D1 with a SHA-256 hashed 24-hour invite token, records `ADMIN_BOOTSTRAPPED` in `audit_logs`, and prints a one-time `/#invite=...` activation link (or supports `--with-password` with a masked TTY prompt).
3. Better Auth (`disableSignUp: true`, `disableImplicitSignUp: true`, and unconditional `databaseHooks.user.create.before` rejection) and `POST /api/auth/register` (strictly `admin`-only) block all unauthenticated account creation permanently.

### One-Click Team Invites, MFA, Passkeys & Google SSO
- Any subsequent user creation requires an authenticated administrator session (`role === 'admin'`).
- **No Admin-Managed Passwords:** Administrators use `POST /api/auth/invite` to generate a 7-day cryptographically secure activation token. Only the `SHA-256` hash of the token is stored in `user.inviteToken`.
- The administrator copies the activation link using a URL fragment (e.g. `https://aildata-web.pages.dev/#invite=inv_...`) so the token is never sent in HTTP requests or logged in access logs.
- Invited users either open the link to set their own password (`>= 8` chars via `POST /api/auth/activate`) or immediately click **Sign in with Google** (when configured) to link their Google account automatically.
- **Mandatory MFA (All Roles):** Every signed-in user (`penpal`, `viewer`, `penpal_coordinator`, `analyst`, `admin`) must enroll either a **Passkey (WebAuthn)** (1-click, no phone needed) or **TOTP 2FA** (rendered via an offline local SVG QR code in `QrCodeSvg.tsx` with manual fallback and recovery backup codes) before any data/admin API endpoint unlocks (`403 MFA_ENROLLMENT_REQUIRED`; frontend displays a non-dismissible enrollment gate in `AccountSecurityModal`).
- **Step-Up Re-Authentication (`POST /api/auth/step-up` & In-Session Passkey):** High-risk admin mutations (database reset, category delete, creating/inviting/suspending/promoting/demoting an `admin`, terminating an `admin` session, deleting users, resetting credentials/passwords) enforce a 10-minute authentication freshness window (`max(session.createdAt, session.stepUpVerifiedAt) <= 10m`, returning `403 STEP_UP_REQUIRED` and prompting in-place re-verification via Passkey—scoped to the signed-in user's `allowCredentials`, revoking the superseded session row, and logging `STEP_UP_VERIFIED`—or password for TOTP-enabled accounts). Regular non-admin (`penpal`/`viewer`/`penpal_coordinator`/`analyst`) invites stay friction-free.
- Admin role changes, suspensions, invite resets, password resets, and deletions immediately revoke all D1 `session` rows for that user (`revokeAllUserSessions`). Suspending or deleting a user also automatically ends any active `correspondence` rows linked to `penpal_user_id` (`is_active = 0`, `ended_at = CURRENT_TIMESTAMP`, audit-logged as `CORRESPONDENCE_AUTO_ENDED`).

---

## 4. Ingestion Normalization Pipeline (`worker/src/normalizer.ts`)

During `POST /api/records/batch` and `POST /api/records/commit`:
1. **Header Alias Resolution:** Inspects arbitrary column keys against a dictionary of aliases (e.g., `COO` / `Country of Origin` → `country`; `A-num` / `ICE Case #` → `ice_case_number`; `Book Date in GCJ` → `book_date_gcj`; `LocNote/Former Penpal` / `Existing Note or former penpal` → `loc_note`; `Habeas/addl info` → `habeas_notes`). Sheet-only helper/formula columns (`Day wait`, `Duplicate Jacket #`, `new A#`, `Sorted`) are intentionally kept out of relational tables.
2. **Excel Formula Artifact Sanitization:** Strips cross-sheet lookup failures (`"Unclear: ..."`, `#REF!`, `#N/A`, `#VALUE!`, `0`, `FALSE`) across profile, facility, agency, cell, charges, legal, habeas, and correspondence fields; strips facility match suffixes (`A#match w/ ...`, `FullMatch`, `PartMatch`); strips bare `=TODAY()` and near-today conditional `TODAY()` formulas in rolling date columns; rejects A-numbers (`D343`) and `"Enter dec date:"` prompts in `judge_ordered`; strictly requires parsed `YYYY-MM-DD` dates in `decision_date`; and computes `day_wait` dynamically in SQL as `Departure Date − Decision Date` (for departed stays).
3. **Charge Splitting:** Semicolon `;` and newline separated charges are split into individual child rows in `charges` (with Excel error tokens filtered out).
4. **Deduplication & Identity Priority (`worker/src/deduplicator.ts`):** Pre-flight curation (`POST /api/records/analyze`) and intra-batch deduplication resolve identities in strict priority: (1) reliable 7+ digit **ICE A#** + compatible **Full Name** (`areNamesCompatible()`); (1.5) **Active-Custody Jacket #** when *both* the DB record and incoming row are currently in custody (`isStayOpen`), preventing duplicate active profiles even if country, A#, or name formatting changed; and (2) canonical **Full Name + compatible Country** guarded by `checkConcurrentCustodyConflict()` and time-aware `checkAgeCompatibility()` (historical departed Jacket #s are never used alone due to recycling). `commitCuratedIngestion()` also enforces a hard server-side single-open-stay invariant (coalescing into an existing open stay rather than creating two concurrent in-custody stays) and stores authoritative per-row `before -> after` snapshots on `dynamic_records`. Analysts can apply per-field manual overrides during review, logged immutably as `IMPORT_MANUAL_OVERRIDE` in `audit_logs`.
5. **Atomic Batching:** Statements for raw staging and relational tables are combined and executed in atomic chunks of 80 statements via `env.DB.batch([...])`.

---

## 5. Automated 3-Year Retention Lifecycle (`worker/src/retention.ts`)

To balance historical data retention with privacy and storage efficiency:
- **Daily Cron Trigger:** Runs daily at 03:00 UTC (`crons = ["0 3 * * *"]`).
- **Rollup Preservation:** Calculates total active, released, penpal counts, and demographic distributions for the day and saves an immutable row into `aggregate_rollups`.
- **3-Year Cascading Purge Sweep:**
  - Deletes detention records where `departure_date < (today - 3 years)`.
  - Cascades deletions (both via FK `ON DELETE CASCADE` and explicit defense-in-depth SQL) to associated `charges`, `legal_proceedings`, orphaned `habeas` notes, `penpal_support_reports`, `penpal_change_reports`, `correspondence_notes`, `correspondence`, and orphaned `detainees` who have no remaining detention records.
  - Deletes raw dynamic staging records older than 3 years (`created_at < datetime('now', '-3 years')`).
- **On-Demand Admin Purge:** Administrators can trigger the rollup and purge routine on demand via `POST /api/maintenance/purge`.

---

## 6. API Gateway Contract (`worker/index.ts`)

| Method & Path | Minimum Role | Description |
| :--- | :--- | :--- |
| `GET /api/auth/setup-status` | Public | Returns `{ googleEnabled }` based on Google OAuth secret presence |
| `GET /api/auth/me` | Authenticated | Returns live authenticated `{ user }` (`id`, `email`, `name`, `role`, `twoFactorEnabled`, `passkeyCount`, `mfaEnrolled`, `mfaRequired`, `sessionCreatedAt`, `stepUpVerifiedAt`) from Better Auth session cookie |
| `PATCH /api/auth/profile` | Authenticated + MFA (All 5 roles) | Updates caller's own friendly display name (`1–80` chars, formula-prefix safe), syncs caller's already-linked active `correspondence.penpal` rows (never auto-claims unlinked rows), and logs `USER_DISPLAY_NAME_UPDATED` |
| `/api/auth/*` (Better Auth) | Public / Session | Better Auth handler for email sign-in, sign-out, TOTP 2FA (`/two-factor/*`), Passkeys (`/passkey/*`), Google OAuth (`/sign-in/social`, `/callback/google`), and session management |
| `POST /api/auth/step-up` | Authenticated + MFA | Re-verifies caller password (`5 / 15m` D1 rate limit) and updates `session.stepUpVerifiedAt` for a fresh 10-minute window (`STEP_UP_VERIFIED`) |
| `POST /api/auth/register` | **Admin** (+ Step-Up for `admin`) | Direct admin-only user creation (min 8-char password, optional display name); initial admin on empty DBs is bootstrapped out-of-band via `scripts/bootstrap_admin.mjs` |
| `POST /api/auth/invite` | **Admin** (+ Step-Up for `admin`) | Generates a 7-day secure one-click activation link (stored as SHA-256 hash; optional display name) |
| `GET /api/auth/invite/:token` | Public | Validates an invitation link (via SHA-256 hash lookup) and returns pre-filled email, display name, and role |
| `POST /api/auth/activate` | Public | Allows invited users to set/customize their friendly display name and password (>= 8 chars), activate account, and receive an `HttpOnly` session cookie |
| `GET /api/admin/users` | **Admin** | Lists all team accounts with display names, roles, statuses, last login, 2FA/Passkey/Google badges, and active session counts (paginated `10/25/50` in UI) |
| `GET /api/admin/sessions` | **Admin** | Lists non-expired device sessions across all users (or filtered by `?userId=`), returning device/IP/timestamp metadata and `isCurrentSession` (session tokens are never returned) |
| `POST /api/admin/sessions/terminate` | **Admin** (+ Step-Up for `admin` sessions) | Terminates 1–100 selected active sessions atomically and records `ADMIN_SESSIONS_TERMINATED` in `audit_logs` |
| `GET /api/admin/audit-logs` | **Admin** | Lists immutable security/edit audit logs (bounded pagination `1..500`, optional `?action=`) |
| `GET /api/admin/import-reports/:category` | **Admin** | Per-row staging import report stored on `dynamic_records` (`migrations/0019_staging_import_report.sql`): filters by import run, outcome (`MERGED_ONLY`, `INTRA_BATCH_ONLY`, `CLEAN_INSERTED`, `CURATED_*`, `SKIPPED`, etc.), search, bounded pagination, and audited formula-safe CSV export (`format=csv`, `IMPORT_REPORT_EXPORTED`) |
| `GET /api/admin/entities/:table` | **Admin** | Server-paginated (`limit` `1..100`) entity inspector (`worker/src/entityInspector.ts`) for allowlisted normalized tables (`detainees`, `detentions`, `charges`, `legal_proceedings`, `correspondence`, `correspondence_notes`, `facilities`, `agencies`, `habeas`) supporting grouped counts, `?repeatsOnly=true` (`COUNT > 1`), per-table `?groupBy=` (incl. `visibility` on `correspondence_notes`), search, and `?mode=rows` |
| `PATCH /api/admin/correspondence-notes/:noteId` | **Admin** | Hides or unhides a correspondence note (`{ hidden: boolean, reason?: string }`); hidden notes are excluded from `GET /api/detainees`, `GET /api/detainees/:id`, and `/api/stats` counts for all non-admin roles (including the original author) and logged immutably as `CORRESPONDENCE_NOTE_HIDDEN` / `CORRESPONDENCE_NOTE_UNHIDDEN` |
| `PATCH /api/admin/users/:id/name` | **Admin** | Updates any user's friendly display name, syncs their already-linked active `correspondence.penpal` rows, and logs `ADMIN_USER_DISPLAY_NAME_UPDATED` |
| `PATCH /api/admin/users/:id/role` | **Admin** (+ Step-Up for `admin`) | Promotes/demotes user (`admin`, `analyst`, `penpal_coordinator`, `viewer`, `penpal`), revokes active sessions, auto-ends active penpal matches if moved to `viewer`, enforces last-admin guard |
| `PATCH /api/admin/users/:id/status` | **Admin** (+ Step-Up for `admin`) | Suspends/reactivates user account, revokes active sessions & pending invites, auto-ends active penpal matches and removes penpal group memberships on suspend (`CORRESPONDENCE_AUTO_ENDED`, `STATUS_CHANGED`), enforces self/sole-admin safeguards |
| `POST /api/admin/users/:id/unlock` | **Admin** | Clears 2FA lockout and auth/step-up D1 rate-limit entries for a user (audit-logged `ACCOUNT_UNLOCKED`) |
| `POST /api/admin/users/:id/reset-invite` | **Admin** (+ Step-Up) | Generates new 7-day hashed activation link and revokes passwords, OAuth links, passkeys & sessions (audit-logged `INVITE_RESET`) |
| `POST /api/admin/users/:id/password` | **Admin** (+ Step-Up) | Direct manual password reset (>= 8 chars) and session revocation (audit-logged `PASSWORD_RESET`) |
| `DELETE /api/admin/users/:id` | **Admin** (+ Step-Up) | Auto-ends active penpal matches (`CORRESPONDENCE_AUTO_ENDED`) then permanently deletes user account with self/sole-admin protections (`USER_DELETED`) |
| `GET /api/records` | **Analyst** | Returns paginated raw dynamic staging snapshots (`limit` 1..500, optional `?category=`) |
| `GET /api/records/categories` | Viewer / Analyst / Admin (blocked for `penpal` & `penpal_coordinator`) | Returns newest-first import batch breakdown with staging/relational counts, `latestImportedAt`, `runCount`, and per-run `runs[]` summaries |
| `GET /api/detainees` | All roles (`penpal` & `penpal_coordinator` scoped) | Returns paginated normalized subjects (`limit` 1..1000); `penpal` is unconditionally scoped server-side to active/former matches (`?matchStatus=active\|former\|all`); `penpal_coordinator` is scoped server-side to detainees actively matched to members of their group(s) (or own matches via `?myMatches=true` with `penpal`-level former-match isolation); coordinator/analyst/admin support `?myMatches=true` plus roster filters (`?custody=`, `?penpalFilter=`, `?penpalUserId=`, `?groupId=`) |
| `GET /api/detainees/:id` | All roles (`penpal` & `penpal_coordinator` scoped) | Returns full master-detail relational profile including `correspondence` history & `correspondenceNotes`; returns `404` for `penpal` on non-matched IDs and for `penpal_coordinator` on out-of-group/unmatched IDs (coordinator's own out-of-group matches fall back to `penpal`-level isolation) |
| `POST /api/detainees/:id/correspondence-notes` | **Penpal** (active match) / **Coordinator+** (coordinators: in-group or own active matches only, `404` otherwise) | Logs dated correspondence check-in note (`CORRESPONDENCE_NOTE_ADDED`); `penpal` restricted to active matches only (`403` on former, `404` on non-matched) |
| `POST /api/detainees/:id/change-reports` | **Penpal** (active match) / **Coordinator+** (coordinators: in-group or own active matches only, `404` otherwise) | Submits a pending data change report for `ice_case_number` (A#), `country` (Country of Origin), or `judge_ordered` (EOIR Case Status) (`CHANGE_REPORT_SUBMITTED`); `penpal` restricted to active matches only (`403` on former, `404` on non-matched); `viewer` blocked |
| `GET /api/change-reports` | **Penpal** / **Coordinator** (own) / **Analyst+** (all) | Lists data change reports with live current values & status counts; `penpal`/`penpal_coordinator` scoped to own submissions with reviewer emails redacted; `analyst`/`admin` see full review queue (`?mineOnly=true` limits them to their own submissions); filters `status`, `field`, `detaineeId`, `search`, bounded `limit` (`1..200`) / `offset`; `viewer` blocked |
| `POST /api/change-reports/:id/review` | **Analyst** / **Admin** | Approves (normalizing & atomically applying to `detainees` or `legal_proceedings` with `status = 'pending'` race guard) or rejects a pending change report (`CHANGE_REPORT_APPROVED` / `CHANGE_REPORT_REJECTED`) |
| `POST /api/detainees/:id/support-reports` | **Penpal** (matched) / **Coordinator+** (coordinators: in-group or own active matches only, `404` otherwise) | Logs a Commissary / IC Solutions / Goldpass / Other dollar amount report (`amount_cents`, selectable `report_date`, optional `productOtherDetail` & `notes`; `SUPPORT_REPORT_SUBMITTED`); `penpal` restricted to current matches (`403` on former, `404` on non-matched); `viewer` blocked |
| `GET /api/support-reports` | **Penpal** (own) / **Coordinator+** (all; coordinators limited to own submissions + in-group detainees) | Lists support reports with grand total & per-product-type dollar totals (`Commissary`, `IC Solutions`, `Goldpass`, `Other`), date/type/group/search filters; `penpal` scoped to own submissions (`?mineOnly=true` applies the same scope for staff); filters `productType`, `detaineeId`, `groupId`, `dateFrom`, `dateTo`, `search`, bounded `limit` (`1..200`) / `offset`; `viewer` blocked |
| `DELETE /api/support-reports/:id` | **Admin** | Deletes a support report entry (`SUPPORT_REPORT_DELETED`) |
| `PATCH /api/detainees/:id` | **Coordinator** (corr-only) / **Analyst+** | `penpal_coordinator` (in-group detainees only; may only assign members of their group(s)) may update ONLY `penpal`, `penpal_user_id`, and `loc_note` (`403` on any other field); `analyst`/`admin` may edit all profile, stay, charge, legal, and correspondence fields |
| `GET /api/stats` | All roles | Returns server-side aggregate SQL analytics (supports `?asOf=YYYY-MM-DD` point-in-time cutoff; zero individual PII) and live row counts for all normalized relational tables (`detainees`, `detentions`, `charges`, `legal_proceedings`, `correspondence`, `correspondence_notes` [hidden notes counted for `admin` only], `facilities`, `agencies`, `habeas`) |
| `GET /api/analytics/options` | **Analyst+** | Returns distinct filter dropdown values for the Advanced Analytics tab (`analyst`, `admin`) |
| `POST /api/analytics/summary` | **Analyst+** | Computes filtered cohort summary, allowlisted cross-tab pivot, LOS percentiles, facility flows, and legal/charge/habeas breakdowns |
| `POST /api/analytics/drilldown` | **Analyst+** | Returns deterministically paginated detainee/detention rows for a clicked analytics slice with allowlisted full-slice sorting (`sortBy`, `sortOrder`, nulls last) |
| `POST /api/analytics/timeseries` | **Analyst+** | Computes daily/weekly/monthly active census, bookings vs. departures net flow, and repeat-booking metrics (stitched with `aggregate_rollups`) |
| `POST /api/analytics/compare` | **Analyst+** | Compares two custom date windows side-by-side with exact metric deltas |
| `GET /api/penpal-groups` | **Non-viewer** (role-scoped) | Lists color-themed penpal groups: `admin`/`analyst` see all with members; `penpal_coordinator` sees only groups they belong to (with members); `penpal` sees only their own group's name/color (never the roster) |
| `POST /api/penpal-groups` | **Analyst+** | Creates a group (`name`, `color` ∈ blue/orange/green/purple/red/teal/pink/yellow; `409` on duplicate name; audited `PENPAL_GROUP_CREATED`) |
| `PATCH /api/penpal-groups/:id` | **Analyst+** | Renames/recolors a group (`PENPAL_GROUP_UPDATED`) |
| `DELETE /api/penpal-groups/:id` | **Analyst+** | Deletes a group and its memberships; matches/notes untouched (`PENPAL_GROUP_DELETED`) |
| `POST /api/penpal-groups/:id/members` | **Analyst+** | Adds a `penpal`/`penpal_coordinator` (`{ userId }`); a penpal is moved out of any previous group (`PENPAL_GROUP_MEMBER_ADDED`) |
| `DELETE /api/penpal-groups/:id/members/:userId` | **Analyst+** | Removes a member (`PENPAL_GROUP_MEMBER_REMOVED`) |
| `GET /api/penpals/volunteers` | **Coordinator+** (group-scoped for `penpal_coordinator`) | Returns active penpal-eligible user accounts (`penpal` first, then `penpal_coordinator`/`analyst`/`admin` sorted below; `viewer` excluded) with caseload counts, unlinked legacy free-text names, and in-custody penpal coverage summary |
| `POST /api/penpals/link-legacy` | **Analyst+** | Batch-links legacy free-text `correspondence.penpal` names to an active non-viewer user account (`PENPAL_ACCOUNT_LINKED`) |
| `POST /api/penpals/export` | **Coordinator+** (group-scoped for `penpal_coordinator`) | Audited, formula-safe CSV export (including `Penpal Group` column) of scoped penpal/mailing rosters with optional `penpalUserId` & `groupId` filters (`PENPAL_ROSTER_EXPORTED`) |
| `POST /api/records/analyze` | **Analyst** | Pre-flight deduplication analysis (capped at 50,000 rows / 100 MB) |
| `POST /api/records/commit` | **Analyst** | Curated ingestion commit with detention ownership verification, single-open-stay invariant, validated `penpal_user_id` linking & verified-email penpal auto-linking, per-field manual overrides (`IMPORT_MANUAL_OVERRIDE`), and 50,000-row / 100 MB cap |
| `POST /api/records/batch` | **Analyst** | Batch-ingests rows into raw staging and normalized relational tables with validated `penpal_user_id` linking & verified-email penpal auto-linking (capped at 50,000 rows / 100 MB) |
| `POST /api/export` | **Analyst** | Bulk exports up to 1,000 rows (audit-logged `DATA_EXPORTED`) |
| `DELETE /api/records/category/:cat` | **Admin** (+ Step-Up) | Deletes import batch records (requires `X-Confirm-Destructive: true` header; supports `?scope=staging\|relational\|all` and optional `&runId=<import_run_id\|legacy>` to target a single upload run) |
| `DELETE /api/records` | **Admin** (+ Step-Up) | Clears database records (requires `X-Confirm-Destructive: true` header; supports `?scope=staging\|relational\|all`) |
| `POST /api/maintenance/purge` | **Admin** | Manually triggers the 3-year rollup snapshot and cascading purge job |

---

## 7. Frontend Views & Role-Based UI Access Matrix

Navigation is tab-based in `App.tsx`. UI visibility mirrors server-enforced RBAC in `worker/index.ts` — hiding a tab is strictly a UX convenience, while every underlying API endpoint enforces the same role and row-scoping rules on the server.

### Quick Access Matrix

| View | `penpal` | `viewer` | `penpal_coordinator` | `analyst` | `admin` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `src/views/AuthView.tsx` | Pre-auth | Pre-auth | Pre-auth | Pre-auth | Pre-auth |
| `src/views/MyPenpalsView.tsx` | **Primary tab** | Hidden | **Own matches** | **Own matches** | **Own matches** |
| `src/views/DashboardView.tsx` | Read-only | Read-only | Read-only | Read-only | Read-only |
| `src/views/PenpalCoordinatorView.tsx` | Blocked (`403`) | Blocked (`403`) | **Group-scoped** (Groups tab read-only; no legacy linker) | **Full access** (+ manage Groups) | **Full access** (+ manage Groups) |
| `src/views/ChangeReportsView.tsx` | Own status in My Penpals | Blocked (`403`) | Own status in My Penpals (review blocked `403`) | **Full review & apply** | **Full review & apply** |
| `src/views/AnalyticsView.tsx` | Blocked (`403`) | Blocked (`403`) | Blocked (`403`) | **Full access** | **Full access** |
| `src/views/SpreadsheetView.tsx` | Hidden | Read-only | **Correspondence edits only (own group's matches)** | **Full edits** | **Full edits** |
| `src/views/ImportFileView.tsx` | Blocked (`403`) | Blocked (`403`) | Blocked (`403`) | **Full access** | **Full access** |
| `src/views/AddRecordView.tsx` | Blocked (`403`) | Blocked (`403`) | Blocked (`403`) | **Full access** | **Full access** |
| `src/views/AdminView.tsx` | Blocked (`403`) | Blocked (`403`) | Blocked (`403`) | Blocked (`403`) | **Full access** |

### View-by-View Role Behavior

1. **`src/views/AuthView.tsx` (Sign-In & Invite Activation)**
   - **All roles (pre-auth):** Handles email/password sign-in, TOTP 2FA / backup-code verification, 1-click Passkey sign-in, optional Google OAuth (closed to pre-invited emails only), and `/#invite=...` activation links (displaying the assigned role before setting a password).
   - Once authenticated, `App.tsx` enforces mandatory MFA enrollment across all 5 roles via `AccountSecurityModal` before any workspace view unlocks.
2. **`src/views/MyPenpalsView.tsx` (`✉️ My Penpals`)**
   - **`penpal` (primary landing tab) + `penpal_coordinator`, `analyst`, `admin`:** Displays **Matched**, **Former**, and **All** match filters alongside **All Custody** / **In Custody** / **Left Facility** custody filters and search — scoped server-side via `GET /api/detainees?myMatches=true` (unconditionally enforced for `penpal`, supporting `&custody=active|released`) to rows where `correspondence.penpal_user_id = currentUser.id`. Empty for staff who do not participate in penpal outreach. The user's color-themed group badge(s) (`GET /api/penpal-groups`) appear under the heading.
   - Displays full detainee/custody fields and opens `DetaineeDetailModal` (including prior correspondence history and outreach notes). Allows logging dated outreach notes (`POST /api/detainees/:id/correspondence-notes`) on **active matches only** for `penpal` (former matches return `403`). The custody filter defaults to **In Custody**; when none of the user's matches are in custody, the empty state points to *Left Facility* / *All Custody*. Active matches also expose an inline **💳 Log Amount** composer (`POST /api/detainees/:id/support-reports`: Commissary / IC Solutions / Goldpass / Other, dollar amount, selectable date) and an inline change-report composer for A#, Country of Origin, and EOIR Case Status (`POST /api/detainees/:id/change-reports`) with own-scoped status (`GET /api/change-reports`). Logged support amounts are **not** listed on the match cards; they appear in the detainee profile modal (`DetaineeDetailModal`). The default active-match query reuses its response for the Matched count (no duplicate fetch), and HTTP failures surface the server `error` message with its status code.
   - **`viewer`:** Tab hidden (read-only viewers cannot participate as penpals).
3. **`src/views/DashboardView.tsx` (`📈 Dashboard`)**
   - **All 5 roles (`penpal`, `viewer`, `penpal_coordinator`, `analyst`, `admin`):** Identical read-only executive view backed by aggregate-only `GET /api/stats` (point-in-time `asOf` date cutoff, `Current (In Custody)` / `All` toggles, penpal coverage %, world heat map, facility exits, intake velocity, and demographic/agency charts; zero individual detainee PII). `GET /api/records/categories` remains blocked (`403`) for `penpal` and `penpal_coordinator`.
4. **`src/views/PenpalCoordinatorView.tsx` (`🤝 Penpal Coord`)**
   - **`penpal_coordinator`:** Group-scoped (see *Penpal Groups*): all sub-tabs except **Legacy Linker**; roster, volunteers, support reports and export contain only detainees/accounts tied to their group(s); the unassigned/legacy roster presets, KPI tiles and `unassigned`/`all_in_custody` export scopes are hidden. **Groups** is read-only.
   - **`analyst`, `admin`:** Full access to all 6 sub-tabs, including **Groups** (create, rename, recolor, delete color-themed groups; add/remove penpals and coordinators — a penpal belongs to one group, a coordinator to many):
     - **Roster & Matching:** Unassigned in-custody queue, assigned/unlinked/searchable volunteer filters (`PenpalVolunteerPicker`), and assignment modal with searchable, sortable, `FlatList`-virtualized volunteer selection (`PenpalVolunteerPicker`) to assign registered volunteer or eligible team accounts (or free-text names), edit `LocNote`, or end active matches (preserving disabled history).
     - **Groups (`🎨`):** `PenpalGroupsPanel` lists each group with a color-themed card, its coordinators and penpals, and (for `analyst`/`admin`) controls to create/rename/recolor/delete groups and add/remove members; also lists penpals without a group.
     - **Volunteers:** Searchable, sortable, paginated read-only directory of active penpal-eligible accounts (dedicated `penpal` volunteers sorted first; `penpal_coordinator` accounts sorted below with role tags; `viewer` excluded). `admin` and `analyst` accounts are **hidden by default** and can be revealed with the top **+ Include Admins/Analysts (n)** toggle; the tab-button count (`👥 Volunteers (n)`) counts only dedicated `penpal` accounts. Shows active/total match counts and quick roster filtering (account invites/suspensions remain `admin`-only).
     - **Legacy Linker:** Batch-links unlinked spreadsheet free-text penpal names to registered volunteer or eligible team accounts using a compact modal `PenpalVolunteerPicker` with name-similarity match suggestions (`POST /api/penpals/link-legacy`, audited).
     - **Support Reports (`💳`):** Coordinator+ view (coordinators: their group's detainees only) of all logged Commissary / IC Solutions / Goldpass / Other amounts (`GET /api/support-reports`) with grand total and per-product totals; `admin` can delete entries (`DELETE /api/support-reports/:id`, audited as `SUPPORT_REPORT_DELETED`).
     - **Export CSV:** Audited, formula-safe mailing/assignment CSV export (`POST /api/penpals/export`) with searchable volunteer filter (`PenpalVolunteerPicker`).
   - **`penpal`, `viewer`:** Tab hidden; all `/api/penpals/*` routes return `403`.
4a. **`src/views/ChangeReportsView.tsx` (`📝 Change Reports`)**
   - **`analyst`, `admin`:** Tab with a pending-count badge and a Pending / Approved / Rejected queue of penpal-submitted A#, Country of Origin, and EOIR Case Status change reports; approve & apply or reject (`POST /api/change-reports/:id/review`, audited as `CHANGE_REPORT_APPROVED` / `CHANGE_REPORT_REJECTED`). `penpal` and `penpal_coordinator` can read only their own submissions (`GET /api/change-reports`, shown in **My Penpals**) and receive `403` on `POST /api/change-reports/:id/review`; `viewer` receives `403` on all change-report routes.
5. **`src/views/AnalyticsView.tsx` (`🔬 Analytics`)**
   - **`analyst`, `admin`:** Full access to cohort filters, allowlisted cross-tab pivots, length-of-stay and post-decision wait percentiles, facility transfer flows, legal/charge/habeas breakdowns, historical time-series, period comparisons, and sortable, deterministically paginated detainee drill-down (`POST /api/analytics/drilldown` with allowlisted `sortBy`/`sortOrder` applied over the full filtered slice before pagination).
   - `DetaineeDetailModal` (opened from the roster, My Penpals, and Spreadsheet): `penpal_coordinator` can only edit correspondence fields and log notes (in-group detainees only), whereas `analyst`/`admin` can also edit dates.
   - **`penpal`, `viewer`, `penpal_coordinator`:** Tab hidden; all `/api/analytics/*` routes return `403` (coordinators are group-scoped and have no cross-cohort analytics).
6. **`src/views/SpreadsheetView.tsx` (`📊 Spreadsheet Grid`)**
   - **`viewer`:** Strictly read-only — clicking any cell opens the detail modal; `PATCH /api/detainees/:id` returns `403`.
   - **`penpal_coordinator`:** All columns readable for detainees matched to their group(s) (others are not returned by the API); **only `Penpal` and `LocNote / Fmr. Penpal` cells are editable** (enforced server-side — any other field or free-text penpal assignment in `PATCH /api/detainees/:id` returns `403`). Clicking `Penpal` opens the `PenpalVolunteerPicker`-backed assignment editor (Registered Volunteer Account in their group + End Match).
   - **`analyst`, `admin`:** All non-derived columns are editable via the centered editor modal (including `PenpalVolunteerPicker` on the `Penpal` column; derived columns `Days in GCJ`, `Day Wait`, `Returned?`, and `Corr. Notes` stay read-only).
   - **`penpal`:** Tab hidden.
7. **`src/views/ImportFileView.tsx` (`📂 Import File`)**
   - **`analyst`, `admin`:** Full access to upload XLSX/ODS/CSV files (tagged per upload as `<fileName> (YYYY-MM-DD HH:MM:SS)` or `<fileName> [<sheetName>] (...)`), run pre-flight deduplication (`POST /api/records/analyze`), review matches/conflicts with manual per-field overrides (`IngestionReviewModal`), and commit (`POST /api/records/commit`). On commit/merge (and direct batch inserts), `penpal` cells matching an active non-viewer account's **verified email** (never self-editable display names) are automatically linked to `penpal_user_id`; plain-text volunteer names remain unlinked for the Legacy Linker.
   - **`penpal`, `viewer`, `penpal_coordinator`:** Tab hidden; ingestion and raw staging routes return `403`.
8. **`src/views/AddRecordView.tsx` (`➕ Add Record`)**
   - **`analyst`, `admin`:** Full access to manually enter a detainee/detention/charge/legal/correspondence record with pre-flight duplicate review and commit, including `PenpalVolunteerPicker` for linking active penpal-eligible user accounts (validated server-side in `POST /api/records/commit` and `POST /api/records/batch` via `resolveValidPenpalUsers`, with free-text fallback) and dynamic DB-synced EOIR outcome options.
   - **`penpal`, `viewer`, `penpal_coordinator`:** Tab hidden; ingestion APIs return `403`.
9. **`src/views/AdminView.tsx` (`🛡️ Admin`)**
   - **`admin` only:** Exclusive access to invite or directly provision users across all 5 roles, browse paginated Team Directory accounts (`10 / 25 / 50` per page), inspect and selectively terminate active device sessions across all users or per-user (`GET /api/admin/sessions` [tokens never exposed] & `POST /api/admin/sessions/terminate`, Step-Up enforced for admin sessions, audited as `ADMIN_SESSIONS_TERMINATED`), edit any user's friendly display name (`PATCH /api/admin/users/:id/name`, syncing already-linked active penpal matches and logging `ADMIN_USER_DISPLAY_NAME_UPDATED`), change roles, suspend/reactivate or delete accounts (auto-ending active penpal matches on suspend/delete), unlock 2FA/rate-limit lockouts, reset invites/passwords, inspect immutable paginated audit logs, manage **Imported Files & Batches** (newest-first per-file batches + per-run breakdown for legacy multi-run batches, per-row staging import reports & audited CSV export via `ImportReportModal` / `GET /api/admin/import-reports/:category`, and batch- or run-scoped staging/relational deletions), view & click normalized entity counts (opening `AdminEntityInspectorModal` to inspect grouped counts, repeats `>1`, and paginated rows per table), and trigger 3-year retention purges (with 10-minute Step-Up re-authentication on high-risk actions).
   - **`penpal`, `viewer`, `penpal_coordinator`, `analyst`:** Tab hidden; all `/api/admin/*`, `/api/auth/invite`, `/api/auth/register`, `DELETE /api/records*`, and `/api/maintenance/purge` routes return `403`.

### Shared Role-Aware Modals

- **`src/components/DetaineeDetailModal.tsx`:**
  - `viewer`: Read-only profile, stays, legal/charges, correspondence history, and outreach notes.
  - `penpal`: Same read-only profile (for matched detainees only), plus an outreach note composer enabled **only on active matches**.
  - `penpal_coordinator`: Profile/dates are read-only; **Penpal change/disable** (via searchable `PenpalVolunteerPicker` for registered in-group accounts only — no free-text fallback) and **outreach note logging** are enabled on in-group detainees (former personal matches opened via My Penpals are read-only).
  - `analyst` / `admin`: Date pickers (`Book Date`, `Departure Date`, `Decision Date`), **Penpal change/disable** (via `PenpalVolunteerPicker` or free-text fallback), and **outreach note logging** are all enabled. Additionally, **`admin`** users can **hide/unhide** individual correspondence notes (with an optional admin-only moderation reason) and view hidden notes flagged with a `🔒 HIDDEN — ADMIN ONLY` badge.
  - **Logged support amounts (all roles except `viewer`):** A **💳 Logged Support / Commissary Amounts** section (titled *Your Logged Amounts* for `penpal`) lists the detainee's support reports with a total pill, fetched via `GET /api/support-reports?detaineeId=…`; `penpal` sees only their own entries and `viewer` never sees the section.
- **`src/components/PenpalVolunteerPicker.tsx`:**
  - Reusable, scalable volunteer selector supporting both `modal` (for filter bars, Legacy Linker rows, Export CSV) and `inline` (for already-open modals like Assign Penpal, `DetaineeDetailModal`, and `SpreadsheetView` cell editor to avoid nested iOS `<Modal>` issues) presentation modes, with multi-token name/email search, a **+ Include Admins/Analysts (n)** toggle (admin/analyst accounts are hidden by default, except an already-selected one), caseload sorting (`Name A–Z`, `Fewest Active`, `Most Active`), legacy name similarity suggestions, and `FlatList` virtualization.
- **`src/components/AccountSecurityModal.tsx`:**
  - **All 5 roles:** Update own friendly display name (`PATCH /api/auth/profile`, syncing only the user's own already-linked active penpal matches — never auto-claiming unlinked rows — and logging `USER_DISPLAY_NAME_UPDATED`), manage own TOTP 2FA (offline QR + backup codes), WebAuthn Passkeys, and active device sessions, and enforces the non-dismissible MFA enrollment gate until a factor is registered. Invited users can also set or customize their display name during account activation (`POST /api/auth/activate`).

---

## 8. Penpal Groups & Coordinator Scoping (`worker/src/penpalGroups.ts`)

- **Tables (`migrations/0025_penpal_groups.sql`):** `penpal_groups` (`id`, `name` unique case-insensitively, `color`, `created_by_user_id`) and `penpal_group_members` (`group_id`, `user_id`, composite PK, covering index `(user_id, group_id)`, cascading FKs). Helpers live in `worker/src/penpalGroups.ts` (palette, name validation, `coordinatorDetaineeScopeSql`, O(1) `coordinatorCanAccessDetainee`, `coordinatorCanAssignUser`).
- **API:** `GET /api/penpal-groups` (non-viewers, role-scoped; `penpal` skips member lookup so neither roster nor headcount is returned), `POST /api/penpal-groups`, `PATCH|DELETE /api/penpal-groups/:id`, `POST /api/penpal-groups/:id/members` (`{ userId }`; atomically moves a penpal out of any previous group via D1 `batch()`), `DELETE /api/penpal-groups/:id/members/:userId` (mutations: `admin`|`analyst`, audited). `GET /api/penpals/volunteers` includes `groupIds` per account (filtered to shared groups for coordinators) and runs directory/KPI queries in parallel.
- **Scoping:** Color-themed groups (`blue`, `orange`, `green`, `purple`, `red`, `teal`, `pink`, `yellow`) managed by `admin`/`analyst` (`/api/penpal-groups`, audited as `PENPAL_GROUP_*`). A `penpal` belongs to at most one group (enforced on member assignment and on coordinator→penpal role demotion); a `penpal_coordinator` may belong to several. Coordinators are server-side scoped strictly to detainees with an active match to a member of their group(s): scoped `GET /api/detainees`, `GET /api/detainees/:id` (`404` out of scope; own personal matches in My Penpals fall back to `penpal`-level isolation), notes / change-report / support-report POSTs (in-group or own active matches), correspondence `PATCH` (in-group registered accounts only — free-text rejected with `403`), `GET /api/support-reports`, `GET /api/penpals/volunteers` (group members only, no legacy names), and `POST /api/penpals/export`. Coordinators no longer have `/api/analytics/*`, `/api/records/categories`, or `POST /api/penpals/link-legacy`; ungrouped coordinators see nothing in coordination views.
- **Frontend:** `src/components/PenpalGroupsPanel.tsx` (Groups sub-tab in Penpal Coord, sharing loaded group state with `PenpalCoordinatorView`, plus ungrouped coordinator & penpal callouts), `PenpalGroupBadge.tsx`, palette in `src/theme/groupColors.ts`; group badges appear on Roster rows, Volunteers directory, `PenpalVolunteerPicker`, Admin Team Directory, and My Penpals header (for `penpal`/`penpal_coordinator` roles only); group filter pills are available on Roster, Volunteers, Support Reports, and Export CSV. Analytics tab and free-text assignment controls are hidden for coordinators, ending a match prompts a coordinator warning before forfeiting group oversight, and `PENPAL_GROUP_*` actions are listed in `AdminView` audit filter groups.
