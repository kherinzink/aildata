# Aildata — End-to-End File Ingestion, User Linkage & Merge Logic Reference

This document provides a complete, code-verified specification of how Aildata ingests bulk CSV/spreadsheet files (`CSV`, `XLSX`, `XLS`, `ODS`), normalizes every field, interacts with the `user` database (penpal linkage and row-level access), resolves identities and stays, and executes merges and commits against Cloudflare D1.

It is intended as an exact reference for technical and domain-expert review.

**Primary Source Files:**
- Client Upload & Parsing: `src/views/ImportFileView.tsx`
- Curation Review UI: `src/components/IngestionReviewModal.tsx`
- Destination & Facility Curation UI: `src/components/DestinationCleanupModal.tsx`
- API Client: `src/services/dataService.ts`
- Worker Endpoints & RBAC: `worker/index.ts`
- Field Normalizer: `worker/src/normalizer.ts`
- Deduplicator & Commit Engine: `worker/src/deduplicator.ts`
- Lookup & Habeas Resolver: `worker/src/lookupResolver.ts`
- Relational Schema: `src/database/d1_schema.sql`

---

## 1. End-to-End Pipeline Overview

Bulk file ingestion is restricted to `analyst` and `admin` roles (with mandatory MFA enrolled) and uses a **two-phase curated pipeline**:

```mermaid
flowchart TD
    A["User selects CSV / XLSX / XLS / ODS in browser"] --> B["SheetJS parses file client-side<br/>Header detection (first 5 rows), =TODAY() strip, row filter"]
    B --> C["Phase 1: POST /api/records/analyze<br/>Max 100 MB / 50,000 rows"]
    C --> D["Normalize rows & query D1 candidates<br/>by reliable ICE A# (7+ digits), active-custody Jacket #, and Canonical Name"]
    D --> E{"Any flagged matches<br/>or conflicts?"}
    E -- "No (0 flagged)" --> G["Phase 2: POST /api/records/commit<br/>Auto-commit cleanRows"]
    E -- "Yes (>= 1 flagged)" --> F["IngestionReviewModal<br/>Analyst chooses skip / merge / create_new + optional field overrides"]
    F --> G
    G --> H["Server re-normalizes all rows & validates<br/>detention ownership + penpal_user_id against user table"]
    H --> I["Resolve facilities/agencies, insert habeas,<br/>intra-batch dedup cleanRows, apply curatedDecisions"]
    I --> J["Write to dynamic_records (staging) + relational tables<br/>in 80-statement D1 db.batch() chunks"]
    J --> K["Emit immutable audit_logs:<br/>CURATED_INGESTION_COMMITTED + IMPORT_MANUAL_OVERRIDE"]
```

### Key Pipeline Guarantees & Limits
- **RBAC:** `POST /api/records/analyze`, `POST /api/records/commit`, and `POST /api/records/batch` strictly require `role === 'analyst' || role === 'admin'` (`403` otherwise) plus MFA enrollment (`403 MFA_ENROLLMENT_REQUIRED`).
- **Payload Caps:** Streaming enforcement (`readJsonWithLimit`) caps ingestion bodies at **100 MB** and **50,000 rows** (`cleanRows.length + curatedDecisions.length <= 50000`) regardless of `Content-Length`.
- **Dual-Tier Storage:** Every non-skipped row is persisted both as a verbatim JSON snapshot in Tier-1 `dynamic_records` and as normalized relational rows across Tier-2 tables (`detainees`, `detentions`, `facilities`, `agencies`, `charges`, `legal_proceedings`, `habeas`, `correspondence`).
- **Direct Batch Route (`POST /api/records/batch`):** Bypasses deduplication and inserts every row as a brand-new detainee + stay. `ImportFileView` does **not** call `/batch`; it is only used by `AddRecordView` when the user explicitly unchecks "Check duplicates".

---

## 2. Stage 1: Client-Side File Parsing & Pre-Filtering (`src/views/ImportFileView.tsx`)

1. **Workbook Load:**
   - Reads the file in memory with `XLSX.read(arrayBuffer, { type: 'array', cellDates: true, cellFormula: true })` (SheetJS `0.20.3`).
2. **Dynamic Header Detection (`detectHeaderRow`):**
   - Scans only the **first 5 rows** (`Math.min(5, rows.length)`).
   - Scores each row by counting cells containing any substring in:
     `['name', 'jacket', 'country', 'coo', 'agency', 'book', 'charge', 'cell', 'race', 'sex', 'case', 'date', 'ice', 'penpal']`.
   - Selects the highest-scoring row as `headerRowIndex` (falls back to row `0` if none match).
3. **Formula & Native Date Pre-Pass:**
   - Identifies "rolling date" column indices on the header row (headers matching departure/release date **or** arrival/book/booking date).
   - Deletes any data cell whose formula (`cell.f`) is bare `=TODAY()` (`/^(?:of:)?=?\s*today\s*\(\s*\)\s*$/i`) — or a conditional formula containing `TODAY()` (such as `=IF(D2="",TODAY(),D2)`) whose evaluated date is within ±36 hours of today — in those rolling-date columns (preserving historical departure dates from conditional formulas).
   - Deletes cached formatted text (`cell.w`) on native date cells (`cell.t === 'd'`) so `sheet_to_json(..., { raw: false, dateNF: 'yyyy-mm-dd' })` formats dates as ISO `YYYY-MM-DD` rather than Excel's 2-digit-year display string (e.g. `5/15/25`).
4. **Row Filtering:**
   - Converts rows from `headerRowIndex` onward via `XLSX.utils.sheet_to_json(worksheet, { raw: false, dateNF: 'yyyy-mm-dd', range: headerRowIndex })`.
   - A row is **retained ONLY if**:
     1. At least one cell is non-empty, **AND**
     2. At least one column whose header contains the substring `'name'` (case-insensitive) has a non-empty value.
   - Rows failing this check are skipped client-side and never sent to the server.
5. **Import Batch Labeling (`category`):**
   - Built per upload via `buildImportBatchLabel(fileName, sheetName, totalSheets)`:
     - CSV files and single-sheet `Sheet1` workbooks: `<sanitizedFileName> (YYYY-MM-DD HH:MM:SS)` (omitting SheetJS's synthetic `"Sheet1"`).
     - Multi-sheet workbooks or custom tab names: `<sanitizedFileName> [<sanitizedSheetName>] (YYYY-MM-DD HH:MM:SS)`.
   - Every periodic re-upload of the same file receives its own timestamped batch entry in Admin → **Imported Files & Batches** (sorted newest-first), with independent **View Report**, **Delete Staging**, and **Delete Relational** controls.
   - Any older legacy batches that previously collided under a shared `category` (such as `import_Sheet1`) are also surfaced with per-run rows (`runs[]`) and support run-scoped deletion via `?runId=<import_run_id|legacy>`.

---

## 3. Stage 2: Per-Field Extraction, Normalization & Storage (`worker/src/normalizer.ts`)

### Header Resolution Order (`getField`)
For each logical field, the normalizer checks in strict priority order and returns the **first non-empty value**:
1. Exact key match against `ALIAS_MAP[field]`.
2. Case-insensitive, whitespace-collapsed match (`header.replace(/\s+/g, ' ').trim().toLowerCase()`) against `ALIAS_MAP[field]`.
3. **Fuzzy substring fallback** — implemented **only** for:
   - `departure_date`: any header containing `depart` (with `date`, or exact `depart`/`departed`/`departure`) or `release date`.
   - `loc_note`: any header containing `locnote`, `loc note`, `former penpal`, `fmr. penpal`, or `fmr penpal`.

### Shared Sanitization Constants
- **Excel Errors (`EXCEL_ERROR_RE`):** `#REF!`, `#N/A`, `#VALUE!`, `#NAME?`, `#DIV/0!`, `#NUM!`, `#NULL!`, `#SPILL!`, `#CALC!`, `#GETTING_DATA`.
- **Empty Placeholders (`EMPTY_PLACEHOLDER_VALUES`):** `none`, `n/a`, `na`, `-`, `--`, `?`, `null`, `unknown`.
- **Negative Penpal Values (`NEGATIVE_PENPAL_VALUES`):** `none`, `n/a`, `na`, `no`, `-`, `--`, `?`, `null`, `false`, `true`, `0`.
- **Unclear Prefix:** `/^unclear\b/i` (produced by cross-sheet `VSTACK` lookup ambiguity messages).

### Date Parser Rules (`normalizeDateString` vs `normalizeStrictDateString`)
- **`normalizeDateString`** (used for `book_date_gcj` and `departure_date`):
  1. Returns `null` for `n/a`, `na`, `none`, `-`, `--`, `null`, `unknown`, `false`, `true`, `=today()`, `today()`, Excel errors, and `Unclear...`.
  2. Preserves custody-status words verbatim: `present`, `today`, `ongoing`, `in custody`, `active`, `current`.
  3. Parses Excel 5-digit serial numbers (`20000`–`75000`, with optional fractional time) to `YYYY-MM-DD`.
  4. Parses ISO (`YYYY-MM-DD`, `YYYY/M/D`, with optional time), US 4-digit year (`M/D/YYYY`, `MM-DD-YYYY`), US 2-digit year (`M/D/YY`: `>= 70 → 19xx`, `< 70 → 20xx`), and month-name formats (`May 15, 2025`, `15-May-25`) to `YYYY-MM-DD` validated as real calendar dates via `formatValidYMD()` (years `1900–2100`, rejecting impossible dates like `2026-02-30`).
  5. **Fallback:** Any unrecognized non-empty string is returned **as-is**.
- **`normalizeStrictDateString`** (used for `decision_date` during ingestion and for `book_date_gcj`, `departure_date`, and `decision_date` on direct `PATCH /api/detainees/:id` edits):
  - Calls `normalizeDateString(val)`, requires a strict `/^\d{4}-\d{2}-\d{2}$/` match, and re-validates through `formatValidYMD()` so impossible calendar dates (such as `2026-02-30`) return `null`.

### Complete Field-by-Field Matrix

#### A. Subject Profile → `detainees`
| Logical Field | Accepted Header Aliases | Sanitization / Normalization | Target Column | Merge / Special Behavior |
|---|---|---|---|---|
| **Full Name** | `name`, `detainee name`, `name (from jail tracker)`, `full name` | Trimmed; original casing/order stored verbatim. Defaults to `'UNKNOWN'` on insert if empty. | `detainees.name` (`TEXT`) | Primary identity key alongside ICE A#; canonicalized (`canonicalNameKey`) only during matching. |
| **ICE Case # / A#** | `ice case #`, `ice case number`, `a-number`, `a-num`, `case number`, `ice case number/a#`, `a#` | `normalizeIceCaseNumber`: trims; nulls Excel errors, `Unclear...`, `0`, `false`, `true`, empty placeholders. Stored verbatim. | `detainees.ice_case_number` (`TEXT`) | Matching normalizes via `normalizeIceKey` (uppercase, strip spaces/`#`/`-`, strip leading `A`) and requires **>= 7 digits** to be treated as reliable. |
| **Jacket #** | `jacket #`, `jacket number`, `jacket`, `jacket_number` | Trimmed. (`Duplicate Jacket #` is not matched.) | `detentions.jacket_number` (`TEXT`) | Per-stay booking identifier (moved from `detainees` in `0023`/`0024`). Matched strictly for **active-custody** stays (`isStayOpen`) and as a tie-breaker among identical canonical names; never matched standalone across departed stays. |
| **Country** | `country`, `coo`, `country of origin`, `nationality` | `normalizeCountry`: trims; nulls Excel errors, `Unclear...`, `0`, `false`, `true`, empty placeholders. Original casing preserved. | `detainees.country` (`TEXT`) | Prevents name-only merges when two records have different non-empty countries. |
| **Age** | `age` | Trimmed text (no numeric coercion on CSV import). | `detainees.age` (`TEXT`) | — |
| **Race** | `race` | Trimmed text (no canonical mapping). | `detainees.race` (`TEXT`) | — |
| **Sex** | `sex`, `gender` | Trimmed text (no canonical mapping). | `detainees.sex` (`TEXT`) | — |
| *(Derived Flag)* | *(Computed from `charges`)* | `charges.length === 0 ? 1 : 0` | `detainees.is_uncharged` (`INTEGER`) | Set on `INSERT`; on `merge`, updated **only** when `charges` is explicitly overridden. |

#### B. Custody Stay & Lookup Tables → `detentions`, `facilities`, `agencies`
| Logical Field | Accepted Header Aliases | Sanitization / Normalization | Target Column | Merge / Special Behavior |
|---|---|---|---|---|
| **Book Date** | `book date`, `gcj book date`, `book date in gcj`, `booking date`, `book_date`, `book_date_gcj`, `book date (gcj)`, `gcj booking date`, `date booked`, `arrival date`, `arrival`, `date of arrival` | `normalizeDateString` | `detentions.book_date_gcj` (`TEXT`) | **Protected on merge:** uses `COALESCE(book_date_gcj, ?)` so an existing booking date is never clobbered unless explicitly overridden; backfills if `NULL`. |
| **Departure Date** | `departure date`, `departure date (or today)`, `depart date`, `depart date (or today)`, `release date`, `dep date`, `dep_date`, `depart_date`, `departure_date`, `date of departure`, `date departed`, `departed date`, `departed`, `departure` **+ fuzzy fallback** | `normalizeDateString`. Values `NULL`, `""`, `present`, `today`, `ongoing`, `in custody`, `active`, `current` mean **open / in custody**. | `detentions.departure_date` (`TEXT`) | Controls custody status, open-stay matching, and 3-year retention purge eligibility. |
| **Cell / Housing** | `cell`, `housing`, `cell / pod`, `unit` | Trimmed text. | `detentions.cell` (`TEXT`) | — |
| **Days Prior Facility** | `days prior facility`, `days prior` | `parseOptionalInt`: `parseInt(trimmed, 10)` or `NULL` if empty/`NaN`. | `detentions.days_prior_facility` (`INTEGER`) | — |
| **Came From / Came From Note** | `came from`, `prior facility`, `transfer from` (+ optional explicit `came_from_note`, `came from note`, `origin note`, `prior facility note`) | `normalizeFacilityName` strips cross-sheet match suffixes (`A#match w/...`, `FullMatch`, `PartMatch`, `F/LMatch`, `NearMatch`, `BN match`, `Criminal list match`, `exact name match`), trailing punctuation, and error placeholders; then `classifyOriginText()` (`0027`) auto-recognizes the same 4 physical facility formats as `Sent To` — (1) canonical `facilities` / `facility_aliases` (splitting compound leading/trailing notes into `came_from_note`), (2) explicit facility-type names (`Detention Center`, `County Jail`, `Staging Facility`, etc.), (3) US `"City, ST"` / `"City ST"`, and (4) parenthetical `"Facility (ST)"` / `"Facility (City, ST)"` — and safely quarantines unrecognized origin strings in `came_from_note` (`came_from = NULL`, `came_from_note_reviewed = 0`) for triage in `DestinationCleanupModal` (**Unmapped Origins** tab, supporting either Facility + Note attribution or *Note Only* with `came_from_note_reviewed = 1`). For explicit `manual_entry`, preserves newly typed `Came From Facility` names alongside `came_from_note`. | `detentions.came_from` (`INTEGER` FK → `facilities.id`), `detentions.came_from_note` (`TEXT`), `detentions.came_from_note_reviewed` (`INTEGER`) | Canonical-first lookup precedence consistent across `loadFacilityAliasMap` and `resolveSingleLookupId`; unmapping any `Came From` canonical facility is 100% lossless (reverts to `came_from_note` with `came_from_note_reviewed = 0`). |
| **Sent To / Exit Outcome / Sent To Note** | `sent to`, `sent to note`, `sent to (or note)`, `destination` (+ optional explicit `exit outcome`, `exit_outcome`, `disposition`, `departure outcome`, `sent_to_note`, `destination note`, `exit note`, `transfer note`) | `classifyDestinationText()` (`0026`): auto-recognizes 4 physical facility formats — (1) known `facilities` / `facility_aliases` (incl. prefix `"<facility> - <note>"`, `"<facility> (<note>)"` & suffix `"<note> - <facility>"`, `"<note> (<facility>)"`, `"<outcome> from <facility>"`), (2) explicit facility-type names (`Detention Center`, `Processing Center`, `Correctional Center`, `County Jail`, `Staging Facility`, `IPC`/`SPC`/`CDF`/`FDC`, etc., with note splitting and narrative/generic guardrails), (3) US `"City, ST"` / `"City, State"` / `"City ST"` (normalized to `"City, ST"` without splitting states into notes), and (4) parenthetical qualifiers (`"Chase (KS)"`, `"Prairieland (Alvarado, TX)"`) — → `sent_to` FK + `exit_outcome` (defaults to `'Transferred'`, or detected outcome if the note specifies bond/removal/VolDep) + preserved `sent_to_note`; maps standalone outcome keywords (`Released`, `Bond`, `ISAP`, `Removed`, `Deported`, `VolDep`) → `exit_outcome` + `sent_to_note`; quarantines unrecognized strings safely in `sent_to_note` (`sent_to = NULL`) for composable Facility + Outcome + Note triage in `DestinationCleanupModal`. Confirming a facility or alias runs a **scoped** auto-rescan across both `sent_to_note` and `came_from_note` matching only the newly learned facility/alias (`allowAutoFacility: false`, leaving recently unmapped rows parked until reassigned), while **`🔄 Re-scan Unmapped`** (`POST /api/facilities/reapply-unmapped`) runs the full sweep across both queues. Mistaken canonical facilities can be losslessly unmapped via `POST /api/facilities/:id/unmap` (`{ confirm: true, unmapSentTo?: boolean, unmapCameFrom?: boolean }`) and individual aliases removed via `POST /api/facilities/:id/aliases/remove`. For explicit `manual_entry`, canonicalizes known facilities/aliases without swallowing newly typed facility names into `sent_to_note`. | `detentions.sent_to` (`INTEGER` FK → `facilities.id`), `detentions.exit_outcome` (`TEXT`), `detentions.sent_to_note` (`TEXT`) | Keeps `facilities` strictly for physical facilities while pairing facilities and notes cleanly; rejects `409` alias collisions against other active canonical facilities; learned aliases auto-apply to matching unmapped destination & origin rows and all future imports. |
| **Delivering Agency** | `delivering agency`, `agency`, `arresting agency` | `normalizeAgencyName`: trims; nulls errors, `Unclear...`, `0`, `false`, `true`, empty placeholders. Resolved via `INSERT OR IGNORE INTO agencies (name)`. | `detentions.delivering_agency` (`INTEGER` FK → `agencies.id`) | Case-sensitive exact match against `agencies.name` (`UNIQUE`). |
| *(Category Tag)* | *(Upload batch label)* | `<fileName> (YYYY-MM-DD HH:MM:SS)` or `<fileName> [<sheetName>] (YYYY-MM-DD HH:MM:SS)` | `detentions.category` (`TEXT`) | Used by Admin scoped deletion (`DELETE /api/records/category/:cat`). |

#### C. Charges → `charges`
| Logical Field | Accepted Header Aliases | Sanitization / Normalization | Target Column | Merge / Special Behavior |
|---|---|---|---|---|
| **Charges** | `charges`, `charge`, `offense`, `offenses`, `criminal charges` | Split on `;` or `\n` (`/[;\n]/`; manual overrides split on `/[;\n\r]+/`), trimmed, blanks removed. One row per charge. | `charges.charge_description` (`TEXT`, FK `detention_id`) | Normal merge: additive with exact-string dedup (`WHERE NOT EXISTS`). Manual override: deletes existing stay charges and replaces verbatim. |

#### D. Legal Proceedings & Habeas → `legal_proceedings`, `habeas`
| Logical Field | Accepted Header Aliases | Sanitization / Normalization | Target Column | Merge / Special Behavior |
|---|---|---|---|---|
| **Judge Ordered** | `judge ordered`, `judge ordered?`, `order` | `normalizeJudgeOrdered`: rejects Excel errors, `Unclear...`, `false`/`true`/`0`, `"Enter dec date:"`, numeric/A-number strings (`/^[a]?[\d\s\-./]+$/i`), and `none`/`n/a`/`-`. Substring-maps into: **`Removal`**, **`VolDep`**, **`Old EOIR`**, **`No EOIR`**, **`Pending`**, or **`Other`** (any other non-empty text collapses to `'Other'`). | `legal_proceedings.judge_ordered` (`TEXT`) | `legal_proceedings` row is only inserted if at least one of `judge_ordered`, `decision_date`, or `habeas_notes` is non-null. |
| **Decision Date** | `decision date`, `decision date?`, `order date`, `judge decision date` | **`normalizeStrictDateString`**: strictly `YYYY-MM-DD` or `NULL`. Rejects A-numbers, country text, and status words. | `legal_proceedings.decision_date` (`TEXT`) | Used to compute SQL `day_wait` (`departure_date - decision_date`) on departed stays. |
| **Habeas Notes** | `notes`, `legal notes`, `habeas notes`, `notes for habeas, ongoing etc`, `notes for habeas`, `habeas/addl info`, `remarks` | `normalizeHabeasNotes`: trims; nulls errors, `Unclear...`, `0`, `false`, `true`, empty placeholders. Inserts row into `habeas (notes) RETURNING id`. | `habeas.notes` (`TEXT`) ← `legal_proceedings.habeus_id` (`INTEGER` FK) | Schema column name is `habeus_id`. |

#### E. Correspondence & Penpals → `correspondence` (Interacts with `user`)
| Logical Field | Accepted Header Aliases | Sanitization / Normalization | Target Column | Merge / Special Behavior |
|---|---|---|---|---|
| **Penpal** | `penpal`, `pen pal`, `correspondent` | `normalizePenpal`: trims; nulls errors, `Unclear...`, and `NEGATIVE_PENPAL_VALUES` (`none`, `n/a`, `na`, `no`, `-`, `--`, `?`, `null`, `false`, `true`, `0`). | `correspondence.penpal` (`TEXT`) | Auto-linked to `user.id` **only** if text matches an active non-viewer account's email (see §4). |
| **Penpal User ID** | `penpal_user_id`, `penpal user id` | Trimmed string; strictly validated against `user` before any commit writes. | `correspondence.penpal_user_id` (`TEXT` FK → `user.id`) | Controls row-level visibility and note permissions for `penpal` accounts. |
| **LocNote / Former Penpal** | `locnote/former penpal`, `locnote / former penpal`, `locnote & fmr. penpal`, `locnote & fmr penpal`, `locnote`, `loc note`, `location note`, `former penpal`, `existing note or former penpal`, `existing note or former penpal (do not attempt to add more notes here)` **+ fuzzy fallback** | `normalizeLocNote`: trims; nulls errors, `Unclear...`, `NEGATIVE_PENPAL_VALUES`, and `EMPTY_PLACEHOLDER_VALUES`. | `correspondence.loc_note` (`TEXT`) | Stored alongside active correspondence; excluded from active penpal KPI counts. |

#### F. Ignored / Dynamically Computed Columns & Raw Staging
- **Not imported into relational columns (computed dynamically in SQL on read):**
  - `Days in GCJ` → `MAX(0, julianday(departure_date or asOf) - julianday(book_date_gcj))`
  - `Day wait` → `MAX(0, julianday(departure_date) - julianday(decision_date))` (departed stays only)
  - `Duplicate Jacket # (came back?)` → replaced by `stay_count` (`COUNT(*)` of `detentions` per `detainee_id`)
  - `new A#`, `Sorted`, and any unmapped custom CSV columns → **preserved verbatim in `dynamic_records.data_json`**.

---

## 4. Stage 3: Interaction with the `user` Database (`correspondence.penpal_user_id`)

Ingestion **never creates or modifies `user` records**, but it reads and validates against `user` to resolve `correspondence.penpal_user_id`. Because users with the `penpal` role are **strictly row-scoped in SQL** to `correspondence.penpal_user_id = authUser.id`, penpal linkage during ingestion is a security boundary.

### Resolution Rules (`resolveValidPenpalUsers`, `buildActivePenpalNameLookup`, `resolveCorrespondencePenpal`)

1. **Explicit `penpal_user_id` Column (Highest Priority):**
   - Queries:
     ```sql
     SELECT id, name, email FROM user
     WHERE id IN (...)
       AND COALESCE(status, 'active') = 'active'
       AND role != 'viewer'
     ```
   - Eligible roles: `penpal`, `penpal_coordinator`, `analyst`, `admin` (must be `active`).
   - If **any** supplied `penpal_user_id` does not exist, is `suspended`, or has role `viewer`, `commitCuratedIngestion` throws `INVALID_PENPAL_USER_ERROR` and **aborts the entire commit with HTTP `400`** before mutating D1.
   - When valid, `correspondence.penpal` is set to `user.name || user.email` (canonical account display name) and `correspondence.penpal_user_id` is set to `user.id`.

2. **Plain-Text `Penpal` Column Auto-Linking (Email-Only):**
   - Loads all `active` non-`viewer` rows from `user`.
   - **Security Rule:** `buildActivePenpalNameLookup` registers **ONLY `user.email`** (lowercased, control chars stripped, whitespace collapsed) — **never `user.name` (display name)**.
     - *Reason:* All roles can self-edit their own display name (`PATCH /api/auth/profile`). Matching on display names during import would let a `penpal` user rename themselves to match a spreadsheet volunteer name and hijack row-level access to detainees.
   - Behavior on CSV import:
     - If the `Penpal` cell contains a volunteer's **verified account email** (unambiguous match) → auto-links `penpal_user_id = user.id`, sets `penpal = user.name || user.email`, and increments `autoLinkedPenpalMatches` in the commit audit log.
     - If the `Penpal` cell contains a **plain name** (e.g., `"Hollie"`) → stores `penpal = "Hollie"` with `penpal_user_id = NULL` (unlinked). Analysts and administrators can later bind legacy names in **Penpal Coord → Legacy Linker** (`POST /api/penpals/link-legacy`).
   - **Opportunistic Merge Upgrade:** During a merge where the incoming row has no `penpal` value (and no manual override), if the existing DB active correspondence row is unlinked (`penpal_user_id IS NULL`) and its existing `penpal` text matches an active account's email, the merge upgrades it to linked.
   - **Manual Override Clearing:** If an analyst manually edits `penpal` in `IngestionReviewModal`, `penpal_user_id` is reset to `undefined` so the edited text is re-evaluated through the email auto-linker (or saved unlinked if plain text).

### Penpal Rotation & History Preservation on Merge
When merging into an existing detainee who has an active `correspondence` row (`COALESCE(is_active, 1) = 1`):
- **Rotation triggers if any of the following is true:**
  - Existing `penpal` is non-null AND incoming `penpal` is non-null and differs (case-insensitive), **OR**
  - Existing `penpal_user_id` is non-null AND incoming `penpal_user_id` is non-null and differs, **OR**
  - `penpal` was explicitly overridden to `NULL`/blank.
- **When rotation triggers:**
  1. Existing active row(s) are deactivated into history:
     `UPDATE correspondence SET is_active = 0, ended_at = CURRENT_TIMESTAMP WHERE detainee_id = ? AND COALESCE(is_active, 1) = 1`.
     - For any previously linked `penpal` user, the detainee immediately shifts from **Active Matches** to **Former Matches** (blocking new outreach notes and hiding replacement penpals / post-match stays).
  2. If any of incoming `penpal`, `penpal_user_id`, or resolved `loc_note` is non-null, a new active row (`is_active = 1`, `assigned_at = CURRENT_TIMESTAMP`) is inserted.
- **When rotation does NOT trigger:**
  - Updates the existing active row in place via `COALESCE` (or direct `?` for explicitly overridden fields).

---

## 5. Stage 4: Identity Resolution, Stay Matching & Classification (`POST /api/records/analyze`)

Implemented in `analyzeSpreadsheetRows()` (`worker/src/deduplicator.ts`).

### Step 1: Candidate Pre-Fetch (`fetchCandidateDetainees`)
Queries D1 in 30-item chunks:
- **By ICE A#:** Incoming ICE numbers whose normalized key (`normalizeIceKey`: uppercase, strip spaces/`#`/`-`, strip leading `A`) has **>= 7 digits** (`isReliableIceKey`). Matched against the same SQL transformation on `detainees.ice_case_number`.
- **By Active-Custody Jacket #:** For incoming rows that are currently in custody (`isStayOpen(departure_date)`), queries D1 for detainees who **currently have an open in-custody stay** with the same normalized `jacket_number` (departed/historical stays are NOT queried by jacket alone, preserving recycled-jacket safety).
- **By Name:** Collects lowercased raw name, `canonicalNameKey` (NFD accent-stripped, punctuation-stripped, `"LAST, FIRST"` converted to `"first last"`), plus `"last, first"` variants for both 2-token and 3-token names. Matched against `LOWER(TRIM(detainees.name))`.
- For every matched candidate detainee, pre-fetches all `detentions` (joined with `facilities`, `agencies`, `charges`, `legal_proceedings`, `habeas`) and the latest active `correspondence` row (`is_active = 1`).

### Step 2: Identity Matching Priority (Per Row)

1. **Priority 1 — Reliable ICE A# (>= 7 digits):**
   - Look up candidates matching `normIce`.
   - Search for a candidate where `areNamesCompatible(incoming.name, db.name)` is `true`:
     - Exact `canonicalNameKey` match, **OR**
     - At least **2 shared multi-character tokens** (e.g., `"JUAN CARLOS PEREZ"` ↔ `"JUAN PEREZ LOPEZ"`), **OR**
     - Shorter name has `>= 2` tokens, `>= 1` shared multi-char token, and every remaining token matches (supporting 1-letter initials like `"J. PEREZ"` ↔ `"JUAN PEREZ"`).
     - Rejects single-token overlap (e.g., `"MARIA GARCIA"` vs `"JOSE GARCIA"` → `false`).
   - Compatible candidate found → `matchQuality = 'ice_name'`.
   - DB has same ICE A# but **no** compatible name → **`KEY_CONFLICT`** (`isConflict = true`, `suggestedAction = 'create_new'`).

1.5. **Priority 1.5 — Active-Custody Jacket # (when BOTH existing and incoming are currently in custody):**
   - Two different people cannot share the same Jacket # while both are simultaneously in custody.
   - Looks up candidates in `byActiveJacket` (detainees currently holding an open stay with that `jacket_number`).
   - If a candidate has a compatible name (`areNamesCompatible`) and no conflicting reliable ICE A# → deterministic match (`matchQuality = 'active_jacket_name'`, binding directly to the active open stay as `EXACT_DUPLICATE` or `STAY_UPDATE` — even if `country` or name-order/accents changed).
   - If a candidate has the same active-custody Jacket # with a conflicting reliable ICE A# (suggests `merge` when names match) or an incompatible name (suggests `create_new`) → flags **`KEY_CONFLICT`** for review (never silently inserted into `cleanRows`).
   - The same active-custody Jacket # check also runs during intra-batch deduplication (`INTRA_BATCH_ACTIVE_JACKET`) inside `commitCuratedIngestion`.

2. **Priority 2 — Canonical Full Name (if no ICE or active-custody Jacket # match):**
   - Look up candidates matching exact `canonicalNameKey(incoming.name)`.
   - Filter out any candidate that has:
     - A **different** reliable ICE A#, **OR**
     - A **different** non-empty country.
   - Partition remaining candidates with `checkConcurrentCustodyConflict()` and `checkAgeCompatibility()`:
     - **Concurrent-custody guard (`checkConcurrentCustodyConflict()`):** One person can never be in custody at the same time twice. When **both** the existing detainee has an open stay AND the incoming record is currently in custody (`isStayOpen`), different non-empty `jacket_number`s are treated as a conflict (and within the same uploaded file, two concurrent open stays with different non-empty `book_date_gcj`s are also treated as a conflict). Prior completed stays (with a `departure_date`) never trigger this check, preserving returning detainees who receive a new Jacket # on a later booking.
     - **Age guard (`checkAgeCompatibility()`, when both sides have valid integer ages `1–115`; blank/non-numeric ages are always treated as compatible):**
       - **Active / open stay:** Allows at most a **1-year** difference when the existing stay was updated/booked within 1 year (scaling to `Math.ceil(elapsedYears) + 1` if an open stay spans > 1 year).
       - **Departed prior stay (returning detainee):** Computes signed `elapsedYears` between the latest prior stay's `departure_date` (or `book_date_gcj`) and the incoming booking date (or today), allowing `|(incomingAge - existingAge) - elapsedYears| <= 2` years so returning detainees are still linked without combining different-age people.
   - If **exactly 1** compatible candidate remains → match it (`matchQuality = 'name_country'` if both countries match, else `'name_only'`).
   - If **> 1** compatible candidates remain → use **Jacket # strictly as a tie-breaker** (`normalizeIdentifier(jacket)`). If no jacket tie-breaker hits, no match is selected and the row goes to `cleanRows`.
   - If **0** compatible candidates remain but **>= 1** same-name (+ compatible country) candidate failed the concurrent-custody or age check → flag **`KEY_CONFLICT`** (`matchQuality = 'concurrent_custody_conflict' | 'age_conflict'`, `severity = 'danger'`, `suggestedAction = 'create_new'`, keeping `matchedStayId` populated in case an analyst intentionally overrides a typo to `merge`).
   - Intra-batch `cleanRows` deduplication in `commitCuratedIngestion` applies both `checkConcurrentCustodyConflict(..., sameFile: true)` and `checkAgeCompatibility()` so two same-name current-custody detainees in the same file with different Jacket Numbers, different booking dates, or conflicting ages are never silently merged.

3. **No Match:** Row is added to `cleanRows`.

- **Staging Import Report (`migrations/0019_staging_import_report.sql`):** Every committed row (including `SKIPPED` rows, `CLEAN_INSERTED`, `INTRA_BATCH_MERGED_STAY`, `INTRA_BATCH_REPEAT_STAY`, `CURATED_MERGED_STAY`, `CURATED_REPEAT_STAY`, `CURATED_CREATED_NEW`, and `BATCH_INSERTED`) stores `import_run_id`, `source_row_index`, `import_outcome`, `match_type`, `match_reason`, `target_detainee_id`, `target_detention_id`, and `report_json` (incoming snapshot, authoritative before/existing snapshot, matched same-file row index if intra-batch, and effective `before -> after` `fieldChanges`) directly on `dynamic_records`. Admins inspect or CSV-export reports per category from **Admin → Imported Files & Batches → View Report** (`GET /api/admin/import-reports/:category`). Deleting or purging staging clears the report automatically.

### Step 3: Stay Matching Priority (Non-Conflict Matches)
Evaluates the matched detainee's existing `detentions` in strict order:
1. **Exact `book_date_gcj` match** (normalized).
2. **Existing OPEN stay** (`isStayOpen(s.departure_date)` is true: `NULL`, `""`, `present`, `today`, `ongoing`, `in custody`, `active`, `current`) — updates the active in-custody stay **unless** the incoming row has a `departure_date` strictly earlier than the open stay's `book_date_gcj` (`isDepartedBeforeOpenStay()`). An older departed stay never closes or overwrites a newer active stay; it attaches as a separate historical stay (`REPEAT_BOOKING` / `INTRA_BATCH_REPEAT_STAY`).
3. **Existing stay with blank `book_date_gcj`** — backfills stays where a rolling `=TODAY()` arrival date was previously stripped.
4. **Exact non-empty `departure_date` match** — handles corrected booking dates on an already-departed stay.

If none of 1–4 match (all prior stays are closed/departed and incoming booking date is new), `matchingStay = null` → **Repeat Booking**.

### Step 4: Diff Computation & Rolling `=TODAY()` Protection
- If `matchingStay` is open, already has a `book_date_gcj` earlier than today, and incoming `book_date_gcj === todayIso` (UTC `YYYY-MM-DD`), diffing substitutes the existing `book_date_gcj` so CSV exports of `=TODAY()` booking formulas do not create false daily diffs.
- Computes `FieldDiff[]` across all **23 tracked fields**:
  `name`, `ice_case_number`, `jacket_number`, `age`, `race`, `sex`, `country`, `book_date_gcj`, `departure_date`, `days_prior_facility`, `cell`, `came_from`, `came_from_note`, `sent_to`, `exit_outcome`, `sent_to_note`, `delivering_agency`, `charges` (sorted `; ` join), `judge_ordered`, `decision_date`, `habeas_notes`, `penpal`, `loc_note`.
- Diff statuses: `identical`, `added` (DB null, incoming non-null), `changed` (both non-null, case-insensitively different), `removed` (DB non-null, incoming null).
- **`hasChanges`** checks only `added` and `changed` — `removed` does **not** count as a change because merges use `COALESCE` and preserve DB values when incoming cells are blank.

### Step 5: Match Classifications

| `matchType` | Condition | Severity | Suggested Action | `matchedStayId` |
|---|---|---|---|---|
| `KEY_CONFLICT` | Reliable ICE A# matches DB with incompatible Full Name, active-custody Jacket # matches DB with conflicting reliable ICE A# or incompatible Full Name, **or** Name-only match fails `checkConcurrentCustodyConflict()` / `checkAgeCompatibility()` | `danger` | `create_new` (or `merge` for same-name active-jacket ICE conflict) | `null` (ICE conflict) or matched stay ID (active-jacket / age / custody conflict) |
| `EXACT_DUPLICATE` | Existing stay matched (ICE+Name, Active-Custody Jacket+Name, or Name-only) AND no `added`/`changed` diffs | `info` | `skip` | Matched stay ID |
| `AMBIGUOUS_MATCH` | Matched by Name/Country **without** a reliable incoming ICE A# or active-custody Jacket # match, AND has `added`/`changed` diffs (or no matching stay) | `warning` | `merge` | Matched stay ID or `null` |
| `STAY_UPDATE` | Matched by reliable ICE+Name or Active-Custody Jacket+Name to an existing stay AND has `added`/`changed` diffs | `warning` | `merge` | Matched stay ID |
| `REPEAT_BOOKING` | Matched by reliable ICE+Name, all prior stays are closed/departed, and booking date is new | `info` | `merge` | `null` (inserts new stay; `IngestionReviewModal` surfaces the prior stay's `Exit Outcome`, `Charges`, and legal fields with a 1-click **Carry Forward Prior Legal Data** banner and per-field `→ Carry Forward` controls logged as `IMPORT_MANUAL_OVERRIDE`) |

---

## 6. Stage 5: Commit & Merge Execution (`POST /api/records/commit`)

Implemented in `commitCuratedIngestion()` (`worker/src/deduplicator.ts`).

### Pre-Flight Server Checks & Setup
1. **Detention Ownership Check:** Verifies in D1 that every `(targetDetentionId, targetDetaineeId)` pair on `merge` decisions is valid (`400` on mismatch; also enforced with `WHERE id = ? AND detainee_id = ?`).
2. **Server-Side Re-Normalization & Override Application:**
   - Re-normalizes every `cleanRows[*].rawJson` and `curatedDecisions[*].incomingRow` on the server.
   - Merges `detaineeOverrides`, `detentionOverrides`, and `fieldOverrides` filtered through the 23-field `ALLOWED_OVERRIDE_FIELDS` allowlist, re-normalizing override values and capturing `{ field, before, after }` diffs for `IMPORT_MANUAL_OVERRIDE` audit logs.
3. **Lookup & User Resolution:**
   - Batch-upserts all `facilities` and `agencies` (`INSERT OR IGNORE` + `SELECT` IDs).
   - Batch-inserts all non-empty `habeas` notes (`INSERT INTO habeas (notes) VALUES (?) RETURNING id`).
   - Validates all explicit `penpal_user_id` values and builds the email-only active-user lookup.
   - Pre-fetches existing `legal_proceedings` IDs (by `targetDetentionId`) and active `correspondence` rows (by `targetDetaineeId`).

### Path A: `cleanRows` — Including Intra-Batch Deduplication
Because `/analyze` only compares incoming rows against the **pre-existing D1 database**, `commitCuratedIngestion` deduplicates `cleanRows` against earlier rows in the **same upload** using in-memory maps (`batchByIce`, `batchByCanonName`, `batchStaysByDetainee`) with the exact same identity rules:
- **First occurrence in batch:** Inserts into `dynamic_records`, `detainees`, `detentions`, `charges`, `legal_proceedings` (if legal/habeas present), and `correspondence` (if penpal/loc_note present).
- **Subsequent occurrence of the same person in `cleanRows`:**
  - Inserts raw snapshot into `dynamic_records`.
  - Updates `detainees` via `COALESCE(incoming, existing)`.
  - Matches earlier batch stays by: (1) same normalized `book_date_gcj`, (2) open stay, or (3) blank `book_date_gcj`:
    - **If stay matched:** updates `detentions` (`COALESCE(book_date_gcj, ?)` + `COALESCE(?, col)` for other fields) and inserts non-duplicate `charges` (`WHERE NOT EXISTS`).
    - **If no stay matched (prior batch stay already departed):** inserts a new repeat `detentions` row + `charges` + `legal_proceedings`.
  - Inserts into `correspondence` only if the detainee has no active correspondence row yet (`WHERE NOT EXISTS`).

### Path B: `curatedDecisions`
*(Server SQL behavior is driven by `action` and `fieldOverrides`; `chosenSource` is UI metadata.)*

| Action | `dynamic_records` | `detainees` | `detentions` | `charges` | `legal_proceedings` & `habeas` | `correspondence` |
|---|---|---|---|---|---|---|
| **`skip`** | Inserts `SKIPPED` report snapshot | Untouched | Untouched | Untouched | Untouched | Untouched |
| **`create_new`** | Inserts snapshot | Inserts new `det_<uuid>` | Inserts new `dtn_<uuid>` | Inserts all incoming/overridden | Inserts if any legal/habeas data | Inserts active row if penpal/loc_note present |
| **`merge` (Existing Stay: `targetDetentionId` set)** | Inserts snapshot | `UPDATE`: `COALESCE(?, col)` normally; `col = ?` if overridden. `is_uncharged` updated only if `charges` overridden. | `UPDATE WHERE id = ? AND detainee_id = ?`: `book_date_gcj` uses `COALESCE(book_date_gcj, ?)` unless overridden; other fields `COALESCE(?, col)` unless overridden. | Normal: additive `WHERE NOT EXISTS` exact match. Overridden: `DELETE` stay charges + re-insert verbatim. | If existing row for stay: `UPDATE` (`COALESCE` unless overridden). Else: `INSERT` if data present. | Rotates active row to `is_active = 0, ended_at = NOW` if penpal changes or is explicitly cleared; otherwise `UPDATE` in place (`COALESCE` unless overridden) or `INSERT`. |
| **`merge` (Repeat Booking: `targetDetentionId` omitted)** | Inserts snapshot (with latest existing stay snapshot) | Same `UPDATE` as above | Hard concurrent-custody guard: if incoming stay is open AND detainee already has an active open stay in D1 (or opened earlier in this commit), coalesces into that existing open stay (`CURATED_MERGED_STAY`) instead of creating a duplicate open stay; otherwise inserts brand-new `dtn_<uuid>` under `targetDetaineeId` | Inserts (or merges if coalesced) | Inserts (or merges if coalesced) | Same rotation / update / insert logic as above |

### Execution Chunking & Audit Trail
- All generated prepared statements are executed via `await db.batch(chunk)` in **chunks of 80 statements**. Each 80-statement chunk is atomic; large multi-thousand-row imports span multiple sequential `db.batch()` calls.
- Writes one `CURATED_INGESTION_COMMITTED` summary audit entry and up to **200** per-record `IMPORT_MANUAL_OVERRIDE` entries (with exact before/after diffs; a truncation summary entry is appended if > 200 records were overridden).

---

## 7. Edge Cases & Topics to Review with the Domain Expert

1. **CSV `=TODAY()` Export Hazard on `departure_date`:**
   - In `.xlsx`/`.ods` uploads, `ImportFileView` detects `cell.f === 'TODAY()'` and blanks the cell so in-custody detainees stay open (`NULL`).
   - In `.csv` files, Excel exports `=TODAY()` as a **literal date string** (e.g. `12/22/2026`). SheetJS cannot tell it came from a formula, so **in-custody detainees exported to CSV from a `=TODAY()` sheet will be ingested as departed on today's date** unless the column is blank or contains `Present`/`Today`.
   - *(By contrast, `book_date_gcj` is protected against literal today dates on merges via `COALESCE(book_date_gcj, ?)` and `todayIso` diff suppression.)*
2. **Periodic Re-Uploads of the Same File:**
   - Each upload receives a distinct timestamped batch label (`<fileName> (YYYY-MM-DD HH:MM:SS)`, plus `[<sheetName>]` for multi-sheet/custom-tab workbooks) so repeated exports of the same document never collide in Admin. Legacy multi-run batches (e.g. earlier `import_Sheet1` uploads) expose per-run reports and `?runId=` scoped deletion.
3. **Mandatory `"name"` Header Substring & 5-Row Header Scan Limit:**
   - Any CSV lacking a column header containing `"name"` (e.g., separate `First` and `Last` columns), or having more than 5 banner/title rows above the headers, will have rows silently skipped (`0 valid rows`).
4. **Multi-Sheet Selection Processes Only One Sheet Per Click:**
   - In `ImportFileView.tsx`, `handleStartIngestion` returns immediately after processing the **first** selected non-empty sheet. (Does not affect single-sheet CSVs, but affects multi-tab `.xlsx`/`.ods` imports.)
5. **Penpal Auto-Linking Requires Verified Email (Not Display Name):**
   - Plain volunteer names in a CSV `Penpal` column (e.g., `"Hollie"`) are intentionally stored unlinked (`penpal_user_id = NULL`) to prevent self-rename row-access hijacking. Auto-linking on import only triggers when the cell contains an active non-viewer user's **account email** (or an explicit `penpal_user_id` column). *(Confirm with the domain expert whether CSV exports should include volunteer emails or rely on the Legacy Linker workflow.)*
6. **Case-Sensitive Exact Strings for `agencies` and `charges` (Facilities Use Case-Insensitive Aliasing):**
   - `facilities` now resolves case-insensitively across canonical `facilities` and `facility_aliases` (`migrations/0026` & `0027`), so spelling variants like `"SteGen"` / `"Stegen"` / `"Ste. Genevieve"` map to a single canonical facility once linked or merged in `DestinationCleanupModal`.
   - `agencies` and `charges` deduplication still use case-sensitive exact strings (confirm whether canonical normalization/aliasing is desired for agencies or charges as well).
7. **Duplicate Rows for the Same Person Inside One File:**
   - **Brand-new person appearing twice in `cleanRows`:** Intra-batch dedup merges `detainees`, `detentions`, and `charges`, but on an **existing-stay** intra-batch merge (`matchedBatchStay`), `legal_proceedings` / `habeas` from the second row are currently **not** merged into the first row's stay (whereas repeat stays in the same batch do insert `legal_proceedings`).
   - **Existing DB person appearing twice in one file:** Both rows enter `flaggedItems` independently and are diffed against the pre-commit DB snapshot rather than chaining row 1 into row 2.
8. **Blank Incoming Cells Never Clear Existing DB Data (Without Manual Override):**
   - Because merges use `COALESCE(incoming, existing)`, a partial CSV update with blank columns preserves existing DB fields (`status = 'removed'` is informational only). Clearing a populated DB field during import requires using **Edit → Clear** in `IngestionReviewModal`.
9. **Name Collisions Without ICE A# or Jacket Tie-Breaker:**
   - If two existing DB detainees share the exact same canonical name (and compatible country) and an incoming row lacks a reliable ICE A# and does not match either person's Jacket #, it does **not** flag `AMBIGUOUS_MATCH` — it falls through to `cleanRows` as a new detainee.
10. **Unrecognized `judge_ordered` Values Collapse to `'Other'` & `is_uncharged` Drift:**
    - Any non-empty, non-error text in `judge_ordered` not matching `Removal`/`VolDep`/`Old EOIR`/`No EOIR`/`Pending` becomes `'Other'`.
    - `detainees.is_uncharged` is computed on insert and on explicit `charges` overrides, but is not recomputed during a normal `STAY_UPDATE` merge that adds charges to a previously uncharged detainee.
11. **80-Statement Chunk Atomicity (Not Single-Transaction All-or-Nothing):**
    - A large import executes across multiple sequential 80-statement `db.batch()` calls. If a runtime error occurred mid-commit after chunk *N*, earlier chunks would already be committed in D1 (though pre-flight ownership and `penpal_user_id` validation run before chunk 1).
