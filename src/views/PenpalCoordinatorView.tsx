import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  DetaineeSummary,
  exportPenpalRosterCsv,
  getDetaineeDetail,
  getDetainees,
  getPenpalVolunteers,
  linkLegacyPenpal,
  PenpalDirectoryResponse,
  PenpalVolunteer,
  updateDetainee,
} from '../services/dataService';
import {
  buildDetentionStays,
  CorrespondenceHistoryItem,
  DetaineeDetailModal,
  DetaineeDetailRecord,
} from '../components/DetaineeDetailModal';

interface PenpalCoordinatorViewProps {
  refreshKey?: number;
  onDataChanged?: () => void;
}

type CoordinatorSubTab = 'roster' | 'volunteers' | 'legacy' | 'export';
type RosterPreset = 'unassigned_active' | 'assigned_active' | 'unlinked_active' | 'all_active' | 'all';
type ExportScope = 'active_matches' | 'unassigned_in_custody' | 'all_in_custody' | 'all_matches';

const PAGE_SIZE = 30;

function formatShortDate(val?: string | null): string {
  if (!val) return '—';
  const match = String(val).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : String(val);
}

export function PenpalCoordinatorView({ refreshKey, onDataChanged }: PenpalCoordinatorViewProps) {
  const [subTab, setSubTab] = useState<CoordinatorSubTab>('roster');

  // Directory & summary state
  const [directory, setDirectory] = useState<PenpalDirectoryResponse | null>(null);
  const [dirLoading, setDirLoading] = useState<boolean>(true);

  // Roster state
  const [preset, setPreset] = useState<RosterPreset>('unassigned_active');
  const [filterVolunteerId, setFilterVolunteerId] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [page, setPage] = useState<number>(0);
  const [roster, setRoster] = useState<DetaineeSummary[]>([]);
  const [rosterTotal, setRosterTotal] = useState<number>(0);
  const [rosterLoading, setRosterLoading] = useState<boolean>(true);

  // Global feedback banner
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Assign / Edit Correspondence Modal
  const [assignTarget, setAssignTarget] = useState<DetaineeSummary | null>(null);
  const [assignMode, setAssignMode] = useState<'account' | 'freetext'>('account');
  const [selectedVolunteerId, setSelectedVolunteerId] = useState<string>('');
  const [freeTextPenpal, setFreeTextPenpal] = useState<string>('');
  const [locNoteDraft, setLocNoteDraft] = useState<string>('');
  const [savingAssign, setSavingAssign] = useState<boolean>(false);

  // Legacy Linker state
  const [legacyTargetUserMap, setLegacyTargetUserMap] = useState<Record<string, string>>({});
  const [includeHistory, setIncludeHistory] = useState<boolean>(true);
  const [linkingName, setLinkingName] = useState<string | null>(null);

  // Export CSV state
  const [exportScope, setExportScope] = useState<ExportScope>('active_matches');
  const [exportVolunteerId, setExportVolunteerId] = useState<string>('');
  const [exporting, setExporting] = useState<boolean>(false);
  const [exportedCsvPreview, setExportedCsvPreview] = useState<{ filename: string; rowCount: number; csv: string } | null>(null);

  // Detail modal state
  const [selectedRecord, setSelectedRecord] = useState<DetaineeDetailRecord | null>(null);
  const [detailModalVisible, setDetailModalVisible] = useState<boolean>(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
      setPage(0);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const showBanner = (type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
    setTimeout(() => {
      setBanner(prev => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const loadDirectory = useCallback(async () => {
    setDirLoading(true);
    try {
      const res = await getPenpalVolunteers();
      setDirectory(res);
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to load penpal directory.');
    } finally {
      setDirLoading(false);
    }
  }, []);

  const loadRoster = useCallback(async () => {
    setRosterLoading(true);
    try {
      let custody: 'active' | 'released' | 'all' = 'all';
      let penpalFilter: 'unassigned' | 'assigned' | 'linked' | 'unlinked' | 'all' = 'all';

      if (filterVolunteerId) {
        custody = 'all';
        penpalFilter = 'all';
      } else if (preset === 'unassigned_active') {
        custody = 'active';
        penpalFilter = 'unassigned';
      } else if (preset === 'assigned_active') {
        custody = 'active';
        penpalFilter = 'assigned';
      } else if (preset === 'unlinked_active') {
        custody = 'all';
        penpalFilter = 'unlinked';
      } else if (preset === 'all_active') {
        custody = 'active';
      }

      const res = await getDetainees({
        search: debouncedSearch || undefined,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        sortBy: 'book_date_gcj',
        sortOrder: 'desc',
        custody,
        penpalFilter,
        penpalUserId: filterVolunteerId || undefined,
      });
      setRoster(res.results || []);
      setRosterTotal(res.total || 0);
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to load detainees.');
    } finally {
      setRosterLoading(false);
    }
  }, [preset, filterVolunteerId, debouncedSearch, page]);

  useEffect(() => {
    loadDirectory();
  }, [loadDirectory, refreshKey]);

  useEffect(() => {
    loadRoster();
  }, [loadRoster, refreshKey]);

  const refreshAll = async () => {
    await Promise.all([loadDirectory(), loadRoster()]);
    onDataChanged?.();
  };

  const openAssignModal = (d: DetaineeSummary) => {
    setAssignTarget(d);
    if (d.penpal_user_id) {
      setAssignMode('account');
      setSelectedVolunteerId(d.penpal_user_id);
      setFreeTextPenpal(d.penpal || '');
    } else if (d.penpal && d.penpal.trim()) {
      setAssignMode('freetext');
      setSelectedVolunteerId('');
      setFreeTextPenpal(d.penpal);
    } else {
      setAssignMode((directory?.volunteers?.length || 0) > 0 ? 'account' : 'freetext');
      setSelectedVolunteerId('');
      setFreeTextPenpal('');
    }
    setLocNoteDraft(d.loc_note || '');
  };

  const handleSaveAssignment = async () => {
    if (!assignTarget) return;
    setSavingAssign(true);
    try {
      const payload: Record<string, any> = { loc_note: locNoteDraft.trim() };
      if (assignMode === 'account') {
        if (!selectedVolunteerId) {
          showBanner('error', 'Select an active volunteer account or switch to Free-Text mode.');
          setSavingAssign(false);
          return;
        }
        payload.penpal_user_id = selectedVolunteerId;
      } else {
        payload.penpal = freeTextPenpal.trim();
        payload.penpal_user_id = null;
      }

      await updateDetainee(assignTarget.id, payload);
      setAssignTarget(null);
      showBanner('success', `Updated penpal assignment for ${assignTarget.name || 'detainee'}.`);
      await refreshAll();
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to save assignment.');
    } finally {
      setSavingAssign(false);
    }
  };

  const handleEndAssignment = async () => {
    if (!assignTarget) return;
    setSavingAssign(true);
    try {
      await updateDetainee(assignTarget.id, {
        penpal: '',
        penpal_user_id: null,
        loc_note: locNoteDraft.trim(),
      });
      setAssignTarget(null);
      showBanner('success', `Ended active penpal assignment for ${assignTarget.name || 'detainee'} (moved to history).`);
      await refreshAll();
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to end penpal assignment.');
    } finally {
      setSavingAssign(false);
    }
  };

  const handleLinkLegacy = async (penpalName: string) => {
    const userId = legacyTargetUserMap[penpalName];
    if (!userId) {
      showBanner('error', `Choose a registered volunteer account to link "${penpalName}".`);
      return;
    }
    setLinkingName(penpalName);
    try {
      const res = await linkLegacyPenpal(penpalName, userId, includeHistory);
      showBanner('success', `Linked ${res.updatedRows} correspondence row(s) for "${penpalName}" to ${res.linkedDisplayName}.`);
      await refreshAll();
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to link legacy penpal name.');
    } finally {
      setLinkingName(null);
    }
  };

  const handleExportCsv = async () => {
    setExporting(true);
    setExportedCsvPreview(null);
    try {
      const res = await exportPenpalRosterCsv(exportScope, exportVolunteerId || undefined);
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', res.filename);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      } else {
        setExportedCsvPreview({ filename: res.filename, rowCount: res.rowCount, csv: res.csv });
      }
      showBanner('success', `Exported ${res.rowCount} record(s) to ${res.filename} (logged to audit trail).`);
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to export penpal roster CSV.');
    } finally {
      setExporting(false);
    }
  };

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
      canAddCorrespondenceNote: true,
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
      // Keep summary data if detail load fails
    }
  };

  const summary = directory?.summary;
  const coveragePct =
    summary && summary.inCustodyTotal > 0
      ? ((summary.inCustodyWithPenpal / summary.inCustodyTotal) * 100).toFixed(1)
      : '0.0';
  const volunteers: PenpalVolunteer[] = directory?.volunteers || [];
  const unlinkedNames = directory?.unlinkedNames || [];
  const totalPages = Math.max(1, Math.ceil(rosterTotal / PAGE_SIZE));
  const activeVolunteerFilterObj = volunteers.find(v => v.id === filterVolunteerId);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* Header */}
      <View style={styles.headerCard}>
        <View style={{ flex: 1 }}>
          <Text style={styles.heading}>Penpal Coordination</Text>
          <Text style={styles.subheading}>
            Match detainees with volunteer penpals, link legacy spreadsheet names to accounts, and export mailing rosters.
          </Text>
        </View>
        <TouchableOpacity style={styles.refreshBtn} onPress={refreshAll}>
          <Text style={styles.refreshBtnText}>↻ Refresh</Text>
        </TouchableOpacity>
      </View>

      {/* Summary KPIs */}
      <View style={styles.kpiRow}>
        <View style={[styles.kpiCard, { borderColor: '#fca5a5', backgroundColor: '#fef2f2' }]}>
          <Text style={styles.kpiLabel}>Unassigned In Custody</Text>
          <Text style={[styles.kpiValue, { color: '#b91c1c' }]}>
            {dirLoading ? '…' : summary?.inCustodyUnassigned ?? 0}
          </Text>
        </View>
        <View style={[styles.kpiCard, { borderColor: '#bbf7d0', backgroundColor: '#f0fdf4' }]}>
          <Text style={styles.kpiLabel}>In Custody w/ Penpal</Text>
          <Text style={[styles.kpiValue, { color: '#15803d' }]}>
            {dirLoading ? '…' : `${summary?.inCustodyWithPenpal ?? 0} (${coveragePct}%)`}
          </Text>
        </View>
        <View style={[styles.kpiCard, { borderColor: '#bfdbfe', backgroundColor: '#eff6ff' }]}>
          <Text style={styles.kpiLabel}>Active Volunteers</Text>
          <Text style={[styles.kpiValue, { color: '#1d4ed8' }]}>
            {dirLoading ? '…' : summary?.activeVolunteerCount ?? 0}
          </Text>
        </View>
        <View style={[styles.kpiCard, { borderColor: '#fde68a', backgroundColor: '#fffbeb' }]}>
          <Text style={styles.kpiLabel}>Unlinked Legacy Active</Text>
          <Text style={[styles.kpiValue, { color: '#b45309' }]}>
            {dirLoading ? '…' : summary?.unlinkedActiveCount ?? 0}
          </Text>
        </View>
      </View>

      {/* Sub-navigation */}
      <View style={styles.subTabRow}>
        {(
          [
            { key: 'roster', label: '📋 Roster & Matching' },
            { key: 'volunteers', label: `👥 Volunteers (${volunteers.length})` },
            { key: 'legacy', label: `🔗 Legacy Linker (${unlinkedNames.length})` },
            { key: 'export', label: '⬇️ Export CSV' },
          ] as const
        ).map(t => (
          <TouchableOpacity
            key={t.key}
            style={[styles.subTab, subTab === t.key && styles.subTabActive]}
            onPress={() => setSubTab(t.key)}
          >
            <Text style={[styles.subTabText, subTab === t.key && styles.subTabTextActive]}>{t.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {banner && (
        <View style={[styles.banner, banner.type === 'error' ? styles.errorBanner : styles.successBanner]}>
          <Text style={banner.type === 'error' ? styles.errorBannerText : styles.successBannerText}>
            {banner.text}
          </Text>
        </View>
      )}

      {/* SUBTAB 1: ROSTER & MATCHING */}
      {subTab === 'roster' && (
        <View style={styles.sectionCard}>
          <View style={styles.pillRow}>
            {(
              [
                { key: 'unassigned_active', label: 'Unassigned In Custody' },
                { key: 'assigned_active', label: 'Assigned In Custody' },
                { key: 'unlinked_active', label: 'Unlinked Legacy Names' },
                { key: 'all_active', label: 'All In Custody' },
                { key: 'all', label: 'All Detainees' },
              ] as const
            ).map(p => (
              <TouchableOpacity
                key={p.key}
                style={[styles.filterPill, !filterVolunteerId && preset === p.key && styles.filterPillActive]}
                onPress={() => {
                  setFilterVolunteerId('');
                  setPreset(p.key);
                  setPage(0);
                }}
              >
                <Text
                  style={[
                    styles.filterPillText,
                    !filterVolunteerId && preset === p.key && styles.filterPillTextActive,
                  ]}
                >
                  {p.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {activeVolunteerFilterObj && (
            <View style={styles.activeFilterTag}>
              <Text style={styles.activeFilterTagText}>
                Showing active matches for volunteer: {activeVolunteerFilterObj.name} ({activeVolunteerFilterObj.email})
              </Text>
              <TouchableOpacity
                onPress={() => {
                  setFilterVolunteerId('');
                  setPage(0);
                }}
              >
                <Text style={styles.clearFilterText}>✕ Clear</Text>
              </TouchableOpacity>
            </View>
          )}

          <TextInput
            style={styles.searchInput}
            placeholder="Search detainees by name, jacket #, country, cell, penpal..."
            placeholderTextColor="#94a3b8"
            value={searchQuery}
            onChangeText={setSearchQuery}
          />

          <View style={styles.paginationHeader}>
            <Text style={styles.mutedText}>
              Showing {roster.length} of {rosterTotal} detainee(s) (Page {page + 1} of {totalPages})
            </Text>
            <View style={styles.pageBtns}>
              <TouchableOpacity
                style={[styles.pageBtn, page === 0 && styles.disabledBtn]}
                disabled={page === 0}
                onPress={() => setPage(p => Math.max(0, p - 1))}
              >
                <Text style={styles.pageBtnText}>← Prev</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.pageBtn, page + 1 >= totalPages && styles.disabledBtn]}
                disabled={page + 1 >= totalPages}
                onPress={() => setPage(p => p + 1)}
              >
                <Text style={styles.pageBtnText}>Next →</Text>
              </TouchableOpacity>
            </View>
          </View>

          {rosterLoading ? (
            <View style={styles.centered}>
              <ActivityIndicator size="large" color="#2563eb" />
            </View>
          ) : roster.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>No detainees match this filter.</Text>
            </View>
          ) : (
            <View style={{ gap: 10 }}>
              {roster.map(d => (
                <View key={d.id} style={styles.detaineeRow}>
                  <View style={{ flex: 1, minWidth: 220 }}>
                    <View style={styles.rowTitleLine}>
                      <Text style={styles.detaineeName}>{d.name || 'Unnamed Detainee'}</Text>
                      {d.penpal ? (
                        <View style={[styles.badge, d.penpal_user_id ? styles.linkedBadge : styles.legacyBadge]}>
                          <Text style={[styles.badgeText, d.penpal_user_id ? styles.linkedText : styles.legacyText]}>
                            {d.penpal_user_id ? `✓ ${d.penpal}` : `Legacy: ${d.penpal}`}
                          </Text>
                        </View>
                      ) : (
                        <View style={[styles.badge, styles.unassignedBadge]}>
                          <Text style={[styles.badgeText, styles.unassignedText]}>UNASSIGNED</Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.detaineeMeta}>
                      Jacket: {d.jacket_number || 'N/A'} • Country: {d.country || 'Unknown'} • Cell: {d.cell || '—'} • Booked:{' '}
                      {formatShortDate(d.book_date_gcj)}
                      {d.departure_date ? ` • Departed: ${formatShortDate(d.departure_date)}` : ' • In Custody'}
                    </Text>
                    {d.loc_note ? (
                      <Text style={styles.locNoteInline} numberOfLines={2}>
                        Note: {d.loc_note}
                      </Text>
                    ) : null}
                  </View>

                  <View style={styles.rowActions}>
                    <TouchableOpacity style={styles.primaryBtn} onPress={() => openAssignModal(d)}>
                      <Text style={styles.primaryBtnText}>{d.penpal ? 'Edit Match' : 'Assign Penpal'}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.secondaryBtn} onPress={() => openDetailModal(d)}>
                      <Text style={styles.secondaryBtnText}>
                        Profile{d.note_count ? ` (${d.note_count})` : ''}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ))}
            </View>
          )}
        </View>
      )}

      {/* SUBTAB 2: VOLUNTEERS DIRECTORY */}
      {subTab === 'volunteers' && (
        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>Active Penpal Volunteer Accounts</Text>
          <Text style={styles.sectionHint}>
            Account invitations, role changes, and suspensions are managed by Administrators in the Admin tab. Suspending or deleting a volunteer automatically ends their active matches.
          </Text>

          {volunteers.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>
                No active accounts with the `penpal` role exist yet. Ask an Administrator to invite volunteer accounts.
              </Text>
            </View>
          ) : (
            <View style={{ gap: 10 }}>
              {volunteers.map(v => (
                <View key={v.id} style={styles.volunteerRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.detaineeName}>{v.name}</Text>
                    <Text style={styles.detaineeMeta}>{v.email}</Text>
                  </View>
                  <View style={styles.caseloadPill}>
                    <Text style={styles.caseloadText}>
                      {v.activeMatches} active • {v.totalMatches} total
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={styles.secondaryBtn}
                    onPress={() => {
                      setFilterVolunteerId(v.id);
                      setPage(0);
                      setSubTab('roster');
                    }}
                  >
                    <Text style={styles.secondaryBtnText}>View Matches</Text>
                  </TouchableOpacity>
                </View>
              ))}
            </View>
          )}
        </View>
      )}

      {/* SUBTAB 3: LEGACY LINKER */}
      {subTab === 'legacy' && (
        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>Link Legacy Free-Text Penpal Names to Accounts</Text>
          <Text style={styles.sectionHint}>
            Spreadsheet imports create free-text penpal names without a user account link. Link a free-text name to an active `penpal` account so that volunteer can view their matches and log outreach notes.
          </Text>

          <TouchableOpacity
            style={styles.checkboxRow}
            onPress={() => setIncludeHistory(prev => !prev)}
          >
            <View style={[styles.checkbox, includeHistory && styles.checkboxChecked]}>
              {includeHistory && <Text style={styles.checkboxTick}>✓</Text>}
            </View>
            <Text style={styles.checkboxLabel}>
              Also link historical (inactive/former) matches for the same name
            </Text>
          </TouchableOpacity>

          {unlinkedNames.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>All penpal assignments are already linked to user accounts.</Text>
            </View>
          ) : volunteers.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>
                There are {unlinkedNames.length} unlinked name(s), but no active `penpal` user accounts exist yet to link them to.
              </Text>
            </View>
          ) : (
            <View style={{ gap: 12 }}>
              {unlinkedNames.map(item => {
                const chosenId = legacyTargetUserMap[item.penpalName] || '';
                const isBusy = linkingName === item.penpalName;
                return (
                  <View key={item.penpalName} style={styles.legacyRow}>
                    <View style={{ flex: 1, minWidth: 180 }}>
                      <Text style={styles.detaineeName}>{item.penpalName}</Text>
                      <Text style={styles.detaineeMeta}>
                        {item.activeCount} active row(s) • {item.totalCount} total row(s)
                      </Text>
                    </View>
                    <View style={styles.volunteerPickerWrap}>
                      {volunteers.map(v => (
                        <TouchableOpacity
                          key={v.id}
                          style={[styles.miniPill, chosenId === v.id && styles.miniPillActive]}
                          onPress={() =>
                            setLegacyTargetUserMap(prev => ({
                              ...prev,
                              [item.penpalName]: v.id,
                            }))
                          }
                        >
                          <Text style={[styles.miniPillText, chosenId === v.id && styles.miniPillTextActive]}>
                            {v.name}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                    <TouchableOpacity
                      style={[styles.primaryBtn, (!chosenId || isBusy) && styles.disabledBtn]}
                      disabled={!chosenId || isBusy}
                      onPress={() => handleLinkLegacy(item.penpalName)}
                    >
                      <Text style={styles.primaryBtnText}>{isBusy ? 'Linking...' : 'Link Account'}</Text>
                    </TouchableOpacity>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      )}

      {/* SUBTAB 4: SCOPED EXPORT CSV */}
      {subTab === 'export' && (
        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>Export Penpal & Mailing Roster CSV</Text>
          <Text style={styles.sectionHint}>
            Exports detainee mailing details, custody status, and active penpal assignments as a formula-safe CSV. Every export is permanently recorded in the audit log.
          </Text>

          <Text style={styles.fieldLabel}>1. Select Export Scope</Text>
          <View style={styles.pillRow}>
            {(
              [
                { key: 'active_matches', label: 'Active In-Custody Matches' },
                { key: 'unassigned_in_custody', label: 'Unassigned In Custody' },
                { key: 'all_in_custody', label: 'All In Custody' },
                { key: 'all_matches', label: 'All Active Matches (Incl. Departed)' },
              ] as const
            ).map(opt => (
              <TouchableOpacity
                key={opt.key}
                style={[styles.filterPill, exportScope === opt.key && styles.filterPillActive]}
                onPress={() => setExportScope(opt.key)}
              >
                <Text style={[styles.filterPillText, exportScope === opt.key && styles.filterPillTextActive]}>
                  {opt.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {volunteers.length > 0 && exportScope !== 'unassigned_in_custody' && (
            <>
              <Text style={styles.fieldLabel}>2. Optional: Filter to One Volunteer</Text>
              <View style={styles.pillRow}>
                <TouchableOpacity
                  style={[styles.filterPill, !exportVolunteerId && styles.filterPillActive]}
                  onPress={() => setExportVolunteerId('')}
                >
                  <Text style={[styles.filterPillText, !exportVolunteerId && styles.filterPillTextActive]}>
                    All Volunteers
                  </Text>
                </TouchableOpacity>
                {volunteers.map(v => (
                  <TouchableOpacity
                    key={v.id}
                    style={[styles.filterPill, exportVolunteerId === v.id && styles.filterPillActive]}
                    onPress={() => setExportVolunteerId(v.id)}
                  >
                    <Text style={[styles.filterPillText, exportVolunteerId === v.id && styles.filterPillTextActive]}>
                      {v.name} ({v.activeMatches})
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </>
          )}

          <TouchableOpacity
            style={[styles.exportBtn, exporting && styles.disabledBtn]}
            disabled={exporting}
            onPress={handleExportCsv}
          >
            <Text style={styles.exportBtnText}>
              {exporting ? 'Generating CSV...' : '⬇️ Download Audited CSV'}
            </Text>
          </TouchableOpacity>

          {exportedCsvPreview && (
            <View style={styles.csvPreviewBox}>
              <Text style={styles.fieldLabel}>
                {exportedCsvPreview.filename} ({exportedCsvPreview.rowCount} rows)
              </Text>
              <TextInput
                style={styles.csvPreviewInput}
                multiline
                editable={false}
                value={exportedCsvPreview.csv}
              />
            </View>
          )}
        </View>
      )}

      {/* ASSIGN / EDIT PENPAL MODAL */}
      <Modal
        visible={assignTarget !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setAssignTarget(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>
                  {assignTarget?.penpal ? 'Edit Penpal Assignment' : 'Assign Penpal'}
                </Text>
                <Text style={styles.detaineeMeta}>
                  {assignTarget?.name || 'Detainee'} • Jacket {assignTarget?.jacket_number || 'N/A'}
                </Text>
              </View>
              <TouchableOpacity style={styles.closeBtn} onPress={() => setAssignTarget(null)}>
                <Text style={styles.closeBtnText}>✕</Text>
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ gap: 12, padding: 16 }}>
              <View style={styles.pillRow}>
                <TouchableOpacity
                  style={[styles.filterPill, assignMode === 'account' && styles.filterPillActive]}
                  onPress={() => setAssignMode('account')}
                >
                  <Text style={[styles.filterPillText, assignMode === 'account' && styles.filterPillTextActive]}>
                    Registered Volunteer Account
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.filterPill, assignMode === 'freetext' && styles.filterPillActive]}
                  onPress={() => setAssignMode('freetext')}
                >
                  <Text style={[styles.filterPillText, assignMode === 'freetext' && styles.filterPillTextActive]}>
                    Free-Text Name (No Account)
                  </Text>
                </TouchableOpacity>
              </View>

              {assignMode === 'account' ? (
                <View style={{ gap: 8 }}>
                  <Text style={styles.fieldLabel}>Select Active Penpal Volunteer</Text>
                  {volunteers.length === 0 ? (
                    <Text style={styles.mutedText}>
                      No active `penpal` accounts available yet. You can switch to Free-Text Name or ask an Admin to invite a volunteer.
                    </Text>
                  ) : (
                    <View style={styles.volunteerSelectList}>
                      {volunteers.map(v => {
                        const selected = selectedVolunteerId === v.id;
                        return (
                          <TouchableOpacity
                            key={v.id}
                            style={[styles.volunteerOption, selected && styles.volunteerOptionSelected]}
                            onPress={() => setSelectedVolunteerId(v.id)}
                          >
                            <View style={{ flex: 1 }}>
                              <Text style={[styles.volunteerOptionName, selected && { color: '#1d4ed8' }]}>
                                {v.name}
                              </Text>
                              <Text style={styles.detaineeMeta}>{v.email}</Text>
                            </View>
                            <Text style={styles.caseloadText}>{v.activeMatches} active</Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  )}
                </View>
              ) : (
                <View style={{ gap: 6 }}>
                  <Text style={styles.fieldLabel}>Volunteer Name (Free-Text)</Text>
                  <TextInput
                    style={styles.searchInput}
                    placeholder="e.g., Jane D."
                    placeholderTextColor="#94a3b8"
                    value={freeTextPenpal}
                    onChangeText={setFreeTextPenpal}
                  />
                </View>
              )}

              <View style={{ gap: 6 }}>
                <Text style={styles.fieldLabel}>Location / Former Penpal Note (`LocNote`)</Text>
                <TextInput
                  style={[styles.searchInput, { minHeight: 72, textAlignVertical: 'top' }]}
                  multiline
                  placeholder="Optional facility/mailing or prior-penpal note..."
                  placeholderTextColor="#94a3b8"
                  value={locNoteDraft}
                  onChangeText={setLocNoteDraft}
                />
              </View>
            </ScrollView>

            <View style={styles.modalFooter}>
              {assignTarget?.penpal ? (
                <TouchableOpacity
                  style={[styles.dangerBtn, savingAssign && styles.disabledBtn]}
                  disabled={savingAssign}
                  onPress={handleEndAssignment}
                >
                  <Text style={styles.dangerBtnText}>End Current Match</Text>
                </TouchableOpacity>
              ) : (
                <View />
              )}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TouchableOpacity style={styles.secondaryBtn} onPress={() => setAssignTarget(null)}>
                  <Text style={styles.secondaryBtnText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.primaryBtn, savingAssign && styles.disabledBtn]}
                  disabled={savingAssign}
                  onPress={handleSaveAssignment}
                >
                  <Text style={styles.primaryBtnText}>{savingAssign ? 'Saving...' : 'Save Assignment'}</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>

      <DetaineeDetailModal
        visible={detailModalVisible}
        onClose={() => setDetailModalVisible(false)}
        detainee={selectedRecord}
        onDetaineeUpdated={refreshAll}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc' },
  content: { padding: 16, maxWidth: 1200, width: '100%', alignSelf: 'center', gap: 14 },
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
  kpiCard: { flex: 1, minWidth: 160, padding: 14, borderRadius: 10, borderWidth: 1 },
  kpiLabel: { fontSize: 11, fontWeight: '700', color: '#64748b', textTransform: 'uppercase' },
  kpiValue: { fontSize: 22, fontWeight: '800', marginTop: 4 },
  subTabRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  subTab: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 8,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  subTabActive: { backgroundColor: '#0f172a', borderColor: '#0f172a' },
  subTabText: { fontSize: 13, fontWeight: '600', color: '#334155' },
  subTabTextActive: { color: '#ffffff' },
  banner: { padding: 12, borderRadius: 8, borderWidth: 1 },
  successBanner: { backgroundColor: '#f0fdf4', borderColor: '#86efac' },
  successBannerText: { color: '#166534', fontSize: 13, fontWeight: '600' },
  errorBanner: { backgroundColor: '#fef2f2', borderColor: '#fca5a5' },
  errorBannerText: { color: '#b91c1c', fontSize: 13, fontWeight: '600' },
  sectionCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 12,
  },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: '#0f172a' },
  sectionHint: { fontSize: 13, color: '#64748b' },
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
  activeFilterTag: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#eff6ff',
    borderColor: '#93c5fd',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  activeFilterTagText: { fontSize: 12, fontWeight: '600', color: '#1e40af', flex: 1 },
  clearFilterText: { fontSize: 12, fontWeight: '700', color: '#1d4ed8' },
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
  paginationHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  mutedText: { fontSize: 12, color: '#64748b' },
  pageBtns: { flexDirection: 'row', gap: 6 },
  pageBtn: {
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  pageBtnText: { fontSize: 12, fontWeight: '600', color: '#334155' },
  centered: { padding: 32, alignItems: 'center' },
  emptyBox: { padding: 24, alignItems: 'center', backgroundColor: '#f8fafc', borderRadius: 8 },
  emptyText: { fontSize: 13, color: '#64748b', textAlign: 'center' },
  detaineeRow: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  rowTitleLine: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  detaineeName: { fontSize: 15, fontWeight: '700', color: '#0f172a' },
  detaineeMeta: { fontSize: 12, color: '#64748b', marginTop: 2 },
  locNoteInline: { fontSize: 12, color: '#475569', marginTop: 4, fontStyle: 'italic' },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12, borderWidth: 1 },
  badgeText: { fontSize: 10, fontWeight: '700' },
  linkedBadge: { backgroundColor: '#f0fdf4', borderColor: '#86efac' },
  linkedText: { color: '#15803d' },
  legacyBadge: { backgroundColor: '#fffbeb', borderColor: '#fde68a' },
  legacyText: { color: '#b45309' },
  unassignedBadge: { backgroundColor: '#fef2f2', borderColor: '#fca5a5' },
  unassignedText: { color: '#b91c1c' },
  rowActions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  primaryBtn: { backgroundColor: '#2563eb', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  primaryBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  secondaryBtn: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  secondaryBtnText: { color: '#334155', fontSize: 12, fontWeight: '600' },
  dangerBtn: {
    backgroundColor: '#fee2e2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  dangerBtnText: { color: '#b91c1c', fontSize: 12, fontWeight: '700' },
  disabledBtn: { opacity: 0.45 },
  volunteerRow: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  caseloadPill: {
    backgroundColor: '#eff6ff',
    borderColor: '#bfdbfe',
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 14,
  },
  caseloadText: { fontSize: 12, fontWeight: '700', color: '#1d4ed8' },
  checkboxRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: '#94a3b8',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#ffffff',
  },
  checkboxChecked: { backgroundColor: '#2563eb', borderColor: '#2563eb' },
  checkboxTick: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  checkboxLabel: { fontSize: 13, color: '#334155' },
  legacyRow: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  volunteerPickerWrap: { flexDirection: 'row', gap: 6, flexWrap: 'wrap', flex: 2, minWidth: 200 },
  miniPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  miniPillActive: { backgroundColor: '#eff6ff', borderColor: '#2563eb' },
  miniPillText: { fontSize: 12, fontWeight: '600', color: '#475569' },
  miniPillTextActive: { color: '#1d4ed8' },
  fieldLabel: { fontSize: 12, fontWeight: '700', color: '#334155' },
  exportBtn: {
    backgroundColor: '#15803d',
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 8,
    alignSelf: 'flex-start',
  },
  exportBtnText: { color: '#ffffff', fontSize: 13, fontWeight: '700' },
  csvPreviewBox: { gap: 6, marginTop: 8 },
  csvPreviewInput: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    padding: 10,
    fontSize: 11,
    minHeight: 140,
    color: '#0f172a',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    width: '100%',
    maxWidth: 560,
    overflow: 'hidden',
  },
  modalHeader: {
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  modalTitle: { fontSize: 17, fontWeight: '700', color: '#0f172a' },
  closeBtn: { padding: 6, borderRadius: 6, backgroundColor: '#f1f5f9' },
  closeBtnText: { fontSize: 14, fontWeight: '700', color: '#64748b' },
  volunteerSelectList: { gap: 6 },
  volunteerOption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
  },
  volunteerOptionSelected: { backgroundColor: '#eff6ff', borderColor: '#2563eb' },
  volunteerOptionName: { fontSize: 13, fontWeight: '700', color: '#0f172a' },
  modalFooter: {
    padding: 14,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
});
