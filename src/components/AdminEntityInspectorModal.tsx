import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  EntityInspectorResponse,
  EntityTableName,
  getAdminEntityInspection,
} from '../services/dataService';

interface AdminEntityInspectorModalProps {
  visible: boolean;
  table: EntityTableName | null;
  onClose: () => void;
}

const PAGE_SIZES = [25, 50, 100] as const;

export function AdminEntityInspectorModal({
  visible,
  table,
  onClose,
}: AdminEntityInspectorModalProps) {
  const [mode, setMode] = useState<'grouped' | 'rows'>('grouped');
  const [groupBy, setGroupBy] = useState<string | undefined>(undefined);
  const [repeatsOnly, setRepeatsOnly] = useState<boolean>(false);
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [sortBy, setSortBy] = useState<'count' | 'label'>('count');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [pageSize, setPageSize] = useState<number>(25);
  const [page, setPage] = useState<number>(1);

  const [data, setData] = useState<EntityInspectorResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef<number>(0);

  // Reset controls whenever a different table is opened
  useEffect(() => {
    if (visible && table) {
      setMode('grouped');
      setGroupBy(undefined);
      setRepeatsOnly(false);
      setSearchInput('');
      setDebouncedSearch('');
      setSortBy('count');
      setSortOrder('desc');
      setPage(1);
      setError(null);
      setData(null);
    }
  }, [visible, table]);

  // Debounce search text
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const fetchData = useCallback(async () => {
    if (!visible || !table) return;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await getAdminEntityInspection({
        table,
        mode,
        groupBy,
        repeatsOnly: mode === 'grouped' ? repeatsOnly : false,
        search: debouncedSearch || undefined,
        sortBy,
        sortOrder,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      if (seq !== requestSeqRef.current) return;
      setData(res);
      if (!groupBy && res.groupBy) {
        setGroupBy(res.groupBy);
      }
    } catch (err: any) {
      if (seq !== requestSeqRef.current) return;
      setError(err?.message || 'Failed to load entity records');
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [visible, table, mode, groupBy, repeatsOnly, debouncedSearch, sortBy, sortOrder, pageSize, page]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  if (!visible || !table) return null;

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const startIdx = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endIdx = Math.min(page * pageSize, total);
  const columns = data?.columns || [];
  const rows = data?.rows || [];
  const groupOptions = data?.groupOptions || [];

  const getColWidth = (colKey: string, colLabel: string): number => {
    if (colKey === 'count' || colKey === 'id' || colKey === 'age' || colKey === 'sex') return 88;
    if (colKey.endsWith('_count') || colKey.startsWith('distinct_') || colKey === 'with_habeas' || colKey === 'with_ice_case' || colKey === 'total_refs' || colKey === 'detention_refs' || colKey === 'linked_proceedings') {
      return 120;
    }
    if (colKey === 'label' || colKey === 'notes' || colKey === 'note' || colKey === 'charge_description' || colKey === 'sample_charges' || colKey === 'sample_names' || colKey === 'habeas_notes') {
      return 260;
    }
    if (colLabel.length > 14) return 160;
    return 140;
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.modalCard}>
          {/* Header */}
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <View style={styles.titleRow}>
                <Text style={styles.title}>🗄️ {table}</Text>
                <View style={styles.adminPill}>
                  <Text style={styles.adminPillText}>ADMIN INSPECTOR</Text>
                </View>
              </View>
              <Text style={styles.subtitle}>
                Total rows: <Text style={styles.bold}>{data?.totalTableRows ?? '…'}</Text>
                {mode === 'grouped' && data ? (
                  <>
                    {' • '}Groups matching filter: <Text style={styles.bold}>{data.total}</Text>
                    {' • '}Groups with repeats (&gt;1):{' '}
                    <Text style={[styles.bold, data.repeatGroupsCount > 0 && { color: '#b45309' }]}>
                      {data.repeatGroupsCount}
                    </Text>
                  </>
                ) : data ? (
                  <>
                    {' • '}Matching rows: <Text style={styles.bold}>{data.total}</Text>
                  </>
                ) : null}
              </Text>
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={onClose} accessibilityLabel="Close entity inspector">
              <Text style={styles.closeBtnText}>✕</Text>
            </TouchableOpacity>
          </View>

          {/* Controls Toolbar */}
          <View style={styles.controls}>
            {/* Mode Switch */}
            <View style={styles.controlRow}>
              <View style={styles.pillGroup}>
                <TouchableOpacity
                  style={[styles.modePill, mode === 'grouped' && styles.modePillActive]}
                  onPress={() => {
                    setMode('grouped');
                    setPage(1);
                  }}
                >
                  <Text style={[styles.modePillText, mode === 'grouped' && styles.modePillTextActive]}>
                    📊 Counts &amp; Repeats
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.modePill, mode === 'rows' && styles.modePillActive]}
                  onPress={() => {
                    setMode('rows');
                    setPage(1);
                  }}
                >
                  <Text style={[styles.modePillText, mode === 'rows' && styles.modePillTextActive]}>
                    📄 Raw Rows
                  </Text>
                </TouchableOpacity>
              </View>

              {mode === 'grouped' && (
                <TouchableOpacity
                  style={[styles.repeatToggle, repeatsOnly && styles.repeatToggleActive]}
                  onPress={() => {
                    setRepeatsOnly(prev => !prev);
                    setPage(1);
                  }}
                >
                  <Text style={[styles.repeatToggleText, repeatsOnly && styles.repeatToggleTextActive]}>
                    {repeatsOnly ? '✓ Repeats Only (>1)' : '🔁 Repeats Only (>1)'}
                    {data ? ` (${data.repeatGroupsCount})` : ''}
                  </Text>
                </TouchableOpacity>
              )}
            </View>

            {/* Group By + Sort (Grouped mode) */}
            {mode === 'grouped' && (
              <View style={styles.controlRow}>
                {groupOptions.length > 1 && (
                  <View style={styles.pillGroup}>
                    <Text style={styles.controlLabel}>Group by:</Text>
                    {groupOptions.map(opt => {
                      const active = (groupBy || data?.groupBy) === opt.key;
                      return (
                        <TouchableOpacity
                          key={opt.key}
                          style={[styles.filterPill, active && styles.filterPillActive]}
                          onPress={() => {
                            setGroupBy(opt.key);
                            setPage(1);
                          }}
                        >
                          <Text style={[styles.filterPillText, active && styles.filterPillTextActive]}>
                            {opt.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                )}

                <View style={styles.pillGroup}>
                  <Text style={styles.controlLabel}>Sort:</Text>
                  {(
                    [
                      { key: 'count_desc', label: 'Highest Count', sb: 'count', so: 'desc' },
                      { key: 'count_asc', label: 'Lowest Count', sb: 'count', so: 'asc' },
                      { key: 'label_asc', label: 'A → Z', sb: 'label', so: 'asc' },
                    ] as const
                  ).map(opt => {
                    const active = sortBy === opt.sb && sortOrder === opt.so;
                    return (
                      <TouchableOpacity
                        key={opt.key}
                        style={[styles.filterPill, active && styles.filterPillActive]}
                        onPress={() => {
                          setSortBy(opt.sb);
                          setSortOrder(opt.so);
                          setPage(1);
                        }}
                      >
                        <Text style={[styles.filterPillText, active && styles.filterPillTextActive]}>
                          {opt.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            )}

            {/* Search */}
            <View style={styles.searchRow}>
              <TextInput
                style={styles.searchInput}
                placeholder={`Filter ${table}...`}
                placeholderTextColor="#94a3b8"
                value={searchInput}
                onChangeText={setSearchInput}
                autoCapitalize="none"
              />
              {searchInput.length > 0 && (
                <TouchableOpacity style={styles.clearBtn} onPress={() => setSearchInput('')}>
                  <Text style={styles.clearBtnText}>Clear</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity style={styles.refreshBtn} onPress={fetchData}>
                <Text style={styles.refreshBtnText}>↻</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Table Content */}
          <View style={styles.tableWrap}>
            {error ? (
              <View style={styles.centered}>
                <Text style={styles.errorText}>⚠️ {error}</Text>
              </View>
            ) : loading && !data ? (
              <View style={styles.centered}>
                <ActivityIndicator size="large" color="#2563eb" />
                <Text style={styles.mutedText}>Querying {table}...</Text>
              </View>
            ) : rows.length === 0 ? (
              <View style={styles.centered}>
                <Text style={styles.emptyTitle}>No matching records</Text>
                <Text style={styles.mutedText}>
                  {repeatsOnly
                    ? 'No repeated values (count > 1) found for this grouping.'
                    : 'Try adjusting your search or filter.'}
                </Text>
              </View>
            ) : (
              <ScrollView horizontal contentContainerStyle={{ minWidth: '100%' }}>
                <View style={{ flex: 1 }}>
                  {/* Header row */}
                  <View style={styles.tableHeaderRow}>
                    {columns.map(col => (
                      <View
                        key={col.key}
                        style={[
                          styles.cell,
                          { width: getColWidth(col.key, col.label) },
                          col.align === 'right' && styles.cellRight,
                        ]}
                      >
                        <Text style={styles.tableHeaderText} numberOfLines={1}>
                          {col.label}
                        </Text>
                      </View>
                    ))}
                  </View>

                  {/* Body rows */}
                  <ScrollView style={styles.tableBody}>
                    {loading && (
                      <View style={styles.inlineLoading}>
                        <ActivityIndicator size="small" color="#2563eb" />
                        <Text style={styles.mutedText}>Updating...</Text>
                      </View>
                    )}
                    {rows.map((row, idx) => {
                      const countVal = typeof row.count === 'number' ? row.count : Number(row.count);
                      const isRepeatRow = mode === 'grouped' && Number.isFinite(countVal) && countVal > 1;
                      return (
                        <View
                          key={`${page}-${idx}`}
                          style={[
                            styles.tableRow,
                            idx % 2 === 1 && styles.tableRowAlt,
                          ]}
                        >
                          {columns.map(col => {
                            const raw = row[col.key];
                            const textVal = raw === null || raw === undefined || raw === '' ? '—' : String(raw);
                            const isCountBadge = mode === 'grouped' && col.key === 'count';
                            return (
                              <View
                                key={col.key}
                                style={[
                                  styles.cell,
                                  { width: getColWidth(col.key, col.label) },
                                  col.align === 'right' && styles.cellRight,
                                ]}
                              >
                                {isCountBadge ? (
                                  <View style={[styles.countBadge, isRepeatRow ? styles.countBadgeRepeat : styles.countBadgeSingle]}>
                                    <Text style={[styles.countBadgeText, isRepeatRow ? styles.countBadgeTextRepeat : styles.countBadgeTextSingle]}>
                                      {textVal}
                                    </Text>
                                  </View>
                                ) : (
                                  <Text style={styles.cellText} numberOfLines={3}>
                                    {textVal}
                                  </Text>
                                )}
                              </View>
                            );
                          })}
                        </View>
                      );
                    })}
                  </ScrollView>
                </View>
              </ScrollView>
            )}
          </View>

          {/* Footer Pagination */}
          <View style={styles.footer}>
            <View style={styles.pageSizeGroup}>
              <Text style={styles.footerMeta}>
                Showing {startIdx}–{endIdx} of {total}
              </Text>
              <View style={styles.pillGroup}>
                {PAGE_SIZES.map(sz => (
                  <TouchableOpacity
                    key={sz}
                    style={[styles.sizePill, pageSize === sz && styles.sizePillActive]}
                    onPress={() => {
                      setPageSize(sz);
                      setPage(1);
                    }}
                  >
                    <Text style={[styles.sizePillText, pageSize === sz && styles.sizePillTextActive]}>
                      {sz}/pg
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            <View style={styles.pageNav}>
              <TouchableOpacity
                style={[styles.pageBtn, page <= 1 && styles.disabledBtn]}
                disabled={page <= 1 || loading}
                onPress={() => setPage(1)}
              >
                <Text style={styles.pageBtnText}>«</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.pageBtn, page <= 1 && styles.disabledBtn]}
                disabled={page <= 1 || loading}
                onPress={() => setPage(p => Math.max(1, p - 1))}
              >
                <Text style={styles.pageBtnText}>‹ Prev</Text>
              </TouchableOpacity>
              <Text style={styles.pageIndicator}>
                Page {page} / {totalPages}
              </Text>
              <TouchableOpacity
                style={[styles.pageBtn, page >= totalPages && styles.disabledBtn]}
                disabled={page >= totalPages || loading}
                onPress={() => setPage(p => Math.min(totalPages, p + 1))}
              >
                <Text style={styles.pageBtnText}>Next ›</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.pageBtn, page >= totalPages && styles.disabledBtn]}
                disabled={page >= totalPages || loading}
                onPress={() => setPage(totalPages)}
              >
                <Text style={styles.pageBtnText}>»</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    width: '100%',
    maxWidth: 960,
    maxHeight: '90%',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
  },
  header: {
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  title: { fontSize: 18, fontWeight: '800', color: '#0f172a' },
  adminPill: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
  },
  adminPillText: { fontSize: 10, fontWeight: '700', color: '#b91c1c' },
  subtitle: { fontSize: 12, color: '#64748b', marginTop: 4 },
  bold: { fontWeight: '700', color: '#1e293b' },
  closeBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: '#f1f5f9',
  },
  closeBtnText: { fontSize: 15, fontWeight: '700', color: '#475569' },
  controls: {
    padding: 12,
    backgroundColor: '#f8fafc',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    gap: 8,
  },
  controlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  pillGroup: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  controlLabel: { fontSize: 11, fontWeight: '700', color: '#64748b', textTransform: 'uppercase' },
  modePill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  modePillActive: { backgroundColor: '#0f172a', borderColor: '#0f172a' },
  modePillText: { fontSize: 12, fontWeight: '600', color: '#334155' },
  modePillTextActive: { color: '#ffffff' },
  repeatToggle: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 18,
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fcd34d',
  },
  repeatToggleActive: { backgroundColor: '#d97706', borderColor: '#b45309' },
  repeatToggleText: { fontSize: 12, fontWeight: '700', color: '#92400e' },
  repeatToggleTextActive: { color: '#ffffff' },
  filterPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 14,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  filterPillActive: { backgroundColor: '#1d4ed8', borderColor: '#1d4ed8' },
  filterPillText: { fontSize: 11, fontWeight: '600', color: '#475569' },
  filterPillTextActive: { color: '#ffffff' },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchInput: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    fontSize: 13,
    color: '#0f172a',
  },
  clearBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#f1f5f9',
  },
  clearBtnText: { fontSize: 12, fontWeight: '600', color: '#475569' },
  refreshBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  refreshBtnText: { fontSize: 13, fontWeight: '700', color: '#334155' },
  tableWrap: { flex: 1, minHeight: 240, maxHeight: 440 },
  centered: { padding: 36, alignItems: 'center', justifyContent: 'center', gap: 8 },
  errorText: { color: '#b91c1c', fontSize: 13, fontWeight: '600' },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: '#1e293b' },
  mutedText: { fontSize: 12, color: '#64748b' },
  tableHeaderRow: {
    flexDirection: 'row',
    backgroundColor: '#f1f5f9',
    borderBottomWidth: 1,
    borderBottomColor: '#cbd5e1',
  },
  tableHeaderText: { fontSize: 11, fontWeight: '700', color: '#334155', textTransform: 'uppercase' },
  tableBody: { flex: 1 },
  inlineLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    padding: 6,
    backgroundColor: '#eff6ff',
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    alignItems: 'center',
  },
  tableRowAlt: { backgroundColor: '#f8fafc' },
  cell: { paddingHorizontal: 12, paddingVertical: 9, justifyContent: 'center' },
  cellRight: { alignItems: 'flex-end' },
  cellText: { fontSize: 12, color: '#1e293b' },
  countBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, borderWidth: 1 },
  countBadgeRepeat: { backgroundColor: '#fffbeb', borderColor: '#fcd34d' },
  countBadgeSingle: { backgroundColor: '#f1f5f9', borderColor: '#e2e8f0' },
  countBadgeText: { fontSize: 11, fontWeight: '700' },
  countBadgeTextRepeat: { color: '#b45309' },
  countBadgeTextSingle: { color: '#475569' },
  footer: {
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  pageSizeGroup: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  footerMeta: { fontSize: 12, color: '#475569', fontWeight: '600' },
  sizePill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  sizePillActive: { backgroundColor: '#1d4ed8', borderColor: '#1d4ed8' },
  sizePillText: { fontSize: 11, fontWeight: '600', color: '#475569' },
  sizePillTextActive: { color: '#ffffff' },
  pageNav: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pageBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  pageBtnText: { fontSize: 12, fontWeight: '600', color: '#334155' },
  pageIndicator: { fontSize: 12, fontWeight: '700', color: '#1e293b', paddingHorizontal: 4 },
  disabledBtn: { opacity: 0.4 },
});
