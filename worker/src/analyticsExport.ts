/**
 * Module 7: Controlled Aggregate & Filtered Cohort Exports (Analyst & Admin Only)
 * - Aggregate Summary Export (CSV / JSON): zero PII, optional `<5` small-cell suppression.
 * - Filtered Cohort Export (CSV / JSON): Pseudonymized (per-export salted SHA-256 `subj_<8hex>`,
 *   free-text notes & habeas text redacted) or Full Internal PII mode.
 * - Strict RFC 4180 CSV serialization with CSV/DDE formula-injection neutralization.
 */

import {
  AnalyticsDrilldownSlice,
  AnalyticsDrilldownSortBy,
  AnalyticsDrilldownSortOrder,
  AnalyticsFilter,
  computeAgeGroup,
  PivotDimension,
  runAnalyticsDrilldown,
  runAnalyticsSummary,
} from './analytics';

export type ExportFormat = 'csv' | 'json';
export type CohortRedactionMode = 'pseudonymized' | 'full';

const FORMULA_INJECTION_RE = /^[\s]*[=+\-@\t\r]/;

/**
 * Neutralizes Excel / LibreOffice CSV formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`)
 * and wraps in RFC 4180 quotes when needed.
 */
export function escapeSafeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  let str = String(val);
  // Preserve pure negative numbers (e.g. -5) only if strictly numeric, otherwise neutralize leading `-`
  const isPureNumeric = /^-?\d+(?:\.\d+)?$/.test(str.trim());
  if (!isPureNumeric && FORMULA_INJECTION_RE.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsv(headers: string[], rows: unknown[][]): string {
  const lines: string[] = [headers.map(escapeSafeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeSafeCsvCell).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

function maskCount(n: number, suppressSmallCells: boolean): number | string {
  if (suppressSmallCells && n > 0 && n < 5) return '<5';
  return n;
}

function isMaskedValue(v: number | string): boolean {
  return typeof v === 'string';
}

/**
 * Applies primary (<5 -> '<5') AND complementary suppression ('suppressed') to a 1D count series
 * so a reader cannot subtract visible values from a known total to recover a single hidden 1–4 cell.
 */
function suppressSeriesCounts(counts: number[], enabled: boolean): Array<number | string> {
  if (!enabled) return counts.map(n => n);
  const out: Array<number | string> = counts.map(n => (n > 0 && n < 5 ? '<5' : n));
  const suppressedIndices: number[] = [];
  for (let i = 0; i < out.length; i++) {
    if (out[i] === '<5') suppressedIndices.push(i);
  }
  if (suppressedIndices.length === 1) {
    let minIdx = -1;
    let minVal = Infinity;
    for (let i = 0; i < counts.length; i++) {
      if (out[i] === '<5' || counts[i] <= 0) continue;
      if (counts[i] <= minVal) {
        minVal = counts[i];
        minIdx = i;
      }
    }
    if (minIdx >= 0) {
      out[minIdx] = 'suppressed';
    }
  }
  return out;
}

/**
 * Applies primary (<5) AND iterative row/column complementary suppression ('suppressed')
 * to a 2D pivot matrix so no row or column has a lone recoverable suppressed cell.
 */
function suppressPivotMatrix(
  rowLabels: string[],
  colLabels: string[],
  cells: Record<string, Record<string, number>>,
  enabled: boolean
): Record<string, Record<string, number | string>> {
  const out: Record<string, Record<string, number | string>> = {};
  for (const r of rowLabels) {
    out[r] = {};
    for (const c of colLabels) {
      const val = cells[r]?.[c] || 0;
      out[r][c] = enabled && val > 0 && val < 5 ? '<5' : val;
    }
  }
  if (!enabled) return out;

  for (let pass = 0; pass < 10; pass++) {
    let changed = false;

    // Row complementary check
    for (const r of rowLabels) {
      let maskedCount = 0;
      let minCol: string | null = null;
      let minVal = Infinity;
      for (const c of colLabels) {
        const v = out[r][c];
        if (isMaskedValue(v)) {
          maskedCount++;
        } else if (typeof v === 'number' && v > 0 && v <= minVal) {
          minVal = v;
          minCol = c;
        }
      }
      if (maskedCount === 1 && minCol !== null) {
        out[r][minCol] = 'suppressed';
        changed = true;
      }
    }

    // Column complementary check
    for (const c of colLabels) {
      let maskedCount = 0;
      let minRow: string | null = null;
      let minVal = Infinity;
      for (const r of rowLabels) {
        const v = out[r][c];
        if (isMaskedValue(v)) {
          maskedCount++;
        } else if (typeof v === 'number' && v > 0 && v <= minVal) {
          minVal = v;
          minRow = r;
        }
      }
      if (maskedCount === 1 && minRow !== null) {
        out[minRow][c] = 'suppressed';
        changed = true;
      }
    }

    if (!changed) break;
  }

  return out;
}

function bytesToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

async function createPerExportPseudonymizer(): Promise<(detaineeId: string) => Promise<string>> {
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const saltHex = bytesToHex(saltBytes.buffer);
  const cache = new Map<string, string>();
  const encoder = new TextEncoder();

  return async (detaineeId: string): Promise<string> => {
    const key = String(detaineeId || 'unknown');
    const cached = cache.get(key);
    if (cached) return cached;
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`${saltHex}:${key}`));
    const hex = bytesToHex(digest).slice(0, 8);
    const pseudo = `subj_${hex}`;
    cache.set(key, pseudo);
    return pseudo;
  };
}

export async function buildAggregateAnalyticsExport(
  db: D1Database,
  params: {
    filter: AnalyticsFilter;
    rowDim: PivotDimension;
    colDim: PivotDimension;
    format: ExportFormat;
    suppressSmallCells: boolean;
  }
): Promise<{
  content: string;
  contentType: string;
  filename: string;
  rowCount: number;
  asOfDate: string;
}> {
  const summary = await runAnalyticsSummary(db, params.filter, params.rowDim, params.colDim);
  const suppress = Boolean(params.suppressSmallCells);
  const dateStamp = summary.asOfDate || new Date().toISOString().split('T')[0];

  // Apply primary (<5) + complementary suppression consistently across both JSON and CSV
  const [maskedActive, maskedDeparted] = suppressSeriesCounts(
    [summary.cohort.activeCount, summary.cohort.departedCount],
    suppress
  );
  const [maskedCharged, maskedUncharged] = suppressSeriesCounts(
    [summary.cohort.chargedCount, summary.cohort.unchargedCount],
    suppress
  );
  const [maskedHabeas] = suppressSeriesCounts(
    [summary.cohort.habeasCount, Math.max(0, summary.cohort.detentionCount - summary.cohort.habeasCount)],
    suppress
  );
  const [maskedPenpal] = suppressSeriesCounts(
    [summary.cohort.penpalCount, Math.max(0, summary.cohort.detentionCount - summary.cohort.penpalCount)],
    suppress
  );

  const maskedPivotCells = suppressPivotMatrix(
    summary.pivot.rowLabels,
    summary.pivot.colLabels,
    summary.pivot.cells,
    suppress
  );
  const maskedRowTotalArr = suppressSeriesCounts(
    summary.pivot.rowLabels.map(r => summary.pivot.rowTotals[r] || 0),
    suppress
  );
  const maskedColTotalArr = suppressSeriesCounts(
    summary.pivot.colLabels.map(c => summary.pivot.colTotals[c] || 0),
    suppress
  );
  const maskedRowTotals: Record<string, number | string> = {};
  summary.pivot.rowLabels.forEach((r, idx) => {
    maskedRowTotals[r] = maskedRowTotalArr[idx];
  });
  const maskedColTotals: Record<string, number | string> = {};
  summary.pivot.colLabels.forEach((c, idx) => {
    maskedColTotals[c] = maskedColTotalArr[idx];
  });

  const maskedLosCounts = suppressSeriesCounts(
    summary.lengthOfStay.buckets.map(b => b.count),
    suppress
  );
  const maskedExitCounts = suppressSeriesCounts(
    summary.facilityFlows.exitOutcomes.map(e => e.count),
    suppress
  );
  const maskedOriginCounts = suppressSeriesCounts(
    summary.facilityFlows.topOrigins.map(o => o.count),
    suppress
  );
  const maskedDestCounts = suppressSeriesCounts(
    summary.facilityFlows.topDestinations.map(d => d.count),
    suppress
  );
  const maskedPairCounts = suppressSeriesCounts(
    summary.facilityFlows.topPairs.map(p => p.count),
    suppress
  );
  const maskedJudgeCounts = suppressSeriesCounts(
    summary.legalAndCharges.judgeOutcomes.map(j => j.count),
    suppress
  );
  const maskedChargeCounts = suppressSeriesCounts(
    summary.legalAndCharges.topCharges.map(c => c.count),
    suppress
  );
  const maskedBottleneckCounts = suppressSeriesCounts(
    summary.legalAndCharges.postDecisionBottleneck.buckets.map(b => b.count),
    suppress
  );

  if (params.format === 'json') {
    const payload = {
      exportedAt: new Date().toISOString(),
      asOfDate: summary.asOfDate,
      piiIncluded: false,
      smallCellSuppression: suppress,
      ...(suppress
        ? {
            suppressionLegend: {
              '<5': 'Primary suppression: cell count is between 1 and 4',
              suppressed: 'Complementary suppression: masked to prevent subtracting visible counts from totals',
            },
          }
        : {}),
      filter: params.filter,
      cohort: {
        detentionCount: maskCount(summary.cohort.detentionCount, suppress),
        detaineeCount: maskCount(summary.cohort.detaineeCount, suppress),
        activeCount: maskedActive,
        departedCount: maskedDeparted,
        chargedCount: maskedCharged,
        unchargedCount: maskedUncharged,
        habeasCount: maskedHabeas,
        penpalCount: maskedPenpal,
      },
      pivot: {
        rowDim: summary.pivot.rowDim,
        colDim: summary.pivot.colDim,
        rowLabels: summary.pivot.rowLabels,
        colLabels: summary.pivot.colLabels,
        cells: maskedPivotCells,
        rowTotals: maskedRowTotals,
        colTotals: maskedColTotals,
        grandTotal: maskCount(summary.pivot.grandTotal, suppress),
      },
      lengthOfStay: {
        ...summary.lengthOfStay,
        buckets: summary.lengthOfStay.buckets.map((b, idx) => ({
          label: b.label,
          count: maskedLosCounts[idx],
          percentage: isMaskedValue(maskedLosCounts[idx]) ? maskedLosCounts[idx] : b.percentage,
        })),
      },
      facilityFlows: {
        exitOutcomes: summary.facilityFlows.exitOutcomes.map((e, idx) => ({
          outcome: e.outcome,
          count: maskedExitCounts[idx],
          percentage: isMaskedValue(maskedExitCounts[idx]) ? maskedExitCounts[idx] : e.percentage,
        })),
        topOrigins: summary.facilityFlows.topOrigins.map((o, idx) => ({
          facility: o.facility,
          count: maskedOriginCounts[idx],
          avgDaysPrior: isMaskedValue(maskedOriginCounts[idx]) ? null : o.avgDaysPrior,
          maxCapacity: o.maxCapacity,
        })),
        topDestinations: summary.facilityFlows.topDestinations.map((d, idx) => ({
          facility: d.facility,
          count: maskedDestCounts[idx],
          maxCapacity: d.maxCapacity,
        })),
        topPairs: summary.facilityFlows.topPairs.map((p, idx) => ({
          from: p.from,
          to: p.to,
          count: maskedPairCounts[idx],
        })),
      },
      legalAndCharges: {
        judgeOutcomes: summary.legalAndCharges.judgeOutcomes.map((j, idx) => ({
          outcome: j.outcome,
          count: maskedJudgeCounts[idx],
          percentage: isMaskedValue(maskedJudgeCounts[idx]) ? maskedJudgeCounts[idx] : j.percentage,
          avgStayDays: isMaskedValue(maskedJudgeCounts[idx]) ? null : j.avgStayDays,
          avgWaitDays: isMaskedValue(maskedJudgeCounts[idx]) ? null : j.avgWaitDays,
        })),
        topCharges: summary.legalAndCharges.topCharges.map((c, idx) => ({
          charge: c.charge,
          count: maskedChargeCounts[idx],
        })),
        postDecisionBottleneck: {
          totalWaiting: maskCount(summary.legalAndCharges.postDecisionBottleneck.totalWaiting, suppress),
          over30DaysCount: maskCount(summary.legalAndCharges.postDecisionBottleneck.over30DaysCount, suppress),
          over60DaysCount: maskCount(summary.legalAndCharges.postDecisionBottleneck.over60DaysCount, suppress),
          over180DaysCount: maskCount(summary.legalAndCharges.postDecisionBottleneck.over180DaysCount, suppress),
          over365DaysCount: maskCount(summary.legalAndCharges.postDecisionBottleneck.over365DaysCount, suppress),
          buckets: summary.legalAndCharges.postDecisionBottleneck.buckets.map((b, idx) => ({
            label: b.label,
            count: maskedBottleneckCounts[idx],
            percentage: isMaskedValue(maskedBottleneckCounts[idx]) ? maskedBottleneckCounts[idx] : b.percentage,
          })),
        },
      },
    };

    return {
      content: JSON.stringify(payload, null, 2),
      contentType: 'application/json; charset=utf-8',
      filename: `aildata_aggregate_${dateStamp}.json`,
      rowCount: summary.cohort.detentionCount,
      asOfDate: summary.asOfDate,
    };
  }

  // Flat multi-section CSV for easy opening in Excel / LibreOffice Calc
  const csvRows: unknown[][] = [];
  const pushRow = (section: string, dim1: string, dim2: string, count: number | string, metric?: string) => {
    csvRows.push([section, dim1, dim2, count, metric ?? '']);
  };

  if (suppress) {
    pushRow('Privacy Notice', 'Small-Cell & Complementary Suppression Enabled', '', '', '<5 = 1-4 records; suppressed = complementary mask preventing subtraction from totals');
  }

  pushRow('Cohort Summary', 'Matching Stays', '', maskCount(summary.cohort.detentionCount, suppress), `As Of ${summary.asOfDate}`);
  pushRow('Cohort Summary', 'Distinct Detainees', '', maskCount(summary.cohort.detaineeCount, suppress));
  pushRow('Cohort Summary', 'In Custody', '', maskedActive);
  pushRow('Cohort Summary', 'Left Facility', '', maskedDeparted);
  pushRow('Cohort Summary', 'Charged', '', maskedCharged, isMaskedValue(maskedCharged) ? String(maskedCharged) : `${summary.legalAndCharges.chargedSplit.chargedPct}%`);
  pushRow('Cohort Summary', 'Uncharged', '', maskedUncharged, isMaskedValue(maskedUncharged) ? String(maskedUncharged) : `${summary.legalAndCharges.chargedSplit.unchargedPct}%`);
  pushRow('Cohort Summary', 'With Habeas Notes', '', maskedHabeas);
  pushRow('Cohort Summary', 'With Active Penpal', '', maskedPenpal);

  const losTotalMasked = maskCount(summary.lengthOfStay.daysInGcj.count, suppress);
  pushRow('Length of Stay', 'Days in GCJ', 'Median / Mean / P90', losTotalMasked, isMaskedValue(losTotalMasked) ? '<5' : `${summary.lengthOfStay.daysInGcj.median}d / ${summary.lengthOfStay.daysInGcj.mean}d / ${summary.lengthOfStay.daysInGcj.p90}d`);
  const waitTotalMasked = maskCount(summary.lengthOfStay.decisionWaitDays.count, suppress);
  pushRow('Length of Stay', 'Decision -> Departure Wait', 'Median / Mean / P90', waitTotalMasked, isMaskedValue(waitTotalMasked) ? '<5' : `${summary.lengthOfStay.decisionWaitDays.median}d / ${summary.lengthOfStay.decisionWaitDays.mean}d / ${summary.lengthOfStay.decisionWaitDays.p90}d`);
  summary.lengthOfStay.buckets.forEach((b, idx) => {
    const cnt = maskedLosCounts[idx];
    pushRow('LOS Bucket', b.label, '', cnt, isMaskedValue(cnt) ? String(cnt) : `${b.percentage}%`);
  });

  for (const r of summary.pivot.rowLabels) {
    for (const c of summary.pivot.colLabels) {
      const rawVal = summary.pivot.cells[r]?.[c] || 0;
      if (rawVal > 0) {
        pushRow(`Pivot (${summary.pivot.rowDim} x ${summary.pivot.colDim})`, r, c, maskedPivotCells[r][c]);
      }
    }
  }

  summary.facilityFlows.exitOutcomes.forEach((eo, idx) => {
    const cnt = maskedExitCounts[idx];
    pushRow('Exit Outcome', eo.outcome, '', cnt, isMaskedValue(cnt) ? String(cnt) : `${eo.percentage}%`);
  });
  summary.facilityFlows.topOrigins.forEach((o, idx) => {
    pushRow('Top Origin Facility', o.facility, '', maskedOriginCounts[idx], o.maxCapacity != null ? `Max Cap: ${o.maxCapacity}` : '');
  });
  summary.facilityFlows.topDestinations.forEach((d, idx) => {
    pushRow('Top Destination Facility', d.facility, '', maskedDestCounts[idx], d.maxCapacity != null ? `Max Cap: ${d.maxCapacity}` : '');
  });
  summary.legalAndCharges.judgeOutcomes.forEach((j, idx) => {
    const cnt = maskedJudgeCounts[idx];
    pushRow('Judge Outcome', j.outcome, '', cnt, !isMaskedValue(cnt) && j.avgStayDays != null ? `Avg Stay: ${j.avgStayDays}d` : '');
  });
  summary.legalAndCharges.postDecisionBottleneck.buckets.forEach((b, idx) => {
    const cnt = maskedBottleneckCounts[idx];
    pushRow('Post-Decision Wait (Active)', b.label, '', cnt, isMaskedValue(cnt) ? String(cnt) : `${b.percentage}%`);
  });
  summary.legalAndCharges.topCharges.forEach((ch, idx) => {
    pushRow('Top Charge', ch.charge, '', maskedChargeCounts[idx]);
  });

  const csv = buildCsv(['Section', 'Dimension 1', 'Dimension 2', 'Count', 'Metric / Notes'], csvRows);
  return {
    content: csv,
    contentType: 'text/csv; charset=utf-8',
    filename: `aildata_aggregate_${dateStamp}.csv`,
    rowCount: csvRows.length,
    asOfDate: summary.asOfDate,
  };
}

export async function buildCohortAnalyticsExport(
  db: D1Database,
  params: {
    filter: AnalyticsFilter;
    slice: AnalyticsDrilldownSlice;
    format: ExportFormat;
    redactionMode: CohortRedactionMode;
    sortBy?: AnalyticsDrilldownSortBy;
    sortOrder?: AnalyticsDrilldownSortOrder;
    isAdmin?: boolean;
  }
): Promise<{
  content: string;
  contentType: string;
  filename: string;
  rowCount: number;
  totalMatching: number;
  truncated: boolean;
  asOfDate: string;
}> {
  const MAX_COHORT_EXPORT_ROWS = 10000;
  const drilldown = await runAnalyticsDrilldown(
    db,
    params.filter,
    params.slice,
    MAX_COHORT_EXPORT_ROWS,
    0,
    params.sortBy || 'book_date_gcj',
    params.sortOrder || 'desc',
    { isAdmin: params.isAdmin, maxLimit: MAX_COHORT_EXPORT_ROWS }
  );

  const dateStamp = drilldown.asOfDate || new Date().toISOString().split('T')[0];
  const isPseudo = params.redactionMode === 'pseudonymized';
  const pseudonymize = isPseudo ? await createPerExportPseudonymizer() : null;

  const projectedRows: Record<string, any>[] = [];
  for (const r of drilldown.results) {
    if (isPseudo && pseudonymize) {
      const subjectId = await pseudonymize(r.id);
      projectedRows.push({
        subject_id: subjectId,
        custody_status: r.is_active ? 'In Custody' : 'Left Facility',
        country: r.country || 'Unknown',
        age_group: computeAgeGroup(r.age),
        sex: r.sex || '',
        race: r.race || '',
        book_date_gcj: r.book_date_gcj || '',
        departure_date: r.departure_date || '',
        days_in_gcj: r.days_in_gcj ?? '',
        days_prior_facility: r.days_prior_facility ?? '',
        came_from: r.came_from || '',
        exit_outcome: r.exit_outcome || '',
        sent_to: r.sent_to || '',
        delivering_agency: r.delivering_agency || '',
        charge_count: r.charge_count ?? 0,
        charges: r.charges_summary || '',
        judge_ordered: r.judge_ordered || '',
        decision_date: r.decision_date || '',
        day_wait: r.day_wait ?? '',
        has_habeas_notes: r.habeas_notes && String(r.habeas_notes).trim() ? 'Yes' : 'No',
        has_active_penpal: r.penpal && String(r.penpal).trim() ? 'Yes' : 'No',
      });
    } else {
      projectedRows.push({
        detainee_id: r.id,
        detention_id: r.detention_id,
        name: r.name || '',
        jacket_number: r.jacket_number || '',
        ice_case_number: r.ice_case_number || '',
        custody_status: r.is_active ? 'In Custody' : 'Left Facility',
        country: r.country || '',
        age: r.age || '',
        sex: r.sex || '',
        race: r.race || '',
        cell: r.cell || '',
        book_date_gcj: r.book_date_gcj || '',
        departure_date: r.departure_date || '',
        days_in_gcj: r.days_in_gcj ?? '',
        days_prior_facility: r.days_prior_facility ?? '',
        came_from: r.came_from || '',
        came_from_note: r.came_from_note || '',
        exit_outcome: r.exit_outcome || '',
        sent_to: r.sent_to || '',
        sent_to_note: r.sent_to_note || '',
        delivering_agency: r.delivering_agency || '',
        charges: r.charges_summary || '',
        judge_ordered: r.judge_ordered || '',
        decision_date: r.decision_date || '',
        day_wait: r.day_wait ?? '',
        habeas_notes: r.habeas_notes || '',
        penpal: r.penpal || '',
      });
    }
  }

  const modeTag = isPseudo ? 'pseudonymized' : 'full';
  const truncated = drilldown.total > projectedRows.length;

  if (params.format === 'json') {
    return {
      content: JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          asOfDate: drilldown.asOfDate,
          redactionMode: params.redactionMode,
          piiIncluded: !isPseudo,
          totalMatching: drilldown.total,
          exportedCount: projectedRows.length,
          truncated,
          rows: projectedRows,
        },
        null,
        2
      ),
      contentType: 'application/json; charset=utf-8',
      filename: `aildata_cohort_${modeTag}_${dateStamp}.json`,
      rowCount: projectedRows.length,
      totalMatching: drilldown.total,
      truncated,
      asOfDate: drilldown.asOfDate,
    };
  }

  const headers = isPseudo
    ? [
        'Subject ID',
        'Custody Status',
        'Country',
        'Age Group',
        'Sex',
        'Race',
        'Book Date (GCJ)',
        'Departure Date',
        'Days in GCJ',
        'Days Prior Facility',
        'Came From',
        'Exit Outcome',
        'Sent To',
        'Delivering Agency',
        'Charge Count',
        'Charges',
        'Judge Ordered',
        'Decision Date',
        'Day Wait',
        'Has Habeas Notes',
        'Has Active Penpal',
      ]
    : [
        'Detainee ID',
        'Detention ID',
        'Name',
        'Jacket #',
        'ICE Case #',
        'Custody Status',
        'Country',
        'Age',
        'Sex',
        'Race',
        'Cell',
        'Book Date (GCJ)',
        'Departure Date',
        'Days in GCJ',
        'Days Prior Facility',
        'Came From',
        'Came From Note',
        'Exit Outcome',
        'Sent To',
        'Sent To Note',
        'Delivering Agency',
        'Charges',
        'Judge Ordered',
        'Decision Date',
        'Day Wait',
        'Habeas Notes',
        'Penpal',
      ];

  const fieldKeys = projectedRows.length > 0 ? Object.keys(projectedRows[0]) : [];
  const csvMatrix = projectedRows.map(row => fieldKeys.map(k => row[k]));
  const csv = buildCsv(headers, csvMatrix);

  return {
    content: csv,
    contentType: 'text/csv; charset=utf-8',
    filename: `aildata_cohort_${modeTag}_${dateStamp}.csv`,
    rowCount: projectedRows.length,
    totalMatching: drilldown.total,
    truncated,
    asOfDate: drilldown.asOfDate,
  };
}
