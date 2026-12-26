import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  addCorrespondenceNote,
  AuthUser,
  ChangeReportField,
  DetaineeSummary,
  getChangeReports,
  getDetaineeDetail,
  getDetainees,
  getSupportReports,
  PenpalChangeReport,
  PenpalSupportReport,
  submitChangeReport,
  submitSupportReport,
  SupportProductType,
} from '../services/dataService';
import {
  buildDetentionStays,
  CorrespondenceHistoryItem,
  DetaineeDetailModal,
  DetaineeDetailRecord,
} from '../components/DetaineeDetailModal';
import { DatePickerInput, getTodayISO } from '../components/DatePicker';

interface MyPenpalsViewProps {
  currentUser: AuthUser | null;
  refreshKey?: number;
}

const DEPARTED_PLACEHOLDERS = new Set(['present', 'today', 'ongoing', 'in custody', 'active', 'current']);

function isInCustody(departureDate?: string | null): boolean {
  if (!departureDate) return true;
  const trimmed = String(departureDate).trim();
  if (!trimmed) return true;
  if (DEPARTED_PLACEHOLDERS.has(trimmed.toLowerCase())) return true;
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (!match) return true;
  const today = new Date().toISOString().split('T')[0];
  return match[1] > today;
}

function formatShortDate(val?: string | null): string {
  if (!val) return '—';
  const match = String(val).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : String(val);
}

const CHANGE_REPORT_FIELDS: { key: ChangeReportField; label: string; placeholder: string }[] = [
  { key: 'ice_case_number', label: 'A# (ICE Case #)', placeholder: 'e.g., A123456789' },
  { key: 'country', label: 'Country of Origin', placeholder: 'e.g., Honduras' },
  { key: 'judge_ordered', label: 'EOIR Case Status', placeholder: 'e.g., Removal, VolDep, Pending...' },
];

const EOIR_PRESETS = ['Removal', 'VolDep', 'Pending', 'No EOIR', 'Old EOIR', 'Other'] as const;
const SUPPORT_PRODUCT_OPTIONS: SupportProductType[] = ['Commissary', 'IC Solutions', 'Goldpass', 'Other'];

function formatCurrencyFromCents(cents: number): string {
  return `$${(Number(cents || 0) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function fieldShortLabel(field: ChangeReportField): string {
  if (field === 'ice_case_number') return 'A#';
  if (field === 'country') return 'Country of Origin';
  return 'EOIR Case Status';
}

export function MyPenpalsView({ currentUser, refreshKey }: MyPenpalsViewProps) {
  const [matchStatus, setMatchStatus] = useState<'active' | 'former' | 'all'>('active');
  const [custodyFilter, setCustodyFilter] = useState<'all' | 'active' | 'released'>('active');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [matches, setMatches] = useState<DetaineeSummary[]>([]);
  const [counts, setCounts] = useState<{ active: number; former: number; all: number }>({
    active: 0,
    former: 0,
    all: 0,
  });
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Quick note composer state
  const [noteTargetId, setNoteTargetId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState<string>('');
  const [savingNote, setSavingNote] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Quick change report composer state (A#, Country of Origin, EOIR Case Status)
  const [reportTargetId, setReportTargetId] = useState<string | null>(null);
  const [reportField, setReportField] = useState<ChangeReportField>('ice_case_number');
  const [reportProposedValue, setReportProposedValue] = useState<string>('');
  const [reportNotes, setReportNotes] = useState<string>('');
  const [submittingReport, setSubmittingReport] = useState<boolean>(false);
  const [myReports, setMyReports] = useState<PenpalChangeReport[]>([]);
  const [myPendingReportsCount, setMyPendingReportsCount] = useState<number>(0);

  // Commissary / IC Solutions / Goldpass / Other support reporting state
  const [activeMatchOptions, setActiveMatchOptions] = useState<DetaineeSummary[]>([]);
  const [supportCardExpanded, setSupportCardExpanded] = useState<boolean>(false);
  const [supportDetaineeId, setSupportDetaineeId] = useState<string>('');
  const [supportProductType, setSupportProductType] = useState<SupportProductType>('Commissary');
  const [supportOtherDetail, setSupportOtherDetail] = useState<string>('');
  const [supportAmount, setSupportAmount] = useState<string>('');
  const [supportDate, setSupportDate] = useState<string>(getTodayISO());
  const [supportNotes, setSupportNotes] = useState<string>('');
  const [submittingSupport, setSubmittingSupport] = useState<boolean>(false);
  const [supportReports, setSupportReports] = useState<PenpalSupportReport[]>([]);
  const [supportTotalCents, setSupportTotalCents] = useState<number>(0);

  // Detail modal state
  const [selectedRecord, setSelectedRecord] = useState<DetaineeDetailRecord | null>(null);
  const [detailModalVisible, setDetailModalVisible] = useState<boolean>(false);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery.trim()), 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const loadMatches = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const isDefaultActiveQuery = matchStatus === 'active' && custodyFilter === 'all' && !debouncedSearch;
      const [listRes, extraActiveMatchesRes, formerCountRes, myReportsRes, mySupportRes] = await Promise.all([
        getDetainees({
          myMatches: true,
          matchStatus,
          custody: custodyFilter,
          search: debouncedSearch || undefined,
          limit: 200,
          offset: 0,
          sortBy: 'name',
          sortOrder: 'asc',
        }),
        isDefaultActiveQuery
          ? Promise.resolve(null)
          : getDetainees({ myMatches: true, matchStatus: 'active', limit: 200, offset: 0, sortBy: 'name', sortOrder: 'asc' }),
        getDetainees({ myMatches: true, matchStatus: 'former', limit: 1, offset: 0 }),
        getChangeReports({ mineOnly: true, status: 'all', limit: 200, offset: 0 }).catch(() => null),
        getSupportReports({ mineOnly: true, limit: 100, offset: 0 }).catch(() => null),
      ]);
      const activeMatchesRes = extraActiveMatchesRes ?? listRes;
      setMatches(listRes.results || []);
      const activeList = activeMatchesRes.results || [];
      setActiveMatchOptions(activeList);
      setSupportDetaineeId(prev => {
        if (prev && activeList.some(d => d.id === prev)) return prev;
        return activeList.length === 1 ? activeList[0].id : prev && activeList.length === 0 ? '' : prev;
      });
      setCounts({
        active: activeMatchesRes.total || 0,
        former: formerCountRes.total || 0,
        all: (activeMatchesRes.total || 0) + (formerCountRes.total || 0),
      });
      if (myReportsRes) {
        setMyReports(myReportsRes.reports || []);
        setMyPendingReportsCount(myReportsRes.counts?.pending || 0);
      }
      if (mySupportRes) {
        setSupportReports(mySupportRes.reports || []);
        setSupportTotalCents(mySupportRes.summary?.totalCents || 0);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load your penpal matches.');
    } finally {
      setLoading(false);
    }
  }, [matchStatus, custodyFilter, debouncedSearch]);

  useEffect(() => {
    loadMatches();
  }, [loadMatches, refreshKey]);

  const openDetailModal = async (item: DetaineeSummary) => {
    const initial: DetaineeDetailRecord = {
      id: item.id,
      name: item.name,
      jacket_number: item.jacket_number,
      ice_case_number: item.ice_case_number,
      age: item.age,
      race: item.race,
      sex: item.sex,
      country: item.country,
      book_date_gcj: item.book_date_gcj,
      departure_date: item.departure_date,
      cell: item.cell,
      days_in_gcj: item.days_in_gcj != null ? String(item.days_in_gcj) : undefined,
      days_prior_facility: item.days_prior_facility != null ? String(item.days_prior_facility) : undefined,
      came_from: item.came_from,
      sent_to_note: item.sent_to_note || item.sent_to,
      delivering_agency: item.delivering_agency,
      charges: item.charges_summary ? item.charges_summary.split('; ').filter(Boolean) : [],
      judge_ordered: item.judge_ordered,
      decision_date: item.decision_date,
      day_wait: item.day_wait != null ? String(item.day_wait) : undefined,
      notes: item.habeas_notes,
      penpal: item.penpal,
      loc_note: item.loc_note,
      canAddCorrespondenceNote: Boolean(item.my_match_active),
      hasActivePenpalMatch: Boolean(item.my_match_active),
    };
    setSelectedRecord(initial);
    setDetailModalVisible(true);

    try {
      const detail = await getDetaineeDetail(item.id);
      const stays = buildDetentionStays(detail.detentions, detail.charges, detail.legalProceedings);
      const corrList: CorrespondenceHistoryItem[] = Array.isArray(detail.correspondence)
        ? (detail.correspondence as CorrespondenceHistoryItem[])
        : [];
      const activeCorr = corrList.find(
        c => Number(c.is_active ?? 1) === 1 && c.penpal && String(c.penpal).trim() !== ''
      );
      const latestLoc = corrList.find(c => c.loc_note && String(c.loc_note).trim() !== '');
      setSelectedRecord(prev =>
        prev && prev.id === item.id
          ? {
              ...prev,
              stays,
              penpal: activeCorr?.penpal || prev.penpal,
              loc_note: latestLoc?.loc_note || prev.loc_note,
              correspondenceHistory: corrList,
              correspondenceNotes: detail.correspondenceNotes || [],
              canAddCorrespondenceNote: Boolean(detail.canAddCorrespondenceNote),
              hasActivePenpalMatch: Boolean(detail.hasActivePenpalMatch),
            }
          : prev
      );
    } catch {
      // Keep summary data if detail hydration fails
    }
  };

  const handleSaveQuickNote = async (detaineeId: string) => {
    const cleaned = noteDraft.trim();
    if (!cleaned) return;
    setSavingNote(true);
    setFeedback(null);
    try {
      await addCorrespondenceNote(detaineeId, cleaned);
      setNoteDraft('');
      setNoteTargetId(null);
      setFeedback('Correspondence note logged.');
      setTimeout(() => setFeedback(null), 3500);
      await loadMatches();
    } catch (err: any) {
      setFeedback(`Error: ${err?.message || 'Failed to save note'}`);
    } finally {
      setSavingNote(false);
    }
  };

  const handleSubmitChangeReport = async (item: DetaineeSummary) => {
    const proposed = reportProposedValue.trim();
    if (!proposed) return;
    setSubmittingReport(true);
    setFeedback(null);
    try {
      await submitChangeReport(item.id, {
        fieldName: reportField,
        proposedValue: proposed,
        reporterNotes: reportNotes.trim() || undefined,
        detentionId: item.detention_id || undefined,
      });
      setReportTargetId(null);
      setReportProposedValue('');
      setReportNotes('');
      setFeedback(`Submitted ${fieldShortLabel(reportField)} change report for analyst validation.`);
      setTimeout(() => setFeedback(null), 4500);
      await loadMatches();
    } catch (err: any) {
      setFeedback(`Error: ${err?.message || 'Failed to submit change report'}`);
    } finally {
      setSubmittingReport(false);
    }
  };

  const handleSubmitSupportReport = async () => {
    const targetId = supportDetaineeId || (activeMatchOptions.length === 1 ? activeMatchOptions[0].id : '');
    if (!targetId) {
      setFeedback('Error: Please select a matched detainee before submitting a support report.');
      return;
    }
    const cleanedAmt = supportAmount.trim().replace(/^\$\s*/, '').replace(/,/g, '');
    if (!cleanedAmt || !/^\d+(\.\d{1,2})?$/.test(cleanedAmt) || Number(cleanedAmt) <= 0) {
      setFeedback('Error: Please enter a valid dollar amount greater than $0.00 (e.g., 25.00).');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(supportDate.trim())) {
      setFeedback('Error: Please select a valid date (YYYY-MM-DD).');
      return;
    }

    setSubmittingSupport(true);
    setFeedback(null);
    try {
      await submitSupportReport(targetId, {
        productType: supportProductType,
        productOtherDetail: supportProductType === 'Other' ? supportOtherDetail.trim() || undefined : undefined,
        amount: cleanedAmt,
        reportDate: supportDate.trim(),
        notes: supportNotes.trim() || undefined,
      });
      const targetName = activeMatchOptions.find(d => d.id === targetId)?.name || 'detainee';
      setSupportAmount('');
      setSupportOtherDetail('');
      setSupportNotes('');
      setSupportDate(getTodayISO());
      setFeedback(
        `Logged $${Number(cleanedAmt).toFixed(2)} (${supportProductType}) for ${targetName} on ${supportDate.trim()}.`
      );
      setTimeout(() => setFeedback(null), 4500);
      await loadMatches();
    } catch (err: any) {
      setFeedback(`Error: ${err?.message || 'Failed to submit support report'}`);
    } finally {
      setSubmittingSupport(false);
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* Header Summary Card */}
      <View style={styles.headerCard}>
        <View style={{ flex: 1 }}>
          <Text style={styles.heading}>My Penpals</Text>
          <Text style={styles.subheading}>
            Signed in as {currentUser?.name || currentUser?.email}. View your matched and former penpals, log outreach updates, and report data changes on current matches.
          </Text>
        </View>
        <TouchableOpacity style={styles.refreshBtn} onPress={loadMatches}>
          <Text style={styles.refreshBtnText}>↻ Refresh</Text>
        </TouchableOpacity>
      </View>

      {/* Summary KPI Pills */}
      <View style={styles.kpiRow}>
        <View style={[styles.kpiCard, { borderColor: '#bbf7d0', backgroundColor: '#f0fdf4' }]}>
          <Text style={styles.kpiLabel}>Matched</Text>
          <Text style={[styles.kpiValue, { color: '#15803d' }]}>{counts.active}</Text>
        </View>
        <View style={[styles.kpiCard, { borderColor: '#e2e8f0', backgroundColor: '#ffffff' }]}>
          <Text style={styles.kpiLabel}>Former Matches</Text>
          <Text style={[styles.kpiValue, { color: '#475569' }]}>{counts.former}</Text>
        </View>
        <View style={[styles.kpiCard, { borderColor: '#b4edf4', backgroundColor: '#e6f8fa' }]}>
          <Text style={styles.kpiLabel}>All History</Text>
          <Text style={[styles.kpiValue, { color: '#1c576d' }]}>{counts.all}</Text>
        </View>
        <View style={[styles.kpiCard, { borderColor: '#fcd34d', backgroundColor: '#fffbeb' }]}>
          <Text style={styles.kpiLabel}>Pending Reports</Text>
          <Text style={[styles.kpiValue, { color: '#b45309' }]}>{myPendingReportsCount}</Text>
        </View>
      </View>

      {/* Commissary / IC Solutions / Goldpass / Other Reporting Card */}
      <View style={styles.supportCard}>
        <View style={styles.supportCardHeader}>
          <View style={{ flex: 1 }}>
            <Text style={styles.supportCardTitle}>
              💳 Commissary / IC Solutions / Goldpass / Other Reporting
            </Text>
            <Text style={styles.supportCardSubtitle}>
              Log dollar amounts requested or sent for your matched detainees, including backdated entries for prior days.
            </Text>
          </View>
          <View style={styles.supportHeaderRight}>
            <View style={styles.supportTotalBadge}>
              <Text style={styles.supportTotalBadgeText}>
                {formatCurrencyFromCents(supportTotalCents)} ({supportReports.length})
              </Text>
            </View>
            <TouchableOpacity
              style={styles.supportToggleBtn}
              onPress={() => setSupportCardExpanded(prev => !prev)}
            >
              <Text style={styles.supportToggleBtnText}>
                {supportCardExpanded ? 'Hide ▲' : 'Report Amount ▼'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {supportCardExpanded && (
          <View style={styles.supportCardBody}>
            {activeMatchOptions.length === 0 ? (
              <Text style={styles.mutedText}>
                You need at least one current penpal match to log a Commissary / IC Solutions / Goldpass / Other report.
              </Text>
            ) : (
              <>
                {/* 1. Detainee selection */}
                <View style={{ gap: 6 }}>
                  <Text style={styles.supportFieldLabel}>1. Select Matched Detainee</Text>
                  <View style={styles.pillRow}>
                    {activeMatchOptions.map(d => {
                      const selected = supportDetaineeId === d.id;
                      return (
                        <TouchableOpacity
                          key={d.id}
                          style={[styles.supportSelectPill, selected && styles.supportSelectPillActive]}
                          onPress={() => setSupportDetaineeId(d.id)}
                        >
                          <Text
                            style={[
                              styles.supportSelectPillText,
                              selected && styles.supportSelectPillTextActive,
                            ]}
                          >
                            {d.name || 'Unnamed'}{d.jacket_number ? ` (#${d.jacket_number})` : ''}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>

                {/* 2. Product Type */}
                <View style={{ gap: 6 }}>
                  <Text style={styles.supportFieldLabel}>2. Type of Product Requested</Text>
                  <View style={styles.pillRow}>
                    {SUPPORT_PRODUCT_OPTIONS.map(opt => {
                      const active = supportProductType === opt;
                      return (
                        <TouchableOpacity
                          key={opt}
                          style={[styles.supportSelectPill, active && styles.supportSelectPillActive]}
                          onPress={() => setSupportProductType(opt)}
                        >
                          <Text
                            style={[
                              styles.supportSelectPillText,
                              active && styles.supportSelectPillTextActive,
                            ]}
                          >
                            {opt}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                  {supportProductType === 'Other' && (
                    <TextInput
                      style={styles.reportInput}
                      placeholder="Specify other product/service (optional)..."
                      placeholderTextColor="#94a3b8"
                      value={supportOtherDetail}
                      onChangeText={setSupportOtherDetail}
                      maxLength={120}
                    />
                  )}
                </View>

                {/* 3. Amount & Date */}
                <View style={styles.supportInputsRow}>
                  <View style={{ flex: 1, minWidth: 160 }}>
                    <Text style={styles.supportFieldLabel}>3. Amount (USD)</Text>
                    <View style={styles.amountInputWrap}>
                      <Text style={styles.dollarPrefix}>$</Text>
                      <TextInput
                        style={styles.amountInput}
                        placeholder="0.00"
                        placeholderTextColor="#94a3b8"
                        keyboardType="decimal-pad"
                        value={supportAmount}
                        onChangeText={setSupportAmount}
                        maxLength={12}
                      />
                    </View>
                  </View>

                  <View style={{ flex: 1.2, minWidth: 190 }}>
                    <Text style={styles.supportFieldLabel}>4. Date (Today or Prior Day)</Text>
                    <DatePickerInput
                      value={supportDate}
                      onChange={d => setSupportDate(d || getTodayISO())}
                      title="Select Support Report Date"
                      maxDate={getTodayISO()}
                      allowClear={false}
                      compact
                    />
                  </View>
                </View>

                {/* 5. Optional Notes */}
                <View style={{ gap: 4 }}>
                  <Text style={styles.supportFieldLabel}>Optional Note</Text>
                  <TextInput
                    style={styles.reportInput}
                    placeholder="Optional receipt, confirmation, or context note..."
                    placeholderTextColor="#94a3b8"
                    value={supportNotes}
                    onChangeText={setSupportNotes}
                    maxLength={500}
                  />
                </View>

                <View style={styles.noteActions}>
                  <Text style={styles.charCount}>
                    All entries are saved with your account and the selected date.
                  </Text>
                  <TouchableOpacity
                    style={[
                      styles.supportSubmitBtn,
                      (!supportDetaineeId || !supportAmount.trim() || submittingSupport) && styles.disabledBtn,
                    ]}
                    disabled={!supportDetaineeId || !supportAmount.trim() || submittingSupport}
                    onPress={handleSubmitSupportReport}
                  >
                    <Text style={styles.saveNoteBtnText}>
                      {submittingSupport ? 'Saving...' : 'Submit Support Report'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </>
            )}

            {/* Recent Submitted Support Reports */}
            {supportReports.length > 0 && (
              <View style={styles.supportHistoryBox}>
                <Text style={styles.myReportsTitle}>
                  Your Recent Support Reports ({supportReports.length})
                </Text>
                {supportReports.slice(0, 8).map(rep => (
                  <View key={rep.id} style={styles.supportHistoryRow}>
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <Text style={styles.supportHistoryMain}>
                        <Text style={{ fontWeight: '800', color: '#0f172a' }}>
                          {rep.detainee_name || rep.detainee_id}
                        </Text>
                        {' • '}
                        {rep.product_type}
                        {rep.product_type === 'Other' && rep.product_other_detail
                          ? ` (${rep.product_other_detail})`
                          : ''}
                      </Text>
                      <Text style={styles.supportHistoryMeta}>
                        Date: {rep.report_date}
                        {rep.notes ? ` • ${rep.notes}` : ''}
                      </Text>
                    </View>
                    <View style={styles.supportAmountBadge}>
                      <Text style={styles.supportAmountBadgeText}>
                        {formatCurrencyFromCents(rep.amount_cents)}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            )}
          </View>
        )}
      </View>

      {/* Filter Tabs & Search */}
      <View style={styles.toolbar}>
        <View style={styles.filterGroupsRow}>
          <View style={styles.pillRow}>
            {(
              [
                { key: 'active', label: `Matched (${counts.active})` },
                { key: 'former', label: `Former (${counts.former})` },
                { key: 'all', label: `All (${counts.all})` },
              ] as const
            ).map(tab => (
              <TouchableOpacity
                key={tab.key}
                style={[styles.filterPill, matchStatus === tab.key && styles.filterPillActive]}
                onPress={() => setMatchStatus(tab.key)}
              >
                <Text style={[styles.filterPillText, matchStatus === tab.key && styles.filterPillTextActive]}>
                  {tab.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={styles.pillRow}>
            {(
              [
                { key: 'active', label: 'In Custody' },
                { key: 'released', label: 'Left Facility' },
                { key: 'all', label: 'All Custody' },
              ] as const
            ).map(opt => (
              <TouchableOpacity
                key={opt.key}
                style={[styles.custodyPill, custodyFilter === opt.key && styles.custodyPillActive]}
                onPress={() => setCustodyFilter(opt.key)}
              >
                <Text
                  style={[
                    styles.custodyPillText,
                    custodyFilter === opt.key && styles.custodyPillTextActive,
                  ]}
                >
                  {opt.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        <TextInput
          style={styles.searchInput}
          placeholder="Search your matches by name, jacket #, cell, country..."
          placeholderTextColor="#94a3b8"
          value={searchQuery}
          onChangeText={setSearchQuery}
        />
      </View>

      {feedback && (
        <View style={[styles.banner, feedback.startsWith('Error:') ? styles.errorBanner : styles.successBanner]}>
          <Text style={feedback.startsWith('Error:') ? styles.errorBannerText : styles.successBannerText}>
            {feedback}
          </Text>
        </View>
      )}

      {error && (
        <View style={[styles.banner, styles.errorBanner]}>
          <Text style={styles.errorBannerText}>{error}</Text>
        </View>
      )}

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color="#1c576d" />
          <Text style={styles.mutedText}>Loading your matches...</Text>
        </View>
      ) : matches.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>No matching detainees found</Text>
          <Text style={styles.emptySubtitle}>
            {matchStatus === 'active' && counts.active === 0 && !debouncedSearch
              ? 'You do not currently have any penpal matches assigned. If you participate in penpal outreach, a Penpal Coordinator can assign matches to your account.'
              : matchStatus === 'active' && custodyFilter === 'active' && counts.active > 0 && !debouncedSearch
                ? 'None of your currently matched detainees are in custody. Switch to Left Facility or All Custody to view them.'
                : 'No detainees match the current filters.'}
          </Text>
        </View>
      ) : (
        <View style={styles.cardList}>
          {matches.map(item => {
            const custody = isInCustody(item.departure_date);
            const activeMatch = Boolean(item.my_match_active);
            const isComposing = noteTargetId === item.id;
            const isReporting = reportTargetId === item.id;
            const itemReports = myReports.filter(r => r.detainee_id === item.id);
            const currentFieldVal =
              reportField === 'ice_case_number'
                ? item.ice_case_number
                : reportField === 'country'
                  ? item.country
                  : item.judge_ordered;

            return (
              <View key={item.id} style={styles.matchCard}>
                <View style={styles.matchHeader}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.detaineeName}>{item.name || 'Unnamed Detainee'}</Text>
                    <Text style={styles.detaineeMeta}>
                      Jacket: {item.jacket_number || 'N/A'} • A-Num: {item.ice_case_number || 'N/A'} • {item.country || 'Unknown'}
                    </Text>
                  </View>
                  <View style={styles.badgeCol}>
                    <View style={[styles.statusBadge, activeMatch ? styles.activeMatchBadge : styles.formerMatchBadge]}>
                      <Text style={[styles.statusBadgeText, activeMatch ? styles.activeMatchText : styles.formerMatchText]}>
                        {activeMatch ? 'MATCHED' : 'FORMER MATCH'}
                      </Text>
                    </View>
                    <View style={[styles.statusBadge, custody ? styles.inCustodyBadge : styles.departedBadge]}>
                      <Text style={[styles.statusBadgeText, custody ? styles.inCustodyText : styles.departedText]}>
                        {custody ? 'IN CUSTODY' : 'LEFT FACILITY'}
                      </Text>
                    </View>
                  </View>
                </View>

                <View style={styles.infoGrid}>
                  <View style={styles.infoItem}>
                    <Text style={styles.infoLabel}>Housing Cell</Text>
                    <Text style={styles.infoValue}>{item.cell || '—'}</Text>
                  </View>
                  <View style={styles.infoItem}>
                    <Text style={styles.infoLabel}>Booked</Text>
                    <Text style={styles.infoValue}>{formatShortDate(item.book_date_gcj)}</Text>
                  </View>
                  <View style={styles.infoItem}>
                    <Text style={styles.infoLabel}>{custody ? 'Days in GCJ' : 'Departure Date'}</Text>
                    <Text style={styles.infoValue}>
                      {custody
                        ? (item.days_in_gcj != null ? `${item.days_in_gcj} days` : '—')
                        : formatShortDate(item.departure_date)}
                    </Text>
                  </View>
                  <View style={styles.infoItem}>
                    <Text style={styles.infoLabel}>Sent To / Transfer</Text>
                    <Text style={styles.infoValue}>{item.sent_to || '—'}</Text>
                  </View>
                  <View style={styles.infoItem}>
                    <Text style={styles.infoLabel}>EOIR Status</Text>
                    <Text style={styles.infoValue}>{item.judge_ordered || '—'}</Text>
                  </View>
                  <View style={styles.infoItem}>
                    <Text style={styles.infoLabel}>Matched On</Text>
                    <Text style={styles.infoValue}>{formatShortDate(item.my_assigned_at)}</Text>
                  </View>
                  {!activeMatch && (
                    <View style={styles.infoItem}>
                      <Text style={styles.infoLabel}>Match Ended</Text>
                      <Text style={styles.infoValue}>{formatShortDate(item.my_ended_at)}</Text>
                    </View>
                  )}
                </View>

                {item.loc_note ? (
                  <View style={styles.locNoteBox}>
                    <Text style={styles.locNoteLabel}>Location / Correspondence Note:</Text>
                    <Text style={styles.locNoteValue}>{item.loc_note}</Text>
                  </View>
                ) : null}

                {itemReports.length > 0 && (
                  <View style={styles.myReportsBox}>
                    <Text style={styles.myReportsTitle}>Your Reported Data Changes ({itemReports.length})</Text>
                    {itemReports.slice(0, 4).map(r => (
                      <View key={r.id} style={styles.myReportRow}>
                        <View
                          style={[
                            styles.reportStatusPill,
                            r.status === 'pending'
                              ? styles.reportStatusPending
                              : r.status === 'approved'
                                ? styles.reportStatusApproved
                                : styles.reportStatusRejected,
                          ]}
                        >
                          <Text
                            style={[
                              styles.reportStatusText,
                              r.status === 'pending'
                                ? styles.reportStatusPendingText
                                : r.status === 'approved'
                                  ? styles.reportStatusApprovedText
                                  : styles.reportStatusRejectedText,
                            ]}
                          >
                            {r.status.toUpperCase()}
                          </Text>
                        </View>
                        <Text style={styles.myReportDetail}>
                          <Text style={{ fontWeight: '700' }}>{fieldShortLabel(r.field_name)}:</Text>{' '}
                          {r.status === 'approved' && r.applied_value ? r.applied_value : r.proposed_value}
                          {r.review_note ? ` — Note: ${r.review_note}` : ''}
                        </Text>
                      </View>
                    ))}
                  </View>
                )}

                <View style={styles.cardFooter}>
                  <TouchableOpacity style={styles.primaryBtn} onPress={() => openDetailModal(item)}>
                    <Text style={styles.primaryBtnText}>
                      View Full Record {item.note_count ? `(${item.note_count} notes)` : ''}
                    </Text>
                  </TouchableOpacity>
                  {activeMatch ? (
                    <View style={styles.footerActions}>
                      <TouchableOpacity
                        style={styles.supportQuickBtn}
                        onPress={() => {
                          setSupportDetaineeId(item.id);
                          setSupportCardExpanded(true);
                          setFeedback(`Selected ${item.name || 'detainee'} in the Commissary / Support Reporting card above.`);
                          setTimeout(() => setFeedback(null), 3500);
                        }}
                      >
                        <Text style={styles.supportQuickBtnText}>💳 Log Amount</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.reportBtn}
                        onPress={() => {
                          if (isReporting) {
                            setReportTargetId(null);
                            setReportProposedValue('');
                            setReportNotes('');
                          } else {
                            setNoteTargetId(null);
                            setReportTargetId(item.id);
                            setReportField('ice_case_number');
                            setReportProposedValue('');
                            setReportNotes('');
                          }
                        }}
                      >
                        <Text style={styles.reportBtnText}>
                          {isReporting ? 'Cancel Report' : '📝 Report Change'}
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.secondaryBtn}
                        onPress={() => {
                          if (isComposing) {
                            setNoteTargetId(null);
                            setNoteDraft('');
                          } else {
                            setReportTargetId(null);
                            setNoteTargetId(item.id);
                            setNoteDraft('');
                          }
                        }}
                      >
                        <Text style={styles.secondaryBtnText}>
                          {isComposing ? 'Cancel Note' : '✉ Log Note'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  ) : (
                    <Text style={styles.readOnlyHint}>Former match (read-only)</Text>
                  )}
                </View>

                {isReporting && activeMatch && (
                  <View style={styles.reportComposer}>
                    <Text style={styles.reportComposerTitle}>
                      Report Data Change for Analyst / Admin Validation
                    </Text>
                    <View style={styles.pillRow}>
                      {CHANGE_REPORT_FIELDS.map(f => {
                        const active = reportField === f.key;
                        return (
                          <TouchableOpacity
                            key={f.key}
                            style={[styles.reportFieldPill, active && styles.reportFieldPillActive]}
                            onPress={() => {
                              setReportField(f.key);
                              setReportProposedValue('');
                            }}
                          >
                            <Text
                              style={[
                                styles.reportFieldPillText,
                                active && styles.reportFieldPillTextActive,
                              ]}
                            >
                              {f.label}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                    <Text style={styles.currentValHint}>
                      Currently recorded: <Text style={{ fontWeight: '700' }}>{currentFieldVal || '(Not set)'}</Text>
                    </Text>
                    {reportField === 'judge_ordered' && (
                      <View style={styles.pillRow}>
                        {EOIR_PRESETS.map(preset => {
                          const active = reportProposedValue.trim().toLowerCase() === preset.toLowerCase();
                          return (
                            <TouchableOpacity
                              key={preset}
                              style={[styles.eoirPresetPill, active && styles.eoirPresetPillActive]}
                              onPress={() => setReportProposedValue(preset)}
                            >
                              <Text
                                style={[
                                  styles.eoirPresetText,
                                  active && styles.eoirPresetTextActive,
                                ]}
                              >
                                {preset}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    )}
                    <TextInput
                      style={styles.reportInput}
                      placeholder={
                        CHANGE_REPORT_FIELDS.find(f => f.key === reportField)?.placeholder ||
                        'Enter reported value...'
                      }
                      placeholderTextColor="#94a3b8"
                      value={reportProposedValue}
                      onChangeText={setReportProposedValue}
                      maxLength={200}
                    />
                    <TextInput
                      style={styles.reportInput}
                      placeholder="Optional context or source (e.g., shared in letter, EOIR hotline)..."
                      placeholderTextColor="#94a3b8"
                      value={reportNotes}
                      onChangeText={setReportNotes}
                      maxLength={1000}
                    />
                    <View style={styles.noteActions}>
                      <Text style={styles.charCount}>Changes are reviewed by an analyst/admin before applying.</Text>
                      <TouchableOpacity
                        style={[
                          styles.submitReportBtn,
                          (!reportProposedValue.trim() || submittingReport) && styles.disabledBtn,
                        ]}
                        disabled={!reportProposedValue.trim() || submittingReport}
                        onPress={() => handleSubmitChangeReport(item)}
                      >
                        <Text style={styles.saveNoteBtnText}>
                          {submittingReport ? 'Submitting...' : 'Submit Report'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}

                {isComposing && activeMatch && (
                  <View style={styles.noteComposer}>
                    <Text style={styles.noteComposerLabel}>Log Outreach / Correspondence Update</Text>
                    <TextInput
                      style={styles.noteInput}
                      multiline
                      numberOfLines={3}
                      placeholder="e.g., Sent introductory letter, received reply, mail returned..."
                      placeholderTextColor="#94a3b8"
                      value={noteDraft}
                      onChangeText={setNoteDraft}
                      maxLength={2000}
                    />
                    <View style={styles.noteActions}>
                      <Text style={styles.charCount}>{noteDraft.length}/2000</Text>
                      <TouchableOpacity
                        style={[styles.saveNoteBtn, (!noteDraft.trim() || savingNote) && styles.disabledBtn]}
                        disabled={!noteDraft.trim() || savingNote}
                        onPress={() => handleSaveQuickNote(item.id)}
                      >
                        <Text style={styles.saveNoteBtnText}>{savingNote ? 'Saving...' : 'Save Note'}</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}

      <DetaineeDetailModal
        visible={detailModalVisible}
        onClose={() => setDetailModalVisible(false)}
        detainee={selectedRecord}
        onDetaineeUpdated={loadMatches}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f2fafb' },
  content: { padding: 16, maxWidth: 1100, width: '100%', alignSelf: 'center', gap: 14 },
  headerCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    flexWrap: 'wrap',
  },
  heading: { fontSize: 20, fontWeight: '700', color: '#0f172a' },
  subheading: { fontSize: 13, color: '#64748b', marginTop: 4 },
  refreshBtn: {
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  refreshBtnText: { fontSize: 12, fontWeight: '600', color: '#334155' },
  kpiRow: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  kpiCard: {
    flex: 1,
    minWidth: 130,
    padding: 14,
    borderRadius: 10,
    borderWidth: 1,
  },
  kpiLabel: { fontSize: 11, fontWeight: '700', color: '#64748b', textTransform: 'uppercase' },
  kpiValue: { fontSize: 24, fontWeight: '800', marginTop: 4 },
  toolbar: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 10,
  },
  filterGroupsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  pillRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  custodyPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 16,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  custodyPillActive: { backgroundColor: '#236b85', borderColor: '#236b85' },
  custodyPillText: { fontSize: 11, fontWeight: '600', color: '#475569' },
  custodyPillTextActive: { color: '#ffffff' },
  filterPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 18,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  filterPillActive: { backgroundColor: '#1c576d', borderColor: '#1c576d' },
  filterPillText: { fontSize: 12, fontWeight: '600', color: '#475569' },
  filterPillTextActive: { color: '#ffffff' },
  searchInput: {
    backgroundColor: '#f2fafb',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    color: '#0f172a',
  },
  banner: { padding: 12, borderRadius: 8, borderWidth: 1 },
  successBanner: { backgroundColor: '#f0fdf4', borderColor: '#86efac' },
  successBannerText: { color: '#166534', fontSize: 13, fontWeight: '600' },
  errorBanner: { backgroundColor: '#fef2f2', borderColor: '#fca5a5' },
  errorBannerText: { color: '#b91c1c', fontSize: 13, fontWeight: '600' },
  centered: { padding: 40, alignItems: 'center', gap: 10 },
  mutedText: { fontSize: 13, color: '#64748b' },
  emptyCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 28,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: '#1e293b' },
  emptySubtitle: { fontSize: 13, color: '#64748b', textAlign: 'center', marginTop: 6, maxWidth: 460 },
  cardList: { gap: 12 },
  matchCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 12,
  },
  matchHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' },
  detaineeName: { fontSize: 17, fontWeight: '700', color: '#0f172a' },
  detaineeMeta: { fontSize: 12, color: '#64748b', marginTop: 3 },
  badgeCol: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 12, borderWidth: 1 },
  statusBadgeText: { fontSize: 10, fontWeight: '700' },
  activeMatchBadge: { backgroundColor: '#f0fdf4', borderColor: '#86efac' },
  activeMatchText: { color: '#15803d' },
  formerMatchBadge: { backgroundColor: '#f1f5f9', borderColor: '#cbd5e1' },
  formerMatchText: { color: '#475569' },
  inCustodyBadge: { backgroundColor: '#e6f8fa', borderColor: '#b4edf4' },
  inCustodyText: { color: '#1c576d' },
  departedBadge: { backgroundColor: '#fef3c7', borderColor: '#fcd34d' },
  departedText: { color: '#92400e' },
  infoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  infoItem: { minWidth: 120, flex: 1 },
  infoLabel: { fontSize: 10, fontWeight: '700', color: '#64748b', textTransform: 'uppercase' },
  infoValue: { fontSize: 13, fontWeight: '600', color: '#1e293b', marginTop: 2 },
  locNoteBox: { backgroundColor: '#f2fafb', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#e2e8f0' },
  locNoteLabel: { fontSize: 11, fontWeight: '700', color: '#475569' },
  locNoteValue: { fontSize: 13, color: '#1e293b', marginTop: 2 },
  cardFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  primaryBtn: { backgroundColor: '#1c576d', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 },
  primaryBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  secondaryBtn: {
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#b4edf4',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  secondaryBtnText: { color: '#1c576d', fontSize: 12, fontWeight: '700' },
  readOnlyHint: { fontSize: 12, color: '#94a3b8', fontStyle: 'italic' },
  noteComposer: {
    backgroundColor: '#f2fafb',
    borderRadius: 8,
    padding: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    gap: 8,
  },
  noteComposerLabel: { fontSize: 12, fontWeight: '700', color: '#334155' },
  noteInput: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    padding: 10,
    fontSize: 13,
    color: '#0f172a',
    minHeight: 72,
    textAlignVertical: 'top',
  },
  noteActions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  charCount: { fontSize: 11, color: '#64748b' },
  saveNoteBtn: { backgroundColor: '#15803d', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 },
  saveNoteBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  footerActions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  reportBtn: {
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fcd34d',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  reportBtnText: { color: '#92400e', fontSize: 12, fontWeight: '700' },
  reportComposer: {
    backgroundColor: '#fffbeb',
    borderRadius: 8,
    padding: 12,
    borderWidth: 1,
    borderColor: '#fcd34d',
    gap: 8,
  },
  reportComposerTitle: { fontSize: 12, fontWeight: '800', color: '#92400e' },
  reportFieldPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  reportFieldPillActive: { backgroundColor: '#1c576d', borderColor: '#1c576d' },
  reportFieldPillText: { fontSize: 11, fontWeight: '700', color: '#334155' },
  reportFieldPillTextActive: { color: '#ffffff' },
  currentValHint: { fontSize: 12, color: '#475569' },
  eoirPresetPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  eoirPresetPillActive: { backgroundColor: '#236b85', borderColor: '#236b85' },
  eoirPresetText: { fontSize: 11, fontWeight: '600', color: '#334155' },
  eoirPresetTextActive: { color: '#ffffff' },
  reportInput: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    color: '#0f172a',
  },
  submitReportBtn: { backgroundColor: '#b45309', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 },
  myReportsBox: {
    backgroundColor: '#f8fafc',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 10,
    gap: 6,
  },
  myReportsTitle: { fontSize: 11, fontWeight: '700', color: '#475569', textTransform: 'uppercase' },
  myReportRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  reportStatusPill: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10, borderWidth: 1 },
  reportStatusPending: { backgroundColor: '#fffbeb', borderColor: '#fcd34d' },
  reportStatusApproved: { backgroundColor: '#dcfce7', borderColor: '#86efac' },
  reportStatusRejected: { backgroundColor: '#fee2e2', borderColor: '#fca5a5' },
  reportStatusText: { fontSize: 9, fontWeight: '800' },
  reportStatusPendingText: { color: '#b45309' },
  reportStatusApprovedText: { color: '#166534' },
  reportStatusRejectedText: { color: '#991b1b' },
  myReportDetail: { fontSize: 12, color: '#334155', flex: 1 },
  supportCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#8fdce6',
    padding: 14,
    gap: 12,
  },
  supportCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
  },
  supportCardTitle: { fontSize: 15, fontWeight: '800', color: '#1c576d' },
  supportCardSubtitle: { fontSize: 12, color: '#64748b', marginTop: 2 },
  supportHeaderRight: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  supportTotalBadge: {
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#8fdce6',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 14,
  },
  supportTotalBadgeText: { fontSize: 12, fontWeight: '800', color: '#1c576d' },
  supportToggleBtn: {
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  supportToggleBtnText: { fontSize: 11, fontWeight: '700', color: '#334155' },
  supportCardBody: {
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    paddingTop: 12,
    gap: 10,
  },
  supportFieldLabel: { fontSize: 11, fontWeight: '700', color: '#334155', textTransform: 'uppercase' },
  supportSelectPill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  supportSelectPillActive: { backgroundColor: '#1c576d', borderColor: '#1c576d' },
  supportSelectPillText: { fontSize: 12, fontWeight: '600', color: '#334155' },
  supportSelectPillTextActive: { color: '#ffffff' },
  supportInputsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' },
  amountInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 10,
    marginTop: 4,
  },
  dollarPrefix: { fontSize: 15, fontWeight: '800', color: '#1c576d', marginRight: 4 },
  amountInput: {
    flex: 1,
    paddingVertical: 8,
    fontSize: 14,
    fontWeight: '700',
    color: '#0f172a',
  },
  supportSubmitBtn: {
    backgroundColor: '#1c576d',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  supportQuickBtn: {
    backgroundColor: '#f0fdf4',
    borderWidth: 1,
    borderColor: '#86efac',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  supportQuickBtnText: { color: '#166534', fontSize: 12, fontWeight: '700' },
  supportHistoryBox: {
    marginTop: 4,
    backgroundColor: '#f8fafc',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 10,
    gap: 8,
  },
  supportHistoryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  supportHistoryMain: { fontSize: 12, color: '#334155' },
  supportHistoryMeta: { fontSize: 11, color: '#64748b', marginTop: 2 },
  supportAmountBadge: {
    backgroundColor: '#dcfce7',
    borderWidth: 1,
    borderColor: '#86efac',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 10,
  },
  supportAmountBadgeText: { fontSize: 12, fontWeight: '800', color: '#166534' },
  disabledBtn: { opacity: 0.5 },
});
