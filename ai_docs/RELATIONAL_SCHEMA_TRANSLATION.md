# Relational Database Schema & Column Translation Reference

This document details how raw spreadsheet columns (such as GCJ / `VSTACK` Excel/ODS exports) translate and normalize into the relational Cloudflare D1 SQLite database schema for **Aildata** (`worker/src/normalizer.ts` and `worker/src/lookupResolver.ts`).

---

## 1. Entity-Relationship (ER) Overview

The normalized database separates subjects, bookings, lookup tables (`facilities`, `agencies`, `habeas`), charges, legal proceedings, and correspondence via Foreign Keys.

```text
[ detainees ] <---(1:N)---> [ detentions ] <---(1:N)---> [ charges ]
     |                        |   |   |
     |                        |   |   +---(N:1)---> [ facilities ] <---(1:N)--- [ facility_aliases ]
     |                        |   |                    (came_from, sent_to)
     |                        |   +-------(N:1)---> [ agencies ]   (delivering_agency)
     |                        +---(1:N)---> [ legal_proceedings ] ---(N:1)---> [ habeas ]
     +---(1:N)---> [ correspondence ] <---(0:N)--- [ correspondence_notes ]
     +---(1:N)---> [ correspondence_notes ]   (also FK → detainees)
     +---(1:N)---> [ penpal_change_reports ]  (optional FK → detentions)
     +---(1:N)---> [ penpal_support_reports ]

[ penpal_groups ] <---(1:N)---> [ penpal_group_members ] ---(N:1)---> [ user ]
```

> **Non-imported API-managed fields & tables:** `facilities.max_capacity` (public maximum capacity on canonical facilities, `migrations/0028_facility_max_capacity.sql`), `facilities.is_home` (single-row canonical "Here" facility defaulting to `"This Facility"` until renamed/designated by an Admin, `migrations/0029_home_facility.sql`), `correspondence` (`penpal_user_id`, `is_active`, `assigned_at`, `ended_at`), `correspondence_notes` (outreach notes, with admin-only `is_hidden` moderation), `penpal_change_reports` (A#, Country of Origin, EOIR Case Status corrections reviewed by analysts/admins), `penpal_support_reports` (Commissary / IC Solutions / Goldpass / Other amounts), `penpal_groups` / `penpal_group_members` (color-themed outreach groups scoping `penpal_coordinator` visibility, added in `migrations/0025_penpal_groups.sql`), and permanent zero-PII rollup archive tables `aggregate_rollups` / `monthly_rollups` (`migrations/0030_monthly_rollups.sql`) are written only through the authenticated API or nightly retention cron. See [relational-layer-redesign.md](../relational-layer-redesign.md) for column definitions.

---

## 2. Column-to-Table Translation Mapping

| Source Spreadsheet Column | Target Relational Table | Target Database Column | Data Type | Normalization / Formula Sanitization Note |
| :--- | :--- | :--- | :--- | :--- |
| **`Jacket #` / `Jacket Number`** | `detentions` | `jacket_number` | `TEXT` | Per-stay booking identifier (`Duplicate Jacket #` is explicitly excluded; moved from `detainees` in migrations `0023`/`0024`). |
| **`Name (From Jail Tracker)`** | `detainees` | `name` | `TEXT` | Subject's full name. |
| **`Age`** | `detainees` | `age` | `TEXT` | Subject's recorded age. |
| **`Race`** | `detainees` | `race` | `TEXT` | Subject's recorded race. |
| **`Sex`** | `detainees` | `sex` | `TEXT` | Subject's recorded sex. |
| **`Country` / `COO`** | `detainees` | `country` | `TEXT` | Strips `VSTACK` `"Unclear: ..."`, `0`, `FALSE`, `?`, placeholders, and `#...` errors. |
| **`ICE Case #` / `A-num` / `A#`** | `detainees` | `ice_case_number` | `TEXT` | Alien Registration Number; strips `0`, `FALSE`, and `#...` errors. |
| **`Book Date in GCJ`** | `detentions` | `book_date_gcj` | `TEXT` | Normalized to ISO `YYYY-MM-DD`. |
| **`Departure date (or today)`** | `detentions` | `departure_date` | `TEXT` | Normalized to `YYYY-MM-DD`; Excel `=TODAY()` formulas are stripped to `NULL` (In Custody). |
| **`Cell`** | `detentions` | `cell` | `TEXT` | Assigned housing cell / pod. |
| **`Days in GCJ`** | *(Computed)* | `days_in_gcj` *(SQL)* | `INTEGER` | Computed dynamically in SQL (`Departure/AsOf − Book Date`); not stored. |
| **`Days Prior Facility`** | `detentions` | `days_prior_facility` | `INTEGER` | Parsed as optional integer (`parseOptionalInt`). |
| **`Came From`** | `detentions` → `facilities` | `came_from` (FK), `came_from_note`, `came_from_note_reviewed` | `INTEGER` / `TEXT` / `INTEGER` | Strips `A#match w/...`, `FullMatch`, `PartMatch`, `"Unclear: ..."`, `#...`, then classifies via `classifyOriginText()` (`0027`): auto-recognizes the same 4 physical facility formats as `Sent To` (known facilities/aliases, explicit facility-type names, US `"City, ST"` / `"City ST"`, and parenthetical `"Facility (ST)"` / `"Facility (City, ST)"`) → `came_from` FK + companion `came_from_note`; quarantines unrecognized text in `came_from_note` (`came_from = NULL`, `came_from_note_reviewed = 0`) for curation in `DestinationCleanupModal` (**Unmapped Origins** tab, with **Facility + Note** or **Note Only** attribution). |
| **`Sent To (or note)`** | `detentions` → `facilities` | `sent_to` (FK), `exit_outcome`, `sent_to_note` | `INTEGER` / `TEXT` | Classified via `classifyDestinationText()` (`0026`): auto-recognizes known facilities/aliases, explicit facility-type names (`Detention Center`, `Processing Center`, `Staging Facility`, `County Jail`, etc.), US `"City, ST"` / `"City ST"`, and parenthetical `"Facility (ST)"` / `"Facility (City, ST)"` → `sent_to` FK + `exit_outcome` (splitting leading/trailing notes into `sent_to_note`); standalone outcome keywords (`Released`, `Bond`, `Removed`, `VolDep`) → `exit_outcome` + `sent_to_note`; unrecognized strings safely quarantined in `sent_to_note` for composable Facility + Outcome + Note curation in `DestinationCleanupModal` (scoped auto-rescan across both destinations & origins on new facility/alias confirm, manual `🔄 Re-scan Unmapped` full sweep, lossless `↩️ Unmap`, and `alias ✕` removal). |
| **`Delivering Agency`** | `detentions` → `agencies` | `delivering_agency` (FK) | `INTEGER` | Strips `#...` / placeholders; resolved to `agencies.id`. |
| **`Duplicate Jacket # (came back?)`** | *(Ignored / Computed)* | `stay_count` *(SQL)* | `INTEGER` | Outputs `"return most recent"` / `"return later"` in Excel; ignored on import and replaced by SQL `stay_count`. |
| **`Charges`** | `charges` | `charge_description` | `TEXT` | Split on `;` or newlines into individual child rows. |
| **`Judge ordered?`** | `legal_proceedings` | `judge_ordered` | `TEXT` | Normalized (`Removal`, `VolDep`, `Old EOIR`, `No EOIR`, `Pending`, `Other`); rejects A-numbers, `"Enter dec date:"`, `"Unclear: ..."`, `FALSE`, `#...`. |
| **`Decision date?`** | `legal_proceedings` | `decision_date` | `TEXT` | Strict `YYYY-MM-DD` calendar dates only; rejects A-numbers, Country strings, `FALSE`, `#...`. |
| **`Day wait`** | *(Computed)* | `day_wait` *(SQL)* | `INTEGER` | Ignored on import (avoids Excel `IFERROR` name fallback); computed dynamically as `Departure Date − Decision Date`. |
| **`Notes for habeas` / `Habeas/addl info`** | `habeas` ← `legal_proceedings` | `habeas.notes` (`habeus_id` FK) | `TEXT` | Strips `#...`, `0`, `FALSE`, placeholders; stored in `habeas` and linked via `legal_proceedings.habeus_id`. |
| **`Penpal`** | `correspondence` | `penpal` | `TEXT` | Active GCJ penpal; strips `none`, `no`, `0`, `FALSE`, `"Unclear: ..."`, `#...`. |
| **`locnote/former penpal` / `LocNote & Fmr. Penpal`** | `correspondence` | `loc_note` | `TEXT` | Prior-facility note / former penpal; strips `"Unclear: ..."`, `0`, `FALSE`, `#...`; kept separate from active penpal KPIs. |
| **`new A#` / `Sorted`** | *(Unmapped)* | — | — | Sheet-internal QA/visual-sort helpers; preserved only in `dynamic_records.data_json`. |

---

## 3. Ingestion Pipeline & Legacy Script

- **Production Ingestion:** Handled atomically in Cloudflare Workers via `POST /api/records/analyze` + `POST /api/records/commit` (and `POST /api/records/batch`), backed by `worker/src/normalizer.ts`, `worker/src/lookupResolver.ts`, and `worker/src/deduplicator.ts`.
- **Legacy Local SQLite Helper:** `scripts/migrate_to_relational.py` remains in `scripts/` for legacy offline SQLite experiments only (production uses Cloudflare D1 + `src/database/d1_schema.sql`).
