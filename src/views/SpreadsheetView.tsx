import React, { useState, useMemo, useEffect, useRef } from 'react';
import { StyleSheet, Text, View, TextInput, ScrollView, TouchableOpacity, ActivityIndicator, Platform, Modal, KeyboardAvoidingView, useWindowDimensions } from 'react-native';
import { DynamicRecord, EXIT_OUTCOMES, getDetainees, getDetaineeDetail, getPenpalVolunteers, PenpalVolunteer, DetaineeSummary, updateDetainee, getAuthUser, getCanonicalFacilities, CanonicalFacilityOption, validateDirectEditDate, validateDirectEditAge, validateDirectEditDaysPrior } from '../services/dataService';
import { DetaineeDetailModal, DetaineeDetailRecord, buildDetentionStays } from '../components/DetaineeDetailModal';
import { DatePickerModal, DatePickerInput } from '../components/DatePicker';
import { PenpalVolunteerPicker } from '../components/PenpalVolunteerPicker';
import { FacilityPickerInput, findMatchingCanonicalFacility, isBlankOrPlaceholderFacility } from '../components/FacilityPickerInput';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';

interface SpreadsheetViewProps {
  records?: DynamicRecord[];
  refreshKey?: number;
}

const COLUMN_FIELD_MAP: Record<string, string> = {
  Name: 'name',
  'Jacket #': 'jacket_number',
  'ICE Case #': 'ice_case_number',
  Country: 'country',
  Age: 'age',
  Race: 'race',
  Sex: 'sex',
  'Book Date': 'book_date_gcj',
  'Depart Date': 'departure_date',
  'Days in GCJ': 'days_in_gcj',
  Cell: 'cell',
  'Days Prior': 'days_prior_facility',
  'Came From': 'came_from',
  'Came From Note': 'came_from_note',
  'Exit Outcome': 'exit_outcome',
  'Sent To': 'sent_to',
  'Sent To Note': 'sent_to_note',
  Agency: 'delivering_agency',
  'Returned?': 'stay_count',
  Charges: 'charges',
  'Judge Ordered': 'judge_ordered',
  'Decision Date': 'decision_date',
  'Day Wait': 'day_wait',
  'Habeas Notes': 'habeas_notes',
  Penpal: 'penpal',
  'Corr. Notes': 'note_count',
  'LocNote / Fmr. Penpal': 'loc_note'
};

const READ_ONLY_COLUMNS = new Set(['Days in GCJ', 'Day Wait', 'Returned?', 'Corr. Notes']);
const COORDINATOR_EDITABLE_COLUMNS = new Set(['Penpal', 'LocNote / Fmr. Penpal']);

function isDateColumn(colName: string): boolean {
  const lower = colName.toLowerCase();
  return lower.includes('date') || lower === 'book date' || lower === 'depart date';
}

function getColumnWidth(colName: string): number {
  switch (colName) {
    case 'Age':
    case 'Sex':
    case 'Race':
    case 'Day Wait':
    case 'Days Prior':
    case 'Days in GCJ':
    case 'Returned?':
      return 85;
    case 'Corr. Notes':
      return 95;
    case 'Jacket #':
    case 'Cell':
    case 'Book Date':
    case 'Depart Date':
    case 'Decision Date':
      return 105;
    case 'ICE Case #':
    case 'Country':
    case 'Judge Ordered':
    case 'Penpal':
      return 135;
    case 'Charges':
    case 'Habeas Notes':
      return 230;
    default:
      return 175;
  }
}

function formatCell(val: any): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number' && val > 30000 && val < 60000) {
    const excelEpoch = new Date(1899, 11, 30);
    const jsDate = new Date(excelEpoch.getTime() + val * 86400000);
    if (!isNaN(jsDate.getTime())) {
      return jsDate.toISOString().split('T')[0];
    }
  }
  return String(val);
}

const PAGE_SIZE = 100;
const DETAIL_COL_WIDTH = 80;
const FREEZE_MIN_WIDTH = 768;

const EMPTY_RECORDS: DynamicRecord[] = [];

export function SpreadsheetView({ records = EMPTY_RECORDS, refreshKey = 0 }: SpreadsheetViewProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const { width: windowWidth } = useWindowDimensions();
  const freezeLeadingCols = Platform.OS === 'web' && windowWidth >= FREEZE_MIN_WIDTH;
  const authUser = getAuthUser();
  const userRole = (authUser?.role || 'viewer').toLowerCase();
  const isFullEditor = userRole === 'admin' || userRole === 'analyst';
  const isCoordinator = userRole === 'penpal_coordinator';
  const canEditColumn = (col: string) => {
    if (READ_ONLY_COLUMNS.has(col)) return false;
    if (isFullEditor) return true;
    if (isCoordinator) return COORDINATOR_EDITABLE_COLUMNS.has(col);
    return false;
  };

  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [loadedSearchQuery, setLoadedSearchQuery] = useState('');
  const [sortField, setSortField] = useState<string | null>(null);
  const [sortAsc, setSortAsc] = useState(true);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalCount, setTotalCount] = useState<number>(0);
  const latestRequestIdRef = useRef(0);
  
  // Normalized Detainees from API
  const [normalizedDetainees, setNormalizedDetainees] = useState<DetaineeSummary[]>([]);
  const [normalizedLoading, setNormalizedLoading] = useState(false);

  // Detainee Modal state
  const [selectedDetainee, setSelectedDetainee] = useState<DetaineeDetailRecord | null>(null);
  const [modalVisible, setModalVisible] = useState(false);

  // Inline cell editing state
  const [editingCell, setEditingCell] = useState<{
    rowId: string;
    field: string;
    value: string;
    originalValue: string;
    penpalUserId?: string | null;
    originalPenpalUserId?: string | null;
    penpalMode?: 'account' | 'freetext';
    detaineeName?: string;
    confirmNewFacility?: boolean;
  } | null>(null);
  const [cellError, setCellError] = useState<string | null>(null);
  const [cellDatePickerVisible, setCellDatePickerVisible] = useState(false);
  const [savingCellKey, setSavingCellKey] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Lazy-loaded canonical facility directory for Came From / Sent To pickers
  const [canonicalFacilities, setCanonicalFacilities] = useState<CanonicalFacilityOption[]>([]);
  const [canonicalFacilitiesLoaded, setCanonicalFacilitiesLoaded] = useState(false);
  const [canonicalFacilitiesLoading, setCanonicalFacilitiesLoading] = useState(false);

  const loadCanonicalFacilities = async (force = false) => {
    if (!isFullEditor) return [];
    if (!force && canonicalFacilitiesLoaded) return canonicalFacilities;
    setCanonicalFacilitiesLoading(true);
    try {
      const list = await getCanonicalFacilities();
      setCanonicalFacilities(list);
      setCanonicalFacilitiesLoaded(true);
      return list;
    } catch {
      return [];
    } finally {
      setCanonicalFacilitiesLoading(false);
    }
  };

  // Lazy-loaded volunteer directory for Penpal cell & detail modal pickers
  const [penpalVolunteers, setPenpalVolunteers] = useState<PenpalVolunteer[]>([]);
  const [penpalVolunteersLoaded, setPenpalVolunteersLoaded] = useState(false);
  const [penpalVolunteersLoading, setPenpalVolunteersLoading] = useState(false);
  const [confirmEndPenpalCell, setConfirmEndPenpalCell] = useState(false);

  const loadPenpalVolunteers = async (force = false) => {
    if (!(isFullEditor || isCoordinator)) return [];
    if (!force && penpalVolunteersLoaded) return penpalVolunteers;
    setPenpalVolunteersLoading(true);
    try {
      const res = await getPenpalVolunteers();
      const list = res.volunteers || [];
      setPenpalVolunteers(list);
      setPenpalVolunteersLoaded(true);
      return list;
    } catch {
      return [];
    } finally {
      setPenpalVolunteersLoading(false);
    }
  };

  // Debounce search input so typing doesn't flood D1 with concurrent queries per keystroke
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setDebouncedSearchQuery('');
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Fetch normalized detainees
  const loadNormalizedDetainees = async (page = currentPage, query = debouncedSearchQuery, field = sortField, asc = sortAsc) => {
    const reqId = ++latestRequestIdRef.current;
    try {
      setNormalizedLoading(true);
      const sortBy = field ? COLUMN_FIELD_MAP[field] || field : undefined;
      const sortOrder = asc ? 'asc' : 'desc';
      const res = await getDetainees({
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
        search: query || undefined,
        sortBy,
        sortOrder
      });
      if (reqId !== latestRequestIdRef.current) return;
      const results = Array.isArray(res?.results) ? res.results : [];
      setNormalizedDetainees(results);
      setLoadedSearchQuery(query.toLowerCase().trim());
      setTotalCount(typeof res?.total === 'number' ? res.total : results.length);
    } catch {
      if (reqId !== latestRequestIdRef.current) return;
      setNormalizedDetainees([]);
      setLoadedSearchQuery(query.toLowerCase().trim());
      setTotalCount(0);
    } finally {
      if (reqId === latestRequestIdRef.current) {
        setNormalizedLoading(false);
      }
    }
  };

  useEffect(() => {
    loadNormalizedDetainees(currentPage, debouncedSearchQuery, sortField, sortAsc);
  }, [refreshKey, records, currentPage, debouncedSearchQuery, sortField, sortAsc]);

  // Normalized rows
  const activeRows = useMemo(() => {
    const list = Array.isArray(normalizedDetainees) ? normalizedDetainees : [];
    return list.map(d => ({
      id: d?.id || '',
      Name: d?.name || 'UNKNOWN',
      'Jacket #': d?.jacket_number || 'N/A',
      'ICE Case #': d?.ice_case_number || '',
      Country: d?.country || 'Unknown',
      Age: d?.age || '',
      Race: d?.race || '',
      Sex: d?.sex || '',
      'Book Date': d?.book_date_gcj || '',
      'Depart Date':
        !d?.departure_date ||
        ['present', 'today', 'ongoing', 'in custody', 'active', 'current'].includes(String(d.departure_date).trim().toLowerCase())
          ? 'In Custody'
          : d.departure_date,
      'Days in GCJ': d?.days_in_gcj != null ? String(d.days_in_gcj) : '',
      Cell: d?.cell || '',
      'Days Prior': d?.days_prior_facility != null ? String(d.days_prior_facility) : '',
      'Came From': d?.came_from || '',
      'Came From Note': d?.came_from_note || '',
      'Exit Outcome': d?.exit_outcome || '',
      'Sent To': d?.sent_to || '',
      'Sent To Note': d?.sent_to_note || '',
      Agency: d?.delivering_agency || '',
      'Returned?': d?.stay_count && d.stay_count > 1 ? `Yes (${d.stay_count}x)` : '',
      Charges: d?.charges_summary || '',
      'Judge Ordered': d?.judge_ordered || '',
      'Decision Date': d?.decision_date || '',
      'Day Wait': d?.day_wait != null ? String(d.day_wait) : '',
      'Habeas Notes': d?.habeas_notes || '',
      Penpal: d?.penpal || '',
      'Corr. Notes': String(Number(d?.note_count ?? 0)),
      'LocNote / Fmr. Penpal': d?.loc_note || '',
      __normalizedRecord: d
    }));
  }, [normalizedDetainees]);

  // Columns
  const columns = useMemo(() => {
    return [
      'Name',
      'Jacket #',
      'ICE Case #',
      'Country',
      'Age',
      'Race',
      'Sex',
      'Book Date',
      'Depart Date',
      'Days in GCJ',
      'Cell',
      'Days Prior',
      'Came From',
      'Came From Note',
      'Exit Outcome',
      'Sent To',
      'Sent To Note',
      'Agency',
      'Returned?',
      'Charges',
      'Judge Ordered',
      'Decision Date',
      'Day Wait',
      'Habeas Notes',
      'Penpal',
      'Corr. Notes',
      'LocNote / Fmr. Penpal'
    ];
  }, []);

  // Filter and sort with numeric collation
  const sortedRows = useMemo(() => {
    const list = Array.isArray(activeRows) ? activeRows : [];
    const query = searchQuery.toLowerCase().trim();
    
    // Apply instant client-side filtering only while typing / waiting for the server query.
    // Once the server response for the current query is loaded, trust the server matches
    // (which include detainee ID, previous-stay Jacket #s, and former penpals).
    let filtered = query === '' || query === loadedSearchQuery ? list : list.filter(row => {
      if (!row) return false;
      return Object.entries(row).some(([k, val]) => {
        if (k === '__normalizedRecord') return false;
        return String(val ?? '').toLowerCase().includes(query);
      });
    });

    if (!sortField) return filtered;

    const IN_CUSTODY_MARKERS = new Set(['', 'in custody', 'present', 'today', 'ongoing', 'active', 'current']);
    const getSortKey = (row: any, field: string) => {
      const raw = String(row?.[field] ?? '').trim();
      if (field === 'Depart Date' && IN_CUSTODY_MARKERS.has(raw.toLowerCase())) {
        return '9999-12-31';
      }
      return raw;
    };

    return [...filtered].sort((a, b) => {
      const valA = getSortKey(a, sortField);
      const valB = getSortKey(b, sortField);
      const cmp = valA.localeCompare(valB, undefined, { numeric: true, sensitivity: 'base' });
      return sortAsc ? cmp : -cmp;
    });
  }, [activeRows, searchQuery, loadedSearchQuery, sortField, sortAsc]);

  // Pagination calculation
  const totalPages = Math.ceil(totalCount / PAGE_SIZE) || 1;

  const paginatedRows = useMemo(() => {
    return Array.isArray(sortedRows) ? sortedRows : [];
  }, [sortedRows]);

  const handleSort = (field: string) => {
    if (sortField === field) {
      setSortAsc(!sortAsc);
    } else {
      setSortField(field);
      setSortAsc(
        field === 'Depart Date' ||
          field === 'Book Date' ||
          field === 'Decision Date' ||
          field === 'Days in GCJ' ||
          field === 'Corr. Notes'
          ? false
          : true
      );
    }
    setCurrentPage(1);
  };

  const handleSearchChange = (text: string) => {
    setSearchQuery(text);
    setCurrentPage(1);
  };

  const handleCellClick = (row: any, col: string, val: string) => {
    const cleanVal = val === '—' || val === 'In Custody' ? '' : val;
    setCellError(null);
    if (col === 'Came From' || col === 'Sent To') {
      loadCanonicalFacilities();
    }
    if (col === 'Penpal') {
      const rec: DetaineeSummary | undefined = row.__normalizedRecord;
      const currentUserId = rec?.penpal_user_id ?? null;
      const initialMode: 'account' | 'freetext' =
        isCoordinator || currentUserId
          ? 'account'
          : cleanVal
          ? 'freetext'
          : 'account';
      setConfirmEndPenpalCell(false);
      setEditingCell({
        rowId: row.id,
        field: col,
        value: cleanVal,
        originalValue: val,
        penpalUserId: currentUserId,
        originalPenpalUserId: currentUserId,
        penpalMode: initialMode,
        detaineeName: rec?.name || row.Name || undefined,
      });
      loadPenpalVolunteers().then(list => {
        if (!isCoordinator && !currentUserId && !cleanVal && list.length === 0) {
          setEditingCell(prev =>
            prev && prev.rowId === row.id && prev.field === 'Penpal'
              ? { ...prev, penpalMode: 'freetext' }
              : prev
          );
        }
      });
      return;
    }

    setEditingCell({
      rowId: row.id,
      field: col,
      value: cleanVal,
      originalValue: val,
      confirmNewFacility: false,
    });
  };

  const handleCancelCell = () => {
    setConfirmEndPenpalCell(false);
    setCellError(null);
    setEditingCell(null);
    setCellDatePickerVisible(false);
  };

  const handleSaveCell = async (opts: { clearPenpal?: boolean } = {}) => {
    if (!editingCell) return;
    setCellDatePickerVisible(false);
    const { rowId, field, value, originalValue, penpalUserId, originalPenpalUserId, penpalMode } = editingCell;
    const fieldKey = COLUMN_FIELD_MAP[field] || field;

    if (fieldKey === 'penpal') {
      let payload: Record<string, any>;
      let nextPenpalName = '';
      let nextPenpalUserId: string | null = null;

      if (opts.clearPenpal) {
        payload = { penpal: '', penpal_user_id: null };
      } else if (penpalMode === 'account') {
        if (!penpalUserId) {
          setToastMessage('⚠️ Select a registered volunteer account or switch to Free-Text mode');
          setTimeout(() => setToastMessage(null), 3500);
          return;
        }
        const matchedVol = penpalVolunteers.find(v => v.id === penpalUserId);
        nextPenpalUserId = penpalUserId;
        nextPenpalName = matchedVol?.name || value.trim();
        payload = { penpal_user_id: penpalUserId };
      } else {
        const trimmedName = value.trim();
        nextPenpalName = trimmedName;
        nextPenpalUserId = null;
        payload = { penpal: trimmedName, penpal_user_id: null };
      }

      if (
        !opts.clearPenpal &&
        nextPenpalName === (originalValue === '—' ? '' : originalValue).trim() &&
        (nextPenpalUserId ?? null) === (originalPenpalUserId ?? null)
      ) {
        setEditingCell(null);
        return;
      }

      const cellKey = `${rowId}:${field}`;
      setSavingCellKey(cellKey);
      setEditingCell(null);

      setNormalizedDetainees(prev =>
        prev.map(d => {
          if (d.id !== rowId) return d;
          return { ...d, penpal: nextPenpalName, penpal_user_id: nextPenpalUserId };
        })
      );

      try {
        await updateDetainee(rowId, payload);
        setToastMessage(
          nextPenpalName
            ? `✓ Saved Penpal${nextPenpalUserId ? ' (linked account)' : ''}`
            : '✓ Ended active penpal match'
        );
        setTimeout(() => setToastMessage(null), 2500);
        // Refresh volunteer caseload counts in background
        loadPenpalVolunteers(true);
      } catch (e: any) {
        setNormalizedDetainees(prev =>
          prev.map(d => {
            if (d.id !== rowId) return d;
            return {
              ...d,
              penpal: originalValue === '—' ? '' : originalValue,
              penpal_user_id: originalPenpalUserId ?? null,
            };
          })
        );
        setToastMessage(`⚠️ Failed to save: ${e.message}`);
        setTimeout(() => setToastMessage(null), 4000);
      } finally {
        setSavingCellKey(null);
      }
      return;
    }

    let trimmed = value.trim();
    setCellError(null);

    // Client-side validation for dates, age, days prior, and canonical facilities
    if (fieldKey === 'name' && !trimmed) {
      setCellError('Detainee name cannot be empty.');
      return;
    }
    if (fieldKey === 'book_date_gcj') {
      const err = validateDirectEditDate(trimmed, 'Book Date');
      if (err) { setCellError(err); return; }
    } else if (fieldKey === 'departure_date') {
      const err = validateDirectEditDate(trimmed, 'Departure Date', { allowCustodyWords: true });
      if (err) { setCellError(err); return; }
    } else if (fieldKey === 'decision_date') {
      const err = validateDirectEditDate(trimmed, 'Decision Date');
      if (err) { setCellError(err); return; }
    } else if (fieldKey === 'age') {
      const err = validateDirectEditAge(trimmed);
      if (err) { setCellError(err); return; }
    } else if (fieldKey === 'days_prior_facility') {
      const err = validateDirectEditDaysPrior(trimmed);
      if (err) { setCellError(err); return; }
    }

    let allowNewFacilityPayload: Record<string, boolean> = {};
    let createdNewFacility = false;
    if (fieldKey === 'came_from' || fieldKey === 'sent_to') {
      if (trimmed && /^[=+@]/.test(trimmed)) {
        setCellError('Facility name cannot start with =, +, or @.');
        return;
      }
      if (trimmed.length > 120) {
        setCellError('Facility name cannot exceed 120 characters.');
        return;
      }
      if (trimmed && !isBlankOrPlaceholderFacility(trimmed)) {
        const matched = findMatchingCanonicalFacility(trimmed, canonicalFacilities);
        if (matched) {
          trimmed = matched.name;
        } else if (!editingCell.confirmNewFacility) {
          setCellError(
            `“${trimmed}” is not an existing canonical facility. Select one from the list, put notes in ${fieldKey === 'came_from' ? 'Came From Note' : 'Sent To Note'}, or click “+ Confirm New Facility” above.`
          );
          return;
        } else {
          allowNewFacilityPayload =
            fieldKey === 'came_from' ? { allowNewCameFrom: true } : { allowNewSentTo: true };
          createdNewFacility = true;
        }
      }
    }

    if (trimmed === originalValue.trim()) {
      setEditingCell(null);
      return;
    }

    const cellKey = `${rowId}:${field}`;
    setSavingCellKey(cellKey);
    setEditingCell(null);

    // Optimistically update local normalizedDetainees state
    setNormalizedDetainees(prev =>
      prev.map(d => {
        if (d.id !== rowId) return d;
        const updated = { ...d };
        if (fieldKey === 'name') updated.name = trimmed;
        else if (fieldKey === 'jacket_number') updated.jacket_number = trimmed;
        else if (fieldKey === 'ice_case_number') updated.ice_case_number = trimmed;
        else if (fieldKey === 'country') updated.country = trimmed;
        else if (fieldKey === 'age') updated.age = trimmed;
        else if (fieldKey === 'race') updated.race = trimmed;
        else if (fieldKey === 'sex') updated.sex = trimmed;
        else if (fieldKey === 'book_date_gcj') updated.book_date_gcj = trimmed;
        else if (fieldKey === 'departure_date') updated.departure_date = trimmed;
        else if (fieldKey === 'cell') updated.cell = trimmed;
        else if (fieldKey === 'days_prior_facility') {
          const parsed = parseInt(trimmed, 10);
          updated.days_prior_facility = trimmed && !Number.isNaN(parsed) ? parsed : null;
        }
        else if (fieldKey === 'came_from') updated.came_from = trimmed;
        else if (fieldKey === 'came_from_note') updated.came_from_note = trimmed;
        else if (fieldKey === 'exit_outcome') updated.exit_outcome = trimmed;
        else if (fieldKey === 'sent_to') updated.sent_to = trimmed;
        else if (fieldKey === 'sent_to_note') updated.sent_to_note = trimmed;
        else if (fieldKey === 'delivering_agency') updated.delivering_agency = trimmed;
        else if (fieldKey === 'charges') updated.charges_summary = trimmed;
        else if (fieldKey === 'judge_ordered') updated.judge_ordered = trimmed;
        else if (fieldKey === 'decision_date') updated.decision_date = trimmed;
        else if (fieldKey === 'habeas_notes') updated.habeas_notes = trimmed;
        else if (fieldKey === 'penpal') updated.penpal = trimmed;
        else if (fieldKey === 'loc_note') updated.loc_note = trimmed;
        return updated;
      })
    );

    try {
      await updateDetainee(rowId, { [fieldKey]: trimmed, ...allowNewFacilityPayload });
      if (createdNewFacility) {
        loadCanonicalFacilities(true);
      }
      setToastMessage(`✓ Saved ${field}`);
      setTimeout(() => setToastMessage(null), 2500);
      if (fieldKey === 'book_date_gcj' || fieldKey === 'departure_date' || fieldKey === 'decision_date' || fieldKey === 'sent_to' || fieldKey === 'came_from') {
        loadNormalizedDetainees(currentPage, searchQuery, sortField, sortAsc);
      }
    } catch (e: any) {
      // Revert on failure
      setNormalizedDetainees(prev =>
        prev.map(d => {
          if (d.id !== rowId) return d;
          const reverted = { ...d };
          if (fieldKey === 'name') reverted.name = originalValue;
          else if (fieldKey === 'jacket_number') reverted.jacket_number = originalValue;
          else if (fieldKey === 'ice_case_number') reverted.ice_case_number = originalValue;
          else if (fieldKey === 'country') reverted.country = originalValue;
          else if (fieldKey === 'age') reverted.age = originalValue;
          else if (fieldKey === 'race') reverted.race = originalValue;
          else if (fieldKey === 'sex') reverted.sex = originalValue;
          else if (fieldKey === 'book_date_gcj') reverted.book_date_gcj = originalValue;
          else if (fieldKey === 'departure_date') reverted.departure_date = originalValue;
          else if (fieldKey === 'cell') reverted.cell = originalValue;
          else if (fieldKey === 'days_prior_facility') {
            const parsed = parseInt(originalValue, 10);
            reverted.days_prior_facility = originalValue && !Number.isNaN(parsed) ? parsed : null;
          }
          else if (fieldKey === 'came_from') reverted.came_from = originalValue;
          else if (fieldKey === 'came_from_note') reverted.came_from_note = originalValue;
          else if (fieldKey === 'exit_outcome') reverted.exit_outcome = originalValue;
          else if (fieldKey === 'sent_to') reverted.sent_to = originalValue;
          else if (fieldKey === 'sent_to_note') reverted.sent_to_note = originalValue;
          else if (fieldKey === 'delivering_agency') reverted.delivering_agency = originalValue;
          else if (fieldKey === 'charges') reverted.charges_summary = originalValue;
          else if (fieldKey === 'judge_ordered') reverted.judge_ordered = originalValue;
          else if (fieldKey === 'decision_date') reverted.decision_date = originalValue;
          else if (fieldKey === 'habeas_notes') reverted.habeas_notes = originalValue;
          else if (fieldKey === 'penpal') reverted.penpal = originalValue;
          else if (fieldKey === 'loc_note') reverted.loc_note = originalValue;
          return reverted;
        })
      );
      setToastMessage(`⚠️ Failed to save: ${e.message}`);
      setTimeout(() => setToastMessage(null), 4000);
    } finally {
      setSavingCellKey(null);
    }
  };

  const handleRowClick = (row: any) => {
    if (row.__normalizedRecord) {
      const d: DetaineeSummary = row.__normalizedRecord;
      const initialDetail: DetaineeDetailRecord = {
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
        duplicate_jacket_returned: d.stay_count && d.stay_count > 1 ? `Yes (${d.stay_count}x)` : undefined,
        charges: d.charges_summary ? d.charges_summary.split(';').map(c => c.trim()).filter(Boolean) : [],
        judge_ordered: d.judge_ordered,
        decision_date: d.decision_date,
        day_wait: d.day_wait != null ? String(d.day_wait) : undefined,
        notes: d.habeas_notes,
        penpal: d.penpal,
        penpal_user_id: d.penpal_user_id ?? null,
        loc_note: d.loc_note
      };
      setSelectedDetainee(initialDetail);
      setModalVisible(true);

      // Hydrate complete relational detail (facilities, legal proceedings, habeas notes, correspondence)
      if (d.id) {
        getDetaineeDetail(d.id)
          .then((full) => {
            const stays = buildDetentionStays(full.detentions, full.charges, full.legalProceedings);
            const latestStay = stays[0];
            const corrList = Array.isArray(full.correspondence) ? full.correspondence : [];
            const activeCorr = corrList.find(
              (c: any) => Number(c.is_active ?? 1) === 1 && c.penpal && String(c.penpal).trim() !== ''
            );
            const latestLocNoteCorr = corrList.find(
              (c: any) => c.loc_note && String(c.loc_note).trim() !== ''
            );
            setSelectedDetainee((prev) => {
              if (!prev || prev.id !== d.id) return prev;
              return {
                ...prev,
                stays,
                book_date_gcj: latestStay?.book_date_gcj ?? prev.book_date_gcj,
                departure_date: latestStay?.departure_date ?? prev.departure_date,
                cell: latestStay?.cell ?? prev.cell,
                days_prior_facility: latestStay?.days_prior_facility != null ? String(latestStay.days_prior_facility) : prev.days_prior_facility,
                came_from: latestStay?.came_from ?? prev.came_from,
                came_from_note: latestStay?.came_from_note ?? prev.came_from_note,
                sent_to: latestStay?.sent_to ?? prev.sent_to,
                exit_outcome: latestStay?.exit_outcome ?? prev.exit_outcome,
                sent_to_note: latestStay?.sent_to_note ?? prev.sent_to_note,
                delivering_agency: latestStay?.delivering_agency ?? prev.delivering_agency,
                charges: latestStay ? latestStay.charges : prev.charges,
                judge_ordered: latestStay?.judge_ordered ?? prev.judge_ordered,
                decision_date: latestStay?.decision_date ?? prev.decision_date,
                notes: latestStay?.notes ?? prev.notes,
                penpal: activeCorr?.penpal ?? '',
                penpal_user_id: activeCorr?.penpal_user_id ?? prev.penpal_user_id ?? null,
                loc_note: latestLocNoteCorr?.loc_note ?? prev.loc_note,
                correspondenceHistory: corrList,
                correspondenceNotes: full.correspondenceNotes || [],
                canAddCorrespondenceNote: Boolean(full.canAddCorrespondenceNote),
                canEditCorrespondence: Boolean(full.canEditCorrespondence)
              };
            });
          })
          .catch(() => {
            // Keep initial summary detail if detail fetch fails
          });
      }
      return;
    }

    const raw = row.__rawObj || {};
    const getVal = (possibleKeys: string[]): string | undefined => {
      for (const k of possibleKeys) {
        if (raw[k] !== undefined && raw[k] !== null && String(raw[k]).trim() !== '') {
          return String(raw[k]);
        }
        const lowerKey = k.toLowerCase();
        for (const [rk, rv] of Object.entries(raw)) {
          if (rk.toLowerCase().trim() === lowerKey && rv !== null && rv !== undefined && String(rv).trim() !== '') {
            return String(rv);
          }
        }
      }
      return undefined;
    };

    const chargesVal = getVal(['Charges', 'Charge', 'Offense']);
    const chargesList = chargesVal 
      ? chargesVal.split(/[;\n]/).map(s => s.trim()).filter(Boolean)
      : [];

    const detail: DetaineeDetailRecord = {
      id: row.id,
      name: getVal(['Name (From Jail Tracker)', 'Name', 'Detainee Name']),
      jacket_number: getVal(['Jacket Number', 'Jacket #', 'Jacket']),
      ice_case_number: getVal(['ICE Case Number/A#', 'ICE Case #', 'A-Number', 'Case Number']),
      age: getVal(['Age']),
      race: getVal(['Race']),
      sex: getVal(['Sex', 'Gender']),
      country: getVal(['Country', 'COO', 'Country of Origin']),
      book_date_gcj: getVal(['Book Date in GCJ', 'Book Date', 'GCJ Book Date']),
      departure_date: getVal(['Depart date (or today)', 'Depart Date', 'Release Date', 'Dep Date']),
      cell: getVal(['Cell', 'Housing']),
      days_in_gcj: getVal(['Days in GCJ', 'Days GCJ']),
      days_prior_facility: getVal(['Days Prior Facility']),
      came_from: getVal(['Came From']),
      came_from_note: getVal(['Came From Note', 'Origin Note']),
      sent_to_note: getVal(['Sent To (or note)', 'Sent To', 'Sent To Note']),
      delivering_agency: getVal(['Delivering Agency', 'Agency']),
      duplicate_jacket_returned: getVal(['Duplicate Jacket # (came back?)', 'Duplicate Jacket Returned']),
      charges: chargesList,
      judge_ordered: getVal(['Judge ordered?', 'Judge Ordered']),
      decision_date: getVal(['Decision date?', 'Decision Date']),
      day_wait: getVal(['Day wait', 'Day Wait']),
      notes: getVal(['Notes for habeas, ongoing etc', 'Notes', 'Legal Notes']),
      penpal: getVal(['Penpal', 'Pen Pal']),
      loc_note: getVal(['LocNote & Fmr. Penpal', 'Loc Note', 'Location Note']),
      rawAttributes: raw
    };

    setSelectedDetainee(detail);
    setModalVisible(true);
  };

  const startCount = sortedRows.length === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const endCount = Math.min(currentPage * PAGE_SIZE, sortedRows.length);

  return (
    <View style={styles.container}>
      {/* Toolbar & Search */}
      <View style={styles.toolbar}>
        <TextInput
          style={styles.searchInput}
          placeholder="🔍 Search entries or Detainee ID (det_...)..."
          placeholderTextColor={theme.placeholder}
          value={searchQuery}
          onChangeText={handleSearchChange}
        />
        <View style={styles.toolbarRight}>
          {normalizedLoading && <ActivityIndicator size="small" color={theme.primaryText} style={{ marginRight: 8 }} />}
          <TouchableOpacity 
            style={styles.refreshButton} 
            onPress={() => loadNormalizedDetainees()}
          >
            <Text style={styles.refreshButtonText}>🔄 Refresh</Text>
          </TouchableOpacity>
          <Text style={styles.rowCount}>
            Showing {startCount} - {endCount} of {sortedRows.length} (Total: {activeRows.length})
          </Text>
        </View>
      </View>

      {/* Inline Editing Hint Bar */}
      <View style={styles.inlineEditHintBar}>
        <Text style={styles.inlineEditHintText}>
          {isFullEditor ? (
            <>💡 Click any cell (or ✎) to open the editor. Press <Text style={{ fontWeight: 'bold' }}>Ctrl/Cmd+Enter</Text> or <Text style={{ fontWeight: 'bold' }}>Save</Text> to save. Click <Text style={{ fontWeight: 'bold' }}>View 🔍</Text> for full history.</>
          ) : isCoordinator ? (
            <>💡 Penpal Coordinator mode: click <Text style={{ fontWeight: 'bold' }}>Penpal</Text> or <Text style={{ fontWeight: 'bold' }}>LocNote / Fmr. Penpal</Text> cells to edit correspondence. You only see detainees matched to penpals in your group(s); other columns are read-only.</>
          ) : (
            <>👁️ Read-only mode. Click <Text style={{ fontWeight: 'bold' }}>View 🔍</Text> on any row to inspect the full case history.</>
          )}
        </Text>
        {toastMessage && (
          <View style={styles.toastBadge}>
            <Text style={styles.toastText}>{toastMessage}</Text>
          </View>
        )}
      </View>

      {/* Spreadsheet Table Grid */}
      {(() => {
        const tableHeader = (
          <View style={[styles.headerRow, freezeLeadingCols && styles.stickyHeaderRow]}>
            <View style={[styles.cell, styles.actionCell, freezeLeadingCols && styles.stickyHeaderCol1]}>
              <Text style={styles.headerText}>Detail</Text>
            </View>
            {columns.map((col, colIndex) => (
              <TouchableOpacity
                key={col}
                style={[
                  styles.cell,
                  styles.dataCell,
                  { width: getColumnWidth(col) },
                  freezeLeadingCols && colIndex === 0 && styles.stickyHeaderCol2
                ]}
                onPress={() => handleSort(col)}
              >
                <Text style={styles.headerText} numberOfLines={1}>
                  {col} {sortField === col ? (sortAsc ? '▲' : '▼') : ''}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        );

        const tableRows = paginatedRows.length === 0 ? (
          <View style={[styles.emptyRow, freezeLeadingCols && styles.stickyEmptyRow]}>
            <Text style={styles.emptyText}>No matching records found.</Text>
          </View>
        ) : (
          paginatedRows.map((row: any, index: number) => {
            const isEven = index % 2 === 1;
            const stickyRowBg = isEven ? styles.stickyBodyEvenBg : styles.stickyBodyOddBg;
            return (
              <View
                key={row.id || index}
                style={[styles.row, isEven && styles.evenRow]}
              >
                <TouchableOpacity
                  style={[
                    styles.cell,
                    styles.actionCell,
                    freezeLeadingCols && styles.stickyBodyCol1,
                    freezeLeadingCols && stickyRowBg
                  ]}
                  onPress={() => handleRowClick(row)}
                >
                  <Text style={styles.viewBadge}>View 🔍</Text>
                </TouchableOpacity>
                {columns.map((col, colIndex) => {
                  const isEditing = editingCell?.rowId === row.id && editingCell?.field === col;
                  const cellKey = `${row.id}:${col}`;
                  const isSaving = savingCellKey === cellKey;
                  const val = String(row[col] ?? '');
                  const colWidth = getColumnWidth(col);
                  const isFrozenSecondCol = freezeLeadingCols && colIndex === 0;

                  if (!canEditColumn(col)) {
                    return (
                      <TouchableOpacity
                        key={col}
                        style={[
                          styles.cell,
                          styles.dataCell,
                          { width: colWidth },
                          isFrozenSecondCol && styles.stickyBodyCol2,
                          isFrozenSecondCol && stickyRowBg
                        ]}
                        onPress={() => handleRowClick(row)}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.cellText} numberOfLines={2}>
                          {val || '—'}
                        </Text>
                      </TouchableOpacity>
                    );
                  }

                  return (
                    <TouchableOpacity
                      key={col}
                      style={[
                        styles.cell,
                        styles.dataCell,
                        styles.editableCell,
                        { width: colWidth },
                        isFrozenSecondCol && styles.stickyBodyCol2,
                        isFrozenSecondCol && stickyRowBg,
                        isEditing && styles.activeEditCell
                      ]}
                      onPress={() => handleCellClick(row, col, val)}
                      activeOpacity={0.7}
                    >
                      <Text style={styles.cellText} numberOfLines={2}>
                        {val || '—'}
                      </Text>
                      {isSaving ? (
                        <ActivityIndicator size="small" color={theme.primaryText} style={{ marginLeft: 4 }} />
                      ) : (
                        <Text style={styles.editPencil}>{isDateColumn(col) ? '📅' : '✎'}</Text>
                      )}
                    </TouchableOpacity>
                  );
                })}
              </View>
            );
          })
        );

        if (freezeLeadingCols) {
          return (
            <View style={styles.stickyGridViewport}>
              <View style={styles.stickyTable}>
                {tableHeader}
                {tableRows}
              </View>
            </View>
          );
        }

        return (
          <ScrollView horizontal style={styles.horizontalScrollOuter} contentContainerStyle={styles.horizontalScroll}>
            <View style={styles.table}>
              {tableHeader}
              <ScrollView style={styles.bodyScroll}>
                {tableRows}
              </ScrollView>
            </View>
          </ScrollView>
        );
      })()}

      {/* Pagination Bar */}
      <View style={styles.paginationBar}>
        <TouchableOpacity 
          style={[styles.pageButton, currentPage === 1 && styles.disabledButton]} 
          disabled={currentPage === 1}
          onPress={() => setCurrentPage(1)}
        >
          <Text style={styles.pageButtonText}>« First</Text>
        </TouchableOpacity>

        <TouchableOpacity 
          style={[styles.pageButton, currentPage === 1 && styles.disabledButton]} 
          disabled={currentPage === 1}
          onPress={() => setCurrentPage(p => Math.max(p - 1, 1))}
        >
          <Text style={styles.pageButtonText}>‹ Prev</Text>
        </TouchableOpacity>

        <Text style={styles.pageIndicator}>
          Page {currentPage} of {totalPages}
        </Text>

        <TouchableOpacity 
          style={[styles.pageButton, currentPage === totalPages && styles.disabledButton]} 
          disabled={currentPage === totalPages}
          onPress={() => setCurrentPage(p => Math.min(p + 1, totalPages))}
        >
          <Text style={styles.pageButtonText}>Next ›</Text>
        </TouchableOpacity>

        <TouchableOpacity 
          style={[styles.pageButton, currentPage === totalPages && styles.disabledButton]} 
          disabled={currentPage === totalPages}
          onPress={() => setCurrentPage(totalPages)}
        >
          <Text style={styles.pageButtonText}>Last »</Text>
        </TouchableOpacity>
      </View>

      {/* Detainee Master-Detail Modal */}
      <DetaineeDetailModal
        visible={modalVisible}
        onClose={() => setModalVisible(false)}
        detainee={selectedDetainee}
        onDetaineeUpdated={() => {
          loadNormalizedDetainees();
          if (penpalVolunteersLoaded) loadPenpalVolunteers(true);
        }}
        volunteers={penpalVolunteersLoaded ? penpalVolunteers : undefined}
        canonicalFacilities={canonicalFacilitiesLoaded ? canonicalFacilities : undefined}
        onFacilitiesChanged={() => loadCanonicalFacilities(true)}
      />

      {/* Centered Cell Editor Modal (consistent location, room for large text or volunteer picker) */}
      <Modal
        visible={!!editingCell}
        transparent
        animationType="fade"
        onRequestClose={handleCancelCell}
      >
        <KeyboardAvoidingView
          style={styles.editorBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={styles.editorDialog}>
            <Text style={styles.editorTitle}>
              {editingCell?.field === 'Penpal'
                ? `Edit Penpal${editingCell.detaineeName ? ` — ${editingCell.detaineeName}` : ''}`
                : `Edit ${editingCell?.field}`}
            </Text>

            {editingCell?.field === 'Penpal' ? (
              <View style={{ gap: 10 }}>
                <View style={styles.penpalModeRow}>
                  <TouchableOpacity
                    style={[
                      styles.penpalModePill,
                      editingCell.penpalMode === 'account' && styles.penpalModePillActive,
                    ]}
                    onPress={() =>
                      setEditingCell(prev => (prev ? { ...prev, penpalMode: 'account' } : null))
                    }
                  >
                    <Text
                      style={[
                        styles.penpalModePillText,
                        editingCell.penpalMode === 'account' && styles.penpalModePillTextActive,
                      ]}
                    >
                      Registered Volunteer Account
                    </Text>
                  </TouchableOpacity>
                  {!isCoordinator && (
                  <TouchableOpacity
                    style={[
                      styles.penpalModePill,
                      editingCell.penpalMode === 'freetext' && styles.penpalModePillActive,
                    ]}
                    onPress={() =>
                      setEditingCell(prev => (prev ? { ...prev, penpalMode: 'freetext' } : null))
                    }
                  >
                    <Text
                      style={[
                        styles.penpalModePillText,
                        editingCell.penpalMode === 'freetext' && styles.penpalModePillTextActive,
                      ]}
                    >
                      Free-Text Name
                    </Text>
                  </TouchableOpacity>
                  )}
                </View>

                {editingCell.penpalMode === 'account' ? (
                  <PenpalVolunteerPicker
                    key={`cell-penpal-${editingCell.rowId}`}
                    volunteers={penpalVolunteers}
                    selectedId={editingCell.penpalUserId || ''}
                    onSelect={id => {
                      const matched = penpalVolunteers.find(v => v.id === id);
                      setEditingCell(prev =>
                        prev
                          ? {
                              ...prev,
                              penpalUserId: id || null,
                              value: matched ? matched.name : prev.value,
                            }
                          : null
                      );
                    }}
                    presentation="inline"
                    defaultExpanded
                    defaultSort="least_active"
                    loading={penpalVolunteersLoading}
                    placeholder="Search and select a volunteer account…"
                    inlineMaxHeight={220}
                    emptyMessage={
                      isCoordinator
                        ? 'No active volunteer accounts are available in your group(s).'
                        : undefined
                    }
                  />
                ) : (
                  <TextInput
                    style={[styles.editorInput, { minHeight: 46 }]}
                    value={editingCell.value}
                    onChangeText={text =>
                      setEditingCell(prev => (prev ? { ...prev, value: text } : null))
                    }
                    placeholder="Enter penpal name (free-text)..."
                    placeholderTextColor={theme.placeholder}
                    autoFocus
                    onKeyPress={(e: any) => {
                      const ne = e?.nativeEvent;
                      if (Platform.OS === 'web' && ne?.key === 'Enter') {
                        e.preventDefault?.();
                        handleSaveCell();
                      } else if (Platform.OS === 'web' && ne?.key === 'Escape') {
                        handleCancelCell();
                      }
                    }}
                  />
                )}

                {confirmEndPenpalCell && (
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
                      Ending this match without reassigning removes this detainee from your group's roster (only an Analyst or Admin can rematch them). To keep them in your group, select another volunteer and tap Save instead.
                    </Text>
                    <View style={styles.editorButtons}>
                      <TouchableOpacity
                        style={styles.editorDangerBtn}
                        onPress={() => {
                          setConfirmEndPenpalCell(false);
                          handleSaveCell({ clearPenpal: true });
                        }}
                      >
                        <Text style={styles.editorDangerText}>Confirm End Match</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.editorCancelBtn}
                        onPress={() => setConfirmEndPenpalCell(false)}
                      >
                        <Text style={styles.editorCancelText}>Keep Match</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}

                <View style={styles.editorFooter}>
                  {Boolean(editingCell.originalValue && editingCell.originalValue !== '—') && !confirmEndPenpalCell ? (
                    <TouchableOpacity
                      style={styles.editorDangerBtn}
                      onPress={() => {
                        if (isCoordinator) {
                          setConfirmEndPenpalCell(true);
                        } else {
                          handleSaveCell({ clearPenpal: true });
                        }
                      }}
                    >
                      <Text style={styles.editorDangerText}>End Match</Text>
                    </TouchableOpacity>
                  ) : (
                    <View />
                  )}
                  <View style={styles.editorButtons}>
                    <TouchableOpacity
                      style={styles.editorCancelBtn}
                      onPress={handleCancelCell}
                      accessibilityLabel="Cancel"
                    >
                      <Text style={styles.editorCancelText}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.editorSaveBtn}
                      onPress={() => handleSaveCell()}
                      accessibilityLabel="Save"
                    >
                      <Text style={styles.editorSaveText}>Save</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            ) : editingCell?.field === 'Came From' || editingCell?.field === 'Sent To' ? (
              <View style={{ gap: 10 }}>
                <FacilityPickerInput
                  facilities={canonicalFacilities}
                  loading={canonicalFacilitiesLoading}
                  value={editingCell.value}
                  onChangeText={text => {
                    setCellError(null);
                    setEditingCell(prev => (prev ? { ...prev, value: text, confirmNewFacility: false } : null));
                  }}
                  confirmNew={Boolean(editingCell.confirmNewFacility)}
                  onConfirmNewChange={confirmed => {
                    setCellError(null);
                    setEditingCell(prev => (prev ? { ...prev, confirmNewFacility: confirmed } : null));
                  }}
                  placeholder={`Search canonical ${editingCell.field === 'Came From' ? 'origin' : 'destination'} facilities…`}
                  noteFieldHint={editingCell.field === 'Came From' ? 'Came From Note' : 'Sent To Note'}
                  autoFocus
                  defaultOpen
                  maxListHeight={220}
                  onSubmitEditing={() => handleSaveCell()}
                />
                {cellError && (
                  <View style={{ backgroundColor: theme.dangerBg, borderColor: theme.dangerBorder, borderWidth: 1, borderRadius: 8, padding: 8 }}>
                    <Text style={{ fontSize: 12, color: theme.dangerText, fontWeight: '600' }}>⚠️ {cellError}</Text>
                  </View>
                )}
                <View style={styles.editorFooter}>
                  <Text style={styles.editorCount}>Pick a canonical facility or leave blank to clear</Text>
                  <View style={styles.editorButtons}>
                    <TouchableOpacity style={styles.editorCancelBtn} onPress={handleCancelCell} accessibilityLabel="Cancel">
                      <Text style={styles.editorCancelText}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.editorSaveBtn} onPress={() => handleSaveCell()} accessibilityLabel="Save">
                      <Text style={styles.editorSaveText}>Save</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            ) : (
              <>
                {editingCell?.field === 'Exit Outcome' && (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                    {EXIT_OUTCOMES.map(opt => {
                      const active = (editingCell.value || '').trim().toLowerCase() === opt.toLowerCase();
                      return (
                        <TouchableOpacity
                          key={opt}
                          onPress={() => {
                            setCellError(null);
                            setEditingCell(prev => (prev ? { ...prev, value: active ? '' : opt } : null));
                          }}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                            borderRadius: 999,
                            borderWidth: 1,
                            borderColor: active ? theme.primary : theme.border,
                            backgroundColor: active ? theme.primary : theme.surfaceSubtle,
                          }}
                        >
                          <Text style={{ fontSize: 12, fontWeight: '600', color: active ? theme.textOnPrimary : theme.textSecondary }}>
                            {opt}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                )}
                <TextInput
                  style={[styles.editorInput, editingCell && isDateColumn(editingCell.field) && styles.inlineDateInput]}
                  value={editingCell?.value ?? ''}
                  onChangeText={text => {
                    setCellError(null);
                    setEditingCell(prev => prev ? { ...prev, value: text } : null);
                  }}
                  placeholder={editingCell && isDateColumn(editingCell.field) ? 'YYYY-MM-DD' : undefined}
                  placeholderTextColor={theme.placeholder}
                  multiline
                  textAlignVertical="top"
                  autoFocus
                  onKeyPress={(e: any) => {
                    const ne = e?.nativeEvent;
                    if (Platform.OS === 'web' && ne?.key === 'Enter' && (ne.ctrlKey || ne.metaKey)) {
                      e.preventDefault?.();
                      handleSaveCell();
                    } else if (Platform.OS === 'web' && ne?.key === 'Escape') {
                      handleCancelCell();
                    }
                  }}
                />
                {cellError && (
                  <View style={{ backgroundColor: theme.dangerBg, borderColor: theme.dangerBorder, borderWidth: 1, borderRadius: 8, padding: 8, marginTop: 8 }}>
                    <Text style={{ fontSize: 12, color: theme.dangerText, fontWeight: '600' }}>⚠️ {cellError}</Text>
                  </View>
                )}
                <View style={styles.editorFooter}>
                  <Text style={styles.editorCount}>
                    {(editingCell?.value ?? '').length} chars · Ctrl/Cmd+Enter to save
                  </Text>
                  <View style={styles.editorButtons}>
                    {editingCell && isDateColumn(editingCell.field) && (
                      <TouchableOpacity style={styles.editorCalendarBtn} onPress={() => setCellDatePickerVisible(true)} accessibilityLabel="Open calendar date picker">
                        <Text style={styles.cellCalendarIcon}>📅</Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity style={styles.editorCancelBtn} onPress={handleCancelCell} accessibilityLabel="Cancel">
                      <Text style={styles.editorCancelText}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.editorSaveBtn} onPress={() => handleSaveCell()} accessibilityLabel="Save">
                      <Text style={styles.editorSaveText}>Save</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* DatePicker Modal for Inline Cell Editing */}
      <DatePickerModal
        visible={cellDatePickerVisible}
        value={editingCell?.value || ''}
        onSelect={dateStr => {
          setEditingCell(prev => prev ? { ...prev, value: dateStr } : null);
          setCellDatePickerVisible(false);
        }}
        onClose={() => setCellDatePickerVisible(false)}
        title={editingCell ? `Select ${editingCell.field}` : 'Select Date'}
        allowClear
        onClear={() => {
          setEditingCell(prev => prev ? { ...prev, value: '' } : null);
          setCellDatePickerVisible(false);
        }}
      />
    </View>
  );
}

const baseStyles = StyleSheet.create({
  container: {
    flex: 1,
    minHeight: 0,
    backgroundColor: '#ffffff',
  },
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f1f5f9',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  filterLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
    marginRight: 10,
    textTransform: 'uppercase',
  },
  filterScroll: {
    flexDirection: 'row',
    gap: 8,
  },
  filterPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  activeFilterPill: {
    backgroundColor: '#1c576d',
    borderColor: '#1c576d',
  },
  filterPillText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  activeFilterPillText: {
    color: '#ffffff',
  },
  toolbar: {
    padding: 16,
    backgroundColor: '#f2fafb',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
  },
  toolbarRight: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
  },
  searchInput: {
    flex: 1,
    minWidth: 220,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    color: '#0f172a',
  },
  refreshButton: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
  },
  refreshButtonText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  rowCount: {
    fontSize: 12,
    color: '#64748b',
    fontWeight: '500',
  },
  horizontalScrollOuter: {
    flex: 1,
    minHeight: 0,
  },
  horizontalScroll: {
    flexGrow: 1,
  },
  stickyGridViewport: {
    flex: 1,
    minHeight: 0,
    overflow: 'auto' as any,
    position: 'relative',
  },
  stickyTable: {
    width: 'max-content' as any,
    minWidth: '100%',
  },
  table: {
    flex: 1,
    minWidth: '100%',
  },
  headerRow: {
    flexDirection: 'row',
    backgroundColor: '#1e293b',
    borderBottomWidth: 2,
    borderBottomColor: '#0f172a',
  },
  stickyHeaderRow: {
    position: 'sticky' as any,
    top: 0,
    zIndex: 4,
  },
  stickyHeaderCol1: {
    position: 'sticky' as any,
    left: 0,
    zIndex: 6,
    backgroundColor: '#1e293b',
  },
  stickyHeaderCol2: {
    position: 'sticky' as any,
    left: DETAIL_COL_WIDTH,
    zIndex: 6,
    backgroundColor: '#1e293b',
    borderRightWidth: 2,
    borderRightColor: '#475569',
    boxShadow: '4px 0 6px -2px rgba(15, 23, 42, 0.28)' as any,
  },
  stickyBodyCol1: {
    position: 'sticky' as any,
    left: 0,
    zIndex: 2,
  },
  stickyBodyCol2: {
    position: 'sticky' as any,
    left: DETAIL_COL_WIDTH,
    zIndex: 2,
    borderRightWidth: 2,
    borderRightColor: '#cbd5e1',
    boxShadow: '4px 0 6px -2px rgba(15, 23, 42, 0.14)' as any,
  },
  stickyBodyOddBg: {
    backgroundColor: '#ffffff',
  },
  stickyBodyEvenBg: {
    backgroundColor: '#f2fafb',
  },
  stickyEmptyRow: {
    position: 'sticky' as any,
    left: 0,
    alignItems: 'flex-start',
    paddingLeft: 24,
  },
  bodyScroll: {
    flex: 1,
    minHeight: 0,
  },
  row: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    backgroundColor: '#ffffff',
  },
  evenRow: {
    backgroundColor: '#f2fafb',
  },
  cell: {
    paddingVertical: 6,
    paddingHorizontal: 8,
    justifyContent: 'center',
  },
  actionCell: {
    width: DETAIL_COL_WIDTH,
    borderRightWidth: 1,
    borderRightColor: '#e2e8f0',
    alignItems: 'center',
  },
  viewBadge: {
    fontSize: 11,
    fontWeight: '600',
    color: '#1c576d',
    backgroundColor: '#e6f8fa',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  dataCell: {
    width: 180,
    borderRightWidth: 1,
    borderRightColor: '#e2e8f0',
  },
  headerText: {
    color: '#ffffff',
    fontWeight: '600',
    fontSize: 12,
  },
  cellText: {
    color: '#334155',
    fontSize: 13,
  },
  emptyRow: {
    padding: 40,
    alignItems: 'center',
  },
  emptyText: {
    color: '#94a3b8',
    fontStyle: 'italic',
  },
  paginationBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    padding: 12,
    backgroundColor: '#f2fafb',
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 12,
  },
  pageButton: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
  },
  disabledButton: {
    opacity: 0.5,
    backgroundColor: '#f1f5f9',
  },
  pageButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#334155',
  },
  pageIndicator: {
    fontSize: 13,
    fontWeight: '600',
    color: '#0f172a',
    marginHorizontal: 8,
  },
  inlineEditHintBar: {
    backgroundColor: '#e6f8fa',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#d0f3f8',
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  inlineEditHintText: {
    fontSize: 12,
    color: '#1c576d',
  },
  toastBadge: {
    backgroundColor: '#10b981',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 6,
  },
  toastText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '700',
  },
  editableCell: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  editPencil: {
    fontSize: 11,
    color: '#94a3b8',
    marginLeft: 6,
    opacity: 0.6,
  },
  activeEditCell: {
    backgroundColor: '#e6f8fa',
    borderWidth: 2,
    borderColor: '#1c576d',
    borderRadius: 4,
  },
  editorBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  editorDialog: {
    width: '100%',
    maxWidth: 720,
    maxHeight: '90%',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 16,
  },
  editorTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0f172a',
    marginBottom: 10,
  },
  editorInput: {
    minHeight: 220,
    maxHeight: 460,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    padding: 10,
    fontSize: 14,
    color: '#0f172a',
  },
  editorFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 12,
  },
  editorCount: {
    fontSize: 12,
    color: '#64748b',
  },
  editorButtons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  editorCalendarBtn: {
    paddingVertical: 8,
    paddingHorizontal: 10,
    backgroundColor: '#e6f8fa',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#b4edf4',
  },
  editorCancelBtn: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    backgroundColor: '#e2e8f0',
    borderRadius: 6,
  },
  editorCancelText: {
    color: '#334155',
    fontWeight: '600',
  },
  editorSaveBtn: {
    paddingVertical: 8,
    paddingHorizontal: 18,
    backgroundColor: '#1c576d',
    borderRadius: 6,
  },
  editorSaveText: {
    color: '#ffffff',
    fontWeight: '700',
  },
  editorDangerBtn: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    backgroundColor: '#fee2e2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    borderRadius: 6,
  },
  editorDangerText: {
    color: '#b91c1c',
    fontWeight: '700',
    fontSize: 12,
  },
  penpalModeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  penpalModePill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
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
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  penpalModePillTextActive: {
    color: '#ffffff',
  },
  editingCellContainer: {
    backgroundColor: '#ffffff',
    borderWidth: 2,
    borderColor: '#1c576d',
    borderRadius: 4,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    paddingVertical: 2,
    minWidth: 0,
    overflow: 'hidden',
  },
  inlineInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    color: '#0f172a',
    padding: 0,
    height: 28,
  },
  inlineDateInput: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    letterSpacing: -0.2,
  },
  cellCalendarBtn: {
    flexShrink: 0,
    paddingVertical: 2,
    paddingHorizontal: 4,
    marginRight: 4,
    backgroundColor: '#e6f8fa',
    borderRadius: 3,
    borderWidth: 1,
    borderColor: '#b4edf4',
  },
  cellCalendarIcon: {
    fontSize: 12,
  },
  inlineActions: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginLeft: 2,
  },
  saveActionBtn: {
    backgroundColor: '#10b981',
    borderRadius: 3,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  saveActionText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: 'bold',
  },
  cancelActionBtn: {
    backgroundColor: '#94a3b8',
    borderRadius: 3,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  cancelActionText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: 'bold',
  },
});
