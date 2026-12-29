# Module 7: Audit-Logged Aggregate & Controlled Cohort Exports

> **Status: Implemented.** Implemented in `worker/src/analyticsExport.ts`, mounted at `POST /api/analytics/export/aggregate` and `POST /api/analytics/export/cohort` in `worker/index.ts` (`analyst` and `admin` only), and exposed in `src/components/AnalyticsExportModal.tsx` (launched from `AnalyticsView.tsx` and the Cohort Drill-Down Modal).

## 1. Purpose & Motivation
Analysts and administrators working in the **Analytics** tab (`src/views/AnalyticsView.tsx`) frequently need to share findings with legal teams, partner organizations, oversight bodies, or researchers. Legacy `POST /api/export` (`worker/index.ts`, restricted to `analyst` and `admin`) only dumps raw unfiltered tables (`LIMIT 1000`) with full PII rather than filtered/anonymized analytics exports.

This document describes **Module 7: Controlled Aggregate & Filtered Cohort Exports**, providing **PII-stripped aggregate exports** for safe public/partner reporting alongside **strictly audited, RBAC-gated cohort exports** for internal casework.

---

## 2. Export Modes & Access Controls

| Export Mode | Contents | Allowed Roles | PII Included? | Audit Action |
| :--- | :--- | :--- | :--- | :--- |
| **Aggregate Summary Export (CSV / JSON)** | Pivot matrix, LOS percentiles/buckets, facility transfer counts, charge frequencies, judge outcomes (counts & percentages only) | `analyst`, `admin` | **No** (PII-stripped) | `ANALYTICS_AGGREGATE_EXPORTED` |
| **Filtered Cohort Export (CSV / JSON)** | Row-level detainee/detention records matching the active `AnalyticsFilter` + optional drill-down slice | `analyst`, `admin` | **Yes** (or Pseudonymized) | `ANALYTICS_COHORT_EXPORTED` |
| **Pseudonymized Cohort Export (CSV / JSON)** | Row-level matching stays (capped at 10,000 rows) with `name`, `jacket_number`, and `ice_case_number` replaced by a per-export salted SHA-256 ID (`subj_<8hex>`), exact age bucketed to 4-year `age_group` brackets (`Under 18`, `18–21`…`78–81`, `82+`, `Unknown`), `habeas_notes`/`penpal` reduced to `Yes`/`No`, and free-text notes stripped | `analyst`, `admin` | **Stripped / Hashed** | `ANALYTICS_PSEUDONYMIZED_EXPORTED` |

### Small-Cell & Complementary Suppression (Privacy Guard for Aggregate Exports)
- Enabled by default on aggregate exports, **"Suppress small cells (< 5)"** masks counts `1–4` as `<5` **and** applies complementary suppression (`suppressed`) to the next-smallest cell whenever a breakdown, binary split, or pivot row/column contains a single hidden cell, preventing readers from subtracting visible numbers from totals to reconstruct rare intersections.

---

## 3. Implemented API Contract

| Method & Path | Minimum Role | Description |
| :--- | :--- | :--- |
| `POST /api/analytics/export/aggregate` | `analyst` | Accepts `{ filter, rowDim, colDim, format: 'csv' \| 'json', suppressSmallCells?: boolean }`. Returns downloadable CSV/JSON of Modules 1–4 summaries (including Exit Outcomes and the Post-Decision Bottleneck Watchlist) with `Content-Disposition: attachment`. |
| `POST /api/analytics/export/cohort` | `analyst` | Accepts `{ filter, slice, format: 'csv' \| 'json', redactionMode: 'full' \| 'pseudonymized', reason?: string }`. Returns matching cohort rows (capped at 10,000 rows) with `Content-Disposition`, `X-Export-Row-Count`, and `X-Export-Truncated` headers exposed via `Access-Control-Expose-Headers`. |

### CSV Formula Injection Defense (Critical Security Requirement)
- Because exported CSVs are opened in Excel / LibreOffice Calc, **every string cell starting with `=`, `+`, `-`, `@`, `\t`, or `\r` MUST be neutralized** (prefixed with a leading single quote `'` inside RFC 4180 quotes) to prevent CSV/DDE formula injection attacks from untrusted spreadsheet fields (`charges`, `habeas_notes`, `name`, `penpal`).

### Mandatory Immutable Audit Metadata
Every export call writes an immutable `audit_logs` record capturing:
- `actor_id`, `actor_email`, `ip_address`, `created_at`
- `action` (`ANALYTICS_AGGREGATE_EXPORTED` / `ANALYTICS_COHORT_EXPORTED` / `ANALYTICS_PSEUDONYMIZED_EXPORTED`)
- `metadata`: `{ format, redactionMode, suppressSmallCells, filter, slice, rowCount, reason }`
- Never logs raw exported PII inside `audit_logs.metadata`.

---

## 4. UX Integration in `AnalyticsView.tsx`
- An **⬇️ Export** button in the Analytics Workbench header and inside the **Cohort Drill-Down Modal** opens `src/components/AnalyticsExportModal.tsx`:
  - **Export Aggregate Report (Safe / No PII):** CSV or JSON + `Suppress counts < 5` toggle (enabled by default in both UI and API).
  - **Export Matching Cohort:** Choose `Pseudonymized (Recommended for sharing)` or `Full Record (Internal PII)` + optional export justification note (recorded in `audit_logs`).
- Legacy `POST /api/export` in `worker/index.ts` is already restricted to `analyst` and `admin` roles (`403` for `penpal`, `viewer`, and `penpal_coordinator`).

---

## 5. Implementation Summary
- **Backend:** `worker/src/analyticsExport.ts` implements RFC 4180 formula-safe CSV serialization (`escapeSafeCsvCell`), per-export salted SHA-256 pseudonymization (`subj_<8hex>`), `buildAggregateAnalyticsExport()` (with default-on primary `<5` and iterative complementary small-cell suppression enforced across both UI and API), and `buildCohortAnalyticsExport()` (up to 10,000 rows in `pseudonymized` or `full` mode).
- **Routes & Auditing:** `POST /api/analytics/export/aggregate` and `POST /api/analytics/export/cohort` in `worker/index.ts` enforce `canAccessAnalytics(authUser.role)` (`analyst` | `admin`) and log `ANALYTICS_AGGREGATE_EXPORTED`, `ANALYTICS_PSEUDONYMIZED_EXPORTED`, and `ANALYTICS_COHORT_EXPORTED` (without logging exported PII).
- **Frontend & Admin:** `src/components/AnalyticsExportModal.tsx` is accessible from the `AnalyticsView` header and Cohort Drill-Down Modal; all 3 export actions are filterable in `AdminView.tsx` Audit Logs.
