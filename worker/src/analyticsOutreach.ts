/**
 * Module 6: Outreach, Penpal Groups, Check-In Freshness & Support Spending Analytics
 * Strictly restricted to `analyst` and `admin` roles at the Worker API gateway.
 */

import {
  AnalyticsFilter,
  buildCohortQuery,
  CohortRow,
  computeDaysBetweenIso,
  computePercentiles,
  isValidIso,
  PercentileStats,
  resolveAsOf,
} from './analytics';

export interface OutreachFreshnessBucket {
  key: '0-14d' | '15-30d' | '31-60d' | '60d+';
  label: string;
  count: number;
  percentage: number;
}

export interface OutreachGroupCoverageRow {
  groupId: number | 'ungrouped';
  name: string;
  color: string;
  volunteerCount: number;
  activeMatches: number;
  avgMatchesPerVolunteer: number | null;
  supportCents: number;
}

export interface MonthlySupportPoint {
  monthKey: string; // YYYY-MM
  label: string;    // e.g. "Dec '26"
  totalCents: number;
  commissaryCents: number;
  icSolutionsCents: number;
  goldpassCents: number;
  otherCents: number;
  reportCount: number;
}

export interface AnalyticsOutreachResult {
  asOfDate: string;
  matchSpeed: PercentileStats;
  unmatchedDepartures: {
    departedTotal: number;
    unmatchedCount: number;
    unmatchedPct: number;
  };
  activeFreshness: {
    activeMatchedCount: number;
    staleOver30Count: number;
    staleOver60Count: number;
    buckets: OutreachFreshnessBucket[];
  };
  groupCoverage: OutreachGroupCoverageRow[];
  supportTrends: {
    totalCents: number;
    reportCount: number;
    distinctDetaineesSupported: number;
    avgCentsPerSupportedDetainee: number;
    byProduct: { productType: string; totalCents: number; reportCount: number; percentage: number }[];
    monthly: MonthlySupportPoint[];
  };
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatMonthLabel(monthKey: string): string {
  const [yStr, mStr] = monthKey.split('-');
  const m = Number(mStr);
  const shortYear = yStr ? yStr.slice(-2) : '';
  return `${SHORT_MONTHS[(m || 1) - 1] || monthKey} '${shortYear}`;
}

function buildLast12MonthKeys(asOfIso: string): string[] {
  const [yStr, mStr] = asOfIso.split('-');
  const y = Number(yStr) || new Date().getUTCFullYear();
  const m = Number(mStr) || 1;
  const keys: string[] = [];
  for (let offset = 11; offset >= 0; offset--) {
    const dt = new Date(Date.UTC(y, m - 1 - offset, 1));
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    keys.push(`${yy}-${mm}`);
  }
  return keys;
}

export async function runAnalyticsOutreach(
  db: D1Database,
  filter: AnalyticsFilter = {},
  options: { isAdmin?: boolean } = {}
): Promise<AnalyticsOutreachResult> {
  const asOf = resolveAsOf(filter.asOfDate);

  // Use lightweight cohort query (same WHERE filters as Modules 1-4, skipping unused charges/legal/habeas subqueries).
  const { sql: cohortSql, params: cohortParams } = buildCohortQuery(filter, asOf, { lightweight: true });
  const hiddenClause = options.isAdmin ? '' : 'WHERE COALESCE(is_hidden, 0) = 0';

  const [
    cohortRes,
    corrSummaryRes,
    activeCorrRes,
    notesRes,
    groupsRes,
    membersRes,
    supportRes,
  ] = await Promise.all([
    db.prepare(cohortSql).bind(...cohortParams).all<CohortRow>(),
    db
      .prepare(
        `SELECT
           detainee_id,
           MIN(CASE
             WHEN penpal IS NOT NULL AND TRIM(penpal) != ''
              AND LOWER(TRIM(penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0')
              AND assigned_at IS NOT NULL AND TRIM(assigned_at) != ''
             THEN assigned_at
           END) AS first_assigned_at,
           SUM(CASE
             WHEN penpal IS NOT NULL AND TRIM(penpal) != ''
              AND LOWER(TRIM(penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0')
             THEN 1 ELSE 0
           END) AS match_rows,
           MAX(CASE
             WHEN (COALESCE(is_active, 1) = 0 OR (ended_at IS NOT NULL AND TRIM(ended_at) != ''))
              AND penpal IS NOT NULL AND TRIM(penpal) != ''
              AND LOWER(TRIM(penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0')
             THEN 1 ELSE 0
           END) AS has_former_penpal
         FROM correspondence
         GROUP BY detainee_id`
      )
      .all<{
        detainee_id: string;
        first_assigned_at: string | null;
        match_rows: number;
        has_former_penpal: number;
      }>(),
    db
      .prepare(
        `SELECT detainee_id, penpal, penpal_user_id
         FROM correspondence
         WHERE COALESCE(is_active, 1) = 1
           AND penpal IS NOT NULL AND TRIM(penpal) != ''
           AND LOWER(TRIM(penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0')`
      )
      .all<{ detainee_id: string; penpal: string; penpal_user_id: string | null }>(),
    db
      .prepare(`SELECT detainee_id, MAX(created_at) AS latest_note FROM correspondence_notes ${hiddenClause} GROUP BY detainee_id`)
      .all<{ detainee_id: string; latest_note: string | null }>(),
    db
      .prepare(`SELECT id, name, color FROM penpal_groups ORDER BY LOWER(name) ASC`)
      .all<{ id: number; name: string; color: string }>(),
    db
      .prepare(
        `SELECT pgm.group_id, pgm.user_id, u.role
         FROM penpal_group_members pgm
         INNER JOIN user u ON u.id = pgm.user_id
         WHERE COALESCE(u.status, 'active') = 'active'`
      )
      .all<{ group_id: number; user_id: string; role: string }>(),
    db
      .prepare(
        `SELECT detainee_id, product_type, amount_cents, report_date, submitted_by_user_id
         FROM penpal_support_reports`
      )
      .all<{
        detainee_id: string;
        product_type: string;
        amount_cents: number;
        report_date: string;
        submitted_by_user_id: string | null;
      }>(),
  ]);

  const rows = cohortRes.results || [];
  const cohortDetaineeIds = new Set<string>(rows.map(r => r.detainee_id));

  // Build correspondence lookup maps
  const firstAssignedByDetainee = new Map<string, string>();
  const everMatchedDetainees = new Set<string>();
  const formerPenpalDetainees = new Set<string>();
  for (const cr of corrSummaryRes.results || []) {
    if (Number(cr.match_rows || 0) > 0) {
      everMatchedDetainees.add(cr.detainee_id);
    }
    if (Number(cr.has_former_penpal || 0) === 1) {
      formerPenpalDetainees.add(cr.detainee_id);
    }
    if (cr.first_assigned_at && isValidIso(String(cr.first_assigned_at).substring(0, 10))) {
      firstAssignedByDetainee.set(cr.detainee_id, String(cr.first_assigned_at).substring(0, 10));
    }
  }

  const latestNoteByDetainee = new Map<string, string>();
  for (const nr of notesRes.results || []) {
    if (nr.latest_note && isValidIso(String(nr.latest_note).substring(0, 10))) {
      latestNoteByDetainee.set(nr.detainee_id, String(nr.latest_note).substring(0, 10));
    }
  }

  // 1. Match Speed (once per matched detainee, measured against the stay active at assigned_at) & Unmatched Departures
  const bestMatchBookDateByDetainee = new Map<string, string>();
  let departedTotal = 0;
  let unmatchedCount = 0;

  // 2. Matched Check-In Freshness
  const activeMatchedDetainees = new Set<string>();
  const freshnessCounts: Record<'0-14d' | '15-30d' | '31-60d' | '60d+', number> = {
    '0-14d': 0,
    '15-30d': 0,
    '31-60d': 0,
    '60d+': 0,
  };

  for (const row of rows) {
    if (!row.is_active) {
      departedTotal++;
      if (!everMatchedDetainees.has(row.detainee_id)) {
        unmatchedCount++;
      }
    }

    if (
      !formerPenpalDetainees.has(row.detainee_id) &&
      row.book_date_gcj &&
      isValidIso(row.book_date_gcj.substring(0, 10))
    ) {
      const assignedIso = firstAssignedByDetainee.get(row.detainee_id);
      if (assignedIso) {
        const bookIso = row.book_date_gcj.substring(0, 10);
        const rawDep = row.departure_date ? String(row.departure_date).trim().substring(0, 10) : '';
        const depIso = !row.is_active && isValidIso(rawDep) ? rawDep : null;
        // Require match date to fall on/after booking and on/before departure (excludes post-departure backfills)
        if (bookIso <= assignedIso && (!depIso || assignedIso <= depIso)) {
          const prevBook = bestMatchBookDateByDetainee.get(row.detainee_id);
          if (!prevBook || bookIso > prevBook) {
            bestMatchBookDateByDetainee.set(row.detainee_id, bookIso);
          }
        }
      }
    }

    if (row.penpal && row.penpal.trim() && !activeMatchedDetainees.has(row.detainee_id)) {
      activeMatchedDetainees.add(row.detainee_id);
      const lastIso = latestNoteByDetainee.get(row.detainee_id);
      if (!lastIso) {
        freshnessCounts['60d+']++;
      } else {
        const daysSince = computeDaysBetweenIso(lastIso, asOf);
        if (daysSince === null || daysSince <= 14) freshnessCounts['0-14d']++;
        else if (daysSince <= 30) freshnessCounts['15-30d']++;
        else if (daysSince <= 60) freshnessCounts['31-60d']++;
        else freshnessCounts['60d+']++;
      }
    }
  }

  const matchSpeedDays: number[] = [];
  for (const [detaineeId, bookIso] of bestMatchBookDateByDetainee.entries()) {
    const assignedIso = firstAssignedByDetainee.get(detaineeId);
    if (!assignedIso) continue;
    const diff = computeDaysBetweenIso(bookIso, assignedIso);
    if (diff !== null && diff >= 0 && diff <= 3650) {
      matchSpeedDays.push(diff);
    }
  }

  const activeMatchedCount = activeMatchedDetainees.size;
  const freshnessBuckets: OutreachFreshnessBucket[] = [
    {
      key: '0-14d',
      label: 'Recent (≤ 14d)',
      count: freshnessCounts['0-14d'],
      percentage: activeMatchedCount > 0 ? Number(((freshnessCounts['0-14d'] / activeMatchedCount) * 100).toFixed(1)) : 0,
    },
    {
      key: '15-30d',
      label: 'Warm (15–30d)',
      count: freshnessCounts['15-30d'],
      percentage: activeMatchedCount > 0 ? Number(((freshnessCounts['15-30d'] / activeMatchedCount) * 100).toFixed(1)) : 0,
    },
    {
      key: '31-60d',
      label: 'Needs Check-In (31–60d)',
      count: freshnessCounts['31-60d'],
      percentage: activeMatchedCount > 0 ? Number(((freshnessCounts['31-60d'] / activeMatchedCount) * 100).toFixed(1)) : 0,
    },
    {
      key: '60d+',
      label: 'Stale (> 60d / Never)',
      count: freshnessCounts['60d+'],
      percentage: activeMatchedCount > 0 ? Number(((freshnessCounts['60d+'] / activeMatchedCount) * 100).toFixed(1)) : 0,
    },
  ];

  // 3. Penpal Group Coverage & Caseload Balance
  const userGroupsMap = new Map<string, number[]>();
  const groupVolunteersMap = new Map<number, Set<string>>();
  for (const m of membersRes.results || []) {
    const gid = Number(m.group_id);
    const list = userGroupsMap.get(m.user_id) || [];
    list.push(gid);
    userGroupsMap.set(m.user_id, list);
    let volSet = groupVolunteersMap.get(gid);
    if (!volSet) {
      volSet = new Set<string>();
      groupVolunteersMap.set(gid, volSet);
    }
    volSet.add(m.user_id);
  }

  const groupMatchesMap = new Map<number, Set<string>>();
  const ungroupedMatches = new Set<string>();
  const activeDetaineeGroups = new Map<string, number[]>();

  for (const ac of activeCorrRes.results || []) {
    if (!activeMatchedDetainees.has(ac.detainee_id)) continue;
    const gids = ac.penpal_user_id ? userGroupsMap.get(ac.penpal_user_id) || [] : [];
    if (gids.length === 0) {
      ungroupedMatches.add(ac.detainee_id);
    } else {
      activeDetaineeGroups.set(ac.detainee_id, gids);
      for (const gid of gids) {
        let s = groupMatchesMap.get(gid);
        if (!s) {
          s = new Set<string>();
          groupMatchesMap.set(gid, s);
        }
        s.add(ac.detainee_id);
      }
    }
  }

  // 4. Support / Commissary Spending Trends (scoped to cohort detainees)
  const monthKeys = buildLast12MonthKeys(asOf);
  const monthSet = new Set(monthKeys);
  const monthlyMap = new Map<string, MonthlySupportPoint>();
  for (const mk of monthKeys) {
    monthlyMap.set(mk, {
      monthKey: mk,
      label: formatMonthLabel(mk),
      totalCents: 0,
      commissaryCents: 0,
      icSolutionsCents: 0,
      goldpassCents: 0,
      otherCents: 0,
      reportCount: 0,
    });
  }

  const productTotals = new Map<string, { totalCents: number; reportCount: number }>([
    ['Commissary', { totalCents: 0, reportCount: 0 }],
    ['IC Solutions', { totalCents: 0, reportCount: 0 }],
    ['Goldpass', { totalCents: 0, reportCount: 0 }],
    ['Other', { totalCents: 0, reportCount: 0 }],
  ]);

  let totalSupportCents = 0;
  let totalSupportReports = 0;
  const supportedDetainees = new Set<string>();
  const groupSupportCents = new Map<number, number>();
  let ungroupedSupportCents = 0;

  for (const sr of supportRes.results || []) {
    if (!cohortDetaineeIds.has(sr.detainee_id)) continue;
    const cents = Math.max(0, Number(sr.amount_cents || 0));
    totalSupportCents += cents;
    totalSupportReports++;
    supportedDetainees.add(sr.detainee_id);

    const pKey = productTotals.has(sr.product_type) ? sr.product_type : 'Other';
    const pEntry = productTotals.get(pKey)!;
    pEntry.totalCents += cents;
    pEntry.reportCount++;

    const mk = sr.report_date && sr.report_date.length >= 7 ? sr.report_date.substring(0, 7) : '';
    if (monthSet.has(mk)) {
      const mp = monthlyMap.get(mk)!;
      mp.totalCents += cents;
      mp.reportCount++;
      if (pKey === 'Commissary') mp.commissaryCents += cents;
      else if (pKey === 'IC Solutions') mp.icSolutionsCents += cents;
      else if (pKey === 'Goldpass') mp.goldpassCents += cents;
      else mp.otherCents += cents;
    }

    // Attribute support dollars to submitter's penpal group (or detainee's active group), else ungrouped
    const submitterGroups = sr.submitted_by_user_id ? userGroupsMap.get(sr.submitted_by_user_id) || [] : [];
    const targetGroups = submitterGroups.length > 0 ? submitterGroups : activeDetaineeGroups.get(sr.detainee_id) || [];
    if (targetGroups.length > 0) {
      // Attribute to primary group to avoid double-counting dollars across multi-group coordinators
      const primaryGid = targetGroups[0];
      groupSupportCents.set(primaryGid, (groupSupportCents.get(primaryGid) || 0) + cents);
    } else {
      ungroupedSupportCents += cents;
    }
  }

  const groupCoverage: OutreachGroupCoverageRow[] = (groupsRes.results || []).map(g => {
    const gid = Number(g.id);
    const volCount = groupVolunteersMap.get(gid)?.size || 0;
    const matchCount = groupMatchesMap.get(gid)?.size || 0;
    return {
      groupId: gid,
      name: g.name,
      color: g.color || 'blue',
      volunteerCount: volCount,
      activeMatches: matchCount,
      avgMatchesPerVolunteer: volCount > 0 ? Number((matchCount / volCount).toFixed(1)) : null,
      supportCents: groupSupportCents.get(gid) || 0,
    };
  });

  if (ungroupedMatches.size > 0 || ungroupedSupportCents > 0) {
    groupCoverage.push({
      groupId: 'ungrouped',
      name: 'Ungrouped / Unlinked',
      color: 'slate',
      volunteerCount: 0,
      activeMatches: ungroupedMatches.size,
      avgMatchesPerVolunteer: null,
      supportCents: ungroupedSupportCents,
    });
  }

  const byProduct = Array.from(productTotals.entries()).map(([productType, stat]) => ({
    productType,
    totalCents: stat.totalCents,
    reportCount: stat.reportCount,
    percentage: totalSupportCents > 0 ? Number(((stat.totalCents / totalSupportCents) * 100).toFixed(1)) : 0,
  }));

  return {
    asOfDate: asOf,
    matchSpeed: computePercentiles(matchSpeedDays),
    unmatchedDepartures: {
      departedTotal,
      unmatchedCount,
      unmatchedPct: departedTotal > 0 ? Number(((unmatchedCount / departedTotal) * 100).toFixed(1)) : 0,
    },
    activeFreshness: {
      activeMatchedCount,
      staleOver30Count: freshnessCounts['31-60d'] + freshnessCounts['60d+'],
      staleOver60Count: freshnessCounts['60d+'],
      buckets: freshnessBuckets,
    },
    groupCoverage,
    supportTrends: {
      totalCents: totalSupportCents,
      reportCount: totalSupportReports,
      distinctDetaineesSupported: supportedDetainees.size,
      avgCentsPerSupportedDetainee:
        supportedDetainees.size > 0 ? Math.round(totalSupportCents / supportedDetainees.size) : 0,
      byProduct,
      monthly: monthKeys.map(k => monthlyMap.get(k)!),
    },
  };
}
