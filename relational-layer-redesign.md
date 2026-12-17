# Relational Layer Reference: Current Schema & Ingestion Mapping

## Objective
Provide a clean, comprehensive reference of the **current** relational database schema (through migration `0011_correspondence_loc_note.sql`) and spreadsheet normalization rules in the Aildata repository.

---

## 1. Current Relational Schema (`src/database/d1_schema.sql` / `schema.sql`)

### `detainees` (Core Subject Profiles)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `TEXT PRIMARY KEY` | Unique identifier (e.g. `det_<identifier>_<rand>`) |
| `jacket_number` | `TEXT` | Jacket/booking number |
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
| `name` | `TEXT NOT NULL UNIQUE` | Normalized facility name (e.g. `SteGen`, `Clay`) |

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
| `id` | `TEXT PRIMARY KEY` | Unique identifier (`dtn_<timestamp>_<rand>`) |
| `detainee_id` | `TEXT` | FK → `detainees(id)` (`ON DELETE CASCADE`) |
| `category` | `TEXT` | Source import category / sheet name (`manual_entry` or `import_<sheet>`) |
| `book_date_gcj` | `TEXT` | GCJ booking date (`YYYY-MM-DD`) |
| `departure_date` | `TEXT` | Departure / release date (`YYYY-MM-DD`, or `NULL` if currently in custody) |
| `cell` | `TEXT` | Housing / cell / pod |
| `days_prior_facility` | `INTEGER` | Days held in prior facility before GCJ |
| `came_from` | `INTEGER` | FK → `facilities(id)` (`ON DELETE SET NULL`) |
| `sent_to` | `INTEGER` | FK → `facilities(id)` (`ON DELETE SET NULL`) |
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

### `correspondence` (Active Penpals & Location / Former Penpal Notes)
| Column Name | Data Type | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Auto-incrementing ID |
| `detainee_id` | `TEXT` | FK → `detainees(id)` (`ON DELETE CASCADE`) |
| `penpal` | `TEXT` | Active GCJ penpal name (counted in `"Current with Penpal"` KPIs) |
| `loc_note` | `TEXT` | Prior-facility location note / former penpal (`locnote/former penpal`; excluded from active penpal KPIs) |

---

## 2. Current Normalization & Field Aliases (`worker/src/normalizer.ts`)

The Worker uses `ALIAS_MAP`, lookup resolution (`worker/src/lookupResolver.ts`), and Excel formula sanitizers:
- **Detainee aliases:** `jacket_number` (excludes `Duplicate Jacket #`), `name`, `age`, `race`, `sex`, `country` (strips `"Unclear: ..."`, `0`, `FALSE`, `#...`), `ice_case_number` (includes `A-num`, strips `#...` / `FALSE`).
- **Detention aliases:** `book_date_gcj`, `departure_date` (`=TODAY()` stripped client-side as active custody), `cell`, `days_prior_facility`, `came_from` & `sent_to` (strips cross-sheet `A#match w/...` / `FullMatch` / `PartMatch` / `"Unclear: ..."` suffixes and resolves to `facilities.id`), `delivering_agency` (resolves to `agencies.id`).
- **Charges:** `charges` (split on `;` and newlines).
- **Legal & Habeas aliases:** `judge_ordered` (rejects A-numbers, `"Enter dec date:"`, `"Unclear: ..."`, `FALSE`, `#...`), `decision_date` (strict `YYYY-MM-DD` calendar dates only), `habeas_notes` (includes `Habeas/addl info`, strips `#...`/`0`/`FALSE`, stored in `habeas` and linked via `legal_proceedings.habeus_id`).
- **Correspondence aliases:** `penpal`, `loc_note` (`locnote/former penpal`, `LocNote & Fmr. Penpal`, `Existing Note or former penpal`, strips `"Unclear: ..."`, `0`, `FALSE`, `#...`).
- **Intentionally Unmapped Sheet-Only Helpers:** `Day wait`, `Duplicate Jacket # (came back?)`, `new A#`, and `Sorted` remain only in raw `dynamic_records.data_json`.
