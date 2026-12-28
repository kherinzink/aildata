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

  if (params.format === 'json') {
    const maskedPivotCells: Record<string, Record<string, number | string>> = {};
    for (const r of summary.pivot.rowLabels) {
      maskedPivotCells[r] = {};
      for (const c of summary.pivot.colLabels) {
        maskedPivotCells[r][c] = maskCount(summary.pivot.cells[r]?.[c] || 0, suppress);
      }
    }
    const maskedRowTotals: Record<string, number | string> = {};
    for (const r of summary.pivot.rowLabels) {
      maskedRowTotals[r] = maskCount(summary.pivot.rowTotals[r] || 0, suppress);
    }
    const maskedColTotals: Record<string, number | string> = {};
    for (const c of summary.pivot.colLabels) {
      maskedColTotals[c] = maskCount(summary.pivot.colTotals[c] || 0, suppress);
    }

    const payload = {
      exportedAt: new Date().toISOString(),
      asOfDate: summary.asOfDate,
      piiIncluded: false,
      smallCellSuppression: suppress,
      filter: params.filter,
      cohort: {
        detentionCount: maskCount(summary.cohort.detentionCount, suppress),
        detaineeCount: maskCount(summary.cohort.detaineeCount, suppress),
        activeCount: maskCount(summary.cohort.activeCount, suppress),
        departedCount: maskCount(summary.cohort.departedCount, suppress),
        chargedCount: maskCount(summary.cohort.chargedCount, suppress),
        unchargedCount: maskCount(summary.cohort.unchargedCount, suppress),
        habeasCount: maskCount(summary.cohort.habeasCount, suppress),
        penpalCount: maskCount(summary.cohort.penpalCount, suppress),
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
        buckets: summary.lengthOfStay.buckets.map(b => ({
          label: b.label,
          count: maskCount(b.count, suppress),
          percentage: suppress && b.count > 0 && b.count < 5 ? '<5' : b.percentage,
        })),
      },
      facilityFlows: {
        exitOutcomes: summary.facilityFlows.exitOutcomes.map(e => ({
          outcome: e.outcome,
          count: maskCount(e.count, suppress),
          percentage: suppress && e.count > 0 && e.count < 5 ? '<5' : e.percentage,
        })),
        topOrigins: summary.facilityFlows.topOrigins.map(o => ({
          facility: o.facility,
          count: maskCount(o.count, suppress),
          avgDaysPrior: o.avgDaysPrior,
          maxCapacity: o.maxCapacity,
        })),
        topDestinations: summary.facilityFlows.topDestinations.map(d => ({
          facility: d.facility,
          count: maskCount(d.count, suppress),
          maxCapacity: d.maxCapacity,
        })),
        topPairs: summary.facilityFlows.topPairs.map(p => ({
          from: p.from,
          to: p.to,
          count: maskCount(p.count, suppress),
        })),
      },
      legalAndCharges: {
        judgeOutcomes: summary.legalAndCharges.judgeOutcomes.map(j => ({
          outcome: j.outcome,
          count: maskCount(j.count, suppress),
          percentage: suppress && j.count > 0 && j.count < 5 ? '<5' : j.percentage,
          avgStayDays: j.avgStayDays,
          avgWaitDays: j.avgWaitDays,
        })),
        topCharges: summary.legalAndCharges.topCharges.map(c => ({
          charge: c.charge,
          count: maskCount(c.count, suppress),
        })),
        postDecisionBottleneck: {
          totalWaiting: maskCount(summary.legalAndCharges.postDecisionBottleneck.totalWaiting, suppress),
          over30DaysCount: maskCount(summary.legalAndCharges.postDecisionBottleneck.over30DaysCount, suppress),
          over60DaysCount: maskCount(summary.legalAndCharges.postDecisionBottleneck.over60DaysCount, suppress),
          buckets: summary.legalAndCharges.postDecisionBottleneck.buckets.map(b => ({
            label: b.label,
            count: maskCount(b.count, suppress),
            percentage: suppress && b.count > 0 && b.count < 5 ? '<5' : b.percentage,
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

  pushRow('Cohort Summary', 'Matching Stays', '', maskCount(summary.cohort.detentionCount, suppress), `As Of ${summary.asOfDate}`);
  pushRow('Cohort Summary', 'Distinct Detainees', '', maskCount(summary.cohort.detaineeCount, suppress));
  pushRow('Cohort Summary', 'In Custody', '', maskCount(summary.cohort.activeCount, suppress));
  pushRow('Cohort Summary', 'Left Facility', '', maskCount(summary.cohort.departedCount, suppress));
  pushRow('Cohort Summary', 'Charged', '', maskCount(summary.cohort.chargedCount, suppress), `${summary.legalAndCharges.chargedSplit.chargedPct}%`);
  pushRow('Cohort Summary', 'Uncharged', '', maskCount(summary.cohort.unchargedCount, suppress), `${summary.legalAndCharges.chargedSplit.unchargedPct}%`);
  pushRow('Cohort Summary', 'With Habeas Notes', '', maskCount(summary.cohort.habeasCount, suppress));
  pushRow('Cohort Summary', 'With Active Penpal', '', maskCount(summary.cohort.penpalCount, suppress));

  pushRow('Length of Stay', 'Days in GCJ', 'Median / Mean / P90', maskCount(summary.lengthOfStay.daysInGcj.count, suppress), `${summary.lengthOfStay.daysInGcj.median}d / ${summary.lengthOfStay.daysInGcj.mean}d / ${summary.lengthOfStay.daysInGcj.p90}d`);
  pushRow('Length of Stay', 'Decision -> Departure Wait', 'Median / Mean / P90', maskCount(summary.lengthOfStay.decisionWaitDays.count, suppress), `${summary.lengthOfStay.decisionWaitDays.median}d / ${summary.lengthOfStay.decisionWaitDays.mean}d / ${summary.lengthOfStay.decisionWaitDays.p90}d`);
  for (const b of summary.lengthOfStay.buckets) {
    pushRow('LOS Bucket', b.label, '', maskCount(b.count, suppress), suppress && b.count > 0 && b.count < 5 ? '<5' : `${b.percentage}%`);
  }

  for (const r of summary.pivot.rowLabels) {
    for (const c of summary.pivot.colLabels) {
      const val = summary.pivot.cells[r]?.[c] || 0;
      if (val > 0) {
        pushRow(`Pivot (${summary.pivot.rowDim} x ${summary.pivot.colDim})`, r, c, maskCount(val, suppress));
      }
    }
  }

  for (const eo of summary.facilityFlows.exitOutcomes) {
    pushRow('Exit Outcome', eo.outcome, '', maskCount(eo.count, suppress), suppress && eo.count > 0 && eo.count < 5 ? '<5' : `${eo.percentage}%`);
  }
  for (const o of summary.facilityFlows.topOrigins) {
    pushRow('Top Origin Facility', o.facility, '', maskCount(o.count, suppress), o.maxCapacity != null ? `Max Cap: ${o.maxCapacity}` : '');
  }
  for (const d of summary.facilityFlows.topDestinations) {
    pushRow('Top Destination Facility', d.facility, '', maskCount(d.count, suppress), d.maxCapacity != null ? `Max Cap: ${d.maxCapacity}` : '');
  }
  for (const j of summary.legalAndCharges.judgeOutcomes) {
    pushRow('Judge Outcome', j.outcome, '', maskCount(j.count, suppress), j.avgStayDays != null ? `Avg Stay: ${j.avgStayDays}d` : '');
  }
  for (const b of summary.legalAndCharges.postDecisionBottleneck.buckets) {
    pushRow('Post-Decision Wait (Active)', b.label, '', maskCount(b.count, suppress), suppress && b.count > 0 && b.count < 5 ? '<5' : `${b.percentage}%`);
  }
  for (const ch of summary.legalAndCharges.topCharges) {
    pushRow('Top Charge', ch.charge, '', maskCount(ch.count, suppress));
  }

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
