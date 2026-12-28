import React, { useState, useEffect } from 'react';
import { StyleSheet, Text, TextInput, View, Modal, TouchableOpacity, ScrollView, ActivityIndicator } from 'react-native';
import { DatePickerModal } from './DatePicker';
import { PenpalVolunteerPicker } from './PenpalVolunteerPicker';
import {
  updateDetainee,
  getDetaineeDetail,
  getAuthUser,
  addCorrespondenceNote,
  setCorrespondenceNoteVisibility,
  submitChangeReport,
  getPenpalVolunteers,
  getSupportReports,
  ChangeReportField,
  CorrespondenceNote,
  PenpalSupportReport,
  PenpalVolunteer,
} from '../services/dataService';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';

export interface CorrespondenceHistoryItem {
  id?: number | string;
  penpal?: string | null;
  penpal_user_id?: string | null;
  penpal_user_name?: string | null;
  penpal_user_email?: string | null;
  loc_note?: string | null;
  is_active?: number | boolean | null;
  assigned_at?: string | null;
  ended_at?: string | null;
}

export interface DetentionStayDetail {
  id: string;
  category?: string | null;
  jacket_number?: string | null;
  book_date_gcj?: string | null;
  departure_date?: string | null;
  cell?: string | null;
  days_prior_facility?: string | number | null;
  came_from?: string | null;
  came_from_note?: string | null;
  sent_to?: string | null;
  exit_outcome?: string | null;
  sent_to_note?: string | null;
  delivering_agency?: string | null;
  charges: string[];
  judge_ordered?: string | null;
  decision_date?: string | null;
  notes?: string | null;
}

export function buildDetentionStays(
  detentions: Record<string, any>[] = [],
  charges: Record<string, any>[] = [],
  legalProceedings: Record<string, any>[] = []
): DetentionStayDetail[] {
  const chargesByStay = new Map<string, string[]>();
  for (const ch of charges || []) {
    if (!ch?.detention_id || !ch?.charge_description) continue;
    const list = chargesByStay.get(ch.detention_id) || [];
    list.push(String(ch.charge_description));
    chargesByStay.set(ch.detention_id, list);
  }

  const legalByStay = new Map<string, Record<string, any>>();
  for (const lp of legalProceedings || []) {
    if (!lp?.detention_id) continue;
    if (!legalByStay.has(lp.detention_id)) {
      legalByStay.set(lp.detention_id, lp);
    }
  }

  return (detentions || []).map((st) => {
    const legal = legalByStay.get(st.id);
    return {
      id: st.id,
      category: st.category ?? null,
      jacket_number: st.jacket_number ?? null,
      book_date_gcj: st.book_date_gcj ?? null,
      departure_date: st.departure_date ?? null,
      cell: st.cell ?? null,
      days_prior_facility: st.days_prior_facility ?? null,
      came_from: st.came_from ?? null,
      came_from_note: st.came_from_note ?? null,
      sent_to: st.sent_to ?? null,
      exit_outcome: st.exit_outcome ?? null,
      sent_to_note: st.sent_to_note ?? null,
      delivering_agency: st.delivering_agency ?? null,
      charges: chargesByStay.get(st.id) || [],
      judge_ordered: legal?.judge_ordered ?? null,
      decision_date: legal?.decision_date ?? null,
      notes: legal?.notes ?? null,
    };
  });
}

const IN_CUSTODY_DATE_MARKERS = new Set(['present', 'today', 'ongoing', 'in custody', 'active', 'current']);
function isInCustodyDateValue(val?: string | null): boolean {
  if (!val) return true;
  const trimmed = String(val).trim();
  return !trimmed || IN_CUSTODY_DATE_MARKERS.has(trimmed.toLowerCase());
}

const ISO_DATE_RE = /^(\d{4}-\d{2}-\d{2})/;

function computeDayDiff(startStr?: string | null, endStr?: string | null): string | null {
  const startMatch = startStr ? String(startStr).trim().match(ISO_DATE_RE) : null;
  if (!startMatch) return null;
  const startMs = Date.parse(`${startMatch[1]}T00:00:00Z`);
  if (Number.isNaN(startMs)) return null;

  let endIso: string;
  const endMatch = endStr ? String(endStr).trim().match(ISO_DATE_RE) : null;
  if (endMatch) {
    endIso = endMatch[1];
  } else if (endStr === undefined || endStr === null || String(endStr).trim() === '') {
    endIso = new Date().toISOString().split('T')[0];
  } else {
    return null;
  }

  const endMs = Date.parse(`${endIso}T00:00:00Z`);
  if (Number.isNaN(endMs)) return null;
  return String(Math.max(0, Math.round((endMs - startMs) / 86400000)));
}

export interface DetaineeDetailRecord {
  id?: string;
  name?: string;
  jacket_number?: string;
  ice_case_number?: string;
  age?: string;
  race?: string;
  sex?: string;
  country?: string;
  // Detentions
  book_date_gcj?: string;
  departure_date?: string;
  cell?: string;
  days_in_gcj?: string;
  days_prior_facility?: string;
  came_from?: string;
  came_from_note?: string;
  sent_to?: string;
  exit_outcome?: string;
  sent_to_note?: string;
  delivering_agency?: string;
  duplicate_jacket_returned?: string;
  initialDetentionId?: string;
  stays?: DetentionStayDetail[];
  // Charges & Legal
  charges?: string[];
  judge_ordered?: string;
  decision_date?: string;
  day_wait?: string;
  notes?: string;
  // Correspondence
  penpal?: string;
  penpal_user_id?: string | null;
  loc_note?: string;
  correspondenceHistory?: CorrespondenceHistoryItem[];
  correspondenceNotes?: CorrespondenceNote[];
  canAddCorrespondenceNote?: boolean;
  canEditCorrespondence?: boolean;
  hasActivePenpalMatch?: boolean;
  // Raw Data fallback
  rawAttributes?: Record<string, any>;
}

interface DetaineeDetailModalProps {
  visible: boolean;
  onClose: () => void;
  detainee: DetaineeDetailRecord | null;
  onDetaineeUpdated?: () => void;
  /** Optional preloaded active penpal volunteers (avoids extra network fetch when opened from PenpalCoordinatorView). */
  volunteers?: PenpalVolunteer[];
}

export function DetaineeDetailModal({ visible, onClose, detainee, onDetaineeUpdated, volunteers: propVolunteers }: DetaineeDetailModalProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const [localDates, setLocalDates] = useState<{
    book_date_gcj: string;
    departure_date: string;
    decision_date: string;
  }>({
    book_date_gcj: '',
    departure_date: '',
    decision_date: ''
  });

  const [activeDateField, setActiveDateField] = useState<null | {
    key: 'book_date_gcj' | 'departure_date' | 'decision_date';
    label: string;
  }>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [savingField, setSavingField] = useState<string | null>(null);

  // Multi-booking / stays state
  const [staysList, setStaysList] = useState<DetentionStayDetail[]>([]);
  const [selectedStayIndex, setSelectedStayIndex] = useState<number>(0);
  const userPickedStayRef = React.useRef<boolean>(false);

  const findInitialStayIndex = (stays: DetentionStayDetail[], targetId?: string): number => {
    if (!targetId || stays.length === 0) return 0;
    const found = stays.findIndex(s => s.id === targetId);
    return found >= 0 ? found : 0;
  };

  // Penpal editing, history & check-in notes state
  const [activePenpal, setActivePenpal] = useState<string>('');
  const [activePenpalUserId, setActivePenpalUserId] = useState<string | null>(null);
  const [correspondenceHistory, setCorrespondenceHistory] = useState<CorrespondenceHistoryItem[]>([]);
  const [correspondenceNotes, setCorrespondenceNotes] = useState<CorrespondenceNote[]>([]);
  const [canAddNote, setCanAddNote] = useState<boolean>(false);
  const [noteDraft, setNoteDraft] = useState<string>('');
  const [savingNote, setSavingNote] = useState<boolean>(false);
  const [pendingHideNoteId, setPendingHideNoteId] = useState<number | null>(null);
  const [hideReasonDraft, setHideReasonDraft] = useState<string>('');
  const [togglingNoteId, setTogglingNoteId] = useState<number | null>(null);
  const [showChangeReportForm, setShowChangeReportForm] = useState<boolean>(false);
  const [changeReportField, setChangeReportField] = useState<ChangeReportField>('ice_case_number');
  const [changeReportValue, setChangeReportValue] = useState<string>('');
  const [changeReportNotes, setChangeReportNotes] = useState<string>('');
  const [submittingChangeReport, setSubmittingChangeReport] = useState<boolean>(false);
  const [editingPenpal, setEditingPenpal] = useState<boolean>(false);
  const [penpalEditMode, setPenpalEditMode] = useState<'account' | 'freetext'>('account');
  const [selectedVolunteerId, setSelectedVolunteerId] = useState<string>('');
  const [penpalDraft, setPenpalDraft] = useState<string>('');
  const [confirmDisablePenpal, setConfirmDisablePenpal] = useState<boolean>(false);
  const [fetchedVolunteers, setFetchedVolunteers] = useState<PenpalVolunteer[]>([]);
  const [volunteersLoaded, setVolunteersLoaded] = useState<boolean>(false);
  const [loadingVolunteers, setLoadingVolunteers] = useState<boolean>(false);

  // Logged Commissary / Support Amounts state
  const [supportReports, setSupportReports] = useState<PenpalSupportReport[]>([]);
  const [supportTotalCents, setSupportTotalCents] = useState<number>(0);
  const [loadingSupportReports, setLoadingSupportReports] = useState<boolean>(false);

  const authUser = getAuthUser();
  const isAdmin = authUser?.role === 'admin';
  const canViewSupportReports = Boolean(authUser?.role && authUser.role !== 'viewer');
  const canEdit = authUser?.role === 'admin' || authUser?.role === 'analyst';
  const canUseFreeTextPenpal = canEdit;
  const canEditCorrespondence =
    canEdit ||
    (authUser?.role === 'penpal_coordinator' && detainee?.canEditCorrespondence !== false);
  const canSubmitChangeReport =
    Boolean(detainee?.id) &&
    !canEdit &&
    ((authUser?.role === 'penpal' &&
      Boolean(detainee?.hasActivePenpalMatch ?? detainee?.canAddCorrespondenceNote)) ||
      (authUser?.role === 'penpal_coordinator' &&
        Boolean(detainee?.canAddCorrespondenceNote ?? detainee?.hasActivePenpalMatch ?? true)));

  const availableVolunteers = propVolunteers !== undefined ? propVolunteers : fetchedVolunteers;

  useEffect(() => {
    if (detainee) {
      const nextStays = Array.isArray(detainee.stays) ? detainee.stays : [];
      const initialIdx = findInitialStayIndex(nextStays, detainee.initialDetentionId);
      userPickedStayRef.current = false;
      setStaysList(nextStays);
      setSelectedStayIndex(initialIdx);
      const initialStay = nextStays[initialIdx];
      setLocalDates({
        book_date_gcj: initialStay?.book_date_gcj || detainee.book_date_gcj || '',
        departure_date: initialStay ? (initialStay.departure_date || '') : (detainee.departure_date || ''),
        decision_date: initialStay ? (initialStay.decision_date || '') : (detainee.decision_date || '')
      });
      setActivePenpal(detainee.penpal || '');
      setConfirmDisablePenpal(false);
      const initialActiveRow = Array.isArray(detainee.correspondenceHistory)
        ? detainee.correspondenceHistory.find(
            c => Number(c.is_active ?? 1) === 1 && c.penpal && String(c.penpal).trim() !== ''
          )
        : undefined;
      setActivePenpalUserId(initialActiveRow?.penpal_user_id ?? detainee.penpal_user_id ?? null);
      setCorrespondenceHistory(detainee.correspondenceHistory || []);
      setCorrespondenceNotes(detainee.correspondenceNotes || []);
      setCanAddNote(
        typeof detainee.canAddCorrespondenceNote === 'boolean'
          ? detainee.canAddCorrespondenceNote
          : canEditCorrespondence
      );
      setNoteDraft('');
      setPendingHideNoteId(null);
      setHideReasonDraft('');
      setShowChangeReportForm(false);
      setChangeReportField('ice_case_number');
      setChangeReportValue('');
      setChangeReportNotes('');
      setEditingPenpal(false);
      setSelectedVolunteerId(initialActiveRow?.penpal_user_id ?? detainee.penpal_user_id ?? '');
      setPenpalDraft(detainee.penpal || '');
      setToastMessage(null);
    }
  }, [detainee?.id, detainee?.initialDetentionId]);

  // Fetch logged commissary / support amounts for this detainee when profile opens
  const supportReportsMineOnly =
    authUser?.role === 'penpal_coordinator' && detainee?.canEditCorrespondence === false;
  useEffect(() => {
    if (!visible || !detainee?.id || !canViewSupportReports) {
      setSupportReports([]);
      setSupportTotalCents(0);
      return;
    }
    let cancelled = false;
    setLoadingSupportReports(true);
    getSupportReports({
      detaineeId: detainee.id,
      mineOnly: supportReportsMineOnly || undefined,
      limit: 100,
      offset: 0,
    })
      .then(res => {
        if (cancelled) return;
        setSupportReports(res.reports || []);
        setSupportTotalCents(res.summary?.totalCents || 0);
      })
      .catch(() => {
        if (cancelled) return;
        setSupportReports([]);
        setSupportTotalCents(0);
      })
      .finally(() => {
        if (!cancelled) setLoadingSupportReports(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, detainee?.id, canViewSupportReports, supportReportsMineOnly]);

  const formatSupportCents = (cents: number) =>
    `$${(Number(cents || 0) / 100).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  // Sync hydrated stays & correspondence when async getDetaineeDetail resolves for the same detainee
  useEffect(() => {
    if (!detainee) return;
    if (Array.isArray(detainee.stays) && detainee.stays.length > 0) {
      setStaysList(detainee.stays);
      const idx = !userPickedStayRef.current && detainee.initialDetentionId
        ? findInitialStayIndex(detainee.stays, detainee.initialDetentionId)
        : (selectedStayIndex < detainee.stays.length ? selectedStayIndex : 0);
      if (idx !== selectedStayIndex) {
        setSelectedStayIndex(idx);
      }
      const st = detainee.stays[idx];
      if (st) {
        setLocalDates({
          book_date_gcj: st.book_date_gcj || '',
          departure_date: st.departure_date || '',
          decision_date: st.decision_date || ''
        });
      }
    }
    if (Array.isArray(detainee.correspondenceHistory)) {
      setCorrespondenceHistory(detainee.correspondenceHistory);
      setActivePenpal(detainee.penpal || '');
      setConfirmDisablePenpal(false);
      const hydratedActive = detainee.correspondenceHistory.find(
        c => Number(c.is_active ?? 1) === 1 && c.penpal && String(c.penpal).trim() !== ''
      );
      setActivePenpalUserId(hydratedActive?.penpal_user_id ?? detainee.penpal_user_id ?? null);
    }
    if (Array.isArray(detainee.correspondenceNotes)) {
      setCorrespondenceNotes(detainee.correspondenceNotes);
    }
    if (typeof detainee.canAddCorrespondenceNote === 'boolean') {
      setCanAddNote(detainee.canAddCorrespondenceNote);
    }
  }, [
    detainee?.stays,
    detainee?.correspondenceHistory,
    detainee?.correspondenceNotes,
    detainee?.canAddCorrespondenceNote,
    detainee?.penpal,
    detainee?.penpal_user_id
  ]);

  if (!detainee) return null;

  const activeStay: DetentionStayDetail | null =
    staysList.length > 0 ? (staysList[selectedStayIndex] || staysList[0]) : null;

  const handleSelectStay = (idx: number) => {
    userPickedStayRef.current = true;
    setSelectedStayIndex(idx);
    const st = staysList[idx];
    if (st) {
      setLocalDates({
        book_date_gcj: st.book_date_gcj || '',
        departure_date: st.departure_date || '',
        decision_date: st.decision_date || ''
      });
    }
  };

  const displayJacketNumber = activeStay ? (activeStay.jacket_number || null) : detainee.jacket_number;
  const displayCell = activeStay ? activeStay.cell : detainee.cell;
  const displayDaysPrior = activeStay
    ? (activeStay.days_prior_facility != null ? String(activeStay.days_prior_facility) : null)
    : detainee.days_prior_facility;
  const displayAgency = activeStay ? activeStay.delivering_agency : detainee.delivering_agency;
  const displayCameFrom = activeStay ? activeStay.came_from : detainee.came_from;
  const displayCameFromNote = activeStay ? activeStay.came_from_note : detainee.came_from_note;
  const displayExitOutcome = activeStay ? activeStay.exit_outcome : detainee.exit_outcome;
  const displaySentToFacility = activeStay ? activeStay.sent_to : detainee.sent_to;
  const displaySentToNote = activeStay ? activeStay.sent_to_note : detainee.sent_to_note;
  const displayCharges = activeStay ? activeStay.charges : (detainee.charges || []);
  const displayJudgeOrdered = activeStay ? activeStay.judge_ordered : detainee.judge_ordered;
  const displayNotes = activeStay ? activeStay.notes : detainee.notes;
  const displayDaysInGcj = activeStay
    ? (computeDayDiff(localDates.book_date_gcj, localDates.departure_date) ?? 'N/A')
    : (detainee.days_in_gcj || 'N/A');
  const displayDayWait = activeStay
    ? (localDates.departure_date && localDates.decision_date
        ? (computeDayDiff(localDates.decision_date, localDates.departure_date) ?? 'N/A')
        : 'N/A')
    : (detainee.day_wait || 'N/A');

  const formatShortDate = (val?: string | null) => {
    if (!val) return null;
    const s = String(val).trim();
    const match = s.match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : s;
  };

  const formatDateTime = (val?: string | null) => {
    if (!val) return null;
    const s = String(val).trim();
    if (!s) return null;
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
  };

  const disabledPenpals = correspondenceHistory.filter(
    item => Number(item.is_active ?? 1) === 0 && item.penpal && String(item.penpal).trim() !== ''
  );

  const openPenpalEditor = async () => {
    setPenpalDraft(activePenpal);
    setSelectedVolunteerId(activePenpalUserId || '');
    if (!canUseFreeTextPenpal || activePenpalUserId) {
      setPenpalEditMode('account');
    } else if (activePenpal && activePenpal.trim()) {
      setPenpalEditMode('freetext');
    } else {
      setPenpalEditMode('account');
    }
    setEditingPenpal(true);

    if (propVolunteers === undefined && canEditCorrespondence && !volunteersLoaded) {
      setLoadingVolunteers(true);
      try {
        const res = await getPenpalVolunteers();
        const list = res.volunteers || [];
        setFetchedVolunteers(list);
        setVolunteersLoaded(true);
        if (canUseFreeTextPenpal && !activePenpalUserId && !activePenpal && list.length === 0) {
          setPenpalEditMode('freetext');
        }
      } catch {
        // Fallback silently to free-text mode if volunteer directory fails to load (analysts/admins only)
        if (canUseFreeTextPenpal && !activePenpalUserId) setPenpalEditMode('freetext');
      } finally {
        setLoadingVolunteers(false);
      }
    } else if (
      canUseFreeTextPenpal &&
      propVolunteers !== undefined &&
      !activePenpalUserId &&
      !activePenpal &&
      propVolunteers.length === 0
    ) {
      setPenpalEditMode('freetext');
    }
  };

  const handleSavePenpal = async (opts: { disable?: boolean } = {}) => {
    if (!detainee.id) return;
    let payload: Record<string, any>;
    if (opts.disable) {
      payload = { penpal: '', penpal_user_id: null };
    } else if (penpalEditMode === 'account') {
      if (!selectedVolunteerId) {
        setToastMessage('⚠️ Select a registered volunteer account or switch to Free-Text mode');
        setTimeout(() => setToastMessage(null), 3500);
        return;
      }
      payload = { penpal_user_id: selectedVolunteerId };
    } else {
      payload = { penpal: penpalDraft.trim(), penpal_user_id: null };
    }

    setSavingField('penpal');
    try {
      await updateDetainee(detainee.id, payload);
      const refreshed = await getDetaineeDetail(detainee.id);
      const corrList: CorrespondenceHistoryItem[] = Array.isArray(refreshed.correspondence)
        ? (refreshed.correspondence as CorrespondenceHistoryItem[])
        : [];
      const activeRow = corrList.find(
        c => Number(c.is_active ?? 1) === 1 && c.penpal && String(c.penpal).trim() !== ''
      );
      const resolvedPenpal = activeRow?.penpal || '';
      const resolvedUserId = activeRow?.penpal_user_id ?? null;
      setActivePenpal(resolvedPenpal);
      setActivePenpalUserId(resolvedUserId);
      setCorrespondenceHistory(corrList);
      detainee.penpal = resolvedPenpal || undefined;
      detainee.penpal_user_id = resolvedUserId;
      detainee.correspondenceHistory = corrList;
      setEditingPenpal(false);
      setPenpalDraft(resolvedPenpal);
      setSelectedVolunteerId(resolvedUserId || '');
      setToastMessage(
        resolvedPenpal
          ? `✓ Penpal updated to "${resolvedPenpal}"${resolvedUserId ? ' (linked account)' : ''}`
          : '✓ Penpal match ended and moved to history'
      );
      setTimeout(() => setToastMessage(null), 3500);
      onDetaineeUpdated?.();
    } catch (e: any) {
      setToastMessage(`⚠️ Failed to update penpal: ${e.message}`);
      setTimeout(() => setToastMessage(null), 4000);
    } finally {
      setSavingField(null);
    }
  };

  const handleAddCorrespondenceNote = async () => {
    if (!detainee.id) return;
    const cleaned = noteDraft.trim();
    if (!cleaned) return;
    setSavingNote(true);
    try {
      const created = await addCorrespondenceNote(detainee.id, cleaned);
      setCorrespondenceNotes(prev => [created, ...prev]);
      detainee.correspondenceNotes = [created, ...(detainee.correspondenceNotes || [])];
      setNoteDraft('');
      setToastMessage('✓ Correspondence note logged');
      setTimeout(() => setToastMessage(null), 3500);
      onDetaineeUpdated?.();
    } catch (e: any) {
      setToastMessage(`⚠️ Failed to log note: ${e.message}`);
      setTimeout(() => setToastMessage(null), 4000);
    } finally {
      setSavingNote(false);
    }
  };

  const handleToggleNoteVisibility = async (noteId: number, hidden: boolean, reason?: string) => {
    if (!isAdmin || !detainee.id) return;
    setTogglingNoteId(noteId);
    try {
      const updated = await setCorrespondenceNoteVisibility(noteId, hidden, reason, detainee.id);
      setCorrespondenceNotes(prev => prev.map(n => (n.id === noteId ? { ...n, ...updated } : n)));
      if (Array.isArray(detainee.correspondenceNotes)) {
        detainee.correspondenceNotes = detainee.correspondenceNotes.map(n =>
          n.id === noteId ? { ...n, ...updated } : n
        );
      }
      setPendingHideNoteId(null);
      setHideReasonDraft('');
      setToastMessage(
        hidden
          ? '✓ Note hidden from all non-admin users'
          : '✓ Note unhidden and visible again'
      );
      setTimeout(() => setToastMessage(null), 3500);
      onDetaineeUpdated?.();
    } catch (e: any) {
      setToastMessage(`⚠️ Failed to update note visibility: ${e.message}`);
      setTimeout(() => setToastMessage(null), 4000);
    } finally {
      setTogglingNoteId(null);
    }
  };

  const handleSubmitModalChangeReport = async () => {
    if (!detainee.id) return;
    const cleaned = changeReportValue.trim();
    if (!cleaned) return;
    setSubmittingChangeReport(true);
    try {
      await submitChangeReport(detainee.id, {
        fieldName: changeReportField,
        proposedValue: cleaned,
        reporterNotes: changeReportNotes.trim() || undefined,
        detentionId: activeStay?.id,
      });
      setShowChangeReportForm(false);
      setChangeReportValue('');
      setChangeReportNotes('');
      setToastMessage('✓ Change report submitted for analyst/admin validation');
      setTimeout(() => setToastMessage(null), 4000);
      onDetaineeUpdated?.();
    } catch (e: any) {
      setToastMessage(`⚠️ Failed to submit report: ${e.message}`);
      setTimeout(() => setToastMessage(null), 4500);
    } finally {
      setSubmittingChangeReport(false);
    }
  };

  const handleOpenDatePicker = (key: 'book_date_gcj' | 'departure_date' | 'decision_date', label: string) => {
    if (!detainee.id) return;
    setActiveDateField({ key, label });
  };

  const handleSelectDate = async (newDateStr: string) => {
    if (!activeDateField || !detainee.id) return;
    const { key, label } = activeDateField;
    const prevDate = localDates[key];
    setActiveDateField(null);

    if (newDateStr === prevDate) return;

    // Optimistic update
    setLocalDates(prev => ({ ...prev, [key]: newDateStr }));
    setSavingField(key);

    try {
      const payload: Record<string, any> = { [key]: newDateStr };
      if (activeStay?.id) {
        payload.detention_id = activeStay.id;
      }
      await updateDetainee(detainee.id, payload);
      if (activeStay) {
        setStaysList(prev =>
          prev.map((st, idx) =>
            idx === selectedStayIndex ? { ...st, [key]: newDateStr || null } : st
          )
        );
      }
      if (selectedStayIndex === 0) {
        if (key === 'book_date_gcj') detainee.book_date_gcj = newDateStr;
        if (key === 'departure_date') detainee.departure_date = newDateStr;
        if (key === 'decision_date') detainee.decision_date = newDateStr;
      }
      
      setToastMessage(`✓ Updated ${label}`);
      setTimeout(() => setToastMessage(null), 3000);
      onDetaineeUpdated?.();
    } catch (e: any) {
      // Revert on error
      setLocalDates(prev => ({ ...prev, [key]: prevDate }));
      setToastMessage(`⚠️ Failed to update ${label}: ${e.message}`);
      setTimeout(() => setToastMessage(null), 4000);
    } finally {
      setSavingField(null);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.modalCard}>
          {/* Header */}
          <View style={styles.header}>
            <View>
              <Text style={styles.title}>{detainee.name || 'Detainee Record'}</Text>
              <Text style={styles.subtitle}>
                Jacket: {displayJacketNumber || 'N/A'} • ICE Case / A#: {detainee.ice_case_number || 'N/A'}
              </Text>
              {toastMessage && (
                <View style={styles.toastBanner}>
                  <Text style={styles.toastText}>{toastMessage}</Text>
                </View>
              )}
            </View>
            <TouchableOpacity style={styles.closeButton} onPress={onClose}>
              <Text style={styles.closeButtonText}>✕</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body}>
            {/* Core Profile */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>👤 Core Demographics & Identity</Text>
              <View style={styles.grid}>
                <View style={styles.field}>
                  <Text style={styles.label}>Country of Origin</Text>
                  <Text style={styles.value}>{detainee.country || 'Unknown'}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Age</Text>
                  <Text style={styles.value}>{detainee.age || 'N/A'}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Sex</Text>
                  <Text style={styles.value}>{detainee.sex || 'N/A'}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Race</Text>
                  <Text style={styles.value}>{detainee.race || 'N/A'}</Text>
                </View>
              </View>
            </View>

            {/* Multi-Booking / Detention Stays Switcher */}
            {staysList.length > 1 && (
              <View style={styles.staysBanner}>
                <View style={styles.staysHeaderRow}>
                  <Text style={styles.staysTitle}>
                    🗓️ All Bookings ({staysList.length} Stays Recorded)
                  </Text>
                  <Text style={styles.staysHint}>Select a stay to inspect its dates, charges & legal orders</Text>
                </View>
                <View style={styles.staysPillRow}>
                  {staysList.map((st, idx) => {
                    const stayNum = staysList.length - idx;
                    const isSelected = idx === selectedStayIndex;
                    const isCurrent = isInCustodyDateValue(st.departure_date);
                    return (
                      <TouchableOpacity
                        key={st.id}
                        style={[styles.stayPill, isSelected && styles.stayPillActive]}
                        onPress={() => handleSelectStay(idx)}
                      >
                        <Text style={[styles.stayPillTitle, isSelected && styles.stayPillTitleActive]}>
                          Stay #{stayNum}{idx === 0 ? ' (Latest)' : ''}{st.jacket_number ? ` • Jkt ${st.jacket_number}` : ''}
                        </Text>
                        <Text style={[styles.stayPillDates, isSelected && styles.stayPillDatesActive]}>
                          {st.book_date_gcj || 'Unknown'} → {isCurrent ? 'In Custody' : st.departure_date}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            )}

            {/* Detention & Custody Info */}
            <View style={styles.section}>
              <View style={styles.sectionTitleRow}>
                <Text style={styles.sectionTitle}>
                  🏢 Detention & Facility History
                  {staysList.length > 1 ? ` — Stay #${staysList.length - selectedStayIndex} of ${staysList.length}` : ''}
                </Text>
                {staysList.length === 1 && (
                  <View style={styles.singleStayPill}>
                    <Text style={styles.singleStayPillText}>1 Booking</Text>
                  </View>
                )}
              </View>
              <View style={styles.grid}>
                <View style={styles.field}>
                  <View style={styles.dateLabelRow}>
                    <Text style={styles.label}>Book Date in GCJ</Text>
                    {canEdit && detainee.id && (
                      <TouchableOpacity
                        style={styles.dateEditBtn}
                        onPress={() => handleOpenDatePicker('book_date_gcj', 'Booking Date')}
                        accessibilityLabel="Change Book Date"
                      >
                        <Text style={styles.dateEditBtnText}>📅 Change</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                  <View style={styles.dateValueRow}>
                    <Text style={styles.value}>{localDates.book_date_gcj || 'N/A'}</Text>
                    {savingField === 'book_date_gcj' && <ActivityIndicator size="small" color={theme.primaryText} style={{ marginLeft: 6 }} />}
                  </View>
                </View>

                <View style={styles.field}>
                  <View style={styles.dateLabelRow}>
                    <Text style={styles.label}>Departure / Release Date</Text>
                    {canEdit && detainee.id && (
                      <TouchableOpacity
                        style={styles.dateEditBtn}
                        onPress={() => handleOpenDatePicker('departure_date', 'Departure Date')}
                        accessibilityLabel="Change Departure Date"
                      >
                        <Text style={styles.dateEditBtnText}>📅 Change</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                  <View style={styles.dateValueRow}>
                    <Text style={styles.value}>
                      {isInCustodyDateValue(localDates.departure_date) ? 'In Custody' : localDates.departure_date}
                    </Text>
                    {savingField === 'departure_date' && <ActivityIndicator size="small" color={theme.primaryText} style={{ marginLeft: 6 }} />}
                  </View>
                </View>

                <View style={styles.field}>
                  <Text style={styles.label}>Jacket Number</Text>
                  <Text style={styles.value}>{displayJacketNumber || 'N/A'}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Housing Cell</Text>
                  <Text style={styles.value}>{displayCell || 'N/A'}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Days in GCJ</Text>
                  <Text style={styles.value}>{displayDaysInGcj}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Days Prior Facility</Text>
                  <Text style={styles.value}>{displayDaysPrior || 'N/A'}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Delivering Agency</Text>
                  <Text style={styles.value}>{displayAgency || 'N/A'}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Came From</Text>
                  <Text style={styles.value}>{displayCameFrom || 'N/A'}</Text>
                </View>
                {Boolean(displayCameFromNote?.trim()) && (
                  <View style={styles.fieldFull}>
                    <Text style={styles.label}>Came From Note</Text>
                    <Text style={styles.value}>{displayCameFromNote}</Text>
                  </View>
                )}
                <View style={styles.field}>
                  <Text style={styles.label}>Exit Outcome</Text>
                  <Text style={styles.value}>{displayExitOutcome || 'N/A'}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Sent To Facility</Text>
                  <Text style={styles.value}>{displaySentToFacility || 'N/A'}</Text>
                </View>
                {Boolean(displaySentToNote?.trim()) && (
                  <View style={styles.fieldFull}>
                    <Text style={styles.label}>Sent To Note</Text>
                    <Text style={styles.value}>{displaySentToNote}</Text>
                  </View>
                )}
              </View>
            </View>

            {/* Charges */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>
                ⚖️ Charges & Offenses{staysList.length > 1 ? ` (Stay #${staysList.length - selectedStayIndex})` : ''}
              </Text>
              {displayCharges && displayCharges.length > 0 ? (
                displayCharges.map((charge, idx) => (
                  <View key={idx} style={styles.chargeItem}>
                    <Text style={styles.chargeBullet}>•</Text>
                    <Text style={styles.chargeText}>{charge}</Text>
                  </View>
                ))
              ) : (
                <Text style={styles.emptyNote}>No formal criminal or civil charges listed.</Text>
              )}
            </View>

            {/* Legal Proceedings */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>
                🏛️ Legal Proceedings & Orders{staysList.length > 1 ? ` (Stay #${staysList.length - selectedStayIndex})` : ''}
              </Text>
              <View style={styles.grid}>
                <View style={styles.field}>
                  <Text style={styles.label}>Judge Ordered?</Text>
                  <Text style={styles.value}>{displayJudgeOrdered || 'N/A'}</Text>
                </View>
                <View style={styles.field}>
                  <View style={styles.dateLabelRow}>
                    <Text style={styles.label}>Decision Date</Text>
                    {canEdit && detainee.id && (
                      <TouchableOpacity
                        style={styles.dateEditBtn}
                        onPress={() => handleOpenDatePicker('decision_date', 'Decision Date')}
                        accessibilityLabel="Change Decision Date"
                      >
                        <Text style={styles.dateEditBtnText}>📅 Change</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                  <View style={styles.dateValueRow}>
                    <Text style={styles.value}>{localDates.decision_date || 'N/A'}</Text>
                    {savingField === 'decision_date' && <ActivityIndicator size="small" color={theme.primaryText} style={{ marginLeft: 6 }} />}
                  </View>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Day Wait</Text>
                  <Text style={styles.value}>{displayDayWait}</Text>
                </View>
                <View style={styles.fieldFull}>
                  <Text style={styles.label}>Habeas / Legal Notes</Text>
                  <Text style={styles.value}>{displayNotes || 'None recorded'}</Text>
                </View>
              </View>
            </View>

            {/* Correspondence */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>✉️ Correspondence & Penpals</Text>
              <View style={styles.grid}>
                <View style={editingPenpal ? styles.fieldFull : styles.field}>
                  <Text style={styles.label}>Matched Penpal</Text>
                  {editingPenpal ? (
                    <View style={styles.penpalEditBox}>
                      {canUseFreeTextPenpal && (
                      <View style={styles.penpalModeRow}>
                        <TouchableOpacity
                          style={[styles.penpalModePill, penpalEditMode === 'account' && styles.penpalModePillActive]}
                          onPress={() => setPenpalEditMode('account')}
                          disabled={savingField === 'penpal'}
                        >
                          <Text
                            style={[
                              styles.penpalModePillText,
                              penpalEditMode === 'account' && styles.penpalModePillTextActive,
                            ]}
                          >
                            Registered Volunteer Account
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.penpalModePill, penpalEditMode === 'freetext' && styles.penpalModePillActive]}
                          onPress={() => setPenpalEditMode('freetext')}
                          disabled={savingField === 'penpal'}
                        >
                          <Text
                            style={[
                              styles.penpalModePillText,
                              penpalEditMode === 'freetext' && styles.penpalModePillTextActive,
                            ]}
                          >
                            Free-Text Name
                          </Text>
                        </TouchableOpacity>
                      </View>
                      )}

                      {penpalEditMode === 'account' ? (
                        <PenpalVolunteerPicker
                          key={`detail-picker-${detainee.id}`}
                          volunteers={availableVolunteers}
                          selectedId={selectedVolunteerId}
                          onSelect={setSelectedVolunteerId}
                          presentation="inline"
                          defaultExpanded
                          defaultSort="least_active"
                          loading={loadingVolunteers}
                          disabled={savingField === 'penpal'}
                          placeholder="Search and select a volunteer account…"
                          inlineMaxHeight={200}
                          emptyMessage={
                            !canUseFreeTextPenpal
                              ? 'No active volunteer accounts are available in your group(s).'
                              : undefined
                          }
                        />
                      ) : (
                        <TextInput
                          style={styles.penpalInput}
                          value={penpalDraft}
                          onChangeText={setPenpalDraft}
                          placeholder="Enter penpal name..."
                          placeholderTextColor={theme.placeholder}
                          autoFocus
                        />
                      )}

                      <View style={styles.penpalActionRow}>
                        <TouchableOpacity
                          style={styles.penpalSaveBtn}
                          disabled={savingField === 'penpal'}
                          onPress={() => handleSavePenpal()}
                        >
                          {savingField === 'penpal' ? (
                            <ActivityIndicator size="small" color="#ffffff" />
                          ) : (
                            <Text style={styles.penpalSaveBtnText}>Save</Text>
                          )}
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.penpalCancelBtn}
                          disabled={savingField === 'penpal'}
                          onPress={() => {
                            setEditingPenpal(false);
                            setPenpalDraft(activePenpal);
                            setSelectedVolunteerId(activePenpalUserId || '');
                          }}
                        >
                          <Text style={styles.penpalCancelBtnText}>Cancel</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : (
                    <View style={styles.penpalValueRow}>
                      <Text style={styles.value}>{activePenpal || 'None'}</Text>
                      {Boolean(activePenpal) && (
                        <View style={activePenpalUserId ? styles.activePill : styles.legacyPill}>
                          <Text style={activePenpalUserId ? styles.activePillText : styles.legacyPillText}>
                            {activePenpalUserId ? '✓ LINKED' : 'LEGACY'}
                          </Text>
                        </View>
                      )}
                      {canEditCorrespondence && Boolean(detainee.id) && (
                        <View style={styles.penpalActionRow}>
                          <TouchableOpacity
                            style={styles.penpalEditBtn}
                            disabled={savingField === 'penpal'}
                            onPress={openPenpalEditor}
                          >
                            <Text style={styles.penpalEditBtnText}>
                              {activePenpal ? '✏️ Change' : '➕ Assign'}
                            </Text>
                          </TouchableOpacity>
                          {Boolean(activePenpal) && !confirmDisablePenpal && (
                            <TouchableOpacity
                              style={styles.penpalDisableBtn}
                              disabled={savingField === 'penpal'}
                              onPress={() => {
                                if (!canUseFreeTextPenpal) {
                                  setConfirmDisablePenpal(true);
                                } else {
                                  handleSavePenpal({ disable: true });
                                }
                              }}
                            >
                              <Text style={styles.penpalDisableBtnText}>Disable</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      )}
                    </View>
                  )}
                  {confirmDisablePenpal && !editingPenpal && (
                    <View
                      style={{
                        marginTop: 8,
                        padding: 10,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: theme.warningBorder,
                        backgroundColor: theme.warningBg,
                        gap: 8,
                      }}
                    >
                      <Text style={{ fontSize: 12, color: theme.warningText, lineHeight: 17 }}>
                        Ending this match without reassigning removes this detainee from your group's roster (only an Analyst or Admin can rematch them). To keep them in your group, tap Change instead.
                      </Text>
                      <View style={styles.penpalActionRow}>
                        <TouchableOpacity
                          style={styles.penpalDisableBtn}
                          disabled={savingField === 'penpal'}
                          onPress={() => {
                            setConfirmDisablePenpal(false);
                            handleSavePenpal({ disable: true });
                          }}
                        >
                          <Text style={styles.penpalDisableBtnText}>Confirm End Match</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.penpalCancelBtn}
                          disabled={savingField === 'penpal'}
                          onPress={() => setConfirmDisablePenpal(false)}
                        >
                          <Text style={styles.penpalCancelBtnText}>Cancel</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  )}
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Location / Former Penpal Note</Text>
                  <Text style={styles.value}>{detainee.loc_note || 'None'}</Text>
                </View>
              </View>

              {disabledPenpals.length > 0 && (
                <View style={styles.historyBox}>
                  <Text style={styles.historyTitle}>
                    Former / Disabled Penpal History ({disabledPenpals.length})
                  </Text>
                  {disabledPenpals.map((entry, idx) => {
                    const start = formatShortDate(entry.assigned_at);
                    const end = formatShortDate(entry.ended_at);
                    return (
                      <View key={String(entry.id ?? idx)} style={styles.historyRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.historyPenpalName}>
                            {entry.penpal}
                            {entry.penpal_user_email ? ` (${entry.penpal_user_email})` : ''}
                          </Text>
                          {(start || end) && (
                            <Text style={styles.historyDates}>
                              {start ? `Assigned ${start}` : ''}
                              {start && end ? ' • ' : ''}
                              {end ? `Disabled ${end}` : ''}
                            </Text>
                          )}
                        </View>
                        <View style={styles.disabledPill}>
                          <Text style={styles.disabledPillText}>DISABLED</Text>
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}

              {/* Chronological Outreach & Check-In Notes */}
              {(correspondenceNotes.length > 0 || (canAddNote && Boolean(detainee.id))) && (() => {
                const hiddenNotesCount = correspondenceNotes.filter(n => Number(n.is_hidden || 0) === 1).length;
                return (
                <View style={styles.notesLogBox}>
                  <Text style={styles.notesLogTitle}>
                    Correspondence Updates & Check-In Notes ({correspondenceNotes.length}
                    {isAdmin && hiddenNotesCount > 0 ? ` • ${hiddenNotesCount} hidden` : ''})
                  </Text>

                  {canAddNote && Boolean(detainee.id) && (
                    <View style={styles.noteComposerRow}>
                      <TextInput
                        style={styles.noteComposerInput}
                        multiline
                        numberOfLines={2}
                        placeholder="Log an outreach update (e.g., letter sent, reply received, mail returned)..."
                        placeholderTextColor={theme.placeholder}
                        value={noteDraft}
                        onChangeText={setNoteDraft}
                        maxLength={2000}
                      />
                      <TouchableOpacity
                        style={[styles.noteSubmitBtn, (!noteDraft.trim() || savingNote) && { opacity: 0.5 }]}
                        disabled={!noteDraft.trim() || savingNote}
                        onPress={handleAddCorrespondenceNote}
                      >
                        <Text style={styles.noteSubmitBtnText}>{savingNote ? 'Saving...' : 'Log Note'}</Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  {correspondenceNotes.length === 0 ? (
                    <Text style={styles.notesEmptyText}>No outreach notes logged yet.</Text>
                  ) : (
                    correspondenceNotes.map((entry, idx) => {
                      const isNoteHidden = Boolean(Number(entry.is_hidden || 0));
                      const isConfirmingHide = isAdmin && pendingHideNoteId === entry.id && !isNoteHidden;
                      const isBusy = togglingNoteId === entry.id;
                      return (
                      <View
                        key={String(entry.id ?? idx)}
                        style={[styles.noteEntryRow, isNoteHidden && styles.noteEntryRowHidden]}
                      >
                        <View style={styles.noteEntryHeader}>
                          <View style={styles.noteAuthorRow}>
                            <Text style={styles.noteEntryAuthor}>
                              {entry.author_name || entry.author_email || 'Team Member'}
                            </Text>
                            {isNoteHidden && (
                              <View style={styles.hiddenNotePill}>
                                <Text style={styles.hiddenNotePillText}>🔒 HIDDEN — ADMIN ONLY</Text>
                              </View>
                            )}
                          </View>
                          <View style={styles.noteHeaderRight}>
                            <Text style={styles.noteEntryDate}>{formatDateTime(entry.created_at) || ''}</Text>
                            {isAdmin && typeof entry.id === 'number' && (
                              isNoteHidden ? (
                                <TouchableOpacity
                                  style={[styles.noteUnhideBtn, isBusy && { opacity: 0.5 }]}
                                  disabled={isBusy}
                                  onPress={() => handleToggleNoteVisibility(entry.id, false)}
                                >
                                  <Text style={styles.noteUnhideBtnText}>{isBusy ? '...' : 'Unhide'}</Text>
                                </TouchableOpacity>
                              ) : (
                                <TouchableOpacity
                                  style={[styles.noteHideBtn, isBusy && { opacity: 0.5 }]}
                                  disabled={isBusy}
                                  onPress={() => {
                                    setPendingHideNoteId(isConfirmingHide ? null : entry.id);
                                    setHideReasonDraft('');
                                  }}
                                >
                                  <Text style={styles.noteHideBtnText}>Hide</Text>
                                </TouchableOpacity>
                              )
                            )}
                          </View>
                        </View>
                        <Text style={[styles.noteEntryBody, isNoteHidden && styles.noteEntryBodyHidden]}>
                          {entry.note}
                        </Text>
                        {isNoteHidden && (
                          <Text style={styles.noteHiddenMeta}>
                            Hidden from all non-admin users
                            {entry.hidden_by_email ? ` by ${entry.hidden_by_email}` : ''}
                            {entry.hidden_at ? ` on ${formatDateTime(entry.hidden_at)}` : ''}
                            {entry.hidden_reason ? ` • Reason: ${entry.hidden_reason}` : ''}
                          </Text>
                        )}
                        {isConfirmingHide && (
                          <View style={styles.hideConfirmBox}>
                            <Text style={styles.hideConfirmLabel}>
                              Hide this note from all non-admin users (including the author)?
                            </Text>
                            <TextInput
                              style={styles.hideReasonInput}
                              placeholder="Optional moderation reason (visible to admins only)..."
                              placeholderTextColor={theme.placeholder}
                              value={hideReasonDraft}
                              onChangeText={setHideReasonDraft}
                              maxLength={500}
                            />
                            <View style={styles.hideConfirmActions}>
                              <TouchableOpacity
                                style={[styles.hideConfirmBtn, isBusy && { opacity: 0.5 }]}
                                disabled={isBusy}
                                onPress={() => handleToggleNoteVisibility(entry.id, true, hideReasonDraft)}
                              >
                                <Text style={styles.hideConfirmBtnText}>
                                  {isBusy ? 'Hiding...' : '🔒 Confirm Hide'}
                                </Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                style={styles.hideCancelBtn}
                                disabled={isBusy}
                                onPress={() => {
                                  setPendingHideNoteId(null);
                                  setHideReasonDraft('');
                                }}
                              >
                                <Text style={styles.hideCancelBtnText}>Cancel</Text>
                              </TouchableOpacity>
                            </View>
                          </View>
                        )}
                      </View>
                      );
                    })
                  )}
                </View>
                );
              })()}

              {canSubmitChangeReport && (
                <View style={styles.changeReportBox}>
                  <View style={styles.changeReportHeader}>
                    <Text style={styles.changeReportTitle}>📝 Notice an outdated A#, Country, or EOIR status?</Text>
                    <TouchableOpacity
                      style={styles.changeReportToggleBtn}
                      onPress={() => {
                        setShowChangeReportForm(prev => !prev);
                        setChangeReportValue('');
                        setChangeReportNotes('');
                      }}
                    >
                      <Text style={styles.changeReportToggleText}>
                        {showChangeReportForm ? 'Cancel' : 'Report Change'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  {showChangeReportForm && (
                    <View style={styles.changeReportForm}>
                      <View style={styles.penpalModeRow}>
                        {(
                          [
                            { key: 'ice_case_number', label: 'A# (ICE Case #)' },
                            { key: 'country', label: 'Country of Origin' },
                            { key: 'judge_ordered', label: 'EOIR Case Status' },
                          ] as const
                        ).map(opt => (
                          <TouchableOpacity
                            key={opt.key}
                            style={[
                              styles.penpalModePill,
                              changeReportField === opt.key && styles.penpalModePillActive,
                            ]}
                            onPress={() => {
                              setChangeReportField(opt.key);
                              setChangeReportValue('');
                            }}
                          >
                            <Text
                              style={[
                                styles.penpalModePillText,
                                changeReportField === opt.key && styles.penpalModePillTextActive,
                              ]}
                            >
                              {opt.label}
                            </Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                      <Text style={styles.changeReportCurrent}>
                        Current value:{' '}
                        {changeReportField === 'ice_case_number'
                          ? detainee.ice_case_number || '(Not set)'
                          : changeReportField === 'country'
                            ? detainee.country || '(Not set)'
                            : displayJudgeOrdered || '(Not set)'}
                      </Text>
                      {changeReportField === 'judge_ordered' && (
                        <View style={styles.penpalModeRow}>
                          {(['Removal', 'VolDep', 'Pending', 'No EOIR', 'Old EOIR', 'Other'] as const).map(
                            preset => (
                              <TouchableOpacity
                                key={preset}
                                style={[
                                  styles.penpalModePill,
                                  changeReportValue.trim().toLowerCase() === preset.toLowerCase() &&
                                    styles.penpalModePillActive,
                                ]}
                                onPress={() => setChangeReportValue(preset)}
                              >
                                <Text
                                  style={[
                                    styles.penpalModePillText,
                                    changeReportValue.trim().toLowerCase() === preset.toLowerCase() &&
                                      styles.penpalModePillTextActive,
                                  ]}
                                >
                                  {preset}
                                </Text>
                              </TouchableOpacity>
                            )
                          )}
                        </View>
                      )}
                      <TextInput
                        style={styles.hideReasonInput}
                        placeholder={
                          changeReportField === 'ice_case_number'
                            ? 'Reported A# (e.g., A123456789)'
                            : changeReportField === 'country'
                              ? 'Reported Country of Origin'
                              : 'Reported EOIR Case Status'
                        }
                        placeholderTextColor={theme.placeholder}
                        value={changeReportValue}
                        onChangeText={setChangeReportValue}
                        maxLength={200}
                      />
                      <TextInput
                        style={styles.hideReasonInput}
                        placeholder="Optional context/source (e.g., letter date, EOIR hotline)..."
                        placeholderTextColor={theme.placeholder}
                        value={changeReportNotes}
                        onChangeText={setChangeReportNotes}
                        maxLength={1000}
                      />
                      <View style={styles.hideConfirmActions}>
                        <TouchableOpacity
                          style={[
                            styles.changeReportSubmitBtn,
                            (!changeReportValue.trim() || submittingChangeReport) && { opacity: 0.5 },
                          ]}
                          disabled={!changeReportValue.trim() || submittingChangeReport}
                          onPress={handleSubmitModalChangeReport}
                        >
                          <Text style={styles.hideConfirmBtnText}>
                            {submittingChangeReport ? 'Submitting...' : 'Submit for Analyst Review'}
                          </Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  )}
                </View>
              )}
            </View>

            {/* Logged Commissary / Support Amounts */}
            {canViewSupportReports && (
              <View style={styles.section}>
                <View style={styles.supportSectionHeader}>
                  <Text style={[styles.sectionTitle, { marginBottom: 0 }]}>
                    {authUser?.role === 'penpal'
                      ? `💳 Your Logged Amounts (${supportReports.length})`
                      : `💳 Logged Support / Commissary Amounts (${supportReports.length})`}
                  </Text>
                  {supportReports.length > 0 && (
                    <View style={styles.supportTotalPill}>
                      <Text style={styles.supportTotalPillText}>
                        Total: {formatSupportCents(supportTotalCents)}
                      </Text>
                    </View>
                  )}
                </View>

                {loadingSupportReports ? (
                  <View style={styles.supportLoadingRow}>
                    <ActivityIndicator size="small" color={theme.primaryText} />
                    <Text style={styles.supportEmptyText}>Loading logged amounts…</Text>
                  </View>
                ) : supportReports.length === 0 ? (
                  <Text style={styles.supportEmptyText}>
                    No commissary or support amounts logged for this detainee yet.
                  </Text>
                ) : (
                  <View style={styles.supportList}>
                    {supportReports.map(rep => (
                      <View key={rep.id} style={styles.supportRow}>
                        <View style={{ flex: 1, minWidth: 160 }}>
                          <Text style={styles.supportRowTitle}>
                            {rep.product_type}
                            {rep.product_type === 'Other' && rep.product_other_detail
                              ? ` (${rep.product_other_detail})`
                              : ''}
                            {' • '}
                            {rep.report_date}
                          </Text>
                          {authUser?.role !== 'penpal' && (rep.submitted_by_name || rep.submitted_by_email) && (
                            <Text style={styles.supportRowMeta}>
                              Logged by {rep.submitted_by_name || rep.submitted_by_email}
                            </Text>
                          )}
                          {rep.notes ? <Text style={styles.supportRowNote}>{rep.notes}</Text> : null}
                        </View>
                        <View style={styles.supportAmountBadge}>
                          <Text style={styles.supportAmountBadgeText}>
                            {formatSupportCents(rep.amount_cents)}
                          </Text>
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            )}

            {/* Raw attributes preview if present */}
            {detainee.rawAttributes && Object.keys(detainee.rawAttributes).length > 0 && (
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>📋 Raw Ingested Attributes</Text>
                <View style={styles.rawBox}>
                  {Object.entries(detainee.rawAttributes).map(([k, v]) => (
                    <View key={k} style={styles.rawRow}>
                      <Text style={styles.rawKey}>{k}:</Text>
                      <Text style={styles.rawValue}>{String(v)}</Text>
                    </View>
                  ))}
                </View>
              </View>
            )}
          </ScrollView>

          {/* Date Picker Modal for editing dates */}
          <DatePickerModal
            visible={activeDateField !== null}
            value={activeDateField ? localDates[activeDateField.key] : ''}
            onSelect={handleSelectDate}
            onClose={() => setActiveDateField(null)}
            title={activeDateField ? `Set ${activeDateField.label}` : 'Select Date'}
            allowClear
            onClear={() => handleSelectDate('')}
          />

          <View style={styles.footer}>
            <TouchableOpacity style={styles.dismissButton} onPress={onClose}>
              <Text style={styles.dismissButtonText}>Close Record</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const baseStyles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    maxWidth: 700,
    width: '100%',
    maxHeight: '90%',
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 16,
    elevation: 8,
    display: 'flex',
    flexDirection: 'column',
  },
  header: {
    padding: 20,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  title: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#0f172a',
  },
  subtitle: {
    fontSize: 13,
    color: '#64748b',
    marginTop: 4,
  },
  closeButton: {
    padding: 6,
    borderRadius: 6,
    backgroundColor: '#f1f5f9',
  },
  closeButtonText: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#64748b',
  },
  body: {
    padding: 20,
  },
  section: {
    marginBottom: 20,
    backgroundColor: '#f2fafb',
    padding: 16,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#1e293b',
    marginBottom: 12,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  field: {
    flex: 1,
    minWidth: 140,
  },
  fieldFull: {
    width: '100%',
    marginTop: 4,
  },
  label: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748b',
    textTransform: 'uppercase',
    marginBottom: 2,
  },
  dateLabelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 2,
  },
  dateEditBtn: {
    paddingVertical: 2,
    paddingHorizontal: 6,
    borderRadius: 4,
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#b4edf4',
  },
  dateEditBtnText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#1c576d',
  },
  dateValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  toastBanner: {
    marginTop: 6,
    paddingVertical: 4,
    paddingHorizontal: 8,
    backgroundColor: '#ecfdf5',
    borderRadius: 4,
    borderWidth: 1,
    borderColor: '#a7f3d0',
    alignSelf: 'flex-start',
  },
  toastText: {
    fontSize: 12,
    color: '#065f46',
    fontWeight: '600',
  },
  value: {
    fontSize: 14,
    fontWeight: '500',
    color: '#0f172a',
  },
  chargeItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 6,
  },
  chargeBullet: {
    fontSize: 14,
    color: '#1c576d',
    marginRight: 6,
    fontWeight: 'bold',
  },
  chargeText: {
    fontSize: 13,
    color: '#334155',
    flex: 1,
  },
  emptyNote: {
    fontSize: 13,
    color: '#94a3b8',
    fontStyle: 'italic',
  },
  rawBox: {
    backgroundColor: '#ffffff',
    padding: 10,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  rawRow: {
    flexDirection: 'row',
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#f2fafb',
  },
  rawKey: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
    width: 180,
  },
  rawValue: {
    fontSize: 12,
    color: '#0f172a',
    flex: 1,
  },
  footer: {
    padding: 16,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  dismissButton: {
    backgroundColor: '#1c576d',
    paddingVertical: 10,
    paddingHorizontal: 20,
    borderRadius: 8,
  },
  dismissButtonText: {
    color: '#ffffff',
    fontWeight: '600',
    fontSize: 14,
  },
  penpalValueRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    marginTop: 2,
  },
  penpalEditBox: {
    marginTop: 6,
    gap: 10,
  },
  penpalModeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  penpalModePill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 16,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  penpalModePillActive: {
    backgroundColor: '#1c576d',
    borderColor: '#1c576d',
  },
  penpalModePillText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  penpalModePillTextActive: {
    color: '#ffffff',
  },
  legacyPill: {
    backgroundColor: '#fffbeb',
    borderColor: '#fde68a',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  legacyPillText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#b45309',
  },
  penpalInput: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 13,
    color: '#0f172a',
    backgroundColor: '#f2fafb',
  },
  penpalActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  penpalEditBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#b4edf4',
  },
  penpalEditBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#1c576d',
  },
  penpalDisableBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
  },
  penpalDisableBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#b91c1c',
  },
  penpalSaveBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: '#1c576d',
  },
  penpalSaveBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#ffffff',
  },
  penpalCancelBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: '#f1f5f9',
  },
  penpalCancelBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  activePill: {
    backgroundColor: '#dcfce7',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  activePillText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#166534',
  },
  historyBox: {
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    gap: 6,
  },
  historyTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748b',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: '#f2fafb',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  historyPenpalName: {
    fontSize: 13,
    fontWeight: '600',
    color: '#475569',
  },
  historyDates: {
    fontSize: 11,
    color: '#94a3b8',
    marginTop: 2,
  },
  disabledPill: {
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  disabledPillText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#64748b',
  },
  staysBanner: {
    backgroundColor: '#f5f3ff',
    borderWidth: 1,
    borderColor: '#ddd6fe',
    borderRadius: 10,
    padding: 12,
    marginBottom: 16,
  },
  staysHeaderRow: {
    marginBottom: 8,
  },
  staysTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#5b21b6',
  },
  staysHint: {
    fontSize: 11,
    color: '#6d28d9',
    marginTop: 2,
  },
  staysPillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  stayPill: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  stayPillActive: {
    backgroundColor: '#5b21b6',
    borderColor: '#5b21b6',
  },
  stayPillTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1e293b',
  },
  stayPillTitleActive: {
    color: '#ffffff',
  },
  stayPillDates: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
  },
  stayPillDatesActive: {
    color: '#ede9fe',
  },
  sectionTitleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  singleStayPill: {
    backgroundColor: '#f1f5f9',
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  singleStayPillText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#64748b',
  },
  notesLogBox: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    gap: 8,
  },
  notesLogTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  noteComposerRow: {
    gap: 8,
  },
  noteComposerInput: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    padding: 10,
    fontSize: 13,
    color: '#0f172a',
    minHeight: 60,
    textAlignVertical: 'top',
  },
  noteSubmitBtn: {
    alignSelf: 'flex-end',
    backgroundColor: '#15803d',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 6,
  },
  noteSubmitBtnText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '700',
  },
  notesEmptyText: {
    fontSize: 12,
    color: '#94a3b8',
    fontStyle: 'italic',
  },
  noteEntryRow: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 8,
    padding: 10,
    gap: 4,
  },
  noteEntryRowHidden: {
    backgroundColor: '#fef2f2',
    borderColor: '#fca5a5',
  },
  noteEntryHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  noteAuthorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    flexShrink: 1,
  },
  noteHeaderRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  noteEntryAuthor: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1e293b',
  },
  noteEntryDate: {
    fontSize: 11,
    color: '#64748b',
  },
  noteEntryBody: {
    fontSize: 13,
    color: '#334155',
    lineHeight: 18,
  },
  noteEntryBodyHidden: {
    color: '#7f1d1d',
  },
  hiddenNotePill: {
    backgroundColor: '#fee2e2',
    borderWidth: 1,
    borderColor: '#f87171',
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 1,
  },
  hiddenNotePillText: {
    fontSize: 9,
    fontWeight: '800',
    color: '#991b1b',
  },
  noteHideBtn: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
  },
  noteHideBtnText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#b91c1c',
  },
  noteUnhideBtn: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#a7f3d0',
  },
  noteUnhideBtnText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#065f46',
  },
  noteHiddenMeta: {
    fontSize: 11,
    color: '#991b1b',
    fontStyle: 'italic',
    marginTop: 2,
  },
  hideConfirmBox: {
    marginTop: 6,
    padding: 10,
    backgroundColor: '#fff7ed',
    borderWidth: 1,
    borderColor: '#fed7aa',
    borderRadius: 6,
    gap: 6,
  },
  hideConfirmLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#9a3412',
  },
  hideReasonInput: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    fontSize: 12,
    color: '#0f172a',
  },
  hideConfirmActions: {
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'flex-end',
  },
  hideConfirmBtn: {
    backgroundColor: '#b91c1c',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  hideConfirmBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#ffffff',
  },
  hideCancelBtn: {
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  hideCancelBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  changeReportBox: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    gap: 8,
  },
  changeReportHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  changeReportTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#92400e',
  },
  changeReportToggleBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fcd34d',
  },
  changeReportToggleText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#92400e',
  },
  changeReportForm: {
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    borderRadius: 8,
    padding: 10,
    gap: 8,
  },
  changeReportCurrent: {
    fontSize: 11,
    color: '#78350f',
    fontWeight: '600',
  },
  changeReportSubmitBtn: {
    backgroundColor: '#b45309',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  supportSectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 10,
  },
  supportTotalPill: {
    backgroundColor: '#dcfce7',
    borderWidth: 1,
    borderColor: '#86efac',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 12,
  },
  supportTotalPillText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#166534',
  },
  supportLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
  },
  supportEmptyText: {
    fontSize: 12,
    color: '#64748b',
    fontStyle: 'italic',
  },
  supportList: {
    gap: 8,
  },
  supportRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  supportRowTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
  },
  supportRowMeta: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
  },
  supportRowNote: {
    fontSize: 12,
    color: '#334155',
    marginTop: 3,
  },
  supportAmountBadge: {
    backgroundColor: '#dcfce7',
    borderWidth: 1,
    borderColor: '#86efac',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
  },
  supportAmountBadgeText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#166534',
  },
});
