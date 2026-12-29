# Relational Layer Reference: Current Schema & Ingestion Mapping

## Objective
Provide a clean, comprehensive reference of the **current** relational database schema (through migration `0030_monthly_rollups.sql`) and spreadsheet normalization rules in the Aildata repository.

---

## 1. Current Relational Schema (`src/database/d1_schema.sql` / `schema.sql`)

### `detainees` (Core Subject Profiles)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `TEXT PRIMARY KEY` | Opaque unique identifier (`det_<uuid>` via `crypto.randomUUID()`) |
| `name` | `TEXT` | Detainee full name |
| `age` | `TEXT` | Age |
| `race` | `TEXT` | Race |
| `sex` | `TEXT` | Sex / Gender |
| `country` | `TEXT` | Normalized country of origin / nationality |
| `ice_case_number` | `TEXT` | ICE Case Number / A-Number |
| `is_uncharged` | `INTEGER DEFAULT 0` | Flag for uncharged status |
| `created_at` | `DATETIME` | Creation timestamp |
| `updated_at` | `DATETIME` | Last update timestamp |

### `facilities` (Normalized Holding & Transfer Facilities)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Facility lookup ID |
| `name` | `TEXT NOT NULL UNIQUE` | Canonical physical facility name (e.g. `Ste. Genevieve`, `Clay`; seeded default `"This Facility"` for `is_home = 1`) |
| `max_capacity` | `INTEGER` | Optional user-configured publicly known maximum bed capacity (`1..1,000,000`; `migrations/0028_facility_max_capacity.sql`; Admin-only on the `is_home = 1` facility) |
| `is_home` | `INTEGER NOT NULL DEFAULT 0` | `1` for the single canonical facility representing "here" (enforced by partial unique index `idx_facilities_single_home`; defaults to `"This Facility"` and re-seeded after `DELETE /api/records`; `migrations/0029_home_facility.sql`) |

### `facility_aliases` (Persistent Facility Spelling Aliases — Migration `0026`)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Alias ID |
| `alias_norm` | `TEXT NOT NULL UNIQUE` | Lowercased, whitespace-collapsed spelling variant (e.g. `stegen`) |
| `facility_id` | `INTEGER NOT NULL` | FK → `facilities(id)` (`ON DELETE CASCADE`) |
| `created_by_user_id` | `TEXT` | Optional FK → `user(id)` (`ON DELETE SET NULL`) |
| `created_at` | `DATETIME` | Creation timestamp |

### `agencies` (Normalized Delivering / Arresting Agencies)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Agency lookup ID |
| `name` | `TEXT NOT NULL UNIQUE` | Normalized delivering agency name |

### `habeas` (Normalized Habeas Corpus & Ongoing Legal Remarks)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Habeas record ID |
| `notes` | `TEXT NOT NULL` | Habeas petition notes / filing URLs |

### `detentions` (Booking & Facility Stays)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `TEXT PRIMARY KEY` | Opaque unique identifier (`dtn_<uuid>` via `crypto.randomUUID()`) |
| `detainee_id` | `TEXT` | FK → `detainees(id)` (`ON DELETE CASCADE`) |
| `category` | `TEXT` | Source import batch label (`manual_entry`, `<fileName> (YYYY-MM-DD HH:MM:SS)`, or `<fileName> [<sheetName>] (YYYY-MM-DD HH:MM:SS)`) |
| `jacket_number` | `TEXT` | Per-stay jacket/booking number (moved from `detainees` in `migrations/0023_add_detentions_jacket_number.sql` / `0024_drop_detainees_jacket_number.sql`) |
| `book_date_gcj` | `TEXT` | GCJ booking date (`YYYY-MM-DD`) |
| `departure_date` | `TEXT` | Departure / release date (`YYYY-MM-DD`, or `NULL` if currently in custody) |
| `cell` | `TEXT` | Housing / cell / pod |
| `days_prior_facility` | `INTEGER` | Days held in prior facility before GCJ |
| `came_from` | `INTEGER` | FK → `facilities(id)` (`ON DELETE SET NULL`) — physical origin facilities only |
| `came_from_note` | `TEXT` | Free-text origin / transfer-from context or quarantined unmapped origin text (`migrations/0027_came_from_note.sql`) |
| `came_from_note_reviewed` | `INTEGER NOT NULL DEFAULT 0` | `1` when an analyst explicitly marks an unmapped `came_from_note` as Note-Only (`came_from = NULL`), removing it from the Unmapped Origins queue (`migrations/0027_came_from_note.sql`) |
| `sent_to` | `INTEGER` | FK → `facilities(id)` (`ON DELETE SET NULL`) — physical destination facilities only |
| `exit_outcome` | `TEXT` | Controlled departure outcome (`Transferred`, `Released / Bond`, `Removed / Deported`, `Voluntary Departure`, `Other`; `migrations/0026_destination_and_facility_aliases.sql`) |
| `sent_to_note` | `TEXT` | Free-text destination / exit note or quarantined unmapped destination text (`migrations/0026_destination_and_facility_aliases.sql`) |
| `delivering_agency` | `INTEGER` | FK → `agencies(id)` (`ON DELETE SET NULL`) |
| `created_at` | `DATETIME` | Creation timestamp |

> **Computed Dynamically (Not Stored):** `days_in_gcj` (`Departure/Today − Book Date`), `stay_count` (`Returned?`), and `day_wait` (`Departure Date − Decision Date` for departed stays) are computed dynamically in SQL (`GET /api/detainees` and `worker/src/analytics.ts`).

### `charges` (Legal Charges linked to bookings)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Auto-incrementing ID |
| `detention_id` | `TEXT` | FK → `detentions(id)` (`ON DELETE CASCADE`) |
| `charge_description` | `TEXT` | Individual criminal/legal charge (split on `;` or newline) |

### `legal_proceedings` (Judge orders, decision dates, habeas FK)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Auto-incrementing ID |
| `detention_id` | `TEXT` | FK → `detentions(id)` (`ON DELETE CASCADE`) |
| `habeus_id` | `INTEGER` | FK → `habeas(id)` (`ON DELETE SET NULL`) |
| `judge_ordered` | `TEXT` | Normalized EOIR outcome (`Removal`, `VolDep`, `Old EOIR`, `No EOIR`, `Pending`, `Other`) |
| `decision_date` | `TEXT` | Strict parsed `YYYY-MM-DD` decision date |

### `correspondence` (Active Penpals, Penpal History & Location / Former Penpal Notes)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Auto-incrementing ID |
| `detainee_id` | `TEXT` | FK → `detainees(id)` (`ON DELETE CASCADE`) |
| `penpal` | `TEXT` | Penpal name (free text or the linked account's display name); active rows (`is_active = 1`) count in `"Current with Penpal"` KPIs |
| `penpal_user_id` | `TEXT` | Optional FK → `user(id)` (`ON DELETE SET NULL`) linking the match to a registered volunteer account (`migrations/0018_penpal_roles_and_notes.sql`) |
| `loc_note` | `TEXT` | Prior-facility location note / former penpal (`locnote/former penpal`; excluded from active penpal KPIs) |
| `is_active` | `INTEGER NOT NULL DEFAULT 1` | `1` = current match; `0` = ended/disabled history row (`migrations/0016_correspondence_history.sql`) |
| `assigned_at` | `DATETIME` | When the match was created |
| `ended_at` | `DATETIME` | When the match ended (`NULL` while active); bounds what a former penpal may see |

### `correspondence_notes` (Dated Outreach Check-In Notes)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Auto-incrementing ID |
| `detainee_id` | `TEXT NOT NULL` | FK → `detainees(id)` (`ON DELETE CASCADE`) |
| `correspondence_id` | `INTEGER` | FK → `correspondence(id)` (`ON DELETE SET NULL`) — the match the note was logged under |
| `author_user_id` / `author_email` / `author_name` | `TEXT` | Author (`author_user_id` FK → `user(id)`, `ON DELETE SET NULL`) |
| `note` | `TEXT NOT NULL` | Note text (max 2,000 chars enforced by the API) |
| `is_hidden` | `INTEGER NOT NULL DEFAULT 0` | `1` = hidden by an administrator; invisible to all non-admin roles (`migrations/0020_correspondence_note_hiding.sql`) |
| `hidden_at` / `hidden_by_user_id` / `hidden_by_email` / `hidden_reason` | `DATETIME` / `TEXT` | Admin-only moderation metadata |
| `created_at` | `DATETIME` | Creation timestamp |

### `penpal_change_reports` (Penpal-Submitted Data Corrections)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Auto-incrementing ID |
| `detainee_id` | `TEXT NOT NULL` | FK → `detainees(id)` (`ON DELETE CASCADE`) |
| `detention_id` | `TEXT` | Optional FK → `detentions(id)` (`ON DELETE SET NULL`) for stay-level fields |
| `field_name` | `TEXT NOT NULL` | `ice_case_number` (A#), `country` (Country of Origin), or `judge_ordered` (EOIR Case Status) |
| `current_value` / `proposed_value` / `reporter_notes` | `TEXT` | Snapshot of the value at submission, the suggested value, and optional reporter notes |
| `status` | `TEXT NOT NULL DEFAULT 'pending'` | `pending`, `approved`, or `rejected` |
| `submitted_by_user_id` / `submitted_by_email` / `submitted_by_name`, `submitted_at` | `TEXT` / `DATETIME` | Submitter (FK → `user(id)`, `ON DELETE SET NULL`) and timestamp |
| `reviewed_by_user_id` / `reviewed_by_email` / `reviewed_by_name`, `reviewed_at`, `review_note`, `applied_value` | `TEXT` / `DATETIME` | Analyst/admin review outcome and the normalized value actually applied (`migrations/0021_penpal_change_reports.sql`); `reviewed_by_user_id`, `reviewed_by_email`, and internal `review_note` are redacted (`null`) by `GET /api/change-reports` for non-approving roles (`penpal`, `penpal_coordinator`) |

### `penpal_support_reports` (Commissary / IC Solutions / Goldpass / Other Support Amounts)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Auto-incrementing ID |
| `detainee_id` | `TEXT NOT NULL` | FK → `detainees(id)` (`ON DELETE CASCADE`) |
| `product_type` | `TEXT NOT NULL` | `Commissary`, `IC Solutions`, `Goldpass`, or `Other` |
| `product_other_detail` | `TEXT` | Free-text description when `product_type = 'Other'` |
| `amount_cents` | `INTEGER NOT NULL` | Dollar amount stored as integer cents (`1..10,000,000`) |
| `report_date` | `TEXT NOT NULL` | Calendar date of the support (`YYYY-MM-DD`) |
| `notes` | `TEXT` | Optional notes |
| `submitted_by_user_id` / `submitted_by_email` / `submitted_by_name`, `created_at` | `TEXT` / `DATETIME` | Submitter (FK → `user(id)`, `ON DELETE SET NULL`) and timestamp (`migrations/0022_penpal_support_reports.sql`) |

### `penpal_groups` (Color-Themed Outreach Groups)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Auto-incrementing group ID (`migrations/0025_penpal_groups.sql`) |
| `name` | `TEXT NOT NULL` | Unique case-insensitive group name (`idx_penpal_groups_name` on `LOWER(name)`, max 60 chars) |
| `color` | `TEXT NOT NULL DEFAULT 'blue'` | Color token (`blue`, `orange`, `green`, `purple`, `red`, `teal`, `pink`, `yellow`) |
| `created_by_user_id` | `TEXT` | Optional FK → `user(id)` (`ON DELETE SET NULL`) |
| `created_at` | `DATETIME` | Creation timestamp |

### `penpal_group_members` (Group Memberships for Penpals & Coordinators)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `group_id` | `INTEGER NOT NULL` | Composite PK part 1; FK → `penpal_groups(id)` (`ON DELETE CASCADE`) |
| `user_id` | `TEXT NOT NULL` | Composite PK part 2; FK → `user(id)` (`ON DELETE CASCADE`); indexed via `(user_id, group_id)`. A `penpal` belongs to at most 1 group; a `penpal_coordinator` may belong to several |
| `added_by_user_id` | `TEXT` | User ID of the analyst/admin who added the member |
| `added_at` | `DATETIME` | Membership timestamp |

### Permanent Zero-PII Rollup Archives (`aggregate_rollups` & `monthly_rollups` — Migration `0030`)
- **`aggregate_rollups`:** Permanent daily active-custody snapshots (`snapshot_date`, `total_active`, `total_released`, `with_penpal`, `home_max_capacity`, plus `< 5`-suppressed active `by_country_json`, `by_agency_json`, `by_sex_json`).
- **`monthly_rollups`:** Permanent monthly longitudinal summaries (`month`, `bookings_count`, `departures_count`, `active_end_of_month`, `with_penpal_end_of_month`, `home_max_capacity`, `< 5`-suppressed `los_median_days` / `los_p75_days` / `post_decision_wait_median_days`, and `< 5`-suppressed `exit_outcomes_json`, `by_age_group_json`, `by_country_json`, `by_agency_json`, `support_totals_cents_json`). Protected by default during database resets (`DELETE /api/records`) unless `&includeRollups=true` is explicitly passed.

---

## 2. Current Normalization & Field Aliases (`worker/src/normalizer.ts`)

The Worker uses `ALIAS_MAP`, lookup resolution (`worker/src/lookupResolver.ts`), and Excel formula sanitizers:
- **Detainee aliases:** `name`, `age`, `race`, `sex`, `country` (strips `"Unclear: ..."`, `0`, `FALSE`, `#...`), `ice_case_number` (includes `A-num`, strips `#...` / `FALSE`).
- **Detention aliases:** `jacket_number` (excludes `Duplicate Jacket #`), `book_date_gcj`, `departure_date` (`=TODAY()` stripped client-side as active custody), `cell`, `days_prior_facility`, `came_from` / `came_from_note` (strips cross-sheet `A#match w/...` / `FullMatch` / `PartMatch` / `"Unclear: ..."` suffixes and classifies via `classifyOriginText()` against `facilities` + `facility_aliases`, compound Facility + Note splits, explicit facility-type names, and US `"City, ST"` / `"City ST"` / `"Facility (ST)"` locations; unrecognized text quarantined in `came_from_note` for curation in `DestinationCleanupModal`), `sent_to` / `exit_outcome` / `sent_to_note` (classified via `classifyDestinationText()` with the same 4 physical facility formats plus outcome keywords; unrecognized text quarantined in `sent_to_note`), `delivering_agency` (resolves to `agencies.id`).
- **Charges:** `charges` (split on `;` and newlines).
- **Legal & Habeas aliases:** `judge_ordered` (rejects A-numbers, `"Enter dec date:"`, `"Unclear: ..."`, `FALSE`, `#...`), `decision_date` (strict `YYYY-MM-DD` calendar dates only), `habeas_notes` (includes `Habeas/addl info`, strips `#...`/`0`/`FALSE`, stored in `habeas` and linked via `legal_proceedings.habeus_id`).
- **Correspondence aliases:** `penpal`, `loc_note` (`locnote/former penpal`, `LocNote & Fmr. Penpal`, `Existing Note or former penpal`, strips `"Unclear: ..."`, `0`, `FALSE`, `#...`).
- **Intentionally Unmapped Sheet-Only Helpers:** `Day wait`, `Duplicate Jacket # (came back?)`, `new A#`, and `Sorted` remain only in raw `dynamic_records.data_json`.
