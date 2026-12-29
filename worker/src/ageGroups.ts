/**
 * Shared Age Group Bucket Definitions & SQL Builders
 *
 * Non-overlapping 4-year inclusive ranges starting at age 18 up through 78–81,
 * plus Under 18, 82+, and Unknown.
 *
 * Used consistently across:
 *  - GET /api/stats (Dashboard "Stats by Age Group")
 *  - POST /api/analytics/{summary,drilldown,timeseries,compare,outreach}
 *  - POST /api/analytics/export/cohort (pseudonymized age_group bucketing)
 */

export interface AgeGroupRange {
  label: string;
  min: number;
  max: number;
}

export const AGE_GROUP_RANGES: readonly AgeGroupRange[] = Array.from({ length: 16 }, (_, idx) => {
  const min = 18 + idx * 4;
  const max = min + 3;
  return { label: `${min}–${max}`, min, max };
});

export const ORDERED_AGE_GROUPS: readonly string[] = [
  'Under 18',
  ...AGE_GROUP_RANGES.map(r => r.label),
  '82+',
  'Unknown',
];

export const VALID_AGE_GROUPS = new Set<string>(ORDERED_AGE_GROUPS);

const RANGE_BY_LABEL = new Map<string, AgeGroupRange>(
  AGE_GROUP_RANGES.map(r => [r.label, r])
);

/**
 * Classifies a raw age string into its canonical age-group label.
 */
export function computeAgeGroup(ageRaw: string | null | undefined): string {
  if (!ageRaw) return 'Unknown';
  const s = String(ageRaw).trim();
  if (!s) return 'Unknown';
  const n = Number.parseInt(s, 10);
  if (Number.isNaN(n) || !Number.isFinite(n) || n <= 0) return 'Unknown';
  if (n < 18) return 'Under 18';
  if (n >= 82) return '82+';
  const idx = Math.floor((n - 18) / 4);
  return AGE_GROUP_RANGES[idx]?.label ?? '82+';
}

/**
 * Builds a SQLite CASE expression classifying an age column into canonical age groups.
 * Only call with hardcoded SQL column identifiers (e.g. 'age' or 'd.age').
 */
export function buildAgeGroupCaseSql(ageColExpr: 'age' | 'd.age'): string {
  const rangeClauses = AGE_GROUP_RANGES.map(
    r => `WHEN CAST(${ageColExpr} AS INT) BETWEEN ${r.min} AND ${r.max} THEN '${r.label}'`
  ).join('\n              ');

  return `CASE
              WHEN ${ageColExpr} IS NULL OR TRIM(${ageColExpr}) = '' OR CAST(${ageColExpr} AS INT) <= 0 THEN 'Unknown'
              WHEN CAST(${ageColExpr} AS INT) < 18 THEN 'Under 18'
              ${rangeClauses}
              WHEN CAST(${ageColExpr} AS INT) >= 82 THEN '82+'
              ELSE 'Unknown'
            END`;
}

/**
 * Builds a SQLite ORDER BY CASE expression keeping age groups in sequential order.
 */
export function buildAgeGroupOrderSql(aliasExpr: 'age_group'): string {
  const clauses = ORDERED_AGE_GROUPS.map(
    (label, idx) => `WHEN '${label}' THEN ${idx + 1}`
  ).join('\n              ');
  return `CASE ${aliasExpr}
              ${clauses}
              ELSE ${ORDERED_AGE_GROUPS.length + 1}
            END`;
}

/**
 * Builds an allowlisted SQLite WHERE predicate for filtering by a single age group.
 * Returns null if the supplied label is not in VALID_AGE_GROUPS.
 */
export function buildAgeGroupFilterSql(
  ageGroup: string | undefined,
  ageColExpr: 'd.age'
): string | null {
  if (!ageGroup || !VALID_AGE_GROUPS.has(ageGroup)) return null;
  if (ageGroup === 'Under 18') {
    return `CAST(${ageColExpr} AS INT) > 0 AND CAST(${ageColExpr} AS INT) < 18`;
  }
  if (ageGroup === '82+') {
    return `CAST(${ageColExpr} AS INT) >= 82`;
  }
  if (ageGroup === 'Unknown') {
    return `(${ageColExpr} IS NULL OR TRIM(${ageColExpr}) = '' OR CAST(${ageColExpr} AS INT) <= 0)`;
  }
  const range = RANGE_BY_LABEL.get(ageGroup);
  if (!range) return null;
  return `CAST(${ageColExpr} AS INT) BETWEEN ${range.min} AND ${range.max}`;
}
