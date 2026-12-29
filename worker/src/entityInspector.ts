// ============================================================================
// Admin Normalized Relational Entity Inspector (D1 / SQLite)
// Strictly allowlisted, parameterized, bounded server-side pagination for
// inspecting grouped counts, repeat occurrences (COUNT > 1), and raw rows.
// ============================================================================

export type EntityTableName =
  | 'detainees'
  | 'detentions'
  | 'charges'
  | 'legal_proceedings'
  | 'correspondence'
  | 'correspondence_notes'
  | 'facilities'
  | 'agencies'
  | 'habeas';

export const ALLOWED_ENTITY_TABLES = new Set<EntityTableName>([
  'detainees',
  'detentions',
  'charges',
  'legal_proceedings',
  'correspondence',
  'correspondence_notes',
  'facilities',
  'agencies',
  'habeas',
]);

export function isAllowedEntityTable(value: string): value is EntityTableName {
  return ALLOWED_ENTITY_TABLES.has(value as EntityTableName);
}

export interface EntityGroupOption {
  key: string;
  label: string;
}

export interface EntityInspectorColumn {
  key: string;
  label: string;
  align?: 'left' | 'right';
}

export interface EntityInspectorQuery {
  table: EntityTableName;
  mode: 'grouped' | 'rows';
  groupBy?: string;
  repeatsOnly?: boolean;
  search?: string;
  sortBy?: 'count' | 'label';
  sortOrder?: 'asc' | 'desc';
  limit: number;
  offset: number;
}

export interface EntityInspectorResponse {
  table: EntityTableName;
  mode: 'grouped' | 'rows';
  groupBy: string;
  groupOptions: EntityGroupOption[];
  repeatsOnly: boolean;
  sortBy: 'count' | 'label';
  sortOrder: 'asc' | 'desc';
  columns: EntityInspectorColumn[];
  rows: Record<string, string | number | null>[];
  total: number;
  totalTableRows: number;
  repeatGroupsCount: number;
  limit: number;
  offset: number;
}

interface GroupedSpec {
  selectSql: string;
  fromSql: string;
  groupBySql: string;
  labelExpr: string;
  countExpr: string;
  searchExprs: string[];
  columns: EntityInspectorColumn[];
  isAggregated: boolean; // false for facilities/agencies pre-aggregated per-row lookups
}

interface RowsSpec {
  selectSql: string;
  fromSql: string;
  orderSql: string;
  searchExprs: string[];
  columns: EntityInspectorColumn[];
}

interface TableInspectorConfig {
  defaultGroupBy: string;
  groupOptions: EntityGroupOption[];
  grouped: Record<string, GroupedSpec>;
  rows: RowsSpec;
}

const TABLE_CONFIGS: Record<EntityTableName, TableInspectorConfig> = {
  detainees: {
    defaultGroupBy: 'name',
    groupOptions: [
      { key: 'name', label: 'Name' },
      { key: 'ice_case_number', label: 'ICE Case #' },
      { key: 'country', label: 'Country' },
    ],
    grouped: {
      name: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(d.name), ''), '(Empty)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(d.name), ''), '(Empty)') AS label,
          COUNT(*) AS count,
          COUNT(DISTINCT NULLIF(TRIM(d.country), '')) AS distinct_countries,
          COUNT(DISTINCT NULLIF(TRIM(d.ice_case_number), '')) AS distinct_a_nums
        `,
        fromSql: 'FROM detainees d',
        groupBySql: `GROUP BY LOWER(COALESCE(NULLIF(TRIM(d.name), ''), '(Empty)'))`,
        searchExprs: [`LOWER(COALESCE(d.name, '')) LIKE ?`, `LOWER(COALESCE(d.ice_case_number, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Name' },
          { key: 'count', label: 'Rows', align: 'right' },
          { key: 'distinct_a_nums', label: 'A#s', align: 'right' },
          { key: 'distinct_countries', label: 'Countries', align: 'right' },
        ],
      },
      ice_case_number: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(d.ice_case_number), ''), '(Empty)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(d.ice_case_number), ''), '(Empty)') AS label,
          COUNT(*) AS count,
          COUNT(DISTINCT LOWER(NULLIF(TRIM(d.name), ''))) AS distinct_names,
          substr(COALESCE(GROUP_CONCAT(DISTINCT NULLIF(TRIM(d.name), '')), ''), 1, 120) AS sample_names
        `,
        fromSql: 'FROM detainees d',
        groupBySql: `GROUP BY LOWER(COALESCE(NULLIF(TRIM(d.ice_case_number), ''), '(Empty)'))`,
        searchExprs: [`LOWER(COALESCE(d.ice_case_number, '')) LIKE ?`, `LOWER(COALESCE(d.name, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'ICE Case #' },
          { key: 'count', label: 'Rows', align: 'right' },
          { key: 'distinct_names', label: 'Distinct Names', align: 'right' },
          { key: 'sample_names', label: 'Sample Names' },
        ],
      },
      country: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(d.country), ''), '(Unknown)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(d.country), ''), '(Unknown)') AS label,
          COUNT(*) AS count,
          COUNT(DISTINCT NULLIF(TRIM(d.ice_case_number), '')) AS with_ice_case
        `,
        fromSql: 'FROM detainees d',
        groupBySql: `GROUP BY LOWER(COALESCE(NULLIF(TRIM(d.country), ''), '(Unknown)'))`,
        searchExprs: [`LOWER(COALESCE(d.country, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Country' },
          { key: 'count', label: 'Detainees', align: 'right' },
          { key: 'with_ice_case', label: 'Distinct A#s', align: 'right' },
        ],
      },
    },
    rows: {
      selectSql: `
        d.name,
        (SELECT GROUP_CONCAT(DISTINCT NULLIF(TRIM(dt.jacket_number), '')) FROM detentions dt WHERE dt.detainee_id = d.id) AS jacket_number,
        d.ice_case_number,
        d.country,
        d.sex,
        d.age,
        substr(COALESCE(d.created_at, ''), 1, 10) AS created_at
      `,
      fromSql: 'FROM detainees d',
      orderSql: 'ORDER BY d.created_at DESC, d.name ASC',
      searchExprs: [
        `LOWER(COALESCE(d.name, '')) LIKE ?`,
        `EXISTS (SELECT 1 FROM detentions dt WHERE dt.detainee_id = d.id AND LOWER(COALESCE(dt.jacket_number, '')) LIKE ?)`,
        `LOWER(COALESCE(d.ice_case_number, '')) LIKE ?`,
        `LOWER(COALESCE(d.country, '')) LIKE ?`,
      ],
      columns: [
        { key: 'name', label: 'Name' },
        { key: 'jacket_number', label: 'Jacket #(s)' },
        { key: 'ice_case_number', label: 'ICE Case #' },
        { key: 'country', label: 'Country' },
        { key: 'sex', label: 'Sex' },
        { key: 'age', label: 'Age', align: 'right' },
        { key: 'created_at', label: 'Created' },
      ],
    },
  },

  detentions: {
    defaultGroupBy: 'detainee',
    groupOptions: [
      { key: 'detainee', label: 'Detainee (Repeat Stays)' },
      { key: 'jacket_number', label: 'Jacket #' },
      { key: 'cell', label: 'Housing Cell' },
      { key: 'category', label: 'Import Batch' },
    ],
    grouped: {
      detainee: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(d.name), ''), dt.detainee_id, '(Unknown)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(d.name), ''), dt.detainee_id, '(Unknown)') AS label,
          COALESCE(GROUP_CONCAT(DISTINCT NULLIF(TRIM(dt.jacket_number), '')), '') AS jacket_number,
          COUNT(*) AS count,
          MIN(dt.book_date_gcj) AS first_book,
          MAX(dt.book_date_gcj) AS latest_book
        `,
        fromSql: 'FROM detentions dt LEFT JOIN detainees d ON d.id = dt.detainee_id',
        groupBySql: 'GROUP BY dt.detainee_id',
        searchExprs: [`LOWER(COALESCE(d.name, '')) LIKE ?`, `LOWER(COALESCE(dt.jacket_number, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Detainee' },
          { key: 'jacket_number', label: 'Jacket #(s)' },
          { key: 'count', label: 'Stays', align: 'right' },
          { key: 'first_book', label: 'First Booked' },
          { key: 'latest_book', label: 'Latest Booked' },
        ],
      },
      jacket_number: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(dt.jacket_number), ''), '(Empty)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(dt.jacket_number), ''), '(Empty)') AS label,
          COUNT(*) AS count,
          COUNT(DISTINCT dt.detainee_id) AS distinct_detainees,
          substr(COALESCE(GROUP_CONCAT(DISTINCT NULLIF(TRIM(d.name), '')), ''), 1, 120) AS sample_names
        `,
        fromSql: 'FROM detentions dt LEFT JOIN detainees d ON d.id = dt.detainee_id',
        groupBySql: `GROUP BY LOWER(COALESCE(NULLIF(TRIM(dt.jacket_number), ''), '(Empty)'))`,
        searchExprs: [`LOWER(COALESCE(dt.jacket_number, '')) LIKE ?`, `LOWER(COALESCE(d.name, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Jacket #' },
          { key: 'count', label: 'Stays', align: 'right' },
          { key: 'distinct_detainees', label: 'Detainees', align: 'right' },
          { key: 'sample_names', label: 'Sample Names' },
        ],
      },
      cell: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(dt.cell), ''), '(Empty)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(dt.cell), ''), '(Empty)') AS label,
          COUNT(*) AS count,
          COUNT(DISTINCT dt.detainee_id) AS distinct_detainees
        `,
        fromSql: 'FROM detentions dt',
        groupBySql: `GROUP BY LOWER(COALESCE(NULLIF(TRIM(dt.cell), ''), '(Empty)'))`,
        searchExprs: [`LOWER(COALESCE(dt.cell, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Housing Cell' },
          { key: 'count', label: 'Stays', align: 'right' },
          { key: 'distinct_detainees', label: 'Distinct Detainees', align: 'right' },
        ],
      },
      category: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(dt.category), ''), '(Orphaned / Manual)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(dt.category), ''), '(Orphaned / Manual)') AS label,
          COUNT(*) AS count,
          COUNT(DISTINCT dt.detainee_id) AS distinct_detainees
        `,
        fromSql: 'FROM detentions dt',
        groupBySql: `GROUP BY COALESCE(NULLIF(TRIM(dt.category), ''), '(Orphaned / Manual)')`,
        searchExprs: [`LOWER(COALESCE(dt.category, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Import Batch' },
          { key: 'count', label: 'Stays', align: 'right' },
          { key: 'distinct_detainees', label: 'Distinct Detainees', align: 'right' },
        ],
      },
    },
    rows: {
      selectSql: `
        COALESCE(d.name, dt.detainee_id) AS detainee_name,
        dt.jacket_number,
        dt.book_date_gcj,
        CASE
          WHEN dt.departure_date IS NULL
            OR TRIM(dt.departure_date) = ''
            OR LOWER(TRIM(dt.departure_date)) IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
          THEN 'In Custody'
          ELSE dt.departure_date
        END AS departure_date,
        dt.cell,
        f_from.name AS came_from,
        dt.came_from_note,
        dt.exit_outcome,
        f_to.name AS sent_to,
        dt.sent_to_note,
        a.name AS delivering_agency
      `,
      fromSql: `
        FROM detentions dt
        LEFT JOIN detainees d ON d.id = dt.detainee_id
        LEFT JOIN facilities f_from ON f_from.id = dt.came_from
        LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
        LEFT JOIN agencies a ON a.id = dt.delivering_agency
      `,
      orderSql: 'ORDER BY dt.book_date_gcj DESC, dt.created_at DESC',
      searchExprs: [
        `LOWER(COALESCE(d.name, '')) LIKE ?`,
        `LOWER(COALESCE(dt.jacket_number, '')) LIKE ?`,
        `LOWER(COALESCE(dt.cell, '')) LIKE ?`,
        `LOWER(COALESCE(f_from.name, '')) LIKE ?`,
        `LOWER(COALESCE(dt.came_from_note, '')) LIKE ?`,
        `LOWER(COALESCE(dt.exit_outcome, '')) LIKE ?`,
        `LOWER(COALESCE(f_to.name, '')) LIKE ?`,
        `LOWER(COALESCE(dt.sent_to_note, '')) LIKE ?`,
        `LOWER(COALESCE(a.name, '')) LIKE ?`,
      ],
      columns: [
        { key: 'detainee_name', label: 'Detainee' },
        { key: 'jacket_number', label: 'Jacket #' },
        { key: 'book_date_gcj', label: 'Booked' },
        { key: 'departure_date', label: 'Exit Date' },
        { key: 'cell', label: 'Cell' },
        { key: 'came_from', label: 'Came From' },
        { key: 'came_from_note', label: 'Came From Note' },
        { key: 'exit_outcome', label: 'Exit Outcome' },
        { key: 'sent_to', label: 'Sent To' },
        { key: 'sent_to_note', label: 'Sent To Note' },
        { key: 'delivering_agency', label: 'Agency' },
      ],
    },
  },

  charges: {
    defaultGroupBy: 'charge_description',
    groupOptions: [
      { key: 'charge_description', label: 'Charge Description' },
      { key: 'detention', label: 'Detention Stay (Multi-Charge)' },
    ],
    grouped: {
      charge_description: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(c.charge_description), ''), '(Empty)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(c.charge_description), ''), '(Empty)') AS label,
          COUNT(*) AS count,
          COUNT(DISTINCT dt.detainee_id) AS distinct_detainees
        `,
        fromSql: 'FROM charges c LEFT JOIN detentions dt ON dt.id = c.detention_id',
        groupBySql: `GROUP BY LOWER(COALESCE(NULLIF(TRIM(c.charge_description), ''), '(Empty)'))`,
        searchExprs: [`LOWER(COALESCE(c.charge_description, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Charge Description' },
          { key: 'count', label: 'Occurrences', align: 'right' },
          { key: 'distinct_detainees', label: 'Distinct Detainees', align: 'right' },
        ],
      },
      detention: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(d.name), ''), c.detention_id, '(Unknown)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(d.name), ''), c.detention_id, '(Unknown)') AS label,
          dt.book_date_gcj AS book_date_gcj,
          COUNT(*) AS count,
          substr(COALESCE(GROUP_CONCAT(c.charge_description, '; '), ''), 1, 120) AS sample_charges
        `,
        fromSql: `
          FROM charges c
          LEFT JOIN detentions dt ON dt.id = c.detention_id
          LEFT JOIN detainees d ON d.id = dt.detainee_id
        `,
        groupBySql: 'GROUP BY c.detention_id',
        searchExprs: [`LOWER(COALESCE(d.name, '')) LIKE ?`, `LOWER(COALESCE(c.charge_description, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Detainee' },
          { key: 'book_date_gcj', label: 'Book Date' },
          { key: 'count', label: 'Charges', align: 'right' },
          { key: 'sample_charges', label: 'Charges Preview' },
        ],
      },
    },
    rows: {
      selectSql: `
        COALESCE(d.name, c.detention_id) AS detainee_name,
        dt.jacket_number,
        dt.book_date_gcj,
        c.charge_description
      `,
      fromSql: `
        FROM charges c
        LEFT JOIN detentions dt ON dt.id = c.detention_id
        LEFT JOIN detainees d ON d.id = dt.detainee_id
      `,
      orderSql: 'ORDER BY c.id DESC',
      searchExprs: [
        `LOWER(COALESCE(d.name, '')) LIKE ?`,
        `LOWER(COALESCE(c.charge_description, '')) LIKE ?`,
      ],
      columns: [
        { key: 'detainee_name', label: 'Detainee' },
        { key: 'jacket_number', label: 'Jacket #' },
        { key: 'book_date_gcj', label: 'Book Date' },
        { key: 'charge_description', label: 'Charge Description' },
      ],
    },
  },

  legal_proceedings: {
    defaultGroupBy: 'judge_ordered',
    groupOptions: [
      { key: 'judge_ordered', label: 'Judge Ordered' },
      { key: 'decision_date', label: 'Decision Date' },
      { key: 'detention', label: 'Detention Stay' },
    ],
    grouped: {
      judge_ordered: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(lp.judge_ordered), ''), '(None)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(lp.judge_ordered), ''), '(None)') AS label,
          COUNT(*) AS count,
          COUNT(DISTINCT dt.detainee_id) AS distinct_detainees,
          SUM(CASE WHEN lp.habeus_id IS NOT NULL THEN 1 ELSE 0 END) AS with_habeas
        `,
        fromSql: 'FROM legal_proceedings lp LEFT JOIN detentions dt ON dt.id = lp.detention_id',
        groupBySql: `GROUP BY LOWER(COALESCE(NULLIF(TRIM(lp.judge_ordered), ''), '(None)'))`,
        searchExprs: [`LOWER(COALESCE(lp.judge_ordered, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Judge Ordered' },
          { key: 'count', label: 'Rows', align: 'right' },
          { key: 'distinct_detainees', label: 'Distinct Detainees', align: 'right' },
          { key: 'with_habeas', label: 'With Habeas', align: 'right' },
        ],
      },
      decision_date: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(lp.decision_date), ''), '(None)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(lp.decision_date), ''), '(None)') AS label,
          COUNT(*) AS count,
          COUNT(DISTINCT dt.detainee_id) AS distinct_detainees
        `,
        fromSql: 'FROM legal_proceedings lp LEFT JOIN detentions dt ON dt.id = lp.detention_id',
        groupBySql: `GROUP BY COALESCE(NULLIF(TRIM(lp.decision_date), ''), '(None)')`,
        searchExprs: [`LOWER(COALESCE(lp.decision_date, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Decision Date' },
          { key: 'count', label: 'Proceedings', align: 'right' },
          { key: 'distinct_detainees', label: 'Distinct Detainees', align: 'right' },
        ],
      },
      detention: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(d.name), ''), lp.detention_id, '(Unknown)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(d.name), ''), lp.detention_id, '(Unknown)') AS label,
          dt.book_date_gcj AS book_date_gcj,
          COUNT(*) AS count
        `,
        fromSql: `
          FROM legal_proceedings lp
          LEFT JOIN detentions dt ON dt.id = lp.detention_id
          LEFT JOIN detainees d ON d.id = dt.detainee_id
        `,
        groupBySql: 'GROUP BY lp.detention_id',
        searchExprs: [`LOWER(COALESCE(d.name, '')) LIKE ?`, `LOWER(COALESCE(lp.judge_ordered, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Detainee' },
          { key: 'book_date_gcj', label: 'Book Date' },
          { key: 'count', label: 'Proceedings', align: 'right' },
        ],
      },
    },
    rows: {
      selectSql: `
        COALESCE(d.name, lp.detention_id) AS detainee_name,
        dt.book_date_gcj,
        lp.judge_ordered,
        lp.decision_date,
        substr(COALESCE(h.notes, ''), 1, 120) AS habeas_notes
      `,
      fromSql: `
        FROM legal_proceedings lp
        LEFT JOIN detentions dt ON dt.id = lp.detention_id
        LEFT JOIN detainees d ON d.id = dt.detainee_id
        LEFT JOIN habeas h ON h.id = lp.habeus_id
      `,
      orderSql: 'ORDER BY lp.id DESC',
      searchExprs: [
        `LOWER(COALESCE(d.name, '')) LIKE ?`,
        `LOWER(COALESCE(lp.judge_ordered, '')) LIKE ?`,
        `LOWER(COALESCE(lp.decision_date, '')) LIKE ?`,
        `LOWER(COALESCE(h.notes, '')) LIKE ?`,
      ],
      columns: [
        { key: 'detainee_name', label: 'Detainee' },
        { key: 'book_date_gcj', label: 'Book Date' },
        { key: 'judge_ordered', label: 'Judge Ordered' },
        { key: 'decision_date', label: 'Decision Date' },
        { key: 'habeas_notes', label: 'Habeas Notes' },
      ],
    },
  },

  correspondence: {
    defaultGroupBy: 'penpal',
    groupOptions: [
      { key: 'penpal', label: 'Penpal Name' },
      { key: 'detainee', label: 'Detainee History' },
      { key: 'loc_note', label: 'LocNote / Fmr. Penpal' },
    ],
    grouped: {
      penpal: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(cp.penpal), ''), '(Unassigned / Note-Only)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(cp.penpal), ''), '(Unassigned / Note-Only)') AS label,
          COUNT(*) AS count,
          SUM(CASE WHEN COALESCE(cp.is_active, 1) = 1 THEN 1 ELSE 0 END) AS active_count,
          SUM(CASE WHEN COALESCE(cp.is_active, 1) = 0 THEN 1 ELSE 0 END) AS disabled_count,
          SUM(CASE WHEN cp.penpal_user_id IS NOT NULL THEN 1 ELSE 0 END) AS linked_count
        `,
        fromSql: 'FROM correspondence cp',
        groupBySql: `GROUP BY LOWER(COALESCE(NULLIF(TRIM(cp.penpal), ''), '(Unassigned / Note-Only)'))`,
        searchExprs: [`LOWER(COALESCE(cp.penpal, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Penpal' },
          { key: 'count', label: 'Total', align: 'right' },
          { key: 'active_count', label: 'Matched', align: 'right' },
          { key: 'disabled_count', label: 'Ended', align: 'right' },
          { key: 'linked_count', label: 'Linked Acct', align: 'right' },
        ],
      },
      detainee: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(d.name), ''), cp.detainee_id, '(Unknown)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(d.name), ''), cp.detainee_id, '(Unknown)') AS label,
          COUNT(*) AS count,
          SUM(CASE WHEN COALESCE(cp.is_active, 1) = 1 THEN 1 ELSE 0 END) AS active_count,
          SUM(CASE WHEN COALESCE(cp.is_active, 1) = 0 THEN 1 ELSE 0 END) AS disabled_count
        `,
        fromSql: 'FROM correspondence cp LEFT JOIN detainees d ON d.id = cp.detainee_id',
        groupBySql: 'GROUP BY cp.detainee_id',
        searchExprs: [`LOWER(COALESCE(d.name, '')) LIKE ?`, `LOWER(COALESCE(cp.penpal, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Detainee' },
          { key: 'count', label: 'Rows', align: 'right' },
          { key: 'active_count', label: 'Matched', align: 'right' },
          { key: 'disabled_count', label: 'History', align: 'right' },
        ],
      },
      loc_note: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(cp.loc_note), ''), '(Empty)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(cp.loc_note), ''), '(Empty)') AS label,
          COUNT(*) AS count,
          COUNT(DISTINCT cp.detainee_id) AS distinct_detainees
        `,
        fromSql: 'FROM correspondence cp',
        groupBySql: `GROUP BY LOWER(COALESCE(NULLIF(TRIM(cp.loc_note), ''), '(Empty)'))`,
        searchExprs: [`LOWER(COALESCE(cp.loc_note, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'LocNote / Former Penpal' },
          { key: 'count', label: 'Rows', align: 'right' },
          { key: 'distinct_detainees', label: 'Distinct Detainees', align: 'right' },
        ],
      },
    },
    rows: {
      selectSql: `
        COALESCE(d.name, cp.detainee_id) AS detainee_name,
        cp.penpal,
        COALESCE(u.email, 'Legacy / Unlinked') AS account_email,
        CASE WHEN COALESCE(cp.is_active, 1) = 1 THEN 'Matched' ELSE 'Ended' END AS status,
        substr(COALESCE(cp.loc_note, ''), 1, 100) AS loc_note,
        substr(COALESCE(cp.assigned_at, ''), 1, 10) AS assigned_at,
        substr(COALESCE(cp.ended_at, ''), 1, 10) AS ended_at
      `,
      fromSql: `
        FROM correspondence cp
        LEFT JOIN detainees d ON d.id = cp.detainee_id
        LEFT JOIN user u ON u.id = cp.penpal_user_id
      `,
      orderSql: 'ORDER BY COALESCE(cp.is_active, 1) DESC, cp.id DESC',
      searchExprs: [
        `LOWER(COALESCE(d.name, '')) LIKE ?`,
        `LOWER(COALESCE(cp.penpal, '')) LIKE ?`,
        `LOWER(COALESCE(u.email, '')) LIKE ?`,
        `LOWER(COALESCE(cp.loc_note, '')) LIKE ?`,
      ],
      columns: [
        { key: 'detainee_name', label: 'Detainee' },
        { key: 'penpal', label: 'Penpal' },
        { key: 'account_email', label: 'Linked Account' },
        { key: 'status', label: 'Status' },
        { key: 'loc_note', label: 'LocNote' },
        { key: 'assigned_at', label: 'Assigned' },
        { key: 'ended_at', label: 'Ended' },
      ],
    },
  },

  correspondence_notes: {
    defaultGroupBy: 'author',
    groupOptions: [
      { key: 'author', label: 'Author' },
      { key: 'detainee', label: 'Detainee' },
      { key: 'visibility', label: 'Visibility' },
    ],
    grouped: {
      author: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(cn.author_name), ''), cn.author_email, '(Unknown)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(cn.author_name), ''), cn.author_email, '(Unknown)') AS label,
          COALESCE(cn.author_email, '') AS author_email,
          COUNT(*) AS count,
          SUM(CASE WHEN COALESCE(cn.is_hidden, 0) = 1 THEN 1 ELSE 0 END) AS hidden_count,
          COUNT(DISTINCT cn.detainee_id) AS distinct_detainees,
          COALESCE(MAX(cn.created_at), '') AS latest_at
        `,
        fromSql: 'FROM correspondence_notes cn',
        groupBySql: `GROUP BY LOWER(COALESCE(cn.author_email, cn.author_name, '(Unknown)'))`,
        searchExprs: [`LOWER(COALESCE(cn.author_name, '')) LIKE ?`, `LOWER(COALESCE(cn.author_email, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Author' },
          { key: 'author_email', label: 'Email' },
          { key: 'count', label: 'Notes', align: 'right' },
          { key: 'hidden_count', label: 'Hidden', align: 'right' },
          { key: 'distinct_detainees', label: 'Detainees', align: 'right' },
          { key: 'latest_at', label: 'Latest' },
        ],
      },
      detainee: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(d.name), ''), cn.detainee_id, '(Unknown)')`,
        countExpr: 'COUNT(*)',
        selectSql: `
          COALESCE(NULLIF(TRIM(d.name), ''), cn.detainee_id, '(Unknown)') AS label,
          COUNT(*) AS count,
          SUM(CASE WHEN COALESCE(cn.is_hidden, 0) = 1 THEN 1 ELSE 0 END) AS hidden_count,
          COUNT(DISTINCT LOWER(COALESCE(cn.author_email, ''))) AS distinct_authors,
          COALESCE(MAX(cn.created_at), '') AS latest_at
        `,
        fromSql: 'FROM correspondence_notes cn LEFT JOIN detainees d ON d.id = cn.detainee_id',
        groupBySql: 'GROUP BY cn.detainee_id',
        searchExprs: [`LOWER(COALESCE(d.name, '')) LIKE ?`, `LOWER(COALESCE(cn.note, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Detainee' },
          { key: 'count', label: 'Notes', align: 'right' },
          { key: 'hidden_count', label: 'Hidden', align: 'right' },
          { key: 'distinct_authors', label: 'Authors', align: 'right' },
          { key: 'latest_at', label: 'Latest' },
        ],
      },
      visibility: {
        isAggregated: true,
        labelExpr: `CASE WHEN COALESCE(cn.is_hidden, 0) = 1 THEN 'Hidden (Admin Only)' ELSE 'Visible' END`,
        countExpr: 'COUNT(*)',
        selectSql: `
          CASE WHEN COALESCE(cn.is_hidden, 0) = 1 THEN 'Hidden (Admin Only)' ELSE 'Visible' END AS label,
          COUNT(*) AS count,
          COUNT(DISTINCT cn.detainee_id) AS distinct_detainees,
          COALESCE(MAX(cn.created_at), '') AS latest_at
        `,
        fromSql: 'FROM correspondence_notes cn',
        groupBySql: 'GROUP BY COALESCE(cn.is_hidden, 0)',
        searchExprs: [
          `LOWER(CASE WHEN COALESCE(cn.is_hidden, 0) = 1 THEN 'Hidden (Admin Only)' ELSE 'Visible' END) LIKE ?`,
          `LOWER(COALESCE(cn.hidden_reason, '')) LIKE ?`,
        ],
        columns: [
          { key: 'label', label: 'Visibility' },
          { key: 'count', label: 'Notes', align: 'right' },
          { key: 'distinct_detainees', label: 'Detainees', align: 'right' },
          { key: 'latest_at', label: 'Latest' },
        ],
      },
    },
    rows: {
      selectSql: `
        cn.id,
        COALESCE(cn.is_hidden, 0) AS is_hidden,
        CASE WHEN COALESCE(cn.is_hidden, 0) = 1 THEN 'Hidden' ELSE 'Visible' END AS visibility,
        COALESCE(d.name, cn.detainee_id) AS detainee_name,
        COALESCE(cn.author_name, cn.author_email) AS author_name,
        cn.author_email,
        substr(cn.note, 1, 140) AS note,
        cn.hidden_reason,
        cn.hidden_by_email,
        COALESCE(cn.hidden_at, '') AS hidden_at,
        COALESCE(cn.created_at, '') AS created_at
      `,
      fromSql: 'FROM correspondence_notes cn LEFT JOIN detainees d ON d.id = cn.detainee_id',
      orderSql: 'ORDER BY COALESCE(cn.is_hidden, 0) DESC, cn.created_at DESC, cn.id DESC',
      searchExprs: [
        `LOWER(COALESCE(d.name, '')) LIKE ?`,
        `LOWER(COALESCE(cn.author_name, '')) LIKE ?`,
        `LOWER(COALESCE(cn.author_email, '')) LIKE ?`,
        `LOWER(COALESCE(cn.note, '')) LIKE ?`,
        `LOWER(COALESCE(cn.hidden_reason, '')) LIKE ?`,
        `LOWER(CASE WHEN COALESCE(cn.is_hidden, 0) = 1 THEN 'hidden' ELSE 'visible' END) LIKE ?`,
      ],
      columns: [
        { key: 'detainee_name', label: 'Detainee' },
        { key: 'author_name', label: 'Author' },
        { key: 'visibility', label: 'Visibility' },
        { key: 'note', label: 'Note' },
        { key: 'hidden_reason', label: 'Hide Reason' },
        { key: 'created_at', label: 'Logged' },
      ],
    },
  },

  facilities: {
    defaultGroupBy: 'usage',
    groupOptions: [{ key: 'usage', label: 'Reference Counts (Came From / Sent To)' }],
    grouped: {
      usage: {
        isAggregated: false,
        labelExpr: 'f.name',
        countExpr: '(COALESCE(cf.c, 0) + COALESCE(st.c, 0))',
        selectSql: `
          f.id AS id,
          CASE WHEN COALESCE(f.is_home, 0) = 1 THEN '🏠 ' || f.name || ' (Here)' ELSE f.name END AS label,
          f.max_capacity AS max_capacity,
          (COALESCE(cf.c, 0) + COALESCE(st.c, 0)) AS count,
          COALESCE(cf.c, 0) AS came_from_count,
          COALESCE(st.c, 0) AS sent_to_count,
          COALESCE(al.aliases, '') AS aliases
        `,
        fromSql: `
          FROM facilities f
          LEFT JOIN (
            SELECT came_from AS fid, COUNT(*) AS c
            FROM detentions
            WHERE came_from IS NOT NULL
            GROUP BY came_from
          ) cf ON cf.fid = f.id
          LEFT JOIN (
            SELECT sent_to AS fid, COUNT(*) AS c
            FROM detentions
            WHERE sent_to IS NOT NULL
            GROUP BY sent_to
          ) st ON st.fid = f.id
          LEFT JOIN (
            SELECT facility_id AS fid, GROUP_CONCAT(alias_norm, ', ') AS aliases
            FROM facility_aliases
            GROUP BY facility_id
          ) al ON al.fid = f.id
        `,
        groupBySql: '',
        searchExprs: [`LOWER(COALESCE(f.name, '')) LIKE ?`, `LOWER(COALESCE(al.aliases, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Facility Name' },
          { key: 'max_capacity', label: 'Max Capacity', align: 'right' },
          { key: 'count', label: 'Total Refs', align: 'right' },
          { key: 'came_from_count', label: 'Came From', align: 'right' },
          { key: 'sent_to_count', label: 'Sent To', align: 'right' },
          { key: 'aliases', label: 'Aliases' },
        ],
      },
    },
    rows: {
      selectSql: `
        f.id,
        CASE WHEN COALESCE(f.is_home, 0) = 1 THEN '🏠 ' || f.name || ' (Here)' ELSE f.name END AS name,
        f.max_capacity,
        COALESCE(cf.c, 0) AS came_from_count,
        COALESCE(st.c, 0) AS sent_to_count,
        (COALESCE(cf.c, 0) + COALESCE(st.c, 0)) AS total_refs
      `,
      fromSql: `
        FROM facilities f
        LEFT JOIN (SELECT came_from AS fid, COUNT(*) AS c FROM detentions WHERE came_from IS NOT NULL GROUP BY came_from) cf ON cf.fid = f.id
        LEFT JOIN (SELECT sent_to AS fid, COUNT(*) AS c FROM detentions WHERE sent_to IS NOT NULL GROUP BY sent_to) st ON st.fid = f.id
      `,
      orderSql: 'ORDER BY COALESCE(f.is_home, 0) DESC, f.name ASC',
      searchExprs: [`LOWER(COALESCE(f.name, '')) LIKE ?`],
      columns: [
        { key: 'id', label: 'ID', align: 'right' },
        { key: 'name', label: 'Facility Name' },
        { key: 'max_capacity', label: 'Max Capacity', align: 'right' },
        { key: 'came_from_count', label: 'Came From', align: 'right' },
        { key: 'sent_to_count', label: 'Sent To', align: 'right' },
        { key: 'total_refs', label: 'Total Refs', align: 'right' },
      ],
    },
  },

  agencies: {
    defaultGroupBy: 'usage',
    groupOptions: [{ key: 'usage', label: 'Reference Counts (Delivering Agency)' }],
    grouped: {
      usage: {
        isAggregated: false,
        labelExpr: 'a.name',
        countExpr: 'COALESCE(dt.c, 0)',
        selectSql: `
          a.id AS id,
          a.name AS label,
          COALESCE(dt.c, 0) AS count,
          COALESCE(dt.dd, 0) AS distinct_detainees
        `,
        fromSql: `
          FROM agencies a
          LEFT JOIN (
            SELECT delivering_agency AS aid, COUNT(*) AS c, COUNT(DISTINCT detainee_id) AS dd
            FROM detentions
            WHERE delivering_agency IS NOT NULL
            GROUP BY delivering_agency
          ) dt ON dt.aid = a.id
        `,
        groupBySql: '',
        searchExprs: [`LOWER(COALESCE(a.name, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Agency Name' },
          { key: 'count', label: 'Detention Refs', align: 'right' },
          { key: 'distinct_detainees', label: 'Distinct Detainees', align: 'right' },
        ],
      },
    },
    rows: {
      selectSql: `
        a.id,
        a.name,
        COALESCE(dt.c, 0) AS detention_refs,
        COALESCE(dt.dd, 0) AS distinct_detainees
      `,
      fromSql: `
        FROM agencies a
        LEFT JOIN (
          SELECT delivering_agency AS aid, COUNT(*) AS c, COUNT(DISTINCT detainee_id) AS dd
          FROM detentions
          WHERE delivering_agency IS NOT NULL
          GROUP BY delivering_agency
        ) dt ON dt.aid = a.id
      `,
      orderSql: 'ORDER BY a.name ASC',
      searchExprs: [`LOWER(COALESCE(a.name, '')) LIKE ?`],
      columns: [
        { key: 'id', label: 'ID', align: 'right' },
        { key: 'name', label: 'Agency Name' },
        { key: 'detention_refs', label: 'Detention Refs', align: 'right' },
        { key: 'distinct_detainees', label: 'Distinct Detainees', align: 'right' },
      ],
    },
  },

  habeas: {
    defaultGroupBy: 'notes',
    groupOptions: [{ key: 'notes', label: 'Habeas Notes Text' }],
    grouped: {
      notes: {
        isAggregated: true,
        labelExpr: `COALESCE(NULLIF(TRIM(h.notes), ''), '(Empty)')`,
        countExpr: 'COUNT(DISTINCT h.id)',
        selectSql: `
          substr(COALESCE(NULLIF(TRIM(h.notes), ''), '(Empty)'), 1, 140) AS label,
          COUNT(DISTINCT h.id) AS count,
          COUNT(lp.id) AS linked_proceedings
        `,
        fromSql: 'FROM habeas h LEFT JOIN legal_proceedings lp ON lp.habeus_id = h.id',
        groupBySql: `GROUP BY LOWER(COALESCE(NULLIF(TRIM(h.notes), ''), '(Empty)'))`,
        searchExprs: [`LOWER(COALESCE(h.notes, '')) LIKE ?`],
        columns: [
          { key: 'label', label: 'Habeas Note' },
          { key: 'count', label: 'Habeas Rows', align: 'right' },
          { key: 'linked_proceedings', label: 'Linked Proceedings', align: 'right' },
        ],
      },
    },
    rows: {
      selectSql: `
        h.id,
        substr(COALESCE(h.notes, ''), 1, 160) AS notes,
        (SELECT COUNT(*) FROM legal_proceedings lp WHERE lp.habeus_id = h.id) AS linked_proceedings
      `,
      fromSql: 'FROM habeas h',
      orderSql: 'ORDER BY h.id DESC',
      searchExprs: [`LOWER(COALESCE(h.notes, '')) LIKE ?`],
      columns: [
        { key: 'id', label: 'ID', align: 'right' },
        { key: 'notes', label: 'Habeas Note' },
        { key: 'linked_proceedings', label: 'Linked Proceedings', align: 'right' },
      ],
    },
  },
};

const TABLE_COUNT_SQL: Record<EntityTableName, string> = {
  detainees: 'SELECT COUNT(*) AS c FROM detainees',
  detentions: 'SELECT COUNT(*) AS c FROM detentions',
  charges: 'SELECT COUNT(*) AS c FROM charges',
  legal_proceedings: 'SELECT COUNT(*) AS c FROM legal_proceedings',
  correspondence: 'SELECT COUNT(*) AS c FROM correspondence',
  correspondence_notes: 'SELECT COUNT(*) AS c FROM correspondence_notes',
  facilities: 'SELECT COUNT(*) AS c FROM facilities',
  agencies: 'SELECT COUNT(*) AS c FROM agencies',
  habeas: 'SELECT COUNT(*) AS c FROM habeas',
};

export async function inspectAdminEntityTable(
  db: D1Database,
  params: EntityInspectorQuery
): Promise<EntityInspectorResponse> {
  const config = TABLE_CONFIGS[params.table];
  const mode: 'grouped' | 'rows' = params.mode === 'rows' ? 'rows' : 'grouped';
  const groupBy =
    params.groupBy && Object.prototype.hasOwnProperty.call(config.grouped, params.groupBy)
      ? params.groupBy
      : config.defaultGroupBy;
  const repeatsOnly = Boolean(params.repeatsOnly);
  const sortBy: 'count' | 'label' = params.sortBy === 'label' ? 'label' : 'count';
  const sortOrder: 'asc' | 'desc' = params.sortOrder === 'asc' ? 'asc' : 'desc';
  const cleanSearch = (params.search || '').trim().toLowerCase().slice(0, 100);
  const likePattern = cleanSearch ? `%${cleanSearch}%` : null;

  const totalTableRows =
    (await db.prepare(TABLE_COUNT_SQL[params.table]).first<{ c: number }>())?.c ?? 0;

  if (mode === 'rows') {
    const spec = config.rows;
    const whereSql =
      likePattern && spec.searchExprs.length > 0
        ? `WHERE (${spec.searchExprs.join(' OR ')})`
        : '';
    const bindParams: any[] = likePattern ? spec.searchExprs.map(() => likePattern) : [];

    const countRow = await db
      .prepare(`SELECT COUNT(*) AS total ${spec.fromSql} ${whereSql}`)
      .bind(...bindParams)
      .first<{ total: number }>();

    const rowsRes = await db
      .prepare(`SELECT ${spec.selectSql} ${spec.fromSql} ${whereSql} ${spec.orderSql} LIMIT ? OFFSET ?`)
      .bind(...bindParams, params.limit, params.offset)
      .all<Record<string, string | number | null>>();

    return {
      table: params.table,
      mode: 'rows',
      groupBy,
      groupOptions: config.groupOptions,
      repeatsOnly: false,
      sortBy,
      sortOrder,
      columns: spec.columns,
      rows: rowsRes.results || [],
      total: Number(countRow?.total ?? 0),
      totalTableRows: Number(totalTableRows),
      repeatGroupsCount: 0,
      limit: params.limit,
      offset: params.offset,
    };
  }

  // Grouped mode (counts & repeats)
  const spec = config.grouped[groupBy];
  const whereClauses: string[] = [];
  const bindParams: any[] = [];

  if (likePattern && spec.searchExprs.length > 0) {
    whereClauses.push(`(${spec.searchExprs.join(' OR ')})`);
    for (let i = 0; i < spec.searchExprs.length; i++) bindParams.push(likePattern);
  }

  const orderDir = sortOrder === 'asc' ? 'ASC' : 'DESC';
  const orderClause =
    sortBy === 'label'
      ? `ORDER BY LOWER(label) ${orderDir}, count DESC`
      : `ORDER BY count ${orderDir}, LOWER(label) ASC`;

  if (!spec.isAggregated) {
    // Non-GROUP BY lookup tables (facilities, agencies) with pre-aggregated ref counts
    const baseWhere = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const repeatsWhere =
      whereClauses.length > 0
        ? `WHERE ${whereClauses.join(' AND ')} AND ${spec.countExpr} > 1`
        : `WHERE ${spec.countExpr} > 1`;
    const activeWhere = repeatsOnly ? repeatsWhere : baseWhere;

    const totalRow = await db
      .prepare(`SELECT COUNT(*) AS total ${spec.fromSql} ${activeWhere}`)
      .bind(...bindParams)
      .first<{ total: number }>();

    const repeatCountRow = await db
      .prepare(`SELECT COUNT(*) AS total ${spec.fromSql} ${repeatsWhere}`)
      .bind(...bindParams)
      .first<{ total: number }>();

    const rowsRes = await db
      .prepare(`SELECT ${spec.selectSql} ${spec.fromSql} ${activeWhere} ${orderClause} LIMIT ? OFFSET ?`)
      .bind(...bindParams, params.limit, params.offset)
      .all<Record<string, string | number | null>>();

    return {
      table: params.table,
      mode: 'grouped',
      groupBy,
      groupOptions: config.groupOptions,
      repeatsOnly,
      sortBy,
      sortOrder,
      columns: spec.columns,
      rows: rowsRes.results || [],
      total: Number(totalRow?.total ?? 0),
      totalTableRows: Number(totalTableRows),
      repeatGroupsCount: Number(repeatCountRow?.total ?? 0),
      limit: params.limit,
      offset: params.offset,
    };
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const havingSql = repeatsOnly ? `HAVING ${spec.countExpr} > 1` : '';

  const totalRow = await db
    .prepare(
      `SELECT COUNT(*) AS total FROM (SELECT 1 ${spec.fromSql} ${whereSql} ${spec.groupBySql} ${havingSql})`
    )
    .bind(...bindParams)
    .first<{ total: number }>();

  const repeatCountRow = await db
    .prepare(
      `SELECT COUNT(*) AS total FROM (SELECT 1 ${spec.fromSql} ${whereSql} ${spec.groupBySql} HAVING ${spec.countExpr} > 1)`
    )
    .bind(...bindParams)
    .first<{ total: number }>();

  const rowsRes = await db
    .prepare(
      `SELECT ${spec.selectSql} ${spec.fromSql} ${whereSql} ${spec.groupBySql} ${havingSql} ${orderClause} LIMIT ? OFFSET ?`
    )
    .bind(...bindParams, params.limit, params.offset)
    .all<Record<string, string | number | null>>();

  return {
    table: params.table,
    mode: 'grouped',
    groupBy,
    groupOptions: config.groupOptions,
    repeatsOnly,
    sortBy,
    sortOrder,
    columns: spec.columns,
    rows: rowsRes.results || [],
    total: Number(totalRow?.total ?? 0),
    totalTableRows: Number(totalTableRows),
    repeatGroupsCount: Number(repeatCountRow?.total ?? 0),
    limit: params.limit,
    offset: params.offset,
  };
}
