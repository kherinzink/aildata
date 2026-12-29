import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Modal,
  Platform
} from 'react-native';
import {
  AnalyticsFilter,
  AnalyticsOptions,
  AnalyticsSummary,
  AnalyticsDrilldownSlice,
  AnalyticsDrilldownSortBy,
  AnalyticsDrilldownSortOrder,
  AnalyticsTimeSeriesResult,
  AnalyticsCompareResult,
  AnalyticsOutreachResult,
  TimeSeriesGranularity,
  PivotDimension,
  DetaineeSummary,
  getAnalyticsOptions,
  queryAnalyticsSummary,
  queryAnalyticsDrilldown,
  queryAnalyticsTimeSeries,
  queryAnalyticsCompare,
  queryAnalyticsOutreach,
  getDetaineeDetail
} from '../services/dataService';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';
import { DatePickerInput } from '../components/DatePicker';
import { LineChart } from '../components/Charts';
import { DetaineeDetailModal, DetaineeDetailRecord, buildDetentionStays } from '../components/DetaineeDetailModal';
import { DestinationCleanupModal } from '../components/DestinationCleanupModal';
import { AnalyticsOutreachSection } from '../components/AnalyticsOutreachSection';
import { AnalyticsExportModal } from '../components/AnalyticsExportModal';

interface AnalyticsViewProps {
  onDataChanged?: () => void;
  isAdmin?: boolean;
}

type ModuleTab = 'all' | 'pivot' | 'los' | 'flows' | 'legal' | 'timeseries' | 'outreach';

const DRILLDOWN_COLUMNS: {
  key: AnalyticsDrilldownSortBy;
  label: string;
  colStyle: 'ddColName' | 'ddColSm' | 'ddColMd' | 'ddColNote' | 'ddColXs';
  defaultOrder: AnalyticsDrilldownSortOrder;
}[] = [
  { key: 'name', label: 'Name', colStyle: 'ddColName', defaultOrder: 'asc' },
  { key: 'jacket_number', label: 'Jacket #', colStyle: 'ddColSm', defaultOrder: 'asc' },
  { key: 'country', label: 'Country', colStyle: 'ddColMd', defaultOrder: 'asc' },
  { key: 'book_date_gcj', label: 'Booked', colStyle: 'ddColSm', defaultOrder: 'desc' },
  { key: 'departure_date', label: 'Exit Date', colStyle: 'ddColSm', defaultOrder: 'desc' },
  { key: 'days_in_gcj', label: 'Days', colStyle: 'ddColXs', defaultOrder: 'desc' },
  { key: 'came_from', label: 'Came From', colStyle: 'ddColMd', defaultOrder: 'asc' },
  { key: 'came_from_note', label: 'Came From Note', colStyle: 'ddColNote', defaultOrder: 'asc' },
  { key: 'sent_to', label: 'Exit / Sent To', colStyle: 'ddColMd', defaultOrder: 'asc' },
  { key: 'sent_to_note', label: 'Sent To Note', colStyle: 'ddColNote', defaultOrder: 'asc' },
  { key: 'judge_ordered', label: 'Judge Order', colStyle: 'ddColMd', defaultOrder: 'asc' },
];

function isoDateDaysAgo(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * 86400000).toISOString().split('T')[0];
}

const DIMENSION_LABELS: { key: PivotDimension; label: string }[] = [
  { key: 'country', label: 'Country of Origin' },
  { key: 'agency', label: 'Delivering Agency' },
  { key: 'came_from', label: 'Came From Facility' },
  { key: 'sent_to', label: 'Sent To Facility' },
  { key: 'exit_outcome', label: 'Exit Outcome' },
  { key: 'judge_ordered', label: 'Judge Order' },
  { key: 'charged_status', label: 'Charged vs. Uncharged' },
  { key: 'age_group', label: 'Age Group' },
  { key: 'sex', label: 'Sex' },
  { key: 'custody_status', label: 'Custody Status' },
  { key: 'los_bucket', label: 'Length of Stay Bucket' },
  { key: 'penpal_status', label: 'Penpal Status' },
  { key: 'habeas_status', label: 'Habeas Notes Status' }
];

const PIVOT_PRESETS: { label: string; rowDim: PivotDimension; colDim: PivotDimension }[] = [
  { label: 'Country × Judge Order', rowDim: 'country', colDim: 'judge_ordered' },
  { label: 'Agency × Charged', rowDim: 'agency', colDim: 'charged_status' },
  { label: 'Origin × Destination', rowDim: 'came_from', colDim: 'sent_to' },
  { label: 'Country × Exit Outcome', rowDim: 'country', colDim: 'exit_outcome' },
  { label: 'Age Group × Stay Length', rowDim: 'age_group', colDim: 'los_bucket' }
];

function SelectDropdown({
  label,
  value,
  options,
  onChange,
  placeholder = 'All'
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (val: string) => void;
  placeholder?: string;
}) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  if (Platform.OS === 'web') {
    return (
      <View style={styles.filterField}>
        <Text style={styles.filterFieldLabel}>{label}</Text>
        <select
          value={value}
          onChange={(e: any) => onChange(e.target.value)}
          style={{
            height: 34,
            borderRadius: 6,
            border: `1px solid ${theme.borderMuted}`,
            backgroundColor: theme.inputBg,
            paddingLeft: 8,
            paddingRight: 8,
            fontSize: 12,
            color: theme.textPrimary,
            outline: 'none',
            width: '100%'
          }}
        >
          <option value="">{placeholder}</option>
          {options.map(opt => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </View>
    );
  }

  // Native fallback: cycle options on press
  const currentLabel = options.find(o => o.value === value)?.label || placeholder;
  const handleCycle = () => {
    const allOpts = [{ value: '', label: placeholder }, ...options];
    const idx = allOpts.findIndex(o => o.value === value);
    const next = allOpts[(idx + 1) % allOpts.length];
    onChange(next.value);
  };

  return (
    <View style={styles.filterField}>
      <Text style={styles.filterFieldLabel}>{label}</Text>
      <TouchableOpacity style={styles.nativeSelectBtn} onPress={handleCycle}>
        <Text style={styles.nativeSelectText} numberOfLines={1}>{currentLabel}</Text>
      </TouchableOpacity>
    </View>
  );
}

export function AnalyticsView({ onDataChanged, isAdmin = false }: AnalyticsViewProps) {
  const { theme, isDark } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const [options, setOptions] = useState<AnalyticsOptions | null>(null);
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Sub-tab focus & filter drawer
  const [activeModule, setActiveModule] = useState<ModuleTab>('all');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState<boolean>(false);

  // Global Cohort Filter State (defaults to Current / In Custody)
  const [filter, setFilter] = useState<AnalyticsFilter>({
    custodyStatus: 'current',
    chargedStatus: 'all',
    penpalStatus: 'all',
    habeasStatus: 'all'
  });

  // Module 1: Pivot Builder State
  const [rowDim, setRowDim] = useState<PivotDimension>('country');
  const [colDim, setColDim] = useState<PivotDimension>('judge_ordered');
  const [pivotDisplayMode, setPivotDisplayMode] = useState<'count' | 'rowPct'>('count');

  // Module 5: Historical Census & Net-Flow Time Series State
  const [tsStartDate, setTsStartDate] = useState<string>(() => isoDateDaysAgo(365));
  const [tsEndDate, setTsEndDate] = useState<string>(() => isoDateDaysAgo(0));
  const [tsGranularity, setTsGranularity] = useState<TimeSeriesGranularity>('month');
  const [timeSeries, setTimeSeries] = useState<AnalyticsTimeSeriesResult | null>(null);
  const [tsLoading, setTsLoading] = useState<boolean>(false);

  // Module 5B: Period-over-Period Comparison State
  const [periodAStart, setPeriodAStart] = useState<string>(() => isoDateDaysAgo(179));
  const [periodAEnd, setPeriodAEnd] = useState<string>(() => isoDateDaysAgo(90));
  const [periodBStart, setPeriodBStart] = useState<string>(() => isoDateDaysAgo(89));
  const [periodBEnd, setPeriodBEnd] = useState<string>(() => isoDateDaysAgo(0));
  const [compareResult, setCompareResult] = useState<AnalyticsCompareResult | null>(null);
  const [compareLoading, setCompareLoading] = useState<boolean>(false);

  // Drill-Down Modal State
  const [drilldownTitle, setDrilldownTitle] = useState<string>('');
  const [drilldownSlice, setDrilldownSlice] = useState<AnalyticsDrilldownSlice | null>(null);
  const [drilldownFilterOverride, setDrilldownFilterOverride] = useState<AnalyticsFilter | null>(null);
  const [drilldownRows, setDrilldownRows] = useState<DetaineeSummary[]>([]);
  const [drilldownTotal, setDrilldownTotal] = useState<number>(0);
  const [drilldownPage, setDrilldownPage] = useState<number>(1);
  const [drilldownSortBy, setDrilldownSortBy] = useState<AnalyticsDrilldownSortBy>('book_date_gcj');
  const [drilldownSortOrder, setDrilldownSortOrder] = useState<AnalyticsDrilldownSortOrder>('desc');
  const [drilldownLoading, setDrilldownLoading] = useState<boolean>(false);
  const drilldownRequestIdRef = useRef<number>(0);
  const DRILLDOWN_PAGE_SIZE = 25;

  // Nested Detainee Detail Modal
  const [selectedDetainee, setSelectedDetainee] = useState<DetaineeDetailRecord | null>(null);
  const [detailModalVisible, setDetailModalVisible] = useState<boolean>(false);

  // Destination & Facility Cleanup Modal
  const [cleanupModalVisible, setCleanupModalVisible] = useState<boolean>(false);
  const [cleanupInitialTab, setCleanupInitialTab] = useState<'unmapped' | 'origins' | 'facilities'>('unmapped');

  // Module 6: Outreach Analytics State
  const [outreach, setOutreach] = useState<AnalyticsOutreachResult | null>(null);
  const [outreachLoading, setOutreachLoading] = useState<boolean>(false);

  // Module 7: Controlled Export Modal State
  const [exportModalVisible, setExportModalVisible] = useState<boolean>(false);
  const [exportForDrilldown, setExportForDrilldown] = useState<boolean>(false);

  // Card D & Card E UI toggles
  const [showDataQualityCard, setShowDataQualityCard] = useState<boolean>(false);
  const [facilityFlowSort, setFacilityFlowSort] = useState<'transfers' | 'capacity'>('transfers');

  const refreshOptions = () => {
    getAnalyticsOptions()
      .then(setOptions)
      .catch(() => {
        // Non-blocking
      });
  };

  // Load filter dropdown options on mount
  useEffect(() => {
    refreshOptions();
  }, []);

  // Re-query analytics summary whenever filter or pivot dimensions change
  const loadSummary = async () => {
    try {
      setLoading(true);
      setErrorMsg(null);
      const data = await queryAnalyticsSummary(filter, rowDim, colDim);
      setSummary(data);
    } catch (e: any) {
      setErrorMsg(e.message || 'Failed to load analytics data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSummary();
  }, [filter, rowDim, colDim]);

  // Load Module 5 time series whenever range, granularity, or cohort sub-filters change
  const loadTimeSeries = async () => {
    try {
      setTsLoading(true);
      const data = await queryAnalyticsTimeSeries(filter, tsStartDate, tsEndDate, tsGranularity);
      setTimeSeries(data);
    } catch {
      // Keep previous time series on error
    } finally {
      setTsLoading(false);
    }
  };

  useEffect(() => {
    loadTimeSeries();
  }, [filter, tsStartDate, tsEndDate, tsGranularity]);

  // Load Period-over-Period Comparison
  const loadComparison = async () => {
    try {
      setCompareLoading(true);
      const data = await queryAnalyticsCompare(
        filter,
        { start: periodAStart, end: periodAEnd },
        { start: periodBStart, end: periodBEnd }
      );
      setCompareResult(data);
    } catch {
      // Non-blocking
    } finally {
      setCompareLoading(false);
    }
  };

  useEffect(() => {
    loadComparison();
  }, [filter]);

  // Load Module 6 Outreach & Support Analytics only when Module 6 is visible
  const loadOutreach = async () => {
    try {
      setOutreachLoading(true);
      const data = await queryAnalyticsOutreach(filter);
      setOutreach(data);
    } catch {
      // Non-blocking
    } finally {
      setOutreachLoading(false);
    }
  };

  useEffect(() => {
    if (activeModule === 'all' || activeModule === 'outreach') {
      loadOutreach();
    }
  }, [filter, activeModule]);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filter.asOfDate) count++;
    if (filter.bookDateFrom) count++;
    if (filter.bookDateTo) count++;
    if (filter.country) count++;
    if (filter.agency) count++;
    if (filter.cameFrom) count++;
    if (filter.sentTo) count++;
    if (filter.exitOutcome) count++;
    if (filter.judgeOrdered) count++;
    if (filter.chargedStatus && filter.chargedStatus !== 'all') count++;
    if (filter.sex) count++;
    if (filter.ageGroup) count++;
    if (filter.penpalStatus && filter.penpalStatus !== 'all') count++;
    if (filter.habeasStatus && filter.habeasStatus !== 'all') count++;
    return count;
  }, [filter]);

  const handleResetFilters = () => {
    setFilter({
      custodyStatus: 'current',
      chargedStatus: 'all',
      penpalStatus: 'all',
      habeasStatus: 'all'
    });
  };

  const openDrilldown = async (
    title: string,
    slice: AnalyticsDrilldownSlice,
    page = 1,
    filterOverride?: AnalyticsFilter | null,
    sortByOverride?: AnalyticsDrilldownSortBy,
    sortOrderOverride?: AnalyticsDrilldownSortOrder
  ) => {
    const reqId = ++drilldownRequestIdRef.current;
    const effectiveFilter = filterOverride !== undefined ? (filterOverride || filter) : filter;
    const nextSortBy: AnalyticsDrilldownSortBy = sortByOverride ?? 'book_date_gcj';
    const nextSortOrder: AnalyticsDrilldownSortOrder = sortOrderOverride ?? 'desc';
    setDrilldownTitle(title);
    setDrilldownSlice(slice);
    setDrilldownFilterOverride(filterOverride ?? null);
    setDrilldownPage(page);
    setDrilldownSortBy(nextSortBy);
    setDrilldownSortOrder(nextSortOrder);
    setDrilldownLoading(true);
    try {
      const res = await queryAnalyticsDrilldown(
        effectiveFilter,
        slice,
        DRILLDOWN_PAGE_SIZE,
        (page - 1) * DRILLDOWN_PAGE_SIZE,
        nextSortBy,
        nextSortOrder
      );
      if (reqId !== drilldownRequestIdRef.current) return;
      setDrilldownRows(res.results || []);
      setDrilldownTotal(res.total || 0);
    } catch (e: any) {
      if (reqId !== drilldownRequestIdRef.current) return;
      setDrilldownRows([]);
      setDrilldownTotal(0);
    } finally {
      if (reqId === drilldownRequestIdRef.current) {
        setDrilldownLoading(false);
      }
    }
  };

  const handleDrilldownSort = (colKey: AnalyticsDrilldownSortBy, defaultOrder: AnalyticsDrilldownSortOrder) => {
    if (!drilldownSlice) return;
    const nextOrder: AnalyticsDrilldownSortOrder =
      drilldownSortBy === colKey
        ? (drilldownSortOrder === 'asc' ? 'desc' : 'asc')
        : defaultOrder;
    openDrilldown(drilldownTitle, drilldownSlice, 1, drilldownFilterOverride, colKey, nextOrder);
  };

  const handleOpenDetainee = (d: DetaineeSummary) => {
    const initial: DetaineeDetailRecord = {
      id: d.id,
      name: d.name,
      jacket_number: d.jacket_number,
      ice_case_number: d.ice_case_number,
      age: d.age,
      race: d.race,
      sex: d.sex,
      country: d.country,
      book_date_gcj: d.book_date_gcj,
      departure_date: d.departure_date,
      days_in_gcj: d.days_in_gcj != null ? String(d.days_in_gcj) : undefined,
      days_prior_facility: d.days_prior_facility != null ? String(d.days_prior_facility) : undefined,
      cell: d.cell,
      came_from: d.came_from,
      came_from_note: d.came_from_note,
      sent_to: d.sent_to,
      exit_outcome: d.exit_outcome,
      sent_to_note: d.sent_to_note,
      delivering_agency: d.delivering_agency,
      initialDetentionId: d.detention_id,
      charges: d.charges_summary ? d.charges_summary.split(';').map(c => c.trim()).filter(Boolean) : [],
      judge_ordered: d.judge_ordered,
      decision_date: d.decision_date,
      day_wait: d.day_wait != null ? String(d.day_wait) : undefined,
      notes: d.habeas_notes,
      penpal: d.penpal,
      penpal_user_id: d.penpal_user_id ?? null
    };
    setSelectedDetainee(initial);
    setDetailModalVisible(true);

    if (d.id) {
      getDetaineeDetail(d.id)
        .then(full => {
          const stays = buildDetentionStays(full.detentions, full.charges, full.legalProceedings);
          const stay = (d.detention_id ? stays.find(s => s.id === d.detention_id) : undefined) || stays[0];
          const corrList = Array.isArray(full.correspondence) ? full.correspondence : [];
          const activeCorr = corrList.find(
            (c: any) => Number(c.is_active ?? 1) === 1 && c.penpal && String(c.penpal).trim() !== ''
          );
          const latestLocNoteCorr = corrList.find(
            (c: any) => c.loc_note && String(c.loc_note).trim() !== ''
          );
          setSelectedDetainee(prev => {
            if (!prev || prev.id !== d.id) return prev;
            return {
              ...prev,
              stays,
              came_from: stay?.came_from ?? prev.came_from,
              came_from_note: stay?.came_from_note ?? prev.came_from_note,
              sent_to: stay?.sent_to ?? prev.sent_to,
              exit_outcome: stay?.exit_outcome ?? prev.exit_outcome,
              sent_to_note: stay?.sent_to_note ?? prev.sent_to_note,
              delivering_agency: stay?.delivering_agency ?? prev.delivering_agency,
              charges: stay ? stay.charges : prev.charges,
              judge_ordered: stay?.judge_ordered ?? prev.judge_ordered,
              decision_date: stay?.decision_date ?? prev.decision_date,
              notes: stay?.notes ?? prev.notes,
              penpal: activeCorr?.penpal ?? '',
              penpal_user_id: activeCorr?.penpal_user_id ?? prev.penpal_user_id ?? null,
              loc_note: latestLocNoteCorr?.loc_note ?? prev.loc_note,
              correspondenceHistory: corrList,
              correspondenceNotes: full.correspondenceNotes || [],
              canAddCorrespondenceNote: Boolean(full.canAddCorrespondenceNote)
            };
          });
        })
        .catch(() => {});
    }
  };

  // Max pivot cell count for cell heat shading
  const maxPivotCell = useMemo(() => {
    if (!summary?.pivot) return 1;
    let maxVal = 1;
    for (const r of summary.pivot.rowLabels) {
      for (const c of summary.pivot.colLabels) {
        const v = summary.pivot.cells[r]?.[c] || 0;
        if (v > maxVal) maxVal = v;
      }
    }
    return maxVal;
  }, [summary]);

  const showPivot = activeModule === 'all' || activeModule === 'pivot';
  const showLos = activeModule === 'all' || activeModule === 'los';
  const showFlows = activeModule === 'all' || activeModule === 'flows';
  const showLegal = activeModule === 'all' || activeModule === 'legal';
  const showTimeSeries = activeModule === 'all' || activeModule === 'timeseries';
  const showOutreach = activeModule === 'all' || activeModule === 'outreach';

  const sortedTopOrigins = useMemo(() => {
    const list = summary?.facilityFlows.topOrigins || [];
    if (facilityFlowSort === 'capacity') {
      return [...list].sort(
        (a, b) => (b.maxCapacity ?? -1) - (a.maxCapacity ?? -1) || b.count - a.count
      );
    }
    return list;
  }, [summary, facilityFlowSort]);

  const sortedTopDestinations = useMemo(() => {
    const list = summary?.facilityFlows.topDestinations || [];
    if (facilityFlowSort === 'capacity') {
      return [...list].sort(
        (a, b) => (b.maxCapacity ?? -1) - (a.maxCapacity ?? -1) || b.count - a.count
      );
    }
    return list;
  }, [summary, facilityFlowSort]);

  const censusChartPoints = useMemo(() => {
    if (!timeSeries?.series) return [];
    const pts = timeSeries.series;
    // Downsample x-axis labels if > 14 points so SVG stays crisp and readable
    const step = pts.length > 14 ? Math.ceil(pts.length / 12) : 1;
    return pts.map((p, idx) => ({
      label: idx % step === 0 || idx === pts.length - 1 ? p.label : '',
      value: p.activeCensus
    }));
  }, [timeSeries]);

  const maxFlowBar = useMemo(() => {
    if (!timeSeries?.series) return 1;
    return Math.max(...timeSeries.series.map(p => Math.max(p.bookings, p.departures)), 1);
  }, [timeSeries]);

  const historicalAllFilter = useMemo<AnalyticsFilter>(() => ({
    ...filter,
    custodyStatus: 'all',
    asOfDate: undefined,
    bookDateFrom: undefined,
    bookDateTo: undefined
  }), [filter]);

  const drilldownTotalPages = Math.max(1, Math.ceil(drilldownTotal / DRILLDOWN_PAGE_SIZE));

  return (
    <ScrollView contentContainerStyle={styles.container}>
      {/* Title Row */}
      <View style={styles.headerRow}>
        <View style={{ flex: 1, minWidth: 240 }}>
          <Text style={styles.title}>🔬 Advanced Analytics Workbench</Text>
          <Text style={styles.subtitle}>
            Filter and slice detention records by cross-tabulations, stay durations, transfer flows, legal outcomes, and outreach trends. Click any metric to drill down.
          </Text>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          {loading && <ActivityIndicator size="small" color={theme.primaryText} />}
          <TouchableOpacity
            style={{
              backgroundColor: theme.primary,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 8,
            }}
            onPress={() => {
              setExportForDrilldown(false);
              setExportModalVisible(true);
            }}
          >
            <Text style={{ color: theme.textOnPrimary, fontSize: 12, fontWeight: '700' }}>
              ⬇️ Export
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Global Cohort Filter Bar */}
      <View style={styles.filterCard}>
        <View style={styles.filterTopRow}>
          {/* Custody Status Toggle */}
          <View style={styles.segmentedControl}>
            {([
              { key: 'current', label: 'Current (In Custody)' },
              { key: 'departed', label: 'Left Facility' },
              { key: 'all', label: 'All Stays' }
            ] as const).map(item => (
              <TouchableOpacity
                key={item.key}
                style={[styles.segBtn, filter.custodyStatus === item.key && styles.segBtnActive]}
                onPress={() => setFilter(prev => ({ ...prev, custodyStatus: item.key }))}
              >
                <Text style={[styles.segBtnText, filter.custodyStatus === item.key && styles.segBtnTextActive]}>
                  {item.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* Date Controls */}
          <View style={styles.dateRow}>
            <View style={styles.compactDateField}>
              <Text style={styles.filterFieldLabel}>As-Of Date</Text>
              <DatePickerInput
                value={filter.asOfDate || ''}
                onChange={val => setFilter(prev => ({ ...prev, asOfDate: val || undefined }))}
                placeholder="Live / Today"
                compact
                allowClear
                title="Analytics As-Of Date"
                style={{ width: 172 }}
              />
            </View>
            <View style={styles.compactDateField}>
              <Text style={styles.filterFieldLabel}>Booked From</Text>
              <DatePickerInput
                value={filter.bookDateFrom || ''}
                onChange={val => setFilter(prev => ({ ...prev, bookDateFrom: val || undefined }))}
                placeholder="Any start"
                compact
                allowClear
                title="Booking Date From"
                style={{ width: 168 }}
              />
            </View>
            <View style={styles.compactDateField}>
              <Text style={styles.filterFieldLabel}>Booked To</Text>
              <DatePickerInput
                value={filter.bookDateTo || ''}
                onChange={val => setFilter(prev => ({ ...prev, bookDateTo: val || undefined }))}
                placeholder="Any end"
                compact
                allowClear
                title="Booking Date To"
                style={{ width: 168 }}
              />
            </View>
          </View>

          {/* Filter Drawer & Reset Actions */}
          <View style={styles.filterActions}>
            <TouchableOpacity
              style={[styles.secondaryBtn, showAdvancedFilters && styles.secondaryBtnActive]}
              onPress={() => setShowAdvancedFilters(!showAdvancedFilters)}
            >
              <Text style={[styles.secondaryBtnText, showAdvancedFilters && styles.secondaryBtnTextActive]}>
                {showAdvancedFilters ? '▲ Hide Filters' : '▼ More Filters'}
                {activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
              </Text>
            </TouchableOpacity>
            {(activeFilterCount > 0 || filter.custodyStatus !== 'current') && (
              <TouchableOpacity style={styles.resetBtn} onPress={handleResetFilters}>
                <Text style={styles.resetBtnText}>↺ Reset</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>

        {/* Expandable Cohort Filter Grid */}
        {showAdvancedFilters && (
          <View style={styles.advancedFilterGrid}>
            <SelectDropdown
              label="Country"
              value={filter.country || ''}
              options={(options?.countries || []).map(v => ({ value: v, label: v }))}
              onChange={val => setFilter(prev => ({ ...prev, country: val || undefined }))}
            />
            <SelectDropdown
              label="Delivering Agency"
              value={filter.agency || ''}
              options={(options?.agencies || []).map(v => ({ value: v, label: v }))}
              onChange={val => setFilter(prev => ({ ...prev, agency: val || undefined }))}
            />
            <SelectDropdown
              label="Came From Facility"
              value={filter.cameFrom || ''}
              options={(options?.cameFromFacilities || []).map(v => ({ value: v, label: v }))}
              onChange={val => setFilter(prev => ({ ...prev, cameFrom: val || undefined }))}
            />
            <SelectDropdown
              label="Sent To Facility"
              value={filter.sentTo || ''}
              options={(options?.sentToFacilities || []).map(v => ({ value: v, label: v }))}
              onChange={val => setFilter(prev => ({ ...prev, sentTo: val || undefined }))}
            />
            <SelectDropdown
              label="Exit Outcome"
              value={filter.exitOutcome || ''}
              options={[
                ...(options?.exitOutcomes || []).map(v => ({ value: v, label: v })),
                { value: 'None Recorded', label: 'None Recorded' },
              ]}
              onChange={val => setFilter(prev => ({ ...prev, exitOutcome: val || undefined }))}
            />
            <SelectDropdown
              label="Judge Order"
              value={filter.judgeOrdered || ''}
              options={[
                ...(options?.judgeOrders || []).map(v => ({ value: v, label: v })),
                { value: 'No Order Recorded', label: 'No Order Recorded' }
              ]}
              onChange={val => setFilter(prev => ({ ...prev, judgeOrdered: val || undefined }))}
            />
            <SelectDropdown
              label="Charged Status"
              value={filter.chargedStatus === 'all' ? '' : (filter.chargedStatus || '')}
              options={[
                { value: 'charged', label: 'Charged (Has Charges)' },
                { value: 'uncharged', label: 'Uncharged (No Charges)' }
              ]}
              onChange={val => setFilter(prev => ({ ...prev, chargedStatus: (val as any) || 'all' }))}
            />
            <SelectDropdown
              label="Age Group"
              value={filter.ageGroup || ''}
              options={(
                options?.ageGroups || [
                  'Under 18',
                  '18–21',
                  '22–25',
                  '26–29',
                  '30–33',
                  '34–37',
                  '38–41',
                  '42–45',
                  '46–49',
                  '50–53',
                  '54–57',
                  '58–61',
                  '62–65',
                  '66–69',
                  '70–73',
                  '74–77',
                  '78–81',
                  '82+',
                  'Unknown',
                ]
              ).map(v => ({ value: v, label: v }))}
              onChange={val => setFilter(prev => ({ ...prev, ageGroup: val || undefined }))}
            />
            <SelectDropdown
              label="Sex"
              value={filter.sex || ''}
              options={(options?.sexes || []).map(v => ({ value: v, label: v }))}
              onChange={val => setFilter(prev => ({ ...prev, sex: val || undefined }))}
            />
            <SelectDropdown
              label="Penpal"
              value={filter.penpalStatus === 'all' ? '' : (filter.penpalStatus || '')}
              options={[
                { value: 'yes', label: 'Has Penpal' },
                { value: 'no', label: 'No Penpal' }
              ]}
              onChange={val => setFilter(prev => ({ ...prev, penpalStatus: (val as any) || 'all' }))}
            />
            <SelectDropdown
              label="Habeas Notes"
              value={filter.habeasStatus === 'all' ? '' : (filter.habeasStatus || '')}
              options={[
                { value: 'yes', label: 'Has Habeas Notes' },
                { value: 'no', label: 'No Habeas Notes' }
              ]}
              onChange={val => setFilter(prev => ({ ...prev, habeasStatus: (val as any) || 'all' }))}
            />
          </View>
        )}
      </View>

      {errorMsg && (
        <View style={styles.errorBanner}>
          <Text style={styles.errorBannerText}>⚠️ {errorMsg}</Text>
        </View>
      )}

      {/* Matching Cohort Summary Strip */}
      {summary && (
        <View style={styles.kpiStrip}>
          <TouchableOpacity
            style={styles.kpiCard}
            onPress={() => openDrilldown('All Matching Stays', {})}
          >
            <Text style={styles.kpiLabel}>Matching Stays</Text>
            <Text style={styles.kpiValue}>{summary.cohort.detentionCount.toLocaleString()}</Text>
            <Text style={styles.kpiSub}>{summary.cohort.detaineeCount.toLocaleString()} distinct detainees</Text>
          </TouchableOpacity>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>Median Stay (GCJ)</Text>
            <Text style={[styles.kpiValue, { color: theme.primaryText }]}>
              {summary.lengthOfStay.daysInGcj.count > 0 ? `${summary.lengthOfStay.daysInGcj.median}d` : '—'}
            </Text>
            <Text style={styles.kpiSub}>Mean {summary.lengthOfStay.daysInGcj.mean}d • P90 {summary.lengthOfStay.daysInGcj.p90}d</Text>
          </View>
          <TouchableOpacity
            style={styles.kpiCard}
            onPress={() => openDrilldown('Uncharged Detainees', { chargedStatus: 'uncharged' })}
          >
            <Text style={styles.kpiLabel}>Uncharged Share</Text>
            <Text style={[styles.kpiValue, { color: theme.warningText }]}>
              {summary.legalAndCharges.chargedSplit.unchargedPct}%
            </Text>
            <Text style={styles.kpiSub}>
              {summary.cohort.unchargedCount.toLocaleString()} uncharged / {summary.cohort.chargedCount.toLocaleString()} charged
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.kpiCard}
            onPress={() => openDrilldown('Cases with Habeas Notes', { habeasStatus: 'yes' })}
          >
            <Text style={styles.kpiLabel}>With Habeas Notes</Text>
            <Text style={[styles.kpiValue, { color: theme.purpleText }]}>
              {summary.cohort.habeasCount.toLocaleString()}
            </Text>
            <Text style={styles.kpiSub}>
              {summary.legalAndCharges.habeasImpact.withHabeas.percentage}% of filtered • Med {summary.legalAndCharges.habeasImpact.withHabeas.medianStayDays}d
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Card D: Collapsible Data Completeness & Analyst QA Scorecard */}
      {summary?.dataQuality && (
        <View
          style={{
            backgroundColor: theme.surface,
            borderColor: theme.border,
            borderWidth: 1,
            borderRadius: 10,
            paddingHorizontal: 14,
            paddingVertical: 10,
            marginBottom: 14,
          }}
        >
          <TouchableOpacity
            style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}
            onPress={() => setShowDataQualityCard(prev => !prev)}
            activeOpacity={0.75}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Text style={{ fontSize: 13, fontWeight: '700', color: theme.textPrimary }}>
                📋 Data Completeness &amp; QA Scorecard
              </Text>
              <Text style={{ fontSize: 11, color: theme.textMuted }}>
                Missing A#: {summary.dataQuality.activeMissingIceCount.toLocaleString()} • Missing Country: {summary.dataQuality.activeMissingCountryCount.toLocaleString()} • Departed w/o Exit: {summary.dataQuality.departedMissingExitCount.toLocaleString()} • Facilities w/o Max Cap: {summary.dataQuality.facilitiesMissingCapacityCount.toLocaleString()}/{summary.dataQuality.canonicalFacilitiesTotal.toLocaleString()}
              </Text>
            </View>
            <Text style={{ fontSize: 12, fontWeight: '700', color: theme.primaryText }}>
              {showDataQualityCard ? '▲ Hide' : '▼ Inspect'}
            </Text>
          </TouchableOpacity>

          {showDataQualityCard && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
              <TouchableOpacity
                style={[styles.kpiCard, { minWidth: 180 }]}
                disabled={summary.dataQuality.activeMissingIceCount === 0}
                onPress={() => openDrilldown('Stays Missing ICE A#', { missingIceNumber: true })}
              >
                <Text style={styles.kpiLabel}>Missing A#</Text>
                <Text style={[styles.kpiValue, { fontSize: 20, color: summary.dataQuality.activeMissingIceCount > 0 ? theme.warningText : theme.successText }]}>
                  {summary.dataQuality.activeMissingIceCount.toLocaleString()}
                </Text>
                <Text style={styles.kpiSub}>Matching stays with blank ICE Case #</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.kpiCard, { minWidth: 180 }]}
                disabled={summary.dataQuality.activeMissingCountryCount === 0}
                onPress={() => openDrilldown('Stays Missing Country', { missingCountry: true })}
              >
                <Text style={styles.kpiLabel}>Missing Country</Text>
                <Text style={[styles.kpiValue, { fontSize: 20, color: summary.dataQuality.activeMissingCountryCount > 0 ? theme.warningText : theme.successText }]}>
                  {summary.dataQuality.activeMissingCountryCount.toLocaleString()}
                </Text>
                <Text style={styles.kpiSub}>Matching stays with blank Country</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.kpiCard, { minWidth: 180 }]}
                disabled={summary.dataQuality.departedMissingExitCount === 0}
                onPress={() => openDrilldown('Departed Stays Missing Exit Attribution', { missingExitAttribution: true })}
              >
                <Text style={styles.kpiLabel}>Departed w/o Exit Info</Text>
                <Text style={[styles.kpiValue, { fontSize: 20, color: summary.dataQuality.departedMissingExitCount > 0 ? theme.warningText : theme.successText }]}>
                  {summary.dataQuality.departedMissingExitCount.toLocaleString()}
                </Text>
                <Text style={styles.kpiSub}>
                  {filter.custodyStatus === 'current'
                    ? 'Applies to Left Facility / All Stays'
                    : 'No Sent To, Exit Outcome, or Sent To Note'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.kpiCard, { minWidth: 180 }]}
                onPress={() => {
                  setCleanupInitialTab('facilities');
                  setCleanupModalVisible(true);
                }}
              >
                <Text style={styles.kpiLabel}>Facilities Missing Max Cap</Text>
                <Text style={[styles.kpiValue, { fontSize: 20, color: theme.primaryText }]}>
                  {summary.dataQuality.facilitiesMissingCapacityCount.toLocaleString()}
                  <Text style={{ fontSize: 13, color: theme.textMuted }}> / {summary.dataQuality.canonicalFacilitiesTotal.toLocaleString()}</Text>
                </Text>
                <Text style={styles.kpiSub}>Click to set public capacities in Canonical Facilities</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      )}

      {/* Module Focus Tabs */}
      <View style={styles.moduleTabRow}>
        {([
          { key: 'all', label: 'All Modules' },
          { key: 'pivot', label: '1. Cross-Tab Pivot' },
          { key: 'los', label: '2. Length of Stay' },
          { key: 'flows', label: '3. Flows & Outcomes' },
          { key: 'legal', label: '4. Legal & Charges' },
          { key: 'timeseries', label: '5. Historical Census' },
          { key: 'outreach', label: '6. Outreach & Support' }
        ] as const).map(tab => (
          <TouchableOpacity
            key={tab.key}
            style={[styles.modulePill, activeModule === tab.key && styles.modulePillActive]}
            onPress={() => setActiveModule(tab.key)}
          >
            <Text style={[styles.modulePillText, activeModule === tab.key && styles.modulePillTextActive]}>
              {tab.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {!summary && loading ? (
        <View style={styles.loadingCard}>
          <ActivityIndicator size="large" color={theme.primaryText} />
          <Text style={styles.loadingText}>Computing relational analytics...</Text>
        </View>
      ) : summary && (
        <>
          {/* ============================================================== */}
          {/* MODULE 1: MULTI-FACETED CROSS-TAB (PIVOT) BUILDER               */}
          {/* ============================================================== */}
          {showPivot && (
            <View style={styles.sectionCard}>
              <View style={styles.sectionHeader}>
                <View>
                  <Text style={styles.sectionTitle}>1. Cross-Tabulation (Pivot Matrix)</Text>
                  <Text style={styles.sectionSub}>
                    Compare any two relational dimensions (Top 12 rows × Top 8 columns). Click any non-zero cell to inspect matching detainees.
                  </Text>
                </View>
                <View style={styles.segmentedControl}>
                  <TouchableOpacity
                    style={[styles.segBtn, pivotDisplayMode === 'count' && styles.segBtnActive]}
                    onPress={() => setPivotDisplayMode('count')}
                  >
                    <Text style={[styles.segBtnText, pivotDisplayMode === 'count' && styles.segBtnTextActive]}>Counts</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.segBtn, pivotDisplayMode === 'rowPct' && styles.segBtnActive]}
                    onPress={() => setPivotDisplayMode('rowPct')}
                  >
                    <Text style={[styles.segBtnText, pivotDisplayMode === 'rowPct' && styles.segBtnTextActive]}>Row %</Text>
                  </TouchableOpacity>
                </View>
              </View>

              {/* Pivot Controls & Quick Presets */}
              <View style={styles.pivotControlsRow}>
                <View style={{ width: 200 }}>
                  <SelectDropdown
                    label="Rows"
                    value={rowDim}
                    options={DIMENSION_LABELS.map(d => ({ value: d.key, label: d.label }))}
                    onChange={val => val && setRowDim(val as PivotDimension)}
                    placeholder="Select Row"
                  />
                </View>
                <View style={{ width: 200 }}>
                  <SelectDropdown
                    label="Columns"
                    value={colDim}
                    options={DIMENSION_LABELS.map(d => ({ value: d.key, label: d.label }))}
                    onChange={val => val && setColDim(val as PivotDimension)}
                    placeholder="Select Column"
                  />
                </View>
                <View style={styles.presetRow}>
                  {PIVOT_PRESETS.map(p => (
                    <TouchableOpacity
                      key={p.label}
                      style={[
                        styles.presetChip,
                        rowDim === p.rowDim && colDim === p.colDim && styles.presetChipActive
                      ]}
                      onPress={() => {
                        setRowDim(p.rowDim);
                        setColDim(p.colDim);
                      }}
                    >
                      <Text
                        style={[
                          styles.presetChipText,
                          rowDim === p.rowDim && colDim === p.colDim && styles.presetChipTextActive
                        ]}
                      >
                        {p.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              {/* Pivot Table */}
              {summary.pivot.rowLabels.length === 0 ? (
                <Text style={styles.emptyText}>No matching records for the current filters.</Text>
              ) : (
                <ScrollView horizontal showsHorizontalScrollIndicator>
                  <View style={styles.pivotTable}>
                    {/* Header Row */}
                    <View style={[styles.pivotRow, styles.pivotHeaderRow]}>
                      <View style={[styles.pivotRowLabelCell, styles.pivotHeaderCell]}>
                        <Text style={styles.pivotHeaderText}>
                          {DIMENSION_LABELS.find(d => d.key === rowDim)?.label} \ {DIMENSION_LABELS.find(d => d.key === colDim)?.label}
                        </Text>
                      </View>
                      {summary.pivot.colLabels.map(colLabel => (
                        <View key={colLabel} style={[styles.pivotDataCell, styles.pivotHeaderCell]}>
                          <Text style={styles.pivotHeaderText} numberOfLines={2}>{colLabel}</Text>
                        </View>
                      ))}
                      <View style={[styles.pivotDataCell, styles.pivotHeaderCell, styles.pivotTotalHeader]}>
                        <Text style={styles.pivotHeaderText}>Total</Text>
                      </View>
                    </View>

                    {/* Body Rows */}
                    {summary.pivot.rowLabels.map(rLabel => {
                      const rTotal = summary.pivot.rowTotals[rLabel] || 0;
                      return (
                        <View key={rLabel} style={styles.pivotRow}>
                          <TouchableOpacity
                            style={styles.pivotRowLabelCell}
                            onPress={() => openDrilldown(`${rLabel} (All)`, { rowDim, rowVal: rLabel })}
                          >
                            <Text style={styles.pivotRowLabelText} numberOfLines={2}>{rLabel}</Text>
                          </TouchableOpacity>
                          {summary.pivot.colLabels.map(cLabel => {
                            const val = summary.pivot.cells[rLabel]?.[cLabel] || 0;
                            const pct = rTotal > 0 ? ((val / rTotal) * 100).toFixed(1) : '0.0';
                            const intensity = val > 0 ? Math.min(0.85, 0.1 + (val / maxPivotCell) * 0.75) : 0;
                            const bg = val > 0 ? `rgba(220, 38, 38, ${intensity.toFixed(2)})` : theme.surface;
                            const textColor = intensity > 0.45 ? '#ffffff' : (val > 0 ? (isDark ? '#fecaca' : '#7f1d1d') : theme.textSubtle);
                            return (
                              <TouchableOpacity
                                key={cLabel}
                                disabled={val === 0}
                                style={[styles.pivotDataCell, { backgroundColor: bg }]}
                                onPress={() =>
                                  openDrilldown(`${rLabel} × ${cLabel}`, {
                                    rowDim,
                                    rowVal: rLabel,
                                    colDim,
                                    colVal: cLabel
                                  })
                                }
                              >
                                <Text style={[styles.pivotCellValue, { color: textColor }]}>
                                  {val === 0 ? '—' : (pivotDisplayMode === 'rowPct' ? `${pct}%` : val.toLocaleString())}
                                </Text>
                              </TouchableOpacity>
                            );
                          })}
                          <View style={[styles.pivotDataCell, styles.pivotTotalCell]}>
                            <Text style={styles.pivotTotalText}>{rTotal.toLocaleString()}</Text>
                          </View>
                        </View>
                      );
                    })}

                    {/* Footer Totals Row */}
                    <View style={[styles.pivotRow, styles.pivotFooterRow]}>
                      <View style={styles.pivotRowLabelCell}>
                        <Text style={styles.pivotTotalText}>Displayed Total</Text>
                      </View>
                      {summary.pivot.colLabels.map(cLabel => (
                        <TouchableOpacity
                          key={cLabel}
                          style={[styles.pivotDataCell, styles.pivotTotalCell]}
                          onPress={() => openDrilldown(`${cLabel} (All)`, { colDim, colVal: cLabel })}
                        >
                          <Text style={styles.pivotTotalText}>
                            {(summary.pivot.colTotals[cLabel] || 0).toLocaleString()}
                          </Text>
                        </TouchableOpacity>
                      ))}
                      <View style={[styles.pivotDataCell, styles.pivotGrandTotalCell]}>
                        <Text style={styles.pivotGrandTotalText}>
                          {summary.pivot.grandTotal.toLocaleString()}
                        </Text>
                      </View>
                    </View>
                  </View>
                </ScrollView>
              )}
            </View>
          )}

          {/* ============================================================== */}
          {/* MODULE 2: LENGTH OF STAY (LOS) & WAIT-TIME ANALYTICS            */}
          {/* ============================================================== */}
          {showLos && (
            <View style={styles.sectionCard}>
              <Text style={styles.sectionTitle}>2. Length of Stay (LOS) & Decision Wait Analytics</Text>
              <Text style={styles.sectionSub}>
                Exact percentile distributions (as of {summary.asOfDate}). Click any stay bucket or subgroup row to drill down.
              </Text>

              {/* 4 Percentile Summary Cards */}
              <View style={styles.percentileGrid}>
                {[
                  { title: 'Days in GCJ', stats: summary.lengthOfStay.daysInGcj, accent: '#dc2626' },
                  { title: 'Days Prior Facility', stats: summary.lengthOfStay.daysPriorFacility, accent: '#d97706' },
                  { title: 'Total Combined Stay', stats: summary.lengthOfStay.totalCombinedDays, accent: theme.chartPalette[0] },
                  { title: 'Post-Decision Wait (to Depart)', stats: summary.lengthOfStay.decisionWaitDays, accent: '#7c3aed' }
                ].map(item => (
                  <View key={item.title} style={[styles.percentileCard, { borderTopColor: item.accent }]}>
                    <Text style={styles.percentileTitle}>{item.title}</Text>
                    <Text style={styles.percentileMain}>
                      {item.stats.count > 0 ? `${item.stats.median}d` : '—'}
                      <Text style={styles.percentileMainSub}> median</Text>
                    </Text>
                    <View style={styles.percentileMetaRow}>
                      <Text style={styles.percentileMeta}>Mean: {item.stats.mean}d</Text>
                      <Text style={styles.percentileMeta}>P75: {item.stats.p75}d</Text>
                      <Text style={styles.percentileMeta}>P90: {item.stats.p90}d</Text>
                      <Text style={styles.percentileMeta}>Max: {item.stats.max}d</Text>
                    </View>
                    <Text style={styles.percentileCount}>n = {item.stats.count.toLocaleString()} stays</Text>
                  </View>
                ))}
              </View>

              {/* Stay Buckets & Subgroup Comparisons */}
              <View style={styles.twoColGrid}>
                {/* Stay Duration Buckets */}
                <View style={styles.subCard}>
                  <Text style={styles.subCardTitle}>Stay Duration Distribution (GCJ)</Text>
                  {summary.lengthOfStay.buckets.map(b => {
                    const maxPct = Math.max(...summary.lengthOfStay.buckets.map(x => x.percentage), 1);
                    const barWidthPct = Math.max(2, (b.percentage / maxPct) * 100);
                    return (
                      <TouchableOpacity
                        key={b.label}
                        disabled={b.count === 0}
                        style={styles.barRow}
                        onPress={() => openDrilldown(`Stay Duration: ${b.label}`, { losBucket: b.label })}
                      >
                        <View style={styles.barRowTop}>
                          <Text style={styles.barRowLabel}>{b.label}</Text>
                          <Text style={styles.barRowValue}>
                            {b.count.toLocaleString()} ({b.percentage}%)
                          </Text>
                        </View>
                        <View style={styles.barTrack}>
                          <View
                            style={[
                              styles.barFill,
                              {
                                width: `${barWidthPct}%` as any,
                                backgroundColor:
                                  b.label === '365d+'
                                    ? (theme.isDark ? '#f43f5e' : '#7f1d1d')
                                    : b.label === '271–365d'
                                      ? '#b91c1c'
                                      : b.label === '181–270d'
                                        ? '#dc2626'
                                        : b.label === '91–180d'
                                          ? '#ef4444'
                                          : b.label === '61–90d'
                                            ? '#ea580c'
                                            : b.label === '31–60d'
                                              ? '#d97706'
                                              : b.label === '15–30d'
                                                ? theme.chartPalette[1]
                                                : b.label === 'Unknown'
                                                  ? theme.textSubtle
                                                  : theme.chartPalette[0]
                              }
                            ]}
                          />
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {/* LOS by Judge Order & Charged Status */}
                <View style={styles.subCard}>
                  <Text style={styles.subCardTitle}>GCJ Stay Length by Legal Outcome & Charge Status</Text>
                  <View style={styles.miniTableHeader}>
                    <Text style={[styles.miniColWide, styles.miniHeaderText]}>Subgroup</Text>
                    <Text style={[styles.miniColNum, styles.miniHeaderText]}>Count</Text>
                    <Text style={[styles.miniColNum, styles.miniHeaderText]}>Median</Text>
                    <Text style={[styles.miniColNum, styles.miniHeaderText]}>Mean</Text>
                  </View>
                  {summary.lengthOfStay.byChargedStatus.map(row => (
                    <TouchableOpacity
                      key={`chg_${row.label}`}
                      disabled={row.count === 0}
                      style={[styles.miniTableRow, { backgroundColor: theme.surfaceSubtle }]}
                      onPress={() =>
                        openDrilldown(`Length of Stay: ${row.label}`, {
                          chargedStatus: row.label === 'Charged' ? 'charged' : 'uncharged'
                        })
                      }
                    >
                      <Text style={[styles.miniColWide, styles.miniRowBold]}>{row.label}</Text>
                      <Text style={styles.miniColNum}>{row.count.toLocaleString()}</Text>
                      <Text style={styles.miniColNum}>{row.medianDays}d</Text>
                      <Text style={styles.miniColNum}>{row.meanDays}d</Text>
                    </TouchableOpacity>
                  ))}
                  <View style={styles.miniDivider} />
                  {summary.lengthOfStay.byJudgeOrder.map(row => (
                    <TouchableOpacity
                      key={`jg_${row.label}`}
                      disabled={row.count === 0}
                      style={styles.miniTableRow}
                      onPress={() => openDrilldown(`Judge Order: ${row.label}`, { judgeOrdered: row.label })}
                    >
                      <Text style={[styles.miniColWide, styles.miniRowText]} numberOfLines={1}>{row.label}</Text>
                      <Text style={styles.miniColNum}>{row.count.toLocaleString()}</Text>
                      <Text style={styles.miniColNum}>{row.medianDays}d</Text>
                      <Text style={styles.miniColNum}>{row.meanDays}d</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            </View>
          )}

          {/* ============================================================== */}
          {/* MODULE 3: FACILITY TRANSFER FLOWS & EXIT OUTCOMES               */}
          {/* ============================================================== */}
          {showFlows && (
            <View style={styles.sectionCard}>
              <View style={styles.sectionHeader}>
                <View style={{ flex: 1, minWidth: 220 }}>
                  <Text style={styles.sectionTitle}>3. Facility Transfer Flows & Exit Outcomes</Text>
                  <Text style={styles.sectionSub}>
                    Physical facility transfers (Came From → GCJ → Sent To) separated from structured Exit Outcomes and destination notes. Click any bar, facility, or flow pair to drill down.
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  {filter.custodyStatus === 'current' &&
                    summary.facilityFlows.topDestinations.length === 0 &&
                    (summary.facilityFlows.attributedExitCount || 0) === 0 && (
                      <TouchableOpacity
                        style={{
                          backgroundColor: theme.accentTint,
                          borderColor: theme.accentBorder,
                          borderWidth: 1,
                          borderRadius: 8,
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                        }}
                        onPress={() => setFilter(prev => ({ ...prev, custodyStatus: 'all' }))}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '700', color: theme.primaryText }}>
                          ℹ️ Exits apply to departed stays — View All Stays →
                        </Text>
                      </TouchableOpacity>
                    )}
                  {(summary.facilityFlows.unmappedOriginCount || 0) > 0 && (
                    <TouchableOpacity
                      style={{
                        backgroundColor: theme.warningBg,
                        borderColor: theme.warningBorder,
                        borderWidth: 1,
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                      }}
                      onPress={() =>
                        openDrilldown('Unmapped Origin Notes', { unmappedOrigin: true })
                      }
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: theme.warningText }}>
                        ⚠️ {(summary.facilityFlows.unmappedOriginCount || 0).toLocaleString()} Unmapped Origin Stay(s)
                      </Text>
                    </TouchableOpacity>
                  )}
                  {(summary.facilityFlows.unmappedDestinationCount || 0) > 0 && (
                    <TouchableOpacity
                      style={{
                        backgroundColor: theme.warningBg,
                        borderColor: theme.warningBorder,
                        borderWidth: 1,
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                      }}
                      onPress={() =>
                        openDrilldown('Unmapped Destination Notes', { unmappedDestination: true })
                      }
                    >
                      <Text style={{ fontSize: 12, fontWeight: '700', color: theme.warningText }}>
                        ⚠️ {(summary.facilityFlows.unmappedDestinationCount || 0).toLocaleString()} Unmapped Dest Stay(s)
                      </Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    style={{
                      backgroundColor: theme.accentTint,
                      borderColor: theme.accentBorder,
                      borderWidth: 1,
                      borderRadius: 8,
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                    }}
                    onPress={() => {
                      setCleanupInitialTab(
                        (summary.facilityFlows.unmappedDestinationCount || 0) > 0
                          ? 'unmapped'
                          : (summary.facilityFlows.unmappedOriginCount || 0) > 0
                            ? 'origins'
                            : 'facilities'
                      );
                      setCleanupModalVisible(true);
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: theme.primaryText }}>
                      🏷️ Clean Up Facilities
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              {/* Exit Outcomes Breakdown */}
              <View style={[styles.subCard, { marginBottom: 14 }]}>
                <View style={[styles.sectionHeader, { marginBottom: 8 }]}>
                  <Text style={styles.subCardTitle}>🏷️ Exit Outcomes Breakdown</Text>
                  <Text style={styles.listRowSub}>
                    {(summary.facilityFlows.attributedExitCount || 0).toLocaleString()} stay(s) with an attributed exit outcome
                  </Text>
                </View>
                {!summary.facilityFlows.exitOutcomes || summary.facilityFlows.exitOutcomes.length === 0 ? (
                  <Text style={styles.emptyText}>
                    No attributed exit outcomes recorded for the current filters.
                  </Text>
                ) : (
                  <View style={{ gap: 8 }}>
                    {summary.facilityFlows.exitOutcomes.map(item => {
                      const barColor =
                        item.outcome === 'Transferred'
                          ? theme.chartPalette[0]
                          : item.outcome === 'Released / Bond'
                            ? '#16a34a'
                            : item.outcome === 'Removed / Deported'
                              ? '#dc2626'
                              : item.outcome === 'Voluntary Departure'
                                ? '#d97706'
                                : theme.chartPalette[2];
                      return (
                        <TouchableOpacity
                          key={item.outcome}
                          style={{ gap: 4 }}
                          onPress={() =>
                            openDrilldown(`Exit Outcome: ${item.outcome}`, { exitOutcome: item.outcome })
                          }
                        >
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                            <Text style={styles.listRowTitle}>{item.outcome}</Text>
                            <Text style={styles.listRowSub}>
                              {item.count.toLocaleString()} ({item.percentage}%)
                            </Text>
                          </View>
                          <View style={{ height: 8, backgroundColor: theme.surfaceSubtle, borderRadius: 4, overflow: 'hidden' }}>
                            <View
                              style={{
                                width: `${Math.max(item.percentage, item.count > 0 ? 2 : 0)}%` as any,
                                height: 8,
                                backgroundColor: barColor,
                                borderRadius: 4,
                              }}
                            />
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                )}
              </View>

              {/* Card E: Facility Capacity Coverage & Sort Toggle */}
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                <Text style={styles.listRowSub}>
                  {summary.facilityFlows.capacityCoverage
                    ? `Public Max Capacity recorded for ${summary.facilityFlows.capacityCoverage.originsWithCapacity}/${summary.facilityFlows.capacityCoverage.originsTotal} origin & ${summary.facilityFlows.capacityCoverage.destinationsWithCapacity}/${summary.facilityFlows.capacityCoverage.destinationsTotal} destination facilities in cohort.`
                    : 'Canonical facility flows'}
                </Text>
                <View style={styles.segmentedControl}>
                  <TouchableOpacity
                    style={[styles.segBtn, facilityFlowSort === 'transfers' && styles.segBtnActive]}
                    onPress={() => setFacilityFlowSort('transfers')}
                  >
                    <Text style={[styles.segBtnText, facilityFlowSort === 'transfers' && styles.segBtnTextActive]}>
                      By Transfers
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.segBtn, facilityFlowSort === 'capacity' && styles.segBtnActive]}
                    onPress={() => setFacilityFlowSort('capacity')}
                  >
                    <Text style={[styles.segBtnText, facilityFlowSort === 'capacity' && styles.segBtnTextActive]}>
                      By Max Capacity
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              <View style={styles.threeColGrid}>
                {/* Origin Facilities */}
                <View style={styles.subCard}>
                  <Text style={styles.subCardTitle}>⬅️ Top Origin Facilities (Came From)</Text>
                  {sortedTopOrigins.length === 0 ? (
                    <Text style={styles.emptyText}>No origin facilities recorded for the current filters.</Text>
                  ) : (
                    sortedTopOrigins.map(item => (
                      <View key={item.facility} style={styles.listRow}>
                        <View style={{ flex: 1, paddingRight: 8 }}>
                          <TouchableOpacity
                            onPress={() => openDrilldown(`Came From: ${item.facility}`, { cameFrom: item.facility })}
                            activeOpacity={0.7}
                          >
                            <Text style={styles.listRowTitle} numberOfLines={1}>{item.facility}</Text>
                          </TouchableOpacity>
                          {(item.avgDaysPrior !== null || item.maxCapacity != null || (item.withNoteCount || 0) > 0) && (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 2 }}>
                              {item.avgDaysPrior !== null && (
                                <Text style={styles.listRowSub}>Avg prior: {item.avgDaysPrior}d</Text>
                              )}
                              {item.maxCapacity != null && (
                                <Text style={styles.listRowSub}>Max cap: {item.maxCapacity.toLocaleString()}</Text>
                              )}
                              {(item.withNoteCount || 0) > 0 && (
                                <TouchableOpacity
                                  style={[styles.noteFilterPill, { backgroundColor: theme.accentTint, borderColor: theme.accentBorder }]}
                                  onPress={() =>
                                    openDrilldown(
                                      `Came From: ${item.facility} (with notes)`,
                                      { cameFrom: item.facility, hasCameFromNote: true },
                                      1,
                                      undefined,
                                      'came_from_note',
                                      'asc'
                                    )
                                  }
                                  activeOpacity={0.7}
                                >
                                  <Text style={[styles.noteFilterPillText, { color: theme.primaryText }]}>
                                    📝 {item.withNoteCount} with note
                                  </Text>
                                </TouchableOpacity>
                              )}
                            </View>
                          )}
                        </View>
                        <TouchableOpacity
                          onPress={() => openDrilldown(`Came From: ${item.facility}`, { cameFrom: item.facility })}
                          activeOpacity={0.7}
                        >
                          <Text style={styles.listRowBadge}>{item.count.toLocaleString()}</Text>
                        </TouchableOpacity>
                      </View>
                    ))
                  )}
                </View>

                {/* Destination Facilities */}
                <View style={styles.subCard}>
                  <Text style={styles.subCardTitle}>➡️ Top Destination Facilities (Sent To)</Text>
                  {sortedTopDestinations.length === 0 ? (
                    <Text style={styles.emptyText}>No destination facilities recorded for the current filters.</Text>
                  ) : (
                    sortedTopDestinations.map(item => (
                      <View key={item.facility} style={styles.listRow}>
                        <View style={{ flex: 1, paddingRight: 8 }}>
                          <TouchableOpacity
                            onPress={() => openDrilldown(`Sent To: ${item.facility}`, { sentTo: item.facility })}
                            activeOpacity={0.7}
                          >
                            <Text style={styles.listRowTitle} numberOfLines={1}>
                              {item.facility}
                            </Text>
                          </TouchableOpacity>
                          {(item.maxCapacity != null || (item.withNoteCount || 0) > 0) && (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 2 }}>
                              {item.maxCapacity != null && (
                                <Text style={styles.listRowSub}>Max cap: {item.maxCapacity.toLocaleString()}</Text>
                              )}
                              {(item.withNoteCount || 0) > 0 && (
                                <TouchableOpacity
                                  style={[styles.noteFilterPill, { backgroundColor: theme.accentTint, borderColor: theme.accentBorder }]}
                                  onPress={() =>
                                    openDrilldown(
                                      `Sent To: ${item.facility} (with notes)`,
                                      { sentTo: item.facility, hasSentToNote: true },
                                      1,
                                      undefined,
                                      'sent_to_note',
                                      'asc'
                                    )
                                  }
                                  activeOpacity={0.7}
                                >
                                  <Text style={[styles.noteFilterPillText, { color: theme.primaryText }]}>
                                    📝 {item.withNoteCount} with note
                                  </Text>
                                </TouchableOpacity>
                              )}
                            </View>
                          )}
                        </View>
                        <TouchableOpacity
                          onPress={() => openDrilldown(`Sent To: ${item.facility}`, { sentTo: item.facility })}
                          activeOpacity={0.7}
                        >
                          <Text style={styles.listRowBadge}>{item.count.toLocaleString()}</Text>
                        </TouchableOpacity>
                      </View>
                    ))
                  )}
                </View>

                {/* Origin -> Destination Flow Pairs */}
                <View style={styles.subCard}>
                  <Text style={styles.subCardTitle}>🔀 Top Origin → Destination Pairs</Text>
                  {summary.facilityFlows.topPairs.length === 0 ? (
                    <Text style={styles.emptyText}>No paired origin → destination transfers for the current filters.</Text>
                  ) : (
                    summary.facilityFlows.topPairs.map(pair => (
                      <TouchableOpacity
                        key={`${pair.from}->${pair.to}`}
                        style={styles.listRow}
                        onPress={() =>
                          openDrilldown(`Transfer: ${pair.from} → ${pair.to}`, {
                            cameFrom: pair.from,
                            sentTo: pair.to
                          })
                        }
                      >
                        <Text style={[styles.listRowTitle, { flex: 1, paddingRight: 8 }]} numberOfLines={2}>
                          {pair.from} <Text style={{ color: theme.primaryText }}>→</Text> {pair.to}
                        </Text>
                        <Text style={styles.listRowBadge}>{pair.count.toLocaleString()}</Text>
                      </TouchableOpacity>
                    ))
                  )}
                </View>
              </View>
            </View>
          )}

          {/* ============================================================== */}
          {/* MODULE 4: LEGAL OUTCOMES, CHARGES & HABEAS BREAKDOWN            */}
          {/* ============================================================== */}
          {showLegal && (
            <View style={styles.sectionCard}>
              <Text style={styles.sectionTitle}>4. Legal Outcomes, Charges & Habeas Breakdown</Text>
              <Text style={styles.sectionSub}>
                Charge rates by agency, top recorded offenses, judge order outcomes, and habeas corpus stay comparisons.
              </Text>

              <View style={styles.twoColGrid}>
                {/* Charged vs Uncharged by Delivering Agency */}
                <View style={styles.subCard}>
                  <Text style={styles.subCardTitle}>⚖️ Charged vs. Uncharged by Agency</Text>
                  <View style={styles.splitLegendRow}>
                    <View style={styles.legendDotRow}>
                      <View style={[styles.legendDot, { backgroundColor: '#dc2626' }]} />
                      <Text style={styles.legendLabel}>
                        Charged ({summary.legalAndCharges.chargedSplit.chargedPct}%)
                      </Text>
                    </View>
                    <View style={styles.legendDotRow}>
                      <View style={[styles.legendDot, { backgroundColor: '#f59e0b' }]} />
                      <Text style={styles.legendLabel}>
                        Uncharged ({summary.legalAndCharges.chargedSplit.unchargedPct}%)
                      </Text>
                    </View>
                  </View>

                  {summary.legalAndCharges.chargedByAgency.length === 0 ? (
                    <Text style={styles.emptyText}>No agency records for the current filters.</Text>
                  ) : (
                    summary.legalAndCharges.chargedByAgency.map(ag => {
                      const chargedPct = ag.total > 0 ? (ag.charged / ag.total) * 100 : 0;
                      const unchargedPct = ag.total > 0 ? (ag.uncharged / ag.total) * 100 : 0;
                      return (
                        <TouchableOpacity
                          key={ag.agency}
                          style={styles.barRow}
                          onPress={() => openDrilldown(`Agency: ${ag.agency}`, { agency: ag.agency })}
                        >
                          <View style={styles.barRowTop}>
                            <Text style={[styles.barRowLabel, { flex: 1 }]} numberOfLines={1}>{ag.agency}</Text>
                            <Text style={styles.barRowValue}>
                              {ag.charged} chg / {ag.uncharged} unchg ({ag.unchargedPct}% unchg)
                            </Text>
                          </View>
                          <View style={styles.stackedTrack}>
                            {chargedPct > 0 && (
                              <View style={{ width: `${chargedPct}%` as any, backgroundColor: '#dc2626', height: '100%' }} />
                            )}
                            {unchargedPct > 0 && (
                              <View style={{ width: `${unchargedPct}%` as any, backgroundColor: '#f59e0b', height: '100%' }} />
                            )}
                          </View>
                        </TouchableOpacity>
                      );
                    })
                  )}
                </View>

                {/* Judge Order Outcomes & Habeas Impact */}
                <View style={styles.subCard}>
                  <Text style={styles.subCardTitle}>🏛️ Judge Order Outcomes</Text>
                  <View style={styles.miniTableHeader}>
                    <Text style={[styles.miniColWide, styles.miniHeaderText]}>Order</Text>
                    <Text style={[styles.miniColNum, styles.miniHeaderText]}>Count</Text>
                    <Text style={[styles.miniColNum, styles.miniHeaderText]}>Avg Stay</Text>
                    <Text style={[styles.miniColNum, styles.miniHeaderText]}>Avg Wait</Text>
                  </View>
                  {summary.legalAndCharges.judgeOutcomes.map(item => (
                    <TouchableOpacity
                      key={item.outcome}
                      style={styles.miniTableRow}
                      onPress={() => openDrilldown(`Judge Order: ${item.outcome}`, { judgeOrdered: item.outcome })}
                    >
                      <Text style={[styles.miniColWide, styles.miniRowText]} numberOfLines={1}>
                        {item.outcome} ({item.percentage}%)
                      </Text>
                      <Text style={styles.miniColNum}>{item.count.toLocaleString()}</Text>
                      <Text style={styles.miniColNum}>{item.avgStayDays !== null ? `${item.avgStayDays}d` : '—'}</Text>
                      <Text style={styles.miniColNum}>{item.avgWaitDays !== null ? `${item.avgWaitDays}d` : '—'}</Text>
                    </TouchableOpacity>
                  ))}

                  <View style={styles.miniDivider} />
                  <Text style={[styles.subCardTitle, { marginTop: 6 }]}>📜 Habeas Notes Comparison</Text>
                  <View style={styles.habeasCompareRow}>
                    <TouchableOpacity
                      style={[styles.habeasBox, { borderColor: theme.purpleBorder, backgroundColor: theme.purpleBg }]}
                      onPress={() => openDrilldown('With Habeas Notes', { habeasStatus: 'yes' })}
                    >
                      <Text style={[styles.habeasBoxTitle, { color: theme.purpleText }]}>With Habeas Notes</Text>
                      <Text style={styles.habeasBoxBig}>
                        {summary.legalAndCharges.habeasImpact.withHabeas.count.toLocaleString()}
                        <Text style={styles.habeasBoxPct}> ({summary.legalAndCharges.habeasImpact.withHabeas.percentage}%)</Text>
                      </Text>
                      <Text style={styles.habeasBoxMeta}>
                        Med stay: {summary.legalAndCharges.habeasImpact.withHabeas.medianStayDays}d • Mean: {summary.legalAndCharges.habeasImpact.withHabeas.meanStayDays}d
                      </Text>
                      <Text style={styles.habeasBoxMeta}>
                        Still in custody: {summary.legalAndCharges.habeasImpact.withHabeas.activePct}%
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[styles.habeasBox, { borderColor: theme.borderMuted, backgroundColor: theme.surfaceSubtle }]}
                      onPress={() => openDrilldown('Without Habeas Notes', { habeasStatus: 'no' })}
                    >
                      <Text style={[styles.habeasBoxTitle, { color: theme.textSecondary }]}>Without Habeas Notes</Text>
                      <Text style={styles.habeasBoxBig}>
                        {summary.legalAndCharges.habeasImpact.withoutHabeas.count.toLocaleString()}
                        <Text style={styles.habeasBoxPct}> ({summary.legalAndCharges.habeasImpact.withoutHabeas.percentage}%)</Text>
                      </Text>
                      <Text style={styles.habeasBoxMeta}>
                        Med stay: {summary.legalAndCharges.habeasImpact.withoutHabeas.medianStayDays}d • Mean: {summary.legalAndCharges.habeasImpact.withoutHabeas.meanStayDays}d
                      </Text>
                      <Text style={styles.habeasBoxMeta}>
                        Still in custody: {summary.legalAndCharges.habeasImpact.withoutHabeas.activePct}%
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>

              {/* Card B: Active Post-Decision Bottleneck Watchlist */}
              {summary.legalAndCharges.postDecisionBottleneck && (
                <View style={[styles.subCard, { marginTop: 14 }]}>
                  <View style={[styles.sectionHeader, { marginBottom: 8 }]}>
                    <View style={{ flex: 1, minWidth: 220 }}>
                      <Text style={styles.subCardTitle}>⏱️ Post-Decision Bottleneck Watchlist (In Custody)</Text>
                      <Text style={styles.listRowSub}>
                        Currently in-custody detainees already past a judge decision date (Module 2 covers departed stays only). Click any bucket to inspect.
                      </Text>
                    </View>
                    {summary.legalAndCharges.postDecisionBottleneck.over30DaysCount > 0 && (
                      <TouchableOpacity
                        style={{
                          backgroundColor: theme.dangerBg,
                          borderColor: theme.dangerBorder,
                          borderWidth: 1,
                          borderRadius: 8,
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                        }}
                        onPress={() =>
                          openDrilldown('In Custody > 30 Days Past Decision Date', { postDecisionWaitBucket: '31d+' })
                        }
                      >
                        <Text style={{ fontSize: 12, fontWeight: '700', color: theme.dangerText }}>
                          ⚠️ {summary.legalAndCharges.postDecisionBottleneck.over30DaysCount.toLocaleString()} Waiting &gt; 30d ({summary.legalAndCharges.postDecisionBottleneck.over60DaysCount.toLocaleString()} &gt; 60d
                          {(summary.legalAndCharges.postDecisionBottleneck.over180DaysCount || 0) > 0
                            ? `, ${(summary.legalAndCharges.postDecisionBottleneck.over180DaysCount || 0).toLocaleString()} > 180d`
                            : ''}
                          {(summary.legalAndCharges.postDecisionBottleneck.over365DaysCount || 0) > 0
                            ? `, ${(summary.legalAndCharges.postDecisionBottleneck.over365DaysCount || 0).toLocaleString()} > 365d`
                            : ''}
                          )
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  {summary.legalAndCharges.postDecisionBottleneck.totalWaiting === 0 ? (
                    <Text style={styles.emptyText}>
                      No currently in-custody detainees with a recorded past decision date in the current filters.
                    </Text>
                  ) : (
                    <View style={styles.twoColGrid}>
                      <View style={{ flex: 1, minWidth: 240, gap: 8 }}>
                        {summary.legalAndCharges.postDecisionBottleneck.buckets.map(b => {
                          const barColor =
                            b.label === '365d+'
                              ? (theme.isDark ? '#f43f5e' : '#7f1d1d')
                              : b.label === '271–365d'
                                ? '#b91c1c'
                                : b.label === '181–270d'
                                  ? '#dc2626'
                                  : b.label === '91–180d'
                                    ? '#ef4444'
                                    : b.label === '61–90d'
                                      ? '#ea580c'
                                      : b.label === '31–60d'
                                        ? '#d97706'
                                        : b.label === '15–30d'
                                          ? theme.chartPalette[1]
                                          : theme.chartPalette[0];
                          return (
                            <TouchableOpacity
                              key={b.label}
                              disabled={b.count === 0}
                              onPress={() =>
                                openDrilldown(`Post-Decision Wait (Active): ${b.label}`, { postDecisionWaitBucket: b.label })
                              }
                              style={{ gap: 4 }}
                            >
                              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                                <Text style={styles.listRowTitle}>{b.label}</Text>
                                <Text style={styles.listRowSub}>
                                  {b.count.toLocaleString()} ({b.percentage}%)
                                </Text>
                              </View>
                              <View style={{ height: 8, backgroundColor: theme.surfaceSubtle, borderRadius: 4, overflow: 'hidden' }}>
                                <View
                                  style={{
                                    width: `${Math.max(b.percentage, b.count > 0 ? 2 : 0)}%` as any,
                                    height: 8,
                                    backgroundColor: barColor,
                                    borderRadius: 4,
                                  }}
                                />
                              </View>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                      <View style={{ flex: 1, minWidth: 240, gap: 6 }}>
                        <Text style={[styles.listRowSub, { fontWeight: '700', marginBottom: 2 }]}>
                          By Judge Order Outcome
                        </Text>
                        {summary.legalAndCharges.postDecisionBottleneck.byJudgeOrder.map(j => (
                          <TouchableOpacity
                            key={j.outcome}
                            style={styles.listRow}
                            onPress={() =>
                              openDrilldown(`Post-Decision Waiting (${j.outcome})`, {
                                judgeOrdered: j.outcome,
                                postDecisionWaitBucket: j.over30Days > 0 ? '31d+' : undefined,
                              })
                            }
                          >
                            <View style={{ flex: 1, paddingRight: 8 }}>
                              <Text style={styles.listRowTitle}>{j.outcome}</Text>
                              <Text style={styles.listRowSub}>
                                Avg waiting: {j.avgWaitDays}d{j.over30Days > 0 ? ` • ${j.over30Days} over 30d` : ''}
                              </Text>
                            </View>
                            <Text style={styles.listRowBadge}>{j.count.toLocaleString()}</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    </View>
                  )}
                </View>
              )}

              {/* Top 12 Recorded Charges */}
              <View style={[styles.subCard, { marginTop: 14 }]}>
                <Text style={styles.subCardTitle}>📋 Top Recorded Charges (Click to Drill Down)</Text>
                {summary.legalAndCharges.topCharges.length === 0 ? (
                  <Text style={styles.emptyText}>No formal charges recorded for the current filters.</Text>
                ) : (
                  <View style={styles.chargesGrid}>
                    {summary.legalAndCharges.topCharges.map(item => (
                      <TouchableOpacity
                        key={item.charge}
                        style={styles.chargeRowCard}
                        onPress={() => openDrilldown(`Charge: ${item.charge}`, { charge: item.charge })}
                      >
                        <Text style={styles.chargeRowText} numberOfLines={2}>{item.charge}</Text>
                        <Text style={styles.listRowBadge}>{item.count.toLocaleString()}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                )}
              </View>
            </View>
          )}

          {/* ============================================================== */}
          {/* MODULE 5: HISTORICAL CENSUS, NET-FLOW & PERIOD COMPARISON       */}
          {/* ============================================================== */}
          {showTimeSeries && (
            <View style={styles.sectionCard}>
              <View style={styles.sectionHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.sectionTitle}>5. Historical Census, Net-Flow & Period Comparison</Text>
                  <Text style={styles.sectionSub}>
                    Uses its own Date Range across all custody states (global sub-filters like Country, Agency, Facility, Charges, Penpal, and Habeas still apply). Active custody headcount is stitched with aggregate_rollups for purged windows.
                  </Text>
                </View>
                {tsLoading && <ActivityIndicator size="small" color={theme.primaryText} />}
              </View>

              {/* Time-Series Controls */}
              <View style={styles.tsControlBar}>
                <View style={styles.segmentedControl}>
                  {(['day', 'week', 'month'] as const).map(g => (
                    <TouchableOpacity
                      key={g}
                      style={[styles.segBtn, tsGranularity === g && styles.segBtnActive]}
                      onPress={() => setTsGranularity(g)}
                    >
                      <Text style={[styles.segBtnText, tsGranularity === g && styles.segBtnTextActive]}>
                        {g.charAt(0).toUpperCase() + g.slice(1)}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <View style={styles.dateRow}>
                  <View style={styles.compactDateField}>
                    <Text style={styles.filterFieldLabel}>Start Date</Text>
                    <DatePickerInput
                      value={tsStartDate}
                      onChange={val => val && setTsStartDate(val)}
                      placeholder="Start"
                      compact
                      allowClear={false}
                      title="Time Series Start Date"
                      style={{ width: 160 }}
                    />
                  </View>
                  <View style={styles.compactDateField}>
                    <Text style={styles.filterFieldLabel}>End Date</Text>
                    <DatePickerInput
                      value={tsEndDate}
                      onChange={val => val && setTsEndDate(val)}
                      placeholder="End"
                      compact
                      allowClear={false}
                      title="Time Series End Date"
                      style={{ width: 160 }}
                    />
                  </View>
                </View>

                <View style={styles.presetRow}>
                  {[
                    { label: '3M', days: 90, gran: 'week' as TimeSeriesGranularity },
                    { label: '6M', days: 180, gran: 'month' as TimeSeriesGranularity },
                    { label: '1Y', days: 365, gran: 'month' as TimeSeriesGranularity },
                    { label: '2Y', days: 730, gran: 'month' as TimeSeriesGranularity },
                    { label: '3Y', days: 1095, gran: 'month' as TimeSeriesGranularity }
                  ].map(p => (
                    <TouchableOpacity
                      key={p.label}
                      style={styles.presetChip}
                      onPress={() => {
                        setTsEndDate(isoDateDaysAgo(0));
                        setTsStartDate(isoDateDaysAgo(p.days));
                        setTsGranularity(p.gran);
                      }}
                    >
                      <Text style={styles.presetChipText}>{p.label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              {timeSeries && (
                <>
                  {/* Time-Series Headline KPIs */}
                  <View style={styles.percentileGrid}>
                    <View style={[styles.percentileCard, { borderTopColor: '#dc2626' }]}>
                      <Text style={styles.percentileTitle}>Peak Active Census</Text>
                      <Text style={styles.percentileMain}>{timeSeries.summary.peakCensus.toLocaleString()}</Text>
                      <Text style={styles.percentileCount}>Peak in {timeSeries.summary.peakBucketLabel} • Avg {timeSeries.summary.avgCensus}</Text>
                    </View>
                    <View style={[styles.percentileCard, { borderTopColor: theme.chartPalette[0] }]}>
                      <Text style={styles.percentileTitle}>Total Bookings (+In)</Text>
                      <Text style={styles.percentileMain}>{timeSeries.summary.totalBookings.toLocaleString()}</Text>
                      <Text style={styles.percentileCount}>{timeSeries.startDate} → {timeSeries.endDate}</Text>
                    </View>
                    <View style={[styles.percentileCard, { borderTopColor: '#059669' }]}>
                      <Text style={styles.percentileTitle}>Total Departures (-Out)</Text>
                      <Text style={styles.percentileMain}>{timeSeries.summary.totalDepartures.toLocaleString()}</Text>
                      <Text style={styles.percentileCount}>
                        Net Flow: {timeSeries.summary.totalNetFlow >= 0 ? `+${timeSeries.summary.totalNetFlow}` : timeSeries.summary.totalNetFlow}
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={[styles.percentileCard, { borderTopColor: '#7c3aed' }]}
                      onPress={() =>
                        openDrilldown(
                          `Repeat-Booked Detainees (${timeSeries.startDate} → ${timeSeries.endDate})`,
                          { bookRangeStart: timeSeries.startDate, bookRangeEnd: timeSeries.endDate, repeatOnly: true },
                          1,
                          historicalAllFilter
                        )
                      }
                    >
                      <Text style={styles.percentileTitle}>Repeat Bookings (Returnees)</Text>
                      <Text style={styles.percentileMain}>
                        {timeSeries.summary.repeatBookingRatePct}%
                        <Text style={styles.percentileMainSub}> ({timeSeries.summary.repeatBookingsCount})</Text>
                      </Text>
                      <Text style={styles.percentileCount}>
                        {timeSeries.summary.distinctReturnees} returnees
                        {timeSeries.summary.medianDaysBetweenStays !== null
                          ? ` • Med ${timeSeries.summary.medianDaysBetweenStays}d gap`
                          : ''}
                      </Text>
                    </TouchableOpacity>
                  </View>

                  {/* Active Custody Census Line Chart */}
                  {(() => {
                    const hasTsSubFilters = Boolean(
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
                    const homeCap = timeSeries.summary.homeFacilityCapacity;
                    const isPeakOverCap = Boolean(homeCap && !hasTsSubFilters && (homeCap.peakOverCapacityBy ?? 0) > 0);
                    const isPeakNearCap = Boolean(homeCap && !hasTsSubFilters && !isPeakOverCap && homeCap.peakUtilizationPct >= 90);
                    const overBuckets = homeCap?.overCapacityBucketCount ?? 0;
                    return (
                      <View style={[styles.subCard, styles.subCardStacked, { marginBottom: 14 }]}>
                        <View style={styles.sectionHeader}>
                          <Text style={styles.subCardTitle}>📈 Active Custody Census Over Time</Text>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                            {homeCap && (
                              <View
                                style={{
                                  backgroundColor: isPeakOverCap
                                    ? theme.dangerBgStrong
                                    : isPeakNearCap
                                      ? theme.warningBg
                                      : theme.accentTint,
                                  borderColor: isPeakOverCap
                                    ? theme.dangerBorder
                                    : isPeakNearCap
                                      ? theme.warningBorder
                                      : theme.accentBorder,
                                  borderWidth: 1,
                                  borderRadius: 8,
                                  paddingHorizontal: 9,
                                  paddingVertical: 4,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 11,
                                    fontWeight: '700',
                                    color: isPeakOverCap
                                      ? theme.dangerText
                                      : isPeakNearCap
                                        ? theme.warningText
                                        : theme.primaryText,
                                  }}
                                >
                                  {isPeakOverCap ? '🚨 ' : '🏠 '}
                                  {homeCap.facilityName} Cap: {homeCap.maxCapacity.toLocaleString()}
                                  {isPeakOverCap
                                    ? ` • OVER CAP (+${(homeCap.peakOverCapacityBy ?? 0).toLocaleString()} peak, ${homeCap.peakUtilizationPct}%${overBuckets > 0 ? `, ${overBuckets} ${tsGranularity}(s) over` : ''})`
                                    : ` (Peak ${homeCap.peakUtilizationPct}%${hasTsSubFilters ? ' • filtered subset' : ''})`}
                                </Text>
                              </View>
                            )}
                            {!hasTsSubFilters && homeCap && (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <View
                                  style={{
                                    width: 18,
                                    height: 0,
                                    borderTopWidth: 2,
                                    borderStyle: 'dashed',
                                    borderColor: isDark ? '#f87171' : '#dc2626',
                                  }}
                                />
                                <Text
                                  style={{
                                    fontSize: 11,
                                    fontWeight: '700',
                                    color: isDark ? '#f87171' : '#dc2626',
                                  }}
                                >
                                  Capacity: {homeCap.maxCapacity.toLocaleString()}
                                </Text>
                              </View>
                            )}
                            {timeSeries.sourceBreakdown.rollupBuckets > 0 && (
                              <Text style={styles.rollupNotice}>
                                Includes {timeSeries.sourceBreakdown.rollupBuckets} historical rollup snapshot bucket(s)
                              </Text>
                            )}
                          </View>
                        </View>
                        <LineChart
                          data={censusChartPoints}
                          strokeColor="#dc2626"
                          height={205}
                          valueSuffix=""
                          referenceLineValue={!hasTsSubFilters && homeCap ? homeCap.maxCapacity : null}
                        />
                      </View>
                    );
                  })()}

                  {/* Bookings vs. Departures Net-Flow Table */}
                  <View style={[styles.subCard, styles.subCardStacked, { marginBottom: 14 }]}>
                    <View style={styles.sectionHeader}>
                      <Text style={styles.subCardTitle}>🔄 Bookings vs. Departures (Net Flow by {tsGranularity})</Text>
                      <View style={styles.splitLegendRow}>
                        <View style={styles.legendDotRow}>
                          <View style={[styles.legendDot, { backgroundColor: theme.chartPalette[0] }]} />
                          <Text style={styles.legendLabel}>Bookings (+In)</Text>
                        </View>
                        <View style={styles.legendDotRow}>
                          <View style={[styles.legendDot, { backgroundColor: '#dc2626' }]} />
                          <Text style={styles.legendLabel}>Departures (-Out)</Text>
                        </View>
                      </View>
                    </View>
                    <View style={styles.miniTableHeader}>
                      <Text style={[styles.tsColPeriod, styles.miniHeaderText]}>Period</Text>
                      <Text style={[styles.tsColBars, styles.miniHeaderText]}>Volume (In vs Out)</Text>
                      <Text style={[styles.tsColNum, styles.miniHeaderText]}>In</Text>
                      <Text style={[styles.tsColNum, styles.miniHeaderText]}>Out</Text>
                      <Text style={[styles.tsColNum, styles.miniHeaderText]}>Net</Text>
                      <Text style={[styles.tsColNum, styles.miniHeaderText]}>Census</Text>
                    </View>
                    <ScrollView style={{ maxHeight: 280 }} nestedScrollEnabled>
                      {[...timeSeries.series].reverse().map(pt => (
                        <View key={pt.bucketKey} style={styles.miniTableRow}>
                          <Text style={[styles.tsColPeriod, styles.miniRowBold]}>
                            {pt.label}{pt.source === 'rollup' ? ' *' : ''}
                          </Text>
                          <View style={styles.tsColBars}>
                            <View style={styles.dualBarTrack}>
                              <View
                                style={{
                                  width: `${Math.max(pt.bookings > 0 ? 3 : 0, (pt.bookings / maxFlowBar) * 100)}%` as any,
                                  height: 6,
                                  backgroundColor: theme.chartPalette[0],
                                  borderRadius: 3
                                }}
                              />
                            </View>
                            <View style={[styles.dualBarTrack, { marginTop: 3 }]}>
                              <View
                                style={{
                                  width: `${Math.max(pt.departures > 0 ? 3 : 0, (pt.departures / maxFlowBar) * 100)}%` as any,
                                  height: 6,
                                  backgroundColor: '#dc2626',
                                  borderRadius: 3
                                }}
                              />
                            </View>
                          </View>
                          <TouchableOpacity
                            style={styles.tsColNumBtn}
                            disabled={pt.bookings === 0 || pt.source === 'rollup'}
                            onPress={() =>
                              openDrilldown(
                                `Bookings in ${pt.label} (${pt.bucketStart} → ${pt.bucketEnd})`,
                                { bookRangeStart: pt.bucketStart, bookRangeEnd: pt.bucketEnd },
                                1,
                                historicalAllFilter
                              )
                            }
                          >
                            <Text style={[styles.tsColNumText, pt.bookings > 0 && pt.source === 'live' && styles.tsLinkNum]}>
                              +{pt.bookings}
                            </Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={styles.tsColNumBtn}
                            disabled={pt.departures === 0 || pt.source === 'rollup'}
                            onPress={() =>
                              openDrilldown(
                                `Departures in ${pt.label} (${pt.bucketStart} → ${pt.bucketEnd})`,
                                { departRangeStart: pt.bucketStart, departRangeEnd: pt.bucketEnd },
                                1,
                                historicalAllFilter
                              )
                            }
                          >
                            <Text style={[styles.tsColNumText, pt.departures > 0 && pt.source === 'live' && styles.tsLinkNumRed]}>
                              -{pt.departures}
                            </Text>
                          </TouchableOpacity>
                          <Text
                            style={[
                              styles.tsColNum,
                              { color: pt.netFlow > 0 ? theme.dangerText : pt.netFlow < 0 ? theme.successText : theme.textMuted }
                            ]}
                          >
                            {pt.netFlow > 0 ? `+${pt.netFlow}` : pt.netFlow}
                          </Text>
                          <Text style={styles.tsColNum}>{pt.activeCensus.toLocaleString()}</Text>
                        </View>
                      ))}
                    </ScrollView>
                  </View>

                  {/* Card C: Exit Outcomes Over Time (Stacked Trend by Period) */}
                  <View style={[styles.subCard, styles.subCardStacked, { marginBottom: 14 }]}>
                    <View style={styles.sectionHeader}>
                      <View>
                        <Text style={styles.subCardTitle}>🏷️ Exit Outcomes Over Time (by {tsGranularity})</Text>
                        <Text style={styles.listRowSub}>
                          Departure breakdown per period. Click any period row to inspect departures.
                        </Text>
                      </View>
                      <View style={styles.splitLegendRow}>
                        {[
                          { label: 'Transferred', color: theme.chartPalette[0] },
                          { label: 'Released / Bond', color: '#16a34a' },
                          { label: 'Removed / Deported', color: '#dc2626' },
                          { label: 'Voluntary Departure', color: '#d97706' },
                          { label: 'Other', color: theme.chartPalette[2] },
                          { label: 'Unattributed', color: theme.borderMuted },
                        ].map(item => (
                          <View key={item.label} style={styles.legendDotRow}>
                            <View style={[styles.legendDot, { backgroundColor: item.color }]} />
                            <Text style={styles.legendLabel}>{item.label}</Text>
                          </View>
                        ))}
                      </View>
                    </View>

                    {timeSeries.summary.totalDepartures === 0 ? (
                      <Text style={styles.emptyText}>No departures recorded in the selected time range.</Text>
                    ) : (
                      <ScrollView style={{ maxHeight: 240 }} nestedScrollEnabled>
                        {[...timeSeries.series]
                          .reverse()
                          .filter(pt => pt.departures > 0)
                          .map(pt => {
                            const eo = pt.exitOutcomes || {};
                            const segments = [
                              { key: 'Transferred', val: eo['Transferred'] || 0, color: theme.chartPalette[0] },
                              { key: 'Released / Bond', val: eo['Released / Bond'] || 0, color: '#16a34a' },
                              { key: 'Removed / Deported', val: eo['Removed / Deported'] || 0, color: '#dc2626' },
                              { key: 'Voluntary Departure', val: eo['Voluntary Departure'] || 0, color: '#d97706' },
                              { key: 'Other', val: eo['Other'] || 0, color: theme.chartPalette[2] },
                              { key: 'Unattributed', val: eo['Unattributed'] || 0, color: theme.borderMuted },
                            ].filter(seg => seg.val > 0);
                            const barWidthPct = Math.max(4, (pt.departures / maxFlowBar) * 100);
                            return (
                              <TouchableOpacity
                                key={`eo_${pt.bucketKey}`}
                                style={styles.miniTableRow}
                                onPress={() =>
                                  openDrilldown(
                                    `Departures in ${pt.label} (${pt.bucketStart} → ${pt.bucketEnd})`,
                                    { departRangeStart: pt.bucketStart, departRangeEnd: pt.bucketEnd },
                                    1,
                                    historicalAllFilter
                                  )
                                }
                              >
                                <Text style={[styles.tsColPeriod, styles.miniRowBold]}>{pt.label}</Text>
                                <View style={{ flex: 1, paddingHorizontal: 8 }}>
                                  <View
                                    style={{
                                      flexDirection: 'row',
                                      width: `${barWidthPct}%` as any,
                                      height: 12,
                                      borderRadius: 4,
                                      overflow: 'hidden',
                                      backgroundColor: theme.surfaceSubtle,
                                    }}
                                  >
                                    {segments.map(seg => (
                                      <View key={seg.key} style={{ flex: seg.val, backgroundColor: seg.color }} />
                                    ))}
                                  </View>
                                  <Text style={[styles.listRowSub, { marginTop: 2 }]} numberOfLines={1}>
                                    {segments.map(s => `${s.key}: ${s.val}`).join(' • ')}
                                  </Text>
                                </View>
                                <Text style={[styles.tsColNum, styles.miniRowBold]}>{pt.departures.toLocaleString()}</Text>
                              </TouchableOpacity>
                            );
                          })}
                      </ScrollView>
                    )}
                  </View>
                </>
              )}

              {/* Period-over-Period Comparison Card */}
              <View style={[styles.subCard, styles.subCardStacked]}>
                <View style={styles.sectionHeader}>
                  <View>
                    <Text style={styles.subCardTitle}>⚖️ Period-over-Period Comparison</Text>
                    <Text style={styles.listRowSub}>Compare two custom date windows side-by-side under the active filters.</Text>
                  </View>
                  <TouchableOpacity
                    style={styles.compareBtn}
                    onPress={loadComparison}
                    disabled={compareLoading}
                  >
                    <Text style={styles.compareBtnText}>{compareLoading ? 'Comparing...' : 'Run Comparison'}</Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.compareControlsRow}>
                  <View style={styles.periodBox}>
                    <Text style={styles.periodBoxTitle}>Period A (Baseline)</Text>
                    <View style={styles.dateRow}>
                      <DatePickerInput value={periodAStart} onChange={v => v && setPeriodAStart(v)} compact allowClear={false} title="Period A Start" style={{ width: 158 }} />
                      <Text style={{ alignSelf: 'center', color: theme.textMuted }}>→</Text>
                      <DatePickerInput value={periodAEnd} onChange={v => v && setPeriodAEnd(v)} compact allowClear={false} title="Period A End" style={{ width: 158 }} />
                    </View>
                  </View>
                  <View style={styles.periodBox}>
                    <Text style={[styles.periodBoxTitle, { color: theme.primaryText }]}>Period B (Comparison)</Text>
                    <View style={styles.dateRow}>
                      <DatePickerInput value={periodBStart} onChange={v => v && setPeriodBStart(v)} compact allowClear={false} title="Period B Start" style={{ width: 158 }} />
                      <Text style={{ alignSelf: 'center', color: theme.textMuted }}>→</Text>
                      <DatePickerInput value={periodBEnd} onChange={v => v && setPeriodBEnd(v)} compact allowClear={false} title="Period B End" style={{ width: 158 }} />
                    </View>
                  </View>
                </View>

                {compareResult && (
                  <View style={{ marginTop: 12 }}>
                    <View style={styles.miniTableHeader}>
                      <Text style={[styles.miniColWide, styles.miniHeaderText]}>Metric</Text>
                      <Text style={[styles.miniColNum, styles.miniHeaderText]}>Period A</Text>
                      <Text style={[styles.miniColNum, styles.miniHeaderText]}>Period B</Text>
                      <Text style={[styles.miniColNum, styles.miniHeaderText]}>Delta (B − A)</Text>
                    </View>
                    {[
                      {
                        label: 'Total Bookings',
                        a: compareResult.periodA.totalBookings.toLocaleString(),
                        b: compareResult.periodB.totalBookings.toLocaleString(),
                        delta: `${compareResult.deltas.bookingsDiff >= 0 ? '+' : ''}${compareResult.deltas.bookingsDiff}${compareResult.deltas.bookingsPct !== null ? ` (${compareResult.deltas.bookingsPct >= 0 ? '+' : ''}${compareResult.deltas.bookingsPct}%)` : ''}`,
                        raw: compareResult.deltas.bookingsDiff
                      },
                      {
                        label: 'Total Departures',
                        a: compareResult.periodA.totalDepartures.toLocaleString(),
                        b: compareResult.periodB.totalDepartures.toLocaleString(),
                        delta: `${compareResult.deltas.departuresDiff >= 0 ? '+' : ''}${compareResult.deltas.departuresDiff}${compareResult.deltas.departuresPct !== null ? ` (${compareResult.deltas.departuresPct >= 0 ? '+' : ''}${compareResult.deltas.departuresPct}%)` : ''}`,
                        raw: compareResult.deltas.departuresDiff
                      },
                      {
                        label: 'Net Flow (In − Out)',
                        a: `${compareResult.periodA.netFlow >= 0 ? '+' : ''}${compareResult.periodA.netFlow}`,
                        b: `${compareResult.periodB.netFlow >= 0 ? '+' : ''}${compareResult.periodB.netFlow}`,
                        delta: `${compareResult.deltas.netFlowDiff >= 0 ? '+' : ''}${compareResult.deltas.netFlowDiff}`,
                        raw: compareResult.deltas.netFlowDiff
                      },
                      {
                        label: 'Avg Daily Census',
                        a: String(compareResult.periodA.avgCensus),
                        b: String(compareResult.periodB.avgCensus),
                        delta: `${compareResult.deltas.avgCensusDiff >= 0 ? '+' : ''}${compareResult.deltas.avgCensusDiff}${compareResult.deltas.avgCensusPct !== null ? ` (${compareResult.deltas.avgCensusPct >= 0 ? '+' : ''}${compareResult.deltas.avgCensusPct}%)` : ''}`,
                        raw: compareResult.deltas.avgCensusDiff
                      },
                      {
                        label: 'Peak Daily Census',
                        a: compareResult.periodA.peakCensus.toLocaleString(),
                        b: compareResult.periodB.peakCensus.toLocaleString(),
                        delta: `${compareResult.deltas.peakCensusDiff >= 0 ? '+' : ''}${compareResult.deltas.peakCensusDiff}`,
                        raw: compareResult.deltas.peakCensusDiff
                      },
                      {
                        label: 'Median Stay (Booked in Period)',
                        a: `${compareResult.periodA.medianStayDays}d`,
                        b: `${compareResult.periodB.medianStayDays}d`,
                        delta: `${compareResult.deltas.medianStayDiff >= 0 ? '+' : ''}${compareResult.deltas.medianStayDiff}d`,
                        raw: compareResult.deltas.medianStayDiff
                      },
                      {
                        label: 'Uncharged Share',
                        a: `${compareResult.periodA.unchargedPct}%`,
                        b: `${compareResult.periodB.unchargedPct}%`,
                        delta: `${compareResult.deltas.unchargedPctDiff >= 0 ? '+' : ''}${compareResult.deltas.unchargedPctDiff} pts`,
                        raw: compareResult.deltas.unchargedPctDiff
                      },
                      {
                        label: 'Top Country',
                        a: compareResult.periodA.topCountry,
                        b: compareResult.periodB.topCountry,
                        delta: '—',
                        raw: 0
                      },
                      {
                        label: 'Top Delivering Agency',
                        a: compareResult.periodA.topAgency,
                        b: compareResult.periodB.topAgency,
                        delta: '—',
                        raw: 0
                      }
                    ].map(row => (
                      <View key={row.label} style={styles.miniTableRow}>
                        <Text style={[styles.miniColWide, styles.miniRowBold]}>{row.label}</Text>
                        <Text style={styles.miniColNum} numberOfLines={1}>{row.a}</Text>
                        <Text style={styles.miniColNum} numberOfLines={1}>{row.b}</Text>
                        <Text
                          style={[
                            styles.miniColNum,
                            { color: row.raw > 0 ? theme.dangerText : row.raw < 0 ? theme.successText : theme.textMuted }
                          ]}
                          numberOfLines={1}
                        >
                          {row.delta}
                        </Text>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            </View>
          )}

          {/* ============================================================== */}
          {/* MODULE 6: OUTREACH, PENPAL GROUPS & SUPPORT ANALYTICS          */}
          {/* ============================================================== */}
          {showOutreach && (
            <AnalyticsOutreachSection
              outreach={outreach}
              loading={outreachLoading}
              custodyStatus={filter.custodyStatus || 'current'}
              onOpenDrilldown={(title, slice) => openDrilldown(title, slice)}
            />
          )}
        </>
      )}

      {/* Cohort Drill-Down Modal */}
      <Modal
        visible={drilldownSlice !== null}
        animationType="slide"
        transparent
        onRequestClose={() => setDrilldownSlice(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1, paddingRight: 12 }}>
                <Text style={styles.modalTitle} numberOfLines={2}>🔍 {drilldownTitle}</Text>
                <Text style={styles.modalSub}>
                  {drilldownTotal.toLocaleString()} matching stay{drilldownTotal === 1 ? '' : 's'} (as of {summary?.asOfDate || 'today'}) — click a row to inspect full profile
                </Text>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <TouchableOpacity
                  style={[styles.closeBtn, { backgroundColor: theme.primary }]}
                  onPress={() => {
                    setExportForDrilldown(true);
                    setExportModalVisible(true);
                  }}
                >
                  <Text style={styles.closeBtnText}>⬇️ Export</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.closeBtn} onPress={() => setDrilldownSlice(null)}>
                  <Text style={styles.closeBtnText}>✕ Close</Text>
                </TouchableOpacity>
              </View>
            </View>

            {drilldownLoading ? (
              <View style={styles.modalLoading}>
                <ActivityIndicator size="large" color={theme.primaryText} />
              </View>
            ) : (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator
                style={{ flexShrink: 1 }}
                contentContainerStyle={{ flexGrow: 1, minHeight: 0 }}
              >
                <View style={{ minWidth: 1295, flex: 1, minHeight: 0 }}>
                  <View style={styles.ddHeaderRow}>
                    {DRILLDOWN_COLUMNS.map(col => {
                      const isActive = drilldownSortBy === col.key;
                      const arrow = isActive ? (drilldownSortOrder === 'asc' ? ' ▲' : ' ▼') : '';
                      return (
                        <TouchableOpacity
                          key={col.key}
                          style={[styles[col.colStyle], styles.ddHeaderCell]}
                          onPress={() => handleDrilldownSort(col.key, col.defaultOrder)}
                          activeOpacity={0.7}
                          accessibilityLabel={`Sort by ${col.label}`}
                        >
                          <Text
                            style={[styles.ddHeaderText, isActive && styles.ddHeaderTextActive]}
                            numberOfLines={1}
                          >
                            {col.label}{arrow}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  {drilldownRows.length === 0 ? (
                    <View style={styles.modalLoading}>
                      <Text style={styles.emptyText}>No matching records found.</Text>
                    </View>
                  ) : (
                    <ScrollView style={styles.modalBody}>
                      {drilldownRows.map(r => (
                        <TouchableOpacity
                          key={`${r.id}_${r.detention_id}`}
                          style={styles.ddRow}
                          onPress={() => handleOpenDetainee(r)}
                        >
                          <Text style={[styles.ddColName, styles.ddLinkText]} numberOfLines={1}>
                            {r.name || 'UNKNOWN'}
                          </Text>
                          <Text style={styles.ddColSm} numberOfLines={1}>{r.jacket_number || '—'}</Text>
                          <Text style={styles.ddColMd} numberOfLines={1}>{r.country || 'Unknown'}</Text>
                          <Text style={styles.ddColSm} numberOfLines={1}>{r.book_date_gcj || '—'}</Text>
                          <Text style={styles.ddColSm} numberOfLines={1}>
                            {!r.departure_date || ['present', 'today', 'ongoing', 'in custody', 'active', 'current'].includes(String(r.departure_date).trim().toLowerCase())
                              ? 'In Custody'
                              : r.departure_date}
                          </Text>
                          <Text style={styles.ddColXs} numberOfLines={1}>{r.days_in_gcj != null ? `${r.days_in_gcj}d` : '—'}</Text>
                          <Text style={styles.ddColMd} numberOfLines={1}>{r.came_from || '—'}</Text>
                          <Text style={styles.ddColNote} numberOfLines={2}>{r.came_from_note || '—'}</Text>
                          <Text style={styles.ddColMd} numberOfLines={1}>
                            {r.sent_to && r.exit_outcome && r.exit_outcome !== 'Transferred'
                              ? `${r.sent_to} (${r.exit_outcome})`
                              : r.sent_to || r.exit_outcome || '—'}
                          </Text>
                          <Text style={styles.ddColNote} numberOfLines={2}>{r.sent_to_note || '—'}</Text>
                          <Text style={styles.ddColMd} numberOfLines={1}>{r.judge_ordered || '—'}</Text>
                        </TouchableOpacity>
                      ))}
                    </ScrollView>
                  )}
                </View>
              </ScrollView>
            )}

            <View style={styles.modalFooter}>
              <TouchableOpacity
                style={[styles.pageBtn, drilldownPage <= 1 && styles.pageBtnDisabled]}
                disabled={drilldownPage <= 1 || drilldownLoading}
                onPress={() =>
                  drilldownSlice &&
                  openDrilldown(
                    drilldownTitle,
                    drilldownSlice,
                    drilldownPage - 1,
                    drilldownFilterOverride,
                    drilldownSortBy,
                    drilldownSortOrder
                  )
                }
              >
                <Text style={styles.pageBtnText}>‹ Prev</Text>
              </TouchableOpacity>
              <Text style={styles.pageInfo}>
                {drilldownTotal > 0
                  ? `Showing ${(drilldownPage - 1) * DRILLDOWN_PAGE_SIZE + 1}–${Math.min(
                      drilldownPage * DRILLDOWN_PAGE_SIZE,
                      drilldownTotal
                    )} of ${drilldownTotal.toLocaleString()} • Page ${drilldownPage} of ${drilldownTotalPages}`
                  : `Page ${drilldownPage} of ${drilldownTotalPages}`}
              </Text>
              <TouchableOpacity
                style={[styles.pageBtn, drilldownPage >= drilldownTotalPages && styles.pageBtnDisabled]}
                disabled={drilldownPage >= drilldownTotalPages || drilldownLoading}
                onPress={() =>
                  drilldownSlice &&
                  openDrilldown(
                    drilldownTitle,
                    drilldownSlice,
                    drilldownPage + 1,
                    drilldownFilterOverride,
                    drilldownSortBy,
                    drilldownSortOrder
                  )
                }
              >
                <Text style={styles.pageBtnText}>Next ›</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Nested Full Detainee Profile Modal */}
      <DetaineeDetailModal
        visible={detailModalVisible}
        onClose={() => setDetailModalVisible(false)}
        detainee={selectedDetainee}
        onDetaineeUpdated={() => {
          loadSummary();
          loadOutreach();
          loadTimeSeries();
          if (drilldownSlice) {
            openDrilldown(
              drilldownTitle,
              drilldownSlice,
              drilldownPage,
              drilldownFilterOverride,
              drilldownSortBy,
              drilldownSortOrder
            );
          }
          onDataChanged?.();
        }}
      />

      <DestinationCleanupModal
        visible={cleanupModalVisible}
        initialTab={cleanupInitialTab}
        isAdmin={isAdmin}
        onClose={() => setCleanupModalVisible(false)}
        onChanged={async () => {
          refreshOptions();
          await loadSummary();
          await loadTimeSeries();
          onDataChanged?.();
        }}
      />

      <AnalyticsExportModal
        visible={exportModalVisible}
        onClose={() => setExportModalVisible(false)}
        filter={exportForDrilldown && drilldownFilterOverride ? drilldownFilterOverride : filter}
        rowDim={rowDim}
        colDim={colDim}
        activeSlice={exportForDrilldown ? drilldownSlice : null}
        activeSliceTitle={exportForDrilldown ? drilldownTitle : undefined}
        sortBy={drilldownSortBy}
        sortOrder={drilldownSortOrder}
      />
    </ScrollView>
  );
}

const baseStyles = StyleSheet.create({
  container: {
    padding: 20,
    backgroundColor: '#f2fafb',
    flexGrow: 1,
  },
  headerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    marginBottom: 14,
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
    color: '#0f172a',
  },
  subtitle: {
    fontSize: 13,
    color: '#64748b',
    marginTop: 2,
  },
  filterCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginBottom: 14,
  },
  filterTopRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    gap: 12,
  },
  segmentedControl: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    backgroundColor: '#f1f5f9',
    borderRadius: 8,
    padding: 3,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 2,
  },
  segBtn: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 6,
  },
  segBtnActive: {
    backgroundColor: '#1c576d',
  },
  segBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  segBtnTextActive: {
    color: '#ffffff',
  },
  dateRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    alignItems: 'flex-end',
  },
  compactDateField: {
    gap: 3,
  },
  filterActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    alignItems: 'center',
    marginLeft: 'auto',
  },
  secondaryBtn: {
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  secondaryBtnActive: {
    backgroundColor: '#e6f8fa',
    borderColor: '#b4edf4',
  },
  secondaryBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  secondaryBtnTextActive: {
    color: '#1c576d',
  },
  resetBtn: {
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
  },
  resetBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#b91c1c',
  },
  advancedFilterGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 14,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
  },
  filterField: {
    width: 175,
    flexGrow: 1,
    maxWidth: 230,
  },
  filterFieldLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 4,
    textTransform: 'uppercase',
  },
  nativeSelectBtn: {
    height: 34,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    paddingHorizontal: 8,
    justifyContent: 'center',
  },
  nativeSelectText: {
    fontSize: 12,
    color: '#1e293b',
  },
  errorBanner: {
    backgroundColor: '#fef2f2',
    borderColor: '#fecaca',
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    marginBottom: 14,
  },
  errorBannerText: {
    color: '#b91c1c',
    fontSize: 13,
    fontWeight: '600',
  },
  kpiStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 14,
  },
  kpiCard: {
    flex: 1,
    minWidth: 180,
    backgroundColor: '#ffffff',
    borderRadius: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  kpiLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748b',
    textTransform: 'uppercase',
  },
  kpiValue: {
    fontSize: 24,
    fontWeight: '800',
    color: '#0f172a',
    marginTop: 4,
  },
  kpiSub: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
  },
  moduleTabRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 16,
  },
  modulePill: {
    paddingVertical: 7,
    paddingHorizontal: 13,
    borderRadius: 999,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  modulePillActive: {
    backgroundColor: '#0f172a',
    borderColor: '#0f172a',
  },
  modulePillText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  modulePillTextActive: {
    color: '#ffffff',
  },
  loadingCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 40,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  loadingText: {
    marginTop: 10,
    fontSize: 13,
    color: '#64748b',
  },
  sectionCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 18,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginBottom: 16,
  },
  sectionHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0f172a',
  },
  sectionSub: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
    marginBottom: 10,
  },
  pivotControlsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    gap: 12,
    marginBottom: 14,
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    alignItems: 'center',
  },
  presetChip: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 6,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  presetChipActive: {
    backgroundColor: '#fef2f2',
    borderColor: '#fca5a5',
  },
  presetChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  presetChipTextActive: {
    color: '#991b1b',
  },
  pivotTable: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    overflow: 'hidden',
  },
  pivotRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  pivotHeaderRow: {
    backgroundColor: '#0f172a',
  },
  pivotFooterRow: {
    backgroundColor: '#f1f5f9',
    borderBottomWidth: 0,
  },
  pivotRowLabelCell: {
    width: 175,
    paddingVertical: 8,
    paddingHorizontal: 10,
    justifyContent: 'center',
    borderRightWidth: 1,
    borderRightColor: '#cbd5e1',
  },
  pivotDataCell: {
    width: 96,
    paddingVertical: 8,
    paddingHorizontal: 6,
    justifyContent: 'center',
    alignItems: 'center',
    borderRightWidth: 1,
    borderRightColor: '#e2e8f0',
  },
  pivotHeaderCell: {
    borderRightColor: '#334155',
  },
  pivotTotalHeader: {
    backgroundColor: '#1e293b',
  },
  pivotHeaderText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#ffffff',
    textAlign: 'center',
  },
  pivotRowLabelText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1e293b',
  },
  pivotCellValue: {
    fontSize: 12,
    fontWeight: '700',
  },
  pivotTotalCell: {
    backgroundColor: '#f2fafb',
  },
  pivotTotalText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0f172a',
  },
  pivotGrandTotalCell: {
    backgroundColor: '#1e293b',
  },
  pivotGrandTotalText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#ffffff',
  },
  percentileGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 14,
  },
  percentileCard: {
    flex: 1,
    minWidth: 190,
    backgroundColor: '#f2fafb',
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderTopWidth: 3,
  },
  percentileTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  percentileMain: {
    fontSize: 22,
    fontWeight: '800',
    color: '#0f172a',
    marginTop: 4,
  },
  percentileMainSub: {
    fontSize: 12,
    fontWeight: '500',
    color: '#64748b',
  },
  percentileMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 6,
  },
  percentileMeta: {
    fontSize: 11,
    color: '#475569',
    fontWeight: '600',
  },
  percentileCount: {
    fontSize: 11,
    color: '#94a3b8',
    marginTop: 4,
  },
  twoColGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
  },
  threeColGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
  },
  subCard: {
    flex: 1,
    minWidth: 280,
    backgroundColor: '#ffffff',
    borderRadius: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  // For subCards stacked vertically in a column: size to content instead of
  // flex:1 (zero basis), so tall content can't overflow the parent card.
  subCardStacked: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 'auto',
    minWidth: 0,
    alignSelf: 'stretch',
    overflow: 'hidden',
  },
  subCardTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
    marginBottom: 10,
  },
  barRow: {
    marginBottom: 10,
  },
  barRowTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
    gap: 8,
  },
  barRowLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1e293b',
  },
  barRowValue: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  barTrack: {
    height: 10,
    backgroundColor: '#f1f5f9',
    borderRadius: 5,
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    borderRadius: 5,
  },
  stackedTrack: {
    height: 10,
    backgroundColor: '#f1f5f9',
    borderRadius: 5,
    overflow: 'hidden',
    flexDirection: 'row',
  },
  miniTableHeader: {
    flexDirection: 'row',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#cbd5e1',
  },
  miniHeaderText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748b',
    textTransform: 'uppercase',
  },
  miniTableRow: {
    flexDirection: 'row',
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    alignItems: 'center',
  },
  miniColWide: {
    flex: 2,
    paddingRight: 6,
  },
  miniColNum: {
    flex: 0.8,
    textAlign: 'right',
    fontSize: 12,
    color: '#334155',
    fontWeight: '600',
  },
  miniRowText: {
    fontSize: 12,
    color: '#1e293b',
  },
  miniRowBold: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0f172a',
  },
  miniDivider: {
    height: 1,
    backgroundColor: '#cbd5e1',
    marginVertical: 6,
  },
  listRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  listRowTitle: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1e293b',
  },
  listRowSub: {
    fontSize: 11,
    color: '#64748b',
  },
  listRowBadge: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1c576d',
    backgroundColor: '#e6f8fa',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    overflow: 'hidden',
  },
  splitLegendRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 16,
    marginBottom: 10,
  },
  legendDotRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  legendDot: {
    width: 10,
    height: 10,
    borderRadius: 3,
  },
  legendLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  habeasCompareRow: {
    flexDirection: 'row',
    gap: 10,
    flexWrap: 'wrap',
  },
  habeasBox: {
    flex: 1,
    minWidth: 160,
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
  habeasBoxTitle: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  habeasBoxBig: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0f172a',
    marginTop: 4,
  },
  habeasBoxPct: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
  },
  habeasBoxMeta: {
    fontSize: 11,
    color: '#475569',
    marginTop: 2,
  },
  chargesGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chargeRowCard: {
    width: '48%' as any,
    minWidth: 260,
    flexGrow: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#f2fafb',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 8,
    padding: 10,
    gap: 8,
  },
  chargeRowText: {
    flex: 1,
    fontSize: 12,
    color: '#1e293b',
    fontWeight: '500',
  },
  emptyText: {
    fontSize: 12,
    color: '#94a3b8',
    fontStyle: 'italic',
    paddingVertical: 10,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 1320,
    maxHeight: '88%' as any,
    backgroundColor: '#ffffff',
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  modalHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    padding: 16,
    backgroundColor: '#0f172a',
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#ffffff',
  },
  modalSub: {
    fontSize: 12,
    color: '#94a3b8',
    marginTop: 2,
  },
  closeBtn: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 6,
    backgroundColor: '#334155',
  },
  closeBtnText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '700',
  },
  modalLoading: {
    padding: 40,
    alignItems: 'center',
  },
  modalBody: {
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  ddHeaderRow: {
    flexDirection: 'row',
    paddingVertical: 8,
    paddingHorizontal: 18,
    backgroundColor: '#f1f5f9',
    borderBottomWidth: 1,
    borderBottomColor: '#cbd5e1',
  },
  ddHeaderCell: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 2,
  },
  ddHeaderText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
    textTransform: 'uppercase',
  },
  ddHeaderTextActive: {
    color: '#1c576d',
  },
  ddRow: {
    flexDirection: 'row',
    paddingVertical: 9,
    paddingHorizontal: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    alignItems: 'center',
  },
  ddColName: { width: 155, paddingRight: 8 },
  ddColMd: { width: 118, fontSize: 12, color: '#334155', paddingRight: 8 },
  ddColNote: { width: 155, fontSize: 11, color: '#475569', paddingRight: 8 },
  ddColSm: { width: 90, fontSize: 12, color: '#334155', paddingRight: 8 },
  ddColXs: { width: 52, fontSize: 12, color: '#334155', paddingRight: 8 },
  noteFilterPill: {
    backgroundColor: '#e0f4f7',
    borderColor: '#7bc6d4',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 1,
  },
  noteFilterPillText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#1c576d',
  },
  ddLinkText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1c576d',
  },
  modalFooter: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    backgroundColor: '#f2fafb',
  },
  pageBtn: {
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 6,
    backgroundColor: '#1c576d',
  },
  pageBtnDisabled: {
    backgroundColor: '#cbd5e1',
  },
  pageBtnText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '700',
  },
  pageInfo: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  tsControlBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    gap: 12,
    marginBottom: 14,
  },
  rollupNotice: {
    fontSize: 11,
    fontWeight: '600',
    color: '#92400e',
    backgroundColor: '#fef3c7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  tsColPeriod: {
    width: 82,
  },
  tsColBars: {
    flex: 2,
    paddingHorizontal: 8,
    justifyContent: 'center',
  },
  dualBarTrack: {
    width: '100%',
    height: 6,
    backgroundColor: '#f1f5f9',
    borderRadius: 3,
    overflow: 'hidden',
  },
  tsColNum: {
    width: 56,
    textAlign: 'right',
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  tsColNumBtn: {
    width: 56,
    alignItems: 'flex-end',
  },
  tsColNumText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
  },
  tsLinkNum: {
    color: '#1c576d',
    textDecorationLine: 'underline',
  },
  tsLinkNumRed: {
    color: '#b91c1c',
    textDecorationLine: 'underline',
  },
  compareBtn: {
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: '#1c576d',
  },
  compareBtnText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '700',
  },
  compareControlsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
  },
  periodBox: {
    flex: 1,
    minWidth: 280,
    backgroundColor: '#f2fafb',
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  periodBoxTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
    textTransform: 'uppercase',
    marginBottom: 6,
  }
});
