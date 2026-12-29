/**
 * Module 5: Historical Census, Bookings vs. Departures Net-Flow, Repeat Bookings,
 * and Period-over-Period Comparison Engine (Analyst & Admin Only)
 */

import type { AnalyticsFilter } from './analytics';

export type TimeSeriesGranularity = 'day' | 'week' | 'month';

export interface TimeSeriesPoint {
  bucketKey: string;
  label: string;
  bucketStart: string;
  bucketEnd: string;
  activeCensus: number;
  bookings: number;
  departures: number;
  netFlow: number;
  repeatBookings: number;
  exitOutcomes: Record<string, number>;
  source: 'live' | 'rollup';
}

export interface AnalyticsTimeSeriesResult {
  startDate: string;
  endDate: string;
  granularity: TimeSeriesGranularity;
  summary: {
    peakCensus: number;
    peakBucketLabel: string;
    avgCensus: number;
    totalBookings: number;
    totalDepartures: number;
    totalNetFlow: number;
    repeatBookingsCount: number;
    repeatBookingRatePct: number;
    distinctReturnees: number;
    medianDaysBetweenStays: number | null;
    homeFacilityCapacity: {
      facilityId: number;
      facilityName: string;
      maxCapacity: number;
      peakUtilizationPct: number;
      overCapacityBucketCount: number;
      peakOverCapacityBy: number;
    } | null;
  };
  sourceBreakdown: {
    liveBuckets: number;
    rollupBuckets: number;
  };
  series: TimeSeriesPoint[];
}

export interface PeriodMetrics {
  startDate: string;
  endDate: string;
  totalBookings: number;
  totalDepartures: number;
  netFlow: number;
  avgCensus: number;
  peakCensus: number;
  medianStayDays: number;
  unchargedPct: number;
  topCountry: string;
  topAgency: string;
}

export interface AnalyticsCompareResult {
  periodA: PeriodMetrics;
  periodB: PeriodMetrics;
  deltas: {
    bookingsDiff: number;
    bookingsPct: number | null;
    departuresDiff: number;
    departuresPct: number | null;
    netFlowDiff: number;
    avgCensusDiff: number;
    avgCensusPct: number | null;
    peakCensusDiff: number;
    medianStayDiff: number;
    unchargedPctDiff: number;
  };
}

const VALID_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const VALID_AGE_GROUPS = new Set(['Under 18', '18–25', '26–35', '36–50', '51+', 'Unknown']);

function isValidIso(val?: string): val is string {
  return Boolean(val && VALID_ISO_RE.test(val.trim()) && !isNaN(Date.parse(val.trim())));
}

function parseUtcDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function formatUtcDate(date: Date): string {
  return date.toISOString().split('T')[0];
}

function addDaysUtc(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86400000);
}

function daysBetweenIso(a: string, b: string): number {
  const diff = (parseUtcDate(b).getTime() - parseUtcDate(a).getTime()) / 86400000;
  return Math.max(0, Math.round(diff));
}

function hasCohortSubFilters(filter: AnalyticsFilter): boolean {
  return Boolean(
    filter.country ||
    filter.agency ||
    filter.cameFrom ||
    filter.sentTo ||
    filter.exitOutcome ||
    filter.judgeOrdered ||
    (filter.chargedStatus && filter.chargedStatus !== 'all') ||
    filter.sex ||
    filter.ageGroup ||
    (filter.penpalStatus && filter.penpalStatus !== 'all') ||
    (filter.habeasStatus && filter.habeasStatus !== 'all')
  );
}

function buildSubFilterClauses(filter: AnalyticsFilter): { clauses: string[]; params: any[] } {
  const clauses: string[] = [];
  const params: any[] = [];

  if (filter.country && filter.country.trim()) {
    if (filter.country.trim().toLowerCase() === 'unknown') {
      clauses.push(`(d.country IS NULL OR TRIM(d.country) = '')`);
    } else {
      clauses.push(`LOWER(TRIM(d.country)) = LOWER(?)`);
      params.push(filter.country.trim());
    }
  }
  if (filter.agency && filter.agency.trim()) {
    if (filter.agency.trim().toLowerCase() === 'unknown') {
      clauses.push(`(a.name IS NULL OR TRIM(a.name) = '')`);
    } else {
      clauses.push(`LOWER(TRIM(a.name)) = LOWER(?)`);
      params.push(filter.agency.trim());
    }
  }
  if (filter.cameFrom && filter.cameFrom.trim()) {
    if (filter.cameFrom.trim().toLowerCase() === 'none / direct') {
      clauses.push(`(f_from.name IS NULL OR TRIM(f_from.name) = '')`);
    } else {
      clauses.push(`LOWER(TRIM(f_from.name)) = LOWER(?)`);
      params.push(filter.cameFrom.trim());
    }
  }
  if (filter.sentTo && filter.sentTo.trim()) {
    if (filter.sentTo.trim().toLowerCase() === 'none recorded') {
      clauses.push(`(f_to.name IS NULL OR TRIM(f_to.name) = '')`);
    } else {
      clauses.push(`LOWER(TRIM(f_to.name)) = LOWER(?)`);
      params.push(filter.sentTo.trim());
    }
  }
  if (filter.exitOutcome && filter.exitOutcome.trim()) {
    if (filter.exitOutcome.trim().toLowerCase() === 'none recorded') {
      clauses.push(`(dt.exit_outcome IS NULL OR TRIM(dt.exit_outcome) = '')`);
    } else {
      clauses.push(`LOWER(TRIM(dt.exit_outcome)) = LOWER(?)`);
      params.push(filter.exitOutcome.trim());
    }
  }
  if (filter.judgeOrdered && filter.judgeOrdered.trim()) {
    if (filter.judgeOrdered.trim().toLowerCase() === 'no order recorded') {
      clauses.push(`NOT EXISTS (SELECT 1 FROM legal_proceedings lp WHERE lp.detention_id = dt.id AND lp.judge_ordered IS NOT NULL AND TRIM(lp.judge_ordered) != '')`);
    } else {
      clauses.push(`EXISTS (SELECT 1 FROM legal_proceedings lp WHERE lp.detention_id = dt.id AND LOWER(TRIM(lp.judge_ordered)) = LOWER(?))`);
      params.push(filter.judgeOrdered.trim());
    }
  }
  if (filter.chargedStatus === 'charged') {
    clauses.push(`EXISTS (SELECT 1 FROM charges c WHERE c.detention_id = dt.id)`);
  } else if (filter.chargedStatus === 'uncharged') {
    clauses.push(`NOT EXISTS (SELECT 1 FROM charges c WHERE c.detention_id = dt.id)`);
  }
  if (filter.sex && filter.sex.trim()) {
    if (filter.sex.trim().toLowerCase() === 'unknown') {
      clauses.push(`(d.sex IS NULL OR TRIM(d.sex) = '')`);
    } else {
      clauses.push(`LOWER(TRIM(d.sex)) = LOWER(?)`);
      params.push(filter.sex.trim());
    }
  }
  if (filter.ageGroup && VALID_AGE_GROUPS.has(filter.ageGroup)) {
    switch (filter.ageGroup) {
      case 'Under 18':
        clauses.push(`CAST(d.age AS INT) > 0 AND CAST(d.age AS INT) < 18`);
        break;
      case '18–25':
        clauses.push(`CAST(d.age AS INT) BETWEEN 18 AND 25`);
        break;
      case '26–35':
        clauses.push(`CAST(d.age AS INT) BETWEEN 26 AND 35`);
        break;
      case '36–50':
        clauses.push(`CAST(d.age AS INT) BETWEEN 36 AND 50`);
        break;
      case '51+':
        clauses.push(`CAST(d.age AS INT) >= 51`);
        break;
      case 'Unknown':
        clauses.push(`(d.age IS NULL OR TRIM(d.age) = '' OR CAST(d.age AS INT) <= 0)`);
        break;
    }
  }
  if (filter.penpalStatus === 'yes') {
    clauses.push(`EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND cp.penpal IS NOT NULL AND TRIM(cp.penpal) != '' AND LOWER(TRIM(cp.penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0'))`);
  } else if (filter.penpalStatus === 'no') {
    clauses.push(`NOT EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND cp.penpal IS NOT NULL AND TRIM(cp.penpal) != '' AND LOWER(TRIM(cp.penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0'))`);
  }
  if (filter.habeasStatus === 'yes') {
    clauses.push(`EXISTS (SELECT 1 FROM legal_proceedings lp INNER JOIN habeas h ON h.id = lp.habeus_id WHERE lp.detention_id = dt.id AND h.notes IS NOT NULL AND TRIM(h.notes) != '')`);
  } else if (filter.habeasStatus === 'no') {
    clauses.push(`NOT EXISTS (SELECT 1 FROM legal_proceedings lp INNER JOIN habeas h ON h.id = lp.habeus_id WHERE lp.detention_id = dt.id AND h.notes IS NOT NULL AND TRIM(h.notes) != '')`);
  }

  return { clauses, params };
}

interface BucketDef {
  bucketKey: string;
  label: string;
  bucketStart: string;
  bucketEnd: string;
}

function generateBuckets(startIso: string, endIso: string, granularity: TimeSeriesGranularity): BucketDef[] {
  const buckets: BucketDef[] = [];
  const start = parseUtcDate(startIso);
  const end = parseUtcDate(endIso);

  if (granularity === 'day') {
    // Cap to 180 days max
    const maxDays = 180;
    const totalDays = Math.min(maxDays, Math.max(0, Math.floor((end.getTime() - start.getTime()) / 86400000)) + 1);
    const effectiveStart = addDaysUtc(end, -(totalDays - 1));
    for (let i = 0; i < totalDays; i++) {
      const d = addDaysUtc(effectiveStart, i);
      const iso = formatUtcDate(d);
      buckets.push({
        bucketKey: iso,
        label: `${SHORT_MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`,
        bucketStart: iso,
        bucketEnd: iso
      });
    }
    return buckets;
  }

  if (granularity === 'week') {
    // Align to Monday of start week, cap to 104 weeks
    const dayOfWeek = (start.getUTCDay() + 6) % 7; // Mon=0 .. Sun=6
    let cursor = addDaysUtc(start, -dayOfWeek);
    let count = 0;
    while (cursor <= end && count < 104) {
      const wStart = cursor < start ? start : cursor;
      const rawEnd = addDaysUtc(cursor, 6);
      const wEnd = rawEnd > end ? end : rawEnd;
      const startStr = formatUtcDate(wStart);
      const endStr = formatUtcDate(wEnd);
      buckets.push({
        bucketKey: startStr,
        label: `${SHORT_MONTHS[wStart.getUTCMonth()]} ${wStart.getUTCDate()}`,
        bucketStart: startStr,
        bucketEnd: endStr
      });
      cursor = addDaysUtc(cursor, 7);
      count++;
    }
    return buckets;
  }

  // Monthly buckets (cap to 60 months)
  let year = start.getUTCFullYear();
  let month = start.getUTCMonth();
  const endYear = end.getUTCFullYear();
  const endMonth = end.getUTCMonth();
  let count = 0;

  while ((year < endYear || (year === endYear && month <= endMonth)) && count < 60) {
    const mFirst = new Date(Date.UTC(year, month, 1));
    const mLast = new Date(Date.UTC(year, month + 1, 0));
    const bStart = mFirst < start ? start : mFirst;
    const bEnd = mLast > end ? end : mLast;
    const ym = `${year}-${String(month + 1).padStart(2, '0')}`;
    buckets.push({
      bucketKey: ym,
      label: `${SHORT_MONTHS[month]} '${String(year).slice(2)}`,
      bucketStart: formatUtcDate(bStart),
      bucketEnd: formatUtcDate(bEnd)
    });
    month++;
    if (month > 11) {
      month = 0;
      year++;
    }
    count++;
  }

  return buckets;
}

interface RawStayRow {
  detention_id: string;
  detainee_id: string;
  book_date: string | null;
  dep_date: string | null;
  country: string | null;
  agency: string | null;
  charge_count: number;
}

function medianOf(nums: number[]): number {
  if (nums.length === 0) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(1));
  }
  return sorted[mid];
}

export async function runAnalyticsTimeSeries(
  db: D1Database,
  filter: AnalyticsFilter = {},
  rawStartDate?: string,
  rawEndDate?: string,
  rawGranularity: TimeSeriesGranularity = 'month'
): Promise<AnalyticsTimeSeriesResult> {
  const today = new Date().toISOString().split('T')[0];
  const endDate = isValidIso(rawEndDate) ? rawEndDate.trim() : today;
  const defaultStart = formatUtcDate(addDaysUtc(parseUtcDate(endDate), -365));
  let startDate = isValidIso(rawStartDate) ? rawStartDate.trim() : defaultStart;
  if (startDate > endDate) {
    startDate = defaultStart <= endDate ? defaultStart : endDate;
  }

  const granularity: TimeSeriesGranularity =
    rawGranularity === 'day' || rawGranularity === 'week' || rawGranularity === 'month'
      ? rawGranularity
      : 'month';

  const buckets = generateBuckets(startDate, endDate, granularity);
  if (buckets.length === 0) {
    return {
      startDate,
      endDate,
      granularity,
      summary: {
        peakCensus: 0,
        peakBucketLabel: '—',
        avgCensus: 0,
        totalBookings: 0,
        totalDepartures: 0,
        totalNetFlow: 0,
        repeatBookingsCount: 0,
        repeatBookingRatePct: 0,
        distinctReturnees: 0,
        medianDaysBetweenStays: null,
        homeFacilityCapacity: null
      },
      sourceBreakdown: { liveBuckets: 0, rollupBuckets: 0 },
      series: []
    };
  }

  const effectiveStart = buckets[0].bucketStart;
  const effectiveEnd = buckets[buckets.length - 1].bucketEnd;

  const { clauses, params } = buildSubFilterClauses(filter);
  // Fetch all matching stays that could overlap [effectiveStart, effectiveEnd] or contribute to repeat-stay history
  const whereClauses = [
    `(dt.book_date_gcj GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' AND substr(dt.book_date_gcj, 1, 10) <= ?)`,
    ...clauses
  ];
  const queryParams = [effectiveEnd, ...params];

  const staysRes = await db.prepare(`
    SELECT
      dt.id AS detention_id,
      dt.detainee_id,
      CASE
        WHEN dt.book_date_gcj GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
        THEN substr(dt.book_date_gcj, 1, 10)
        ELSE NULL
      END AS book_date,
      CASE
        WHEN dt.departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
         AND LOWER(TRIM(dt.departure_date)) NOT IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
        THEN substr(dt.departure_date, 1, 10)
        ELSE NULL
      END AS dep_date,
      COALESCE(NULLIF(TRIM(d.country), ''), 'Unknown') AS country,
      COALESCE(NULLIF(TRIM(a.name), ''), 'Unknown') AS agency,
      dt.exit_outcome,
      (SELECT COUNT(*) FROM charges c WHERE c.detention_id = dt.id) AS charge_count
    FROM detentions dt
    INNER JOIN detainees d ON d.id = dt.detainee_id
    LEFT JOIN facilities f_from ON f_from.id = dt.came_from
    LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
    LEFT JOIN agencies a ON a.id = dt.delivering_agency
    WHERE ${whereClauses.join(' AND ')}
    ORDER BY dt.detainee_id, book_date ASC
  `).bind(...queryParams).all<RawStayRow>();

  const stays = staysRes.results || [];

  // Identify repeat bookings & days-between-stays per detainee
  const repeatDetentionIds = new Set<string>();
  const returneeDetaineeIdsInRange = new Set<string>();
  const daysBetweenStays: number[] = [];
  const lastStayByDetainee = new Map<string, RawStayRow>();

  for (const s of stays) {
    const prev = lastStayByDetainee.get(s.detainee_id);
    if (prev && s.book_date) {
      repeatDetentionIds.add(s.detention_id);
      if (s.book_date >= effectiveStart && s.book_date <= effectiveEnd) {
        returneeDetaineeIdsInRange.add(s.detainee_id);
        if (prev.dep_date && prev.dep_date <= s.book_date) {
          daysBetweenStays.push(daysBetweenIso(prev.dep_date, s.book_date));
        }
      }
    }
    lastStayByDetainee.set(s.detainee_id, s);
  }

  // Optional aggregate_rollups fallback for pre-retention dates when no cohort sub-filters are active
  const rollupsByDate = new Map<string, number>();
  if (!hasCohortSubFilters(filter)) {
    const rollupsRes = await db.prepare(`
      SELECT snapshot_date, total_active
      FROM aggregate_rollups
      WHERE snapshot_date >= ? AND snapshot_date <= ?
      ORDER BY snapshot_date ASC
    `).bind(effectiveStart, effectiveEnd).all<{ snapshot_date: string; total_active: number }>();
    for (const r of rollupsRes.results || []) {
      rollupsByDate.set(r.snapshot_date, Number(r.total_active || 0));
    }
  }

  // Build sweep-line deltas & bucket counts in O(N + B)
  const bucketCount = buckets.length;
  const bookingsArr = new Array<number>(bucketCount).fill(0);
  const departuresArr = new Array<number>(bucketCount).fill(0);
  const repeatArr = new Array<number>(bucketCount).fill(0);
  const exitOutcomeBuckets: Record<string, number>[] = Array.from({ length: bucketCount }, () => ({}));
  // Sweep-line for active census at each bucketEnd
  const censusDiff = new Array<number>(bucketCount + 1).fill(0);

  // Binary search helper: first bucket index where bucketEnd >= dateIso
  const findFirstBucketEndGte = (dateIso: string): number => {
    let lo = 0;
    let hi = bucketCount;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (buckets[mid].bucketEnd >= dateIso) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };

  // Binary search helper: bucket index containing dateIso (bucketStart <= dateIso <= bucketEnd), or -1
  const findContainingBucket = (dateIso: string): number => {
    const idx = findFirstBucketEndGte(dateIso);
    if (idx < bucketCount && buckets[idx].bucketStart <= dateIso && dateIso <= buckets[idx].bucketEnd) {
      return idx;
    }
    return -1;
  };

  let totalBookings = 0;
  let totalDepartures = 0;
  let repeatBookingsCount = 0;

  for (const s of stays) {
    if (!s.book_date) continue;

    // Bookings within [effectiveStart, effectiveEnd]
    if (s.book_date >= effectiveStart && s.book_date <= effectiveEnd) {
      const bIdx = findContainingBucket(s.book_date);
      if (bIdx >= 0) {
        bookingsArr[bIdx]++;
        totalBookings++;
        if (repeatDetentionIds.has(s.detention_id)) {
          repeatArr[bIdx]++;
          repeatBookingsCount++;
        }
      }
    }

    // Departures within [effectiveStart, effectiveEnd]
    if (s.dep_date && s.dep_date >= effectiveStart && s.dep_date <= effectiveEnd) {
      const dIdx = findContainingBucket(s.dep_date);
      if (dIdx >= 0) {
        departuresArr[dIdx]++;
        totalDepartures++;
        const rawOutcome = (s as any).exit_outcome ? String((s as any).exit_outcome).trim() : '';
        const outcomeKey = rawOutcome || 'Unattributed';
        exitOutcomeBuckets[dIdx][outcomeKey] = (exitOutcomeBuckets[dIdx][outcomeKey] || 0) + 1;
      }
    }

    // Active census contribution: active at bucketEnd iff book_date <= bucketEnd AND (dep_date is null OR dep_date > bucketEnd)
    const startIdx = findFirstBucketEndGte(s.book_date);
    if (startIdx < bucketCount) {
      censusDiff[startIdx]++;
      if (s.dep_date) {
        // First bucketEnd >= dep_date means dep_date <= bucketEnd, so no longer active from that bucket onward
        const endIdx = findFirstBucketEndGte(s.dep_date);
        if (endIdx <= bucketCount) {
          censusDiff[endIdx]--;
        }
      }
    }
  }

  let runningCensus = 0;
  let peakCensus = 0;
  let peakBucketLabel = buckets[0]?.label || '—';
  let censusSum = 0;
  let liveBuckets = 0;
  let rollupBuckets = 0;

  const series: TimeSeriesPoint[] = buckets.map((b, i) => {
    runningCensus += censusDiff[i];
    let activeCensus = Math.max(0, runningCensus);
    let source: 'live' | 'rollup' = 'live';

    // If live detentions yielded 0 for an older purged bucket, fall back to aggregate_rollups if available
    if (activeCensus === 0 && bookingsArr[i] === 0 && departuresArr[i] === 0 && rollupsByDate.size > 0) {
      // Find latest rollup snapshot inside this bucket
      let rollupVal: number | null = null;
      for (const [snapDate, val] of rollupsByDate.entries()) {
        if (snapDate >= b.bucketStart && snapDate <= b.bucketEnd) {
          rollupVal = val;
        }
      }
      if (rollupVal !== null) {
        activeCensus = rollupVal;
        source = 'rollup';
      }
    }

    if (source === 'rollup') rollupBuckets++;
    else liveBuckets++;

    censusSum += activeCensus;
    if (activeCensus > peakCensus) {
      peakCensus = activeCensus;
      peakBucketLabel = b.label;
    }

    return {
      bucketKey: b.bucketKey,
      label: b.label,
      bucketStart: b.bucketStart,
      bucketEnd: b.bucketEnd,
      activeCensus,
      bookings: bookingsArr[i],
      departures: departuresArr[i],
      netFlow: bookingsArr[i] - departuresArr[i],
      repeatBookings: repeatArr[i],
      exitOutcomes: exitOutcomeBuckets[i],
      source
    };
  });

  // Home ("here") facility public capacity lookup (uses canonical `facilities.is_home = 1`)
  const homeCapRow = await db
    .prepare(
      `SELECT id, name, max_capacity
       FROM facilities
       WHERE is_home = 1
         AND max_capacity IS NOT NULL
       LIMIT 1`
    )
    .first<{ id: number; name: string; max_capacity: number }>();

  const homeFacilityCapacity =
    homeCapRow && Number(homeCapRow.max_capacity) > 0
      ? (() => {
          const cap = Number(homeCapRow.max_capacity);
          const overCapacityBucketCount = series.filter(pt => pt.activeCensus > cap).length;
          return {
            facilityId: Number(homeCapRow.id),
            facilityName: homeCapRow.name,
            maxCapacity: cap,
            peakUtilizationPct: Number(((peakCensus / cap) * 100).toFixed(1)),
            overCapacityBucketCount,
            peakOverCapacityBy: Math.max(0, peakCensus - cap),
          };
        })()
      : null;

  const avgCensus = Number((censusSum / Math.max(series.length, 1)).toFixed(1));
  const repeatBookingRatePct = totalBookings > 0
    ? Number(((repeatBookingsCount / totalBookings) * 100).toFixed(1))
    : 0;

  return {
    startDate: effectiveStart,
    endDate: effectiveEnd,
    granularity,
    summary: {
      peakCensus,
      peakBucketLabel,
      avgCensus,
      totalBookings,
      totalDepartures,
      totalNetFlow: totalBookings - totalDepartures,
      repeatBookingsCount,
      repeatBookingRatePct,
      distinctReturnees: returneeDetaineeIdsInRange.size,
      medianDaysBetweenStays: daysBetweenStays.length > 0 ? medianOf(daysBetweenStays) : null,
      homeFacilityCapacity,
    },
    sourceBreakdown: {
      liveBuckets,
      rollupBuckets
    },
    series
  };
}

async function computePeriodMetrics(
  db: D1Database,
  filter: AnalyticsFilter,
  startDate: string,
  endDate: string
): Promise<PeriodMetrics> {
  const ts = await runAnalyticsTimeSeries(db, filter, startDate, endDate, 'day');

  // Also compute median stay, uncharged %, top country, top agency for stays booked in [startDate, endDate]
  const { clauses, params } = buildSubFilterClauses(filter);
  const whereClauses = [
    `dt.book_date_gcj GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'`,
    `substr(dt.book_date_gcj, 1, 10) >= ?`,
    `substr(dt.book_date_gcj, 1, 10) <= ?`,
    ...clauses
  ];

  const rowsRes = await db.prepare(`
    SELECT
      substr(dt.book_date_gcj, 1, 10) AS book_date,
      CASE
        WHEN dt.departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
         AND LOWER(TRIM(dt.departure_date)) NOT IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
        THEN substr(dt.departure_date, 1, 10)
        ELSE NULL
      END AS dep_date,
      COALESCE(NULLIF(TRIM(d.country), ''), 'Unknown') AS country,
      COALESCE(NULLIF(TRIM(a.name), ''), 'Unknown') AS agency,
      dt.exit_outcome,
      (SELECT COUNT(*) FROM charges c WHERE c.detention_id = dt.id) AS charge_count
    FROM detentions dt
    INNER JOIN detainees d ON d.id = dt.detainee_id
    LEFT JOIN facilities f_from ON f_from.id = dt.came_from
    LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
    LEFT JOIN agencies a ON a.id = dt.delivering_agency
    WHERE ${whereClauses.join(' AND ')}
  `).bind(startDate, endDate, ...params).all<{
    book_date: string;
    dep_date: string | null;
    country: string;
    agency: string;
    charge_count: number;
  }>();

  const rows = rowsRes.results || [];
  const stayLengths: number[] = [];
  let uncharged = 0;
  const countryMap = new Map<string, { label: string; count: number }>();
  const agencyMap = new Map<string, { label: string; count: number }>();

  for (const r of rows) {
    const endForStay = r.dep_date && r.dep_date <= endDate ? r.dep_date : endDate;
    stayLengths.push(daysBetweenIso(r.book_date, endForStay));
    if (r.charge_count === 0) uncharged++;

    const ck = r.country.toLowerCase();
    const ce = countryMap.get(ck) || { label: r.country, count: 0 };
    ce.count++;
    countryMap.set(ck, ce);

    const ak = r.agency.toLowerCase();
    const ae = agencyMap.get(ak) || { label: r.agency, count: 0 };
    ae.count++;
    agencyMap.set(ak, ae);
  }

  const topCountry = Array.from(countryMap.values()).sort((a, b) => b.count - a.count)[0]?.label || '—';
  const topAgency = Array.from(agencyMap.values()).sort((a, b) => b.count - a.count)[0]?.label || '—';

  return {
    startDate,
    endDate,
    totalBookings: ts.summary.totalBookings,
    totalDepartures: ts.summary.totalDepartures,
    netFlow: ts.summary.totalNetFlow,
    avgCensus: ts.summary.avgCensus,
    peakCensus: ts.summary.peakCensus,
    medianStayDays: medianOf(stayLengths),
    unchargedPct: rows.length > 0 ? Number(((uncharged / rows.length) * 100).toFixed(1)) : 0,
    topCountry,
    topAgency
  };
}

export async function runAnalyticsPeriodCompare(
  db: D1Database,
  filter: AnalyticsFilter = {},
  rawPeriodA?: { start?: string; end?: string },
  rawPeriodB?: { start?: string; end?: string }
): Promise<AnalyticsCompareResult> {
  const today = new Date().toISOString().split('T')[0];
  const todayDate = parseUtcDate(today);

  // Default: Period B = last 90 days, Period A = prior 90 days
  const bEnd = isValidIso(rawPeriodB?.end) ? rawPeriodB!.end!.trim() : today;
  const bStart = isValidIso(rawPeriodB?.start)
    ? rawPeriodB!.start!.trim()
    : formatUtcDate(addDaysUtc(parseUtcDate(bEnd), -89));

  const aEnd = isValidIso(rawPeriodA?.end)
    ? rawPeriodA!.end!.trim()
    : formatUtcDate(addDaysUtc(parseUtcDate(bStart), -1));
  const aStart = isValidIso(rawPeriodA?.start)
    ? rawPeriodA!.start!.trim()
    : formatUtcDate(addDaysUtc(parseUtcDate(aEnd), -89));

  // Ensure start <= end safely
  const safeAStart = aStart <= aEnd ? aStart : aEnd;
  const safeBStart = bStart <= bEnd ? bStart : bEnd;
  void todayDate;

  const [periodA, periodB] = await Promise.all([
    computePeriodMetrics(db, filter, safeAStart, aEnd),
    computePeriodMetrics(db, filter, safeBStart, bEnd)
  ]);

  const pctDelta = (a: number, b: number): number | null => {
    if (a === 0) return b === 0 ? 0 : null;
    return Number((((b - a) / a) * 100).toFixed(1));
  };

  return {
    periodA,
    periodB,
    deltas: {
      bookingsDiff: periodB.totalBookings - periodA.totalBookings,
      bookingsPct: pctDelta(periodA.totalBookings, periodB.totalBookings),
      departuresDiff: periodB.totalDepartures - periodA.totalDepartures,
      departuresPct: pctDelta(periodA.totalDepartures, periodB.totalDepartures),
      netFlowDiff: periodB.netFlow - periodA.netFlow,
      avgCensusDiff: Number((periodB.avgCensus - periodA.avgCensus).toFixed(1)),
      avgCensusPct: pctDelta(periodA.avgCensus, periodB.avgCensus),
      peakCensusDiff: periodB.peakCensus - periodA.peakCensus,
      medianStayDiff: Number((periodB.medianStayDays - periodA.medianStayDays).toFixed(1)),
      unchargedPctDiff: Number((periodB.unchargedPct - periodA.unchargedPct).toFixed(1))
    }
  };
}
