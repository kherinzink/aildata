import React from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import {
  AnalyticsDrilldownSlice,
  AnalyticsOutreachResult,
} from '../services/dataService';
import { getGroupColorStyle } from '../theme/groupColors';
import { useTheme } from '../theme/ThemeContext';

interface AnalyticsOutreachSectionProps {
  outreach: AnalyticsOutreachResult | null;
  loading: boolean;
  custodyStatus?: 'current' | 'departed' | 'all';
  onOpenDrilldown: (title: string, slice: AnalyticsDrilldownSlice) => void;
}

function formatCents(cents: number): string {
  return `$${(Number(cents || 0) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function AnalyticsOutreachSection({
  outreach,
  loading,
  custodyStatus = 'current',
  onOpenDrilldown,
}: AnalyticsOutreachSectionProps) {
  const { theme, isDark } = useTheme();

  const maxMonthlyCents = Math.max(
    ...(outreach?.supportTrends.monthly.map(m => m.totalCents) || [0]),
    1
  );

  const productColors: Record<string, string> = {
    Commissary: theme.chartPalette[0],
    'IC Solutions': '#0d9488',
    Goldpass: '#d97706',
    Other: '#7c3aed',
  };

  return (
    <View
      style={[
        styles.sectionCard,
        { backgroundColor: theme.surface, borderColor: theme.border },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={{ flex: 1, minWidth: 220 }}>
          <Text style={[styles.sectionTitle, { color: theme.textPrimary }]}>
            6. Outreach, Penpal Groups & Support Analytics
          </Text>
          <Text style={[styles.sectionSub, { color: theme.textMuted }]}>
            Match response speed, check-in freshness for Matched detainees, Penpal Group caseload balance, and monthly commissary/support spending trends across the filtered cohort.
          </Text>
        </View>
        {loading && <ActivityIndicator size="small" color={theme.primaryText} />}
      </View>

      {!outreach && loading ? (
        <View style={styles.emptyBox}>
          <ActivityIndicator size="small" color={theme.primaryText} />
        </View>
      ) : !outreach ? (
        <Text style={[styles.emptyText, { color: theme.textMuted }]}>
          Outreach analytics unavailable for the current filters.
        </Text>
      ) : (
        <>
          {/* Top KPI Strip: Match Speed, Unmatched Departures, Stale Check-Ins, Total Support */}
          <View style={styles.kpiRow}>
            <View style={[styles.kpiBox, { backgroundColor: theme.surfaceSubtle, borderColor: theme.borderMuted }]}>
              <Text style={[styles.kpiLabel, { color: theme.textMuted }]}>Median Time to Match Penpal</Text>
              <Text style={[styles.kpiVal, { color: theme.primaryText }]}>
                {outreach.matchSpeed.count > 0 ? `${outreach.matchSpeed.median}d` : '—'}
              </Text>
              <Text style={[styles.kpiMeta, { color: theme.textMuted }]}>
                {outreach.matchSpeed.count > 0
                  ? `P75 ${outreach.matchSpeed.p75}d • P90 ${outreach.matchSpeed.p90}d (${outreach.matchSpeed.count.toLocaleString()} matches, excl. former penpal)`
                  : 'No first-time dated matches in cohort'}
              </Text>
            </View>

            <TouchableOpacity
              style={[styles.kpiBox, { backgroundColor: theme.surfaceSubtle, borderColor: theme.borderMuted }]}
              disabled={outreach.unmatchedDepartures.unmatchedCount === 0}
              onPress={() =>
                onOpenDrilldown('Departed Without Ever Having a Penpal', { unmatchedDeparture: true })
              }
            >
              <Text style={[styles.kpiLabel, { color: theme.textMuted }]}>Unmatched Departures</Text>
              <Text style={[styles.kpiVal, { color: theme.warningText }]}>
                {outreach.unmatchedDepartures.departedTotal > 0
                  ? `${outreach.unmatchedDepartures.unmatchedPct}%`
                  : '—'}
              </Text>
              <Text style={[styles.kpiMeta, { color: theme.textMuted }]}>
                {custodyStatus === 'current'
                  ? 'Applies to Left Facility / All Stays'
                  : `${outreach.unmatchedDepartures.unmatchedCount.toLocaleString()} of ${outreach.unmatchedDepartures.departedTotal.toLocaleString()} departed stays`}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.kpiBox, { backgroundColor: theme.surfaceSubtle, borderColor: theme.borderMuted }]}
              disabled={outreach.activeFreshness.staleOver60Count === 0}
              onPress={() =>
                onOpenDrilldown('Matched — Stale (> 60d / Never Checked In)', {
                  outreachFreshness: '60d+',
                })
              }
            >
              <Text style={[styles.kpiLabel, { color: theme.textMuted }]}>Matched Stale &gt; 60d</Text>
              <Text
                style={[
                  styles.kpiVal,
                  {
                    color:
                      outreach.activeFreshness.staleOver60Count > 0
                        ? theme.dangerText
                        : theme.successText,
                  },
                ]}
              >
                {outreach.activeFreshness.staleOver60Count.toLocaleString()}
              </Text>
              <Text style={[styles.kpiMeta, { color: theme.textMuted }]}>
                {outreach.activeFreshness.staleOver30Count.toLocaleString()} over 30d •{' '}
                {outreach.activeFreshness.activeMatchedCount.toLocaleString()} matched
              </Text>
            </TouchableOpacity>

            <View style={[styles.kpiBox, { backgroundColor: theme.surfaceSubtle, borderColor: theme.borderMuted }]}>
              <Text style={[styles.kpiLabel, { color: theme.textMuted }]}>Cohort Support Logged</Text>
              <Text style={[styles.kpiVal, { color: theme.successText }]}>
                {formatCents(outreach.supportTrends.totalCents)}
              </Text>
              <Text style={[styles.kpiMeta, { color: theme.textMuted }]}>
                {outreach.supportTrends.reportCount.toLocaleString()} report(s) • Avg{' '}
                {formatCents(outreach.supportTrends.avgCentsPerSupportedDetainee)}/person
              </Text>
            </View>
          </View>

          {/* 2-Col Grid: Active Check-In Freshness + Penpal Group Coverage */}
          <View style={styles.twoColGrid}>
            {/* Check-In Freshness */}
            <View style={[styles.subCard, { backgroundColor: theme.surfaceSubtle, borderColor: theme.borderMuted }]}>
              <Text style={[styles.subCardTitle, { color: theme.textPrimary }]}>
                💬 Matched Check-In Freshness
              </Text>
              <Text style={[styles.subCardHint, { color: theme.textMuted }]}>
                Days since latest visible correspondence check-in note for Matched detainees in the current cohort (click a bar to drill down).
              </Text>
              {outreach.activeFreshness.activeMatchedCount === 0 ? (
                <Text style={[styles.emptyText, { color: theme.textMuted }]}>
                  No Matched detainees in the current cohort.
                </Text>
              ) : (
                <View style={{ gap: 10, marginTop: 6 }}>
                  {outreach.activeFreshness.buckets.map(b => {
                    const barColor =
                      b.key === '0-14d'
                        ? '#16a34a'
                        : b.key === '15-30d'
                          ? theme.chartPalette[0]
                          : b.key === '31-60d'
                            ? '#d97706'
                            : '#dc2626';
                    return (
                      <TouchableOpacity
                        key={b.key}
                        disabled={b.count === 0}
                        onPress={() =>
                          onOpenDrilldown(`Matched — ${b.label}`, { outreachFreshness: b.key })
                        }
                        style={{ gap: 4 }}
                      >
                        <View style={styles.barHeader}>
                          <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>{b.label}</Text>
                          <Text style={[styles.rowMeta, { color: theme.textMuted }]}>
                            {b.count.toLocaleString()} ({b.percentage}%)
                          </Text>
                        </View>
                        <View style={[styles.barTrack, { backgroundColor: theme.borderMuted }]}>
                          <View
                            style={{
                              width: `${Math.max(b.percentage, b.count > 0 ? 2 : 0)}%` as any,
                              height: 8,
                              borderRadius: 4,
                              backgroundColor: barColor,
                            }}
                          />
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}
            </View>

            {/* Penpal Group Coverage */}
            <View style={[styles.subCard, { backgroundColor: theme.surfaceSubtle, borderColor: theme.borderMuted }]}>
              <Text style={[styles.subCardTitle, { color: theme.textPrimary }]}>
                🎨 Penpal Group Coverage & Caseload Balance
              </Text>
              <Text style={[styles.subCardHint, { color: theme.textMuted }]}>
                Matched detainees in cohort, group members, and cohort support totals per group (click to drill down).
              </Text>
              {outreach.groupCoverage.length === 0 ? (
                <Text style={[styles.emptyText, { color: theme.textMuted }]}>
                  No penpal groups or Matched detainees found in the current cohort.
                </Text>
              ) : (
                <View style={{ gap: 6, marginTop: 6 }}>
                  {outreach.groupCoverage.map(g => {
                    const isUngrouped = g.groupId === 'ungrouped';
                    const palette = isUngrouped ? null : getGroupColorStyle(g.color, isDark);
                    return (
                      <TouchableOpacity
                        key={String(g.groupId)}
                        disabled={g.activeMatches === 0}
                        onPress={() =>
                          onOpenDrilldown(`Penpal Group: ${g.name}`, { penpalGroupId: g.groupId })
                        }
                        style={[
                          styles.groupRow,
                          {
                            backgroundColor: theme.surface,
                            borderColor: palette ? palette.border : theme.borderMuted,
                          },
                        ]}
                      >
                        <View style={{ flex: 1, paddingRight: 8 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <View
                              style={{
                                width: 10,
                                height: 10,
                                borderRadius: 5,
                                backgroundColor: palette ? palette.solid : theme.textMuted,
                              }}
                            />
                            <Text style={[styles.rowTitle, { color: theme.textPrimary }]} numberOfLines={1}>
                              {g.name}
                            </Text>
                          </View>
                          <Text style={[styles.rowMeta, { color: theme.textMuted, marginTop: 2 }]}>
                            {isUngrouped
                              ? 'Unlinked or not in a group'
                              : `${g.volunteerCount} member(s)${g.avgMatchesPerVolunteer != null ? ` • ${g.avgMatchesPerVolunteer} avg/member` : ''}`}
                            {g.supportCents > 0 ? ` • ${formatCents(g.supportCents)} support` : ''}
                          </Text>
                        </View>
                        <View
                          style={[
                            styles.badgePill,
                            {
                              backgroundColor: palette ? palette.bg : theme.surfaceSubtle,
                              borderColor: palette ? palette.border : theme.borderMuted,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.badgeText,
                              { color: palette ? palette.text : theme.textPrimary },
                            ]}
                          >
                            {g.activeMatches.toLocaleString()}
                          </Text>
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}
            </View>
          </View>

          {/* Monthly Support Spending Trend (Last 12 Months) */}
          <View
            style={[
              styles.subCard,
              { backgroundColor: theme.surfaceSubtle, borderColor: theme.borderMuted, marginTop: 14 },
            ]}
          >
            <View style={styles.headerRow}>
              <Text style={[styles.subCardTitle, { color: theme.textPrimary }]}>
                💳 Monthly Support / Commissary Spending Trend (Last 12 Months)
              </Text>
              <View style={styles.legendRow}>
                {outreach.supportTrends.byProduct.map(p => (
                  <View key={p.productType} style={styles.legendItem}>
                    <View
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 4,
                        backgroundColor: productColors[p.productType] || theme.primary,
                      }}
                    />
                    <Text style={[styles.rowMeta, { color: theme.textSecondary }]}>
                      {p.productType}: {formatCents(p.totalCents)}
                    </Text>
                  </View>
                ))}
              </View>
            </View>

            {outreach.supportTrends.totalCents === 0 ? (
              <Text style={[styles.emptyText, { color: theme.textMuted }]}>
                No support or commissary reports logged for detainees in the current cohort.
              </Text>
            ) : (
              <View style={{ gap: 6, marginTop: 8 }}>
                {[...outreach.supportTrends.monthly].reverse().map(m => {
                  const pct = (m.totalCents / maxMonthlyCents) * 100;
                  return (
                    <View key={m.monthKey} style={styles.monthRow}>
                      <Text style={[styles.monthLabel, { color: theme.textSecondary }]}>{m.label}</Text>
                      <View style={[styles.stackedTrack, { backgroundColor: theme.surface }]}>
                        {m.totalCents > 0 && (
                          <View
                            style={{
                              flexDirection: 'row',
                              width: `${Math.max(pct, 3)}%` as any,
                              height: 12,
                              borderRadius: 4,
                              overflow: 'hidden',
                            }}
                          >
                            {m.commissaryCents > 0 && (
                              <View style={{ flex: m.commissaryCents, backgroundColor: productColors['Commissary'] }} />
                            )}
                            {m.icSolutionsCents > 0 && (
                              <View style={{ flex: m.icSolutionsCents, backgroundColor: productColors['IC Solutions'] }} />
                            )}
                            {m.goldpassCents > 0 && (
                              <View style={{ flex: m.goldpassCents, backgroundColor: productColors['Goldpass'] }} />
                            )}
                            {m.otherCents > 0 && (
                              <View style={{ flex: m.otherCents, backgroundColor: productColors['Other'] }} />
                            )}
                          </View>
                        )}
                      </View>
                      <Text style={[styles.monthAmount, { color: theme.textPrimary }]}>
                        {m.totalCents > 0 ? formatCents(m.totalCents) : '—'}
                      </Text>
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  sectionCard: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 16,
    marginBottom: 16,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  sectionSub: {
    fontSize: 12,
    marginTop: 2,
  },
  kpiRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 14,
  },
  kpiBox: {
    flex: 1,
    minWidth: 170,
    borderRadius: 10,
    borderWidth: 1,
    padding: 12,
  },
  kpiLabel: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  kpiVal: {
    fontSize: 22,
    fontWeight: '800',
    marginTop: 4,
  },
  kpiMeta: {
    fontSize: 11,
    marginTop: 3,
  },
  twoColGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
  },
  subCard: {
    flex: 1,
    minWidth: 280,
    borderRadius: 10,
    borderWidth: 1,
    padding: 12,
  },
  subCardTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  subCardHint: {
    fontSize: 11,
    marginTop: 2,
    marginBottom: 6,
  },
  barHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  barTrack: {
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
  },
  rowTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  rowMeta: {
    fontSize: 11,
  },
  groupRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  badgePill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  legendRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  monthRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  monthLabel: {
    width: 60,
    fontSize: 11,
    fontWeight: '600',
  },
  stackedTrack: {
    flex: 1,
    height: 12,
    borderRadius: 4,
    overflow: 'hidden',
  },
  monthAmount: {
    width: 82,
    textAlign: 'right',
    fontSize: 11,
    fontWeight: '700',
  },
  emptyBox: {
    padding: 24,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 12,
    fontStyle: 'italic',
    paddingVertical: 8,
  },
});
