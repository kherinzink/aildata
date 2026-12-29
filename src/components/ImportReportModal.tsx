import React, { useEffect, useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  ScrollView,
  TextInput,
  ActivityIndicator,
  Modal,
  Platform,
  Alert,
} from 'react-native';
import {
  ImportReportOutcomeFilter,
  ImportReportResponse,
  ImportReportRow,
  ImportReportSnapshot,
  getAdminImportReport,
  exportAdminImportReportCsv,
} from '../services/dataService';
import { ThemeColors } from '../theme/colors';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';

interface ImportReportModalProps {
  visible: boolean;
  category: string | null;
  initialRunId?: string | null;
  onClose: () => void;
}

const PAGE_SIZE = 50;

function getOutcomeBadge(outcome: string, theme: ThemeColors): { bg: string; text: string; border: string; label: string } {
  switch (outcome) {
    case 'INTRA_BATCH_MERGED_STAY':
      return { bg: theme.dangerBgStrong, text: theme.dangerText, border: theme.dangerBorder, label: 'Same-File Merged Stay' };
    case 'INTRA_BATCH_REPEAT_STAY':
      return { bg: theme.warningBgStrong, text: theme.warningText, border: theme.warningBorder, label: 'Same-File Repeat Stay' };
    case 'CURATED_MERGED_STAY':
      return { bg: theme.warningBg, text: theme.warningText, border: theme.warningBorder, label: 'DB Merged Stay' };
    case 'CURATED_REPEAT_STAY':
      return { bg: theme.purpleBg, text: theme.purpleText, border: theme.purpleBorder, label: 'DB Repeat Stay' };
    case 'CURATED_CREATED_NEW':
      return { bg: theme.accentSoft, text: theme.primaryText, border: theme.accentBorder, label: 'Split / Created New' };
    case 'CLEAN_INSERTED':
      return { bg: theme.successBgStrong, text: theme.successText, border: theme.successBorder, label: 'Clean Inserted' };
    case 'SKIPPED':
      return { bg: theme.surfaceElevated, text: theme.textSecondary, border: theme.borderMuted, label: 'Skipped' };
    case 'BATCH_INSERTED':
      return { bg: theme.accentTint, text: theme.primaryText, border: theme.accentBorder, label: 'Batch Inserted' };
    default:
      return { bg: theme.canvas, text: theme.textMuted, border: theme.borderMuted, label: 'Legacy (No Report)' };
  }
}

function formatSnapshotSummary(snap?: ImportReportSnapshot | null): string {
  if (!snap) return '—';
  const parts: string[] = [];
  if (snap.name) parts.push(snap.name);
  if (snap.age) parts.push(`Age ${snap.age}`);
  if (snap.country) parts.push(snap.country);
  if (snap.ice_case_number) parts.push(`A# ${snap.ice_case_number}`);
  if (snap.jacket_number) parts.push(`Jkt ${snap.jacket_number}`);
  if (snap.book_date_gcj) parts.push(`Booked ${snap.book_date_gcj}`);
  if (snap.hasStay === false) {
    parts.push('(No prior stay)');
  } else if (snap.departure_date) {
    parts.push(`Dep ${snap.departure_date}`);
  } else {
    parts.push('In Custody');
  }
  if (snap.cell) parts.push(`Cell ${snap.cell}`);
  return parts.length > 0 ? parts.join(' • ') : '—';
}

export function ImportReportModal({ visible, category, initialRunId, onClose }: ImportReportModalProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const [data, setData] = useState<ImportReportResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedRunId, setSelectedRunId] = useState<string>(initialRunId || '');
  const [selectedOutcome, setSelectedOutcome] = useState<ImportReportOutcomeFilter>('ALL');
  const [searchDraft, setSearchDraft] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [expandedRawIds, setExpandedRawIds] = useState<Record<string, boolean>>({});
  const [exportingCsv, setExportingCsv] = useState(false);

  // Reset filters when opening a different import batch or specific run
  useEffect(() => {
    if (visible && category) {
      setSelectedRunId(initialRunId || '');
      setSelectedOutcome('ALL');
      setSearchDraft('');
      setAppliedSearch('');
      setOffset(0);
      setExpandedRawIds({});
      setError(null);
    }
  }, [visible, category, initialRunId]);

  const loadReport = async () => {
    if (!visible || !category) return;
    setLoading(true);
    setError(null);
    try {
      const res = await getAdminImportReport({
        category,
        runId: selectedRunId || null,
        outcome: selectedOutcome,
        search: appliedSearch || undefined,
        limit: PAGE_SIZE,
        offset,
      });
      setData(res);
    } catch (err: any) {
      setError(err.message || 'Failed to load import report.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (visible && category) {
      loadReport();
    }
  }, [visible, category, selectedRunId, selectedOutcome, appliedSearch, offset]);

  const handleApplySearch = () => {
    setOffset(0);
    setAppliedSearch(searchDraft.trim());
  };

  const handleClearSearch = () => {
    setSearchDraft('');
    setOffset(0);
    setAppliedSearch('');
  };

  const handleExportCsv = async () => {
    if (!category) return;
    setExportingCsv(true);
    try {
      const res = await exportAdminImportReportCsv({
        category,
        runId: selectedRunId || null,
        outcome: selectedOutcome,
        search: appliedSearch || undefined,
      });
      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8;' });
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', res.filename);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.URL.revokeObjectURL(url);
      } else {
        Alert.alert('Report Exported', `Generated ${res.filename} (${res.rowCount.toLocaleString()} rows).`);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to export CSV report.');
    } finally {
      setExportingCsv(false);
    }
  };

  const toggleRawJson = (rowId: string) => {
    setExpandedRawIds(prev => ({ ...prev, [rowId]: !prev[rowId] }));
  };

  if (!visible || !category) return null;

  const counts = data?.outcomeCounts || {};
  const totalFiltered = data?.totalFiltered || 0;
  const pageStart = totalFiltered === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + PAGE_SIZE, totalFiltered);
  const canPrev = offset > 0;
  const canNext = offset + PAGE_SIZE < totalFiltered;

  const filterOptions: Array<{ key: ImportReportOutcomeFilter; label: string; count: number; highlight?: boolean }> = [
    { key: 'ALL', label: 'All Rows', count: counts.ALL || 0 },
    { key: 'MERGED_ONLY', label: 'All Merges', count: counts.MERGED_ONLY || 0, highlight: (counts.MERGED_ONLY || 0) > 0 },
    { key: 'INTRA_BATCH_ONLY', label: 'Same-File Merges', count: counts.INTRA_BATCH_ONLY || 0, highlight: (counts.INTRA_BATCH_ONLY || 0) > 0 },
    { key: 'CURATED_MERGED_STAY', label: 'DB Stay Merges', count: counts.CURATED_MERGED_STAY || 0 },
    { key: 'CURATED_REPEAT_STAY', label: 'DB Repeat Stays', count: counts.CURATED_REPEAT_STAY || 0 },
    { key: 'CURATED_CREATED_NEW', label: 'Split / New', count: counts.CURATED_CREATED_NEW || 0 },
    { key: 'CLEAN_INSERTED', label: 'Clean Inserted', count: counts.CLEAN_INSERTED || 0 },
    { key: 'SKIPPED', label: 'Skipped', count: counts.SKIPPED || 0 },
  ];
  if ((counts.BATCH_INSERTED || 0) > 0) {
    filterOptions.push({ key: 'BATCH_INSERTED', label: 'Batch Inserted', count: counts.BATCH_INSERTED || 0 });
  }
  if ((counts.LEGACY || 0) > 0) {
    filterOptions.push({ key: 'LEGACY', label: 'Legacy', count: counts.LEGACY || 0 });
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.container}>
          {/* Header */}
          <View style={styles.header}>
            <View style={{ flex: 1, minWidth: 200 }}>
              <Text style={styles.title}>📋 Staging Import Report</Text>
              <Text style={styles.subtitle} numberOfLines={1}>
                Import Batch: {category}
              </Text>
            </View>
            <View style={styles.headerActions}>
              <TouchableOpacity
                style={[styles.exportBtn, (exportingCsv || totalFiltered === 0) && styles.disabledBtn]}
                onPress={handleExportCsv}
                disabled={exportingCsv || totalFiltered === 0}
              >
                {exportingCsv ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <Text style={styles.exportBtnText}>📥 Export CSV</Text>
                )}
              </TouchableOpacity>
              <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
                <Text style={styles.closeBtnText}>✕ Close</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Import Run Selector (when multiple runs exist for this category) */}
          {data && data.runs.length > 1 && (
            <View style={styles.runBar}>
              <Text style={styles.runBarLabel}>Import Run:</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pillRow}>
                <TouchableOpacity
                  style={[styles.runPill, selectedRunId === '' && styles.runPillActive]}
                  onPress={() => {
                    setSelectedRunId('');
                    setOffset(0);
                  }}
                >
                  <Text style={[styles.runPillText, selectedRunId === '' && styles.runPillTextActive]}>
                    All Runs ({data.runs.length})
                  </Text>
                </TouchableOpacity>
                {data.runs.map((run, idx) => {
                  const active = selectedRunId === run.runId;
                  const shortDate = run.startedAt ? run.startedAt.replace('T', ' ').slice(0, 16) : `Run ${idx + 1}`;
                  return (
                    <TouchableOpacity
                      key={run.runId}
                      style={[styles.runPill, active && styles.runPillActive]}
                      onPress={() => {
                        setSelectedRunId(run.runId);
                        setOffset(0);
                      }}
                    >
                      <Text style={[styles.runPillText, active && styles.runPillTextActive]}>
                        {run.runId === 'legacy' ? 'Legacy' : shortDate} • {run.totalRows.toLocaleString()} rows
                        {run.intraBatchCount > 0 ? ` (${run.intraBatchCount} same-file)` : ''}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          )}

          {/* Outcome Filter Pills */}
          <View style={styles.filterSection}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pillRow}>
              {filterOptions.map(opt => {
                const active = selectedOutcome === opt.key;
                return (
                  <TouchableOpacity
                    key={opt.key}
                    style={[
                      styles.filterPill,
                      opt.highlight && !active && styles.filterPillWarn,
                      active && styles.filterPillActive,
                    ]}
                    onPress={() => {
                      setSelectedOutcome(opt.key);
                      setOffset(0);
                    }}
                  >
                    <Text
                      style={[
                        styles.filterPillText,
                        opt.highlight && !active && styles.filterPillWarnText,
                        active && styles.filterPillTextActive,
                      ]}
                    >
                      {opt.label} ({opt.count.toLocaleString()})
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>

          {/* Search Bar */}
          <View style={styles.searchRow}>
            <TextInput
              style={styles.searchInput}
              placeholder="Search name, ICE A#, jacket #, detainee ID, or match reason..."
              placeholderTextColor={theme.placeholder}
              value={searchDraft}
              onChangeText={setSearchDraft}
              onSubmitEditing={handleApplySearch}
            />
            <TouchableOpacity style={styles.searchBtn} onPress={handleApplySearch}>
              <Text style={styles.searchBtnText}>Search</Text>
            </TouchableOpacity>
            {appliedSearch !== '' && (
              <TouchableOpacity style={styles.clearBtn} onPress={handleClearSearch}>
                <Text style={styles.clearBtnText}>Clear</Text>
              </TouchableOpacity>
            )}
          </View>

          {error && (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>⚠️ {error}</Text>
            </View>
          )}

          {/* Rows List */}
          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            {loading && !data ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="large" color={theme.primaryText} />
                <Text style={styles.centerText}>Loading import report...</Text>
              </View>
            ) : !data || data.rows.length === 0 ? (
              <View style={styles.centerBox}>
                <Text style={styles.emptyTitle}>No matching rows</Text>
                <Text style={styles.centerText}>Try clearing filters or selecting another outcome.</Text>
              </View>
            ) : (
              data.rows.map((row: ImportReportRow) => {
                const badge = getOutcomeBadge(row.outcome, theme);
                const inc = row.report?.incoming || null;
                const ex = row.report?.existing || null;
                const changes = row.report?.fieldChanges || [];
                const isRawExpanded = Boolean(expandedRawIds[row.id]);
                const rowDisplayNum = row.sourceRowIndex !== null ? `#${row.sourceRowIndex + 1}` : '—';

                return (
                  <View key={row.id} style={styles.rowCard}>
                    <View style={styles.rowTop}>
                      <View style={styles.rowTopLeft}>
                        <Text style={styles.rowNumText}>Row {rowDisplayNum}</Text>
                        <View style={[styles.badge, { backgroundColor: badge.bg, borderColor: badge.border }]}>
                          <Text style={[styles.badgeText, { color: badge.text }]}>{badge.label}</Text>
                        </View>
                        {row.matchType && (
                          <View style={styles.metaChip}>
                            <Text style={styles.metaChipText}>{row.matchType}</Text>
                          </View>
                        )}
                        {row.report?.decision?.hadManualOverrides && (
                          <View style={[styles.metaChip, { backgroundColor: theme.warningBg, borderColor: theme.warningBorder }]}>
                            <Text style={[styles.metaChipText, { color: theme.warningText }]}>Manual Override</Text>
                          </View>
                        )}
                      </View>
                      <TouchableOpacity style={styles.rawToggleBtn} onPress={() => toggleRawJson(row.id)}>
                        <Text style={styles.rawToggleText}>{isRawExpanded ? 'Hide Raw' : 'Raw Row'}</Text>
                      </TouchableOpacity>
                    </View>

                    {row.matchReason ? (
                      <Text style={styles.reasonText}>{row.matchReason}</Text>
                    ) : row.outcome === 'LEGACY' ? (
                      <Text style={styles.mutedText}>
                        Imported prior to per-row staging report tracking (raw row still preserved below).
                      </Text>
                    ) : null}

                    {/* Linked Relational IDs */}
                    {(row.targetDetaineeId || row.targetDetentionId) && (
                      <View style={styles.idRow}>
                        {row.targetDetaineeId && (
                          <Text style={styles.idChip}>Detainee: {row.targetDetaineeId}</Text>
                        )}
                        {row.targetDetentionId && (
                          <Text style={styles.idChip}>Stay: {row.targetDetentionId}</Text>
                        )}
                        {ex?.matchedBatchRowIndex !== undefined && (
                          <Text style={[styles.idChip, styles.idChipWarn]}>
                            Merged into Same-File Row #{ex.matchedBatchRowIndex + 1}
                          </Text>
                        )}
                      </View>
                    )}

                    {/* Incoming vs Existing Snapshots */}
                    {inc && (
                      <View style={styles.snapshotBox}>
                        <Text style={styles.snapshotLabel}>Incoming:</Text>
                        <Text style={styles.snapshotValue}>{formatSnapshotSummary(inc)}</Text>
                      </View>
                    )}
                    {ex && (
                      <View style={[styles.snapshotBox, styles.snapshotExistingBox]}>
                        <Text style={styles.snapshotLabel}>
                          {ex.matchedBatchRowIndex !== undefined
                            ? `Earlier Row #${ex.matchedBatchRowIndex + 1}:`
                            : 'Existing DB:'}
                        </Text>
                        <Text style={styles.snapshotValue}>{formatSnapshotSummary(ex)}</Text>
                      </View>
                    )}

                    {/* Effective Field Changes */}
                    {changes.length > 0 && (
                      <View style={styles.changesBox}>
                        <Text style={styles.changesTitle}>Fields Updated ({changes.length}):</Text>
                        {changes.map((c, cIdx) => (
                          <Text key={`${row.id}_chg_${cIdx}`} style={styles.changeItem}>
                            • <Text style={{ fontWeight: '700' }}>{c.field}</Text>:{' '}
                            <Text style={{ color: theme.textMuted }}>{c.before ?? '(empty)'}</Text>
                            {' → '}
                            <Text style={{ color: theme.textPrimary, fontWeight: '600' }}>{c.after ?? '(empty)'}</Text>
                          </Text>
                        ))}
                      </View>
                    )}

                    {isRawExpanded && row.rawRow && (
                      <View style={styles.rawBox}>
                        <Text style={styles.rawText}>{JSON.stringify(row.rawRow, null, 2)}</Text>
                      </View>
                    )}
                  </View>
                );
              })
            )}
          </ScrollView>

          {/* Footer Pagination */}
          <View style={styles.footer}>
            <Text style={styles.footerText}>
              {loading
                ? 'Refreshing...'
                : totalFiltered === 0
                  ? '0 rows'
                  : `Showing ${pageStart.toLocaleString()}–${pageEnd.toLocaleString()} of ${totalFiltered.toLocaleString()} rows`}
            </Text>
            <View style={styles.paginationRow}>
              <TouchableOpacity
                style={[styles.pageBtn, (!canPrev || loading) && styles.disabledBtn]}
                disabled={!canPrev || loading}
                onPress={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                <Text style={styles.pageBtnText}>← Prev</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.pageBtn, (!canNext || loading) && styles.disabledBtn]}
                disabled={!canNext || loading}
                onPress={() => setOffset(offset + PAGE_SIZE)}
              >
                <Text style={styles.pageBtnText}>Next →</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const baseStyles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  container: {
    width: '100%',
    maxWidth: 1020,
    maxHeight: '92%',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 14,
    backgroundColor: '#f2fafb',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0f172a',
  },
  subtitle: {
    fontSize: 12,
    color: '#475569',
    marginTop: 2,
  },
  headerActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  exportBtn: {
    backgroundColor: '#236b85',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6,
  },
  exportBtnText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 12,
  },
  closeBtn: {
    backgroundColor: '#e2e8f0',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6,
  },
  closeBtnText: {
    color: '#1e293b',
    fontWeight: '700',
    fontSize: 12,
  },
  disabledBtn: {
    opacity: 0.45,
  },
  runBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 8,
    backgroundColor: '#f1f5f9',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  runBarLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  runPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  runPillActive: {
    backgroundColor: '#1e293b',
    borderColor: '#1e293b',
  },
  runPillText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#334155',
  },
  runPillTextActive: {
    color: '#ffffff',
  },
  filterSection: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    backgroundColor: '#ffffff',
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  filterPill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  filterPillWarn: {
    backgroundColor: '#fff7ed',
    borderColor: '#fdba74',
  },
  filterPillActive: {
    backgroundColor: '#1c576d',
    borderColor: '#1c576d',
  },
  filterPillText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  filterPillWarnText: {
    color: '#9a3412',
  },
  filterPillTextActive: {
    color: '#ffffff',
  },
  searchRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    backgroundColor: '#f2fafb',
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
    color: '#0f172a',
  },
  searchBtn: {
    backgroundColor: '#1c576d',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 6,
  },
  searchBtnText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 12,
  },
  clearBtn: {
    backgroundColor: '#e2e8f0',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 6,
  },
  clearBtnText: {
    color: '#334155',
    fontWeight: '600',
    fontSize: 12,
  },
  errorBox: {
    marginHorizontal: 18,
    marginTop: 10,
    padding: 10,
    borderRadius: 6,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fca5a5',
  },
  errorText: {
    color: '#b91c1c',
    fontSize: 13,
    fontWeight: '600',
  },
  body: {
    flex: 1,
  },
  bodyContent: {
    padding: 16,
    gap: 10,
  },
  centerBox: {
    paddingVertical: 40,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#334155',
  },
  centerText: {
    fontSize: 13,
    color: '#64748b',
  },
  rowCard: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 8,
    padding: 12,
    gap: 6,
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  rowTopLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  rowNumText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0f172a',
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    borderWidth: 1,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  metaChip: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  metaChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  rawToggleBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 5,
    backgroundColor: '#f1f5f9',
  },
  rawToggleText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#334155',
  },
  reasonText: {
    fontSize: 12.5,
    color: '#1e293b',
    lineHeight: 18,
  },
  mutedText: {
    fontSize: 12,
    color: '#64748b',
    fontStyle: 'italic',
  },
  idRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  idChip: {
    fontSize: 11,
    color: '#475569',
    backgroundColor: '#f2fafb',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
  },
  idChipWarn: {
    backgroundColor: '#fef2f2',
    borderColor: '#fca5a5',
    color: '#991b1b',
    fontWeight: '700',
  },
  snapshotBox: {
    backgroundColor: '#f2fafb',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  snapshotExistingBox: {
    backgroundColor: '#fffbeb',
    borderColor: '#fde68a',
  },
  snapshotLabel: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#334155',
  },
  snapshotValue: {
    fontSize: 12,
    color: '#0f172a',
    flex: 1,
  },
  changesBox: {
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#b4edf4',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 2,
  },
  changesTitle: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#1c576d',
    marginBottom: 2,
  },
  changeItem: {
    fontSize: 12,
    color: '#1e293b',
  },
  rawBox: {
    backgroundColor: '#0f172a',
    borderRadius: 6,
    padding: 10,
    marginTop: 4,
  },
  rawText: {
    color: '#e2e8f0',
    fontSize: 11,
    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
  },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 12,
    backgroundColor: '#f2fafb',
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
  },
  footerText: {
    fontSize: 12,
    color: '#475569',
    fontWeight: '600',
  },
  paginationRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  pageBtn: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  pageBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1e293b',
  },
});
