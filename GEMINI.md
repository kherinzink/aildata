# Project Instructions & AI Efficiencies: Aildata

## 1. Fast Local Validation & Tooling Workflows
- **Token-Efficient Automation Scripts (`scripts/`):** To avoid burning tokens on manual multi-step commands, always run the dedicated automation scripts:
  - **Local CI & Validation:** `./scripts/test_ci.sh` (runs type checking and static web export).
  - **Production Deployment:** `./scripts/deploy_prod.sh` (runs type check, web export with `public/_headers`, Cloudflare Worker deploy, and Cloudflare Pages static deploy).
- **Type Checking (Fastest Check):** Always run `npx tsc --noEmit` to validate TypeScript changes across both frontend and worker.
- **Web Export Validation:** Run `npm run build:web` (`npx expo export --platform web`) to verify bundling without launching persistent web servers.
- **Package Installation Rule:** ALWAYS use `npx expo install <package>` instead of `npm install` or `yarn add` to ensure packages match Expo SDK 58 compatibility matrix (except SheetJS `xlsx` official tarball).
- **Avoid Blocking Dev Servers:** Do NOT execute persistent foreground commands (`npx expo start`, `wrangler dev`) during automated checks. For local testing, use static exports or background processes.
- **Local D1 Emulation & Dev Secrets:**
  - Local `wrangler dev` requires a gitignored `.dev.vars` file with `BETTER_AUTH_SECRET` (`>= 32` chars), `BETTER_AUTH_URL=http://localhost:8787`, and `ALLOW_LOCALHOST_CORS=true` (see `.dev.vars.example`).
  - When testing D1 queries or migrations locally, use `--local`:
    `npx wrangler d1 execute aildata-db --local --command="<SQL>"`
    `npx wrangler d1 execute aildata-db --local --file=<path-to-sql>`

## 2. AI Context & Search Efficiencies
- **Ignore High-Noise Directories:** Never search inside or read from:
  - `node_modules/`
  - `.expo/`
  - `dist/`
  - `.wrangler/`
  - `aildata.db` (binary SQLite file, untracked & gitignored)
- **Targeted View Reads:** `DashboardView.tsx` (~970 lines), `SpreadsheetView.tsx` (~1,010 lines), `AnalyticsView.tsx` (~2,460 lines), and `AdminView.tsx` (~2,530 lines) are large. Use surgical `StartLine`/`EndLine` reads or grep rather than loading entire files repeatedly.

## 3. Codebase Architecture Boundaries & Reference
- **Frontend Code:** Lives in `App.tsx`, `src/theme/` (`colors.ts`, `ThemeContext.tsx` — Light/Dark two-tone `#1c576d` / `#b4edf4` theme with blue-teal borders, per-user browser `localStorage` toggle, `WorldHeatMap` red choropleth, and dark-on-white `QrCodeSvg`), `src/views/` (`DashboardView`, `MyPenpalsView`, `PenpalCoordinatorView`, `ChangeReportsView`, `AnalyticsView`, `SpreadsheetView`, `ImportFileView`, `AddRecordView`, `AdminView`, `AuthView`), `src/components/` (including `AccountSecurityModal`, `AdminEntityInspectorModal`, `ImportReportModal`, `DetaineeDetailModal`, `PenpalVolunteerPicker`, `QrCodeSvg`), `src/assets/`, and `src/services/` (`authClient.ts`, `dataService.ts`).
- **Worker / API & Proxy Code:** Lives in `worker/` (`worker/index.ts` and modular helpers `worker/src/*.ts`: `auth.ts`, `authSchema.ts`, `normalizer.ts`, `lookupResolver.ts`, `deduplicator.ts`, `analytics.ts`, `analyticsTimeSeries.ts`, `auditLogger.ts`, `entityInspector.ts`, `retention.ts`) and `functions/api/[[path]].ts` (Cloudflare Pages Service Binding proxy).
- **Database Schemas & Migrations:** SQL definitions live in `src/database/` (`d1_schema.sql`, `schema.sql`) and `migrations/` (`0002_` through `0024_*.sql`).
- **Security Headers:** Cloudflare Pages headers live in `public/_headers` (copied to `dist/_headers`).
- **Session & Auth Abstraction:** All auth and API interactions in the frontend MUST pass through `src/services/authClient.ts` and `src/services/dataService.ts` using first-party `HttpOnly` cookies (`credentials: 'include'`) — never store auth tokens in `localStorage`.
- **Relational vs. Dynamic Separation:**
  - Raw imports are stored as category snapshots in `dynamic_records`.
  - Normalized records belong to `detainees` -> `detentions` (FKs to `facilities`, `agencies`) -> `charges`, `legal_proceedings` (FK to `habeas`), `correspondence` (`penpal`, `penpal_user_id`, `loc_note`), `correspondence_notes`.
- **Key Test & Utility Scripts (`scripts/`):**
  - Test suites: `test_admin_entity_inspector.mjs`, `test_admin_suite.js`, `test_audit_pagination.js`, `test_datepicker_suite.js`, `test_deduplication_suite.js`, `test_inline_edit.js`, `test_penpal_roles.mjs` (penpal RBAC plus change reports, support reports, note hiding, and `jacket_number` on `detentions`), `test_separated_deletions.js`, `test_stats_metrics.js`.
  - Data generators & parsers: `generate_10k_xlsx.js`, `generate_comparison_xlsx.js`, `generate_mini_duplicates_xlsx.js`, `parse_test1_ods.py`, `inspect_ods.py`, `migrate_to_relational.py`, `import_test1_to_sqlite.py`.

## 4. API Routing & RBAC Summary
- **Public / Better Auth Routes:** `GET /api/auth/setup-status` (`{ googleEnabled }`), `GET /api/auth/me`, `PATCH /api/auth/profile` (self-service friendly display name update for all MFA-enrolled roles), Better Auth `/api/auth/*` (email sign-in, sign-out, TOTP 2FA, Passkeys, Google OAuth, sessions), `GET /api/auth/invite/:token`, `POST /api/auth/activate`. Initial root admin is bootstrapped out-of-band via `scripts/bootstrap_admin.mjs` (`POST /api/auth/register` is strictly `admin`-only). All roles require MFA (`mfaEnrolled`); `POST /api/auth/step-up` refreshes the 10-minute Step-Up window for high-risk admin mutations.
- **Penpal Routes (`penpal`):** Read-only aggregate `GET /api/stats` (Dashboard), server-side scoped `GET /api/detainees` (`?matchStatus=active|former|all`, `&custody=active|released`), `GET /api/detainees/:id` (`404` on non-matched IDs), `POST /api/detainees/:id/correspondence-notes` (current matches only; `403` on former matches), `POST /api/detainees/:id/change-reports` (current matches only: A#, Country of Origin, EOIR Case Status), own-scoped `GET /api/change-reports`, `POST /api/detainees/:id/support-reports` (current matches only: Commissary / IC Solutions / Goldpass / Other dollar amount & date), and own-scoped `GET /api/support-reports`. Blocked from `/api/records/categories`, `/api/analytics/*`, `/api/penpals/*`, `/api/export`, `PATCH /api/detainees/:id`, `POST /api/change-reports/:id/review`, and `DELETE /api/support-reports/:id`.
- **Viewer Routes (Read-only):** `GET /api/records/categories`, `GET /api/detainees`, `GET /api/detainees/:id`, `GET /api/stats`.
- **Penpal Coordinator Routes (`penpal_coordinator` | `analyst` | `admin`):** All Viewer routes plus `?myMatches=true` on `GET /api/detainees` (own **My Penpals** tab), `GET /api/analytics/options`, `POST /api/analytics/summary`, `POST /api/analytics/drilldown`, `POST /api/analytics/timeseries`, `POST /api/analytics/compare`, `GET /api/penpals/volunteers` (dedicated `penpal` sorted first, staff below; `viewer` excluded), `POST /api/penpals/link-legacy`, `POST /api/penpals/export`, `POST /api/detainees/:id/correspondence-notes`, and correspondence-only `PATCH /api/detainees/:id` (`penpal`, `penpal_user_id`, `loc_note`).
- **Analyst Routes (`analyst` | `admin`):** All Coordinator routes plus `GET /api/records`, full `PATCH /api/detainees/:id`, full `GET /api/change-reports` queue and `POST /api/change-reports/:id/review` (approve & apply / reject penpal data change reports), `POST /api/records/analyze`, `POST /api/records/commit`, `POST /api/records/batch`, `POST /api/export`.
- **Admin Routes (`admin` only):** Team invites (`POST /api/auth/invite`), audit logs (`GET /api/admin/audit-logs`), staging import reports (`GET /api/admin/import-reports/:category` — per-row outcomes, diffs, and audited CSV export), normalized entity inspector (`GET /api/admin/entities/:table` — grouped counts, repeats `>1`, raw rows), correspondence note visibility moderation (`PATCH /api/admin/correspondence-notes/:noteId` — hide/unhide notes from all non-admin roles), active session inspection & termination (`GET /api/admin/sessions`, `POST /api/admin/sessions/terminate`), user management (`GET /api/admin/users`, `PATCH /api/admin/users/:id/name`, `PATCH /api/admin/users/:id/role` [auto-ends active penpal matches if moved to `viewer`], `PATCH /api/admin/users/:id/status` [auto-ends active penpal matches on suspend], `POST /api/admin/users/:id/unlock`, `POST /api/admin/users/:id/reset-invite`, `POST /api/admin/users/:id/password`, `DELETE /api/admin/users/:id` [auto-ends active penpal matches before delete]), scoped import batch deletion (`DELETE /api/records/category/:cat?scope=staging|relational|all[&runId=...]`), scoped database reset (`DELETE /api/records?scope=staging|relational|all`), and 3-year cascading maintenance purge (`POST /api/maintenance/purge`).

## 5. Documentation & Security Enhancement Mandates
- **Documentation Updates:** Any new functionality designed or implemented must be followed up by corresponding documentation updates for the repository (e.g., updating `TECHNICAL_ARCHITECTURE.md`, `SECURITY_REVIEW.md`, or relevant documentation guides).
- **Security & Audit Enhancements:** Any code changes or new features that should be enhanced with security hardening, RBAC checks, or immutable audit logging (`audit_logs`) must be proactively brought up and incorporated.
