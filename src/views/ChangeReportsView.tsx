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
  ChangeReportField,
  ChangeReportStatus,
  getChangeReports,
  getDetaineeDetail,
  PenpalChangeReport,
  reviewChangeReport,
} from '../services/dataService';
import {
  buildDetentionStays,
  CorrespondenceHistoryItem,
  DetaineeDetailModal,
  DetaineeDetailRecord,
} from '../components/DetaineeDetailModal';
import { THEME } from '../theme/colors';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';

interface ChangeReportsViewProps {
  refreshKey?: number;
  onDataChanged?: () => void;
}

const FIELD_META: Record<ChangeReportField, { label: string; shortLabel: string; placeholder: string }> = {
  ice_case_number: {
    label: 'A# / ICE Case Number',
    shortLabel: 'A#',
    placeholder: 'e.g., A123456789',
  },
  country: {
    label: 'Country of Origin',
    shortLabel: 'Country of Origin',
    placeholder: 'e.g., Honduras',
  },
  judge_ordered: {
    label: 'EOIR Case Status',
    shortLabel: 'EOIR Case Status',
    placeholder: 'e.g., Removal, VolDep, Pending, No EOIR...',
  },
};

const EOIR_PRESETS = ['Removal', 'VolDep', 'Pending', 'No EOIR', 'Old EOIR', 'Other'] as const;
const PAGE_SIZE = 25;

function formatDateTime(val?: string | null): string {
  if (!val) return '—';
  const s = String(val).trim();
  if (!s) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let normalized = s;
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(:\d{2})?(\.\d+)?$/.test(s)) {
    normalized = s.replace(/\s+/, 'T') + 'Z';
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?$/.test(s)) {
    normalized = s + 'Z';
  }
  const d = new Date(normalized);
  if (isNaN(d.getTime())) return s;
  try {
    return d.toLocaleString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return s;
  }
}

export function ChangeReportsView({ refreshKey = 0, onDataChanged }: ChangeReportsViewProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const [statusFilter, setStatusFilter] = useState<ChangeReportStatus | 'all'>('pending');
  const [fieldFilter, setFieldFilter] = useState<ChangeReportField | 'all'>('all');
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);

  const [reports, setReports] = useState<PenpalChangeReport[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [counts, setCounts] = useState({ pending: 0, approved: 0, rejected: 0, total: 0 });
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Per-report draft values for editable appliedValue & optional reviewNote
  const [appliedDrafts, setAppliedDrafts] = useState<Record<number, string>>({});
  const [reviewNoteDrafts, setReviewNoteDrafts] = useState<Record<number, string>>({});
  const [busyReportId, setBusyReportId] = useState<number | null>(null);

  // Detainee detail inspection modal
  const [selectedDetainee, setSelectedDetainee] = useState<DetaineeDetailRecord | null>(null);
  const [detailModalVisible, setDetailModalVisible] = useState<boolean>(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getChangeReports({
        status: statusFilter,
        field: fieldFilter,
        search: debouncedSearch || undefined,
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      });
      setReports(res.reports || []);
      setTotal(res.total || 0);
      setCounts(res.counts || { pending: 0, approved: 0, rejected: 0, total: 0 });

      // Pre-populate applied drafts for newly fetched pending reports without clobbering user edits
      setAppliedDrafts(prev => {
        const next = { ...prev };
        for (const r of res.reports || []) {
          if (r.status === 'pending' && next[r.id] === undefined) {
            next[r.id] = r.proposed_value;
          }
        }
        return next;
      });
    } catch (err: any) {
      setError(err?.message || 'Failed to load change reports');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, fieldFilter, debouncedSearch, page]);

  useEffect(() => {
    loadReports();
  }, [loadReports, refreshKey]);

  const handleReview = async (report: PenpalChangeReport, decision: 'approve' | 'reject') => {
    const appliedValue = (appliedDrafts[report.id] ?? report.proposed_value).trim();
    const reviewNote = (reviewNoteDrafts[report.id] ?? '').trim();

    if (decision === 'approve' && !appliedValue) {
      setFeedback({ type: 'error', text: 'Please enter a valid value to apply before approving.' });
      return;
    }

    setBusyReportId(report.id);
    setFeedback(null);
    try {
      const res = await reviewChangeReport(report.id, {
        decision,
        ...(decision === 'approve' ? { appliedValue } : {}),
        ...(reviewNote ? { reviewNote } : {}),
      });
      const fieldLabel = FIELD_META[report.field_name]?.shortLabel || report.field_name;
      setFeedback({
        type: 'success',
        text:
          decision === 'approve'
            ? `Approved & applied ${fieldLabel} = "${res.appliedValue || appliedValue}" for ${report.detainee_name || report.detainee_id}.`
            : `Rejected ${fieldLabel} report for ${report.detainee_name || report.detainee_id}.`,
      });
      setTimeout(() => setFeedback(null), 4500);
      await loadReports();
      onDataChanged?.();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Failed to submit review decision.' });
    } finally {
      setBusyReportId(null);
    }
  };

  const openDetaineeProfile = async (report: PenpalChangeReport) => {
    setSelectedDetainee({
      id: report.detainee_id,
      name: report.detainee_name || undefined,
      jacket_number: report.jacket_number || undefined,
      country: report.detainee_country || undefined,
      ice_case_number: report.detainee_ice_case_number || undefined,
    });
    setDetailModalVisible(true);
    try {
      const detail = await getDetaineeDetail(report.detainee_id);
      const stays = buildDetentionStays(detail.detentions, detail.charges, detail.legalProceedings);
      const latestStay = stays[0];
      const corrList: CorrespondenceHistoryItem[] = Array.isArray(detail.correspondence)
        ? (detail.correspondence as CorrespondenceHistoryItem[])
        : [];
      const activeCorr = corrList.find(
        c => Number(c.is_active ?? 1) === 1 && c.penpal && String(c.penpal).trim() !== ''
      );
      const latestLoc = corrList.find(c => c.loc_note && String(c.loc_note).trim() !== '');
      setSelectedDetainee({
        id: report.detainee_id,
        name: detail.detainee?.name,
        jacket_number: latestStay?.jacket_number || detail.detainee?.jacket_number || undefined,
        ice_case_number: detail.detainee?.ice_case_number,
        age: detail.detainee?.age,
        race: detail.detainee?.race,
        sex: detail.detainee?.sex,
        country: detail.detainee?.country,
        stays,
        book_date_gcj: latestStay?.book_date_gcj || undefined,
        departure_date: latestStay?.departure_date || undefined,
        cell: latestStay?.cell || undefined,
        days_prior_facility:
          latestStay?.days_prior_facility != null ? String(latestStay.days_prior_facility) : undefined,
        came_from: latestStay?.came_from || undefined,
        came_from_note: latestStay?.came_from_note || undefined,
        sent_to: latestStay?.sent_to || undefined,
        exit_outcome: latestStay?.exit_outcome || undefined,
        sent_to_note: latestStay?.sent_to_note || undefined,
        delivering_agency: latestStay?.delivering_agency || undefined,
        charges: latestStay?.charges || [],
        judge_ordered: latestStay?.judge_ordered || undefined,
        decision_date: latestStay?.decision_date || undefined,
        notes: latestStay?.notes || undefined,
        penpal: activeCorr?.penpal || undefined,
        penpal_user_id: activeCorr?.penpal_user_id ?? null,
        loc_note: latestLoc?.loc_note || undefined,
        correspondenceHistory: corrList,
        correspondenceNotes: detail.correspondenceNotes || [],
        canAddCorrespondenceNote: Boolean(detail.canAddCorrespondenceNote),
      });
    } catch {
      // Keep initial summary if hydration fails
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* Header */}
      <View style={styles.headerCard}>
        <View style={{ flex: 1 }}>
          <Text style={styles.heading}>Penpal Data Change Reports</Text>
          <Text style={styles.subheading}>
            Review and validate A#, Country of Origin, and EOIR Case Status updates reported by penpal volunteers before applying them to the live database.
          </Text>
        </View>
        <TouchableOpacity style={styles.refreshBtn} onPress={loadReports}>
          <Text style={styles.refreshBtnText}>↻ Refresh</Text>
        </TouchableOpacity>
      </View>

      {/* KPI Row */}
      <View style={styles.kpiRow}>
        <View style={[styles.kpiCard, { borderColor: theme.warningBorder, backgroundColor: theme.warningBg }]}>
          <Text style={styles.kpiLabel}>Pending Review</Text>
          <Text style={[styles.kpiValue, { color: theme.warningText }]}>{counts.pending}</Text>
        </View>
        <View style={[styles.kpiCard, { borderColor: theme.successBorder, backgroundColor: theme.successBg }]}>
          <Text style={styles.kpiLabel}>Approved &amp; Applied</Text>
          <Text style={[styles.kpiValue, { color: theme.successText }]}>{counts.approved}</Text>
        </View>
        <View style={[styles.kpiCard, { borderColor: theme.dangerBorder, backgroundColor: theme.dangerBg }]}>
          <Text style={styles.kpiLabel}>Rejected</Text>
          <Text style={[styles.kpiValue, { color: theme.dangerText }]}>{counts.rejected}</Text>
        </View>
        <View style={[styles.kpiCard, { borderColor: theme.accentBorder, backgroundColor: theme.accentTint }]}>
          <Text style={styles.kpiLabel}>Total Reports</Text>
          <Text style={[styles.kpiValue, { color: theme.primaryText }]}>{counts.total}</Text>
        </View>
      </View>

      {/* Filter Toolbar */}
      <View style={styles.toolbar}>
        <View style={styles.filterGroupRow}>
          <View style={styles.pillRow}>
            {(
              [
                { key: 'pending', label: `Pending (${counts.pending})` },
                { key: 'approved', label: `Approved (${counts.approved})` },
                { key: 'rejected', label: `Rejected (${counts.rejected})` },
                { key: 'all', label: `All (${counts.total})` },
              ] as const
            ).map(tab => (
              <TouchableOpacity
                key={tab.key}
                style={[styles.filterPill, statusFilter === tab.key && styles.filterPillActive]}
                onPress={() => {
                  setStatusFilter(tab.key);
                  setPage(1);
                }}
              >
                <Text style={[styles.filterPillText, statusFilter === tab.key && styles.filterPillTextActive]}>
                  {tab.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={styles.pillRow}>
            {(
              [
                { key: 'all', label: 'All Fields' },
                { key: 'ice_case_number', label: 'A#' },
                { key: 'country', label: 'Country' },
                { key: 'judge_ordered', label: 'EOIR Status' },
              ] as const
            ).map(f => (
              <TouchableOpacity
                key={f.key}
                style={[styles.fieldPill, fieldFilter === f.key && styles.fieldPillActive]}
                onPress={() => {
                  setFieldFilter(f.key);
                  setPage(1);
                }}
              >
                <Text style={[styles.fieldPillText, fieldFilter === f.key && styles.fieldPillTextActive]}>
                  {f.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        <TextInput
          style={styles.searchInput}
          placeholder="Search by detainee name, jacket #, reported value, or submitter..."
          placeholderTextColor={theme.placeholder}
          value={searchInput}
          onChangeText={setSearchInput}
        />
      </View>

      {feedback && (
        <View style={[styles.banner, feedback.type === 'error' ? styles.errorBanner : styles.successBanner]}>
          <Text style={feedback.type === 'error' ? styles.errorBannerText : styles.successBannerText}>
            {feedback.type === 'success' ? '✓ ' : '⚠️ '}
            {feedback.text}
          </Text>
        </View>
      )}

      {error && (
        <View style={[styles.banner, styles.errorBanner]}>
          <Text style={styles.errorBannerText}>⚠️ {error}</Text>
        </View>
      )}

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={theme.primaryText} />
          <Text style={styles.mutedText}>Loading change reports...</Text>
        </View>
      ) : reports.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>No change reports found</Text>
          <Text style={styles.emptySubtitle}>
            {statusFilter === 'pending'
              ? 'All caught up! There are currently no pending penpal data change reports waiting for validation.'
              : 'No reports match the current filters.'}
          </Text>
        </View>
      ) : (
        <View style={styles.list}>
          {reports.map(report => {
            const meta = FIELD_META[report.field_name] || {
              label: report.field_name,
              shortLabel: report.field_name,
              placeholder: '',
            };
            const isPending = report.status === 'pending';
            const isBusy = busyReportId === report.id;
            const liveVal = report.live_current_value ?? null;
            const snapshotVal = report.current_value ?? null;
            const valueDrifted =
              isPending && String(liveVal ?? '').trim() !== String(snapshotVal ?? '').trim();
            const draftVal = appliedDrafts[report.id] ?? report.proposed_value;
            const reviewNoteDraft = reviewNoteDrafts[report.id] ?? '';

            return (
              <View
                key={report.id}
                style={[
                  styles.reportCard,
                  report.status === 'approved' && styles.reportCardApproved,
                  report.status === 'rejected' && styles.reportCardRejected,
                ]}
              >
                {/* Top header */}
                <View style={styles.cardHeader}>
                  <View style={{ flex: 1 }}>
                    <View style={styles.titleRow}>
                      <Text style={styles.detaineeName}>
                        {report.detainee_name || 'Unnamed Detainee'}
                      </Text>
                      <View style={styles.fieldTag}>
                        <Text style={styles.fieldTagText}>{meta.label}</Text>
                      </View>
                      <View
                        style={[
                          styles.statusTag,
                          report.status === 'pending'
                            ? styles.statusPending
                            : report.status === 'approved'
                              ? styles.statusApproved
                              : styles.statusRejected,
                        ]}
                      >
                        <Text
                          style={[
                            styles.statusTagText,
                            report.status === 'pending'
                              ? styles.statusPendingText
                              : report.status === 'approved'
                                ? styles.statusApprovedText
                                : styles.statusRejectedText,
                          ]}
                        >
                          {report.status.toUpperCase()}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.metaText}>
                      Jacket: {report.jacket_number || 'N/A'} • Submitted by{' '}
                      <Text style={styles.bold}>
                        {report.submitted_by_name || report.submitted_by_email || 'Unknown'}
                      </Text>
                      {report.submitted_by_email && report.submitted_by_name
                        ? ` (${report.submitted_by_email})`
                        : ''}{' '}
                      • {formatDateTime(report.submitted_at)}
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={styles.inspectBtn}
                    onPress={() => openDetaineeProfile(report)}
                  >
                    <Text style={styles.inspectBtnText}>Inspect Profile 🔍</Text>
                  </TouchableOpacity>
                </View>

                {/* Current vs Proposed diff */}
                <View style={styles.diffBox}>
                  <View style={styles.diffCol}>
                    <Text style={styles.diffLabel}>Current Value in DB</Text>
                    <Text style={styles.diffValueCurrent}>
                      {liveVal && String(liveVal).trim() ? liveVal : '(Empty / Not Set)'}
                    </Text>
                    {valueDrifted && (
                      <Text style={styles.driftHint}>
                        ⚠️ Was “{snapshotVal || '(Empty)'}” when reported
                      </Text>
                    )}
                  </View>
                  <Text style={styles.diffArrow}>→</Text>
                  <View style={styles.diffCol}>
                    <Text style={styles.diffLabel}>Penpal Reported Value</Text>
                    <Text style={styles.diffValueProposed}>{report.proposed_value}</Text>
                  </View>
                </View>

                {report.reporter_notes ? (
                  <View style={styles.reporterNoteBox}>
                    <Text style={styles.reporterNoteLabel}>Reporter Context:</Text>
                    <Text style={styles.reporterNoteText}>{report.reporter_notes}</Text>
                  </View>
                ) : null}

                {/* Review controls (Pending) OR Resolution summary */}
                {isPending ? (
                  <View style={styles.reviewBox}>
                    <Text style={styles.reviewSectionLabel}>
                      Analyst / Admin Validation (you can adjust formatting before applying)
                    </Text>
                    {report.field_name === 'judge_ordered' && (
                      <View style={styles.presetRow}>
                        {EOIR_PRESETS.map(preset => {
                          const active = draftVal.trim().toLowerCase() === preset.toLowerCase();
                          return (
                            <TouchableOpacity
                              key={preset}
                              style={[styles.presetPill, active && styles.presetPillActive]}
                              onPress={() =>
                                setAppliedDrafts(prev => ({ ...prev, [report.id]: preset }))
                              }
                            >
                              <Text
                                style={[
                                  styles.presetPillText,
                                  active && styles.presetPillTextActive,
                                ]}
                              >
                                {preset}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    )}

                    <View style={styles.reviewInputsRow}>
                      <View style={{ flex: 1, minWidth: 200 }}>
                        <Text style={styles.inputLabel}>Value to Apply ({meta.shortLabel})</Text>
                        <TextInput
                          style={styles.textInput}
                          value={draftVal}
                          onChangeText={val =>
                            setAppliedDrafts(prev => ({ ...prev, [report.id]: val }))
                          }
                          placeholder={meta.placeholder}
                          placeholderTextColor={theme.placeholder}
                          maxLength={200}
                        />
                      </View>
                      <View style={{ flex: 1.4, minWidth: 220 }}>
                        <Text style={styles.inputLabel}>Optional Review Note</Text>
                        <TextInput
                          style={styles.textInput}
                          value={reviewNoteDraft}
                          onChangeText={val =>
                            setReviewNoteDrafts(prev => ({ ...prev, [report.id]: val }))
                          }
                          placeholder="e.g., Verified via EOIR hotline / Already updated..."
                          placeholderTextColor={theme.placeholder}
                          maxLength={1000}
                        />
                      </View>
                    </View>

                    <View style={styles.actionRow}>
                      <TouchableOpacity
                        style={[styles.approveBtn, isBusy && styles.disabledBtn]}
                        disabled={isBusy}
                        onPress={() => handleReview(report, 'approve')}
                      >
                        <Text style={styles.approveBtnText}>
                          {isBusy ? 'Processing...' : '✅ Approve & Apply to Record'}
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.rejectBtn, isBusy && styles.disabledBtn]}
                        disabled={isBusy}
                        onPress={() => handleReview(report, 'reject')}
                      >
                        <Text style={styles.rejectBtnText}>✕ Reject</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : (
                  <View style={styles.resolutionBox}>
                    <Text style={styles.resolutionMeta}>
                      {report.status === 'approved' ? '✅ Approved & applied' : '✕ Rejected'} by{' '}
                      <Text style={styles.bold}>
                        {report.reviewed_by_name || report.reviewed_by_email || 'Reviewer'}
                      </Text>{' '}
                      on {formatDateTime(report.reviewed_at)}
                      {report.status === 'approved' && report.applied_value
                        ? ` • Applied value: “${report.applied_value}”`
                        : ''}
                    </Text>
                    {report.review_note ? (
                      <Text style={styles.resolutionNote}>Review Note: {report.review_note}</Text>
                    ) : null}
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <View style={styles.paginationRow}>
          <TouchableOpacity
            style={[styles.pageBtn, page <= 1 && styles.disabledBtn]}
            disabled={page <= 1}
            onPress={() => setPage(p => Math.max(1, p - 1))}
          >
            <Text style={styles.pageBtnText}>‹ Prev</Text>
          </TouchableOpacity>
          <Text style={styles.pageIndicator}>
            Page {page} of {totalPages} ({total} reports)
          </Text>
          <TouchableOpacity
            style={[styles.pageBtn, page >= totalPages && styles.disabledBtn]}
            disabled={page >= totalPages}
            onPress={() => setPage(p => Math.min(totalPages, p + 1))}
          >
            <Text style={styles.pageBtnText}>Next ›</Text>
          </TouchableOpacity>
        </View>
      )}

      <DetaineeDetailModal
        visible={detailModalVisible}
        onClose={() => setDetailModalVisible(false)}
        detainee={selectedDetainee}
        onDetaineeUpdated={() => {
          loadReports();
          onDataChanged?.();
        }}
      />
    </ScrollView>
  );
}

const baseStyles = StyleSheet.create({
  container: { flex: 1, backgroundColor: THEME.canvas },
  content: { padding: 16, maxWidth: 1120, width: '100%', alignSelf: 'center', gap: 14 },
  headerCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: THEME.border,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    flexWrap: 'wrap',
  },
  heading: { fontSize: 20, fontWeight: '800', color: THEME.textPrimary },
  subheading: { fontSize: 13, color: THEME.textMuted, marginTop: 4 },
  refreshBtn: {
    backgroundColor: THEME.accentTint,
    borderWidth: 1,
    borderColor: THEME.accentBorder,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  refreshBtnText: { fontSize: 12, fontWeight: '700', color: THEME.primary },
  kpiRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  kpiCard: {
    flex: 1,
    minWidth: 150,
    borderRadius: 10,
    borderWidth: 1,
    padding: 12,
  },
  kpiLabel: { fontSize: 11, fontWeight: '700', color: '#475569', textTransform: 'uppercase' },
  kpiValue: { fontSize: 22, fontWeight: '800', marginTop: 4 },
  toolbar: {
    backgroundColor: '#ffffff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: THEME.border,
    padding: 12,
    gap: 10,
  },
  filterGroupRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  filterPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 18,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  filterPillActive: { backgroundColor: THEME.primary, borderColor: THEME.primary },
  filterPillText: { fontSize: 12, fontWeight: '600', color: '#334155' },
  filterPillTextActive: { color: '#ffffff' },
  fieldPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  fieldPillActive: { backgroundColor: THEME.primaryMid, borderColor: THEME.primaryMid },
  fieldPillText: { fontSize: 11, fontWeight: '600', color: '#475569' },
  fieldPillTextActive: { color: '#ffffff' },
  searchInput: {
    backgroundColor: THEME.surfaceSubtle,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    color: THEME.textPrimary,
  },
  banner: { borderRadius: 8, padding: 10, borderWidth: 1 },
  successBanner: { backgroundColor: '#ecfdf5', borderColor: '#a7f3d0' },
  successBannerText: { fontSize: 13, fontWeight: '600', color: '#065f46' },
  errorBanner: { backgroundColor: '#fef2f2', borderColor: '#fca5a5' },
  errorBannerText: { fontSize: 13, fontWeight: '600', color: '#991b1b' },
  centered: { padding: 36, alignItems: 'center', gap: 8 },
  mutedText: { fontSize: 13, color: THEME.textMuted },
  emptyCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: THEME.border,
    padding: 28,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: THEME.textPrimary },
  emptySubtitle: { fontSize: 13, color: THEME.textMuted, textAlign: 'center', maxWidth: 460 },
  list: { gap: 12 },
  reportCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#fcd34d',
    padding: 14,
    gap: 10,
  },
  reportCardApproved: { borderColor: '#bbf7d0' },
  reportCardRejected: { borderColor: '#fecaca' },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    flexWrap: 'wrap',
    gap: 10,
  },
  titleRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  detaineeName: { fontSize: 16, fontWeight: '800', color: THEME.textPrimary },
  fieldTag: {
    backgroundColor: THEME.accentTint,
    borderWidth: 1,
    borderColor: THEME.accentBorder,
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  fieldTagText: { fontSize: 11, fontWeight: '700', color: THEME.primary },
  statusTag: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 2 },
  statusPending: { backgroundColor: '#fffbeb', borderColor: '#fcd34d' },
  statusApproved: { backgroundColor: '#dcfce7', borderColor: '#86efac' },
  statusRejected: { backgroundColor: '#fee2e2', borderColor: '#fca5a5' },
  statusTagText: { fontSize: 10, fontWeight: '800' },
  statusPendingText: { color: '#b45309' },
  statusApprovedText: { color: '#166534' },
  statusRejectedText: { color: '#991b1b' },
  metaText: { fontSize: 12, color: THEME.textMuted, marginTop: 4 },
  bold: { fontWeight: '700', color: THEME.textSecondary },
  inspectBtn: {
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  inspectBtnText: { fontSize: 12, fontWeight: '700', color: THEME.textSecondary },
  diffBox: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
    backgroundColor: THEME.surfaceSubtle,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 8,
    padding: 12,
  },
  diffCol: { flex: 1, minWidth: 180 },
  diffLabel: { fontSize: 10, fontWeight: '700', color: '#64748b', textTransform: 'uppercase' },
  diffValueCurrent: { fontSize: 14, fontWeight: '600', color: '#475569', marginTop: 2 },
  diffValueProposed: { fontSize: 15, fontWeight: '800', color: THEME.primary, marginTop: 2 },
  diffArrow: { fontSize: 18, fontWeight: '800', color: THEME.primaryMid },
  driftHint: { fontSize: 11, color: '#b45309', marginTop: 3, fontWeight: '600' },
  reporterNoteBox: {
    backgroundColor: '#f8fafc',
    borderLeftWidth: 3,
    borderLeftColor: THEME.primaryMid,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 4,
  },
  reporterNoteLabel: { fontSize: 11, fontWeight: '700', color: '#475569' },
  reporterNoteText: { fontSize: 13, color: '#1e293b', marginTop: 2 },
  reviewBox: {
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    borderRadius: 8,
    padding: 12,
    gap: 10,
  },
  reviewSectionLabel: { fontSize: 12, fontWeight: '700', color: '#92400e' },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  presetPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  presetPillActive: { backgroundColor: THEME.primary, borderColor: THEME.primary },
  presetPillText: { fontSize: 11, fontWeight: '600', color: '#334155' },
  presetPillTextActive: { color: '#ffffff' },
  reviewInputsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  inputLabel: { fontSize: 11, fontWeight: '700', color: '#475569', marginBottom: 4 },
  textInput: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
    color: THEME.textPrimary,
  },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' },
  approveBtn: {
    backgroundColor: '#15803d',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  approveBtnText: { fontSize: 12, fontWeight: '700', color: '#ffffff' },
  rejectBtn: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  rejectBtnText: { fontSize: 12, fontWeight: '700', color: '#b91c1c' },
  resolutionBox: {
    backgroundColor: '#f8fafc',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 10,
    gap: 4,
  },
  resolutionMeta: { fontSize: 12, color: '#334155' },
  resolutionNote: { fontSize: 12, color: '#475569', fontStyle: 'italic' },
  paginationRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
  },
  pageBtn: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  pageBtnText: { fontSize: 12, fontWeight: '700', color: '#334155' },
  pageIndicator: { fontSize: 12, fontWeight: '600', color: '#475569' },
  disabledBtn: { opacity: 0.45 },
});
