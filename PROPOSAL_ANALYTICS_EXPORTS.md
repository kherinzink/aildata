# Proposal: Audit-Logged Aggregate & Cohort Exports (Module 6)

> **Status: Proposed / Not Yet Implemented.** This document is a design specification for a future analytics export module. The `/api/analytics/export/*` routes below do not currently exist in `worker/index.ts`.

## 1. Purpose & Motivation
Analysts and administrators working in the **Analytics** tab (`src/views/AnalyticsView.tsx`) frequently need to share findings with legal teams, partner organizations, oversight bodies, or researchers. Today, `POST /api/export` (`worker/index.ts`, restricted to `analyst` and `admin`) only dumps raw unfiltered tables (`LIMIT 1000`) with full PII rather than filtered/anonymized analytics exports.

This proposal defines **Module 6: Controlled Aggregate & Filtered Cohort Exports**, introducing **PII-stripped aggregate exports** for safe public/partner reporting alongside **strictly audited, RBAC-gated cohort exports** for internal casework.

---

## 2. Export Modes & Access Controls

| Export Mode | Contents | Allowed Roles | PII Included? | Audit Action |
| :--- | :--- | :--- | :--- | :--- |
| **Aggregate Summary Export (CSV / JSON)** | Pivot matrix, LOS percentiles/buckets, facility transfer counts, charge frequencies, judge outcomes (counts & percentages only) | `analyst`, `admin` | **No** (PII-stripped) | `ANALYTICS_AGGREGATE_EXPORTED` |
| **Filtered Cohort Export (CSV / JSON)** | Row-level detainee/detention records matching the active `AnalyticsFilter` + optional drill-down slice | `analyst`, `admin` (configurable: optional admin-only policy toggle) | **Yes** (or Pseudonymized) | `ANALYTICS_COHORT_EXPORTED` |
| **Pseudonymized Cohort Export (CSV / JSON)** | Row-level matching stays with `name`, `jacket_number`, `ice_case_number`, `penpal`, and `habeas_notes` replaced by a per-export deterministic hash (`subj_<8hex>`) | `analyst`, `admin` | **Stripped / Hashed** | `ANALYTICS_PSEUDONYMIZED_EXPORTED` |

### Small-Cell Suppression (Optional Privacy Guard for Aggregate Exports)
- For public-facing aggregate exports, provide an opt-in **"Suppress cells < 5"** checkbox that masks counts `1–4` as `<5` to prevent re-identification of individuals in sparse cross-tab intersections (e.g., rare country × rare facility × age group).

---

## 3. Proposed API Contract

| Method & Path | Minimum Role | Description |
| :--- | :--- | :--- |
| `POST /api/analytics/export/aggregate` | `analyst` | Accepts `{ filter, rowDim, colDim, format: 'csv' \| 'json', suppressSmallCells?: boolean }`. Returns downloadable CSV/JSON of Modules 1–4 summaries with `Content-Disposition: attachment`. |
| `POST /api/analytics/export/cohort` | `analyst` | Accepts `{ filter, slice, format: 'csv' \| 'json', redactionMode: 'full' \| 'pseudonymized', reason?: string }`. Streams matching cohort rows (capped/chunked safely within Worker CPU & memory limits). |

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
- Add an **⬇️ Export** button in the Analytics Workbench header and inside the **Cohort Drill-Down Modal**:
  - **Export Aggregate Report (Safe / No PII):** CSV or JSON + optional `Suppress counts < 5` toggle.
  - **Export Matching Cohort:** Choose `Pseudonymized (Recommended for sharing)` or `Full Record (Internal PII)` + optional export justification note (recorded in `audit_logs`).
- Legacy `POST /api/export` in `worker/index.ts` is already restricted to `analyst` and `admin` roles (`403` for `penpal`, `viewer`, and `penpal_coordinator`).

---

## 5. Phased Delivery Estimate
1. **Phase 6A:** RFC 4180 CSV serializer with formula-injection neutralization + `POST /api/analytics/export/aggregate` (with optional `<5` cell suppression) + audit logging.
2. **Phase 6B:** `POST /api/analytics/export/cohort` supporting `pseudonymized` and `full` modes + mandatory audit logging.
3. **Phase 6C:** Frontend export modal in `AnalyticsView.tsx` and Drill-Down Modal + Admin audit log badges for export actions.
