import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
  deleteSupportReport,
  DetaineeSummary,
  exportPenpalRosterCsv,
  getAuthUser,
  getDetaineeDetail,
  getDetainees,
  getPenpalGroups,
  getPenpalVolunteers,
  PenpalGroup,
  getSupportReports,
  linkLegacyPenpal,
  PenpalDirectoryResponse,
  PenpalSupportReport,
  PenpalVolunteer,
  SupportProductType,
  updateDetainee,
} from '../services/dataService';
import {
  buildDetentionStays,
  CorrespondenceHistoryItem,
  DetaineeDetailModal,
  DetaineeDetailRecord,
} from '../components/DetaineeDetailModal';
import { PenpalGroupBadge } from '../components/PenpalGroupBadge';
import { PenpalGroupsPanel } from '../components/PenpalGroupsPanel';
import { PenpalVolunteerPicker, VolunteerSortMode } from '../components/PenpalVolunteerPicker';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';

interface PenpalCoordinatorViewProps {
  refreshKey?: number;
  onDataChanged?: () => void;
}

type CoordinatorSubTab = 'roster' | 'groups' | 'volunteers' | 'legacy' | 'support' | 'export';
type RosterPreset = 'unassigned_active' | 'assigned_active' | 'unlinked_active' | 'all_active' | 'all';
type ExportScope = 'active_matches' | 'unassigned_in_custody' | 'all_in_custody' | 'all_matches';

function formatSupportCents(cents: number): string {
  return `$${(Number(cents || 0) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

const PAGE_SIZE = 30;
const VOLUNTEERS_PAGE_SIZE = 25;

const IN_CUSTODY_PLACEHOLDERS = new Set(['present', 'today', 'ongoing', 'in custody', 'active', 'current']);

function isInCustodyDate(val?: string | null): boolean {
  if (!val) return true;
  const trimmed = String(val).trim();
  if (!trimmed) return true;
  return IN_CUSTODY_PLACEHOLDERS.has(trimmed.toLowerCase());
}

function formatShortDate(val?: string | null): string {
  if (!val) return '—';
  const match = String(val).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : String(val);
}

export function PenpalCoordinatorView({ refreshKey, onDataChanged }: PenpalCoordinatorViewProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const [subTab, setSubTab] = useState<CoordinatorSubTab>('roster');
  const [groupList, setGroupList] = useState<PenpalGroup[]>([]);
  const [groupsCanManage, setGroupsCanManage] = useState<boolean>(false);

  // Directory & summary state
  const [directory, setDirectory] = useState<PenpalDirectoryResponse | null>(null);
  const [dirLoading, setDirLoading] = useState<boolean>(true);

  // Roster state
  // Group-scoped coordinators only see matched detainees, so default to assigned in-custody rows
  const isScopedCoordinator = getAuthUser()?.role === 'penpal_coordinator';
  const [preset, setPreset] = useState<RosterPreset>(isScopedCoordinator ? 'assigned_active' : 'unassigned_active');
  const [filterVolunteerId, setFilterVolunteerId] = useState<string>('');
  const [filterGroupId, setFilterGroupId] = useState<number | null>(null);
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
  const [confirmEndAssign, setConfirmEndAssign] = useState<boolean>(false);
  const [savingAssign, setSavingAssign] = useState<boolean>(false);

  // Legacy Linker state
  const [legacyTargetUserMap, setLegacyTargetUserMap] = useState<Record<string, string>>({});
  const [includeHistory, setIncludeHistory] = useState<boolean>(true);
  const [linkingName, setLinkingName] = useState<string | null>(null);

  // Support / Commissary Reports oversight state
  const [supportReports, setSupportReports] = useState<PenpalSupportReport[]>([]);
  const [supportTotal, setSupportTotal] = useState<number>(0);
  const [supportSummary, setSupportSummary] = useState<{
    totalCount: number;
    totalCents: number;
    byProductType: Record<SupportProductType, number>;
  }>({
    totalCount: 0,
    totalCents: 0,
    byProductType: { Commissary: 0, 'IC Solutions': 0, Goldpass: 0, Other: 0 },
  });
  const [supportTypeFilter, setSupportTypeFilter] = useState<SupportProductType | 'all'>('all');
  const [supportGroupFilter, setSupportGroupFilter] = useState<number | null>(null);
  const [supportSearch, setSupportSearch] = useState<string>('');
  const [supportLoading, setSupportLoading] = useState<boolean>(false);
  const [deletingSupportId, setDeletingSupportId] = useState<number | null>(null);
  const isAdmin = getAuthUser()?.role === 'admin';
  const [legacySearch, setLegacySearch] = useState<string>('');

  // Volunteers Directory filter/sort/pagination state
  const [volunteerSearch, setVolunteerSearch] = useState<string>('');
  const [volunteerGroupFilter, setVolunteerGroupFilter] = useState<number | null>(null);
  const [volunteerSort, setVolunteerSort] = useState<VolunteerSortMode>('name');
  const [volunteerPage, setVolunteerPage] = useState<number>(0);
  const [showStaffVolunteers, setShowStaffVolunteers] = useState<boolean>(false);

  // Export CSV state
  const [exportScope, setExportScope] = useState<ExportScope>('active_matches');
  const [exportVolunteerId, setExportVolunteerId] = useState<string>('');
  const [exportGroupId, setExportGroupId] = useState<number | null>(null);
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
      const [res, groupsRes] = await Promise.all([
        getPenpalVolunteers(),
        getPenpalGroups().catch(() => ({ groups: [] as PenpalGroup[], colors: [] as string[], canManage: false })),
      ]);
      setDirectory(res);
      setGroupList(groupsRes.groups);
      setGroupsCanManage(groupsRes.canManage);
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to load penpal directory.');
    } finally {
      setDirLoading(false);
    }
  }, []);

  const loadSupportReports = useCallback(async () => {
    setSupportLoading(true);
    try {
      const res = await getSupportReports({
        productType: supportTypeFilter,
        groupId: supportGroupFilter ?? undefined,
        search: supportSearch.trim() || undefined,
        limit: 150,
        offset: 0,
      });
      setSupportReports(res.reports || []);
      setSupportTotal(res.total || 0);
      setSupportSummary(
        res.summary || {
          totalCount: 0,
          totalCents: 0,
          byProductType: { Commissary: 0, 'IC Solutions': 0, Goldpass: 0, Other: 0 },
        }
      );
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to load support reports.');
    } finally {
      setSupportLoading(false);
    }
  }, [supportTypeFilter, supportGroupFilter, supportSearch]);

  useEffect(() => {
    if (subTab === 'support') {
      loadSupportReports();
    }
  }, [subTab, loadSupportReports, refreshKey]);

  const handleDeleteSupportReport = async (id: number) => {
    setDeletingSupportId(id);
    try {
      await deleteSupportReport(id);
      showBanner('success', `Deleted support report #${id}.`);
      await loadSupportReports();
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to delete support report.');
    } finally {
      setDeletingSupportId(null);
    }
  };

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
        groupId: filterGroupId ?? undefined,
      });
      setRoster(res.results || []);
      setRosterTotal(res.total || 0);
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to load detainees.');
    } finally {
      setRosterLoading(false);
    }
  }, [preset, filterVolunteerId, filterGroupId, debouncedSearch, page]);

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
    setConfirmEndAssign(false);
    if (isScopedCoordinator || d.penpal_user_id) {
      setAssignMode('account');
      setSelectedVolunteerId(d.penpal_user_id || '');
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
          showBanner(
            'error',
            isScopedCoordinator
              ? 'Select an active volunteer account in your group.'
              : 'Select an active volunteer account or switch to Free-Text mode.'
          );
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
      setConfirmEndAssign(false);
      setAssignTarget(null);
      showBanner('success', `Ended penpal match for ${assignTarget.name || 'detainee'} (moved to history).`);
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
      const res = await exportPenpalRosterCsv(
        exportScope,
        exportVolunteerId || undefined,
        exportScope !== 'unassigned_in_custody' ? (exportGroupId ?? undefined) : undefined
      );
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
      came_from_note: item.came_from_note,
      sent_to: item.sent_to,
      exit_outcome: item.exit_outcome,
      sent_to_note: item.sent_to_note,
      delivering_agency: item.delivering_agency,
      charges: item.charges_summary ? item.charges_summary.split('; ').filter(Boolean) : [],
      judge_ordered: item.judge_ordered,
      decision_date: item.decision_date,
      day_wait: item.day_wait != null ? String(item.day_wait) : undefined,
      notes: item.habeas_notes,
      penpal: item.penpal,
      penpal_user_id: item.penpal_user_id ?? null,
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
              penpal_user_id: activeCorr?.penpal_user_id ?? prev.penpal_user_id ?? null,
              loc_note: latestLoc?.loc_note || prev.loc_note,
              correspondenceHistory: corrList,
              correspondenceNotes: detail.correspondenceNotes || [],
              canAddCorrespondenceNote: Boolean(detail.canAddCorrespondenceNote),
              canEditCorrespondence: Boolean(detail.canEditCorrespondence),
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
  const groupById = useMemo(() => new Map(groupList.map(g => [g.id, g])), [groupList]);
  const showGroupFilters = (!isScopedCoordinator && groupList.length > 0) || (isScopedCoordinator && groupList.length > 1);

  const volunteers: PenpalVolunteer[] = directory?.volunteers || [];
  const volunteerById = useMemo(() => new Map(volunteers.map(v => [v.id, v])), [volunteers]);
  const unlinkedNames = directory?.unlinkedNames || [];
  const totalPages = Math.max(1, Math.ceil(rosterTotal / PAGE_SIZE));
  const activeVolunteerFilterObj = volunteers.find(v => v.id === filterVolunteerId);

  const activePenpalCount = useMemo(
    () => volunteers.filter(v => (v.role || '').toLowerCase() === 'penpal').length,
    [volunteers]
  );

  const staffVolunteerCount = useMemo(
    () =>
      volunteers.filter(v => {
        const r = (v.role || '').toLowerCase();
        return r === 'admin' || r === 'analyst';
      }).length,
    [volunteers]
  );

  const filteredDirectoryVolunteers = useMemo(() => {
    const rolePool = showStaffVolunteers
      ? volunteers
      : volunteers.filter(v => {
          const r = (v.role || '').toLowerCase();
          return r !== 'admin' && r !== 'analyst';
        });
    const basePool = volunteerGroupFilter !== null
      ? rolePool.filter(v => (v.groupIds || []).includes(volunteerGroupFilter))
      : rolePool;
    const tokens = volunteerSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = tokens.length === 0
      ? [...basePool]
      : basePool.filter(v => {
          const hay = `${v.name || ''} ${v.email || ''}`.toLowerCase();
          return tokens.every(t => hay.includes(t));
        });
    list.sort((a, b) => {
      // Dedicated `penpal` users always sort above non-penpal team roles
      const aDedicated = !a.role || a.role === 'penpal' ? 0 : 1;
      const bDedicated = !b.role || b.role === 'penpal' ? 0 : 1;
      if (aDedicated !== bDedicated) return aDedicated - bDedicated;
      if (volunteerSort === 'least_active' && a.activeMatches !== b.activeMatches) {
        return a.activeMatches - b.activeMatches;
      }
      if (volunteerSort === 'most_active' && a.activeMatches !== b.activeMatches) {
        return b.activeMatches - a.activeMatches;
      }
      return (a.name || a.email).localeCompare(b.name || b.email, undefined, { sensitivity: 'base' });
    });
    return list;
  }, [volunteers, showStaffVolunteers, volunteerGroupFilter, volunteerSearch, volunteerSort]);

  const volunteerTotalPages = Math.max(1, Math.ceil(filteredDirectoryVolunteers.length / VOLUNTEERS_PAGE_SIZE));
  const safeVolunteerPage = Math.min(volunteerPage, volunteerTotalPages - 1);
  const pagedDirectoryVolunteers = useMemo(
    () =>
      filteredDirectoryVolunteers.slice(
        safeVolunteerPage * VOLUNTEERS_PAGE_SIZE,
        (safeVolunteerPage + 1) * VOLUNTEERS_PAGE_SIZE
      ),
    [filteredDirectoryVolunteers, safeVolunteerPage]
  );

  const filteredUnlinkedNames = useMemo(() => {
    const q = legacySearch.trim().toLowerCase();
    if (!q) return unlinkedNames;
    return unlinkedNames.filter(item => item.penpalName.toLowerCase().includes(q));
  }, [unlinkedNames, legacySearch]);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* Header */}
      <View style={styles.headerCard}>
        <View style={{ flex: 1 }}>
          <Text style={styles.heading}>Penpal Coordination</Text>
          <Text style={styles.subheading}>
            {isScopedCoordinator
              ? 'Oversee the detainees matched to penpals in your group(s), reassign matches within your group(s), and export your group mailing rosters.'
              : 'Match detainees with volunteer penpals, organize penpals into color-themed groups, link legacy spreadsheet names to accounts, and export mailing rosters.'}
          </Text>
        </View>
        <TouchableOpacity style={styles.refreshBtn} onPress={refreshAll}>
          <Text style={styles.refreshBtnText}>↻ Refresh</Text>
        </TouchableOpacity>
      </View>

      {/* Summary KPIs */}
      <View style={styles.kpiRow}>
        {!isScopedCoordinator && (
        <View style={[styles.kpiCard, { borderColor: theme.dangerBorder, backgroundColor: theme.dangerBg }]}>
          <Text style={styles.kpiLabel}>Unassigned In Custody</Text>
          <Text style={[styles.kpiValue, { color: theme.dangerText }]}>
            {dirLoading ? '…' : summary?.inCustodyUnassigned ?? 0}
          </Text>
        </View>
        )}
        <View style={[styles.kpiCard, { borderColor: theme.successBorder, backgroundColor: theme.successBg }]}>
          <Text style={styles.kpiLabel}>{isScopedCoordinator ? 'Group Matches In Custody' : 'In Custody w/ Penpal'}</Text>
          <Text style={[styles.kpiValue, { color: theme.successText }]}>
            {dirLoading
              ? '…'
              : isScopedCoordinator
              ? summary?.inCustodyWithPenpal ?? 0
              : `${summary?.inCustodyWithPenpal ?? 0} (${coveragePct}%)`}
          </Text>
        </View>
        <View style={[styles.kpiCard, { borderColor: theme.accentBorder, backgroundColor: theme.accentTint }]}>
          <Text style={styles.kpiLabel}>Active Volunteers</Text>
          <Text style={[styles.kpiValue, { color: theme.primaryText }]}>
            {dirLoading ? '…' : summary?.activeVolunteerCount ?? 0}
          </Text>
        </View>
        {!isScopedCoordinator && (
        <View style={[styles.kpiCard, { borderColor: theme.warningBorder, backgroundColor: theme.warningBg }]}>
          <Text style={styles.kpiLabel}>Unlinked Legacy Matches</Text>
          <Text style={[styles.kpiValue, { color: theme.warningText }]}>
            {dirLoading ? '…' : summary?.unlinkedActiveCount ?? 0}
          </Text>
        </View>
        )}
      </View>

      {/* Sub-navigation */}
      <View style={styles.subTabRow}>
        {(
          [
            { key: 'roster', label: '📋 Roster & Matching' },
            { key: 'groups', label: `🎨 Groups (${groupList.length})` },
            { key: 'volunteers', label: `👥 Volunteers (${activePenpalCount})` },
            { key: 'legacy', label: `🔗 Legacy Linker (${unlinkedNames.length})` },
            { key: 'support', label: '💳 Support Reports' },
            { key: 'export', label: '⬇️ Export CSV' },
          ] as const
        ).filter(t => t.key !== 'legacy' || getAuthUser()?.role !== 'penpal_coordinator').map(t => (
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
                { key: 'all', label: isScopedCoordinator ? 'All Group Matches' : 'All Detainees' },
              ] as const
            ).filter(p => !isScopedCoordinator || (p.key !== 'unassigned_active' && p.key !== 'unlinked_active' && p.key !== 'all_active')).map(p => (
              <TouchableOpacity
                key={p.key}
                style={[styles.filterPill, !filterVolunteerId && preset === p.key && styles.filterPillActive]}
                onPress={() => {
                  setFilterVolunteerId('');
                  if (p.key === 'unassigned_active' || p.key === 'unlinked_active') {
                    setFilterGroupId(null);
                  }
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

          {showGroupFilters && preset !== 'unassigned_active' && preset !== 'unlinked_active' && (
            <View style={styles.pillRow}>
              <TouchableOpacity
                style={[styles.filterPill, filterGroupId === null && styles.filterPillActive]}
                onPress={() => {
                  setFilterGroupId(null);
                  setPage(0);
                }}
              >
                <Text style={[styles.filterPillText, filterGroupId === null && styles.filterPillTextActive]}>
                  All Groups
                </Text>
              </TouchableOpacity>
              {groupList.map(g => (
                <TouchableOpacity
                  key={g.id}
                  style={[styles.filterPill, filterGroupId === g.id && styles.filterPillActive]}
                  onPress={() => {
                    setFilterGroupId(prev => (prev === g.id ? null : g.id));
                    setPage(0);
                  }}
                >
                  <PenpalGroupBadge name={g.name} color={g.color} />
                </TouchableOpacity>
              ))}
            </View>
          )}

          {activeVolunteerFilterObj && (
            <View style={styles.activeFilterTag}>
              <Text style={styles.activeFilterTagText}>
                Showing matched detainees for volunteer: {activeVolunteerFilterObj.name} ({activeVolunteerFilterObj.email})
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

          <View style={styles.rosterSearchRow}>
            <TextInput
              style={[styles.searchInput, { flex: 1, minWidth: 220 }]}
              placeholder="Search detainees by name, jacket #, country, cell, penpal..."
              placeholderTextColor={theme.placeholder}
              value={searchQuery}
              onChangeText={setSearchQuery}
            />
            {volunteers.length > 0 && (
              <View style={styles.rosterVolunteerFilterWrap}>
                <PenpalVolunteerPicker
                  volunteers={volunteers}
                  selectedId={filterVolunteerId}
                  onSelect={id => {
                    setFilterVolunteerId(id);
                    setPage(0);
                  }}
                  presentation="modal"
                  compact
                  allowClear
                  clearLabel="All Volunteers"
                  modalTitle="Filter Roster by Volunteer"
                  modalSubtitle="Show matched detainees for a specific registered penpal volunteer."
                  defaultSort="most_active"
                  groupById={groupById}
                />
              </View>
            )}
          </View>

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
              <ActivityIndicator size="large" color={theme.primaryText} />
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
                      {d.penpal_user_id &&
                        (volunteerById.get(d.penpal_user_id)?.groupIds || []).map(gid => {
                          const g = groupById.get(gid);
                          return g ? <PenpalGroupBadge key={gid} name={g.name} color={g.color} /> : null;
                        })}
                    </View>
                    <Text style={styles.detaineeMeta}>
                      Jacket: {d.jacket_number || 'N/A'} • Country: {d.country || 'Unknown'} • Cell: {d.cell || '—'} • Booked:{' '}
                      {formatShortDate(d.book_date_gcj)}
                      {isInCustodyDate(d.departure_date) ? ' • In Custody' : ` • Left Facility: ${formatShortDate(d.departure_date)}`}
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

      {/* SUBTAB: PENPAL GROUPS */}
      {subTab === 'groups' && (
        <PenpalGroupsPanel
          volunteers={volunteers}
          groups={groupList}
          canManage={groupsCanManage}
          loading={dirLoading && groupList.length === 0}
          onChanged={async () => {
            await loadDirectory();
            onDataChanged?.();
          }}
        />
      )}

      {/* SUBTAB 2: VOLUNTEERS DIRECTORY */}
      {subTab === 'volunteers' && (
        <View style={styles.sectionCard}>
          <View style={styles.volunteerHeaderRow}>
            <Text style={styles.sectionTitle}>Active Penpal Volunteer Accounts</Text>
            {staffVolunteerCount > 0 && (
              <TouchableOpacity
                style={[styles.staffToggleBtn, showStaffVolunteers && styles.staffToggleBtnActive]}
                onPress={() => {
                  setShowStaffVolunteers(prev => !prev);
                  setVolunteerPage(0);
                }}
              >
                <Text
                  style={[
                    styles.staffToggleBtnText,
                    showStaffVolunteers && styles.staffToggleBtnTextActive,
                  ]}
                >
                  {showStaffVolunteers
                    ? `✓ Showing Admins/Analysts (${staffVolunteerCount})`
                    : `+ Include Admins/Analysts (${staffVolunteerCount})`}
                </Text>
              </TouchableOpacity>
            )}
          </View>
          <Text style={styles.sectionHint}>
            {isScopedCoordinator
              ? 'Active penpal volunteers and coordinators in your assigned group(s). Group memberships are managed by Administrators and Analysts.'
              : 'Dedicated penpal volunteers appear first; admin and analyst accounts are hidden by default and can be included with the button above. Account invitations, role changes, and suspensions are managed by Administrators in the Admin tab.'}
          </Text>

          {volunteers.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>
                {isScopedCoordinator
                  ? 'You are not currently assigned to a penpal group with active volunteers. Ask an Administrator or Analyst to add you to a group.'
                  : 'No active penpal-eligible accounts exist yet. Ask an Administrator to invite volunteer accounts.'}
              </Text>
            </View>
          ) : (
            <>
              {showGroupFilters && (
                <View style={styles.pillRow}>
                  <TouchableOpacity
                    style={[styles.filterPill, volunteerGroupFilter === null && styles.filterPillActive]}
                    onPress={() => {
                      setVolunteerGroupFilter(null);
                      setVolunteerPage(0);
                    }}
                  >
                    <Text style={[styles.filterPillText, volunteerGroupFilter === null && styles.filterPillTextActive]}>
                      All Groups
                    </Text>
                  </TouchableOpacity>
                  {groupList.map(g => (
                    <TouchableOpacity
                      key={g.id}
                      style={[styles.filterPill, volunteerGroupFilter === g.id && styles.filterPillActive]}
                      onPress={() => {
                        setVolunteerGroupFilter(prev => (prev === g.id ? null : g.id));
                        setVolunteerPage(0);
                      }}
                    >
                      <PenpalGroupBadge name={g.name} color={g.color} />
                    </TouchableOpacity>
                  ))}
                </View>
              )}
              <View style={styles.volunteerToolbar}>
                <TextInput
                  style={[styles.searchInput, { flex: 1, minWidth: 200 }]}
                  placeholder="Search volunteers by name or email..."
                  placeholderTextColor={theme.placeholder}
                  value={volunteerSearch}
                  onChangeText={text => {
                    setVolunteerSearch(text);
                    setVolunteerPage(0);
                  }}
                />
                <View style={styles.pillRow}>
                  {(
                    [
                      { key: 'name', label: 'Name A–Z' },
                      { key: 'least_active', label: 'Fewest Matched' },
                      { key: 'most_active', label: 'Most Matched' },
                    ] as const
                  ).map(s => (
                    <TouchableOpacity
                      key={s.key}
                      style={[styles.filterPill, volunteerSort === s.key && styles.filterPillActive]}
                      onPress={() => {
                        setVolunteerSort(s.key);
                        setVolunteerPage(0);
                      }}
                    >
                      <Text
                        style={[
                          styles.filterPillText,
                          volunteerSort === s.key && styles.filterPillTextActive,
                        ]}
                      >
                        {s.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              <View style={styles.paginationHeader}>
                <Text style={styles.mutedText}>
                  Showing {pagedDirectoryVolunteers.length} of {filteredDirectoryVolunteers.length} volunteer(s)
                  {volunteerTotalPages > 1 ? ` (Page ${safeVolunteerPage + 1} of ${volunteerTotalPages})` : ''}
                </Text>
                {volunteerTotalPages > 1 && (
                  <View style={styles.pageBtns}>
                    <TouchableOpacity
                      style={[styles.pageBtn, safeVolunteerPage === 0 && styles.disabledBtn]}
                      disabled={safeVolunteerPage === 0}
                      onPress={() => setVolunteerPage(p => Math.max(0, p - 1))}
                    >
                      <Text style={styles.pageBtnText}>← Prev</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.pageBtn, safeVolunteerPage + 1 >= volunteerTotalPages && styles.disabledBtn]}
                      disabled={safeVolunteerPage + 1 >= volunteerTotalPages}
                      onPress={() => setVolunteerPage(p => Math.min(volunteerTotalPages - 1, p + 1))}
                    >
                      <Text style={styles.pageBtnText}>Next →</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>

              {pagedDirectoryVolunteers.length === 0 ? (
                <View style={styles.emptyBox}>
                  <Text style={styles.emptyText}>
                    {volunteerSearch.trim()
                      ? `No volunteers match "${volunteerSearch.trim()}".`
                      : 'No dedicated penpal volunteer accounts are currently listed.'}
                  </Text>
                  {!showStaffVolunteers && staffVolunteerCount > 0 && (
                    <TouchableOpacity
                      style={[styles.staffToggleBtn, { alignSelf: 'center', marginTop: 8 }]}
                      onPress={() => {
                        setShowStaffVolunteers(true);
                        setVolunteerPage(0);
                      }}
                    >
                      <Text style={styles.staffToggleBtnText}>
                        + Include Admins/Analysts ({staffVolunteerCount})
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              ) : (
                <View style={{ gap: 10 }}>
                  {pagedDirectoryVolunteers.map(v => (
                    <View key={v.id} style={styles.volunteerRow}>
                      <View style={{ flex: 1 }}>
                        <View style={styles.rowTitleLine}>
                          <Text style={styles.detaineeName}>{v.name}</Text>
                          {v.role && v.role !== 'penpal' && (
                            <View style={[styles.badge, { backgroundColor: theme.surfaceElevated, borderColor: theme.borderMuted }]}>
                              <Text style={[styles.badgeText, { color: theme.textSecondary }]}>
                                {v.role === 'penpal_coordinator' ? 'COORDINATOR' : v.role.toUpperCase()}
                              </Text>
                            </View>
                          )}
                          {(v.groupIds || []).map(gid => {
                            const g = groupById.get(gid);
                            return g ? <PenpalGroupBadge key={gid} name={g.name} color={g.color} /> : null;
                          })}
                        </View>
                        <Text style={styles.detaineeMeta}>{v.email}</Text>
                      </View>
                      <View style={styles.caseloadPill}>
                        <Text style={styles.caseloadText}>
                          {v.activeMatches} matched • {v.totalMatches} total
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
            </>
          )}
        </View>
      )}

      {/* SUBTAB 3: LEGACY LINKER */}
      {subTab === 'legacy' && (
        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>Link Legacy Free-Text Penpal Names to Accounts</Text>
          <Text style={styles.sectionHint}>
            Spreadsheet imports create free-text penpal names without a user account link. Link a free-text name to an active volunteer or team account so that person can view their matches and log outreach notes.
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
                There are {unlinkedNames.length} unlinked name(s), but no active penpal-eligible accounts exist yet to link them to.
              </Text>
            </View>
          ) : (
            <>
              {unlinkedNames.length > 6 && (
                <TextInput
                  style={styles.searchInput}
                  placeholder="Filter legacy penpal names..."
                  placeholderTextColor={theme.placeholder}
                  value={legacySearch}
                  onChangeText={setLegacySearch}
                />
              )}
              {filteredUnlinkedNames.length === 0 ? (
                <View style={styles.emptyBox}>
                  <Text style={styles.emptyText}>No legacy names match "{legacySearch.trim()}".</Text>
                </View>
              ) : (
                <View style={{ gap: 12 }}>
                  {filteredUnlinkedNames.map(item => {
                    const chosenId = legacyTargetUserMap[item.penpalName] || '';
                    const isBusy = linkingName === item.penpalName;
                    return (
                      <View key={item.penpalName} style={styles.legacyRow}>
                        <View style={{ flex: 1, minWidth: 180 }}>
                          <Text style={styles.detaineeName}>{item.penpalName}</Text>
                          <Text style={styles.detaineeMeta}>
                            {item.activeCount} matched row(s) • {item.totalCount} total row(s)
                          </Text>
                        </View>
                        <View style={styles.volunteerPickerWrap}>
                          <PenpalVolunteerPicker
                            volunteers={volunteers}
                            selectedId={chosenId}
                            onSelect={id =>
                              setLegacyTargetUserMap(prev => ({
                                ...prev,
                                [item.penpalName]: id,
                              }))
                            }
                            presentation="modal"
                            compact
                            disabled={isBusy}
                            placeholder="Select volunteer account…"
                            modalTitle={`Link "${item.penpalName}"`}
                            modalSubtitle="Choose the registered penpal volunteer account to link to this legacy name."
                            suggestedMatchText={item.penpalName}
                            groupById={groupById}
                          />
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
            </>
          )}
        </View>
      )}

      {/* SUBTAB 4: COMMISSARY / SUPPORT REPORTS */}
      {subTab === 'support' && (
        <View style={styles.sectionCard}>
          <View style={styles.rowTitleLine}>
            <Text style={styles.sectionTitle}>Commissary / IC Solutions / Goldpass / Other Reports</Text>
            <TouchableOpacity style={styles.secondaryBtn} onPress={loadSupportReports}>
              <Text style={styles.secondaryBtnText}>↻ Refresh</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.sectionHint}>
            Track dollar amounts reported by penpal volunteers across Commissary, IC Solutions, Goldpass, and Other categories.
          </Text>

          <View style={styles.kpiRow}>
            <View style={[styles.kpiCard, { borderColor: theme.accentBorder, backgroundColor: theme.accentTint }]}>
              <Text style={styles.kpiLabel}>Total Reported</Text>
              <Text style={[styles.kpiValue, { color: theme.primaryText }]}>
                {formatSupportCents(supportSummary.totalCents)}
              </Text>
            </View>
            <View style={[styles.kpiCard, { borderColor: theme.successBorder, backgroundColor: theme.successBg }]}>
              <Text style={styles.kpiLabel}>Commissary</Text>
              <Text style={[styles.kpiValue, { color: theme.successText }]}>
                {formatSupportCents(supportSummary.byProductType.Commissary)}
              </Text>
            </View>
            <View style={[styles.kpiCard, { borderColor: theme.purpleBorder, backgroundColor: theme.purpleBg }]}>
              <Text style={styles.kpiLabel}>IC Solutions</Text>
              <Text style={[styles.kpiValue, { color: theme.purpleText }]}>
                {formatSupportCents(supportSummary.byProductType['IC Solutions'])}
              </Text>
            </View>
            <View style={[styles.kpiCard, { borderColor: theme.warningBorder, backgroundColor: theme.warningBg }]}>
              <Text style={styles.kpiLabel}>Goldpass</Text>
              <Text style={[styles.kpiValue, { color: theme.warningText }]}>
                {formatSupportCents(supportSummary.byProductType.Goldpass)}
              </Text>
            </View>
            <View style={[styles.kpiCard, { borderColor: theme.borderMuted, backgroundColor: theme.surfaceSubtle }]}>
              <Text style={styles.kpiLabel}>Other</Text>
              <Text style={[styles.kpiValue, { color: theme.textSecondary }]}>
                {formatSupportCents(supportSummary.byProductType.Other)}
              </Text>
            </View>
          </View>

          <View style={styles.pillRow}>
            {(['all', 'Commissary', 'IC Solutions', 'Goldpass', 'Other'] as const).map(t => (
              <TouchableOpacity
                key={t}
                style={[styles.filterPill, supportTypeFilter === t && styles.filterPillActive]}
                onPress={() => setSupportTypeFilter(t)}
              >
                <Text style={[styles.filterPillText, supportTypeFilter === t && styles.filterPillTextActive]}>
                  {t === 'all' ? 'All Types' : t}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {showGroupFilters && (
            <View style={styles.pillRow}>
              <TouchableOpacity
                style={[styles.filterPill, supportGroupFilter === null && styles.filterPillActive]}
                onPress={() => setSupportGroupFilter(null)}
              >
                <Text style={[styles.filterPillText, supportGroupFilter === null && styles.filterPillTextActive]}>
                  All Groups
                </Text>
              </TouchableOpacity>
              {groupList.map(g => (
                <TouchableOpacity
                  key={g.id}
                  style={[styles.filterPill, supportGroupFilter === g.id && styles.filterPillActive]}
                  onPress={() => setSupportGroupFilter(prev => (prev === g.id ? null : g.id))}
                >
                  <PenpalGroupBadge name={g.name} color={g.color} />
                </TouchableOpacity>
              ))}
            </View>
          )}

          <TextInput
            style={styles.searchInput}
            placeholder="Search by detainee, jacket #, volunteer, or note..."
            placeholderTextColor={theme.placeholder}
            value={supportSearch}
            onChangeText={setSupportSearch}
          />

          <Text style={styles.mutedText}>
            Showing {supportReports.length} of {supportTotal} report(s)
          </Text>

          {supportLoading ? (
            <View style={styles.centered}>
              <ActivityIndicator size="large" color={theme.primaryText} />
            </View>
          ) : supportReports.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>No support reports match the current filter.</Text>
            </View>
          ) : (
            <View style={{ gap: 10 }}>
              {supportReports.map(rep => (
                <View key={rep.id} style={styles.detaineeRow}>
                  <View style={{ flex: 1, minWidth: 220 }}>
                    <View style={styles.rowTitleLine}>
                      <Text style={styles.detaineeName}>{rep.detainee_name || rep.detainee_id}</Text>
                      <View style={[styles.badge, styles.linkedBadge]}>
                        <Text style={[styles.badgeText, styles.linkedText]}>
                          {rep.product_type}
                          {rep.product_type === 'Other' && rep.product_other_detail
                            ? `: ${rep.product_other_detail}`
                            : ''}
                        </Text>
                      </View>
                      <View style={[styles.badge, { backgroundColor: theme.successBgStrong, borderColor: theme.successBorder }]}>
                        <Text style={[styles.badgeText, { color: theme.successText }]}>
                          {formatSupportCents(rep.amount_cents)}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.detaineeMeta}>
                      Date: {rep.report_date} • Jacket: {rep.jacket_number || 'N/A'} • Reported by{' '}
                      {rep.submitted_by_name || rep.submitted_by_email || 'Unknown'}
                      {rep.submitted_by_email && rep.submitted_by_name ? ` (${rep.submitted_by_email})` : ''}
                    </Text>
                    {rep.notes ? <Text style={styles.locNoteInline}>Note: {rep.notes}</Text> : null}
                  </View>
                  {isAdmin && (
                    <TouchableOpacity
                      style={[styles.dangerBtn, deletingSupportId === rep.id && styles.disabledBtn]}
                      disabled={deletingSupportId === rep.id}
                      onPress={() => handleDeleteSupportReport(rep.id)}
                    >
                      <Text style={styles.dangerBtnText}>
                        {deletingSupportId === rep.id ? '...' : 'Delete'}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
            </View>
          )}
        </View>
      )}

      {/* SUBTAB 5: SCOPED EXPORT CSV */}
      {subTab === 'export' && (
        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>Export Penpal & Mailing Roster CSV</Text>
          <Text style={styles.sectionHint}>
            Exports detainee mailing details, custody status, and current penpal matches as a formula-safe CSV. Every export is permanently recorded in the audit log.
          </Text>

          <Text style={styles.fieldLabel}>1. Select Export Scope</Text>
          <View style={styles.pillRow}>
            {(
              [
                { key: 'active_matches', label: 'Matched In Custody' },
                { key: 'unassigned_in_custody', label: 'Unassigned In Custody' },
                { key: 'all_in_custody', label: 'All In Custody' },
                { key: 'all_matches', label: 'All Matched (Incl. Left Facility)' },
              ] as const
            ).filter(opt => !isScopedCoordinator || opt.key === 'active_matches' || opt.key === 'all_matches').map(opt => (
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

          {showGroupFilters && exportScope !== 'unassigned_in_custody' && (
            <View style={{ gap: 6 }}>
              <Text style={styles.fieldLabel}>2. Optional: Filter by Penpal Group</Text>
              <View style={styles.pillRow}>
                <TouchableOpacity
                  style={[styles.filterPill, exportGroupId === null && styles.filterPillActive]}
                  onPress={() => setExportGroupId(null)}
                >
                  <Text style={[styles.filterPillText, exportGroupId === null && styles.filterPillTextActive]}>
                    All Groups
                  </Text>
                </TouchableOpacity>
                {groupList.map(g => (
                  <TouchableOpacity
                    key={g.id}
                    style={[styles.filterPill, exportGroupId === g.id && styles.filterPillActive]}
                    onPress={() => setExportGroupId(prev => (prev === g.id ? null : g.id))}
                  >
                    <PenpalGroupBadge name={g.name} color={g.color} />
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )}

          {volunteers.length > 0 && exportScope !== 'unassigned_in_custody' && (
            <View style={{ gap: 6, maxWidth: 440 }}>
              <Text style={styles.fieldLabel}>
                {showGroupFilters ? '3.' : '2.'} Optional: Filter to One Volunteer
              </Text>
              <PenpalVolunteerPicker
                volunteers={volunteers}
                selectedId={exportVolunteerId}
                onSelect={setExportVolunteerId}
                presentation="modal"
                allowClear
                clearLabel="All Volunteers"
                modalTitle="Filter CSV Export by Volunteer"
                modalSubtitle="Leave on All Volunteers to export the entire selected scope, or pick one volunteer."
                defaultSort="most_active"
                groupById={groupById}
              />
            </View>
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
              {!isScopedCoordinator && (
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
              )}

              {assignMode === 'account' ? (
                <View style={{ gap: 8 }}>
                  <Text style={styles.fieldLabel}>Select Penpal Volunteer</Text>
                  <PenpalVolunteerPicker
                    key={assignTarget?.id || 'assign-picker'}
                    volunteers={volunteers}
                    selectedId={selectedVolunteerId}
                    onSelect={setSelectedVolunteerId}
                    presentation="inline"
                    defaultExpanded
                    defaultSort="least_active"
                    loading={dirLoading && volunteers.length === 0}
                    placeholder="Search and select a volunteer account…"
                    inlineMaxHeight={220}
                    groupById={groupById}
                    emptyMessage={
                      isScopedCoordinator
                        ? 'No active volunteer accounts are available in your group(s).'
                        : undefined
                    }
                  />
                </View>
              ) : (
                <View style={{ gap: 6 }}>
                  <Text style={styles.fieldLabel}>Volunteer Name (Free-Text)</Text>
                  <TextInput
                    style={styles.searchInput}
                    placeholder="e.g., Jane D."
                    placeholderTextColor={theme.placeholder}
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
                  placeholderTextColor={theme.placeholder}
                  value={locNoteDraft}
                  onChangeText={setLocNoteDraft}
                />
              </View>

              {confirmEndAssign && (
                <View
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.warningBorder,
                    backgroundColor: theme.warningBg,
                    gap: 8,
                  }}
                >
                  <Text style={{ fontSize: 12, color: theme.warningText, lineHeight: 17 }}>
                    Ending this match without reassigning removes this detainee from your group's roster (only an Analyst or Admin can rematch them). To keep them in your group, select another volunteer above and tap Save Assignment instead.
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <TouchableOpacity
                      style={[styles.dangerBtn, savingAssign && styles.disabledBtn]}
                      disabled={savingAssign}
                      onPress={handleEndAssignment}
                    >
                      <Text style={styles.dangerBtnText}>Confirm End Match</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.secondaryBtn}
                      disabled={savingAssign}
                      onPress={() => setConfirmEndAssign(false)}
                    >
                      <Text style={styles.secondaryBtnText}>Keep Match</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}
            </ScrollView>

            <View style={styles.modalFooter}>
              {assignTarget?.penpal && !confirmEndAssign ? (
                <TouchableOpacity
                  style={[styles.dangerBtn, savingAssign && styles.disabledBtn]}
                  disabled={savingAssign}
                  onPress={() => {
                    if (isScopedCoordinator) {
                      setConfirmEndAssign(true);
                    } else {
                      handleEndAssignment();
                    }
                  }}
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
        volunteers={volunteers}
      />
    </ScrollView>
  );
}

const baseStyles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f2fafb' },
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
  filterPillActive: { backgroundColor: '#1c576d', borderColor: '#1c576d' },
  filterPillText: { fontSize: 12, fontWeight: '600', color: '#475569' },
  filterPillTextActive: { color: '#ffffff' },
  activeFilterTag: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#e6f8fa',
    borderColor: '#b4edf4',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  activeFilterTagText: { fontSize: 12, fontWeight: '600', color: '#1c576d', flex: 1 },
  clearFilterText: { fontSize: 12, fontWeight: '700', color: '#1c576d' },
  searchInput: {
    minWidth: 0,
    backgroundColor: '#f2fafb',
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
  emptyBox: { padding: 24, alignItems: 'center', backgroundColor: '#f2fafb', borderRadius: 8 },
  emptyText: { fontSize: 13, color: '#64748b', textAlign: 'center' },
  detaineeRow: {
    backgroundColor: '#f2fafb',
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
  primaryBtn: { backgroundColor: '#1c576d', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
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
    backgroundColor: '#f2fafb',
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
    backgroundColor: '#e6f8fa',
    borderColor: '#b4edf4',
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 14,
  },
  caseloadText: { fontSize: 12, fontWeight: '700', color: '#1c576d' },
  checkboxRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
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
  checkboxChecked: { backgroundColor: '#1c576d', borderColor: '#1c576d' },
  checkboxTick: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  checkboxLabel: { fontSize: 13, color: '#334155' },
  legacyRow: {
    backgroundColor: '#f2fafb',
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
  rosterSearchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
  },
  rosterVolunteerFilterWrap: {
    minWidth: 210,
    maxWidth: 280,
    flexGrow: 0,
  },
  volunteerHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
  },
  staffToggleBtn: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#8fdce6',
  },
  staffToggleBtnActive: {
    backgroundColor: '#1c576d',
    borderColor: '#1c576d',
  },
  staffToggleBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1c576d',
  },
  staffToggleBtnTextActive: {
    color: '#ffffff',
  },
  volunteerToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 10,
  },
  volunteerPickerWrap: { flex: 1.4, minWidth: 220, maxWidth: 340 },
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
    backgroundColor: '#f2fafb',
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
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
  },
  modalTitle: { fontSize: 17, fontWeight: '700', color: '#0f172a' },
  closeBtn: { padding: 6, borderRadius: 6, backgroundColor: '#f1f5f9' },
  closeBtnText: { fontSize: 14, fontWeight: '700', color: '#64748b' },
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
