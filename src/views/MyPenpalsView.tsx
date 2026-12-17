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
  DetaineeSummary,
  getDetaineeDetail,
  getDetainees,
} from '../services/dataService';
import {
  buildDetentionStays,
  CorrespondenceHistoryItem,
  DetaineeDetailModal,
  DetaineeDetailRecord,
} from '../components/DetaineeDetailModal';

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

export function MyPenpalsView({ currentUser, refreshKey }: MyPenpalsViewProps) {
  const [matchStatus, setMatchStatus] = useState<'active' | 'former' | 'all'>('active');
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
      const [listRes, activeCountRes, formerCountRes] = await Promise.all([
        getDetainees({
          myMatches: true,
          matchStatus,
          search: debouncedSearch || undefined,
          limit: 200,
          offset: 0,
          sortBy: 'name',
          sortOrder: 'asc',
        }),
        getDetainees({ myMatches: true, matchStatus: 'active', limit: 1, offset: 0 }),
        getDetainees({ myMatches: true, matchStatus: 'former', limit: 1, offset: 0 }),
      ]);
      setMatches(listRes.results || []);
      setCounts({
        active: activeCountRes.total || 0,
        former: formerCountRes.total || 0,
        all: (activeCountRes.total || 0) + (formerCountRes.total || 0),
      });
    } catch (err: any) {
      setError(err?.message || 'Failed to load your penpal matches.');
    } finally {
      setLoading(false);
    }
  }, [matchStatus, debouncedSearch]);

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

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* Header Summary Card */}
      <View style={styles.headerCard}>
        <View style={{ flex: 1 }}>
          <Text style={styles.heading}>My Penpals</Text>
          <Text style={styles.subheading}>
            Signed in as {currentUser?.name || currentUser?.email}. View your active and former matches and log outreach updates on active matches.
          </Text>
        </View>
        <TouchableOpacity style={styles.refreshBtn} onPress={loadMatches}>
          <Text style={styles.refreshBtnText}>↻ Refresh</Text>
        </TouchableOpacity>
      </View>

      {/* Summary KPI Pills */}
      <View style={styles.kpiRow}>
        <View style={[styles.kpiCard, { borderColor: '#bbf7d0', backgroundColor: '#f0fdf4' }]}>
          <Text style={styles.kpiLabel}>Active Matches</Text>
          <Text style={[styles.kpiValue, { color: '#15803d' }]}>{counts.active}</Text>
        </View>
        <View style={[styles.kpiCard, { borderColor: '#e2e8f0', backgroundColor: '#ffffff' }]}>
          <Text style={styles.kpiLabel}>Former Matches</Text>
          <Text style={[styles.kpiValue, { color: '#475569' }]}>{counts.former}</Text>
        </View>
        <View style={[styles.kpiCard, { borderColor: '#bfdbfe', backgroundColor: '#eff6ff' }]}>
          <Text style={styles.kpiLabel}>Total Matched</Text>
          <Text style={[styles.kpiValue, { color: '#1d4ed8' }]}>{counts.all}</Text>
        </View>
      </View>

      {/* Filter Tabs & Search */}
      <View style={styles.toolbar}>
        <View style={styles.pillRow}>
          {(
            [
              { key: 'active', label: `Active (${counts.active})` },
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
          <ActivityIndicator size="large" color="#2563eb" />
          <Text style={styles.mutedText}>Loading your matches...</Text>
        </View>
      ) : matches.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>No matching detainees found</Text>
          <Text style={styles.emptySubtitle}>
            {matchStatus === 'active'
              ? 'You do not currently have any active penpal matches assigned. If you participate in penpal outreach, a Penpal Coordinator can assign matches to your account.'
              : 'No detainees match the current filter.'}
          </Text>
        </View>
      ) : (
        <View style={styles.cardList}>
          {matches.map(item => {
            const custody = isInCustody(item.departure_date);
            const activeMatch = Boolean(item.my_match_active);
            const isComposing = noteTargetId === item.id;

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
                        {activeMatch ? 'ACTIVE MATCH' : 'FORMER MATCH'}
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

                <View style={styles.cardFooter}>
                  <TouchableOpacity style={styles.primaryBtn} onPress={() => openDetailModal(item)}>
                    <Text style={styles.primaryBtnText}>
                      View Full Record {item.note_count ? `(${item.note_count} notes)` : ''}
                    </Text>
                  </TouchableOpacity>
                  {activeMatch ? (
                    <TouchableOpacity
                      style={styles.secondaryBtn}
                      onPress={() => {
                        if (isComposing) {
                          setNoteTargetId(null);
                          setNoteDraft('');
                        } else {
                          setNoteTargetId(item.id);
                          setNoteDraft('');
                        }
                      }}
                    >
                      <Text style={styles.secondaryBtnText}>
                        {isComposing ? 'Cancel Note' : '✉ Log Note'}
                      </Text>
                    </TouchableOpacity>
                  ) : (
                    <Text style={styles.readOnlyHint}>Former match (read-only)</Text>
                  )}
                </View>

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
  container: { flex: 1, backgroundColor: '#f8fafc' },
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
  pillRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  filterPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 18,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  filterPillActive: { backgroundColor: '#1d4ed8', borderColor: '#1d4ed8' },
  filterPillText: { fontSize: 12, fontWeight: '600', color: '#475569' },
  filterPillTextActive: { color: '#ffffff' },
  searchInput: {
    backgroundColor: '#f8fafc',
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
  inCustodyBadge: { backgroundColor: '#eff6ff', borderColor: '#bfdbfe' },
  inCustodyText: { color: '#1d4ed8' },
  departedBadge: { backgroundColor: '#fef3c7', borderColor: '#fcd34d' },
  departedText: { color: '#92400e' },
  infoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  infoItem: { minWidth: 120, flex: 1 },
  infoLabel: { fontSize: 10, fontWeight: '700', color: '#64748b', textTransform: 'uppercase' },
  infoValue: { fontSize: 13, fontWeight: '600', color: '#1e293b', marginTop: 2 },
  locNoteBox: { backgroundColor: '#f8fafc', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#e2e8f0' },
  locNoteLabel: { fontSize: 11, fontWeight: '700', color: '#475569' },
  locNoteValue: { fontSize: 13, color: '#1e293b', marginTop: 2 },
  cardFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  primaryBtn: { backgroundColor: '#2563eb', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 },
  primaryBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  secondaryBtn: {
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  secondaryBtnText: { color: '#1d4ed8', fontSize: 12, fontWeight: '700' },
  readOnlyHint: { fontSize: 12, color: '#94a3b8', fontStyle: 'italic' },
  noteComposer: {
    backgroundColor: '#f8fafc',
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
  disabledBtn: { opacity: 0.5 },
});
