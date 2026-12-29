# Aildata Framework

[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-blue.svg)](https://www.typescriptlang.org/)
[![React Native / Expo](https://img.shields.io/badge/Expo-SDK%2058-black.svg)](https://expo.dev/)
[![Cloudflare D1](https://img.shields.io/badge/Cloudflare-D1%20%2F%20Workers-orange.svg)](https://developers.cloudflare.com/d1/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Aildata** is a high-performance, cloud-native database and spreadsheet management framework built for React Native Web and serverless edge deployment on **Cloudflare D1**, **Cloudflare Workers**, and **Cloudflare Pages**. It provides real-time spreadsheet parsing (XLSX, ODS, CSV), deterministic relational schema normalization with Excel formula artifact sanitization, advanced multi-dimensional analytics, 3-year automated data retention governance, and hardened Role-Based Access Control (RBAC).

---

## 🌟 Key Features

- **🌐 Cloud-Native Edge Architecture:** Fully consolidated to **Cloudflare D1** serverless SQLite at the edge. The application communicates exclusively with a Cloudflare Worker API gateway, with self-contained map/UI assets (zero runtime CDN dependencies) and defensive HTTP headers (`public/_headers`).
- **🔐 Hardened Authentication & Session Security (Better Auth):**
  - **Out-of-Band CLI Admin Bootstrap & Zero Public Signup:** Public self-registration (including first-use web setup and uninvited Google sign-ins) is permanently disabled even on an empty database. Initial root administrators on new environments are bootstrapped out-of-band via authenticated Wrangler CLI (`node scripts/bootstrap_admin.mjs <email> --remote`).
  - **First-Party `HttpOnly` Cookie Sessions:** Powered by **Better Auth** on D1 (`worker/src/auth.ts`) behind a same-origin Cloudflare Pages Function `/api/*` Service Binding proxy (`functions/api/[[path]].ts`, with public `workers_dev` disabled), eliminating `localStorage` bearer tokens. Every request validates the session cookie against live D1 `session` and `user` tables with exact-origin CSRF enforcement and immediate revocation on suspension, demotion, password reset, or deletion.
  - **Mandatory MFA on All Roles (Passkeys & Offline QR TOTP 2FA) + Optional Google SSO:** Every account (`penpal`, `viewer`, `penpal_coordinator`, `analyst`, `admin`) must enroll either a 1-click **WebAuthn Passkey** (Touch ID / Face ID / Windows Hello / YubiKey) or **Authenticator App 2FA (TOTP)** (rendered via an offline local SVG QR code with recovery backup codes) before accessing any data or admin endpoint (`403 MFA_ENROLLMENT_REQUIRED`), plus optional Sign in with Google when `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` are configured.
  - **10-Minute Step-Up Re-Authentication & Hashed Fragment Invites:** High-risk admin mutations (database reset, category deletion, creating/inviting/promoting/demoting/suspending an `admin`, terminating an `admin` session, user deletion, and credential/password resets) enforce a 10-minute session freshness window with in-place verification (`POST /api/auth/step-up`). Invite tokens are stored as `SHA-256` hashes, shared via URL fragments (`/#invite=...`), and stripped from browser history on load; passwords use Web Crypto PBKDF2-SHA256 (100k iterations) with Better Auth D1 rate limiting.
- **🛡️ Strict Role-Based Access Control (RBAC):**
  - **Admin:** Full access via the **🛡️ Admin** tab — invite/manage users (auto-ending active penpal matches on suspend/delete/move-to-viewer), inspect/terminate active sessions, configure the **Tracked ("Here") Facility** name & public **Maximum Capacity** (`PUT /api/admin/home-facility`, strictly admin-only), hide/unhide correspondence notes from all non-admins, delete support reports, inspect per-row staging import reports & normalized relational entities, view immutable audit logs with before/after diffs, execute 3-year retention purges, and run scoped staging/relational deletions, plus **✉️ My Penpals** if participating in outreach.
  - **Analyst:** Access to **✉️ My Penpals**, **🤝 Penpal Coord** (including **🎨 Groups** management and **Legacy Linker**), **📝 Change Reports** (review queue to approve & apply or reject penpal-submitted A#, Country of Origin, and EOIR Case Status corrections), **🔬 Analytics** (including **Module 6 Outreach Analytics** and **Module 7 Controlled Aggregate / Pseudonymized Exports**), **Origin, Destination & Facility Cleanup** (`DestinationCleanupModal`, setting capacity on canonical transfer facilities — Tracked Home Facility name & capacity remain `admin`-only), **📂 Import File** (pre-flight deduplication curation, up to 50,000 rows / 100 MB), **➕ Add Record** (responsive desktop/mobile intake with duplicate check), full editing in **📊 Spreadsheet Grid** (centered large-text editor modal) and **Detainee Profile** (**✏️ Edit** mode for all non-calculated fields), raw staging (`GET /api/records`), and bulk export (`POST /api/export`).
  - **Penpal Coordinator:** Senior non-admin role with **📈 Dashboard**, **✉️ My Penpals**, **🤝 Penpal Coord** (group-scoped: assigned in-custody roster of their group's matches, volunteer caseloads limited to their group members, a **💳 Support Reports** tab, reassigning matches within their group to registered in-group accounts only [no free-text names], audited formula-safe mailing CSV export of their group, and a read-only **🎨 Groups** tab showing their color-themed group(s) and members), outreach note / change-report / support-amount logging on in-group or own active matches, and correspondence-only edits (`Penpal`, `LocNote / Fmr. Penpal`) in **📊 Spreadsheet Grid**; no Analytics, Facility Cleanup, Change Reports review, Legacy Linker, imports, legal/booking edits, or admin access.
  - **Viewer:** Read-only access to **📈 Dashboard** (with point-in-time `asOf` cutoff, live over-capacity alert if configured, and `Current (In Custody)` / `All` card toggles) and **📊 Spreadsheet Grid** (normalized detainee profiles & detail modal); blocked (`403`) from **My Penpals**, Penpal Groups, Change Reports, Support Reports, Analytics, Facility Cleanup, exports, and all mutations.
  - **Penpal:** Dedicated volunteer role with **✉️ My Penpals** (primary tab, strictly scoped server-side to their active and former matches, showing their own group's name/color badge only, recent log notes & logged amounts summaries on each card, with outreach check-in notes, inline **💳 Log Amount** composer for Commissary / IC Solutions / Goldpass / Other support, and change reports on **current (Matched) records only**, defaulting to **In Custody**) and read-only aggregate **📈 Dashboard** charts; blocked (`403`) from Analytics, Spreadsheet Grid, Penpal Coord, Facility Cleanup, Change Reports review, exports, and unmatched records.
- **📊 Deterministic Relational Normalization & Formula Sanitization:**
  - Client-side header scanner (`xlsx@0.20.3`) detects headers across rows `0..4`, strips bare `=TODAY()` and near-today conditional `TODAY()` formulas in rolling date columns, and labels each upload as a distinct timestamped batch (`<fileName> (YYYY-MM-DD HH:MM:SS)`).
  - Worker pipeline populates raw staging (`dynamic_records`, with per-row import report outcomes and `before -> after` snapshots) alongside normalized relational tables (`detainees`, `facilities`, `facility_aliases`, `agencies`, `habeas`, `detentions`, `charges`, `legal_proceedings`, `correspondence`), sanitizing Excel cross-sheet errors (`#REF!`, `#N/A`, `"Unclear: ..."`, `0`, `FALSE`), facility match suffixes (`A#match w/...`), and A-number/prompt placeholders; classifies both origins (`came_from` + `came_from_note` via `classifyOriginText()`) and destinations (`sent_to`, `exit_outcome`, and `sent_to_note` via `classifyDestinationText()`), auto-recognizing known facilities/aliases, explicit facility-type names, US `"City, ST"` / `"City ST"`, and `"Facility (ST)"` while quarantining unrecognized text for curation in `DestinationCleanupModal`; enforces active-custody Jacket # matching and a single-concurrent-open-stay invariant; and computes `days_in_gcj` and `day_wait` (`Departure Date − Decision Date`) dynamically in SQL.
- **🎨 Light/Dark Theme & Branding:** The app header reads **Abide In Love - Database** with a subtitle (`Uplifting Immigrants - "<Quote>" - <Book Chapter:Verse>`) that rotates sequentially through 12 curated scripture verses on each page load (`src/assets/bibleQuotes.ts`, tracked via non-sensitive browser `localStorage` index `aildata_subtitle_quote_index`; collapsed by default on mobile `< 768px` with a tap-to-show toggle). A header toggle (also on the sign-in screen) switches the full app between Light (default) and Dark modes using the blue-teal two-tone theme; the choice is a per-user browser `localStorage` preference only (never stored in the database, never an auth token).
- **🔬 Advanced Analytics & Historical Census:**
  - **UI notes:** The Admin tab's *Normalized Relational Entities* card shows live clickable counts for all 9 relational tables (`detainees`, `detentions`, `charges`, `legal_proceedings`, `correspondence`, `correspondence_notes`, `facilities`, `agencies`, `habeas`), opening a server-paginated Admin Entity Inspector modal (`AdminEntityInspectorModal`) to audit grouped counts, repeats (`>1`), and raw rows. Spreadsheet cells open a centered multiline editor modal (Ctrl/Cmd+Enter saves, Esc cancels); derived columns (`Days in GCJ`, `Day Wait`, `Returned?`, `Corr. Notes`) are read-only. The Dashboard world heat map uses an 8-step red ramp on a square-root scale with a data-driven legend of count ranges and hover tooltips (country, detainee count, share).
  - Analyst / Admin workbench (not available to group-scoped Penpal Coordinators) offering cohort filters (including `Exit Outcome`), collapsible **Data Completeness & QA Scorecard**, allowlisted cross-tab pivots (sequential full-bucket ordering for 4-year `age_group` and `0–14d`…`365d+` `los_bucket`), length-of-stay (`0–14d`…`365d+`) & post-decision wait percentiles, **Facility Transfer Flows & Exit Outcomes** (with clickable exit outcome breakdown bars, facility capacity coverage & sort toggle, unmapped destination & unmapped origin note drill-downs, clickable `N with note` pills, and inline 3-tab `DestinationCleanupModal` curation), legal/charge/habeas outcomes plus an active **Post-Decision Bottleneck Watchlist** (`0–14d`…`365d+`), O(N+B) daily/weekly/monthly active census (with the Tracked Home Facility dashed capacity limit line & over-capacity spike badge when configured), **Exit Outcomes Over Time**, period comparisons, **Module 6: Outreach, Penpal Groups & Support Analytics** (`POST /api/analytics/outreach`), server-sortable paginated drill-downs (with dedicated `Came From`, `Came From Note`, `Exit / Sent To`, and `Sent To Note` columns), and **Controlled Aggregate & Pseudonymized Exports** (`POST /api/analytics/export/{aggregate,cohort}`).
- **🧹 Automated 3-Year Retention Lifecycle:**
  - Cloudflare Worker Cron Trigger (`0 3 * * *`) snapshots zero-PII active-custody daily metrics (`aggregate_rollups`, with `< 5` small-cell suppression and historical `home_max_capacity`) and zero-PII monthly summaries (`monthly_rollups`, capturing bookings, departures, exit outcomes, LOS/wait medians, 4-year age groups, demographics, penpal coverage, capacity ceiling, and aggregate support dollar totals with `< 5` suppression) and purges completed detentions older than 3 years, cascading to orphaned charges, legal proceedings, `habeas` notes, `penpal_support_reports`, `penpal_change_reports`, correspondence notes, correspondence, detainees, and raw staging rows.

---

## 👥 Security & Account Provisioning Workflow

```
+-------------------------------------------------------------------------+
| Fresh Deployment (0 Users in D1)                                        |
| -> Public self-registration & web setup are permanently disabled        |
| -> Operator runs: node scripts/bootstrap_admin.mjs <email> --remote     |
| -> Generates 24-hour one-time /#invite=... link & logs ADMIN_BOOTSTRAPPED|
+-------------------------------------------------------------------------+
                                    |
                                    v
+-------------------------------------------------------------------------+
| Active Deployment (Closed Team Access)                                  |
| -> Admins invite colleagues via /#invite=... (SHA-256 hashed in D1)     |
| -> All roles (penpal/viewer/coordinator/analyst/admin) must enroll MFA  |
| -> Destructive & admin-privilege mutations require 10-min Step-Up auth  |
+-------------------------------------------------------------------------+
```

---

## 📁 Project Structure

```text
aildata/
├── functions/
│   └── api/[[path]].ts         # Cloudflare Pages Function same-origin /api/* Service Binding proxy
├── public/
│   └── _headers                # Cloudflare Pages HTTP security headers (CSP, HSTS, X-Frame-Options, etc.)
├── src/
│   ├── assets/                 # Bundled Natural Earth 110m worldCountries.json GeoJSON & rolling header bibleQuotes.ts
│   ├── components/             # AccountSecurityModal, AdminEntityInspectorModal, AnalyticsExportModal, AnalyticsOutreachSection, DestinationCleanupModal, FacilityPickerInput, ImportReportModal, QrCodeSvg, DetaineeDetailModal, PenpalVolunteerPicker, PenpalGroupsPanel, PenpalGroupBadge, Charts, WorldHeatMap, DatePicker, IngestionReviewModal
│   ├── database/               # Cloudflare D1 schema (d1_schema.sql) and local SQLite schema (schema.sql)
│   ├── services/               # Better Auth client (authClient.ts) & cookie-authenticated API client (dataService.ts)
│   ├── theme/                  # Light/Dark two-tone deep teal / ice aqua theme tokens (colors.ts) and per-user toggle context (ThemeContext.tsx), penpal group color palette (groupColors.ts)
│   └── views/                  # DashboardView, MyPenpalsView, PenpalCoordinatorView, ChangeReportsView, AnalyticsView,
│                               # SpreadsheetView, ImportFileView, AddRecordView, AdminView, AuthView
├── worker/
│   ├── index.ts                # Cloudflare Worker API gateway (Auth, RBAC, REST endpoints, Cron Trigger)
│   └── src/
│       ├── auth.ts             # Better Auth factory (D1 Drizzle, PBKDF2, TOTP 2FA, Passkeys, Google OAuth, D1 rate limiting)
│       ├── authSchema.ts       # Drizzle SQLite schema for Better Auth tables
│       ├── normalizer.ts       # Header alias dictionary & Excel formula artifact sanitizers
│       ├── lookupResolver.ts   # Allowlisted facilities, agencies, and habeas FK resolvers
│       ├── deduplicator.ts     # Pre-flight duplicate analysis & curated ingestion commit engine
│       ├── ageGroups.ts        # Shared 4-year age-group bucket definitions & SQL builders (Under 18, 18–21…78–81, 82+, Unknown)
│       ├── analytics.ts        # Multi-dimensional cohort pivot, LOS, facility flow, bottleneck, QA, and drill-down engine
│       ├── analyticsTimeSeries.ts # Sweep-line historical census, net-flow, exit outcomes over time, and period comparison engine
│       ├── analyticsOutreach.ts # Module 6 outreach speed, check-in freshness, penpal group coverage & monthly support trends
│       ├── analyticsExport.ts  # Formula-safe aggregate (optional <5 suppression) & pseudonymized/full cohort CSV/JSON exports
│       ├── penpalGroups.ts     # Penpal group palette/validation & coordinator group-scope SQL helpers
│       ├── auditLogger.ts      # Immutable audit_logs writer with CF-Connecting-IP & 4 KB metadata cap
│       ├── entityInspector.ts  # Allowlisted, bounded Admin entity counts, repeats (>1) & row inspector
│       └── retention.ts        # 3-year retention purge & <5-suppressed aggregate_rollups / monthly_rollups snapshot engine
├── migrations/                 # D1 SQL migrations (0002_ through 0030_*.sql)
├── scripts/                    # deploy_prod.sh, deploy_pages.sh, bootstrap_admin.mjs, test_ci.sh, test suites & generators
├── App.tsx                     # Root application shell & role-aware tab navigation
├── wrangler.toml               # Cloudflare Workers, nodejs_compat, D1 database binding, and Cron triggers
├── .dev.vars.example           # Local Worker dev secrets template (BETTER_AUTH_SECRET, BETTER_AUTH_URL, ALLOW_LOCALHOST_CORS)
├── ORGANIZATION_GUIDE.md       # Plain-English design & governance guide for non-profit leaders
├── SECURITY_REVIEW.md          # Security architecture, audit controls, and Cloudflare hardening guide
├── TECHNICAL_ARCHITECTURE.md   # Technical architectural & API specification
└── DEPLOYMENT_GUIDE.md         # Deployment playbook for D1, Workers, Secrets, and Pages
```

---

## 🔌 API Endpoints Summary

| Method & Path | Minimum Role | Description |
| :--- | :--- | :--- |
| `GET /api/auth/setup-status` | Public | Returns `{ googleEnabled }` based on Google OAuth configuration |
| `GET /api/auth/me` | Authenticated | Returns live authenticated user profile (incl. `name`, `mfaEnrolled`, `passkeyCount`, `stepUpVerifiedAt`) from `HttpOnly` cookie |
| `PATCH /api/auth/profile` | Authenticated + MFA (All 5 roles) | Updates caller's own friendly display name, syncs their already-linked active penpal matches (`USER_DISPLAY_NAME_UPDATED`) |
| `/api/auth/*` (Better Auth) | Public / Session | Better Auth endpoints for email sign-in, sign-out, TOTP 2FA, Passkeys, Google OAuth, and session revocation |
| `POST /api/auth/step-up` | Authenticated + MFA | Re-verifies current password (`5 / 15m` rate limit) to refresh the 10-minute Step-Up window (`STEP_UP_VERIFIED`) |
| `POST /api/auth/register` | **Admin** (+ Step-Up for `admin`) | Direct admin-only account creation (min 8-char password, optional display name); initial admin bootstrapped out-of-band via `scripts/bootstrap_admin.mjs` |
| `POST /api/auth/invite` | **Admin** (+ Step-Up for `admin`) | Generates a 7-day activation link (stored as SHA-256 hash; shared as `/#invite=...`; optional display name) |
| `GET /api/auth/invite/:token` | Public | Validates an invitation token (SHA-256 lookup) and returns pre-filled email, display name, and role |
| `POST /api/auth/activate` | Public | Allows invited users to set their display name and password (>= 8 chars), activate account, and receive an `HttpOnly` session cookie |
| `GET /api/admin/users` | **Admin** | Lists all team accounts with display names, roles, statuses, last login, 2FA/Passkey/Google badges, and active session counts |
| `GET /api/admin/sessions` | **Admin** | Lists non-expired active sessions across all users (or `?userId=`) with device/IP/timestamp metadata (tokens never returned) |
| `POST /api/admin/sessions/terminate` | **Admin** (+ Step-Up for `admin` sessions) | Selectively or bulk-terminates 1–100 active sessions (`ADMIN_SESSIONS_TERMINATED`) |
| `GET /api/admin/audit-logs` | **Admin** | Lists immutable security/edit audit logs (bounded pagination `1..500`, optional `?action=` or category `?actions=A,B,...`, plus live `actionCounts`) |
| `GET /api/admin/entities/:table` | **Admin** | Paginated (`1..100`) grouped counts, repeats (`?repeatsOnly=true`), and raw rows for allowlisted normalized tables |
| `GET /api/admin/rollups/status` | **Admin** | Returns zero-PII archive health summary for `aggregate_rollups` (daily count & date span) and `monthly_rollups` (monthly count & month span) |
| `PUT /api/admin/home-facility` | **Admin** | Renames or designates the canonical tracked ("Here") facility (`facilities.is_home = 1`, defaulting to `"This Facility"`) and sets/clears its public `maxCapacity` (`HOME_FACILITY_UPDATED`) |
| `PATCH /api/admin/correspondence-notes/:noteId` | **Admin** | Hides or unhides a correspondence note from all non-admin roles with optional admin-only reason (`CORRESPONDENCE_NOTE_HIDDEN` / `CORRESPONDENCE_NOTE_UNHIDDEN`) |
| `GET /api/admin/import-reports/:category` | **Admin** | Per-row staging import report stored on `dynamic_records` (outcome/run filters, search, pagination `1..200`, formula-safe audited CSV export) |
| `PATCH /api/admin/users/:id/name` | **Admin** | Updates any user's friendly display name and syncs their already-linked active penpal matches (`ADMIN_USER_DISPLAY_NAME_UPDATED`) |
| `PATCH /api/admin/users/:id/role` | **Admin** (+ Step-Up for `admin`) | Promotes/demotes user (`admin`, `analyst`, `penpal_coordinator`, `viewer`, `penpal`), revokes active sessions, auto-ends active penpal matches if moved to `viewer`, last-admin guard |
| `PATCH /api/admin/users/:id/status` | **Admin** (+ Step-Up for `admin`) | Suspends/reactivates account, revokes active sessions & pending invites, auto-ends active penpal matches and removes penpal group memberships on suspend, self/sole-admin safeguards |
| `POST /api/admin/users/:id/unlock` | **Admin** | Clears 2FA lockout and auth/step-up D1 rate-limit buckets (`ACCOUNT_UNLOCKED`) |
| `POST /api/admin/users/:id/reset-invite` | **Admin** (+ Step-Up) | Issues a fresh hashed activation link and revokes passwords, OAuth accounts, passkeys & sessions (`INVITE_RESET`) |
| `POST /api/admin/users/:id/password` | **Admin** (+ Step-Up) | Direct password reset (>= 8 chars) and session revocation (`PASSWORD_RESET`) |
| `DELETE /api/admin/users/:id` | **Admin** (+ Step-Up) | Auto-ends active penpal matches then permanently deletes user account with self/sole-admin protections (`USER_DELETED`) |
| `GET /api/records/categories` | **Analyst+** (blocked for `penpal`, `viewer`, & `penpal_coordinator`) | Returns newest-first import batch breakdown with staging/relational counts, `latestImportedAt`, `runCount`, and per-run `runs[]` summaries |
| `GET /api/detainees` | All roles (`penpal` & `penpal_coordinator` scoped) | Returns paginated normalized detainees (`limit` `1..1000`); `?search=` matches profile, stay, legal, correspondence, and exact/partial detainee IDs (`det_...`, RBAC-scoped); `penpal` unconditionally scoped to own active/former matches; `penpal_coordinator` additionally scoped server-side to detainees actively matched to members of their group(s) (with `penpal`-level isolation on `?myMatches=true`); `?myMatches=true` (ignored for `viewer`; skippable via `?includeRecent=false`) also attaches each card's last 3 visible correspondence notes (`recent_notes`) and last 3 own-scoped support reports (`recent_support_reports`, `support_report_count`); coordinator/analyst/admin support `?myMatches=true` plus custody, penpal & `?groupId=` filters |
| `GET /api/detainees/:id` | All roles (`penpal` & `penpal_coordinator` scoped) | Returns full master-detail relational profile, correspondence history & check-in notes (`404` on unmatched IDs for `penpal` or out-of-group/unmatched IDs for `penpal_coordinator`; coordinator's own out-of-group matches receive `penpal`-level isolation) |
| `POST /api/detainees/:id/correspondence-notes` | **Penpal** (active match) / **Coordinator+** (coordinators: in-group or own active matches only, `404` otherwise) | Logs dated correspondence check-in note (`CORRESPONDENCE_NOTE_ADDED`) |
| `POST /api/detainees/:id/change-reports` | **Penpal** (active match) / **Coordinator+** (coordinators: in-group or own active matches only, `404` otherwise) | Submits a pending A#, Country of Origin, or EOIR Case Status change report (`CHANGE_REPORT_SUBMITTED`) |
| `GET /api/change-reports` | **Penpal** / **Coordinator** (own) / **Analyst+** (all) | Lists pending/reviewed change reports with live current values & status counts; `penpal` and `penpal_coordinator` see own submissions only with reviewer emails, IDs, and internal `review_note` redacted (`viewer` blocked) |
| `POST /api/change-reports/:id/review` | **Analyst** / **Admin** | Approves (normalizes & atomically applies to D1) or rejects a pending change report (`CHANGE_REPORT_APPROVED` / `CHANGE_REPORT_REJECTED`) |
| `POST /api/detainees/:id/support-reports` | **Penpal** (active match) / **Coordinator+** (coordinators: in-group or own active matches only, `404` otherwise) | Logs a Commissary / IC Solutions / Goldpass / Other dollar amount & date report (`SUPPORT_REPORT_SUBMITTED`) |
| `GET /api/support-reports` | **Penpal** (own) / **Coordinator+** (all; coordinators limited to their group(s)) | Lists support reports with grand total & per-product totals (`viewer` blocked) |
| `DELETE /api/support-reports/:id` | **Admin** | Deletes a support report (`SUPPORT_REPORT_DELETED`) |
| `GET /api/stats` | All roles | Returns aggregate-only server-side SQL analytics (supports `?asOf=YYYY-MM-DD`, zero individual PII), configured `homeFacility` name/capacity for over-capacity alerts, and live row counts for all normalized relational tables |
| `GET /api/records` | **Analyst** | Returns paginated raw staging snapshots (`limit` `1..500`, optional `?category=`) |
| `PATCH /api/detainees/:id` | **Coordinator** (corr-only) / **Analyst+** | `penpal_coordinator` (in-group detainees only; may only assign members of their group(s)) edits `penpal`/`penpal_user_id`/`loc_note` only; `analyst`/`admin` edit all fields with strict calendar-date (`book_date_gcj`, `departure_date`, `decision_date`), integer (`age` `1..120`, `days_prior_facility` `0..36,500`), and canonical-facility confirmation (`came_from`, `sent_to`, emitting `FACILITY_CREATED` when confirmed) guards |
| `GET /api/penpal-groups` | **Non-viewer** (role-scoped) | Lists color-themed penpal groups: `admin`/`analyst` see all with members; `penpal_coordinator` sees only groups they belong to (with members); `penpal` sees only their own group's name/color (never the roster) |
| `POST /api/penpal-groups` | **Analyst+** | Creates a group (`name`, `color` ∈ blue/orange/green/purple/red/teal/pink/yellow; `409` on duplicate name; audited `PENPAL_GROUP_CREATED`) |
| `PATCH /api/penpal-groups/:id` | **Analyst+** | Renames/recolors a group (`PENPAL_GROUP_UPDATED`) |
| `DELETE /api/penpal-groups/:id` | **Analyst+** | Deletes a group and its memberships; matches/notes untouched (`PENPAL_GROUP_DELETED`) |
| `POST /api/penpal-groups/:id/members` | **Analyst+** | Adds a `penpal`/`penpal_coordinator` (`{ userId }`); a penpal is moved out of any previous group (`PENPAL_GROUP_MEMBER_ADDED`) |
| `DELETE /api/penpal-groups/:id/members/:userId` | **Analyst+** | Removes a member (`PENPAL_GROUP_MEMBER_REMOVED`) |
| `GET /api/penpals/volunteers` | **Coordinator+** (group-scoped for `penpal_coordinator`) | Active penpal-eligible user directory (`penpal` sorted first; coordinator/analyst/admin below; `viewer` excluded) with caseloads, `groupIds`, unlinked legacy names (`analyst`/`admin` only; omitted for group-scoped coordinators), and coverage summary |
| `POST /api/penpals/link-legacy` | **Analyst+** | Batch-links legacy free-text penpal names to an active non-viewer user account (`PENPAL_ACCOUNT_LINKED`) |
| `POST /api/penpals/export` | **Coordinator+** (group-scoped for `penpal_coordinator`) | Audited, formula-safe CSV export (including `Came From`, `Came From Note`, `Exit Outcome`, `Sent To`, `Sent To Note`, and `Penpal Group` columns) of scoped penpal/mailing rosters with optional volunteer & `groupId` filters (`PENPAL_ROSTER_EXPORTED`) |
| `GET /api/facilities` | **Analyst+** | Lists canonical `facilities` (with `isHome`, `maxCapacity`, and saved `aliases`) for `FacilityPickerInput` autocomplete in direct-edit forms |
| `GET /api/facilities/unmapped` | **Analyst+** | Lists grouped unrecognized `detentions.sent_to_note` destinations (`sent_to IS NULL AND exit_outcome IS NULL`) and unreviewed `detentions.came_from_note` origins (`came_from IS NULL AND came_from_note_reviewed = 0`) alongside canonical `facilities` (incl. optional `maxCapacity`) & saved `facility_aliases` |
| `PATCH /api/facilities/:id` | **Analyst+** (**Admin** only for Home Facility) | Sets or clears a canonical facility's publicly known `maxCapacity` (`1..1,000,000` or `null`; audited as `FACILITY_CAPACITY_UPDATED`; `403` for non-admins on `is_home = 1`) |
| `POST /api/facilities/resolve-unmapped` | **Analyst+** | Bulk-attributes an unmapped destination (`direction: 'sent_to'`) or unmapped origin (`direction: 'came_from'`) string into a facility (existing or new, with optional public `maxCapacity` on new facilities), optional `exit_outcome` (for `sent_to`), editable note (`sent_to_note` / `came_from_note`, or *Note Only* with `came_from_note_reviewed = 1`), and optional `facility_aliases` learning (`409` on collision with another active canonical facility); creating a facility or saving an alias runs a scoped auto-rescan across both unmapped destinations and unmapped origins (`FACILITY_ALIAS_CREATED` / `FACILITY_CREATED` / `DESTINATION_OUTCOME_ATTRIBUTED`) |
| `POST /api/facilities/reapply-unmapped` | **Analyst+** | Manually re-runs full deterministic facility/alias matching, explicit facility-type names, `"City, ST"` / `"City ST"` / `"Facility (ST)"` recognition, & compound note splitting across all remaining unmapped `detentions.sent_to_note` and `detentions.came_from_note` rows (`DESTINATION_UNMAPPED_REAPPLIED`) |
| `POST /api/facilities/merge` | **Analyst+** | Atomically merges/splits a duplicate or legacy compound `facilities` row into a canonical target across `came_from`, `sent_to`, and `facility_aliases`, preserving optional `extractedNote` on both `sent_to_note` and `came_from_note`, carrying over `source.max_capacity` when target capacity is unset, optional `exitOutcome`, opt-in alias saving (`409` on collision), and scoped auto-rescan (blocks merging away `is_home = 1` with `400`; `FACILITY_MERGED`) |
| `POST /api/facilities/:id/convert-to-outcome` | **Analyst+** | Converts a legacy non-facility row in `facilities` (e.g. `"Released"`) into `exit_outcome` + optional editable `sent_to_note` across `detentions.sent_to` (blocks `is_home = 1` with `400`; `FACILITY_CONVERTED_TO_OUTCOME`) |
| `POST /api/facilities/:id/unmap` | **Analyst+** | Lossless unmap requiring `{ confirm: true }` (`unmapSentTo`, `unmapCameFrom`): reverts `sent_to` stays to Unmapped Destinations (`sent_to = NULL`, `exit_outcome = NULL`, facility name preserved in `sent_to_note`) and/or `came_from` stays to Unmapped Origins (`came_from = NULL`, `came_from_note_reviewed = 0`, facility name preserved in `came_from_note`). Removes aliases & deletes the `facilities` row only when zero references remain and `is_home = 0` (`400` on zero-ref `is_home = 1`; `FACILITY_UNMAPPED`) |
| `POST /api/facilities/:id/aliases/remove` | **Analyst+** | Removes a single saved alias from `facility_aliases` without altering existing stays (`FACILITY_ALIAS_REMOVED`) |
| `POST /api/records/analyze` | **Analyst** | Pre-flight deduplication analysis (up to 50,000 rows / 100 MB) |
| `POST /api/records/commit` | **Analyst** | Curated ingestion commit with detention ownership verification, single-open-stay invariant, validated `penpal_user_id` & verified-email penpal auto-linking (up to 50,000 combined rows / 100 MB) |
| `POST /api/records/batch` | **Analyst** | Batch-ingests rows into raw staging and normalized relational tables with validated `penpal_user_id` & verified-email penpal auto-linking (up to 50,000 rows / 100 MB) |
| `POST /api/export` | **Analyst** | Bulk exports up to 1,000 rows (audit-logged `DATA_EXPORTED`) |
| `GET /api/analytics/options` | **Analyst+** | Distinct filter dropdown values for Advanced Analytics & Add Record autocomplete |
| `POST /api/analytics/summary` | **Analyst+** | Cohort KPIs, allowlisted cross-tab pivot, LOS/post-decision wait percentiles, facility flows, legal/charge breakdowns |
| `POST /api/analytics/drilldown` | **Analyst+** | Deterministically paginated detainee drill-down with allowlisted full-slice sorting (`sortBy`, `sortOrder`) |
| `POST /api/analytics/timeseries` | **Analyst+** | Daily/weekly/monthly active census (with Home Facility capacity ceiling line & over-capacity spike detection when `is_home = 1` has `max_capacity` set), net-flow bookings vs. departures, exit outcomes over time, and repeat bookings |
| `POST /api/analytics/compare` | **Analyst+** | Side-by-side custom date window comparison with metric deltas |
| `POST /api/analytics/outreach` | **Analyst+** | Cohort-scoped (`Current` / `Left Facility` / `All Stays` + global filters) first-time penpal match speed percentiles (excluding records with former penpal history), unmatched departures, Matched check-in freshness (excluding admin-hidden notes for non-admins), Penpal Group coverage balance, and 12-month support spending trends |
| `POST /api/analytics/export/aggregate` | **Analyst+** | PII-stripped, formula-safe aggregate CSV/JSON export with default-on primary `<5` and complementary small-cell suppression across both UI and API (`ANALYTICS_AGGREGATE_EXPORTED`) |
| `POST /api/analytics/export/cohort` | **Analyst+** | Formula-safe filtered cohort CSV/JSON export (up to 10,000 rows) in **Pseudonymized** (`subj_<8hex>`, notes/PII stripped) or **Full Internal PII** mode (`ANALYTICS_PSEUDONYMIZED_EXPORTED` / `ANALYTICS_COHORT_EXPORTED`) |
| `DELETE /api/records/category/:cat` | **Admin** (+ Step-Up) | Scoped import batch deletion (`X-Confirm-Destructive: true`; `?scope=staging\|relational\|all`, optional `&runId=<import_run_id\|legacy>`) |
| `DELETE /api/records` | **Admin** (+ Step-Up) | Scoped database reset (`X-Confirm-Destructive: true`; `?scope=staging\|relational\|all`; preserves permanent anonymous rollups by default unless `&includeRollups=true`; re-seeds default `"This Facility"` `is_home = 1` row when `facilities` is cleared) |
| `POST /api/maintenance/purge` | **Admin** | Triggers 3-year retention rollup and cascading ephemeral purge on demand |

---

## 🚀 Getting Started

### Local Verification & Typechecking
```bash
npx tsc --noEmit          # Fast TypeScript compilation check
npm run build:web         # Production static web export verification
./scripts/test_ci.sh      # Combined local CI check
```

### Local Development (Offline with Local D1)
1. Copy `.dev.vars.example` to `.dev.vars` and set a random `>= 32`-char `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL=http://localhost:8787`, and `ALLOW_LOCALHOST_CORS=true`.
2. Initialize local D1 schema:
   ```bash
   npx wrangler d1 execute aildata-db --local --file=./src/database/d1_schema.sql
   ```
3. Start the local Worker API (`http://localhost:8787`) and Expo Web (`http://localhost:8081`):
   ```bash
   npx wrangler dev worker/index.ts --local
   EXPO_PUBLIC_API_BASE_URL="http://localhost:8787" npm run web
   ```
   Open the app at `http://localhost:8081` (not `127.0.0.1` or a LAN IP) so WebAuthn Passkeys match `rpID: "localhost"`.

---

## ☁️ Cloudflare Deployment

For full deployment instructions, see [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md).

1. **Provision Required Worker Secrets (`BETTER_AUTH_SECRET` >= 32 chars & `BETTER_AUTH_URL`):**
   ```bash
   openssl rand -hex 32 | npx wrangler secret put BETTER_AUTH_SECRET
   printf '%s' 'https://aildata-web.pages.dev' | npx wrangler secret put BETTER_AUTH_URL
   ```
2. **Deploy Database Schema (fresh DB) or Incremental Migrations:**
   ```bash
   npx wrangler d1 execute aildata-db --remote --file=./src/database/d1_schema.sql
   ```
3. **Bootstrap Initial Root Admin (fresh DB only):**
   ```bash
   node scripts/bootstrap_admin.mjs admin@example.org --remote
   ```
4. **Deploy Worker API & Cloudflare Pages Web Frontend:**
   ```bash
   ./scripts/deploy_prod.sh
   ```

---

## 📄 License

This project is licensed under the [MIT License](LICENSE).
