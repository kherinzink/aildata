import React, { useState, useEffect, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  ScrollView,
  TextInput,
  ActivityIndicator,
  Alert,
  Platform,
  Modal
} from 'react-native';
import {
  AdminSessionItem,
  AdminUser,
  AuditLogEntry,
  CanonicalFacilitySummary,
  DashboardStats,
  EntityTableName,
  PenpalGroup,
  RollupArchiveStatus,
  UserRole,
  getAdminRollupStatus,
  getAdminSessions,
  getAdminUsers,
  getAuditLogs,
  getDashboardStats,
  getPenpalGroups,
  getStorageMode,
  getRecords,
  getSpreadsheetCategories,
  getUnmappedDestinations,
  CategoryBreakdown,
  deleteCategoryRecords,
  terminateAdminSessions,
  updateHomeFacility,
  updateUserDisplayName,
  updateUserRole,
  updateUserStatus,
  unlockUserAccount,
  reissueUserInvite,
  resetUserPasswordDirect,
  deleteUserAccount,
  inviteUser,
  registerUser,
  runRetentionPurge,
  clearDatabase,
  StepUpRequiredError,
  verifyStepUp,
  verifyStepUpWithPasskey
} from '../services/dataService';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';
import { isWebAuthnSupported } from '../services/authClient';
import { AdminEntityInspectorModal } from '../components/AdminEntityInspectorModal';
import { ImportReportModal } from '../components/ImportReportModal';
import { PenpalGroupBadge } from '../components/PenpalGroupBadge';

interface AdminViewProps {
  currentUser?: {
    email?: string | null;
    role?: string | null;
    passkeyCount?: number;
    twoFactorEnabled?: boolean;
  } | null;
  storageMode?: string;
  onDataChanged?: () => void;
  onForceRelogin?: () => void;
}

const AUDIT_ACTION_GROUPS: { label: string; actions: readonly string[] }[] = [
  {
    label: 'Auth',
    actions: [
      'LOGIN_SUCCESS',
      'LOGIN_FAILED',
      'ACCOUNT_LOCKED',
      'ACCOUNT_UNLOCKED',
      'PASSWORD_CHANGED',
      'STEP_UP_VERIFIED',
      'STEP_UP_FAILED',
      'ADMIN_SESSIONS_TERMINATED',
    ],
  },
  {
    label: 'Users & RBAC',
    actions: [
      'ADMIN_BOOTSTRAPPED',
      'USER_REGISTERED',
      'USER_INVITED',
      'USER_ACTIVATED',
      'USER_DISPLAY_NAME_UPDATED',
      'ADMIN_USER_DISPLAY_NAME_UPDATED',
      'ROLE_CHANGED',
      'STATUS_CHANGED',
      'INVITE_RESET',
      'PASSWORD_RESET',
      'USER_DELETED',
    ],
  },
  {
    label: 'Detainees & Legal',
    actions: [
      'DETAINEE_UPDATED',
      'DETAINED_RECORD_EDITED',
      'CHARGE_MODIFIED',
      'LEGAL_PROCEEDING_MODIFIED',
      'CORRESPONDENCE_MODIFIED',
    ],
  },
  {
    label: 'Penpals & Reports',
    actions: [
      'CORRESPONDENCE_NOTE_ADDED',
      'CORRESPONDENCE_NOTE_HIDDEN',
      'CORRESPONDENCE_NOTE_UNHIDDEN',
      'CORRESPONDENCE_AUTO_ENDED',
      'PENPAL_ACCOUNT_LINKED',
      'PENPAL_GROUP_CREATED',
      'PENPAL_GROUP_UPDATED',
      'PENPAL_GROUP_DELETED',
      'PENPAL_GROUP_MEMBER_ADDED',
      'PENPAL_GROUP_MEMBER_REMOVED',
      'CHANGE_REPORT_SUBMITTED',
      'CHANGE_REPORT_APPROVED',
      'CHANGE_REPORT_REJECTED',
      'SUPPORT_REPORT_SUBMITTED',
      'SUPPORT_REPORT_DELETED',
    ],
  },
  {
    label: 'Facilities',
    actions: [
      'HOME_FACILITY_UPDATED',
      'FACILITY_CREATED',
      'FACILITY_CAPACITY_UPDATED',
      'FACILITY_ALIAS_CREATED',
      'FACILITY_ALIAS_REMOVED',
      'FACILITY_MERGED',
      'FACILITY_CONVERTED_TO_OUTCOME',
      'FACILITY_UNMAPPED',
      'DESTINATION_OUTCOME_ATTRIBUTED',
      'DESTINATION_UNMAPPED_REAPPLIED',
    ],
  },
  {
    label: 'Imports & Exports',
    actions: [
      'INGESTION_ANALYZED',
      'CURATED_INGESTION_COMMITTED',
      'IMPORT_MANUAL_OVERRIDE',
      'BATCH_INGESTION',
      'DATA_EXPORTED',
      'PENPAL_ROSTER_EXPORTED',
      'IMPORT_REPORT_EXPORTED',
      'ANALYTICS_AGGREGATE_EXPORTED',
      'ANALYTICS_COHORT_EXPORTED',
      'ANALYTICS_PSEUDONYMIZED_EXPORTED',
    ],
  },
  {
    label: 'Deletions & Maint',
    actions: [
      'RETENTION_PURGE',
      'CATEGORY_STAGING_DELETED',
      'CATEGORY_RELATIONAL_DELETED',
      'CATEGORY_DELETED',
      'DATABASE_STAGING_PURGED',
      'DATABASE_RELATIONAL_CLEARED',
      'DATABASE_CLEARED',
    ],
  },
];

const KNOWN_AUDIT_ACTIONS = new Set(AUDIT_ACTION_GROUPS.flatMap(g => g.actions));

const formatAuditActionLabel = (action: string): string =>
  action
    .split('_')
    .map(w => (w ? w.charAt(0) + w.slice(1).toLowerCase() : ''))
    .join(' ');

const formatUserAgentSummary = (ua?: string | null): string => {
  if (!ua || !ua.trim()) return 'Unknown device / browser';
  const s = ua.trim();
  let browser = 'Browser';
  if (/Edg\//i.test(s)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(s)) browser = 'Opera';
  else if (/Firefox\//i.test(s)) browser = 'Firefox';
  else if (/Chrome\//i.test(s) && !/Chromium/i.test(s)) browser = 'Chrome';
  else if (/Safari\//i.test(s) && !/Chrome\//i.test(s)) browser = 'Safari';
  else if (/curl\//i.test(s)) browser = 'cURL';

  let os = '';
  if (/iPhone/i.test(s)) os = 'iPhone';
  else if (/iPad/i.test(s)) os = 'iPad';
  else if (/Android/i.test(s)) os = 'Android';
  else if (/Mac OS X|Macintosh/i.test(s)) os = 'macOS';
  else if (/Windows/i.test(s)) os = 'Windows';
  else if (/Linux/i.test(s)) os = 'Linux';

  return os ? `${browser} on ${os}` : browser;
};

const parseUTCDate = (dateStr?: string | null): Date | null => {
  if (!dateStr) return null;
  let s = dateStr.trim();
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/.test(s)) {
    s = s.replace(' ', 'T') + 'Z';
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(s)) {
    s = s + 'Z';
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
};

const formatCSTDate = (dateStr?: string | null) => {
  const d = parseUTCDate(dateStr);
  if (!d) return 'N/A';
  try {
    return d.toLocaleDateString('en-US', {
      timeZone: 'America/Chicago',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return dateStr || 'N/A';
  }
};

const formatCSTDateTime = (dateStr?: string | null) => {
  const d = parseUTCDate(dateStr);
  if (!d) return 'N/A';
  try {
    return d.toLocaleString('en-US', {
      timeZone: 'America/Chicago',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });
  } catch {
    return dateStr || 'N/A';
  }
};

export function AdminView({ currentUser, storageMode, onDataChanged, onForceRelogin }: AdminViewProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  // State: User Directory
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loadingUsers, setLoadingUsers] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // State: Filter, Search & Pagination (Team Directory)
  const [penpalGroups, setPenpalGroups] = useState<PenpalGroup[]>([]);
  const userGroupsMap = useMemo(() => {
    const map = new Map<string, PenpalGroup[]>();
    for (const g of penpalGroups) {
      for (const m of g.members || []) {
        const list = map.get(m.userId) || [];
        list.push(g);
        map.set(m.userId, list);
      }
    }
    return map;
  }, [penpalGroups]);
  const [directoryViewMode, setDirectoryViewMode] = useState<'users' | 'sessions'>('users');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [roleFilter, setRoleFilter] = useState<'ALL' | UserRole>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'active' | 'suspended' | 'pending' | 'locked'>('ALL');
  const [userCurrentPage, setUserCurrentPage] = useState<number>(1);
  const [userPageSize, setUserPageSize] = useState<number>(10);

  // State: Active Sessions Management (within Team Directory card)
  const [adminSessions, setAdminSessions] = useState<AdminSessionItem[]>([]);
  const [loadingSessions, setLoadingSessions] = useState<boolean>(false);
  const [sessionsLoaded, setSessionsLoaded] = useState<boolean>(false);
  const [sessionUserFilter, setSessionUserFilter] = useState<{ id: string; name: string; email: string } | null>(null);
  const [sessionSearchQuery, setSessionSearchQuery] = useState<string>('');
  const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
  const [terminatingSessions, setTerminatingSessions] = useState<boolean>(false);
  const [sessionCurrentPage, setSessionCurrentPage] = useState<number>(1);
  const [sessionPageSize, setSessionPageSize] = useState<number>(10);

  // State: Invite Team Member
  const [inviteEmail, setInviteEmail] = useState<string>('');
  const [inviteName, setInviteName] = useState<string>('');
  const [inviteRole, setInviteRole] = useState<UserRole>('analyst');
  const [inviteLoading, setInviteLoading] = useState<boolean>(false);
  const [generatedInviteLink, setGeneratedInviteLink] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);

  // State: Direct Provisioning Modal
  const [showDirectModal, setShowDirectModal] = useState<boolean>(false);
  const [directEmail, setDirectEmail] = useState<string>('');
  const [directName, setDirectName] = useState<string>('');
  const [directPassword, setDirectPassword] = useState<string>('');
  const [directRole, setDirectRole] = useState<UserRole>('viewer');
  const [directLoading, setDirectLoading] = useState<boolean>(false);

  // State: Manual Password Reset Modal
  const [resetModalUser, setResetModalUser] = useState<AdminUser | null>(null);
  const [newPassword, setNewPassword] = useState<string>('');
  const [resetLoading, setResetLoading] = useState<boolean>(false);

  // State: Edit Display Name Modal
  const [editNameModalUser, setEditNameModalUser] = useState<AdminUser | null>(null);
  const [editDisplayNameDraft, setEditDisplayNameDraft] = useState<string>('');
  const [editNameLoading, setEditNameLoading] = useState<boolean>(false);

  // State: Retention & DB Maintenance
  const [purgeLoading, setPurgeLoading] = useState<boolean>(false);
  const [purgeResult, setPurgeResult] = useState<string | null>(null);
  const [activeMaintenanceAction, setActiveMaintenanceAction] = useState<'staging' | 'relational' | 'all' | null>(null);

  // State: Audit Logs
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [loadingAuditLogs, setLoadingAuditLogs] = useState<boolean>(true);
  const [auditCategoryFilter, setAuditCategoryFilter] = useState<string>('ALL');
  const [auditActionFilter, setAuditActionFilter] = useState<string>('ALL');
  const [availableAuditActions, setAvailableAuditActions] = useState<string[]>([]);
  const [auditActionCounts, setAuditActionCounts] = useState<Record<string, number>>({});
  const [auditActionPickerOpen, setAuditActionPickerOpen] = useState<boolean>(false);
  const [auditActionSearch, setAuditActionSearch] = useState<string>('');
  const [auditOnlyWithEvents, setAuditOnlyWithEvents] = useState<boolean>(false);
  const [selectedLogMetadata, setSelectedLogMetadata] = useState<AuditLogEntry | null>(null);
  const [auditTotalCount, setAuditTotalCount] = useState<number>(0);
  const [auditCurrentPage, setAuditCurrentPage] = useState<number>(1);
  const [auditPageSize, setAuditPageSize] = useState<number>(5);

  const auditActionGroups = useMemo(() => {
    const extraActions = availableAuditActions.filter(a => !KNOWN_AUDIT_ACTIONS.has(a));
    if (extraActions.length === 0) return AUDIT_ACTION_GROUPS;
    return [...AUDIT_ACTION_GROUPS, { label: 'Other', actions: extraActions }];
  }, [availableAuditActions]);

  const auditTotalAllEvents = useMemo(
    () => Object.values(auditActionCounts).reduce((sum, n) => sum + Number(n || 0), 0),
    [auditActionCounts]
  );

  const auditCategoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const g of auditActionGroups) {
      counts[g.label] = g.actions.reduce((sum, act) => sum + Number(auditActionCounts[act] || 0), 0);
    }
    return counts;
  }, [auditActionGroups, auditActionCounts]);

  const filteredPickerActions = useMemo(() => {
    const q = auditActionSearch.trim().toLowerCase();
    const groupsToScan =
      q.length > 0 || auditCategoryFilter === 'ALL'
        ? auditActionGroups
        : auditActionGroups.filter(g => g.label === auditCategoryFilter);

    const items: { action: string; label: string; group: string; count: number }[] = [];
    for (const g of groupsToScan) {
      for (const act of g.actions) {
        const count = Number(auditActionCounts[act] || 0);
        if (auditOnlyWithEvents && count === 0) continue;
        const label = formatAuditActionLabel(act);
        if (q && !act.toLowerCase().includes(q) && !label.toLowerCase().includes(q) && !g.label.toLowerCase().includes(q)) {
          continue;
        }
        items.push({ action: act, label, group: g.label, count });
      }
    }
    return items;
  }, [auditActionGroups, auditActionCounts, auditCategoryFilter, auditActionSearch, auditOnlyWithEvents]);

  // State: Imported Files / Batches & Import Report Modal
  const [categories, setCategories] = useState<CategoryBreakdown[]>([]);
  const [loadingCategories, setLoadingCategories] = useState<boolean>(true);
  const [deletingCategoryAction, setDeletingCategoryAction] = useState<{ category: string; runId?: string; scope: 'staging' | 'relational' } | null>(null);
  const [reportTarget, setReportTarget] = useState<{ category: string; runId?: string | null } | null>(null);

  // State: Normalized Relational Entity Live Counts & Inspector Modal
  const [entityCounts, setEntityCounts] = useState<DashboardStats['counts'] | null>(null);
  const [homeFacility, setHomeFacility] = useState<DashboardStats['homeFacility']>(null);
  const [homeCurrentCount, setHomeCurrentCount] = useState<number | null>(null);
  const [loadingEntityCounts, setLoadingEntityCounts] = useState<boolean>(true);
  const [inspectedEntityTable, setInspectedEntityTable] = useState<EntityTableName | null>(null);
  const [rollupStatus, setRollupStatus] = useState<RollupArchiveStatus | null>(null);
  const [includeRollupsOnFullReset, setIncludeRollupsOnFullReset] = useState<boolean>(false);

  const loadRollupStatus = async () => {
    try {
      const status = await getAdminRollupStatus();
      setRollupStatus(status);
    } catch {
      // Non-blocking status display
    }
  };

  // State: Tracked Home ("Here") Facility label-to-edit toggle (Admin-only)
  const [editingHomeFacility, setEditingHomeFacility] = useState<boolean>(false);
  const [homeNameDraft, setHomeNameDraft] = useState<string>('');
  const [homeCapDraft, setHomeCapDraft] = useState<string>('');
  const [homeExistingIdDraft, setHomeExistingIdDraft] = useState<number | null>(null);
  const [otherCanonicalFacilities, setOtherCanonicalFacilities] = useState<CanonicalFacilitySummary[]>([]);
  const [savingHomeFacility, setSavingHomeFacility] = useState<boolean>(false);
  const [homeFacilityError, setHomeFacilityError] = useState<string | null>(null);

  // Action busy indicators per user id
  const [busyUsers, setBusyUsers] = useState<Record<string, string>>({});

  // State: Step-Up Re-Authentication Modal (for destructive / high-privilege admin actions)
  const [pendingStepUp, setPendingStepUp] = useState<{ label: string; retry: () => Promise<void> } | null>(null);
  const [stepUpPassword, setStepUpPassword] = useState<string>('');
  const [stepUpLoading, setStepUpLoading] = useState<boolean>(false);
  const [stepUpError, setStepUpError] = useState<string | null>(null);

  const openStepUpModal = (label: string, retry: () => Promise<void>) => {
    setStepUpPassword('');
    setStepUpError(null);
    setPendingStepUp({ label, retry });
  };

  const hasRegisteredPasskey = Number(currentUser?.passkeyCount || 0) > 0;
  const isPasskeyOnlyAccount = hasRegisteredPasskey && !currentUser?.twoFactorEnabled;
  const canStepUpWithPasskey = hasRegisteredPasskey && isWebAuthnSupported();

  const handleConfirmStepUp = async () => {
    if (!pendingStepUp) return;
    if (!stepUpPassword) {
      setStepUpError('Please enter your current password to confirm your identity.');
      return;
    }
    setStepUpLoading(true);
    setStepUpError(null);
    try {
      await verifyStepUp(stepUpPassword);
      const retryFn = pendingStepUp.retry;
      setPendingStepUp(null);
      setStepUpPassword('');
      await retryFn();
    } catch (err: any) {
      setStepUpError(err.message || 'Identity confirmation failed.');
    } finally {
      setStepUpLoading(false);
    }
  };

  const handleConfirmStepUpWithPasskey = async () => {
    if (!pendingStepUp) return;
    setStepUpLoading(true);
    setStepUpError(null);
    try {
      await verifyStepUpWithPasskey();
      const retryFn = pendingStepUp.retry;
      setPendingStepUp(null);
      setStepUpPassword('');
      await retryFn();
    } catch (err: any) {
      setStepUpError(err.message || 'Passkey verification failed or was cancelled.');
    } finally {
      setStepUpLoading(false);
    }
  };

  const setBusy = (userId: string, action: string | null) => {
    setBusyUsers(prev => {
      const next = { ...prev };
      if (action) {
        next[userId] = action;
      } else {
        delete next[userId];
      }
      return next;
    });
  };

  const loadUsers = async (isSilent: boolean = false) => {
    if (!isSilent) setLoadingUsers(true);
    setErrorMessage(null);
    try {
      const [userList, groupsRes] = await Promise.all([
        getAdminUsers(),
        getPenpalGroups().catch(() => ({ groups: [] as PenpalGroup[], colors: [] as string[], canManage: true })),
      ]);
      setUsers(userList);
      setPenpalGroups(groupsRes.groups || []);
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to load user directory');
    } finally {
      if (!isSilent) setLoadingUsers(false);
      setRefreshing(false);
    }
  };

  const loadAuditLogs = async (
    page: number = auditCurrentPage,
    size: number = auditPageSize,
    action: string = auditActionFilter,
    isSilent: boolean = false,
    category: string = auditCategoryFilter
  ) => {
    if (!isSilent) setLoadingAuditLogs(true);
    try {
      let filterParam: string | string[] | undefined = undefined;
      if (action && action !== 'ALL') {
        filterParam = action;
      } else if (category && category !== 'ALL') {
        const grp = auditActionGroups.find(g => g.label === category);
        if (grp && grp.actions.length > 0) {
          filterParam = [...grp.actions];
        }
      }
      const offset = (page - 1) * size;
      const res = await getAuditLogs(size, offset, filterParam);
      setAuditLogs(res.logs || []);
      setAuditTotalCount(typeof res.total === 'number' ? res.total : (res.logs || []).length);
      if (Array.isArray(res.availableActions)) {
        setAvailableAuditActions(res.availableActions);
      }
      if (res.actionCounts && typeof res.actionCounts === 'object') {
        setAuditActionCounts(res.actionCounts);
      }
    } catch (err: any) {
      console.error('Failed to load audit logs:', err);
    } finally {
      if (!isSilent) setLoadingAuditLogs(false);
    }
  };

  const handleAuditPageChange = (newPage: number) => {
    setAuditCurrentPage(newPage);
    loadAuditLogs(newPage, auditPageSize, auditActionFilter, false, auditCategoryFilter);
  };

  const loadCategories = async (isSilent: boolean = false) => {
    if (!isSilent) setLoadingCategories(true);
    try {
      const list = await getSpreadsheetCategories();
      setCategories(list);
    } catch (err: any) {
      console.error('Failed to load categories:', err);
    } finally {
      if (!isSilent) setLoadingCategories(false);
    }
  };

  const loadEntityCounts = async (isSilent: boolean = false) => {
    if (!isSilent) setLoadingEntityCounts(true);
    try {
      const stats = await getDashboardStats();
      setEntityCounts(stats?.counts || null);
      setHomeFacility(stats?.homeFacility ?? null);
      setHomeCurrentCount(typeof stats?.currentCount === 'number' ? stats.currentCount : null);
    } catch (err: any) {
      console.error('Failed to load entity counts:', err);
    } finally {
      if (!isSilent) setLoadingEntityCounts(false);
    }
  };

  const handleOpenEditHomeFacility = () => {
    setHomeFacilityError(null);
    setHomeNameDraft(homeFacility?.name || 'This Facility');
    setHomeCapDraft(homeFacility?.maxCapacity != null ? String(homeFacility.maxCapacity) : '');
    setHomeExistingIdDraft(null);
    setEditingHomeFacility(true);
    // Lazily load existing canonical facilities so Admin can optionally designate one
    getUnmappedDestinations({ limit: 1, offset: 0 })
      .then(res => {
        setOtherCanonicalFacilities((res.facilities || []).filter(f => !f.isHome));
      })
      .catch(() => {
        setOtherCanonicalFacilities([]);
      });
  };

  const handleSaveHomeFacility = async () => {
    setHomeFacilityError(null);
    const trimmedName = homeNameDraft.trim();
    if (!trimmedName && homeExistingIdDraft === null) {
      setHomeFacilityError('Please enter a facility name.');
      return;
    }
    const trimmedCap = homeCapDraft.trim();
    let maxCapacityPayload: number | null = null;
    if (trimmedCap !== '') {
      if (!/^\d[\d,]*$/.test(trimmedCap)) {
        setHomeFacilityError('Maximum capacity must be a whole number between 1 and 1,000,000 (or blank to clear).');
        return;
      }
      const parsed = Number(trimmedCap.replace(/,/g, ''));
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1_000_000) {
        setHomeFacilityError('Maximum capacity must be a whole number between 1 and 1,000,000 (or blank to clear).');
        return;
      }
      maxCapacityPayload = parsed;
    }

    setSavingHomeFacility(true);
    try {
      const res = await updateHomeFacility({
        ...(trimmedName ? { name: trimmedName } : {}),
        ...(homeExistingIdDraft !== null ? { existingFacilityId: homeExistingIdDraft } : {}),
        maxCapacity: maxCapacityPayload,
      });
      setHomeFacility({
        id: res.facility.id,
        name: res.facility.name,
        maxCapacity: res.facility.maxCapacity,
      });
      setEditingHomeFacility(false);
      setHomeExistingIdDraft(null);
      setSuccessMessage(
        `Updated tracked facility to "${res.facility.name}"${res.facility.maxCapacity != null ? ` (Capacity: ${res.facility.maxCapacity.toLocaleString()})` : ' (Capacity not set)'}.`
      );
      await loadEntityCounts(true);
      await loadAuditLogs(auditCurrentPage, auditPageSize, auditActionFilter, true);
      if (onDataChanged) onDataChanged();
    } catch (err: any) {
      setHomeFacilityError(err?.message || 'Failed to update tracked facility.');
    } finally {
      setSavingHomeFacility(false);
    }
  };

  const handleDeleteCategoryStaging = (category: string, runId?: string, runLabel?: string) => {
    const targetDesc = runLabel ? `"${category}" (${runLabel})` : `"${category}"`;
    const confirmDelete = async () => {
      setDeletingCategoryAction({ category, runId, scope: 'staging' });
      setErrorMessage(null);
      setSuccessMessage(null);
      try {
        await deleteCategoryRecords(category, 'staging', runId);
        setSuccessMessage(`Successfully deleted staging for ${targetDesc}. Relational records have been safely orphaned and preserved in the database.`);
        loadCategories(true);
        if (onDataChanged) onDataChanged();
      } catch (err: any) {
        if (err instanceof StepUpRequiredError) {
          openStepUpModal(`Clear staging records for ${targetDesc}`, confirmDelete);
        } else {
          setErrorMessage(err.message || `Failed to clear staging records for ${targetDesc}`);
        }
      } finally {
        setDeletingCategoryAction(null);
      }
    };

    const promptMsg = `Clear Staging Records:\n\nAre you sure you want to delete raw staging records for import batch ${targetDesc}?\n\n• Clears raw dynamic_records staging data for this upload.\n• ALL normalized detainees, detentions, and charges remain safely in the database (safely orphaned as permanent records).`;

    if (Platform.OS === 'web') {
      if (window.confirm(promptMsg)) {
        confirmDelete();
      }
    } else {
      Alert.alert(
        'Clear Staging Records',
        promptMsg,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Clear Staging', style: 'destructive', onPress: confirmDelete }
        ]
      );
    }
  };

  const handleDeleteCategoryRelational = (category: string, runId?: string, runLabel?: string) => {
    const targetDesc = runLabel ? `"${category}" (${runLabel})` : `"${category}"`;
    const confirmDelete = async () => {
      setDeletingCategoryAction({ category, runId, scope: 'relational' });
      setErrorMessage(null);
      setSuccessMessage(null);
      try {
        await deleteCategoryRecords(category, 'relational', runId);
        setSuccessMessage(`Successfully deleted relational records for ${targetDesc}. Raw staging records remain intact.`);
        loadCategories(true);
        loadEntityCounts(true);
        if (onDataChanged) onDataChanged();
      } catch (err: any) {
        if (err instanceof StepUpRequiredError) {
          openStepUpModal(`Delete relational records for ${targetDesc}`, confirmDelete);
        } else {
          setErrorMessage(err.message || `Failed to delete relational records for ${targetDesc}`);
        }
      } finally {
        setDeletingCategoryAction(null);
      }
    };

    const promptMsg = `WARNING: Delete Relational Records:\n\nAre you sure you want to delete normalized relational records created by import batch ${targetDesc}?\n\n• Permanently removes detentions, charges, legal proceedings, and orphaned detainees created by this upload.\n• Raw staging records in dynamic_records will remain intact.`;

    if (Platform.OS === 'web') {
      if (window.confirm(promptMsg)) {
        confirmDelete();
      }
    } else {
      Alert.alert(
        'Delete Relational Records',
        promptMsg,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Delete Relational', style: 'destructive', onPress: confirmDelete }
        ]
      );
    }
  };

  useEffect(() => {
    loadUsers();
    loadAuditLogs(1, 5, 'ALL');
    loadCategories();
    loadEntityCounts();
    loadRollupStatus();
  }, []);

  useEffect(() => {
    setUserCurrentPage(1);
  }, [searchQuery, roleFilter, statusFilter, userPageSize]);

  useEffect(() => {
    setSessionCurrentPage(1);
  }, [sessionSearchQuery, sessionUserFilter, sessionPageSize]);

  useEffect(() => {
    setAuditCurrentPage(1);
    loadAuditLogs(1, auditPageSize, auditActionFilter, true, auditCategoryFilter);
  }, [auditCategoryFilter, auditActionFilter, auditPageSize]);

  const handleSaveUserDisplayName = async () => {
    if (!editNameModalUser) return;
    const trimmed = editDisplayNameDraft.trim();
    if (!trimmed) {
      setErrorMessage('Display name cannot be empty.');
      return;
    }
    setErrorMessage(null);
    setSuccessMessage(null);
    setEditNameLoading(true);
    try {
      const res = await updateUserDisplayName(editNameModalUser.id, trimmed);
      setUsers(prev => prev.map(u => (u.id === editNameModalUser.id ? { ...u, name: res.name } : u)));
      const syncNote =
        res.syncedActiveMatches > 0
          ? ` Synced ${res.syncedActiveMatches} matched penpal${res.syncedActiveMatches === 1 ? '' : 's'}.`
          : '';
      setSuccessMessage(`Updated display name for ${editNameModalUser.email} to "${res.name}".${syncNote}`);
      setEditNameModalUser(null);
      setEditDisplayNameDraft('');
      loadAuditLogs(auditCurrentPage, auditPageSize, auditActionFilter, true);
      onDataChanged?.();
    } catch (e: any) {
      setErrorMessage(e.message || 'Failed to update display name.');
    } finally {
      setEditNameLoading(false);
    }
  };

  const loadSessions = async (silent = false) => {
    if (!silent) setLoadingSessions(true);
    try {
      const list = await getAdminSessions();
      setAdminSessions(list);
      setSessionsLoaded(true);
      const validIds = new Set(list.map(s => s.id));
      setSelectedSessionIds(prev => prev.filter(id => validIds.has(id)));
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to load active sessions');
    } finally {
      setLoadingSessions(false);
    }
  };

  const openUserSessions = (user: AdminUser) => {
    setSessionUserFilter({ id: user.id, name: user.name || user.email, email: user.email });
    setSessionSearchQuery('');
    setSelectedSessionIds([]);
    setSessionCurrentPage(1);
    setDirectoryViewMode('sessions');
    loadSessions(false);
  };

  const toggleSelectSession = (sessionId: string) => {
    setSelectedSessionIds(prev =>
      prev.includes(sessionId) ? prev.filter(id => id !== sessionId) : [...prev, sessionId]
    );
  };

  const executeTerminateSessions = async (ids: string[], description: string) => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setTerminatingSessions(true);
    try {
      const res = await terminateAdminSessions(ids);
      const removedSet = new Set(ids);
      setAdminSessions(prev => prev.filter(s => !removedSet.has(s.id)));
      setSelectedSessionIds(prev => prev.filter(id => !removedSet.has(id)));
      setSuccessMessage(
        `Terminated ${res.terminatedCount} active session${res.terminatedCount === 1 ? '' : 's'}.`
      );
      if (res.terminatedOwnCurrentSession) {
        onForceRelogin?.();
        return;
      }
      await Promise.all([
        loadUsers(true),
        loadSessions(true),
        loadAuditLogs(auditCurrentPage, auditPageSize, auditActionFilter, true),
      ]);
    } catch (err: any) {
      if (err instanceof StepUpRequiredError) {
        openStepUpModal(description, () => executeTerminateSessions(ids, description));
      } else {
        setErrorMessage(err.message || 'Failed to terminate session(s).');
      }
    } finally {
      setTerminatingSessions(false);
    }
  };

  const handleConfirmTerminateSessions = (ids: string[]) => {
    if (ids.length === 0) return;
    const targets = adminSessions.filter(s => ids.includes(s.id));
    const includesOwnCurrent = targets.some(s => s.isCurrentSession);
    const affectedUsers = Array.from(new Set(targets.map(s => s.userEmail)));
    const description =
      ids.length === 1
        ? `Terminate session for ${affectedUsers[0] || 'user'}`
        : `Terminate ${ids.length} active sessions`;

    const promptText =
      `Terminate ${ids.length} active session${ids.length === 1 ? '' : 's'}?\n\n` +
      `Affected account${affectedUsers.length === 1 ? '' : 's'}: ${affectedUsers.slice(0, 5).join(', ')}${
        affectedUsers.length > 5 ? ` (+${affectedUsers.length - 5} more)` : ''
      }.` +
      (includesOwnCurrent
        ? '\n\n⚠️ WARNING: Your current browser session is included — terminating it will sign you out immediately.'
        : '\n\nThe affected user(s) will be signed out immediately on those device(s).');

    if (Platform.OS === 'web') {
      if (window.confirm(promptText)) {
        executeTerminateSessions(ids, description);
      }
    } else {
      Alert.alert('Terminate Active Sessions', promptText, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Terminate', style: 'destructive', onPress: () => executeTerminateSessions(ids, description) },
      ]);
    }
  };

  const handleRefresh = () => {
    setRefreshing(true);
    loadUsers(true);
    if (directoryViewMode === 'sessions' || sessionsLoaded) {
      loadSessions(true);
    }
    loadAuditLogs(auditCurrentPage, auditPageSize, auditActionFilter, true);
    loadCategories(true);
    loadEntityCounts(true);
  };

  // Metrics calculation
  const metrics = useMemo(() => {
    const total = users.length;
    const admins = users.filter(u => u.role === 'admin' && u.status === 'active').length;
    const analysts = users.filter(u => u.role === 'analyst' && u.status === 'active').length;
    const coordinators = users.filter(u => u.role === 'penpal_coordinator' && u.status === 'active').length;
    const viewers = users.filter(u => u.role === 'viewer' && u.status === 'active').length;
    const penpals = users.filter(u => u.role === 'penpal' && u.status === 'active').length;
    const pending = users.filter(u => Boolean(u.is_pending_invite)).length;
    const lockedOrSuspended = users.filter(u => u.status === 'suspended' || Boolean(u.is_locked)).length;

    return { total, admins, analysts, coordinators, viewers, penpals, pending, lockedOrSuspended };
  }, [users]);

  // Filtered users list
  const filteredUsers = useMemo(() => {
    return users.filter(user => {
      // Search
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase().trim();
        const matchesEmail = user.email.toLowerCase().includes(query);
        const matchesName = (user.name || '').toLowerCase().includes(query);
        if (!matchesEmail && !matchesName) return false;
      }

      // Role filter
      if (roleFilter !== 'ALL' && user.role !== roleFilter) {
        return false;
      }

      // Status filter
      if (statusFilter === 'active' && (user.status !== 'active' || user.is_pending_invite)) return false;
      if (statusFilter === 'suspended' && user.status !== 'suspended') return false;
      if (statusFilter === 'pending' && !user.is_pending_invite) return false;
      if (statusFilter === 'locked' && !user.is_locked) return false;

      return true;
    });
  }, [users, searchQuery, roleFilter, statusFilter]);

  const userTotalPages = Math.max(1, Math.ceil(filteredUsers.length / userPageSize));
  const safeUserPage = Math.min(userCurrentPage, userTotalPages);
  const paginatedUsers = useMemo(
    () => filteredUsers.slice((safeUserPage - 1) * userPageSize, safeUserPage * userPageSize),
    [filteredUsers, safeUserPage, userPageSize]
  );
  const userRangeStart = filteredUsers.length === 0 ? 0 : (safeUserPage - 1) * userPageSize + 1;
  const userRangeEnd = Math.min(safeUserPage * userPageSize, filteredUsers.length);

  const totalActiveSessionsCount = useMemo(() => {
    if (sessionsLoaded) return adminSessions.length;
    return users.reduce((sum, u) => sum + Number(u.active_sessions || 0), 0);
  }, [sessionsLoaded, adminSessions.length, users]);

  const filteredSessions = useMemo(() => {
    return adminSessions.filter(s => {
      if (sessionUserFilter && s.userId !== sessionUserFilter.id) return false;
      if (sessionSearchQuery.trim()) {
        const q = sessionSearchQuery.trim().toLowerCase();
        const hay = `${s.userName || ''} ${s.userEmail || ''} ${s.ipAddress || ''} ${s.userAgent || ''} ${formatUserAgentSummary(s.userAgent)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [adminSessions, sessionUserFilter, sessionSearchQuery]);

  const sessionTotalPages = Math.max(1, Math.ceil(filteredSessions.length / sessionPageSize));
  const safeSessionPage = Math.min(sessionCurrentPage, sessionTotalPages);
  const paginatedSessions = useMemo(
    () => filteredSessions.slice((safeSessionPage - 1) * sessionPageSize, safeSessionPage * sessionPageSize),
    [filteredSessions, safeSessionPage, sessionPageSize]
  );
  const sessionRangeStart = filteredSessions.length === 0 ? 0 : (safeSessionPage - 1) * sessionPageSize + 1;
  const sessionRangeEnd = Math.min(safeSessionPage * sessionPageSize, filteredSessions.length);
  const allPageSessionsSelected =
    paginatedSessions.length > 0 && paginatedSessions.every(s => selectedSessionIds.includes(s.id));

  // Invite Team Member Handler
  const handleInviteUser = async () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setGeneratedInviteLink(null);
    setCopiedLink(false);

    if (!inviteEmail.trim() || !inviteEmail.includes('@')) {
      setErrorMessage('Please provide a valid email address.');
      return;
    }

    setInviteLoading(true);
    try {
      const res = await inviteUser(inviteEmail.trim(), inviteRole, inviteName.trim() || undefined);
      const origin = (typeof window !== 'undefined' && window.location?.origin)
        ? window.location.origin
        : 'https://aildata-web.pages.dev';
      const fullLink = `${origin}/#invite=${res.inviteToken}`;
      setGeneratedInviteLink(fullLink);
      setSuccessMessage(`Invitation link created for ${res.email} (${formatRoleLabel(res.role)}). Valid for 7 days.`);
      setInviteEmail('');
      setInviteName('');
      await loadUsers(true);
    } catch (err: any) {
      if (err instanceof StepUpRequiredError) {
        openStepUpModal(`Invite administrator ${inviteEmail.trim()}`, handleInviteUser);
      } else {
        setErrorMessage(err.message || 'Failed to generate invitation link.');
      }
    } finally {
      setInviteLoading(false);
    }
  };

  const copyToClipboard = (text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 3000);
    } else {
      Alert.alert('Activation Link', text);
    }
  };

  // Direct Account Provisioning Handler
  const handleDirectProvision = async () => {
    if (!directEmail.trim() || !directEmail.includes('@')) {
      Alert.alert('Validation Error', 'A valid email address is required.');
      return;
    }
    if (!directPassword || directPassword.length < 8) {
      Alert.alert('Validation Error', 'Password must be at least 8 characters long.');
      return;
    }

    setDirectLoading(true);
    try {
      await registerUser(directEmail.trim(), directPassword, directRole, directName.trim() || undefined);
      setShowDirectModal(false);
      setDirectEmail('');
      setDirectName('');
      setDirectPassword('');
      setSuccessMessage(`Account directly provisioned for ${directEmail.trim()}.`);
      await loadUsers(true);
    } catch (err: any) {
      if (err instanceof StepUpRequiredError) {
        openStepUpModal(`Provision administrator ${directEmail.trim()}`, handleDirectProvision);
      } else {
        Alert.alert('Provisioning Failed', err.message || 'Failed to create user account.');
      }
    } finally {
      setDirectLoading(false);
    }
  };

  // Role Change Handler
  const handleChangeRole = async (user: AdminUser, newRole: UserRole) => {
    if (user.role === newRole) return;
    setBusy(user.id, 'role');
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const res = await updateUserRole(user.id, newRole);
      const endedNote =
        res.autoEndedMatches && res.autoEndedMatches > 0
          ? ` (${res.autoEndedMatches} matched penpal${res.autoEndedMatches === 1 ? '' : 's'} automatically ended.)`
          : '';
      setSuccessMessage(`Updated ${user.email} role to ${formatRoleLabel(newRole)}.${endedNote}`);
      await loadUsers(true);
    } catch (err: any) {
      if (err instanceof StepUpRequiredError) {
        openStepUpModal(`Change ${user.email} role to ${formatRoleLabel(newRole)}`, () => handleChangeRole(user, newRole));
      } else {
        setErrorMessage(err.message || 'Failed to change role.');
      }
    } finally {
      setBusy(user.id, null);
    }
  };

  // Status Toggle Handler
  const handleToggleStatus = async (user: AdminUser) => {
    const nextStatus = user.status === 'active' ? 'suspended' : 'active';
    const actionLabel = nextStatus === 'suspended' ? 'Deactivate' : 'Reactivate';
    const activeMatchesNote =
      nextStatus === 'suspended' && Number(user.active_penpal_matches || 0) > 0
        ? `\n\nThis will also automatically end ${user.active_penpal_matches} matched penpal(s).`
        : '';

    if (Platform.OS === 'web') {
      const confirmed = window.confirm(`Are you sure you want to ${actionLabel.toLowerCase()} account ${user.email}?${activeMatchesNote}`);
      if (!confirmed) return;
    }

    const executeStatusChange = async () => {
      setBusy(user.id, 'status');
      setErrorMessage(null);
      setSuccessMessage(null);
      try {
        const res = await updateUserStatus(user.id, nextStatus);
        const endedNote = res.autoEndedMatches
          ? ` (${res.autoEndedMatches} matched penpal(s) automatically ended.)`
          : '';
        setSuccessMessage(`Account ${user.email} is now ${nextStatus.toUpperCase()}.${endedNote}`);
        await loadUsers(true);
      } catch (err: any) {
        if (err instanceof StepUpRequiredError) {
          openStepUpModal(`${actionLabel} administrator ${user.email}`, executeStatusChange);
        } else {
          setErrorMessage(err.message || `Failed to ${actionLabel.toLowerCase()} user.`);
        }
      } finally {
        setBusy(user.id, null);
      }
    };
    await executeStatusChange();
  };

  // Unlock Account Handler
  const handleUnlockUser = async (user: AdminUser) => {
    setBusy(user.id, 'unlock');
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      await unlockUserAccount(user.id);
      setSuccessMessage(`Brute-force lock cleared for ${user.email}.`);
      await loadUsers(true);
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to unlock user.');
    } finally {
      setBusy(user.id, null);
    }
  };

  // Re-issue Invite / Activation Link Handler
  const handleReissueInvite = async (user: AdminUser) => {
    setBusy(user.id, 'reissue');
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const res = await reissueUserInvite(user.id);
      const origin = (typeof window !== 'undefined' && window.location?.origin)
        ? window.location.origin
        : 'https://aildata-web.pages.dev';
      const fullLink = `${origin}/#invite=${res.inviteToken}`;
      setGeneratedInviteLink(fullLink);
      setSuccessMessage(`Fresh activation link generated for ${user.email}. Valid for 7 days.`);
      await loadUsers(true);
    } catch (err: any) {
      if (err instanceof StepUpRequiredError) {
        openStepUpModal(`Reset activation link & revoke credentials for ${user.email}`, () => handleReissueInvite(user));
      } else {
        setErrorMessage(err.message || 'Failed to generate link.');
      }
    } finally {
      setBusy(user.id, null);
    }
  };

  // Direct Password Reset Handler
  const handleDirectPasswordReset = async () => {
    if (!resetModalUser) return;
    if (!newPassword || newPassword.length < 8) {
      Alert.alert('Validation Error', 'Password must be at least 8 characters long.');
      return;
    }

    setResetLoading(true);
    try {
      await resetUserPasswordDirect(resetModalUser.id, newPassword);
      setSuccessMessage(`Password updated successfully for ${resetModalUser.email}.`);
      setResetModalUser(null);
      setNewPassword('');
      await loadUsers(true);
    } catch (err: any) {
      if (err instanceof StepUpRequiredError) {
        openStepUpModal(`Reset password for ${resetModalUser.email}`, handleDirectPasswordReset);
      } else {
        Alert.alert('Error', err.message || 'Failed to reset password.');
      }
    } finally {
      setResetLoading(false);
    }
  };

  // Delete User Handler
  const handleDeleteUser = async (user: AdminUser) => {
    const isCurrentAdmin = (currentUser?.email || '').toLowerCase() === user.email.toLowerCase();
    if (isCurrentAdmin) {
      Alert.alert('Action Forbidden', 'You cannot delete your own administrator account.');
      return;
    }

    const activeMatchesNote =
      Number(user.active_penpal_matches || 0) > 0
        ? `\n\nThis will also automatically end ${user.active_penpal_matches} matched penpal(s).`
        : '';
    const message = `Are you sure you want to permanently delete user "${user.email}"? This action cannot be undone.${activeMatchesNote}`;
    if (Platform.OS === 'web') {
      const confirmed = window.confirm(message);
      if (!confirmed) return;
    }

    const executeDelete = async () => {
      setBusy(user.id, 'delete');
      setErrorMessage(null);
      setSuccessMessage(null);
      try {
        const res = await deleteUserAccount(user.id);
        const endedNote = res.autoEndedMatches
          ? ` (${res.autoEndedMatches} matched penpal(s) automatically ended.)`
          : '';
        setSuccessMessage(`User ${user.email} was permanently deleted.${endedNote}`);
        await loadUsers(true);
      } catch (err: any) {
        if (err instanceof StepUpRequiredError) {
          openStepUpModal(`Permanently delete user ${user.email}`, executeDelete);
        } else {
          setErrorMessage(err.message || 'Failed to delete user.');
        }
      } finally {
        setBusy(user.id, null);
      }
    };
    await executeDelete();
  };

  // Maintenance Handlers
  const handleRunPurge = async () => {
    setPurgeLoading(true);
    setPurgeResult(null);
    try {
      const res = await runRetentionPurge();
      const r = res.result || {};
      const monthsNote =
        Array.isArray(r.monthlyRollupsUpdated) && r.monthlyRollupsUpdated.length > 0
          ? ` Monthly rollups refreshed: ${r.monthlyRollupsUpdated.join(', ')}.`
          : '';
      setPurgeResult(
        `3-year sweep complete (cutoff ${r.cutoffDate || '3y ago'}): ${r.purgedDetentionsCount ?? 0} stay(s), ${r.purgedDetaineesCount ?? 0} profile(s), ${r.purgedCorrespondenceCount ?? 0} penpal link(s), ${r.purgedCorrespondenceNotesCount ?? 0} note(s), and ${r.purgedDynamicRecordsCount ?? 0} staging row(s) purged.${monthsNote}`
      );
      loadEntityCounts(true);
      loadRollupStatus();
      if (onDataChanged) onDataChanged();
    } catch (err: any) {
      Alert.alert('Purge Error', err.message || 'Purge failed.');
    } finally {
      setPurgeLoading(false);
    }
  };

  const handlePurgeAllStaging = async () => {
    const msg = 'Are you sure you want to purge ALL raw staging records across all spreadsheets?\n\n• Clears dynamic_records staging data and removes all spreadsheets from the active import list.\n• ALL normalized detainee profiles, charges, detentions, and rollups remain 100% intact as permanent records.';
    if (Platform.OS === 'web') {
      if (!window.confirm(msg)) return;
    }
    const runStagingPurge = async () => {
      setActiveMaintenanceAction('staging');
      try {
        await clearDatabase('staging');
        Alert.alert('Staging Purged', 'All raw spreadsheet staging records have been cleared. Relational records remain safely orphaned and fully intact.');
        loadCategories(true);
        if (onDataChanged) onDataChanged();
      } catch (err: any) {
        if (err instanceof StepUpRequiredError) {
          openStepUpModal('Purge all raw staging records', runStagingPurge);
        } else {
          Alert.alert('Purge Failed', err.message || 'Failed to purge staging records.');
        }
      } finally {
        setActiveMaintenanceAction(null);
      }
    };
    await runStagingPurge();
  };

  const handleClearNormalized = async () => {
    const msg = 'CRITICAL WARNING: This will permanently delete ALL normalized detainee profiles, charges, detentions, legal proceedings, and correspondence.\n\n• Raw staging imports in dynamic_records and archived anonymous rollups will remain intact.\n• Are you sure?';
    if (Platform.OS === 'web') {
      if (!window.confirm(msg)) return;
      if (!window.confirm('Please confirm a second time: This cannot be undone.')) return;
    }
    const runRelationalClear = async () => {
      setActiveMaintenanceAction('relational');
      try {
        await clearDatabase('relational');
        Alert.alert('Normalized Database Cleared', 'All normalized detainee profiles and relational entities have been wiped. Staging imports and archived anonymous rollups remain preserved.');
        loadCategories(true);
        loadEntityCounts(true);
        loadRollupStatus();
        if (onDataChanged) onDataChanged();
      } catch (err: any) {
        if (err instanceof StepUpRequiredError) {
          openStepUpModal('Clear all normalized relational records', runRelationalClear);
        } else {
          Alert.alert('Clear Failed', err.message || 'Failed to clear normalized records.');
        }
      } finally {
        setActiveMaintenanceAction(null);
      }
    };
    await runRelationalClear();
  };

  const handleFullReset = async () => {
    const clearRollupsToo = includeRollupsOnFullReset;
    const rollupNote = clearRollupsToo
      ? '• Archived anonymous daily & monthly rollups WILL ALSO BE DELETED.'
      : '• Archived anonymous daily & monthly rollups will remain preserved.';
    const msg = `CRITICAL WARNING: This will permanently delete ALL detainee profiles, charges, detentions, correspondence, AND dynamic staging records.\n\n${rollupNote}\n\nAre you completely sure?`;
    if (Platform.OS === 'web') {
      if (!window.confirm(msg)) return;
      if (!window.confirm('FINAL CONFIRMATION: Type OK or press Enter to completely erase all data records. Admin users and audit logs will be kept.')) return;
    }
    const runFullReset = async () => {
      setActiveMaintenanceAction('all');
      try {
        await clearDatabase('all', { includeRollups: clearRollupsToo });
        Alert.alert(
          'Database Reset',
          clearRollupsToo
            ? 'All staging records, relational entities, and archived rollups have been wiped.'
            : 'All dynamic staging records and relational entities have been wiped. Archived anonymous rollups remain preserved.'
        );
        setIncludeRollupsOnFullReset(false);
        loadCategories(true);
        loadEntityCounts(true);
        loadRollupStatus();
        if (onDataChanged) onDataChanged();
        await loadUsers(true);
      } catch (err: any) {
        if (err instanceof StepUpRequiredError) {
          openStepUpModal('Full database reset (staging + relational)', runFullReset);
        } else {
          Alert.alert('Reset Failed', err.message || 'Database reset failed.');
        }
      } finally {
        setActiveMaintenanceAction(null);
      }
    };
    await runFullReset();
  };

  const formatRoleLabel = (role: string) => {
    if (role === 'penpal_coordinator') return 'COORDINATOR';
    return role.toUpperCase();
  };

  const getRoleBadgeStyle = (role: string) => {
    switch (role.toLowerCase()) {
      case 'admin':
        return { bg: theme.dangerBg, border: theme.dangerBorder, text: theme.dangerText };
      case 'analyst':
        return { bg: theme.accentTint, border: theme.accentBorder, text: theme.primaryText };
      case 'penpal_coordinator':
        return { bg: theme.purpleBg, border: theme.purpleBorder, text: theme.purpleText };
      case 'penpal':
        return { bg: theme.isDark ? '#0d2c2e' : '#f0fdfa', border: theme.isDark ? '#0f766e' : '#99f6e4', text: theme.isDark ? '#5eead4' : '#0f766e' };
      default:
        return { bg: theme.successBg, border: theme.successBorder, text: theme.successText };
    }
  };

  const auditTotalPages = Math.max(1, Math.ceil(auditTotalCount / auditPageSize));
  const auditStartCount = auditTotalCount === 0 ? 0 : (auditCurrentPage - 1) * auditPageSize + 1;
  const auditEndCount = Math.min(auditCurrentPage * auditPageSize, auditTotalCount);

  return (
    <ScrollView contentContainerStyle={styles.container}>
      {/* Header Banner */}
      <View style={styles.headerRow}>
        <View>
          <View style={styles.titleBadgeRow}>
            <Text style={styles.title}>🛡️ Admin Control Center</Text>
            <View style={styles.adminBadge}>
              <Text style={styles.adminBadgeText}>SUPERUSER ACCESS</Text>
            </View>
          </View>
          <Text style={styles.subtitle}>
            User management, role-based access control, account security, and data governance.
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.refreshButton, refreshing && styles.disabledButton]}
          onPress={handleRefresh}
          disabled={refreshing}
        >
          <Text style={styles.refreshButtonText}>{refreshing ? 'Refreshing...' : '🔄 Refresh'}</Text>
        </TouchableOpacity>
      </View>

      {/* Alert Notices */}
      {errorMessage && (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>⚠️ {errorMessage}</Text>
          <TouchableOpacity onPress={() => setErrorMessage(null)}>
            <Text style={styles.closeAlertText}>✕</Text>
          </TouchableOpacity>
        </View>
      )}

      {successMessage && (
        <View style={styles.successBox}>
          <Text style={styles.successText}>✓ {successMessage}</Text>
          <TouchableOpacity onPress={() => setSuccessMessage(null)}>
            <Text style={styles.closeAlertText}>✕</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Generated Invite Link Card (Highlighted) */}
      {generatedInviteLink && (
        <View style={styles.inviteHighlightCard}>
          <View style={styles.inviteHighlightHeader}>
            <Text style={styles.inviteHighlightTitle}>🔗 Activation / Reset Link Ready</Text>
            <Text style={styles.inviteHighlightSubtitle}>
              Share this link securely with the user. It allows them to set their own password and expires in 7 days.
            </Text>
          </View>
          <View style={styles.inviteLinkRow}>
            <TextInput
              style={styles.inviteLinkInput}
              value={generatedInviteLink}
              editable={false}
              selectTextOnFocus
            />
            <TouchableOpacity
              style={[styles.copyButton, copiedLink && styles.copiedButton]}
              onPress={() => copyToClipboard(generatedInviteLink)}
            >
              <Text style={styles.copyButtonText}>{copiedLink ? '✓ Copied!' : '📋 Copy Link'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Overview Metrics Cards */}
      <View style={styles.metricsGrid}>
        <View style={styles.metricCard}>
          <Text style={styles.metricLabel}>Total Users</Text>
          <Text style={styles.metricValue}>{metrics.total}</Text>
          <Text style={styles.metricSub}>Registered Accounts</Text>
        </View>
        <View style={[styles.metricCard, { borderLeftColor: '#ef4444' }]}>
          <Text style={styles.metricLabel}>Admins</Text>
          <Text style={[styles.metricValue, { color: theme.dangerText }]}>{metrics.admins}</Text>
          <Text style={styles.metricSub}>Full Security Control</Text>
        </View>
        <View style={[styles.metricCard, { borderLeftColor: theme.isDark ? theme.headerBorder : '#236b85' }]}>
          <Text style={styles.metricLabel}>Analysts</Text>
          <Text style={[styles.metricValue, { color: theme.primaryText }]}>{metrics.analysts}</Text>
          <Text style={styles.metricSub}>Data Ingestion & Edit</Text>
        </View>
        <View style={[styles.metricCard, { borderLeftColor: '#7c3aed' }]}>
          <Text style={styles.metricLabel}>Coordinators</Text>
          <Text style={[styles.metricValue, { color: theme.purpleText }]}>{metrics.coordinators}</Text>
          <Text style={styles.metricSub}>Penpal Coordination</Text>
        </View>
        <View style={[styles.metricCard, { borderLeftColor: '#22c55e' }]}>
          <Text style={styles.metricLabel}>Viewers</Text>
          <Text style={[styles.metricValue, { color: theme.successText }]}>{metrics.viewers}</Text>
          <Text style={styles.metricSub}>Read-Only Access</Text>
        </View>
        <View style={[styles.metricCard, { borderLeftColor: '#14b8a6' }]}>
          <Text style={styles.metricLabel}>Penpals</Text>
          <Text style={[styles.metricValue, { color: theme.isDark ? '#5eead4' : '#0f766e' }]}>{metrics.penpals}</Text>
          <Text style={styles.metricSub}>Volunteer Matches</Text>
        </View>
        <View style={[styles.metricCard, { borderLeftColor: '#f59e0b' }]}>
          <Text style={styles.metricLabel}>Pending Invites</Text>
          <Text style={[styles.metricValue, { color: theme.warningText }]}>{metrics.pending}</Text>
          <Text style={styles.metricSub}>Awaiting Activation</Text>
        </View>
        <View style={[styles.metricCard, { borderLeftColor: '#6b7280' }]}>
          <Text style={styles.metricLabel}>Locked / Inactive</Text>
          <Text style={[styles.metricValue, { color: theme.textSecondary }]}>{metrics.lockedOrSuspended}</Text>
          <Text style={styles.metricSub}>Suspended or Rate-Limited</Text>
        </View>
      </View>

      {/* Section 1: Invite / Provision New User */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={{ flex: 1, minWidth: 220 }}>
            <Text style={styles.cardTitle}>➕ Provision & Invite Users</Text>
            <Text style={styles.cardSubtitle}>
              Invite team members via a 7-day activation link (they can set a password or sign in with Google if enabled), or provision directly.
            </Text>
          </View>
          <TouchableOpacity
            style={styles.secondaryButton}
            onPress={() => setShowDirectModal(true)}
          >
            <Text style={styles.secondaryButtonText}>⚡ Direct Password Setup</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.provisionForm}>
          <View style={styles.formRow}>
            <View style={{ flex: 2, minWidth: 200, maxWidth: '100%' }}>
              <Text style={styles.inputLabel}>Team Member Email</Text>
              <TextInput
                style={styles.textInput}
                placeholder="colleague@organization.org"
                placeholderTextColor={theme.placeholder}
                value={inviteEmail}
                onChangeText={setInviteEmail}
                keyboardType="email-address"
                autoCapitalize="none"
              />
            </View>

            <View style={{ flex: 1.5, minWidth: 160, maxWidth: '100%' }}>
              <Text style={styles.inputLabel}>Display Name (Optional)</Text>
              <TextInput
                style={styles.textInput}
                placeholder="e.g., Jane Doe"
                placeholderTextColor={theme.placeholder}
                value={inviteName}
                onChangeText={setInviteName}
              />
            </View>

            <View style={{ flex: 2, minWidth: 240, maxWidth: '100%' }}>
              <Text style={styles.inputLabel}>Assigned Role</Text>
              <View style={styles.rolePickerRow}>
                {(['penpal', 'viewer', 'penpal_coordinator', 'analyst', 'admin'] as const).map(r => (
                  <TouchableOpacity
                    key={r}
                    style={[styles.rolePill, inviteRole === r && styles.rolePillActive]}
                    onPress={() => setInviteRole(r)}
                  >
                    <Text style={[styles.rolePillText, inviteRole === r && styles.rolePillTextActive]}>
                      {formatRoleLabel(r)}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              {inviteRole === 'penpal_coordinator' && (
                <Text style={{ fontSize: 11, color: theme.warningText, marginTop: 4 }}>
                  Note: Coordinators only see detainees matched to penpals in their assigned group(s). After inviting, add them to a group in Penpal Coord → Groups.
                </Text>
              )}
            </View>

            <View style={{ flex: 1, minWidth: 180, maxWidth: '100%', justifyContent: 'flex-end' }}>
              <TouchableOpacity
                style={[styles.primaryButton, inviteLoading && styles.disabledButton]}
                onPress={handleInviteUser}
                disabled={inviteLoading}
              >
                {inviteLoading ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <Text style={styles.primaryButtonText}>Generate Invite Link</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </View>

      {/* Section 2: User Directory & Security Management */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={{ flex: 1, minWidth: 220 }}>
            <Text style={styles.cardTitle}>👥 Team Directory & Access Control</Text>
            <Text style={styles.cardSubtitle}>
              Manage permissions, display names, active device sessions, account locks, and credentials.
            </Text>
          </View>
          <View style={styles.directoryModeWrap}>
            <View style={styles.directoryModeTabs}>
              <TouchableOpacity
                style={[styles.directoryModeTab, directoryViewMode === 'users' && styles.directoryModeTabActive]}
                onPress={() => setDirectoryViewMode('users')}
              >
                <Text style={[styles.directoryModeTabText, directoryViewMode === 'users' && styles.directoryModeTabTextActive]}>
                  👥 Users ({users.length})
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.directoryModeTab, directoryViewMode === 'sessions' && styles.directoryModeTabActive]}
                onPress={() => {
                  setDirectoryViewMode('sessions');
                  loadSessions(sessionsLoaded);
                }}
              >
                <Text style={[styles.directoryModeTabText, directoryViewMode === 'sessions' && styles.directoryModeTabTextActive]}>
                  🖥️ Active Sessions ({totalActiveSessionsCount})
                </Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.countBadge}>
              {directoryViewMode === 'users'
                ? filteredUsers.length === 0
                  ? `Showing 0 of ${users.length} users`
                  : `Showing ${userRangeStart}–${userRangeEnd} of ${filteredUsers.length}${filteredUsers.length !== users.length ? ` (${users.length} total)` : ' users'}`
                : filteredSessions.length === 0
                ? `Showing 0 of ${adminSessions.length} sessions`
                : `Showing ${sessionRangeStart}–${sessionRangeEnd} of ${filteredSessions.length} session${filteredSessions.length === 1 ? '' : 's'}`}
            </Text>
          </View>
        </View>

        {directoryViewMode === 'users' ? (
          <>
            {/* Search & Filter Toolbar */}
        <View style={styles.toolbar}>
          <View style={styles.searchContainer}>
            <TextInput
              style={styles.searchInput}
              placeholder="🔍 Search users by name or email..."
              placeholderTextColor={theme.placeholder}
              value={searchQuery}
              onChangeText={setSearchQuery}
              autoCapitalize="none"
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity onPress={() => setSearchQuery('')} style={styles.clearSearchButton}>
                <Text style={styles.clearSearchText}>✕</Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Role Filter Pills */}
          <View style={styles.filterGroup}>
            <Text style={styles.filterLabel}>Role:</Text>
            {(['ALL', 'admin', 'analyst', 'penpal_coordinator', 'viewer', 'penpal'] as const).map(f => (
              <TouchableOpacity
                key={f}
                style={[styles.filterPill, roleFilter === f && styles.filterPillActive]}
                onPress={() => setRoleFilter(f)}
              >
                <Text style={[styles.filterPillText, roleFilter === f && styles.filterPillTextActive]}>
                  {f === 'ALL' ? 'ALL' : formatRoleLabel(f)}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* Status Filter Pills */}
          <View style={styles.filterGroup}>
            <Text style={styles.filterLabel}>Status:</Text>
            {(['ALL', 'active', 'pending', 'suspended', 'locked'] as const).map(s => (
              <TouchableOpacity
                key={s}
                style={[styles.filterPill, statusFilter === s && styles.filterPillActive]}
                onPress={() => setStatusFilter(s)}
              >
                <Text style={[styles.filterPillText, statusFilter === s && styles.filterPillTextActive]}>
                  {s.toUpperCase()}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* User Table / Directory */}
        {loadingUsers ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={theme.primaryText} />
            <Text style={styles.loadingText}>Loading team accounts...</Text>
          </View>
        ) : filteredUsers.length === 0 ? (
          <View style={styles.emptyContainer}>
            <Text style={styles.emptyTitle}>No matching accounts found</Text>
            <Text style={styles.emptySubtitle}>Adjust your search query or active filters to view users.</Text>
          </View>
        ) : (
          <View style={styles.tableContainer}>
            {paginatedUsers.map(user => {
              const isSelf = (currentUser?.email || '').toLowerCase() === user.email.toLowerCase();
              const roleStyle = getRoleBadgeStyle(user.role);
              const isLocked = Boolean(user.is_locked);
              const isPending = Boolean(user.is_pending_invite);
              const isSuspended = user.status === 'suspended';
              const busyAction = busyUsers[user.id];

              return (
                <View key={user.id} style={[styles.userRow, isSuspended && styles.userRowSuspended]}>
                  {/* Left Column: User Identity & Badges */}
                  <View style={styles.userInfoCol}>
                    <View style={styles.userEmailRow}>
                      <Text style={[styles.userEmail, isSuspended && styles.textMuted]}>
                        {user.name && user.name !== user.email ? `${user.name} (${user.email})` : user.email}
                      </Text>
                      {isSelf && (
                        <View style={styles.selfBadge}>
                          <Text style={styles.selfBadgeText}>YOU</Text>
                        </View>
                      )}
                    </View>

                    <View style={styles.badgeRow}>
                      {/* Role Badge */}
                      <View style={[styles.badgePill, { backgroundColor: roleStyle.bg, borderColor: roleStyle.border }]}>
                        <Text style={[styles.badgePillText, { color: roleStyle.text }]}>
                          {formatRoleLabel(user.role)}
                        </Text>
                      </View>

                      {Number(user.active_penpal_matches || 0) > 0 && (
                        <View style={[styles.badgePill, { backgroundColor: theme.isDark ? '#0d2c2e' : '#f0fdfa', borderColor: theme.isDark ? '#0f766e' : '#99f6e4' }]}>
                          <Text style={[styles.badgePillText, { color: theme.isDark ? '#5eead4' : '#0f766e' }]}>
                            ✉️ {user.active_penpal_matches} MATCHED
                          </Text>
                        </View>
                      )}

                      {/* Status Badges */}
                      {isPending ? (
                        <View style={[styles.badgePill, styles.badgePending]}>
                          <Text style={styles.badgePendingText}>⏳ PENDING ACTIVATION</Text>
                        </View>
                      ) : isSuspended ? (
                        <View style={[styles.badgePill, styles.badgeSuspended]}>
                          <Text style={styles.badgeSuspendedText}>⛔ SUSPENDED</Text>
                        </View>
                      ) : (
                        <View style={[styles.badgePill, styles.badgeActive]}>
                          <Text style={styles.badgeActiveText}>✓ ACTIVE</Text>
                        </View>
                      )}

                      {/* Locked Badge */}
                      {isLocked && (
                        <View style={[styles.badgePill, styles.badgeLocked]}>
                          <Text style={styles.badgeLockedText}>🔒 LOCKED ({user.failed_attempts} FAILED)</Text>
                        </View>
                      )}

                      {/* Security Method Badges (Better Auth) */}
                      {Boolean(user.two_factor_enabled) && (
                        <View style={[styles.badgePill, styles.badgeSecurity]}>
                          <Text style={styles.badgeSecurityText}>🛡️ 2FA</Text>
                        </View>
                      )}
                      {Number(user.passkey_count || 0) > 0 && (
                        <View style={[styles.badgePill, styles.badgeSecurity]}>
                          <Text style={styles.badgeSecurityText}>
                            🔑 PASSKEY{Number(user.passkey_count) > 1 ? ` (${user.passkey_count})` : ''}
                          </Text>
                        </View>
                      )}
                      {Boolean(user.has_google) && (
                        <View style={[styles.badgePill, styles.badgeGoogle]}>
                          <Text style={styles.badgeGoogleText}>🌐 GOOGLE</Text>
                        </View>
                      )}

                      {/* Penpal Group Badges (for penpal & penpal_coordinator accounts) */}
                      {(userGroupsMap.get(user.id) || []).map(g => (
                        <PenpalGroupBadge key={g.id} name={g.name} color={g.color} />
                      ))}
                      {user.role === 'penpal_coordinator' && !isSuspended && (userGroupsMap.get(user.id) || []).length === 0 && (
                        <View style={[styles.badgePill, styles.badgePending]}>
                          <Text style={styles.badgePendingText}>⚠ NO GROUP</Text>
                        </View>
                      )}
                    </View>

                    {/* Metadata Subtitle */}
                    <Text style={styles.userMeta}>
                      Created: {formatCSTDate(user.created_at)} • Last Login: {user.last_login ? formatCSTDateTime(user.last_login) : 'Never'}
                      {typeof user.active_sessions === 'number' ? ` • Active Sessions: ${user.active_sessions}` : ''}
                    </Text>
                  </View>

                  {/* Middle Column: Role Selector */}
                  <View style={styles.roleCol}>
                    <Text style={styles.colLabel}>Change Role:</Text>
                    <View style={styles.miniRoleRow}>
                      {(['penpal', 'viewer', 'penpal_coordinator', 'analyst', 'admin'] as const).map(r => (
                        <TouchableOpacity
                          key={r}
                          disabled={busyAction !== undefined || (isSelf && user.role === 'admin' && r !== 'admin')}
                          style={[
                            styles.miniRolePill,
                            user.role === r && styles.miniRolePillActive,
                            (isSelf && user.role === 'admin' && r !== 'admin') && styles.disabledButton
                          ]}
                          onPress={() => handleChangeRole(user, r)}
                        >
                          <Text style={[styles.miniRoleText, user.role === r && styles.miniRoleTextActive]}>
                            {formatRoleLabel(r)}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </View>

                  {/* Right Column: Security Action Buttons */}
                  <View style={styles.actionCol}>
                    {busyAction ? (
                      <View style={styles.busyContainer}>
                        <ActivityIndicator size="small" color={theme.primaryText} />
                        <Text style={styles.busyText}>{busyAction}...</Text>
                      </View>
                    ) : (
                      <View style={styles.actionButtonsRow}>
                        {/* Unlock Button if locked */}
                        {isLocked && (
                          <TouchableOpacity
                            style={styles.unlockButton}
                            onPress={() => handleUnlockUser(user)}
                          >
                            <Text style={styles.unlockButtonText}>🔓 Unlock</Text>
                          </TouchableOpacity>
                        )}

                        {/* Status Toggle (Suspend / Reactivate) */}
                        {!isSelf && (
                          <TouchableOpacity
                            style={[styles.actionBtn, isSuspended ? styles.activateBtn : styles.suspendBtn]}
                            onPress={() => handleToggleStatus(user)}
                          >
                            <Text style={[styles.actionBtnText, isSuspended ? styles.activateBtnText : styles.suspendBtnText]}>
                              {isSuspended ? 'Reactivate' : 'Suspend'}
                            </Text>
                          </TouchableOpacity>
                        )}

                        {/* View Active Sessions Shortcut */}
                        <TouchableOpacity
                          style={[
                            styles.actionBtn,
                            Number(user.active_sessions || 0) > 0 && styles.sessionsActionBtn,
                          ]}
                          onPress={() => openUserSessions(user)}
                        >
                          <Text
                            style={[
                              styles.actionBtnText,
                              Number(user.active_sessions || 0) > 0 && styles.sessionsActionBtnText,
                            ]}
                          >
                            🖥️ Sessions ({user.active_sessions || 0})
                          </Text>
                        </TouchableOpacity>

                        {/* Edit Display Name Modal Trigger */}
                        <TouchableOpacity
                          style={styles.actionBtn}
                          onPress={() => {
                            setEditNameModalUser(user);
                            setEditDisplayNameDraft(user.name && user.name !== user.email ? user.name : '');
                          }}
                        >
                          <Text style={styles.actionBtnText}>✏️ Edit Name</Text>
                        </TouchableOpacity>

                        {/* Re-issue Link / Reset */}
                        <TouchableOpacity
                          style={styles.actionBtn}
                          onPress={() => handleReissueInvite(user)}
                        >
                          <Text style={styles.actionBtnText}>🔗 Reset Link</Text>
                        </TouchableOpacity>

                        {/* Direct Password Modal Trigger */}
                        <TouchableOpacity
                          style={styles.actionBtn}
                          onPress={() => {
                            setResetModalUser(user);
                            setNewPassword('');
                          }}
                        >
                          <Text style={styles.actionBtnText}>🔑 Set PW</Text>
                        </TouchableOpacity>

                        {/* Delete User */}
                        {!isSelf && (
                          <TouchableOpacity
                            style={styles.deleteBtn}
                            onPress={() => handleDeleteUser(user)}
                          >
                            <Text style={styles.deleteBtnText}>🗑️</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    )}
                  </View>
                </View>
              );
            })}
          </View>
        )}

        {/* Team Directory Pagination Bar */}
        {filteredUsers.length > 0 && (
          <View style={styles.auditPaginationBar}>
            <View style={styles.auditPageSizeGroup}>
              <Text style={styles.auditPageSizeLabel}>Per page:</Text>
              {[10, 25, 50].map(size => (
                <TouchableOpacity
                  key={size}
                  style={[styles.auditPageSizePill, userPageSize === size && styles.auditPageSizePillActive]}
                  onPress={() => {
                    setUserPageSize(size);
                    setUserCurrentPage(1);
                  }}
                >
                  <Text style={[styles.auditPageSizeText, userPageSize === size && styles.auditPageSizeTextActive]}>
                    {size}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <View style={styles.auditPaginationButtons}>
              <TouchableOpacity
                style={[styles.pageButton, safeUserPage <= 1 && styles.disabledButton]}
                disabled={safeUserPage <= 1}
                onPress={() => setUserCurrentPage(1)}
              >
                <Text style={styles.pageButtonText}>« First</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.pageButton, safeUserPage <= 1 && styles.disabledButton]}
                disabled={safeUserPage <= 1}
                onPress={() => setUserCurrentPage(p => Math.max(1, p - 1))}
              >
                <Text style={styles.pageButtonText}>‹ Prev</Text>
              </TouchableOpacity>

              <Text style={styles.pageIndicator}>
                Page {safeUserPage} of {userTotalPages}
              </Text>

              <TouchableOpacity
                style={[styles.pageButton, safeUserPage >= userTotalPages && styles.disabledButton]}
                disabled={safeUserPage >= userTotalPages}
                onPress={() => setUserCurrentPage(p => Math.min(userTotalPages, p + 1))}
              >
                <Text style={styles.pageButtonText}>Next ›</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.pageButton, safeUserPage >= userTotalPages && styles.disabledButton]}
                disabled={safeUserPage >= userTotalPages}
                onPress={() => setUserCurrentPage(userTotalPages)}
              >
                <Text style={styles.pageButtonText}>Last »</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
          </>
        ) : (
          <>
            {/* Active Sessions View Toolbar */}
            {sessionUserFilter && (
              <View style={styles.sessionFilterBanner}>
                <Text style={styles.sessionFilterBannerText}>
                  Showing active sessions for{' '}
                  <Text style={{ fontWeight: '700' }}>
                    {sessionUserFilter.name !== sessionUserFilter.email
                      ? `${sessionUserFilter.name} (${sessionUserFilter.email})`
                      : sessionUserFilter.email}
                  </Text>
                </Text>
                <TouchableOpacity
                  style={styles.clearSessionFilterBtn}
                  onPress={() => {
                    setSessionUserFilter(null);
                    setSelectedSessionIds([]);
                  }}
                >
                  <Text style={styles.clearSessionFilterText}>✕ Show All Users</Text>
                </TouchableOpacity>
              </View>
            )}

            <View style={styles.toolbar}>
              <View style={styles.searchContainer}>
                <TextInput
                  style={styles.searchInput}
                  placeholder="🔍 Search sessions by user, email, IP, or browser..."
                  placeholderTextColor={theme.placeholder}
                  value={sessionSearchQuery}
                  onChangeText={setSessionSearchQuery}
                  autoCapitalize="none"
                />
                {sessionSearchQuery.length > 0 && (
                  <TouchableOpacity onPress={() => setSessionSearchQuery('')} style={styles.clearSearchButton}>
                    <Text style={styles.clearSearchText}>✕</Text>
                  </TouchableOpacity>
                )}
              </View>

              <View style={styles.sessionBulkActions}>
                <TouchableOpacity
                  style={styles.actionBtn}
                  disabled={paginatedSessions.length === 0 || terminatingSessions}
                  onPress={() => {
                    const pageIds = paginatedSessions.map(s => s.id);
                    if (allPageSessionsSelected) {
                      const pageSet = new Set(pageIds);
                      setSelectedSessionIds(prev => prev.filter(id => !pageSet.has(id)));
                    } else {
                      setSelectedSessionIds(prev => Array.from(new Set([...prev, ...pageIds])));
                    }
                  }}
                >
                  <Text style={styles.actionBtnText}>
                    {allPageSessionsSelected ? '☐ Deselect Page' : '☑ Select Page'}
                  </Text>
                </TouchableOpacity>

                {selectedSessionIds.length > 0 && (
                  <TouchableOpacity
                    style={styles.actionBtn}
                    disabled={terminatingSessions}
                    onPress={() => setSelectedSessionIds([])}
                  >
                    <Text style={styles.actionBtnText}>Clear ({selectedSessionIds.length})</Text>
                  </TouchableOpacity>
                )}

                <TouchableOpacity
                  style={[
                    styles.terminateBulkBtn,
                    (selectedSessionIds.length === 0 || terminatingSessions) && styles.disabledButton,
                  ]}
                  disabled={selectedSessionIds.length === 0 || terminatingSessions}
                  onPress={() => handleConfirmTerminateSessions(selectedSessionIds)}
                >
                  {terminatingSessions ? (
                    <ActivityIndicator color="#ffffff" size="small" />
                  ) : (
                    <Text style={styles.terminateBulkBtnText}>
                      🛑 Terminate Selected ({selectedSessionIds.length})
                    </Text>
                  )}
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.actionBtn}
                  disabled={loadingSessions}
                  onPress={() => loadSessions(false)}
                >
                  <Text style={styles.actionBtnText}>↻ Refresh</Text>
                </TouchableOpacity>
              </View>
            </View>

            {loadingSessions ? (
              <View style={styles.loadingContainer}>
                <ActivityIndicator size="large" color={theme.primaryText} />
                <Text style={styles.loadingText}>Loading active sessions...</Text>
              </View>
            ) : filteredSessions.length === 0 ? (
              <View style={styles.emptyContainer}>
                <Text style={styles.emptyTitle}>No active sessions found</Text>
                <Text style={styles.emptySubtitle}>
                  {sessionUserFilter
                    ? `${sessionUserFilter.email} does not currently have any active sessions.`
                    : 'No non-expired sessions match your search.'}
                </Text>
              </View>
            ) : (
              <View style={styles.tableContainer}>
                {paginatedSessions.map(sess => {
                  const isSelected = selectedSessionIds.includes(sess.id);
                  const roleStyle = getRoleBadgeStyle(sess.userRole);
                  return (
                    <View
                      key={sess.id}
                      style={[
                        styles.sessionRow,
                        isSelected && styles.sessionRowSelected,
                      ]}
                    >
                      <TouchableOpacity
                        style={styles.sessionSelectHit}
                        onPress={() => toggleSelectSession(sess.id)}
                        disabled={terminatingSessions}
                        accessibilityLabel={`Select session for ${sess.userEmail}`}
                      >
                        <View style={[styles.sessionCheckbox, isSelected && styles.sessionCheckboxChecked]}>
                          {isSelected && <Text style={styles.sessionCheckboxTick}>✓</Text>}
                        </View>
                      </TouchableOpacity>

                      <View style={{ flex: 1, minWidth: 220 }}>
                        <View style={styles.userEmailRow}>
                          <Text style={styles.userEmail}>
                            {sess.userName && sess.userName !== sess.userEmail
                              ? `${sess.userName} (${sess.userEmail})`
                              : sess.userEmail}
                          </Text>
                          <View style={[styles.badgePill, { backgroundColor: roleStyle.bg, borderColor: roleStyle.border }]}>
                            <Text style={[styles.badgePillText, { color: roleStyle.text }]}>
                              {formatRoleLabel(sess.userRole)}
                            </Text>
                          </View>
                          {sess.isCurrentSession && (
                            <View style={styles.selfBadge}>
                              <Text style={styles.selfBadgeText}>THIS SESSION</Text>
                            </View>
                          )}
                        </View>

                        <Text style={styles.sessionDeviceText}>
                          🖥️ {formatUserAgentSummary(sess.userAgent)}
                          {sess.ipAddress ? ` • IP: ${sess.ipAddress}` : ''}
                        </Text>

                        {sess.userAgent ? (
                          <Text style={styles.sessionUaSub} numberOfLines={1}>
                            {sess.userAgent}
                          </Text>
                        ) : null}

                        <Text style={styles.userMeta}>
                          Started: {sess.createdAt ? formatCSTDateTime(sess.createdAt) : 'Unknown'} • Last Active:{' '}
                          {sess.updatedAt ? formatCSTDateTime(sess.updatedAt) : 'Unknown'} • Expires:{' '}
                          {sess.expiresAt ? formatCSTDateTime(sess.expiresAt) : 'Unknown'}
                        </Text>
                      </View>

                      <TouchableOpacity
                        style={[styles.terminateSingleBtn, terminatingSessions && styles.disabledButton]}
                        disabled={terminatingSessions}
                        onPress={() => handleConfirmTerminateSessions([sess.id])}
                      >
                        <Text style={styles.terminateSingleBtnText}>Terminate</Text>
                      </TouchableOpacity>
                    </View>
                  );
                })}
              </View>
            )}

            {/* Active Sessions Pagination Bar */}
            {filteredSessions.length > 0 && (
              <View style={styles.auditPaginationBar}>
                <View style={styles.auditPageSizeGroup}>
                  <Text style={styles.auditPageSizeLabel}>Per page:</Text>
                  {[10, 25, 50].map(size => (
                    <TouchableOpacity
                      key={size}
                      style={[styles.auditPageSizePill, sessionPageSize === size && styles.auditPageSizePillActive]}
                      onPress={() => {
                        setSessionPageSize(size);
                        setSessionCurrentPage(1);
                      }}
                    >
                      <Text style={[styles.auditPageSizeText, sessionPageSize === size && styles.auditPageSizeTextActive]}>
                        {size}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <View style={styles.auditPaginationButtons}>
                  <TouchableOpacity
                    style={[styles.pageButton, safeSessionPage <= 1 && styles.disabledButton]}
                    disabled={safeSessionPage <= 1}
                    onPress={() => setSessionCurrentPage(1)}
                  >
                    <Text style={styles.pageButtonText}>« First</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.pageButton, safeSessionPage <= 1 && styles.disabledButton]}
                    disabled={safeSessionPage <= 1}
                    onPress={() => setSessionCurrentPage(p => Math.max(1, p - 1))}
                  >
                    <Text style={styles.pageButtonText}>‹ Prev</Text>
                  </TouchableOpacity>

                  <Text style={styles.pageIndicator}>
                    Page {safeSessionPage} of {sessionTotalPages}
                  </Text>

                  <TouchableOpacity
                    style={[styles.pageButton, safeSessionPage >= sessionTotalPages && styles.disabledButton]}
                    disabled={safeSessionPage >= sessionTotalPages}
                    onPress={() => setSessionCurrentPage(p => Math.min(sessionTotalPages, p + 1))}
                  >
                    <Text style={styles.pageButtonText}>Next ›</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.pageButton, safeSessionPage >= sessionTotalPages && styles.disabledButton]}
                    disabled={safeSessionPage >= sessionTotalPages}
                    onPress={() => setSessionCurrentPage(sessionTotalPages)}
                  >
                    <Text style={styles.pageButtonText}>Last »</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </>
        )}
      </View>

      {/* Section 3: Immutable Security & Admin Audit Logs */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={{ flex: 1, minWidth: 220 }}>
            <Text style={styles.cardTitle}>📋 Immutable Security & Admin Audit Logs</Text>
            <Text style={styles.cardSubtitle}>
              Monitor security events, authentication attempts, and administrative actions.
            </Text>
          </View>
          <Text style={styles.countBadge}>
            {auditTotalCount > 0 
              ? `Showing ${auditStartCount}–${auditEndCount} of ${auditTotalCount} events`
              : '0 events'}
          </Text>
        </View>

        {/* Compact 2-Row Audit Filter Bar: Category Pills + Bounded Searchable Action Picker */}
        <View style={styles.toolbar}>
          <View style={styles.auditFilterContainer}>
            {/* Row 1: Category Pills (with live event counts) */}
            <View style={styles.auditFilterHeaderRow}>
              <Text style={styles.filterLabel}>Category:</Text>
              <TouchableOpacity
                style={[
                  styles.filterPill,
                  auditCategoryFilter === 'ALL' && auditActionFilter === 'ALL' && styles.filterPillActive,
                ]}
                onPress={() => {
                  setAuditCategoryFilter('ALL');
                  setAuditActionFilter('ALL');
                }}
              >
                <Text
                  style={[
                    styles.filterPillText,
                    auditCategoryFilter === 'ALL' && auditActionFilter === 'ALL' && styles.filterPillTextActive,
                  ]}
                >
                  All{auditTotalAllEvents > 0 ? ` (${auditTotalAllEvents.toLocaleString()})` : ''}
                </Text>
              </TouchableOpacity>
              {auditActionGroups.map(group => {
                const count = auditCategoryCounts[group.label] ?? 0;
                const isSelected = auditCategoryFilter === group.label && auditActionFilter === 'ALL';
                return (
                  <TouchableOpacity
                    key={group.label}
                    style={[styles.filterPill, isSelected && styles.filterPillActive]}
                    onPress={() => {
                      setAuditCategoryFilter(group.label);
                      setAuditActionFilter('ALL');
                    }}
                  >
                    <Text style={[styles.filterPillText, isSelected && styles.filterPillTextActive]}>
                      {group.label} ({count.toLocaleString()})
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Row 2: Compact Specific-Action Selector + Clear */}
            <View style={styles.auditFilterHeaderRow}>
              <Text style={styles.filterLabel}>Action:</Text>
              <TouchableOpacity
                style={[
                  styles.auditFilterToggle,
                  auditActionFilter !== 'ALL' && {
                    backgroundColor: theme.accentTint,
                    borderColor: theme.accentBorder,
                  },
                ]}
                onPress={() => setAuditActionPickerOpen(prev => !prev)}
              >
                <Text style={styles.auditFilterToggleText}>
                  {auditActionFilter !== 'ALL'
                    ? `${formatAuditActionLabel(auditActionFilter)} (${Number(auditActionCounts[auditActionFilter] || 0).toLocaleString()})`
                    : auditCategoryFilter === 'ALL'
                      ? `All ${auditActionGroups.reduce((s, g) => s + g.actions.length, 0)} Actions`
                      : `All in ${auditCategoryFilter}`}
                  {' '}
                  {auditActionPickerOpen ? '▴' : '▾'}
                </Text>
              </TouchableOpacity>

              {(auditActionFilter !== 'ALL' || auditCategoryFilter !== 'ALL') && (
                <TouchableOpacity
                  style={styles.filterPill}
                  onPress={() => {
                    setAuditCategoryFilter('ALL');
                    setAuditActionFilter('ALL');
                    setAuditActionSearch('');
                    setAuditActionPickerOpen(false);
                  }}
                >
                  <Text style={styles.filterPillText}>Clear Filter ✕</Text>
                </TouchableOpacity>
              )}
            </View>

            {/* Bounded Searchable Action Picker (never bloats screen) */}
            {auditActionPickerOpen && (
              <View
                style={{
                  marginTop: 4,
                  padding: 10,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.border,
                  backgroundColor: theme.surfaceSubtle,
                  gap: 8,
                }}
              >
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <TextInput
                    style={[styles.searchInput, { flex: 1, minWidth: 200, marginBottom: 0 }]}
                    value={auditActionSearch}
                    onChangeText={setAuditActionSearch}
                    placeholder="Search actions (e.g., facility, export, password, login)..."
                    placeholderTextColor={theme.textSubtle}
                  />
                  <TouchableOpacity
                    style={[styles.filterPill, auditOnlyWithEvents && styles.filterPillActive]}
                    onPress={() => setAuditOnlyWithEvents(prev => !prev)}
                  >
                    <Text style={[styles.filterPillText, auditOnlyWithEvents && styles.filterPillTextActive]}>
                      {auditOnlyWithEvents ? '✓ Has Events Only' : 'Has Events Only'}
                    </Text>
                  </TouchableOpacity>
                </View>

                <ScrollView
                  style={{ maxHeight: 220 }}
                  nestedScrollEnabled
                  contentContainerStyle={{ gap: 4 }}
                >
                  <TouchableOpacity
                    style={{
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: 7,
                      backgroundColor: auditActionFilter === 'ALL' ? theme.accentTint : theme.surface,
                      borderWidth: 1,
                      borderColor: auditActionFilter === 'ALL' ? theme.accentBorder : theme.border,
                    }}
                    onPress={() => {
                      setAuditActionFilter('ALL');
                      setAuditActionPickerOpen(false);
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: theme.textPrimary }}>
                      {auditCategoryFilter === 'ALL'
                        ? 'All Actions (Unfiltered)'
                        : `All Actions in ${auditCategoryFilter}`}
                    </Text>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: theme.textMuted }}>
                      {(auditCategoryFilter === 'ALL'
                        ? auditTotalAllEvents
                        : auditCategoryCounts[auditCategoryFilter] ?? 0
                      ).toLocaleString()}
                    </Text>
                  </TouchableOpacity>

                  {filteredPickerActions.length === 0 ? (
                    <Text style={{ fontSize: 12, color: theme.textMuted, padding: 10, fontStyle: 'italic' }}>
                      No matching audit actions{auditOnlyWithEvents ? ' with recorded events' : ''}.
                    </Text>
                  ) : (
                    filteredPickerActions.map(item => {
                      const active = auditActionFilter === item.action;
                      return (
                        <TouchableOpacity
                          key={item.action}
                          style={{
                            flexDirection: 'row',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            paddingHorizontal: 10,
                            paddingVertical: 7,
                            borderRadius: 7,
                            backgroundColor: active ? theme.accentTint : theme.surface,
                            borderWidth: 1,
                            borderColor: active ? theme.accentBorder : theme.border,
                          }}
                          onPress={() => {
                            setAuditCategoryFilter(item.group);
                            setAuditActionFilter(item.action);
                            setAuditActionPickerOpen(false);
                          }}
                        >
                          <View style={{ flex: 1 }}>
                            <Text style={{ fontSize: 12, fontWeight: '700', color: active ? theme.primaryText : theme.textPrimary }}>
                              {item.label}
                            </Text>
                            <Text style={{ fontSize: 10, color: theme.textMuted }}>
                              {item.action} • {item.group}
                            </Text>
                          </View>
                          <View
                            style={{
                              paddingHorizontal: 7,
                              paddingVertical: 2,
                              borderRadius: 999,
                              backgroundColor: item.count > 0 ? theme.accentTint : theme.surfaceSubtle,
                              borderWidth: 1,
                              borderColor: item.count > 0 ? theme.accentBorder : theme.border,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 11,
                                fontWeight: '700',
                                color: item.count > 0 ? theme.primaryText : theme.textMuted,
                              }}
                            >
                              {item.count.toLocaleString()}
                            </Text>
                          </View>
                        </TouchableOpacity>
                      );
                    })
                  )}
                </ScrollView>
              </View>
            )}
          </View>
        </View>

        {/* Audit Logs Table / List */}
        {loadingAuditLogs ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={theme.primaryText} />
            <Text style={styles.loadingText}>Loading immutable audit logs...</Text>
          </View>
        ) : auditLogs.length === 0 ? (
          <View style={styles.emptyContainer}>
            <Text style={styles.emptyTitle}>No audit log entries found</Text>
            <Text style={styles.emptySubtitle}>Events will appear here as users interact with the system.</Text>
          </View>
        ) : (
          <View style={styles.auditListContainer}>
            {auditLogs.map(log => (
              <View key={log.id} style={styles.auditRow}>
                <View style={{ flex: 1.5, minWidth: 160 }}>
                  <Text style={styles.auditTime}>
                    {formatCSTDateTime(log.created_at)}
                  </Text>
                  <Text style={styles.auditIp}>IP: {log.ip_address || 'unknown'}</Text>
                </View>

                <View style={{ flex: 1.5, minWidth: 140 }}>
                  <View
                    style={[
                      styles.auditActionBadge,
                      log.action === 'IMPORT_MANUAL_OVERRIDE' && styles.auditActionBadgeOverride
                    ]}
                  >
                    <Text
                      style={[
                        styles.auditActionText,
                        log.action === 'IMPORT_MANUAL_OVERRIDE' && styles.auditActionTextOverride
                      ]}
                    >
                      {log.action}
                    </Text>
                  </View>
                </View>

                <View style={{ flex: 3, minWidth: 180, maxWidth: '100%' }}>
                  <Text style={styles.auditActor} numberOfLines={1}>{log.actor_email || 'System'}</Text>
                  {log.target_id && (
                    <Text style={styles.auditTarget} numberOfLines={1}>Target: {log.target_id}</Text>
                  )}
                  {log.metadata && (() => {
                    try {
                      const meta = JSON.parse(log.metadata);
                      if (log.action === 'IMPORT_MANUAL_OVERRIDE') {
                        return (
                          <View style={{ marginTop: 4 }}>
                            <Text style={styles.auditContextText} numberOfLines={1}>
                              {meta.category ? `Sheet: ${meta.category}` : 'Import'}
                              {meta.rowNumber ? ` • Row #${meta.rowNumber}` : ''}
                              {meta.action ? ` (${String(meta.action).toUpperCase()})` : ''}
                              {meta.truncated ? ` • +${meta.omittedRecordCount} more records omitted` : ''}
                            </Text>
                            {Array.isArray(meta.diffs) && meta.diffs.map((d: any, idx: number) => (
                              <Text key={idx} style={styles.auditDiffText} numberOfLines={2}>
                                {d.field}: <Text style={{ color: theme.dangerText }}>{String(d.before ?? '(empty)')}</Text> ➔ <Text style={{ color: theme.successText }}>{String(d.after ?? '(empty)')}</Text>
                              </Text>
                            ))}
                          </View>
                        );
                      }
                      if (log.action === 'CURATED_INGESTION_COMMITTED') {
                        const overrideSuffix =
                          meta.manualOverrideFieldsCount > 0
                            ? ` • ✏️ ${meta.manualOverrideFieldsCount} override${meta.manualOverrideFieldsCount === 1 ? '' : 's'} (${meta.manualOverrideRecordsCount || 1} rec)`
                            : '';
                        return (
                          <Text style={styles.auditDiffText} numberOfLines={2}>
                            {meta.category ? `${meta.category}: ` : ''}
                            +{meta.insertedDetainees ?? 0} new, {meta.updatedDetainees ?? 0} updated
                            {typeof meta.skippedRows === 'number' ? `, ${meta.skippedRows} skipped` : ''}
                            {overrideSuffix}
                          </Text>
                        );
                      }
                      if (meta.diffs && Array.isArray(meta.diffs) && meta.diffs.length > 0) {
                        return (
                          <View style={{ marginTop: 4 }}>
                            {meta.diffs.map((d: any, idx: number) => (
                              <Text key={idx} style={styles.auditDiffText} numberOfLines={1}>
                                {d.field}: <Text style={{ color: theme.dangerText }}>{String(d.before ?? 'null')}</Text> ➔ <Text style={{ color: theme.successText }}>{String(d.after ?? 'null')}</Text>
                              </Text>
                            ))}
                          </View>
                        );
                      }
                      if (meta.before !== undefined || meta.after !== undefined) {
                        return (
                          <Text style={styles.auditDiffText} numberOfLines={2}>
                            {meta.field || 'Field'}: <Text style={{ color: theme.dangerText }}>{String(meta.before ?? 'null')}</Text> ➔ <Text style={{ color: theme.successText }}>{String(meta.after ?? 'null')}</Text>
                          </Text>
                        );
                      }
                      if (meta.previousRole !== undefined && meta.newRole !== undefined) {
                        return (
                          <Text style={styles.auditDiffText} numberOfLines={2}>
                            Role: <Text style={{ color: theme.dangerText }}>{meta.previousRole}</Text> ➔ <Text style={{ color: theme.successText }}>{meta.newRole}</Text>
                          </Text>
                        );
                      }
                      if (meta.previousStatus !== undefined && meta.newStatus !== undefined) {
                        return (
                          <Text style={styles.auditDiffText} numberOfLines={2}>
                            Status: <Text style={{ color: theme.dangerText }}>{meta.previousStatus}</Text> ➔ <Text style={{ color: theme.successText }}>{meta.newStatus}</Text>
                          </Text>
                        );
                      }
                      if (meta.changedFields && Array.isArray(meta.changedFields)) {
                        return (
                          <Text style={styles.auditDiffText} numberOfLines={2}>
                            Changed: {meta.changedFields.join(', ')}
                          </Text>
                        );
                      }
                      return null;
                    } catch {
                      return null;
                    }
                  })()}
                </View>

                <View style={{ flex: 1, minWidth: 80, alignItems: 'flex-end' }}>
                  {log.metadata ? (
                    <TouchableOpacity
                      style={styles.metadataButton}
                      onPress={() => setSelectedLogMetadata(log)}
                    >
                      <Text style={styles.metadataButtonText}>📄 JSON</Text>
                    </TouchableOpacity>
                  ) : (
                    <Text style={styles.textMuted}>-</Text>
                  )}
                </View>
              </View>
            ))}
          </View>
        )}

        {/* Audit Log Pagination Bar */}
        {auditTotalCount > 0 && (
          <View style={styles.auditPaginationBar}>
            <View style={styles.auditPageSizeGroup}>
              <Text style={styles.auditPageSizeLabel}>Per page:</Text>
              {[5, 10, 25, 50].map(size => (
                <TouchableOpacity
                  key={size}
                  style={[styles.auditPageSizePill, auditPageSize === size && styles.auditPageSizePillActive]}
                  onPress={() => {
                    setAuditPageSize(size);
                    setAuditCurrentPage(1);
                  }}
                >
                  <Text style={[styles.auditPageSizeText, auditPageSize === size && styles.auditPageSizeTextActive]}>
                    {size}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <View style={styles.auditPaginationButtons}>
              <TouchableOpacity
                style={[styles.pageButton, auditCurrentPage <= 1 && styles.disabledButton]}
                disabled={auditCurrentPage <= 1 || loadingAuditLogs}
                onPress={() => handleAuditPageChange(1)}
              >
                <Text style={styles.pageButtonText}>« First</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.pageButton, auditCurrentPage <= 1 && styles.disabledButton]}
                disabled={auditCurrentPage <= 1 || loadingAuditLogs}
                onPress={() => handleAuditPageChange(auditCurrentPage - 1)}
              >
                <Text style={styles.pageButtonText}>‹ Prev</Text>
              </TouchableOpacity>

              <Text style={styles.pageIndicator}>
                Page {auditCurrentPage} of {auditTotalPages}
              </Text>

              <TouchableOpacity
                style={[styles.pageButton, auditCurrentPage >= auditTotalPages && styles.disabledButton]}
                disabled={auditCurrentPage >= auditTotalPages || loadingAuditLogs}
                onPress={() => handleAuditPageChange(auditCurrentPage + 1)}
              >
                <Text style={styles.pageButtonText}>Next ›</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.pageButton, auditCurrentPage >= auditTotalPages && styles.disabledButton]}
                disabled={auditCurrentPage >= auditTotalPages || loadingAuditLogs}
                onPress={() => handleAuditPageChange(auditTotalPages)}
              >
                <Text style={styles.pageButtonText}>Last »</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
      </View>

      {/* Section 4: Imported Files & Staging Batches */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={{ flex: 1, minWidth: 220 }}>
            <Text style={styles.cardTitle}>📁 Imported Files & Batches</Text>
            <Text style={styles.cardSubtitle}>
              Manage each uploaded file's staging records independently. Deleting staging clears raw import rows and safely preserves normalized database records.
            </Text>
          </View>
          <Text style={styles.countBadge}>
            {categories.length} {categories.length === 1 ? 'batch' : 'batches'}
          </Text>
        </View>

        {loadingCategories ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={theme.primaryText} />
            <Text style={styles.loadingText}>Loading imported files...</Text>
          </View>
        ) : categories.length === 0 ? (
          <View style={styles.emptyContainer}>
            <Text style={styles.emptyTitle}>No imported files found</Text>
            <Text style={styles.emptySubtitle}>Import CSV or spreadsheet files via the Ingestion tab to see them here.</Text>
          </View>
        ) : (
          <View style={styles.tableContainer}>
            {categories.map(cat => {
              const isDeletingBatchStaging =
                deletingCategoryAction?.category === cat.category &&
                !deletingCategoryAction?.runId &&
                deletingCategoryAction?.scope === 'staging';
              const isDeletingBatchRelational =
                deletingCategoryAction?.category === cat.category &&
                !deletingCategoryAction?.runId &&
                deletingCategoryAction?.scope === 'relational';
              const isBatchBusy = deletingCategoryAction?.category === cat.category;
              const multiRun = Array.isArray(cat.runs) && cat.runs.length > 1;
              const latestLabel = cat.latestImportedAt
                ? cat.latestImportedAt.replace('T', ' ').slice(0, 19) + ' UTC'
                : null;

              return (
                <View key={cat.category} style={styles.categoryGroupContainer}>
                  <View style={styles.categoryRow}>
                    <View style={{ flex: 1, minWidth: 200 }}>
                      <Text style={styles.categoryName}>{cat.category}</Text>
                      {latestLabel && (
                        <Text style={styles.categoryMetaText}>Last uploaded: {latestLabel}</Text>
                      )}
                      <View style={styles.categoryBadgeRow}>
                        <View style={[styles.statusBadge, cat.stagingCount > 0 ? styles.badgeStagingActive : styles.badgeInactive]}>
                          <Text style={[styles.statusBadgeText, cat.stagingCount > 0 ? styles.badgeStagingText : styles.badgeInactiveText]}>
                            📦 Staging: {cat.stagingCount.toLocaleString()}
                          </Text>
                        </View>
                        <View style={[styles.statusBadge, cat.detentionCount > 0 ? styles.badgeRelationalActive : styles.badgeInactive]}>
                          <Text style={[styles.statusBadgeText, cat.detentionCount > 0 ? styles.badgeRelationalText : styles.badgeInactiveText]}>
                            🗄️ Relational: {cat.detentionCount.toLocaleString()}
                          </Text>
                        </View>
                        {multiRun && (
                          <View style={[styles.statusBadge, styles.badgeMultiRun]}>
                            <Text style={styles.badgeMultiRunText}>
                              🗂️ {cat.runs!.length} separate uploads
                            </Text>
                          </View>
                        )}
                      </View>
                    </View>

                    <View style={styles.categoryActionsRow}>
                      <TouchableOpacity
                        style={[
                          styles.viewReportBtn,
                          (cat.stagingCount === 0 || isBatchBusy) && styles.disabledButton
                        ]}
                        disabled={cat.stagingCount === 0 || isBatchBusy}
                        onPress={() => setReportTarget({ category: cat.category, runId: null })}
                      >
                        <Text style={styles.viewReportBtnText}>📋 View Report</Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={[
                          styles.deleteStagingBtn,
                          (cat.stagingCount === 0 || isBatchBusy) && styles.disabledButton
                        ]}
                        disabled={cat.stagingCount === 0 || isBatchBusy}
                        onPress={() => handleDeleteCategoryStaging(cat.category)}
                      >
                        {isDeletingBatchStaging ? (
                          <ActivityIndicator color="#fff" size="small" />
                        ) : (
                          <Text style={styles.deleteStagingBtnText}>
                            {multiRun ? '🗑️ Delete All Staging' : '🗑️ Delete Staging'}
                          </Text>
                        )}
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={[
                          styles.deleteRelationalBtn,
                          (cat.detentionCount === 0 || isBatchBusy) && styles.disabledButton
                        ]}
                        disabled={cat.detentionCount === 0 || isBatchBusy}
                        onPress={() => handleDeleteCategoryRelational(cat.category)}
                      >
                        {isDeletingBatchRelational ? (
                          <ActivityIndicator color="#fff" size="small" />
                        ) : (
                          <Text style={styles.deleteRelationalBtnText}>
                            {multiRun ? '🗑️ Delete All Relational' : '🗑️ Delete Relational'}
                          </Text>
                        )}
                      </TouchableOpacity>
                    </View>
                  </View>

                  {multiRun && (
                    <View style={styles.subRunList}>
                      {cat.runs!.map((run, idx) => {
                        const runLabel = run.runId === 'legacy'
                          ? 'Legacy upload'
                          : run.startedAt
                            ? `Upload #${cat.runs!.length - idx} • ${run.startedAt.replace('T', ' ').slice(0, 19)} UTC`
                            : `Upload #${cat.runs!.length - idx}`;
                        const isDeletingRunStaging =
                          deletingCategoryAction?.category === cat.category &&
                          deletingCategoryAction?.runId === run.runId &&
                          deletingCategoryAction?.scope === 'staging';
                        const isDeletingRunRelational =
                          deletingCategoryAction?.category === cat.category &&
                          deletingCategoryAction?.runId === run.runId &&
                          deletingCategoryAction?.scope === 'relational';

                        return (
                          <View key={run.runId} style={styles.subRunRow}>
                            <View style={{ flex: 1, minWidth: 180 }}>
                              <Text style={styles.subRunTitle}>{runLabel}</Text>
                              <View style={styles.categoryBadgeRow}>
                                <View style={[styles.statusBadge, run.stagingCount > 0 ? styles.badgeStagingActive : styles.badgeInactive]}>
                                  <Text style={[styles.statusBadgeText, run.stagingCount > 0 ? styles.badgeStagingText : styles.badgeInactiveText]}>
                                    📦 Staging: {run.stagingCount.toLocaleString()}
                                  </Text>
                                </View>
                                <View style={[styles.statusBadge, run.detentionCount > 0 ? styles.badgeRelationalActive : styles.badgeInactive]}>
                                  <Text style={[styles.statusBadgeText, run.detentionCount > 0 ? styles.badgeRelationalText : styles.badgeInactiveText]}>
                                    🗄️ Created Stays: {run.detentionCount.toLocaleString()}
                                  </Text>
                                </View>
                              </View>
                            </View>
                            <View style={styles.categoryActionsRow}>
                              <TouchableOpacity
                                style={[styles.viewReportBtn, isBatchBusy && styles.disabledButton]}
                                disabled={isBatchBusy}
                                onPress={() => setReportTarget({ category: cat.category, runId: run.runId })}
                              >
                                <Text style={styles.viewReportBtnText}>📋 Report</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                style={[
                                  styles.deleteStagingBtn,
                                  (run.stagingCount === 0 || isBatchBusy) && styles.disabledButton
                                ]}
                                disabled={run.stagingCount === 0 || isBatchBusy}
                                onPress={() => handleDeleteCategoryStaging(cat.category, run.runId, runLabel)}
                              >
                                {isDeletingRunStaging ? (
                                  <ActivityIndicator color="#fff" size="small" />
                                ) : (
                                  <Text style={styles.deleteStagingBtnText}>🗑️ Staging</Text>
                                )}
                              </TouchableOpacity>
                              <TouchableOpacity
                                style={[
                                  styles.deleteRelationalBtn,
                                  (run.detentionCount === 0 || isBatchBusy) && styles.disabledButton
                                ]}
                                disabled={run.detentionCount === 0 || isBatchBusy}
                                onPress={() => handleDeleteCategoryRelational(cat.category, run.runId, runLabel)}
                              >
                                {isDeletingRunRelational ? (
                                  <ActivityIndicator color="#fff" size="small" />
                                ) : (
                                  <Text style={styles.deleteRelationalBtnText}>🗑️ Relational</Text>
                                )}
                              </TouchableOpacity>
                            </View>
                          </View>
                        );
                      })}
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        )}
      </View>

      {/* Section 4b: Tracked ("Here") Facility Configuration (Admin-Only) */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={{ flex: 1, minWidth: 220 }}>
            <Text style={styles.cardTitle}>🏠 Tracked Facility (&ldquo;Here&rdquo;)</Text>
            <Text style={styles.cardSubtitle}>
              Canonical facility entry representing the location tracked by this system (in-custody population). Setting its public capacity enables over-capacity alerts on the Dashboard and Historical Census.
            </Text>
          </View>
          {!editingHomeFacility && (
            <TouchableOpacity
              style={[styles.secondaryButton, { alignSelf: 'flex-start' }]}
              onPress={handleOpenEditHomeFacility}
              accessibilityRole="button"
              accessibilityLabel="Change tracked facility name or capacity"
            >
              <Text style={styles.secondaryButtonText}>✏️ Change Facility / Capacity</Text>
            </TouchableOpacity>
          )}
        </View>

        {loadingEntityCounts ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="small" color={theme.primaryText} />
          </View>
        ) : !editingHomeFacility ? (
          (() => {
            const displayName = homeFacility?.name || 'This Facility';
            const cap = homeFacility?.maxCapacity ?? null;
            const inCustody = homeCurrentCount ?? 0;
            const pct = cap && cap > 0 ? Number(((inCustody / cap) * 100).toFixed(1)) : null;
            const isOver = cap !== null && inCustody > cap;
            const isNear = !isOver && pct !== null && pct >= 90;
            return (
              <View
                style={{
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  gap: 16,
                  alignItems: 'center',
                  padding: 14,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: isOver ? theme.dangerBorder : theme.border,
                  backgroundColor: isOver ? theme.dangerBg : theme.surfaceSubtle,
                }}
              >
                <View style={{ minWidth: 180 }}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: theme.textMuted, textTransform: 'uppercase' }}>
                    Tracked Facility Name
                  </Text>
                  <Text style={{ fontSize: 16, fontWeight: '800', color: theme.textPrimary, marginTop: 2 }}>
                    {displayName}
                  </Text>
                </View>

                <View style={{ minWidth: 140 }}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: theme.textMuted, textTransform: 'uppercase' }}>
                    Maximum Capacity
                  </Text>
                  <Text style={{ fontSize: 16, fontWeight: '800', color: cap != null ? theme.primaryText : theme.textMuted, marginTop: 2 }}>
                    {cap != null ? cap.toLocaleString() : 'Not set'}
                  </Text>
                </View>

                {homeCurrentCount !== null && (
                  <View style={{ minWidth: 180 }}>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: theme.textMuted, textTransform: 'uppercase' }}>
                      Current In Custody
                    </Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                      <Text
                        style={{
                          fontSize: 16,
                          fontWeight: '800',
                          color: isOver ? theme.dangerText : isNear ? theme.warningText : theme.successText,
                        }}
                      >
                        {inCustody.toLocaleString()}
                        {cap != null ? ` / ${cap.toLocaleString()} (${pct}%)` : ''}
                      </Text>
                      {isOver && cap !== null && (
                        <View
                          style={{
                            backgroundColor: theme.dangerBgStrong,
                            borderColor: theme.dangerBorder,
                            borderWidth: 1,
                            borderRadius: 999,
                            paddingHorizontal: 8,
                            paddingVertical: 2,
                          }}
                        >
                          <Text style={{ fontSize: 11, fontWeight: '800', color: theme.dangerText }}>
                            🚨 OVER CAPACITY (+{(inCustody - cap).toLocaleString()})
                          </Text>
                        </View>
                      )}
                      {isNear && (
                        <View
                          style={{
                            backgroundColor: theme.warningBg,
                            borderColor: theme.warningBorder,
                            borderWidth: 1,
                            borderRadius: 999,
                            paddingHorizontal: 8,
                            paddingVertical: 2,
                          }}
                        >
                          <Text style={{ fontSize: 11, fontWeight: '800', color: theme.warningText }}>
                            ⚠️ Near Capacity
                          </Text>
                        </View>
                      )}
                    </View>
                  </View>
                )}
              </View>
            );
          })()
        ) : (
          <View
            style={{
              padding: 14,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: theme.accentBorder,
              backgroundColor: theme.surfaceSubtle,
              gap: 12,
            }}
          >
            {homeFacilityError && (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>⚠️ {homeFacilityError}</Text>
              </View>
            )}

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
              <View style={{ flex: 2, minWidth: 220 }}>
                <Text style={styles.inputLabel}>Facility Name</Text>
                <TextInput
                  style={styles.textInput}
                  value={homeNameDraft}
                  onChangeText={val => {
                    setHomeNameDraft(val);
                    if (homeExistingIdDraft !== null) setHomeExistingIdDraft(null);
                  }}
                  placeholder="e.g., Greene County Jail"
                  placeholderTextColor={theme.textSubtle}
                  editable={!savingHomeFacility}
                />
              </View>
              <View style={{ flex: 1, minWidth: 180 }}>
                <Text style={styles.inputLabel}>Public Maximum Capacity (Optional)</Text>
                <TextInput
                  style={styles.textInput}
                  value={homeCapDraft}
                  onChangeText={setHomeCapDraft}
                  placeholder="e.g., 120 (blank to clear)"
                  placeholderTextColor={theme.textSubtle}
                  keyboardType="numeric"
                  editable={!savingHomeFacility}
                />
              </View>
            </View>

            {otherCanonicalFacilities.length > 0 && (
              <View style={{ gap: 6 }}>
                <Text style={{ fontSize: 11, fontWeight: '700', color: theme.textMuted }}>
                  Or designate an existing canonical facility as &ldquo;Here&rdquo;:
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {otherCanonicalFacilities.slice(0, 12).map(fac => {
                    const selected = homeExistingIdDraft === fac.id;
                    return (
                      <TouchableOpacity
                        key={fac.id}
                        disabled={savingHomeFacility}
                        onPress={() => {
                          if (selected) {
                            setHomeExistingIdDraft(null);
                          } else {
                            setHomeExistingIdDraft(fac.id);
                            setHomeNameDraft(fac.name);
                            if (fac.maxCapacity != null) setHomeCapDraft(String(fac.maxCapacity));
                          }
                        }}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: selected ? theme.primaryMid : theme.border,
                          backgroundColor: selected ? theme.accentTint : theme.surface,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: selected ? '800' : '600',
                            color: selected ? theme.primaryText : theme.textSecondary,
                          }}
                        >
                          {selected ? '✓ ' : ''}
                          {fac.name}
                          {fac.maxCapacity != null ? ` (Cap ${fac.maxCapacity.toLocaleString()})` : ''}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            )}

            <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <TouchableOpacity
                style={[styles.primaryButton, savingHomeFacility && { opacity: 0.6 }]}
                disabled={savingHomeFacility}
                onPress={handleSaveHomeFacility}
              >
                <Text style={styles.primaryButtonText}>
                  {savingHomeFacility ? 'Saving...' : '💾 Save Tracked Facility'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.secondaryButton}
                disabled={savingHomeFacility}
                onPress={() => {
                  setEditingHomeFacility(false);
                  setHomeFacilityError(null);
                  setHomeExistingIdDraft(null);
                }}
              >
                <Text style={styles.secondaryButtonText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
      </View>

      {/* Section 5: Normalized Relational Entities (Live D1 Counts) */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={{ flex: 1, minWidth: 220 }}>
            <Text style={styles.cardTitle}>🗄️ Normalized Relational Entities (Live D1 Counts)</Text>
            <Text style={styles.cardSubtitle}>
              Live row counts across normalized Cloudflare D1 relational tables. Click any table to inspect grouped counts, repeats, and paginated rows.
            </Text>
          </View>
          <View style={styles.storageEngineBadge}>
            <Text style={styles.storageEngineLabel}>Storage Engine:</Text>
            <Text style={styles.storageEngineValue}>{storageMode || getStorageMode()}</Text>
          </View>
        </View>
        {loadingEntityCounts ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="small" color={theme.primaryText} />
          </View>
        ) : (
          <View style={styles.entityBadgeContainer}>
            {(
              [
                { key: 'detainees', count: entityCounts?.detainees },
                { key: 'detentions', count: entityCounts?.detentions },
                { key: 'charges', count: entityCounts?.charges },
                { key: 'legal_proceedings', count: entityCounts?.legal_proceedings },
                { key: 'correspondence', count: entityCounts?.correspondence },
                { key: 'correspondence_notes', count: entityCounts?.correspondence_notes },
                { key: 'facilities', count: entityCounts?.facilities },
                { key: 'agencies', count: entityCounts?.agencies },
                { key: 'habeas', count: entityCounts?.habeas },
              ] as { key: EntityTableName; count: number | undefined }[]
            ).map(item => (
              <TouchableOpacity
                key={item.key}
                style={styles.entityTableBadge}
                onPress={() => setInspectedEntityTable(item.key)}
                accessibilityRole="button"
                accessibilityLabel={`Inspect ${item.key} table counts and repeats`}
              >
                <Text style={styles.entityTableBadgeText}>
                  {item.key}: <Text style={styles.entityTableBadgeHighlight}>{item.count ?? '-'}</Text> 🔍
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
      </View>

      {/* Section 6: Data Lifecycle & Database Maintenance */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={{ flex: 1, minWidth: 220 }}>
            <Text style={styles.cardTitle}>⚙️ Data Lifecycle & Maintenance</Text>
            <Text style={styles.cardSubtitle}>
              Execute automated retention rollups, purge raw staging records, or perform targeted database clears.
            </Text>
          </View>
        </View>

        {rollupStatus && (
          <View
            style={{
              backgroundColor: theme.surfaceSubtle,
              borderColor: theme.border,
              borderWidth: 1,
              borderRadius: 8,
              paddingHorizontal: 12,
              paddingVertical: 8,
              marginBottom: 12,
            }}
          >
            <Text style={{ fontSize: 12, color: theme.textSecondary, lineHeight: 18 }}>
              <Text style={{ fontWeight: '700', color: theme.textPrimary }}>📊 Rollup Archive (Zero PII): </Text>
              {rollupStatus.dailyCount === 0 && rollupStatus.monthlyCount === 0 ? (
                'No snapshots archived yet — runs automatically at 03:00 UTC daily or via Run 3-Year Retention Sweep.'
              ) : (
                <>
                  {rollupStatus.dailyCount} daily
                  {rollupStatus.latestDaily
                    ? ` (${rollupStatus.oldestDaily && rollupStatus.oldestDaily !== rollupStatus.latestDaily ? `${rollupStatus.oldestDaily} → ` : ''}${rollupStatus.latestDaily})`
                    : ''}
                  {' • '}
                  {rollupStatus.monthlyCount} monthly
                  {rollupStatus.latestMonth
                    ? ` (${rollupStatus.oldestMonth && rollupStatus.oldestMonth !== rollupStatus.latestMonth ? `${rollupStatus.oldestMonth} → ` : ''}${rollupStatus.latestMonth})`
                    : ''}
                </>
              )}
            </Text>
          </View>
        )}

        {purgeResult && (
          <View style={styles.purgeResultBox}>
            <Text style={styles.purgeResultText}>✓ {purgeResult}</Text>
          </View>
        )}

        <View style={styles.maintenanceRow}>
          {/* 1. Retention Purge */}
          <View style={styles.maintenanceCol}>
            <Text style={styles.maintenanceHeading}>3-Year Retention Policy Sweep</Text>
            <Text style={styles.maintenanceDesc}>
              Archives inactive historical stays older than 3 years into permanent rollup metrics and cascades deletion to charges, legal notes, correspondence, outreach notes, orphaned profiles, and staging records.
            </Text>
            <TouchableOpacity
              style={[styles.purgeButton, purgeLoading && styles.disabledButton]}
              disabled={purgeLoading}
              onPress={handleRunPurge}
            >
              {purgeLoading ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <Text style={styles.purgeButtonText}>🧹 Run 3-Year Retention Sweep</Text>
              )}
            </TouchableOpacity>
          </View>

          {/* 2. Purge All Staging */}
          <View style={styles.maintenanceCol}>
            <Text style={styles.maintenanceHeading}>Purge All Staging Records Only</Text>
            <Text style={styles.maintenanceDesc}>
              Clears all raw unparsed staging rows in dynamic_records. Normalized detainee profiles, bookings, charges, and rollups remain 100% intact.
            </Text>
            <TouchableOpacity
              style={[styles.stagingPurgeButton, activeMaintenanceAction === 'staging' && styles.disabledButton]}
              disabled={activeMaintenanceAction !== null}
              onPress={handlePurgeAllStaging}
            >
              {activeMaintenanceAction === 'staging' ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <Text style={styles.stagingPurgeButtonText}>📦 Purge All Staging Only</Text>
              )}
            </TouchableOpacity>
          </View>

          {/* 3. Clear Normalized Relational */}
          <View style={styles.maintenanceCol}>
            <Text style={styles.maintenanceHeading}>Clear Normalized Database Only</Text>
            <Text style={styles.maintenanceDesc}>
              Clears all normalized detainee profiles, charges, detentions, and correspondence. Raw spreadsheet staging records and archived anonymous rollups remain intact.
            </Text>
            <TouchableOpacity
              style={[styles.relationalClearButton, activeMaintenanceAction === 'relational' && styles.disabledButton]}
              disabled={activeMaintenanceAction !== null}
              onPress={handleClearNormalized}
            >
              {activeMaintenanceAction === 'relational' ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <Text style={styles.relationalClearButtonText}>🗄️ Clear Normalized Only</Text>
              )}
            </TouchableOpacity>
          </View>

          {/* 4. Full Database Reset */}
          <View style={styles.maintenanceCol}>
            <Text style={styles.maintenanceHeading}>Full Database Reset (Destructive)</Text>
            <Text style={styles.maintenanceDesc}>
              Clears both raw dynamic_records and all normalized relational tables (detainees, charges, detentions, correspondence). User accounts, audit logs, and archived rollups are preserved by default.
            </Text>
            <TouchableOpacity
              onPress={() => setIncludeRollupsOnFullReset(prev => !prev)}
              style={{ marginBottom: 8 }}
            >
              <Text style={{ fontSize: 12, fontWeight: '600', color: includeRollupsOnFullReset ? theme.dangerText : theme.textSecondary }}>
                {includeRollupsOnFullReset ? '☑' : '☐'} Also clear archived anonymous rollups
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.fullResetButton, activeMaintenanceAction === 'all' && styles.disabledButton]}
              disabled={activeMaintenanceAction !== null}
              onPress={handleFullReset}
            >
              {activeMaintenanceAction === 'all' ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <Text style={styles.fullResetButtonText}>🗑️ Full Database Reset</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* Modal: Direct User Provisioning */}
      <Modal visible={showDirectModal} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>⚡ Direct Account Provisioning</Text>
            <Text style={styles.modalSubtitle}>
              Create a new user account with a temporary password immediately.
            </Text>

            <Text style={styles.inputLabel}>User Email</Text>
            <TextInput
              style={styles.textInput}
              placeholder="user@example.org"
              placeholderTextColor={theme.placeholder}
              value={directEmail}
              onChangeText={setDirectEmail}
              keyboardType="email-address"
              autoCapitalize="none"
            />

            <Text style={[styles.inputLabel, { marginTop: 12 }]}>Display Name (Optional)</Text>
            <TextInput
              style={styles.textInput}
              placeholder="e.g., Jane Doe"
              placeholderTextColor={theme.placeholder}
              value={directName}
              onChangeText={setDirectName}
            />

            <Text style={[styles.inputLabel, { marginTop: 12 }]}>Initial Password (Min 8 chars)</Text>
            <TextInput
              style={styles.textInput}
              placeholder="••••••••••••"
              placeholderTextColor={theme.placeholder}
              secureTextEntry
              value={directPassword}
              onChangeText={setDirectPassword}
            />

            <Text style={[styles.inputLabel, { marginTop: 12 }]}>Role</Text>
            <View style={styles.rolePickerRow}>
              {(['penpal', 'viewer', 'penpal_coordinator', 'analyst', 'admin'] as const).map(r => (
                <TouchableOpacity
                  key={r}
                  style={[styles.rolePill, directRole === r && styles.rolePillActive]}
                  onPress={() => setDirectRole(r)}
                >
                  <Text style={[styles.rolePillText, directRole === r && styles.rolePillTextActive]}>
                    {formatRoleLabel(r)}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.modalCancelButton}
                onPress={() => setShowDirectModal(false)}
                disabled={directLoading}
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.primaryButton, directLoading && styles.disabledButton]}
                onPress={handleDirectProvision}
                disabled={directLoading}
              >
                {directLoading ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <Text style={styles.primaryButtonText}>Create Account</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal: Step-Up Re-Authentication Confirmation */}
      <Modal visible={pendingStepUp !== null} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>🔐 Confirm Your Identity</Text>
            <Text style={styles.modalSubtitle}>
              Your session is older than 10 minutes. Re-confirm your identity to proceed with:{' '}
              <Text style={{ fontWeight: '700', color: theme.textPrimary }}>{pendingStepUp?.label}</Text>
            </Text>

            {stepUpError && (
              <Text style={{ color: theme.dangerText, fontSize: 13, marginBottom: 10, fontWeight: '600' }}>
                ⚠️ {stepUpError}
              </Text>
            )}

            {canStepUpWithPasskey && (
              <TouchableOpacity
                style={[styles.primaryButton, { marginBottom: isPasskeyOnlyAccount ? 14 : 16 }, stepUpLoading && styles.disabledButton]}
                onPress={handleConfirmStepUpWithPasskey}
                disabled={stepUpLoading}
              >
                {stepUpLoading ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <Text style={styles.primaryButtonText}>🔑 Confirm with Passkey</Text>
                )}
              </TouchableOpacity>
            )}

            {!isPasskeyOnlyAccount && (
              <>
                <Text style={styles.inputLabel}>
                  {canStepUpWithPasskey ? 'Or Current Account Password' : 'Current Account Password'}
                </Text>
                <TextInput
                  style={styles.textInput}
                  placeholder="Enter your password"
                  placeholderTextColor={theme.placeholder}
                  secureTextEntry
                  value={stepUpPassword}
                  onChangeText={setStepUpPassword}
                  onSubmitEditing={handleConfirmStepUp}
                />
              </>
            )}

            <View style={[styles.modalActions, { flexWrap: 'wrap', gap: 8 }]}>
              <TouchableOpacity
                style={styles.modalCancelButton}
                onPress={() => {
                  setPendingStepUp(null);
                  setStepUpPassword('');
                  setStepUpError(null);
                }}
                disabled={stepUpLoading}
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>

              {onForceRelogin && (
                <TouchableOpacity
                  style={styles.modalCancelButton}
                  onPress={() => {
                    setPendingStepUp(null);
                    onForceRelogin();
                  }}
                  disabled={stepUpLoading}
                >
                  <Text style={styles.modalCancelText}>Re-Sign In (Google / Other)</Text>
                </TouchableOpacity>
              )}

              {!isPasskeyOnlyAccount && (
                <TouchableOpacity
                  style={[styles.primaryButton, stepUpLoading && styles.disabledButton]}
                  onPress={handleConfirmStepUp}
                  disabled={stepUpLoading}
                >
                  {stepUpLoading ? (
                    <ActivityIndicator color="#fff" size="small" />
                  ) : (
                    <Text style={styles.primaryButtonText}>Confirm & Continue</Text>
                  )}
                </TouchableOpacity>
              )}
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal: Edit User Display Name */}
      <Modal
        visible={editNameModalUser !== null}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!editNameLoading) setEditNameModalUser(null);
        }}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>✏️ Edit Display Name</Text>
            <Text style={styles.modalSubtitle}>
              Set a friendly display name for <Text style={{ fontWeight: '700' }}>{editNameModalUser?.email}</Text>.
              {editNameModalUser && Number(editNameModalUser.active_penpal_matches || 0) > 0
                ? ` This will also update ${editNameModalUser.active_penpal_matches} active linked penpal match(es).`
                : ' Plain-text penpal names matching this display name will auto-link during future imports & merges.'}
            </Text>

            <Text style={styles.inputLabel}>Friendly Display Name</Text>
            <TextInput
              style={styles.textInput}
              placeholder="e.g., Jane D."
              placeholderTextColor={theme.placeholder}
              value={editDisplayNameDraft}
              onChangeText={setEditDisplayNameDraft}
              maxLength={80}
              autoFocus
            />

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.modalCancelButton}
                onPress={() => setEditNameModalUser(null)}
                disabled={editNameLoading}
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.primaryButton,
                  (editNameLoading || !editDisplayNameDraft.trim()) && styles.disabledButton,
                ]}
                onPress={handleSaveUserDisplayName}
                disabled={editNameLoading || !editDisplayNameDraft.trim()}
              >
                {editNameLoading ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <Text style={styles.primaryButtonText}>Save Name</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal: Manual Password Reset */}
      <Modal visible={resetModalUser !== null} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>🔑 Direct Password Reset</Text>
            <Text style={styles.modalSubtitle}>
              Assign a new password for account: <Text style={{ fontWeight: '700' }}>{resetModalUser?.email}</Text>
            </Text>

            <Text style={styles.inputLabel}>New Password (Min 8 characters)</Text>
            <TextInput
              style={styles.textInput}
              placeholder="••••••••••••"
              placeholderTextColor={theme.placeholder}
              secureTextEntry
              value={newPassword}
              onChangeText={setNewPassword}
            />

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.modalCancelButton}
                onPress={() => setResetModalUser(null)}
                disabled={resetLoading}
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.primaryButton, resetLoading && styles.disabledButton]}
                onPress={handleDirectPasswordReset}
                disabled={resetLoading}
              >
                {resetLoading ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <Text style={styles.primaryButtonText}>Update Password</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal: Audit Log Metadata Inspector */}
      <Modal visible={selectedLogMetadata !== null} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxWidth: 600, width: '90%' }]}>
            <Text style={styles.modalTitle}>📄 Audit Event Metadata</Text>
            <Text style={styles.modalSubtitle}>
              Action: <Text style={{ fontWeight: '700' }}>{selectedLogMetadata?.action}</Text> • Actor: <Text style={{ fontWeight: '700' }}>{selectedLogMetadata?.actor_email}</Text>
            </Text>

            <View style={styles.metadataBox}>
              <TextInput
                style={styles.metadataJsonText}
                multiline
                editable={false}
                numberOfLines={10}
                value={
                  selectedLogMetadata?.metadata
                    ? (() => {
                        try {
                          return JSON.stringify(JSON.parse(selectedLogMetadata.metadata), null, 2);
                        } catch {
                          return selectedLogMetadata.metadata;
                        }
                      })()
                    : 'No metadata attached.'
                }
              />
            </View>

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.primaryButton}
                onPress={() => setSelectedLogMetadata(null)}
              >
                <Text style={styles.primaryButtonText}>Close Inspector</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal: Normalized Relational Entity Inspector */}
      <AdminEntityInspectorModal
        visible={inspectedEntityTable !== null}
        table={inspectedEntityTable}
        onClose={() => {
          setInspectedEntityTable(null);
          loadEntityCounts(true);
        }}
      />

      {/* Modal: Per-Row Staging Import Report */}
      <ImportReportModal
        visible={reportTarget !== null}
        category={reportTarget?.category || null}
        initialRunId={reportTarget?.runId || null}
        onClose={() => setReportTarget(null)}
      />
    </ScrollView>
  );
}

const baseStyles = StyleSheet.create({
  auditListContainer: {
    gap: 0,
  },
  auditRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    gap: 8,
    flexWrap: 'wrap',
  },
  auditTime: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0f172a',
  },
  auditIp: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 1,
  },
  auditActionBadge: {
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    alignSelf: 'flex-start',
  },
  auditActionText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#334155',
  },
  auditActionBadgeOverride: {
    backgroundColor: '#fef3c7',
    borderColor: '#fcd34d',
  },
  auditActionTextOverride: {
    color: '#92400e',
  },
  auditContextText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748b',
    marginBottom: 1,
  },
  auditActor: {
    fontSize: 12,
    fontWeight: '600',
    color: '#0f172a',
  },
  auditTarget: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 1,
  },
  auditDiffText: {
    fontSize: 11,
    color: '#334155',
    marginTop: 2,
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
  },
  metadataButton: {
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#b4edf4',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  metadataButtonText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1c576d',
  },
  metadataBox: {
    backgroundColor: '#0f172a',
    borderRadius: 8,
    padding: 12,
    maxHeight: 400,
    minHeight: 220,
    marginTop: 8,
  },
  metadataJsonText: {
    color: '#e2e8f0',
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
    fontSize: 12,
    minHeight: 200,
    textAlignVertical: 'top',
  },
  container: {
    padding: 24,
    backgroundColor: '#f2fafb',
    flexGrow: 1,
    gap: 20,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
  },
  titleBadgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
  },
  title: {
    fontSize: 24,
    fontWeight: '800',
    color: '#0f172a',
  },
  adminBadge: {
    backgroundColor: '#fee2e2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  adminBadgeText: {
    color: '#991b1b',
    fontWeight: '800',
    fontSize: 11,
    letterSpacing: 0.5,
  },
  subtitle: {
    fontSize: 14,
    color: '#64748b',
    marginTop: 4,
  },
  refreshButton: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  refreshButtonText: {
    color: '#334155',
    fontSize: 13,
    fontWeight: '600',
  },
  errorBox: {
    backgroundColor: '#fef2f2',
    borderColor: '#fca5a5',
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  errorText: {
    color: '#b91c1c',
    fontSize: 14,
    fontWeight: '600',
    flex: 1,
  },
  successBox: {
    backgroundColor: '#f0fdf4',
    borderColor: '#86efac',
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  successText: {
    color: '#166534',
    fontSize: 14,
    fontWeight: '600',
    flex: 1,
  },
  closeAlertText: {
    color: '#64748b',
    fontSize: 16,
    fontWeight: '700',
    paddingHorizontal: 8,
  },
  inviteHighlightCard: {
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#b4edf4',
    borderRadius: 12,
    padding: 16,
  },
  inviteHighlightHeader: {
    marginBottom: 10,
  },
  inviteHighlightTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#1c576d',
  },
  inviteHighlightSubtitle: {
    fontSize: 13,
    color: '#236b85',
    marginTop: 2,
  },
  inviteLinkRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    alignItems: 'center',
  },
  inviteLinkInput: {
    flex: 1,
    minWidth: 0,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#b4edf4',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    color: '#1c576d',
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
  },
  copyButton: {
    backgroundColor: '#1c576d',
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 8,
  },
  copiedButton: {
    backgroundColor: '#16a34a',
  },
  copyButtonText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 13,
  },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  metricCard: {
    flex: 1,
    minWidth: 160,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderLeftWidth: 4,
    borderLeftColor: '#1c576d',
    borderRadius: 10,
    padding: 14,
  },
  metricLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
    textTransform: 'uppercase',
  },
  metricValue: {
    fontSize: 24,
    fontWeight: '800',
    color: '#0f172a',
    marginVertical: 4,
  },
  metricSub: {
    fontSize: 11,
    color: '#94a3b8',
  },
  card: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 12,
    padding: 20,
    shadowColor: '#000',
    shadowOpacity: 0.02,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 4,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 16,
  },
  cardTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#0f172a',
  },
  cardSubtitle: {
    fontSize: 13,
    color: '#64748b',
    marginTop: 2,
  },
  countBadge: {
    backgroundColor: '#f1f5f9',
    color: '#475569',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    fontSize: 12,
    fontWeight: '600',
  },
  provisionForm: {
    backgroundColor: '#f2fafb',
    borderWidth: 1,
    borderColor: '#f1f5f9',
    borderRadius: 10,
    padding: 16,
  },
  formRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 16,
    alignItems: 'flex-start',
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
    marginBottom: 6,
  },
  textInput: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    color: '#0f172a',
  },
  rolePickerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  rolePill: {
    flex: 1,
    minWidth: 96,
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    alignItems: 'center',
  },
  rolePillActive: {
    backgroundColor: '#1c576d',
    borderColor: '#1c576d',
  },
  rolePillText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
  },
  rolePillTextActive: {
    color: '#ffffff',
  },
  primaryButton: {
    backgroundColor: '#1c576d',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 13,
  },
  secondaryButton: {
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 8,
  },
  secondaryButtonText: {
    color: '#334155',
    fontWeight: '700',
    fontSize: 13,
  },
  toolbar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    alignItems: 'center',
    marginBottom: 16,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  searchContainer: {
    flex: 1,
    minWidth: 200,
    maxWidth: '100%',
    position: 'relative',
    justifyContent: 'center',
  },
  searchInput: {
    backgroundColor: '#f2fafb',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    color: '#0f172a',
  },
  clearSearchButton: {
    position: 'absolute',
    right: 10,
    padding: 4,
  },
  clearSearchText: {
    color: '#94a3b8',
    fontSize: 14,
    fontWeight: '700',
  },
  filterGroup: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    maxWidth: '100%',
    columnGap: 6,
    rowGap: 8,
  },
  filterLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
  },
  // Audit-log action filter: fills the card width and wraps pills cleanly by category on phones
  auditFilterContainer: {
    width: '100%',
    maxWidth: '100%',
    gap: 10,
  },
  auditFilterHeaderRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    width: '100%',
    maxWidth: '100%',
    columnGap: 8,
    rowGap: 6,
  },
  auditFilterToggle: {
    marginLeft: 'auto',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: '#f1f5f9',
  },
  auditFilterToggleText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#334155',
  },
  auditGroupsWrapper: {
    width: '100%',
    maxWidth: '100%',
    gap: 8,
    paddingTop: 4,
  },
  auditCategoryRow: {
    width: '100%',
    maxWidth: '100%',
    gap: 4,
  },
  auditCategoryLabel: {
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    color: '#94a3b8',
  },
  auditFilterGroup: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    width: '100%',
    maxWidth: '100%',
    columnGap: 6,
    rowGap: 6,
  },
  entityBadgeContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    width: '100%',
    maxWidth: '100%',
  },
  entityTableBadge: {
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  entityTableBadgeText: {
    color: '#334155',
    fontSize: 13,
    fontWeight: '500',
  },
  entityTableBadgeHighlight: {
    color: '#1c576d',
    fontWeight: '700',
  },
  storageEngineBadge: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#b4edf4',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    maxWidth: '100%',
  },
  storageEngineLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  storageEngineValue: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1c576d',
  },
  filterPill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
  },
  filterPillActive: {
    backgroundColor: '#334155',
    borderColor: '#334155',
  },
  filterPillText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748b',
  },
  filterPillTextActive: {
    color: '#ffffff',
  },
  loadingContainer: {
    padding: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingText: {
    marginTop: 10,
    color: '#64748b',
    fontSize: 14,
  },
  emptyContainer: {
    padding: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#334155',
  },
  emptySubtitle: {
    fontSize: 13,
    color: '#94a3b8',
    marginTop: 4,
  },
  tableContainer: {
    gap: 12,
  },
  userRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 10,
    backgroundColor: '#ffffff',
  },
  userRowSuspended: {
    backgroundColor: '#f2fafb',
    borderColor: '#cbd5e1',
    opacity: 0.85,
  },
  userInfoCol: {
    flex: 2,
    minWidth: 200,
    maxWidth: '100%',
  },
  userEmailRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    marginBottom: 6,
  },
  userEmail: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
    flexShrink: 1,
    maxWidth: '100%',
  },
  textMuted: {
    color: '#64748b',
  },
  selfBadge: {
    backgroundColor: '#d0f3f8',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  selfBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#1c576d',
  },
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginVertical: 4,
  },
  badgePill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  badgePillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  badgeActive: {
    backgroundColor: '#f0fdf4',
    borderColor: '#bbf7d0',
  },
  badgeActiveText: {
    color: '#15803d',
    fontSize: 11,
    fontWeight: '700',
  },
  badgePending: {
    backgroundColor: '#fefce8',
    borderColor: '#fef08a',
  },
  badgePendingText: {
    color: '#a16207',
    fontSize: 11,
    fontWeight: '700',
  },
  badgeSuspended: {
    backgroundColor: '#f1f5f9',
    borderColor: '#cbd5e1',
  },
  badgeSuspendedText: {
    color: '#475569',
    fontSize: 11,
    fontWeight: '700',
  },
  badgeLocked: {
    backgroundColor: '#fee2e2',
    borderColor: '#fca5a5',
  },
  badgeLockedText: {
    color: '#b91c1c',
    fontSize: 11,
    fontWeight: '700',
  },
  badgeSecurity: {
    backgroundColor: '#e6f8fa',
    borderColor: '#b4edf4',
  },
  badgeSecurityText: {
    color: '#1c576d',
    fontSize: 11,
    fontWeight: '700',
  },
  badgeGoogle: {
    backgroundColor: '#f5f3ff',
    borderColor: '#ddd6fe',
  },
  badgeGoogleText: {
    color: '#6d28d9',
    fontSize: 11,
    fontWeight: '700',
  },
  userMeta: {
    fontSize: 12,
    color: '#94a3b8',
    marginTop: 4,
  },
  roleCol: {
    flex: 1,
    minWidth: 150,
    maxWidth: '100%',
  },
  colLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748b',
    marginBottom: 4,
  },
  miniRoleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
  },
  miniRolePill: {
    flex: 1,
    minWidth: 72,
    paddingVertical: 5,
    paddingHorizontal: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    alignItems: 'center',
  },
  miniRolePillActive: {
    backgroundColor: '#334155',
    borderColor: '#334155',
  },
  miniRoleText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#64748b',
  },
  miniRoleTextActive: {
    color: '#ffffff',
  },
  actionCol: {
    flex: 1.5,
    minWidth: 200,
    maxWidth: '100%',
    alignItems: 'flex-end',
  },
  busyContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
  },
  busyText: {
    fontSize: 12,
    color: '#1c576d',
    fontWeight: '600',
  },
  actionButtonsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    justifyContent: 'flex-end',
  },
  unlockButton: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
  },
  unlockButtonText: {
    color: '#b91c1c',
    fontSize: 11,
    fontWeight: '700',
  },
  actionBtn: {
    backgroundColor: '#f2fafb',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
  },
  actionBtnText: {
    color: '#334155',
    fontSize: 11,
    fontWeight: '600',
  },
  suspendBtn: {
    backgroundColor: '#fef2f2',
    borderColor: '#fecaca',
  },
  suspendBtnText: {
    color: '#991b1b',
    fontSize: 11,
    fontWeight: '600',
  },
  activateBtn: {
    backgroundColor: '#f0fdf4',
    borderColor: '#bbf7d0',
  },
  activateBtnText: {
    color: '#166534',
    fontSize: 11,
    fontWeight: '600',
  },
  deleteBtn: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#fca5a5',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
  },
  deleteBtnText: {
    fontSize: 12,
  },
  maintenanceRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 20,
  },
  maintenanceCol: {
    flex: 1,
    minWidth: 260,
    gap: 10,
    paddingTop: 10,
  },
  maintenanceHeading: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1e293b',
  },
  maintenanceDesc: {
    fontSize: 12,
    color: '#64748b',
    lineHeight: 18,
  },
  purgeButton: {
    backgroundColor: '#236b85',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    alignItems: 'center',
  },
  purgeButtonText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 13,
  },
  purgeResultBox: {
    backgroundColor: '#f0fdf4',
    borderWidth: 1,
    borderColor: '#86efac',
    borderRadius: 8,
    padding: 12,
    marginBottom: 16,
  },
  purgeResultText: {
    color: '#166534',
    fontWeight: '600',
    fontSize: 13,
  },
  clearButton: {
    backgroundColor: '#dc2626',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    alignItems: 'center',
  },
  clearButtonText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 13,
  },
  stagingPurgeButton: {
    backgroundColor: '#d97706',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    alignItems: 'center',
  },
  stagingPurgeButtonText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 13,
  },
  relationalClearButton: {
    backgroundColor: '#dc2626',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    alignItems: 'center',
  },
  relationalClearButtonText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 13,
  },
  fullResetButton: {
    backgroundColor: '#991b1b',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    alignItems: 'center',
  },
  fullResetButtonText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 13,
  },
  categoryGroupContainer: {
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  categoryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 16,
    gap: 12,
  },
  categoryName: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1e293b',
  },
  categoryMetaText: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
  },
  badgeMultiRun: {
    backgroundColor: '#f5f3ff',
    borderColor: '#ddd6fe',
  },
  badgeMultiRunText: {
    color: '#6d28d9',
    fontSize: 11,
    fontWeight: '600',
  },
  subRunList: {
    backgroundColor: '#f2fafb',
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
    paddingLeft: 24,
    paddingRight: 16,
    paddingVertical: 6,
  },
  subRunRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    gap: 10,
  },
  subRunTitle: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#334155',
  },
  categoryBadgeRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
    flexWrap: 'wrap',
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  badgeStagingActive: {
    backgroundColor: '#fffbeb',
    borderColor: '#fde68a',
  },
  badgeStagingText: {
    color: '#b45309',
    fontSize: 11,
    fontWeight: '600',
  },
  badgeRelationalActive: {
    backgroundColor: '#e6f8fa',
    borderColor: '#b4edf4',
  },
  badgeRelationalText: {
    color: '#1c576d',
    fontSize: 11,
    fontWeight: '600',
  },
  badgeInactive: {
    backgroundColor: '#f2fafb',
    borderColor: '#e2e8f0',
  },
  badgeInactiveText: {
    color: '#94a3b8',
    fontSize: 11,
    fontWeight: '500',
  },
  categoryActionsRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  viewReportBtn: {
    backgroundColor: '#1c576d',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 110,
  },
  viewReportBtnText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 12,
  },
  deleteStagingBtn: {
    backgroundColor: '#d97706',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 110,
  },
  deleteStagingBtnText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 12,
  },
  deleteRelationalBtn: {
    backgroundColor: '#dc2626',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 125,
  },
  deleteRelationalBtnText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 12,
  },
  auditPaginationBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    padding: 12,
    backgroundColor: '#f2fafb',
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  auditPageSizeGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  auditPageSizeLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
    marginRight: 2,
  },
  auditPageSizePill: {
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
  },
  auditPageSizePillActive: {
    backgroundColor: '#334155',
    borderColor: '#334155',
  },
  auditPageSizeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748b',
  },
  auditPageSizeTextActive: {
    color: '#ffffff',
  },
  auditPaginationButtons: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  pageButton: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
  },
  pageButtonText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  pageIndicator: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
    paddingHorizontal: 4,
  },
  disabledButton: {
    opacity: 0.5,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalContent: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 24,
    width: '100%',
    maxWidth: 480,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowOffset: { width: 0, height: 4 },
    shadowRadius: 12,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0f172a',
  },
  modalSubtitle: {
    fontSize: 13,
    color: '#64748b',
    marginTop: 4,
    marginBottom: 16,
  },
  modalActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 12,
    marginTop: 20,
  },
  modalCancelButton: {
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  modalCancelText: {
    color: '#475569',
    fontWeight: '600',
    fontSize: 13,
  },
  directoryModeWrap: {
    alignItems: 'flex-end',
    gap: 6,
  },
  directoryModeTabs: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    backgroundColor: '#f1f5f9',
    borderRadius: 8,
    padding: 3,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 4,
  },
  directoryModeTab: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  directoryModeTabActive: {
    backgroundColor: '#0f172a',
  },
  directoryModeTabText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
  },
  directoryModeTabTextActive: {
    color: '#ffffff',
  },
  sessionsActionBtn: {
    backgroundColor: '#e6f8fa',
    borderColor: '#b4edf4',
  },
  sessionsActionBtnText: {
    color: '#1c576d',
  },
  sessionFilterBanner: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    backgroundColor: '#e6f8fa',
    borderColor: '#b4edf4',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 10,
  },
  sessionFilterBannerText: {
    fontSize: 12,
    color: '#1c576d',
    flex: 1,
  },
  clearSessionFilterBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#b4edf4',
  },
  clearSessionFilterText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1c576d',
  },
  sessionBulkActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  terminateBulkBtn: {
    backgroundColor: '#dc2626',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  terminateBulkBtnText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '700',
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    backgroundColor: '#f2fafb',
    flexWrap: 'wrap',
  },
  sessionRowSelected: {
    backgroundColor: '#fef2f2',
    borderColor: '#fca5a5',
  },
  sessionSelectHit: {
    padding: 4,
  },
  sessionCheckbox: {
    width: 20,
    height: 20,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: '#94a3b8',
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sessionCheckboxChecked: {
    backgroundColor: '#dc2626',
    borderColor: '#dc2626',
  },
  sessionCheckboxTick: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '800',
  },
  sessionDeviceText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
    marginTop: 4,
  },
  sessionUaSub: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
  },
  terminateSingleBtn: {
    backgroundColor: '#fee2e2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 6,
  },
  terminateSingleBtnText: {
    color: '#b91c1c',
    fontSize: 12,
    fontWeight: '700',
  },
});
