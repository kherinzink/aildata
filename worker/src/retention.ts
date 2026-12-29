import { buildAgeGroupCaseSql } from './ageGroups';

export interface RetentionResult {
  snapshotDate: string;
  retentionYears: number;
  cutoffDate: string;
  totalActive: number;
  totalReleased: number;
  withPenpal: number;
  homeMaxCapacity: number | null;
  monthlyRollupsUpdated: string[];
  purgedDetentionsCount: number;
  purgedDetaineesCount: number;
  purgedCorrespondenceCount: number;
  purgedCorrespondenceNotesCount: number;
  purgedDynamicRecordsCount: number;
}

const VALID_PENPAL_SQL = `
  c.penpal IS NOT NULL
  AND TRIM(c.penpal) != ''
  AND LOWER(TRIM(c.penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0')
`;

/**
 * Collapses small cells (1..4) and long-tail categories before persisting permanent
 * rollups so archived JSON never preserves singleton demographic fingerprints.
 */
function collapseSmallCells(
  rows: Array<{ label: string; count: number }>,
  maxTop = 10
): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  let kept = 0;
  let otherSum = 0;

  for (const r of rows) {
    const cnt = Number(r.count || 0);
    if (cnt <= 0) continue;
    const label = String(r.label || 'Unknown').trim() || 'Unknown';
    if (cnt >= 5 && kept < maxTop && label.toLowerCase() !== 'other') {
      out[label] = (typeof out[label] === 'number' ? (out[label] as number) : 0) + cnt;
      kept++;
    } else {
      otherSum += cnt;
    }
  }

  if (otherSum >= 5) {
    out['Other / <5'] = otherSum;
  } else if (otherSum > 0) {
    out['Other / <5'] = '<5';
  }
  return out;
}

function computeSafePercentile(sortedAsc: number[], p: number): number | null {
  // Suppress quantiles when fewer than 5 observations exist to avoid revealing an individual stay
  if (sortedAsc.length < 5) return null;
  const idx = (sortedAsc.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const val = lo === hi ? sortedAsc[lo] : sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
  return Math.round(val * 10) / 10;
}

function getMonthBounds(ym: string, todayIso: string): { monthStart: string; monthEnd: string; effectiveEnd: string } {
  const [yStr, mStr] = ym.split('-');
  const year = Number.parseInt(yStr, 10);
  const month = Number.parseInt(mStr, 10);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const monthStart = `${ym}-01`;
  const monthEnd = `${ym}-${String(lastDay).padStart(2, '0')}`;
  const effectiveEnd = monthEnd > todayIso ? todayIso : monthEnd;
  return { monthStart, monthEnd, effectiveEnd };
}

function getPreviousYearMonth(ym: string): string {
  const [yStr, mStr] = ym.split('-');
  const year = Number.parseInt(yStr, 10);
  const month = Number.parseInt(mStr, 10);
  if (month <= 1) return `${year - 1}-12`;
  return `${year}-${String(month - 1).padStart(2, '0')}`;
}

async function upsertMonthlyRollup(
  db: D1Database,
  ym: string,
  todayIso: string,
  homeMaxCapacity: number | null
): Promise<void> {
  const { monthStart, effectiveEnd } = getMonthBounds(ym, todayIso);
  const isCurrentMonth = ym === todayIso.slice(0, 7);

  // Active-on-effectiveEnd predicate (expects bindings: effectiveEnd, effectiveEnd)
  const ACTIVE_ON_DATE_SQL = `(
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

  const DEPARTED_IN_MONTH_SQL = `(
    dt.departure_date IS NOT NULL
    AND TRIM(dt.departure_date) != ''
    AND LOWER(TRIM(dt.departure_date)) NOT IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
    AND dt.departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
    AND substr(dt.departure_date, 1, 10) >= ?
    AND substr(dt.departure_date, 1, 10) <= ?
  )`;

  const ageGroupCase = buildAgeGroupCaseSql('d.age');

  const [
    bookingsRes,
    departuresRes,
    activeEomRes,
    penpalEomRes,
    losRowsRes,
    waitRowsRes,
    exitOutcomesRes,
    ageGroupRes,
    countryRes,
    agencyRes,
    supportRes,
  ] = await Promise.all([
    db.prepare(`
      SELECT COUNT(*) AS c
      FROM detentions dt
      WHERE dt.book_date_gcj IS NOT NULL
        AND dt.book_date_gcj GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
        AND substr(dt.book_date_gcj, 1, 10) >= ?
        AND substr(dt.book_date_gcj, 1, 10) <= ?
    `).bind(monthStart, effectiveEnd).first<{ c: number }>(),

    db.prepare(`
      SELECT COUNT(*) AS c
      FROM detentions dt
      WHERE ${DEPARTED_IN_MONTH_SQL}
    `).bind(monthStart, effectiveEnd).first<{ c: number }>(),

    db.prepare(`
      SELECT COUNT(DISTINCT dt.detainee_id) AS c
      FROM detentions dt
      WHERE ${ACTIVE_ON_DATE_SQL}
    `).bind(effectiveEnd, effectiveEnd).first<{ c: number }>(),

    isCurrentMonth
      ? db.prepare(`
          SELECT COUNT(DISTINCT c.detainee_id) AS c
          FROM correspondence c
          INNER JOIN detentions dt ON dt.detainee_id = c.detainee_id
          WHERE COALESCE(c.is_active, 1) = 1
            AND ${VALID_PENPAL_SQL}
            AND ${ACTIVE_ON_DATE_SQL}
        `).bind(effectiveEnd, effectiveEnd).first<{ c: number }>()
      : db.prepare(`
          SELECT COUNT(DISTINCT c.detainee_id) AS c
          FROM correspondence c
          INNER JOIN detentions dt ON dt.detainee_id = c.detainee_id
          WHERE ${VALID_PENPAL_SQL}
            AND (c.assigned_at IS NULL OR substr(c.assigned_at, 1, 10) <= ?)
            AND (COALESCE(c.is_active, 1) = 1 OR c.ended_at IS NULL OR substr(c.ended_at, 1, 10) > ?)
            AND ${ACTIVE_ON_DATE_SQL}
        `).bind(effectiveEnd, effectiveEnd, effectiveEnd, effectiveEnd).first<{ c: number }>(),

    db.prepare(`
      SELECT CAST(MAX(0, julianday(substr(dt.departure_date, 1, 10)) - julianday(substr(dt.book_date_gcj, 1, 10))) AS INTEGER) AS days
      FROM detentions dt
      WHERE ${DEPARTED_IN_MONTH_SQL}
        AND dt.book_date_gcj IS NOT NULL
        AND dt.book_date_gcj GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
      ORDER BY days ASC
    `).bind(monthStart, effectiveEnd).all<{ days: number }>(),

    db.prepare(`
      SELECT CAST(MAX(0, julianday(substr(dt.departure_date, 1, 10)) - julianday(substr(lp.decision_date, 1, 10))) AS INTEGER) AS wait_days
      FROM detentions dt
      INNER JOIN legal_proceedings lp ON lp.detention_id = dt.id
      WHERE ${DEPARTED_IN_MONTH_SQL}
        AND lp.decision_date IS NOT NULL
        AND lp.decision_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
      ORDER BY wait_days ASC
    `).bind(monthStart, effectiveEnd).all<{ wait_days: number }>(),

    db.prepare(`
      SELECT COALESCE(NULLIF(TRIM(dt.exit_outcome), ''), 'Unspecified') AS label, COUNT(*) AS count
      FROM detentions dt
      WHERE ${DEPARTED_IN_MONTH_SQL}
      GROUP BY label
      ORDER BY count DESC
    `).bind(monthStart, effectiveEnd).all<{ label: string; count: number }>(),

    db.prepare(`
      SELECT ${ageGroupCase} AS label, COUNT(DISTINCT d.id) AS count
      FROM detainees d
      INNER JOIN detentions dt ON dt.detainee_id = d.id
      WHERE ${ACTIVE_ON_DATE_SQL}
      GROUP BY label
      ORDER BY count DESC
    `).bind(effectiveEnd, effectiveEnd).all<{ label: string; count: number }>(),

    db.prepare(`
      SELECT COALESCE(NULLIF(TRIM(d.country), ''), 'Unknown') AS label, COUNT(DISTINCT d.id) AS count
      FROM detainees d
      INNER JOIN detentions dt ON dt.detainee_id = d.id
      WHERE ${ACTIVE_ON_DATE_SQL}
      GROUP BY label
      ORDER BY count DESC
    `).bind(effectiveEnd, effectiveEnd).all<{ label: string; count: number }>(),

    db.prepare(`
      SELECT COALESCE(NULLIF(TRIM(a.name), ''), 'Unknown') AS label, COUNT(DISTINCT dt.detainee_id) AS count
      FROM detentions dt
      LEFT JOIN agencies a ON a.id = dt.delivering_agency
      WHERE ${ACTIVE_ON_DATE_SQL}
      GROUP BY label
      ORDER BY count DESC
    `).bind(effectiveEnd, effectiveEnd).all<{ label: string; count: number }>(),

    db.prepare(`
      SELECT product_type, COUNT(*) AS cnt, COALESCE(SUM(amount_cents), 0) AS cents
      FROM penpal_support_reports
      WHERE report_date >= ? AND report_date <= ?
      GROUP BY product_type
    `).bind(monthStart, effectiveEnd).all<{ product_type: string; cnt: number; cents: number }>().catch(() => ({
      results: [] as Array<{ product_type: string; cnt: number; cents: number }>,
    })),
  ]);

  const losDays = (losRowsRes.results || []).map(r => Number(r.days)).filter(n => Number.isFinite(n) && n >= 0);
  const waitDays = (waitRowsRes.results || []).map(r => Number(r.wait_days)).filter(n => Number.isFinite(n) && n >= 0);

  const supportByType: Record<string, number | string> = {};
  let totalSupportReports = 0;
  let totalSupportCents = 0;
  let sparseSupportCents = 0;
  let sparseSupportCount = 0;
  for (const s of supportRes.results || []) {
    const cnt = Number(s.cnt || 0);
    const cents = Number(s.cents || 0);
    totalSupportReports += cnt;
    totalSupportCents += cents;
    if (cnt >= 5) {
      supportByType[s.product_type] = cents;
    } else if (cnt > 0) {
      sparseSupportCents += cents;
      sparseSupportCount += cnt;
    }
  }
  if (sparseSupportCount >= 5) {
    supportByType['Other / <5'] = sparseSupportCents;
  } else if (sparseSupportCount > 0) {
    supportByType['Other / <5'] = '<5';
  }
  const supportPayload = {
    totalCents: totalSupportReports >= 5 || totalSupportReports === 0 ? totalSupportCents : '<5',
    reportCount: totalSupportReports > 0 && totalSupportReports < 5 ? '<5' : totalSupportReports,
    byProductCents: supportByType,
  };

  await db.prepare(`
    INSERT INTO monthly_rollups (
      month, bookings_count, departures_count, active_end_of_month, with_penpal_end_of_month,
      home_max_capacity, los_median_days, los_p75_days, post_decision_wait_median_days,
      exit_outcomes_json, by_age_group_json, by_country_json, by_agency_json,
      support_totals_cents_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(month) DO UPDATE SET
      bookings_count = excluded.bookings_count,
      departures_count = excluded.departures_count,
      active_end_of_month = excluded.active_end_of_month,
      with_penpal_end_of_month = excluded.with_penpal_end_of_month,
      home_max_capacity = excluded.home_max_capacity,
      los_median_days = excluded.los_median_days,
      los_p75_days = excluded.los_p75_days,
      post_decision_wait_median_days = excluded.post_decision_wait_median_days,
      exit_outcomes_json = excluded.exit_outcomes_json,
      by_age_group_json = excluded.by_age_group_json,
      by_country_json = excluded.by_country_json,
      by_agency_json = excluded.by_agency_json,
      support_totals_cents_json = excluded.support_totals_cents_json,
      updated_at = CURRENT_TIMESTAMP
  `).bind(
    ym,
    Number(bookingsRes?.c ?? 0),
    Number(departuresRes?.c ?? 0),
    Number(activeEomRes?.c ?? 0),
    Number(penpalEomRes?.c ?? 0),
    homeMaxCapacity,
    computeSafePercentile(losDays, 0.5),
    computeSafePercentile(losDays, 0.75),
    computeSafePercentile(waitDays, 0.5),
    JSON.stringify(collapseSmallCells(exitOutcomesRes.results || [], 10)),
    JSON.stringify(collapseSmallCells(ageGroupRes.results || [], 20)),
    JSON.stringify(collapseSmallCells(countryRes.results || [], 10)),
    JSON.stringify(collapseSmallCells(agencyRes.results || [], 10)),
    JSON.stringify(supportPayload)
  ).run();
}

export async function runRetentionJob(db: D1Database): Promise<RetentionResult> {
  const today = new Date().toISOString().split('T')[0];

  const ACTIVE_TODAY_SQL = `(
    dt.departure_date IS NULL
    OR TRIM(dt.departure_date) = ''
    OR LOWER(TRIM(dt.departure_date)) IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
    OR dt.departure_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
    OR substr(dt.departure_date, 1, 10) > ?
  )`;

  // 1. Compute active-custody summary metrics for today (consistent active scoping + <5 small-cell suppression)
  const [
    activeRes,
    releasedRes,
    penpalRes,
    homeCapRes,
    countryRows,
    agencyRows,
    sexRows,
  ] = await Promise.all([
    db.prepare(`
      SELECT COUNT(DISTINCT dt.detainee_id) AS activeCount
      FROM detentions dt
      WHERE ${ACTIVE_TODAY_SQL}
    `).bind(today).first<{ activeCount: number }>(),

    db.prepare(`
      SELECT COUNT(DISTINCT dt.detainee_id) AS releasedCount
      FROM detentions dt
      WHERE dt.departure_date IS NOT NULL
        AND TRIM(dt.departure_date) != ''
        AND LOWER(TRIM(dt.departure_date)) NOT IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
        AND dt.departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
        AND substr(dt.departure_date, 1, 10) <= ?
    `).bind(today).first<{ releasedCount: number }>(),

    db.prepare(`
      SELECT COUNT(DISTINCT c.detainee_id) AS penpalCount
      FROM correspondence c
      INNER JOIN detentions dt ON dt.detainee_id = c.detainee_id
      WHERE COALESCE(c.is_active, 1) = 1
        AND ${VALID_PENPAL_SQL}
        AND ${ACTIVE_TODAY_SQL}
    `).bind(today).first<{ penpalCount: number }>(),

    db.prepare(`
      SELECT max_capacity
      FROM facilities
      WHERE COALESCE(is_home, 0) = 1
      LIMIT 1
    `).first<{ max_capacity: number | null }>().catch(() => null),

    // Active-custody country breakdown (previously cumulative; now scoped to active custody)
    db.prepare(`
      SELECT COALESCE(NULLIF(TRIM(d.country), ''), 'Unknown') AS label, COUNT(DISTINCT d.id) AS count
      FROM detainees d
      INNER JOIN detentions dt ON dt.detainee_id = d.id
      WHERE ${ACTIVE_TODAY_SQL}
      GROUP BY label
      ORDER BY count DESC
    `).bind(today).all<{ label: string; count: number }>(),

    // Active-custody agency breakdown
    db.prepare(`
      SELECT COALESCE(NULLIF(TRIM(a.name), ''), 'Unknown') AS label, COUNT(DISTINCT dt.detainee_id) AS count
      FROM detentions dt
      LEFT JOIN agencies a ON a.id = dt.delivering_agency
      WHERE ${ACTIVE_TODAY_SQL}
      GROUP BY label
      ORDER BY count DESC
    `).bind(today).all<{ label: string; count: number }>(),

    // Active-custody sex breakdown
    db.prepare(`
      SELECT COALESCE(NULLIF(TRIM(d.sex), ''), 'Unknown') AS label, COUNT(DISTINCT d.id) AS count
      FROM detainees d
      INNER JOIN detentions dt ON dt.detainee_id = d.id
      WHERE ${ACTIVE_TODAY_SQL}
      GROUP BY label
      ORDER BY count DESC
    `).bind(today).all<{ label: string; count: number }>(),
  ]);

  const totalActive = Number(activeRes?.activeCount ?? 0);
  const totalReleased = Number(releasedRes?.releasedCount ?? 0);
  const withPenpal = Number(penpalRes?.penpalCount ?? 0);
  const homeMaxCapacity =
    homeCapRes?.max_capacity != null && Number.isFinite(Number(homeCapRes.max_capacity))
      ? Number(homeCapRes.max_capacity)
      : null;

  const byCountry = collapseSmallCells(countryRows.results || [], 10);
  const byAgency = collapseSmallCells(agencyRows.results || [], 10);
  const bySex = collapseSmallCells(sexRows.results || [], 10);

  // 2. Insert or replace daily snapshot into aggregate_rollups
  await db.prepare(`
    INSERT INTO aggregate_rollups (
      snapshot_date, total_active, total_released, with_penpal, home_max_capacity,
      by_country_json, by_agency_json, by_sex_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(snapshot_date) DO UPDATE SET
      total_active = excluded.total_active,
      total_released = excluded.total_released,
      with_penpal = excluded.with_penpal,
      home_max_capacity = excluded.home_max_capacity,
      by_country_json = excluded.by_country_json,
      by_agency_json = excluded.by_agency_json,
      by_sex_json = excluded.by_sex_json;
  `).bind(
    today,
    totalActive,
    totalReleased,
    withPenpal,
    homeMaxCapacity,
    JSON.stringify(byCountry),
    JSON.stringify(byAgency),
    JSON.stringify(bySex)
  ).run();

  // 2b. Upsert zero-PII monthly rollups for the current month and previous calendar month (before any 3-year purge)
  const currentMonth = today.slice(0, 7);
  const previousMonth = getPreviousYearMonth(currentMonth);
  const monthlyRollupsUpdated: string[] = [];
  for (const ym of [previousMonth, currentMonth]) {
    try {
      await upsertMonthlyRollup(db, ym, today, homeMaxCapacity);
      monthlyRollupsUpdated.push(ym);
    } catch {
      // Gracefully skip if monthly_rollups migration 0030 has not been applied yet
    }
  }

  // 3. Ephemeral TTL Purge (3-Year Retention Window with Full Cascading Deletes)
  const cutoff = new Date();
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 3);
  const d3Years = cutoff.toISOString().split('T')[0];

  // A. Purge detentions where the person left the facility more than 3 years ago
  const delDetentions = await db.prepare(`
    DELETE FROM detentions
    WHERE departure_date IS NOT NULL
      AND TRIM(departure_date) != ''
      AND LOWER(TRIM(departure_date)) NOT IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
      AND departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
      AND substr(departure_date, 1, 10) < ?
  `).bind(d3Years).run();

  const purgedDetentionsCount = delDetentions.meta?.changes ?? 0;

  // A2. Explicitly cascade orphaned charges, legal_proceedings, and habeas notes (defense-in-depth alongside FK ON DELETE CASCADE)
  await db.prepare(`
    DELETE FROM charges
    WHERE detention_id NOT IN (SELECT id FROM detentions)
  `).run();

  await db.prepare(`
    DELETE FROM legal_proceedings
    WHERE detention_id NOT IN (SELECT id FROM detentions)
  `).run();

  await db.prepare(`
    DELETE FROM habeas
    WHERE id NOT IN (SELECT DISTINCT habeus_id FROM legal_proceedings WHERE habeus_id IS NOT NULL)
  `).run();

  // B. Cascade orphaned penpal support/change reports, correspondence notes, correspondence assignments, and detainees with no remaining detentions
  await db.prepare(`
    DELETE FROM penpal_support_reports
    WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
  `).run();

  await db.prepare(`
    DELETE FROM penpal_change_reports
    WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
  `).run();

  const delOrphanNotes = await db.prepare(`
    DELETE FROM correspondence_notes
    WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
  `).run();
  const purgedCorrespondenceNotesCount = delOrphanNotes.meta?.changes ?? 0;

  const delOrphanCorr = await db.prepare(`
    DELETE FROM correspondence
    WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
  `).run();
  const purgedCorrespondenceCount = delOrphanCorr.meta?.changes ?? 0;

  const delOrphanDetainees = await db.prepare(`
    DELETE FROM detainees
    WHERE id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
  `).run();
  const purgedDetaineesCount = delOrphanDetainees.meta?.changes ?? 0;

  // C. Purge dynamic_records older than 3 years
  const delDynamic = await db.prepare(`
    DELETE FROM dynamic_records
    WHERE created_at < datetime('now', '-3 years')
  `).run();
  const purgedDynamicRecordsCount = delDynamic.meta?.changes ?? 0;

  return {
    snapshotDate: today,
    retentionYears: 3,
    cutoffDate: d3Years,
    totalActive,
    totalReleased,
    withPenpal,
    homeMaxCapacity,
    monthlyRollupsUpdated,
    purgedDetentionsCount,
    purgedDetaineesCount,
    purgedCorrespondenceCount,
    purgedCorrespondenceNotesCount,
    purgedDynamicRecordsCount
  };
}
