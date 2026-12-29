/**
 * Advanced Relational Analytics Engine (Analyst & Admin Only)
 * Supports multi-faceted cohort filtering, allowlisted cross-tabulation pivots,
 * length-of-stay / wait-time percentile statistics, facility transfer flows,
 * legal/charge/habeas breakdowns, and paginated cohort drill-downs.
 */

import { ORDERED_AGE_GROUPS, computeAgeGroup, buildAgeGroupFilterSql } from './ageGroups';
export { computeAgeGroup };

export interface AnalyticsFilter {
  custodyStatus?: 'current' | 'departed' | 'all';
  asOfDate?: string;
  bookDateFrom?: string;
  bookDateTo?: string;
  country?: string;
  agency?: string;
  cameFrom?: string;
  sentTo?: string;
  exitOutcome?: string;
  judgeOrdered?: string;
  chargedStatus?: 'all' | 'charged' | 'uncharged';
  sex?: string;
  ageGroup?: string;
  penpalStatus?: 'all' | 'yes' | 'no';
  habeasStatus?: 'all' | 'yes' | 'no';
}

export type PivotDimension =
  | 'country'
  | 'agency'
  | 'came_from'
  | 'sent_to'
  | 'exit_outcome'
  | 'judge_ordered'
  | 'charged_status'
  | 'age_group'
  | 'sex'
  | 'custody_status'
  | 'los_bucket'
  | 'penpal_status'
  | 'habeas_status';

export type AnalyticsDrilldownSortBy =
  | 'name'
  | 'jacket_number'
  | 'country'
  | 'book_date_gcj'
  | 'departure_date'
  | 'days_in_gcj'
  | 'came_from'
  | 'came_from_note'
  | 'sent_to'
  | 'sent_to_note'
  | 'exit_outcome'
  | 'judge_ordered';

export type AnalyticsDrilldownSortOrder = 'asc' | 'desc';

export const ALLOWED_DRILLDOWN_SORT_FIELDS = new Set<AnalyticsDrilldownSortBy>([
  'name',
  'jacket_number',
  'country',
  'book_date_gcj',
  'departure_date',
  'days_in_gcj',
  'came_from',
  'came_from_note',
  'sent_to',
  'sent_to_note',
  'exit_outcome',
  'judge_ordered',
]);

export interface AnalyticsDrilldownSlice {
  rowDim?: PivotDimension;
  rowVal?: string;
  colDim?: PivotDimension;
  colVal?: string;
  losBucket?: string;
  cameFrom?: string;
  sentTo?: string;
  exitOutcome?: string;
  unmappedDestination?: boolean;
  unmappedOrigin?: boolean;
  hasCameFromNote?: boolean;
  hasSentToNote?: boolean;
  postDecisionWaitBucket?: string;
  missingIceNumber?: boolean;
  missingCountry?: boolean;
  missingExitAttribution?: boolean;
  unmatchedDeparture?: boolean;
  outreachFreshness?: '0-14d' | '15-30d' | '31-60d' | '60d+';
  penpalGroupId?: number | 'ungrouped';
  charge?: string;
  judgeOrdered?: string;
  chargedStatus?: 'charged' | 'uncharged';
  habeasStatus?: 'yes' | 'no';
  agency?: string;
  bookRangeStart?: string;
  bookRangeEnd?: string;
  departRangeStart?: string;
  departRangeEnd?: string;
  repeatOnly?: boolean;
}

export interface PercentileStats {
  count: number;
  mean: number;
  median: number;
  p75: number;
  p90: number;
  max: number;
}

export interface AnalyticsOptions {
  countries: string[];
  agencies: string[];
  cameFromFacilities: string[];
  sentToFacilities: string[];
  exitOutcomes: string[];
  judgeOrders: string[];
  sexes: string[];
  ageGroups: string[];
}

export interface PivotResult {
  rowDim: PivotDimension;
  colDim: PivotDimension;
  rowLabels: string[];
  colLabels: string[];
  cells: Record<string, Record<string, number>>;
  rowTotals: Record<string, number>;
  colTotals: Record<string, number>;
  grandTotal: number;
}

export interface AnalyticsSummary {
  asOfDate: string;
  cohort: {
    detentionCount: number;
    detaineeCount: number;
    activeCount: number;
    departedCount: number;
    chargedCount: number;
    unchargedCount: number;
    habeasCount: number;
    penpalCount: number;
  };
  pivot: PivotResult;
  lengthOfStay: {
    daysInGcj: PercentileStats;
    daysPriorFacility: PercentileStats;
    totalCombinedDays: PercentileStats;
    decisionWaitDays: PercentileStats;
    buckets: { label: string; count: number; percentage: number }[];
    byJudgeOrder: { label: string; count: number; meanDays: number; medianDays: number }[];
    byChargedStatus: { label: string; count: number; meanDays: number; medianDays: number }[];
  };
  facilityFlows: {
    exitOutcomes: { outcome: string; count: number; percentage: number }[];
    attributedExitCount: number;
    unmappedDestinationCount: number;
    unmappedOriginCount: number;
    capacityCoverage: {
      originsWithCapacity: number;
      originsTotal: number;
      destinationsWithCapacity: number;
      destinationsTotal: number;
    };
    topOrigins: { facility: string; count: number; avgDaysPrior: number | null; withNoteCount: number; maxCapacity: number | null }[];
    topDestinations: { facility: string; count: number; withNoteCount: number; maxCapacity: number | null }[];
    topPairs: { from: string; to: string; count: number }[];
  };
  legalAndCharges: {
    chargedSplit: {
      charged: number;
      uncharged: number;
      chargedPct: number;
      unchargedPct: number;
    };
    chargedByAgency: { agency: string; charged: number; uncharged: number; total: number; unchargedPct: number }[];
    topCharges: { charge: string; count: number }[];
    judgeOutcomes: { outcome: string; count: number; percentage: number; avgStayDays: number | null; avgWaitDays: number | null }[];
    habeasImpact: {
      withHabeas: { count: number; percentage: number; meanStayDays: number; medianStayDays: number; activePct: number };
      withoutHabeas: { count: number; percentage: number; meanStayDays: number; medianStayDays: number; activePct: number };
    };
    postDecisionBottleneck: {
      totalWaiting: number;
      over30DaysCount: number;
      over60DaysCount: number;
      over180DaysCount: number;
      over365DaysCount: number;
      buckets: { label: string; count: number; percentage: number }[];
      byJudgeOrder: { outcome: string; count: number; over30Days: number; avgWaitDays: number }[];
    };
  };
  dataQuality: {
    activeMissingIceCount: number;
    activeMissingCountryCount: number;
    departedMissingExitCount: number;
    canonicalFacilitiesTotal: number;
    facilitiesMissingCapacityCount: number;
  };
}

const VALID_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export const ALLOWED_DIMENSIONS = new Set<PivotDimension>([
  'country',
  'agency',
  'came_from',
  'sent_to',
  'exit_outcome',
  'judge_ordered',
  'charged_status',
  'age_group',
  'sex',
  'custody_status',
  'los_bucket',
  'penpal_status',
  'habeas_status'
]);

const VALID_LOS_BUCKETS = [
  '0–14d',
  '15–30d',
  '31–60d',
  '61–90d',
  '91–180d',
  '181–270d',
  '271–365d',
  '365d+',
  'Unknown',
] as const;

const ORDINAL_PIVOT_ORDER: Partial<Record<PivotDimension, Map<string, number>>> = {
  age_group: new Map(ORDERED_AGE_GROUPS.map((label, idx) => [label.toLowerCase(), idx])),
  los_bucket: new Map(VALID_LOS_BUCKETS.map((label, idx) => [label.toLowerCase(), idx])),
};

function sortPivotKeys(dim: PivotDimension, counts: Map<string, number>, maxCount: number): string[] {
  const entries = Array.from(counts.entries());
  const ordinalMap = ORDINAL_PIVOT_ORDER[dim];
  if (ordinalMap) {
    return entries
      .sort((a, b) => {
        const rankA = ordinalMap.get(a[0]) ?? Number.MAX_SAFE_INTEGER;
        const rankB = ordinalMap.get(b[0]) ?? Number.MAX_SAFE_INTEGER;
        if (rankA !== rankB) return rankA - rankB;
        return b[1] - a[1];
      })
      .slice(0, maxCount)
      .map(([k]) => k);
  }
  return entries
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxCount)
    .map(([k]) => k);
}

const VALID_POST_DECISION_BUCKETS = [
  '0–14d',
  '15–30d',
  '31–60d',
  '61–90d',
  '91–180d',
  '181–270d',
  '271–365d',
  '365d+',
] as const;

export function resolveAsOf(raw?: string): string {
  const today = new Date().toISOString().split('T')[0];
  if (!raw) return today;
  const trimmed = String(raw).trim();
  if (VALID_ISO_RE.test(trimmed) && !isNaN(Date.parse(trimmed))) {
    return trimmed;
  }
  return today;
}

export function isValidIso(val?: string): val is string {
  return Boolean(val && VALID_ISO_RE.test(val.trim()) && !isNaN(Date.parse(val.trim())));
}

export function computeDaysBetweenIso(startIso: string, endIso: string): number | null {
  const s = startIso.trim().substring(0, 10);
  const e = endIso.trim().substring(0, 10);
  if (!VALID_ISO_RE.test(s) || !VALID_ISO_RE.test(e)) return null;
  const [sy, sm, sd] = s.split('-').map(Number);
  const [ey, em, ed] = e.split('-').map(Number);
  const diff = (Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / 86400000;
  return Number.isFinite(diff) ? Math.floor(diff) : null;
}

function computePostDecisionWaitBucket(days: number): (typeof VALID_POST_DECISION_BUCKETS)[number] {
  if (days <= 14) return '0–14d';
  if (days <= 30) return '15–30d';
  if (days <= 60) return '31–60d';
  if (days <= 90) return '61–90d';
  if (days <= 180) return '91–180d';
  if (days <= 270) return '181–270d';
  if (days <= 365) return '271–365d';
  return '365d+';
}

function computeLosBucket(days: number | null): string {
  if (days === null || Number.isNaN(days) || days < 0) return 'Unknown';
  if (days <= 14) return '0–14d';
  if (days <= 30) return '15–30d';
  if (days <= 60) return '31–60d';
  if (days <= 90) return '61–90d';
  if (days <= 180) return '91–180d';
  if (days <= 270) return '181–270d';
  if (days <= 365) return '271–365d';
  return '365d+';
}

export function computePercentiles(values: number[]): PercentileStats {
  if (values.length === 0) {
    return { count: 0, mean: 0, median: 0, p75: 0, p90: 0, max: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const count = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = Number((sum / count).toFixed(1));
  const quantile = (q: number) => {
    const pos = (count - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    const next = sorted[base + 1] !== undefined ? sorted[base + 1] : sorted[base];
    return Number((sorted[base] + rest * (next - sorted[base])).toFixed(1));
  };
  return {
    count,
    mean,
    median: quantile(0.5),
    p75: quantile(0.75),
    p90: quantile(0.9),
    max: sorted[count - 1]
  };
}

export interface CohortRow {
  detention_id: string;
  detainee_id: string;
  jacket_number: string | null;
  name: string | null;
  ice_case_number: string | null;
  age: string | null;
  race: string | null;
  sex: string | null;
  country: string | null;
  book_date_gcj: string | null;
  departure_date: string | null;
  cell: string | null;
  days_prior_facility: number | null;
  came_from: string | null;
  came_from_max_capacity: number | null;
  came_from_note: string | null;
  came_from_note_reviewed: number | null;
  sent_to: string | null;
  sent_to_max_capacity: number | null;
  exit_outcome: string | null;
  sent_to_note: string | null;
  delivering_agency: string | null;
  charge_count: number;
  charges_summary: string | null;
  judge_ordered: string | null;
  decision_date: string | null;
  habeas_notes: string | null;
  penpal: string | null;
  days_in_gcj: number | null;
  day_wait: number | null;
  is_active: number;
}

function getRowDimensionValue(row: CohortRow, dim: PivotDimension): string {
  switch (dim) {
    case 'country':
      return row.country?.trim() || 'Unknown';
    case 'agency':
      return row.delivering_agency?.trim() || 'Unknown';
    case 'came_from':
      return row.came_from?.trim() || 'None / Direct';
    case 'sent_to':
      return row.sent_to?.trim() || 'None Recorded';
    case 'exit_outcome':
      return row.exit_outcome?.trim() || 'None Recorded';
    case 'judge_ordered':
      return row.judge_ordered?.trim() || 'No Order Recorded';
    case 'charged_status':
      return row.charge_count > 0 ? 'Charged' : 'Uncharged';
    case 'age_group':
      return computeAgeGroup(row.age);
    case 'sex':
      return row.sex?.trim() || 'Unknown';
    case 'custody_status':
      return row.is_active ? 'In Custody' : 'Left Facility';
    case 'los_bucket':
      return computeLosBucket(row.days_in_gcj);
    case 'penpal_status':
      return row.penpal?.trim() ? 'Has Penpal' : 'No Penpal';
    case 'habeas_status':
      return row.habeas_notes?.trim() ? 'Has Habeas Notes' : 'No Habeas Notes';
  }
}

export function buildCohortQuery(
  filter: AnalyticsFilter,
  asOf: string,
  options: { lightweight?: boolean } = {}
): { sql: string; params: any[] } {
  const whereClauses: string[] = [];
  const params: any[] = [];

  // Select expressions bind `asOf` twice (for days_in_gcj and is_active)
  const selectParams: any[] = [asOf, asOf, asOf];

  const ACTIVE_SQL = `(
    (
      dt.book_date_gcj IS NULL
      OR TRIM(dt.book_date_gcj) = ''
      OR dt.book_date_gcj NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
      OR substr(dt.book_date_gcj, 1, 10) <= ?
    )
    AND (
      dt.departure_date IS NULL
      OR TRIM(dt.departure_date) = ''
      OR LOWER(TRIM(dt.departure_date)) IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
      OR dt.departure_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
      OR substr(dt.departure_date, 1, 10) > ?
    )
  )`;

  const DEPARTED_SQL = `(
    dt.departure_date IS NOT NULL
    AND TRIM(dt.departure_date) != ''
    AND LOWER(TRIM(dt.departure_date)) NOT IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
    AND dt.departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
    AND substr(dt.departure_date, 1, 10) <= ?
  )`;

  const custody = filter.custodyStatus || 'current';
  if (custody === 'current') {
    whereClauses.push(ACTIVE_SQL);
    params.push(asOf, asOf);
  } else if (custody === 'departed') {
    whereClauses.push(DEPARTED_SQL);
    params.push(asOf);
  } else if (filter.asOfDate && isValidIso(filter.asOfDate)) {
    // When viewing 'all' with an explicit historical cutoff, restrict to stays booked on/before cutoff
    whereClauses.push(`(
      dt.book_date_gcj IS NULL
      OR TRIM(dt.book_date_gcj) = ''
      OR dt.book_date_gcj NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
      OR substr(dt.book_date_gcj, 1, 10) <= ?
    )`);
    params.push(asOf);
  }

  if (isValidIso(filter.bookDateFrom)) {
    whereClauses.push(`dt.book_date_gcj GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' AND substr(dt.book_date_gcj, 1, 10) >= ?`);
    params.push(filter.bookDateFrom.trim());
  }
  if (isValidIso(filter.bookDateTo)) {
    whereClauses.push(`dt.book_date_gcj GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' AND substr(dt.book_date_gcj, 1, 10) <= ?`);
    params.push(filter.bookDateTo.trim());
  }
  if (filter.country && filter.country.trim()) {
    if (filter.country.trim().toLowerCase() === 'unknown') {
      whereClauses.push(`(d.country IS NULL OR TRIM(d.country) = '')`);
    } else {
      whereClauses.push(`LOWER(TRIM(d.country)) = LOWER(?)`);
      params.push(filter.country.trim());
    }
  }
  if (filter.agency && filter.agency.trim()) {
    if (filter.agency.trim().toLowerCase() === 'unknown') {
      whereClauses.push(`(a.name IS NULL OR TRIM(a.name) = '')`);
    } else {
      whereClauses.push(`LOWER(TRIM(a.name)) = LOWER(?)`);
      params.push(filter.agency.trim());
    }
  }
  if (filter.cameFrom && filter.cameFrom.trim()) {
    if (filter.cameFrom.trim().toLowerCase() === 'none / direct') {
      whereClauses.push(`(f_from.name IS NULL OR TRIM(f_from.name) = '')`);
    } else {
      whereClauses.push(`LOWER(TRIM(f_from.name)) = LOWER(?)`);
      params.push(filter.cameFrom.trim());
    }
  }
  if (filter.sentTo && filter.sentTo.trim()) {
    if (filter.sentTo.trim().toLowerCase() === 'none recorded') {
      whereClauses.push(`(f_to.name IS NULL OR TRIM(f_to.name) = '')`);
    } else {
      whereClauses.push(`LOWER(TRIM(f_to.name)) = LOWER(?)`);
      params.push(filter.sentTo.trim());
    }
  }
  if (filter.exitOutcome && filter.exitOutcome.trim()) {
    if (filter.exitOutcome.trim().toLowerCase() === 'none recorded') {
      whereClauses.push(`(dt.exit_outcome IS NULL OR TRIM(dt.exit_outcome) = '')`);
    } else {
      whereClauses.push(`LOWER(TRIM(dt.exit_outcome)) = LOWER(?)`);
      params.push(filter.exitOutcome.trim());
    }
  }
  if (filter.judgeOrdered && filter.judgeOrdered.trim()) {
    if (filter.judgeOrdered.trim().toLowerCase() === 'no order recorded') {
      whereClauses.push(`NOT EXISTS (SELECT 1 FROM legal_proceedings lp WHERE lp.detention_id = dt.id AND lp.judge_ordered IS NOT NULL AND TRIM(lp.judge_ordered) != '')`);
    } else {
      whereClauses.push(`EXISTS (SELECT 1 FROM legal_proceedings lp WHERE lp.detention_id = dt.id AND LOWER(TRIM(lp.judge_ordered)) = LOWER(?))`);
      params.push(filter.judgeOrdered.trim());
    }
  }
  if (filter.chargedStatus === 'charged') {
    whereClauses.push(`EXISTS (SELECT 1 FROM charges c WHERE c.detention_id = dt.id)`);
  } else if (filter.chargedStatus === 'uncharged') {
    whereClauses.push(`NOT EXISTS (SELECT 1 FROM charges c WHERE c.detention_id = dt.id)`);
  }
  if (filter.sex && filter.sex.trim()) {
    if (filter.sex.trim().toLowerCase() === 'unknown') {
      whereClauses.push(`(d.sex IS NULL OR TRIM(d.sex) = '')`);
    } else {
      whereClauses.push(`LOWER(TRIM(d.sex)) = LOWER(?)`);
      params.push(filter.sex.trim());
    }
  }
  const ageGroupSql = buildAgeGroupFilterSql(filter.ageGroup, 'd.age');
  if (ageGroupSql) {
    whereClauses.push(ageGroupSql);
  }
  if (filter.penpalStatus === 'yes') {
    whereClauses.push(`EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND cp.penpal IS NOT NULL AND TRIM(cp.penpal) != '' AND LOWER(TRIM(cp.penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0'))`);
  } else if (filter.penpalStatus === 'no') {
    whereClauses.push(`NOT EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND cp.penpal IS NOT NULL AND TRIM(cp.penpal) != '' AND LOWER(TRIM(cp.penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0'))`);
  }
  if (filter.habeasStatus === 'yes') {
    whereClauses.push(`EXISTS (SELECT 1 FROM legal_proceedings lp INNER JOIN habeas h ON h.id = lp.habeus_id WHERE lp.detention_id = dt.id AND h.notes IS NOT NULL AND TRIM(h.notes) != '')`);
  } else if (filter.habeasStatus === 'no') {
    whereClauses.push(`NOT EXISTS (SELECT 1 FROM legal_proceedings lp INNER JOIN habeas h ON h.id = lp.habeus_id WHERE lp.detention_id = dt.id AND h.notes IS NOT NULL AND TRIM(h.notes) != '')`);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  if (options.lightweight) {
    const lightSql = `
      SELECT
        dt.id AS detention_id,
        d.id AS detainee_id,
        dt.book_date_gcj,
        dt.departure_date,
        (SELECT cp.penpal FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND cp.penpal IS NOT NULL AND TRIM(cp.penpal) != '' AND LOWER(TRIM(cp.penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0') ORDER BY cp.id DESC LIMIT 1) AS penpal,
        CASE
          WHEN dt.departure_date IS NULL
            OR TRIM(dt.departure_date) = ''
            OR LOWER(TRIM(dt.departure_date)) IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
            OR dt.departure_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
            OR substr(dt.departure_date, 1, 10) > ?
          THEN 1
          ELSE 0
        END AS is_active
      FROM detentions dt
      INNER JOIN detainees d ON d.id = dt.detainee_id
      LEFT JOIN facilities f_from ON f_from.id = dt.came_from
      LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
      LEFT JOIN agencies a ON a.id = dt.delivering_agency
      ${whereSql}
    `;
    return { sql: lightSql, params: [asOf, ...params] };
  }

  const sql = `
    SELECT
      dt.id AS detention_id,
      d.id AS detainee_id,
      dt.jacket_number,
      d.name,
      d.ice_case_number,
      d.age,
      d.race,
      d.sex,
      d.country,
      dt.book_date_gcj,
      dt.departure_date,
      dt.cell,
      dt.days_prior_facility,
      f_from.name AS came_from,
      f_from.max_capacity AS came_from_max_capacity,
      dt.came_from_note,
      COALESCE(dt.came_from_note_reviewed, 0) AS came_from_note_reviewed,
      f_to.name AS sent_to,
      f_to.max_capacity AS sent_to_max_capacity,
      dt.exit_outcome,
      dt.sent_to_note,
      a.name AS delivering_agency,
      (SELECT COUNT(*) FROM charges c WHERE c.detention_id = dt.id) AS charge_count,
      (SELECT GROUP_CONCAT(c.charge_description, ' ;; ') FROM charges c WHERE c.detention_id = dt.id) AS charges_summary,
      (SELECT lp.judge_ordered FROM legal_proceedings lp WHERE lp.detention_id = dt.id LIMIT 1) AS judge_ordered,
      (SELECT lp.decision_date FROM legal_proceedings lp WHERE lp.detention_id = dt.id LIMIT 1) AS decision_date,
      (SELECT h.notes FROM legal_proceedings lp INNER JOIN habeas h ON h.id = lp.habeus_id WHERE lp.detention_id = dt.id AND h.notes IS NOT NULL AND TRIM(h.notes) != '' LIMIT 1) AS habeas_notes,
      (SELECT cp.penpal FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND cp.penpal IS NOT NULL AND TRIM(cp.penpal) != '' AND LOWER(TRIM(cp.penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0') ORDER BY cp.id DESC LIMIT 1) AS penpal,
      CASE
        WHEN dt.book_date_gcj GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
        THEN CAST(
          MAX(0, julianday(
            CASE
              WHEN dt.departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
               AND substr(dt.departure_date, 1, 10) <= ?
              THEN substr(dt.departure_date, 1, 10)
              ELSE ?
            END
          ) - julianday(substr(dt.book_date_gcj, 1, 10)))
          AS INTEGER
        )
        ELSE NULL
      END AS days_in_gcj,
      CASE
        WHEN dt.departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
         AND (SELECT lp.decision_date FROM legal_proceedings lp WHERE lp.detention_id = dt.id LIMIT 1) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
        THEN CAST(
          MAX(0, julianday(substr(dt.departure_date, 1, 10)) - julianday(substr((SELECT lp.decision_date FROM legal_proceedings lp WHERE lp.detention_id = dt.id LIMIT 1), 1, 10)))
          AS INTEGER
        )
        ELSE NULL
      END AS day_wait,
      CASE
        WHEN dt.departure_date IS NULL
          OR TRIM(dt.departure_date) = ''
          OR LOWER(TRIM(dt.departure_date)) IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
          OR dt.departure_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
          OR substr(dt.departure_date, 1, 10) > ?
        THEN 1
        ELSE 0
      END AS is_active
    FROM detentions dt
    INNER JOIN detainees d ON d.id = dt.detainee_id
    LEFT JOIN facilities f_from ON f_from.id = dt.came_from
    LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
    LEFT JOIN agencies a ON a.id = dt.delivering_agency
    ${whereSql}
    ORDER BY dt.book_date_gcj DESC, d.created_at DESC
  `;

  return { sql, params: [...selectParams, ...params] };
}

export async function getAnalyticsFilterOptions(db: D1Database): Promise<AnalyticsOptions> {
  const [countriesRes, agenciesRes, cameFromRes, sentToRes, exitOutcomeRes, judgeRes, sexRes] = await Promise.all([
    db.prepare(`
      SELECT MIN(TRIM(country)) AS val
      FROM detainees
      WHERE country IS NOT NULL AND TRIM(country) != ''
      GROUP BY LOWER(TRIM(country))
      ORDER BY COUNT(*) DESC
      LIMIT 100
    `).all<{ val: string }>(),
    db.prepare(`
      SELECT MIN(TRIM(a.name)) AS val
      FROM agencies a
      INNER JOIN detentions dt ON dt.delivering_agency = a.id
      WHERE a.name IS NOT NULL AND TRIM(a.name) != ''
      GROUP BY LOWER(TRIM(a.name))
      ORDER BY COUNT(*) DESC
      LIMIT 100
    `).all<{ val: string }>(),
    db.prepare(`
      SELECT MIN(TRIM(f.name)) AS val
      FROM facilities f
      INNER JOIN detentions dt ON dt.came_from = f.id
      WHERE f.name IS NOT NULL AND TRIM(f.name) != ''
      GROUP BY LOWER(TRIM(f.name))
      ORDER BY COUNT(*) DESC
      LIMIT 100
    `).all<{ val: string }>(),
    db.prepare(`
      SELECT MIN(TRIM(f.name)) AS val
      FROM facilities f
      INNER JOIN detentions dt ON dt.sent_to = f.id
      WHERE f.name IS NOT NULL AND TRIM(f.name) != ''
      GROUP BY LOWER(TRIM(f.name))
      ORDER BY COUNT(*) DESC
      LIMIT 100
    `).all<{ val: string }>(),
    db.prepare(`
      SELECT DISTINCT TRIM(exit_outcome) AS val
      FROM detentions
      WHERE exit_outcome IS NOT NULL AND TRIM(exit_outcome) != ''
      ORDER BY val ASC
    `).all<{ val: string }>(),
    db.prepare(`
      SELECT DISTINCT TRIM(judge_ordered) AS val
      FROM legal_proceedings
      WHERE judge_ordered IS NOT NULL AND TRIM(judge_ordered) != ''
      ORDER BY val ASC
    `).all<{ val: string }>(),
    db.prepare(`
      SELECT MIN(TRIM(sex)) AS val
      FROM detainees
      WHERE sex IS NOT NULL AND TRIM(sex) != ''
      GROUP BY LOWER(TRIM(sex))
      ORDER BY COUNT(*) DESC
    `).all<{ val: string }>()
  ]);

  return {
    countries: (countriesRes.results || []).map(r => r.val),
    agencies: (agenciesRes.results || []).map(r => r.val),
    cameFromFacilities: (cameFromRes.results || []).map(r => r.val),
    sentToFacilities: (sentToRes.results || []).map(r => r.val),
    exitOutcomes: (exitOutcomeRes.results || []).map(r => r.val),
    judgeOrders: (judgeRes.results || []).map(r => r.val),
    sexes: (sexRes.results || []).map(r => r.val),
    ageGroups: [...ORDERED_AGE_GROUPS]
  };
}

export async function runAnalyticsSummary(
  db: D1Database,
  filter: AnalyticsFilter = {},
  rawRowDim: PivotDimension = 'country',
  rawColDim: PivotDimension = 'judge_ordered'
): Promise<AnalyticsSummary> {
  const rowDim: PivotDimension = ALLOWED_DIMENSIONS.has(rawRowDim) ? rawRowDim : 'country';
  const colDim: PivotDimension = ALLOWED_DIMENSIONS.has(rawColDim) ? rawColDim : 'judge_ordered';
  const asOf = resolveAsOf(filter.asOfDate);

  const { sql, params } = buildCohortQuery(filter, asOf);
  const [res, facCapSummary] = await Promise.all([
    db.prepare(sql).bind(...params).all<CohortRow>(),
    db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN max_capacity IS NULL THEN 1 ELSE 0 END) AS missing FROM facilities`
      )
      .first<{ total: number; missing: number | null }>(),
  ]);
  const rows = res.results || [];

  // Cohort summary
  const distinctDetainees = new Set<string>();
  let activeCount = 0;
  let departedCount = 0;
  let chargedCount = 0;
  let unchargedCount = 0;
  let habeasCount = 0;
  let penpalCount = 0;

  // Pivot accumulators (case-normalized key -> canonical display label)
  const rowKeyToLabel = new Map<string, string>();
  const colKeyToLabel = new Map<string, string>();
  const rowCounts = new Map<string, number>();
  const colCounts = new Map<string, number>();
  const cellCounts = new Map<string, Map<string, number>>();

  // LOS accumulators
  const daysInGcjVals: number[] = [];
  const daysPriorVals: number[] = [];
  const combinedDaysVals: number[] = [];
  const waitDaysVals: number[] = [];
  const bucketCounts = new Map<string, number>(VALID_LOS_BUCKETS.map(b => [b, 0]));
  const stayByJudge = new Map<string, number[]>();
  const waitByJudge = new Map<string, number[]>();
  const judgeCounts = new Map<string, number>();
  const stayByCharged = new Map<string, number[]>();

  // Facility Flow & Exit Outcome accumulators
  const originMap = new Map<string, { label: string; count: number; priorSum: number; priorCount: number; withNoteCount: number; maxCapacity: number | null }>();
  const destMap = new Map<string, { label: string; count: number; withNoteCount: number; maxCapacity: number | null }>();
  const pairMap = new Map<string, { from: string; to: string; count: number }>();
  const exitOutcomeMap = new Map<string, { label: string; count: number }>();
  let attributedExitCount = 0;
  let unmappedDestinationCount = 0;
  let unmappedOriginCount = 0;

  // Legal / Charges / Habeas / Post-Decision Bottleneck & Data Quality accumulators
  const agencyChargedMap = new Map<string, { label: string; charged: number; uncharged: number }>();
  const chargeFreqMap = new Map<string, { label: string; count: number }>();
  const habeasStayVals: number[] = [];
  const nonHabeasStayVals: number[] = [];
  let habeasActive = 0;
  let nonHabeasActive = 0;

  const postDecisionBuckets = new Map<string, number>(VALID_POST_DECISION_BUCKETS.map(b => [b, 0]));
  const postDecisionByJudge = new Map<string, { count: number; over30Days: number; waitSum: number }>();
  let postDecisionTotalWaiting = 0;
  let postDecisionOver30 = 0;
  let postDecisionOver60 = 0;
  let postDecisionOver180 = 0;
  let postDecisionOver365 = 0;

  let activeMissingIceCount = 0;
  let activeMissingCountryCount = 0;
  let departedMissingExitCount = 0;

  for (const row of rows) {
    distinctDetainees.add(row.detainee_id);
    if (row.is_active) activeCount++;
    else departedCount++;

    const isCharged = row.charge_count > 0;
    if (isCharged) chargedCount++;
    else unchargedCount++;

    const hasHabeas = Boolean(row.habeas_notes && row.habeas_notes.trim());
    if (hasHabeas) {
      habeasCount++;
      if (row.is_active) habeasActive++;
    } else {
      if (row.is_active) nonHabeasActive++;
    }

    if (row.penpal && row.penpal.trim()) penpalCount++;

    // 1. Cross-Tab Pivot
    const rLabel = getRowDimensionValue(row, rowDim);
    const cLabel = getRowDimensionValue(row, colDim);
    const rKey = rLabel.toLowerCase();
    const cKey = cLabel.toLowerCase();
    if (!rowKeyToLabel.has(rKey)) rowKeyToLabel.set(rKey, rLabel);
    if (!colKeyToLabel.has(cKey)) colKeyToLabel.set(cKey, cLabel);
    rowCounts.set(rKey, (rowCounts.get(rKey) || 0) + 1);
    colCounts.set(cKey, (colCounts.get(cKey) || 0) + 1);
    let inner = cellCounts.get(rKey);
    if (!inner) {
      inner = new Map<string, number>();
      cellCounts.set(rKey, inner);
    }
    inner.set(cKey, (inner.get(cKey) || 0) + 1);

    // 2. LOS & Wait Times
    const gcjDays = typeof row.days_in_gcj === 'number' && !Number.isNaN(row.days_in_gcj) ? row.days_in_gcj : null;
    const priorDays = typeof row.days_prior_facility === 'number' && !Number.isNaN(row.days_prior_facility) && row.days_prior_facility >= 0
      ? row.days_prior_facility
      : null;
    const waitDays = typeof row.day_wait === 'number' && !Number.isNaN(row.day_wait) ? row.day_wait : null;

    if (gcjDays !== null) {
      daysInGcjVals.push(gcjDays);
      if (hasHabeas) habeasStayVals.push(gcjDays);
      else nonHabeasStayVals.push(gcjDays);
    }
    if (priorDays !== null) daysPriorVals.push(priorDays);
    if (gcjDays !== null || priorDays !== null) {
      combinedDaysVals.push((gcjDays ?? 0) + (priorDays ?? 0));
    }
    if (waitDays !== null) waitDaysVals.push(waitDays);

    const bucket = computeLosBucket(gcjDays);
    bucketCounts.set(bucket, (bucketCounts.get(bucket) || 0) + 1);

    const judgeLabel = row.judge_ordered?.trim() || 'No Order Recorded';
    judgeCounts.set(judgeLabel, (judgeCounts.get(judgeLabel) || 0) + 1);
    if (gcjDays !== null) {
      const list = stayByJudge.get(judgeLabel) || [];
      list.push(gcjDays);
      stayByJudge.set(judgeLabel, list);
    }
    if (waitDays !== null) {
      const list = waitByJudge.get(judgeLabel) || [];
      list.push(waitDays);
      waitByJudge.set(judgeLabel, list);
    }

    const chargedLabel = isCharged ? 'Charged' : 'Uncharged';
    if (gcjDays !== null) {
      const list = stayByCharged.get(chargedLabel) || [];
      list.push(gcjDays);
      stayByCharged.set(chargedLabel, list);
    }

    // 3. Facility Flows & Exit Outcomes
    const fromName = row.came_from?.trim();
    const originNote = row.came_from_note?.trim();
    const originReviewed = Number(row.came_from_note_reviewed || 0) === 1;
    const toName = row.sent_to?.trim();
    const outcomeName = row.exit_outcome?.trim();
    const destNote = row.sent_to_note?.trim();

    if (outcomeName) {
      attributedExitCount++;
      const oKey = outcomeName.toLowerCase();
      const oEntry = exitOutcomeMap.get(oKey) || { label: outcomeName, count: 0 };
      oEntry.count++;
      exitOutcomeMap.set(oKey, oEntry);
    } else if (!toName && destNote) {
      unmappedDestinationCount++;
    }

    if (!fromName && !originReviewed && originNote) {
      unmappedOriginCount++;
    }

    if (fromName) {
      const key = fromName.toLowerCase();
      const entry = originMap.get(key) || { label: fromName, count: 0, priorSum: 0, priorCount: 0, withNoteCount: 0, maxCapacity: null };
      entry.count++;
      if (priorDays !== null) {
        entry.priorSum += priorDays;
        entry.priorCount++;
      }
      if (originNote) entry.withNoteCount++;
      if (row.came_from_max_capacity != null && entry.maxCapacity === null) {
        entry.maxCapacity = Number(row.came_from_max_capacity);
      }
      originMap.set(key, entry);
    }
    if (toName) {
      const key = toName.toLowerCase();
      const entry = destMap.get(key) || { label: toName, count: 0, withNoteCount: 0, maxCapacity: null };
      entry.count++;
      if (destNote) entry.withNoteCount++;
      if (row.sent_to_max_capacity != null && entry.maxCapacity === null) {
        entry.maxCapacity = Number(row.sent_to_max_capacity);
      }
      destMap.set(key, entry);
    }
    if (fromName && toName) {
      const pKey = `${fromName.toLowerCase()}|||${toName.toLowerCase()}`;
      const entry = pairMap.get(pKey) || { from: fromName, to: toName, count: 0 };
      entry.count++;
      pairMap.set(pKey, entry);
    }

    // 4. Legal & Charges
    const agencyLabel = row.delivering_agency?.trim() || 'Unknown';
    const agKey = agencyLabel.toLowerCase();
    const agEntry = agencyChargedMap.get(agKey) || { label: agencyLabel, charged: 0, uncharged: 0 };
    if (isCharged) agEntry.charged++;
    else agEntry.uncharged++;
    agencyChargedMap.set(agKey, agEntry);

    if (row.charges_summary) {
      const parts = row.charges_summary.split(' ;; ').map(s => s.trim()).filter(Boolean);
      for (const ch of parts) {
        const chKey = ch.toLowerCase();
        const chEntry = chargeFreqMap.get(chKey) || { label: ch, count: 0 };
        chEntry.count++;
        chargeFreqMap.set(chKey, chEntry);
      }
    }

    // 5. Active Post-Decision Bottleneck (in-custody stays already past a valid decision_date)
    if (row.is_active && row.decision_date && isValidIso(row.decision_date.substring(0, 10))) {
      const pendingDays = computeDaysBetweenIso(row.decision_date, asOf);
      if (pendingDays !== null && pendingDays >= 0) {
        postDecisionTotalWaiting++;
        if (pendingDays > 30) postDecisionOver30++;
        if (pendingDays > 60) postDecisionOver60++;
        if (pendingDays > 180) postDecisionOver180++;
        if (pendingDays > 365) postDecisionOver365++;
        const pdBucket = computePostDecisionWaitBucket(pendingDays);
        postDecisionBuckets.set(pdBucket, (postDecisionBuckets.get(pdBucket) || 0) + 1);
        const pdJudge = postDecisionByJudge.get(judgeLabel) || { count: 0, over30Days: 0, waitSum: 0 };
        pdJudge.count++;
        if (pendingDays > 30) pdJudge.over30Days++;
        pdJudge.waitSum += pendingDays;
        postDecisionByJudge.set(judgeLabel, pdJudge);
      }
    }

    // 6. Data Quality & Completeness checks (scoped to the active filtered cohort)
    if (!row.ice_case_number || !row.ice_case_number.trim()) activeMissingIceCount++;
    if (!row.country || !row.country.trim()) activeMissingCountryCount++;
    if (!row.is_active && !toName && !outcomeName && !destNote) {
      departedMissingExitCount++;
    }
  }

  // Finalize Pivot (Top 12 rows × Top 8 columns; ordinal dimensions preserve sequential bucket order,
  // and age_group / los_bucket lift the cap so all populated brackets display without truncation)
  const rowCap =
    rowDim === 'age_group'
      ? ORDERED_AGE_GROUPS.length
      : rowDim === 'los_bucket'
        ? VALID_LOS_BUCKETS.length
        : 12;
  const colCap =
    colDim === 'age_group'
      ? ORDERED_AGE_GROUPS.length
      : colDim === 'los_bucket'
        ? VALID_LOS_BUCKETS.length
        : 8;
  const sortedRowKeys = sortPivotKeys(rowDim, rowCounts, rowCap);
  const sortedColKeys = sortPivotKeys(colDim, colCounts, colCap);

  const rowLabels = sortedRowKeys.map(k => rowKeyToLabel.get(k)!);
  const colLabels = sortedColKeys.map(k => colKeyToLabel.get(k)!);
  const cells: Record<string, Record<string, number>> = {};
  const rowTotals: Record<string, number> = {};
  const colTotals: Record<string, number> = {};
  for (const cl of colLabels) colTotals[cl] = 0;

  let grandTotal = 0;
  for (let rIdx = 0; rIdx < sortedRowKeys.length; rIdx++) {
    const rKey = sortedRowKeys[rIdx];
    const rLabel = rowLabels[rIdx];
    cells[rLabel] = {};
    let rSum = 0;
    const inner = cellCounts.get(rKey);
    for (let cIdx = 0; cIdx < sortedColKeys.length; cIdx++) {
      const cKey = sortedColKeys[cIdx];
      const cLabel = colLabels[cIdx];
      const val = inner?.get(cKey) || 0;
      cells[rLabel][cLabel] = val;
      rSum += val;
      colTotals[cLabel] += val;
    }
    rowTotals[rLabel] = rSum;
    grandTotal += rSum;
  }

  const totalRows = Math.max(rows.length, 1);

  // Finalize LOS buckets & subgroup stats
  const buckets = VALID_LOS_BUCKETS.map(label => {
    const count = bucketCounts.get(label) || 0;
    return {
      label,
      count,
      percentage: Number(((count / totalRows) * 100).toFixed(1))
    };
  });

  const byJudgeOrder = Array.from(stayByJudge.entries())
    .map(([label, vals]) => {
      const p = computePercentiles(vals);
      return { label, count: vals.length, meanDays: p.mean, medianDays: p.median };
    })
    .sort((a, b) => b.count - a.count);

  const byChargedStatus = ['Charged', 'Uncharged'].map(label => {
    const vals = stayByCharged.get(label) || [];
    const p = computePercentiles(vals);
    return { label, count: vals.length, meanDays: p.mean, medianDays: p.median };
  });

  // Finalize Facility Flows & Exit Outcomes
  const exitOutcomes = Array.from(exitOutcomeMap.values())
    .sort((a, b) => b.count - a.count)
    .map(e => ({
      outcome: e.label,
      count: e.count,
      percentage: attributedExitCount > 0 ? Number(((e.count / attributedExitCount) * 100).toFixed(1)) : 0,
    }));

  const topOrigins = Array.from(originMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 10)
    .map(e => ({
      facility: e.label,
      count: e.count,
      avgDaysPrior: e.priorCount > 0 ? Number((e.priorSum / e.priorCount).toFixed(1)) : null,
      withNoteCount: e.withNoteCount,
      maxCapacity: e.maxCapacity,
    }));

  const topDestinations = Array.from(destMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 10)
    .map(e => ({ facility: e.label, count: e.count, withNoteCount: e.withNoteCount, maxCapacity: e.maxCapacity }));

  const topPairs = Array.from(pairMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 15);

  const originsTotal = originMap.size;
  let originsWithCapacity = 0;
  for (const e of originMap.values()) {
    if (e.maxCapacity != null) originsWithCapacity++;
  }
  const destinationsTotal = destMap.size;
  let destinationsWithCapacity = 0;
  for (const e of destMap.values()) {
    if (e.maxCapacity != null) destinationsWithCapacity++;
  }

  const postDecisionBucketList = VALID_POST_DECISION_BUCKETS.map(label => {
    const count = postDecisionBuckets.get(label) || 0;
    return {
      label,
      count,
      percentage: postDecisionTotalWaiting > 0 ? Number(((count / postDecisionTotalWaiting) * 100).toFixed(1)) : 0,
    };
  });

  const postDecisionByJudgeList = Array.from(postDecisionByJudge.entries())
    .map(([outcome, stat]) => ({
      outcome,
      count: stat.count,
      over30Days: stat.over30Days,
      avgWaitDays: Number((stat.waitSum / Math.max(stat.count, 1)).toFixed(1)),
    }))
    .sort((a, b) => b.over30Days - a.over30Days || b.count - a.count);

  // Finalize Legal & Charges
  const chargedByAgency = Array.from(agencyChargedMap.values())
    .map(e => {
      const total = e.charged + e.uncharged;
      return {
        agency: e.label,
        charged: e.charged,
        uncharged: e.uncharged,
        total,
        unchargedPct: Number(((e.uncharged / Math.max(total, 1)) * 100).toFixed(1))
      };
    })
    .sort((a, b) => b.total - a.total)
    .slice(0, 8);

  const topCharges = Array.from(chargeFreqMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 12)
    .map(e => ({ charge: e.label, count: e.count }));

  const judgeOutcomes = Array.from(judgeCounts.entries())
    .map(([outcome, count]) => {
      const stays = stayByJudge.get(outcome) || [];
      const waits = waitByJudge.get(outcome) || [];
      return {
        outcome,
        count,
        percentage: Number(((count / totalRows) * 100).toFixed(1)),
        avgStayDays: stays.length > 0 ? computePercentiles(stays).mean : null,
        avgWaitDays: waits.length > 0 ? computePercentiles(waits).mean : null
      };
    })
    .sort((a, b) => b.count - a.count);

  const nonHabeasCount = rows.length - habeasCount;
  const habeasStats = computePercentiles(habeasStayVals);
  const nonHabeasStats = computePercentiles(nonHabeasStayVals);

  return {
    asOfDate: asOf,
    cohort: {
      detentionCount: rows.length,
      detaineeCount: distinctDetainees.size,
      activeCount,
      departedCount,
      chargedCount,
      unchargedCount,
      habeasCount,
      penpalCount
    },
    pivot: {
      rowDim,
      colDim,
      rowLabels,
      colLabels,
      cells,
      rowTotals,
      colTotals,
      grandTotal
    },
    lengthOfStay: {
      daysInGcj: computePercentiles(daysInGcjVals),
      daysPriorFacility: computePercentiles(daysPriorVals),
      totalCombinedDays: computePercentiles(combinedDaysVals),
      decisionWaitDays: computePercentiles(waitDaysVals),
      buckets,
      byJudgeOrder,
      byChargedStatus
    },
    facilityFlows: {
      exitOutcomes,
      attributedExitCount,
      unmappedDestinationCount,
      unmappedOriginCount,
      capacityCoverage: {
        originsWithCapacity,
        originsTotal,
        destinationsWithCapacity,
        destinationsTotal,
      },
      topOrigins,
      topDestinations,
      topPairs
    },
    legalAndCharges: {
      chargedSplit: {
        charged: chargedCount,
        uncharged: unchargedCount,
        chargedPct: Number(((chargedCount / totalRows) * 100).toFixed(1)),
        unchargedPct: Number(((unchargedCount / totalRows) * 100).toFixed(1))
      },
      chargedByAgency,
      topCharges,
      judgeOutcomes,
      habeasImpact: {
        withHabeas: {
          count: habeasCount,
          percentage: Number(((habeasCount / totalRows) * 100).toFixed(1)),
          meanStayDays: habeasStats.mean,
          medianStayDays: habeasStats.median,
          activePct: habeasCount > 0 ? Number(((habeasActive / habeasCount) * 100).toFixed(1)) : 0
        },
        withoutHabeas: {
          count: nonHabeasCount,
          percentage: Number(((nonHabeasCount / totalRows) * 100).toFixed(1)),
          meanStayDays: nonHabeasStats.mean,
          medianStayDays: nonHabeasStats.median,
          activePct: nonHabeasCount > 0 ? Number(((nonHabeasActive / nonHabeasCount) * 100).toFixed(1)) : 0
        }
      },
      postDecisionBottleneck: {
        totalWaiting: postDecisionTotalWaiting,
        over30DaysCount: postDecisionOver30,
        over60DaysCount: postDecisionOver60,
        over180DaysCount: postDecisionOver180,
        over365DaysCount: postDecisionOver365,
        buckets: postDecisionBucketList,
        byJudgeOrder: postDecisionByJudgeList,
      },
    },
    dataQuality: {
      activeMissingIceCount,
      activeMissingCountryCount,
      departedMissingExitCount,
      canonicalFacilitiesTotal: Number(facCapSummary?.total || 0),
      facilitiesMissingCapacityCount: Number(facCapSummary?.missing || 0),
    },
  };
}

const TEXT_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base' });
const NUMERIC_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

function compareNullableText(
  a: string | null | undefined,
  b: string | null | undefined,
  dir: 1 | -1,
  numeric = false
): number {
  const sa = a ? a.trim() : '';
  const sb = b ? b.trim() : '';
  if (!sa && !sb) return 0;
  if (!sa) return 1;
  if (!sb) return -1;
  return (numeric ? NUMERIC_COLLATOR.compare(sa, sb) : TEXT_COLLATOR.compare(sa, sb)) * dir;
}

function compareNullableIsoDate(
  a: string | null | undefined,
  b: string | null | undefined,
  dir: 1 | -1
): number {
  const da = a ? a.trim().substring(0, 10) : '';
  const db = b ? b.trim().substring(0, 10) : '';
  const va = VALID_ISO_RE.test(da) ? da : '';
  const vb = VALID_ISO_RE.test(db) ? db : '';
  if (!va && !vb) return 0;
  if (!va) return 1;
  if (!vb) return -1;
  if (va === vb) return 0;
  return (va < vb ? -1 : 1) * dir;
}

function compareNullableNumber(
  a: number | null | undefined,
  b: number | null | undefined,
  dir: 1 | -1
): number {
  const na = a !== null && a !== undefined && Number.isFinite(Number(a)) ? Number(a) : null;
  const nb = b !== null && b !== undefined && Number.isFinite(Number(b)) ? Number(b) : null;
  if (na === null && nb === null) return 0;
  if (na === null) return 1;
  if (nb === null) return -1;
  if (na === nb) return 0;
  return (na < nb ? -1 : 1) * dir;
}

export async function runAnalyticsDrilldown(
  db: D1Database,
  filter: AnalyticsFilter = {},
  slice: AnalyticsDrilldownSlice = {},
  limit = 50,
  offset = 0,
  sortBy: AnalyticsDrilldownSortBy = 'book_date_gcj',
  sortOrder: AnalyticsDrilldownSortOrder = 'desc',
  options: { isAdmin?: boolean; maxLimit?: number } = {}
): Promise<{
  results: any[];
  total: number;
  asOfDate: string;
  sortBy: AnalyticsDrilldownSortBy;
  sortOrder: AnalyticsDrilldownSortOrder;
}> {
  const asOf = resolveAsOf(filter.asOfDate);
  const parsedLimit = Number(limit);
  const parsedOffset = Number(offset);
  const cap = Math.min(Math.max(1, Number(options.maxLimit) || 200), 10000);
  const safeLimit = Number.isFinite(parsedLimit) ? Math.min(Math.max(1, Math.floor(parsedLimit)), cap) : 50;
  const safeOffset = Number.isFinite(parsedOffset) ? Math.max(0, Math.floor(parsedOffset)) : 0;
  const effectiveSortBy: AnalyticsDrilldownSortBy = ALLOWED_DRILLDOWN_SORT_FIELDS.has(sortBy)
    ? sortBy
    : 'book_date_gcj';
  const effectiveSortOrder: AnalyticsDrilldownSortOrder = sortOrder === 'asc' ? 'asc' : 'desc';
  const dir: 1 | -1 = effectiveSortOrder === 'asc' ? 1 : -1;

  const { sql, params } = buildCohortQuery(filter, asOf);
  const res = await db.prepare(sql).bind(...params).all<CohortRow>();
  let rows = res.results || [];

  // Apply click-slice refinements safely in-memory over the already-filtered cohort
  if (slice.rowDim && ALLOWED_DIMENSIONS.has(slice.rowDim) && slice.rowVal !== undefined) {
    const target = String(slice.rowVal).trim().toLowerCase();
    rows = rows.filter(r => getRowDimensionValue(r, slice.rowDim!).toLowerCase() === target);
  }
  if (slice.colDim && ALLOWED_DIMENSIONS.has(slice.colDim) && slice.colVal !== undefined) {
    const target = String(slice.colVal).trim().toLowerCase();
    rows = rows.filter(r => getRowDimensionValue(r, slice.colDim!).toLowerCase() === target);
  }
  if (slice.losBucket) {
    if (slice.losBucket === '0–30d') {
      rows = rows.filter(r => r.days_in_gcj != null && r.days_in_gcj >= 0 && r.days_in_gcj <= 30);
    } else if (slice.losBucket === '180d+') {
      rows = rows.filter(r => r.days_in_gcj != null && r.days_in_gcj > 180);
    } else {
      rows = rows.filter(r => computeLosBucket(r.days_in_gcj) === slice.losBucket);
    }
  }
  if (slice.cameFrom) {
    const target = slice.cameFrom.trim().toLowerCase();
    rows = rows.filter(r => (r.came_from?.trim().toLowerCase() || '') === target);
  }
  if (slice.sentTo) {
    const target = slice.sentTo.trim().toLowerCase();
    rows = rows.filter(r => (r.sent_to?.trim().toLowerCase() || '') === target);
  }
  if (slice.exitOutcome) {
    const target = slice.exitOutcome.trim().toLowerCase();
    if (target === 'unattributed' || target === 'none recorded') {
      rows = rows.filter(r => !r.exit_outcome?.trim());
    } else {
      rows = rows.filter(r => (r.exit_outcome?.trim().toLowerCase() || '') === target);
    }
  }
  if (slice.unmappedDestination) {
    rows = rows.filter(
      r => !r.sent_to?.trim() && !r.exit_outcome?.trim() && Boolean(r.sent_to_note?.trim())
    );
  }
  if (slice.unmappedOrigin) {
    rows = rows.filter(
      r => !r.came_from?.trim() && Number(r.came_from_note_reviewed || 0) === 0 && Boolean(r.came_from_note?.trim())
    );
  }
  if (slice.hasCameFromNote) {
    rows = rows.filter(r => Boolean(r.came_from_note?.trim()));
  }
  if (slice.hasSentToNote) {
    rows = rows.filter(r => Boolean(r.sent_to_note?.trim()));
  }
  if (slice.postDecisionWaitBucket) {
    const targetBucket = String(slice.postDecisionWaitBucket).trim();
    rows = rows.filter(r => {
      if (!r.is_active || !r.decision_date || !isValidIso(r.decision_date.substring(0, 10))) return false;
      const pendingDays = computeDaysBetweenIso(r.decision_date, asOf);
      if (pendingDays === null || pendingDays < 0) return false;
      if (targetBucket === '31d+') return pendingDays > 30;
      if (targetBucket === '60d+') return pendingDays > 60;
      if (targetBucket === '180d+') return pendingDays > 180;
      return computePostDecisionWaitBucket(pendingDays) === targetBucket;
    });
  }
  if (slice.missingIceNumber) {
    rows = rows.filter(r => !r.ice_case_number || !r.ice_case_number.trim());
  }
  if (slice.missingCountry) {
    rows = rows.filter(r => !r.country || !r.country.trim());
  }
  if (slice.missingExitAttribution) {
    rows = rows.filter(
      r => !r.is_active && !r.sent_to?.trim() && !r.exit_outcome?.trim() && !r.sent_to_note?.trim()
    );
  }
  if (slice.unmatchedDeparture) {
    const everMatchedRes = await db
      .prepare(
        `SELECT DISTINCT detainee_id FROM correspondence
         WHERE penpal IS NOT NULL AND TRIM(penpal) != ''
           AND LOWER(TRIM(penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0')`
      )
      .all<{ detainee_id: string }>();
    const everMatched = new Set((everMatchedRes.results || []).map(r => r.detainee_id));
    rows = rows.filter(r => !r.is_active && !everMatched.has(r.detainee_id));
  }
  if (slice.outreachFreshness) {
    const hiddenFilter = options.isAdmin ? '' : 'WHERE COALESCE(is_hidden, 0) = 0';
    const noteRes = await db
      .prepare(`SELECT detainee_id, MAX(created_at) AS latest_note FROM correspondence_notes ${hiddenFilter} GROUP BY detainee_id`)
      .all<{ detainee_id: string; latest_note: string | null }>();
    const latestNoteMap = new Map<string, string>();
    for (const nr of noteRes.results || []) {
      if (nr.latest_note) latestNoteMap.set(nr.detainee_id, String(nr.latest_note).substring(0, 10));
    }
    const target = slice.outreachFreshness;
    rows = rows.filter(r => {
      if (!r.penpal || !r.penpal.trim()) return false;
      const lastIso = latestNoteMap.get(r.detainee_id);
      if (!lastIso) return target === '60d+';
      const daysSince = computeDaysBetweenIso(lastIso, asOf);
      if (daysSince === null || daysSince < 0) return target === '0-14d';
      if (target === '0-14d') return daysSince <= 14;
      if (target === '15-30d') return daysSince >= 15 && daysSince <= 30;
      if (target === '31-60d') return daysSince >= 31 && daysSince <= 60;
      return daysSince > 60;
    });
  }
  if (slice.penpalGroupId !== undefined) {
    if (slice.penpalGroupId === 'ungrouped') {
      const groupedRes = await db
        .prepare(
          `SELECT DISTINCT cp.detainee_id
           FROM correspondence cp
           INNER JOIN penpal_group_members pgm ON pgm.user_id = cp.penpal_user_id
           WHERE COALESCE(cp.is_active, 1) = 1`
        )
        .all<{ detainee_id: string }>();
      const groupedDetainees = new Set((groupedRes.results || []).map(r => r.detainee_id));
      rows = rows.filter(
        r => Boolean(r.penpal?.trim()) && !groupedDetainees.has(r.detainee_id)
      );
    } else if (Number.isSafeInteger(Number(slice.penpalGroupId)) && Number(slice.penpalGroupId) > 0) {
      const gid = Number(slice.penpalGroupId);
      const groupRes = await db
        .prepare(
          `SELECT DISTINCT cp.detainee_id
           FROM correspondence cp
           INNER JOIN penpal_group_members pgm ON pgm.user_id = cp.penpal_user_id
           WHERE pgm.group_id = ? AND COALESCE(cp.is_active, 1) = 1`
        )
        .bind(gid)
        .all<{ detainee_id: string }>();
      const inGroup = new Set((groupRes.results || []).map(r => r.detainee_id));
      rows = rows.filter(r => inGroup.has(r.detainee_id));
    }
  }
  if (slice.agency) {
    const target = slice.agency.trim().toLowerCase();
    rows = rows.filter(r => (r.delivering_agency?.trim().toLowerCase() || 'unknown') === target);
  }
  if (slice.judgeOrdered) {
    const target = slice.judgeOrdered.trim().toLowerCase();
    rows = rows.filter(r => (r.judge_ordered?.trim().toLowerCase() || 'no order recorded') === target);
  }
  if (slice.chargedStatus === 'charged') {
    rows = rows.filter(r => r.charge_count > 0);
  } else if (slice.chargedStatus === 'uncharged') {
    rows = rows.filter(r => r.charge_count === 0);
  }
  if (slice.habeasStatus === 'yes') {
    rows = rows.filter(r => Boolean(r.habeas_notes && r.habeas_notes.trim()));
  } else if (slice.habeasStatus === 'no') {
    rows = rows.filter(r => !r.habeas_notes || !r.habeas_notes.trim());
  }
  if (slice.charge) {
    const target = slice.charge.trim().toLowerCase();
    rows = rows.filter(r => {
      if (!r.charges_summary) return false;
      return r.charges_summary.split(' ;; ').some(c => c.trim().toLowerCase() === target);
    });
  }
  if (isValidIso(slice.bookRangeStart) || isValidIso(slice.bookRangeEnd)) {
    const start = isValidIso(slice.bookRangeStart) ? slice.bookRangeStart.trim() : '0000-01-01';
    const end = isValidIso(slice.bookRangeEnd) ? slice.bookRangeEnd.trim() : '9999-12-31';
    rows = rows.filter(r => {
      const b = r.book_date_gcj?.trim().substring(0, 10) || '';
      return VALID_ISO_RE.test(b) && b >= start && b <= end;
    });
  }
  if (isValidIso(slice.departRangeStart) || isValidIso(slice.departRangeEnd)) {
    const start = isValidIso(slice.departRangeStart) ? slice.departRangeStart.trim() : '0000-01-01';
    const end = isValidIso(slice.departRangeEnd) ? slice.departRangeEnd.trim() : '9999-12-31';
    rows = rows.filter(r => {
      const d = r.departure_date?.trim().substring(0, 10) || '';
      return VALID_ISO_RE.test(d) && d >= start && d <= end;
    });
  }
  if (slice.repeatOnly) {
    const repeatRes = await db.prepare(`
      SELECT detainee_id
      FROM detentions
      GROUP BY detainee_id
      HAVING COUNT(*) > 1
    `).all<{ detainee_id: string }>();
    const repeatIds = new Set((repeatRes.results || []).map(r => r.detainee_id));
    rows = rows.filter(r => repeatIds.has(r.detainee_id));
  }

  // Sort the entire filtered cohort deterministically before slicing the requested page
  rows.sort((a, b) => {
    let primary = 0;
    switch (effectiveSortBy) {
      case 'name':
        primary = compareNullableText(a.name, b.name, dir);
        break;
      case 'jacket_number':
        primary = compareNullableText(a.jacket_number, b.jacket_number, dir, true);
        break;
      case 'country':
        primary = compareNullableText(a.country, b.country, dir);
        break;
      case 'book_date_gcj':
        primary = compareNullableIsoDate(a.book_date_gcj, b.book_date_gcj, dir);
        break;
      case 'departure_date':
        primary = compareNullableIsoDate(a.departure_date, b.departure_date, dir);
        break;
      case 'days_in_gcj':
        primary = compareNullableNumber(a.days_in_gcj, b.days_in_gcj, dir);
        break;
      case 'came_from':
        primary = compareNullableText(a.came_from || a.came_from_note, b.came_from || b.came_from_note, dir);
        break;
      case 'came_from_note':
        primary = compareNullableText(a.came_from_note, b.came_from_note, dir);
        break;
      case 'sent_to':
        primary = compareNullableText(
          a.sent_to || a.exit_outcome || a.sent_to_note,
          b.sent_to || b.exit_outcome || b.sent_to_note,
          dir
        );
        break;
      case 'sent_to_note':
        primary = compareNullableText(a.sent_to_note, b.sent_to_note, dir);
        break;
      case 'exit_outcome':
        primary = compareNullableText(a.exit_outcome, b.exit_outcome, dir);
        break;
      case 'judge_ordered':
        primary = compareNullableText(a.judge_ordered, b.judge_ordered, dir);
        break;
    }
    if (primary !== 0) return primary;

    // Deterministic tie-breakers so pagination stays stable across pages
    if (effectiveSortBy !== 'book_date_gcj') {
      const bookTie = compareNullableIsoDate(a.book_date_gcj, b.book_date_gcj, -1);
      if (bookTie !== 0) return bookTie;
    }
    if (effectiveSortBy !== 'name') {
      const nameTie = compareNullableText(a.name, b.name, 1);
      if (nameTie !== 0) return nameTie;
    }
    return String(a.detention_id || '').localeCompare(String(b.detention_id || ''));
  });

  const total = rows.length;
  const paged = rows.slice(safeOffset, safeOffset + safeLimit).map(r => ({
    id: r.detainee_id,
    detention_id: r.detention_id,
    jacket_number: r.jacket_number,
    name: r.name,
    ice_case_number: r.ice_case_number,
    age: r.age,
    race: r.race,
    sex: r.sex,
    country: r.country,
    book_date_gcj: r.book_date_gcj,
    departure_date: r.departure_date,
    cell: r.cell,
    days_in_gcj: r.days_in_gcj,
    days_prior_facility: r.days_prior_facility,
    came_from: r.came_from,
    came_from_note: r.came_from_note,
    sent_to: r.sent_to,
    exit_outcome: r.exit_outcome,
    sent_to_note: r.sent_to_note,
    delivering_agency: r.delivering_agency,
    charge_count: r.charge_count,
    charges_summary: r.charges_summary ? r.charges_summary.replace(/ ;; /g, '; ') : null,
    judge_ordered: r.judge_ordered,
    decision_date: r.decision_date,
    day_wait: r.day_wait,
    habeas_notes: r.habeas_notes,
    penpal: r.penpal,
    is_active: Boolean(r.is_active)
  }));

  return {
    results: paged,
    total,
    asOfDate: asOf,
    sortBy: effectiveSortBy,
    sortOrder: effectiveSortOrder,
  };
}
