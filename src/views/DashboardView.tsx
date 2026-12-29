import React, { useMemo, useState, useEffect } from 'react';
import { StyleSheet, Text, View, ScrollView, TouchableOpacity, TextInput, ActivityIndicator } from 'react-native';
import { DynamicRecord, getDashboardStats, DashboardStats } from '../services/dataService';
import { BarChart, LineChart, DonutChart, HorizontalBarGauge } from '../components/Charts';
import { WorldHeatMap } from '../components/WorldHeatMap';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';

interface DashboardViewProps {
  records?: DynamicRecord[];
  refreshKey?: number;
  storageMode: string;
  tables: string[];
  currentUser?: { email?: string | null; role?: string | null } | null;
  onDataChanged: () => void;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatMonthShort(ym: string): string {
  const match = String(ym || '').trim().match(/^(\d{4})-(\d{2})$/);
  if (!match) return ym;
  const idx = parseInt(match[2], 10) - 1;
  return SHORT_MONTHS[idx] || ym;
}

type CustodyScope = 'all' | 'current';

function ScopeToggle({
  value,
  onChange
}: {
  value: CustodyScope;
  onChange: (next: CustodyScope) => void;
}) {
  const styles = useThemedStyles(baseStyles);
  return (
    <View style={styles.toggleGroup}>
      <TouchableOpacity
        style={[styles.toggleButton, value === 'current' && styles.toggleButtonActive]}
        onPress={() => onChange('current')}
      >
        <Text style={[styles.toggleButtonText, value === 'current' && styles.toggleButtonTextActive]}>
          Current (In Custody)
        </Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={[styles.toggleButton, value === 'all' && styles.toggleButtonActive]}
        onPress={() => onChange('all')}
      >
        <Text style={[styles.toggleButtonText, value === 'all' && styles.toggleButtonTextActive]}>
          All
        </Text>
      </TouchableOpacity>
    </View>
  );
}

const EMPTY_RECORDS: DynamicRecord[] = [];

export function DashboardView({ records = EMPTY_RECORDS, refreshKey = 0, storageMode, tables, currentUser, onDataChanged }: DashboardViewProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const isAdmin = (currentUser?.role || '').toLowerCase() === 'admin';

  // Server Stats State
  const [serverStats, setServerStats] = useState<DashboardStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);

  // Per-card Scope Toggles (default to 'current' — Current (In Custody))
  const [ageScope, setAgeScope] = useState<CustodyScope>('current');
  const [originScope, setOriginScope] = useState<CustodyScope>('current');
  const [heatMapScope, setHeatMapScope] = useState<CustodyScope>('current');
  const [topAgenciesScope, setTopAgenciesScope] = useState<CustodyScope>('current');
  const [sexScope, setSexScope] = useState<CustodyScope>('current');

  // Fetch Server-side /api/stats
  const loadStats = async () => {
    try {
      setStatsLoading(true);
      const data = await getDashboardStats();
      setServerStats(data);
    } catch {
      // Fallback gracefully to client-side record calculations if offline or unauthenticated
    } finally {
      setStatsLoading(false);
    }
  };

  useEffect(() => {
    loadStats();
  }, [refreshKey, records]);

  // Fallback Client Calculations if Server Stats are unavailable
  const fallbackAnalytics = useMemo(() => {
    const countries: { [key: string]: number } = {};
    const agencies: { [key: string]: number } = {};
    const sexes: { [key: string]: number } = {};
    
    let currentCount = 0;
    let releasedCount = 0;
    let currentWithPenpalCount = 0;
    const cutoffDate = new Date();

    records.forEach(r => {
      try {
        const data = JSON.parse(r.dataJson);
        
        const country = data['Country'] || data['COO'] || 'Unknown';
        if (country && String(country).trim()) {
          countries[String(country).trim()] = (countries[String(country).trim()] || 0) + 1;
        }

        const agency = data['Delivering Agency'] || 'Unknown';
        if (agency && String(agency).trim()) {
          agencies[String(agency).trim()] = (agencies[String(agency).trim()] || 0) + 1;
        }

        const sex = data['Sex'] || 'Unknown';
        if (sex && String(sex).trim()) {
          sexes[String(sex).trim()] = (sexes[String(sex).trim()] || 0) + 1;
        }

        // Check book date against cutoffDate in offline fallback so future bookings aren't counted
        let bookDateStr = '';
        for (const [k, v] of Object.entries(data)) {
          const lKey = k.replace(/\s+/g, ' ').trim().toLowerCase();
          if ((lKey.includes('book date') || lKey === 'book_date' || lKey === 'book_date_gcj') && v !== null && v !== undefined && String(v).trim() !== '') {
            bookDateStr = String(v);
            break;
          }
        }
        if (bookDateStr) {
          const bookDate = new Date(bookDateStr);
          if (!isNaN(bookDate.getTime()) && bookDate > cutoffDate) {
            return;
          }
        }

        let depDateStr = '';
        for (const [k, v] of Object.entries(data)) {
          const lKey = k.replace(/\s+/g, ' ').trim().toLowerCase();
          if ((lKey.includes('depart') || lKey.includes('release date') || lKey.includes('dep date')) && v !== null && v !== undefined && String(v).trim() !== '') {
            depDateStr = String(v);
            break;
          }
        }

        let isCurrent = false;
        const lowerDep = depDateStr.trim().toLowerCase();
        if (!lowerDep || ['present', 'today', 'ongoing', 'in custody', 'active', 'current', 'n/a', 'none', '-'].includes(lowerDep)) {
          isCurrent = true;
          currentCount++;
        } else {
          const depDate = new Date(depDateStr);
          if (isNaN(depDate.getTime())) {
            isCurrent = true;
            currentCount++;
          } else if (depDate <= cutoffDate) {
            releasedCount++;
          } else {
            isCurrent = true;
            currentCount++;
          }
        }

        let hasPenpal = false;
        for (const [k, v] of Object.entries(data)) {
          const lKey = k.toLowerCase();
          if (lKey.includes('penpal') && !lKey.includes('fmr') && !lKey.includes('former') && v !== null && v !== undefined) {
            const val = String(v).trim().toLowerCase();
            if (val !== '' && !['none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0'].includes(val)) {
              hasPenpal = true;
              break;
            }
          }
        }

        if (isCurrent && hasPenpal) {
          currentWithPenpalCount++;
        }
      } catch {
        currentCount++;
      }
    });

    const topCountries = Object.entries(countries).sort((a, b) => b[1] - a[1]).slice(0, 5) as [string, number][];
    const topAgencies = Object.entries(agencies).sort((a, b) => b[1] - a[1]).slice(0, 5) as [string, number][];
    const sexDistribution = Object.entries(sexes).sort((a, b) => b[1] - a[1]) as [string, number][];
    const penpalPercentage = currentCount > 0 ? ((currentWithPenpalCount / currentCount) * 100).toFixed(1) : '0.0';

    return { topCountries, topAgencies, sexDistribution, currentCount, releasedCount, penpalPercentage };
  }, [records]);

  // Unified Analytics Values (Server-calculated, client fallback only if offline)
  const activeCount = serverStats ? serverStats.currentCount : fallbackAnalytics.currentCount;
  const releasedCount = serverStats ? serverStats.releasedCount : fallbackAnalytics.releasedCount;
  const homeFacility = serverStats?.homeFacility ?? null;
  const homeMaxCapacity =
    homeFacility?.maxCapacity != null && homeFacility.maxCapacity > 0
      ? homeFacility.maxCapacity
      : null;
  const capacityUtilizationPct =
    homeMaxCapacity !== null ? Number(((activeCount / homeMaxCapacity) * 100).toFixed(1)) : null;
  const isOverCapacity = homeMaxCapacity !== null && activeCount > homeMaxCapacity;
  const isNearCapacity = !isOverCapacity && capacityUtilizationPct !== null && capacityUtilizationPct >= 90;
  const overCapacityBy = isOverCapacity && homeMaxCapacity !== null ? activeCount - homeMaxCapacity : 0;
  const penpalPercent = serverStats 
    ? (serverStats.currentCount > 0 ? ((serverStats.withPenpalCount / serverStats.currentCount) * 100).toFixed(1) : '0.0')
    : fallbackAnalytics.penpalPercentage;
  const topAgencies = serverStats
    ? (topAgenciesScope === 'current' ? (serverStats.topAgenciesCurrent ?? []) : serverStats.topAgencies)
    : fallbackAnalytics.topAgencies;
  const sexDistribution = serverStats
    ? (sexScope === 'current' ? (serverStats.sexDistributionCurrent ?? []) : serverStats.sexDistribution)
    : fallbackAnalytics.sexDistribution;

  // Chart data: Removals in last 6 months (by month)
  const removalsChartData = useMemo(() => {
    if (serverStats?.removalsByMonth && serverStats.removalsByMonth.length > 0) {
      return serverStats.removalsByMonth.map(r => ({
        label: formatMonthShort(r.month),
        value: r.count
      }));
    }
    return [];
  }, [serverStats]);

  // Chart data: Average new bookings per day per month (Intake velocity)
  const intakeVelocityChartData = useMemo(() => {
    if (serverStats?.intakeVelocity && serverStats.intakeVelocity.length > 0) {
      return serverStats.intakeVelocity.map(r => ({
        label: formatMonthShort(r.month),
        value: r.avgPerDay
      }));
    }
    return [];
  }, [serverStats]);

  // Chart data: Age group distribution
  const ageDistributionData = useMemo(() => {
    const source = ageScope === 'current' ? serverStats?.ageDistributionCurrent : serverStats?.ageDistribution;
    if (source && source.length > 0) {
      return source.map(r => ({
        label: r.group,
        count: r.count,
        percentage: r.percentage
      }));
    }
    return [];
  }, [serverStats, ageScope]);

  // Chart data: Origin (Country of Origin) Donut Chart
  const originChartData = useMemo(() => {
    const source = originScope === 'current' ? serverStats?.originDistributionCurrent : serverStats?.originDistribution;
    if (source && source.length > 0) {
      const colors = theme.chartPalette;
      return source.map((r, i) => ({
        label: r.country,
        value: r.count,
        percentage: r.percentage,
        color: colors[i % colors.length]
      }));
    }
    return [];
  }, [serverStats, originScope, theme.chartPalette]);

  // Chart data: World Heat Map
  const worldHeatMapData = useMemo(() => {
    const source = heatMapScope === 'current'
      ? serverStats?.originMapCurrent
      : (serverStats?.originMapAll || serverStats?.originDistribution);

    if (source && source.length > 0) {
      return source.map(r => ({
        country: r.country,
        count: r.count,
        percentage: r.percentage
      }));
    }
    return [];
  }, [serverStats, heatMapScope]);

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <View style={styles.titleRow}>
        <Text style={styles.title}>System Overview & Custody Analytics</Text>
        {statsLoading && <ActivityIndicator size="small" color={theme.primaryText} />}
      </View>

      {/* Top Metric Cards */}
      <View style={styles.grid}>
        <View
          style={[
            styles.card,
            isOverCapacity && {
              borderColor: theme.dangerBorder,
              borderLeftColor: theme.dangerSolid,
              borderLeftWidth: 4,
              backgroundColor: theme.dangerBg,
            },
            isNearCapacity && {
              borderColor: theme.warningBorder,
              borderLeftColor: theme.warningText,
              borderLeftWidth: 4,
            },
          ]}
        >
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <Text style={styles.cardTitle}>
              {isOverCapacity ? '🚨 Current In Custody' : '🟢 Current In Custody'}
            </Text>
            {isOverCapacity && (
              <View style={[styles.kpiPill, { backgroundColor: theme.dangerBgStrong, borderColor: theme.dangerBorder }]}>
                <Text style={[styles.kpiPillText, { color: theme.dangerText }]}>
                  OVER CAPACITY (+{overCapacityBy.toLocaleString()})
                </Text>
              </View>
            )}
            {isNearCapacity && (
              <View style={[styles.kpiPill, { backgroundColor: theme.warningBg, borderColor: theme.warningBorder }]}>
                <Text style={[styles.kpiPillText, { color: theme.warningText }]}>
                  NEAR CAPACITY
                </Text>
              </View>
            )}
          </View>
          {homeFacility?.name && (
            <Text style={{ fontSize: 11, fontWeight: '600', color: theme.textMuted, marginTop: 2 }}>
              🏠 {homeFacility.name}
            </Text>
          )}
          <Text
            style={[
              styles.cardValue,
              {
                color: isOverCapacity
                  ? theme.dangerText
                  : isNearCapacity
                    ? theme.warningText
                    : theme.successText,
              },
            ]}
          >
            {activeCount.toLocaleString()}
            {homeMaxCapacity !== null && (
              <Text style={{ fontSize: 15, fontWeight: '600', color: theme.textMuted }}>
                {' '}/ {homeMaxCapacity.toLocaleString()}
              </Text>
            )}
          </Text>
          {homeMaxCapacity !== null && capacityUtilizationPct !== null && (
            <View style={{ marginTop: 6 }}>
              <View
                style={{
                  height: 6,
                  borderRadius: 999,
                  backgroundColor: theme.surfaceSubtle,
                  overflow: 'hidden',
                  borderWidth: 1,
                  borderColor: theme.border,
                }}
              >
                <View
                  style={{
                    height: '100%',
                    width: `${Math.min(100, Math.max(0, capacityUtilizationPct))}%`,
                    backgroundColor: isOverCapacity
                      ? theme.dangerSolid
                      : isNearCapacity
                        ? theme.warningText
                        : theme.successText,
                  }}
                />
              </View>
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: '700',
                  marginTop: 4,
                  color: isOverCapacity
                    ? theme.dangerText
                    : isNearCapacity
                      ? theme.warningText
                      : theme.textMuted,
                }}
              >
                {capacityUtilizationPct}% of capacity
                {isOverCapacity ? ` (${overCapacityBy.toLocaleString()} over)` : ''}
              </Text>
            </View>
          )}
        </View>
        <View style={styles.card}>
          <Text style={styles.cardTitle}>🔴 Released / Transferred</Text>
          <Text style={[styles.cardValue, { color: theme.dangerText }]}>{releasedCount.toLocaleString()}</Text>
        </View>
        <View style={styles.card}>
          <Text style={styles.cardTitle}>✉️ Current with Penpals</Text>
          <Text style={[styles.cardValue, { color: theme.primaryText }]}>{penpalPercent}%</Text>
        </View>
        <View style={[styles.card, { borderLeftColor: theme.dangerSolid, borderLeftWidth: 4 }]}>
          <Text style={styles.cardTitle}>🚪 Removed (Last 6 Mo)</Text>
          <Text style={[styles.cardValue, { color: theme.dangerText }]}>
            {serverStats?.removedLast6Months !== undefined ? serverStats.removedLast6Months.toLocaleString() : '-'}
          </Text>
        </View>
        <View style={[styles.card, { borderLeftColor: theme.isDark ? theme.headerBorder : theme.primaryMid, borderLeftWidth: 4 }]}>
          <Text style={styles.cardTitle}>⚡ New / Day (Intake)</Text>
          <Text style={[styles.cardValue, { color: theme.primaryText }]}>
            {serverStats?.intakeVelocity && serverStats.intakeVelocity.length > 0
              ? `${serverStats.intakeVelocity[serverStats.intakeVelocity.length - 1].avgPerDay}/d`
              : '0.0/d'}
          </Text>
        </View>
      </View>

      {/* Visual Analytics & Trends (Charts) */}
      <View style={styles.sectionHeaderRow}>
        <Text style={styles.mainSectionTitle}>📊 Analytics & Demographic Charts</Text>
      </View>

      {/* Charts Row 1: Removals & Intake Velocity Trends */}
      <View style={styles.rowGrid}>
        {/* Metric 1: Removals in Last 6 Months (Bar Chart) */}
        <View style={styles.halfSection}>
          <View style={styles.chartTitleRow}>
            <Text style={styles.sectionTitle}>🚪 Removed in Last 6 Months</Text>
            <View style={[styles.kpiPill, { backgroundColor: theme.dangerBgStrong, borderColor: theme.dangerBorder }]}>
              <Text style={[styles.kpiPillText, { color: theme.dangerText }]}>
                {serverStats?.removedLast6Months ?? 0} Left Facility
              </Text>
            </View>
          </View>
          <Text style={styles.chartSubtitle}>Monthly releases &amp; transfers from normalized detentions</Text>
          <BarChart 
            data={removalsChartData} 
            barColor="#ef4444" 
            height={190} 
          />
        </View>

        {/* Metric 2: Average New Per Day Per Month (Line Chart) */}
        <View style={styles.halfSection}>
          <View style={styles.chartTitleRow}>
            <Text style={styles.sectionTitle}>📈 Average New Per Day Per Month</Text>
            <View style={[styles.kpiPill, { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder }]}>
              <Text style={[styles.kpiPillText, { color: theme.primaryText }]}>
                {serverStats?.intakeVelocity && serverStats.intakeVelocity.length > 0 
                  ? `${serverStats.intakeVelocity[serverStats.intakeVelocity.length - 1].avgPerDay}/day` 
                  : '0.0/day'}
              </Text>
            </View>
          </View>
          <Text style={styles.chartSubtitle}>Intake velocity rate calculated from normalized book_date_gcj</Text>
          <LineChart 
            data={intakeVelocityChartData} 
            strokeColor={theme.isDark ? theme.chartPalette[0] : '#236b85'} 
            height={190} 
            valueSuffix="/d"
          />
        </View>
      </View>

      {/* Charts Row 2: Stats by Age Group & Stats by Origin */}
      <View style={styles.rowGrid}>
        {/* Metric 3: Stats by Age Group (Horizontal Bar Gauge) */}
        <View style={styles.halfSection}>
          <View style={styles.chartTitleRow}>
            <Text style={styles.sectionTitle}>🎂 Stats by Age Group</Text>
            <ScopeToggle value={ageScope} onChange={setAgeScope} />
          </View>
          <Text style={styles.chartSubtitle}>
            {ageScope === 'current'
              ? `Proportional age breakdown of detainees currently in custody (${serverStats?.currentCount ?? 0})`
              : `Proportional age breakdown across all normalized detainees (${serverStats?.counts?.detainees ?? 0})`}
          </Text>
          <HorizontalBarGauge data={ageDistributionData} />
        </View>

        {/* Metric 4: Stats by Origin (Donut Chart) */}
        <View style={styles.halfSection}>
          <View style={styles.chartTitleRow}>
            <Text style={styles.sectionTitle}>🌍 Stats by Origin (Country of Origin)</Text>
            <ScopeToggle value={originScope} onChange={setOriginScope} />
          </View>
          <Text style={styles.chartSubtitle}>
            {originScope === 'current'
              ? 'Country distribution of detainees currently in custody'
              : 'Country distribution across all normalized detainees'}
          </Text>
          <DonutChart 
            data={originChartData} 
            size={180} 
            centerTitle={String(originScope === 'current' ? (serverStats?.currentCount ?? 0) : (serverStats?.counts?.detainees ?? 0))} 
            centerSubtitle={originScope === 'current' ? 'IN CUSTODY' : 'DETAINEES'} 
          />
        </View>
      </View>

      {/* Charts Row 3: Full-Width World Heat Map */}
      <View style={styles.section}>
        <View style={styles.chartTitleRow}>
          <Text style={styles.sectionTitle}>🗺️ Global Country Custody Heat Map</Text>
          <ScopeToggle value={heatMapScope} onChange={setHeatMapScope} />
        </View>
        <Text style={styles.chartSubtitle}>
          {heatMapScope === 'current'
            ? 'Geographic heat intensity distribution of detainees currently in custody'
            : 'Geographic heat intensity distribution across all normalized detainees'}
        </Text>
        <WorldHeatMap
          data={worldHeatMapData}
          height={320}
          scopeLabel={heatMapScope === 'current' ? 'in custody' : 'total'}
          totalCount={heatMapScope === 'current' ? (serverStats?.currentCount ?? 0) : (serverStats?.counts?.detainees ?? 0)}
        />
      </View>

      {/* Top Delivering Agencies & Sex Distribution */}
      <View style={styles.rowGrid}>
        {/* Top Delivering Agencies */}
        <View style={styles.halfSection}>
          <View style={styles.chartTitleRow}>
            <Text style={styles.sectionTitle}>🏛️ Top Delivering Agencies</Text>
            <ScopeToggle value={topAgenciesScope} onChange={setTopAgenciesScope} />
          </View>
          {topAgencies.length === 0 ? (
            <Text style={styles.emptyText}>No agency data available.</Text>
          ) : (
            topAgencies.map(([agency, count]) => (
              <View key={agency} style={styles.statRow}>
                <Text style={styles.statLabel}>{agency}</Text>
                <Text style={styles.statCount}>{count}</Text>
              </View>
            ))
          )}
        </View>

        <View style={styles.halfSection}>
          <View style={styles.chartTitleRow}>
            <Text style={styles.sectionTitle}>👥 Sex Distribution</Text>
            <ScopeToggle value={sexScope} onChange={setSexScope} />
          </View>
          {sexDistribution.length === 0 ? (
            <Text style={styles.emptyText}>No demographic data available.</Text>
          ) : (
            sexDistribution.map(([sex, count]) => (
              <View key={sex} style={styles.statRow}>
                <Text style={styles.statLabel}>{sex === 'M' ? 'Male' : sex === 'F' ? 'Female' : sex}</Text>
                <Text style={styles.statCount}>{count}</Text>
              </View>
            ))
          )}
        </View>
      </View>
    </ScrollView>
  );
}

const baseStyles = StyleSheet.create({
  container: {
    padding: 24,
    backgroundColor: '#f2fafb',
    flexGrow: 1,
  },
  titleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
    marginBottom: 16,
  },
  title: {
    fontSize: 22,
    fontWeight: 'bold',
    color: '#0f172a',
  },
  cutoffBar: {
    backgroundColor: '#ffffff',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 20,
    shadowColor: '#000',
    shadowOpacity: 0.03,
    shadowRadius: 2,
    elevation: 1,
  },
  cutoffLeft: {
    flex: 1,
    minWidth: 200,
  },
  cutoffLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1e293b',
  },
  cutoffDesc: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
  cutoffRight: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 16,
    marginBottom: 24,
  },
  rowGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 16,
    marginBottom: 24,
  },
  card: {
    flex: 1,
    minWidth: 200,
    backgroundColor: '#ffffff',
    padding: 20,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 2,
  },
  halfSection: {
    flex: 1,
    minWidth: 260,
    backgroundColor: '#ffffff',
    padding: 20,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  cardTitle: {
    fontSize: 13,
    color: '#64748b',
    fontWeight: '600',
    marginBottom: 8,
  },
  cardValue: {
    fontSize: 28,
    fontWeight: 'bold',
    color: '#1c576d',
  },
  cardSubValue: {
    fontSize: 13,
    fontWeight: '600',
    color: '#166534',
    marginTop: 4,
  },
  section: {
    backgroundColor: '#ffffff',
    padding: 20,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginBottom: 24,
  },
  sectionHeaderRow: {
    marginTop: 6,
    marginBottom: 16,
  },
  mainSectionTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0f172a',
  },
  sectionSubtitle: {
    fontSize: 13,
    color: '#64748b',
    marginTop: 2,
  },
  chartTitleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 2,
  },
  chartSubtitle: {
    fontSize: 12,
    color: '#64748b',
    marginBottom: 14,
  },
  kpiPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  kpiPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: '#1e293b',
    marginBottom: 12,
  },
  sectionDesc: {
    fontSize: 14,
    color: '#64748b',
    marginBottom: 16,
  },
  statRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  statLabel: {
    fontSize: 14,
    color: '#334155',
    fontWeight: '500',
  },
  statCount: {
    fontSize: 14,
    color: '#1c576d',
    fontWeight: 'bold',
  },
  emptyText: {
    color: '#94a3b8',
    fontStyle: 'italic',
    fontSize: 13,
  },
  categoryBadge: {
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#b4edf4',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  categoryText: {
    color: '#1c576d',
    fontSize: 12,
    fontWeight: '500',
  },
  provisionForm: {
    gap: 12,
  },
  formRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  inputGroup: {
    flex: 1,
    minWidth: 200,
  },
  inputLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#334155',
    marginBottom: 6,
  },
  adminInput: {
    backgroundColor: '#f2fafb',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#0f172a',
  },
  rolePickerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 8,
  },
  rolePill: {
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#f2fafb',
  },
  activeRolePill: {
    backgroundColor: '#1c576d',
    borderColor: '#1c576d',
  },
  rolePillText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
  },
  activeRolePillText: {
    color: '#ffffff',
  },
  provisionButton: {
    backgroundColor: '#059669',
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 8,
    alignItems: 'center',
    alignSelf: 'flex-start',
    marginTop: 4,
  },
  provisionButtonText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '600',
  },
  disabledButton: {
    opacity: 0.6,
  },
  errorText: {
    backgroundColor: '#fee2e2',
    color: '#991b1b',
    padding: 10,
    borderRadius: 6,
    fontSize: 13,
    marginBottom: 12,
  },
  successText: {
    backgroundColor: '#dcfce7',
    color: '#166534',
    padding: 10,
    borderRadius: 6,
    fontSize: 13,
    marginBottom: 12,
  },
  inviteLinkCard: {
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#b4edf4',
    borderRadius: 8,
    padding: 16,
    marginBottom: 16,
  },
  inviteLinkHeading: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1c576d',
    marginBottom: 6,
  },
  inviteLinkInput: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#b4edf4',
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    color: '#1e293b',
    marginBottom: 10,
  },
  copyButton: {
    backgroundColor: '#1c576d',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 6,
    alignSelf: 'flex-start',
    marginBottom: 8,
  },
  copyButtonText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '600',
  },
  inviteHelperText: {
    fontSize: 12,
    color: '#475569',
    lineHeight: 16,
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  purgeButton: {
    backgroundColor: '#4338ca',
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 8,
    alignItems: 'center',
  },
  purgeButtonText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '600',
  },
  purgeResultBox: {
    backgroundColor: '#f0fdf4',
    borderWidth: 1,
    borderColor: '#bbf7d0',
    padding: 12,
    borderRadius: 8,
    marginBottom: 14,
  },
  purgeResultText: {
    color: '#15803d',
    fontSize: 13,
    fontWeight: '600',
  },
  clearButton: {
    backgroundColor: '#dc2626',
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 8,
    alignItems: 'center',
  },
  clearButtonText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '600',
  },
  toggleGroup: {
    flexDirection: 'row',
    backgroundColor: '#f1f5f9',
    borderRadius: 8,
    padding: 3,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 2,
  },
  toggleButton: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 6,
  },
  toggleButtonActive: {
    backgroundColor: '#1c576d',
  },
  toggleButtonText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  toggleButtonTextActive: {
    color: '#ffffff',
  },
});
