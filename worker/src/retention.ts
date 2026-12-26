export interface RetentionResult {
  snapshotDate: string;
  retentionYears: number;
  cutoffDate: string;
  totalActive: number;
  totalReleased: number;
  withPenpal: number;
  purgedDetentionsCount: number;
  purgedDetaineesCount: number;
  purgedCorrespondenceCount: number;
  purgedCorrespondenceNotesCount: number;
  purgedDynamicRecordsCount: number;
}

export async function runRetentionJob(db: D1Database): Promise<RetentionResult> {
  const today = new Date().toISOString().split('T')[0];

  // 1. Compute summary metrics for today
  // Active detentions (departure_date is NULL, empty, non-date custody marker, or > today)
  const activeRes = await db.prepare(`
    SELECT COUNT(DISTINCT detainee_id) as activeCount
    FROM detentions
    WHERE departure_date IS NULL 
       OR TRIM(departure_date) = '' 
       OR LOWER(TRIM(departure_date)) IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
       OR departure_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
       OR substr(departure_date, 1, 10) > ?
  `).bind(today).first<{ activeCount: number }>();
  const totalActive = activeRes?.activeCount ?? 0;

  // Released detentions
  const releasedRes = await db.prepare(`
    SELECT COUNT(DISTINCT detainee_id) as releasedCount
    FROM detentions
    WHERE departure_date IS NOT NULL 
      AND TRIM(departure_date) != '' 
      AND LOWER(TRIM(departure_date)) NOT IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
      AND departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
      AND substr(departure_date, 1, 10) <= ?
  `).bind(today).first<{ releasedCount: number }>();
  const totalReleased = releasedRes?.releasedCount ?? 0;

  // Detainees currently in custody with a penpal
  const penpalRes = await db.prepare(`
    SELECT COUNT(DISTINCT c.detainee_id) as penpalCount
    FROM correspondence c
    INNER JOIN detentions d ON d.detainee_id = c.detainee_id
    WHERE COALESCE(c.is_active, 1) = 1
      AND c.penpal IS NOT NULL
      AND TRIM(c.penpal) != ''
      AND LOWER(TRIM(c.penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0')
      AND (
        d.departure_date IS NULL
        OR TRIM(d.departure_date) = ''
        OR LOWER(TRIM(d.departure_date)) IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
        OR d.departure_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
        OR substr(d.departure_date, 1, 10) > ?
      )
  `).bind(today).first<{ penpalCount: number }>();
  const withPenpal = penpalRes?.penpalCount ?? 0;

  // Country breakdown
  const countryRows = await db.prepare(`
    SELECT COALESCE(NULLIF(TRIM(country), ''), 'Unknown') as country, COUNT(*) as count
    FROM detainees
    GROUP BY country
    ORDER BY count DESC
    LIMIT 10
  `).all<{ country: string; count: number }>();
  const byCountry: Record<string, number> = {};
  for (const r of countryRows.results || []) {
    byCountry[r.country] = r.count;
  }

  // Agency breakdown
  const agencyRows = await db.prepare(`
    SELECT COALESCE(NULLIF(TRIM(a.name), ''), 'Unknown') as agency, COUNT(*) as count
    FROM detentions dt
    LEFT JOIN agencies a ON a.id = dt.delivering_agency
    GROUP BY agency
    ORDER BY count DESC
    LIMIT 10
  `).all<{ agency: string; count: number }>();
  const byAgency: Record<string, number> = {};
  for (const r of agencyRows.results || []) {
    byAgency[r.agency] = r.count;
  }

  // Sex breakdown
  const sexRows = await db.prepare(`
    SELECT COALESCE(NULLIF(TRIM(sex), ''), 'Unknown') as sex, COUNT(*) as count
    FROM detainees
    GROUP BY sex
    ORDER BY count DESC
  `).all<{ sex: string; count: number }>();
  const bySex: Record<string, number> = {};
  for (const r of sexRows.results || []) {
    bySex[r.sex] = r.count;
  }

  // 2. Insert or replace snapshot into aggregate_rollups
  await db.prepare(`
    INSERT INTO aggregate_rollups (
      snapshot_date, total_active, total_released, with_penpal,
      by_country_json, by_agency_json, by_sex_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(snapshot_date) DO UPDATE SET
      total_active = excluded.total_active,
      total_released = excluded.total_released,
      with_penpal = excluded.with_penpal,
      by_country_json = excluded.by_country_json,
      by_agency_json = excluded.by_agency_json,
      by_sex_json = excluded.by_sex_json;
  `).bind(
    today,
    totalActive,
    totalReleased,
    withPenpal,
    JSON.stringify(byCountry),
    JSON.stringify(byAgency),
    JSON.stringify(bySex)
  ).run();

  // 3. Ephemeral TTL Purge (3-Year Retention Window with Full Cascading Deletes)
  // Calendar date threshold: 3 years ago (UTC)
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
    purgedDetentionsCount,
    purgedDetaineesCount,
    purgedCorrespondenceCount,
    purgedCorrespondenceNotesCount,
    purgedDynamicRecordsCount
  };
}
