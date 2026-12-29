import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
  CanonicalFacilitySummary,
  convertFacilityToOutcome,
  EXIT_OUTCOMES,
  getUnmappedDestinations,
  mergeFacilities,
  reapplyUnmappedDestinations,
  removeFacilityAlias,
  resolveUnmappedDestination,
  unmapFacility,
  UnmappedDestinationItem,
  updateFacilityCapacity,
} from '../services/dataService';
import { useTheme } from '../theme/ThemeContext';

interface DestinationCleanupModalProps {
  visible: boolean;
  onClose: () => void;
  initialTab?: 'unmapped' | 'origins' | 'facilities';
  isAdmin?: boolean;
  onChanged?: () => void | Promise<void>;
}

type FacilityChoiceMode = 'none' | 'existing' | 'new';

type ActiveFacilityAction =
  | { type: 'capacity'; facility: CanonicalFacilitySummary }
  | { type: 'merge'; facility: CanonicalFacilitySummary }
  | { type: 'convert'; facility: CanonicalFacilitySummary }
  | { type: 'unmap'; facility: CanonicalFacilitySummary }
  | { type: 'remove_alias'; facility: CanonicalFacilitySummary; alias: string }
  | null;

interface SuggestedFacilityMatch {
  facility: CanonicalFacilitySummary;
  matchedTerm: string;
  extractedNote: string;
  detectedOutcome: string | null;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectOutcomeHint(text: string): string | null {
  const val = text.trim();
  if (!val) return null;
  if (/\b(released?|bond(?:ed)?(?:\s+out)?|ror|isap|parol(?:ed|e)|osup|order of supervision)\b/i.test(val)) {
    return 'Released / Bond';
  }
  if (/\b(vol(?:untary)?\s*dep(?:arture)?|voldep)\b/i.test(val)) {
    return 'Voluntary Departure';
  }
  if (/\b(remov(?:ed|al)|deport(?:ed|ation)|repatriat(?:ed|ion)|expell?ed)\b/i.test(val)) {
    return 'Removed / Deported';
  }
  return null;
}

const US_STATE_CODES_UI = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA',
  'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD',
  'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
  'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC',
  'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
  'DC', 'PR', 'VI', 'GU', 'AS', 'MP',
]);

const US_STATE_NAMES_UI = new Set([
  'alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado', 'connecticut',
  'delaware', 'florida', 'georgia', 'hawaii', 'idaho', 'illinois', 'indiana', 'iowa',
  'kansas', 'kentucky', 'louisiana', 'maine', 'maryland', 'massachusetts', 'michigan',
  'minnesota', 'mississippi', 'missouri', 'montana', 'nebraska', 'nevada', 'new hampshire',
  'new jersey', 'new mexico', 'new york', 'north carolina', 'north dakota', 'ohio',
  'oklahoma', 'oregon', 'pennsylvania', 'rhode island', 'south carolina', 'south dakota',
  'tennessee', 'texas', 'utah', 'vermont', 'virginia', 'washington', 'west virginia',
  'wisconsin', 'wyoming', 'district of columbia', 'puerto rico',
]);

function isUsStateToken(raw: string): boolean {
  const cleaned = raw.replace(/\.$/, '').trim();
  if (!cleaned) return false;
  if (cleaned.length === 2) return US_STATE_CODES_UI.has(cleaned.toUpperCase());
  return US_STATE_NAMES_UI.has(cleaned.toLowerCase());
}

function isCityStateString(raw: string): boolean {
  const m = raw.trim().match(/^([^,;\-–—:()/]+?)\s*,\s*([A-Za-z]{2}\.?|[A-Za-z]+(?:\s+[A-Za-z]+)?)$/);
  return Boolean(m && m[1].trim().length >= 2 && isUsStateToken(m[2]));
}

/**
 * Strips a matched facility name/alias from a raw string to leave just the note portion.
 * Never turns a trailing US state code/name (e.g. "Alexandria, LA") into a note.
 * Example: stripTermForNote("Chase - mom called 4/12", "Chase") -> "mom called 4/12"
 */
function stripTermForNote(rawText: string, term: string): string | null {
  const trimmed = rawText.replace(/\s+/g, ' ').trim();
  const termTrimmed = term.replace(/\s+/g, ' ').trim();
  if (!trimmed || !termTrimmed) return null;

  const esc = escapeRegExp(termTrimmed);
  // Match term at whole-token boundaries (start/end, whitespace, or punctuation separators)
  const re = new RegExp(`(^|[\\s\\-–—:,;/(\\[])(?:(?:transferred|transfer|sent|moved)\\s+to\\s+)?${esc}(?=$|[\\s\\-–—:,;/)\\]])`, 'i');
  const match = re.exec(trimmed);
  if (!match) return null;

  const startIdx = match.index + match[1].length;
  const endIdx = match.index + match[0].length;
  let before = trimmed.slice(0, startIdx).trim();
  let after = trimmed.slice(endIdx).trim();

  // If `after` begins with ", <US State>" (e.g. "Alexandria, LA" or "Alexandria, LA - mom called"), strip the state qualifier too
  const trailingStateMatch = after.match(/^\s*,\s*([A-Za-z]{2}\.?|[A-Za-z]+(?:\s+[A-Za-z]+)?)(?:$|\s*[-–—:,;/]\s*(.+)$|\s*\((.+)\)\s*$)/);
  if (trailingStateMatch && isUsStateToken(trailingStateMatch[1])) {
    after = (trailingStateMatch[2] || trailingStateMatch[3] || '').trim();
  }

  // Clean dangling transfer verbs or parens left around the removed facility name
  before = before.replace(/(?:transferred|transfer|sent|moved)\s+to\s*$/i, '').replace(/[\s\-–—:,;/]+$/, '').trim();
  after = after.replace(/^[\s\-–—:,;/]+/, '').trim();
  if (before.endsWith('(') && after.startsWith(')')) {
    before = before.slice(0, -1).trim();
    after = after.slice(1).trim();
  } else if (after.startsWith('(') && after.endsWith(')')) {
    after = after.slice(1, -1).trim();
  }

  const parts = [before, after].filter(Boolean);
  const result = parts.join(' — ').replace(/^[\s\-–—:,;/]+|[\s\-–—:,;/]+$/g, '').trim();
  if (result && isUsStateToken(result)) return '';
  return result;
}

function findSuggestedFacilityMatch(
  rawText: string,
  facilities: CanonicalFacilitySummary[]
): SuggestedFacilityMatch | null {
  let best: { len: number; match: SuggestedFacilityMatch } | null = null;
  for (const fac of facilities) {
    const terms = [fac.name, ...fac.aliases].filter(t => t && t.trim().length >= 2);
    for (const term of terms) {
      const cleanTerm = term.trim();
      // For very short 2-char terms, only suggest if separated by explicit punctuation
      if (cleanTerm.length < 3) {
        const strictRe = new RegExp(`(^|[\\-–—:,;/(\\[])\\s*${escapeRegExp(cleanTerm)}\\s*($|[\\-–—:,;/)\\]])`, 'i');
        if (!strictRe.test(rawText)) continue;
      }
      const extracted = stripTermForNote(rawText, cleanTerm);
      if (extracted === null) continue;
      const len = cleanTerm.length;
      if (!best || len > best.len) {
        best = {
          len,
          match: {
            facility: fac,
            matchedTerm: cleanTerm,
            extractedNote: extracted,
            detectedOutcome: detectOutcomeHint(extracted),
          },
        };
      }
    }
  }
  return best ? best.match : null;
}

function suggestSplitAtSeparator(rawText: string): { facilityPart: string; notePart: string } | null {
  const cleaned = rawText.replace(/^(?:transferred|transfer|sent|moved)\s+to\s+/i, '').trim();

  // Never split a pure "City, ST" or "City, State" string into City + Note(ST)
  if (isCityStateString(cleaned)) {
    return null;
  }

  // Handle "City, ST - note", "City, ST (note)", "City, ST, note" while keeping "City, ST" together!
  const cityStateLead = cleaned.match(
    /^([^,;\-–—:()/]+?)\s*,\s*([A-Za-z]{2}\.?|[A-Za-z]+(?:\s+[A-Za-z]+)?)(?:\s*[-–—:,;/]\s*|\s*\()(.+)$/
  );
  if (cityStateLead && isUsStateToken(cityStateLead[2])) {
    const facPart = `${cityStateLead[1].trim()}, ${cityStateLead[2].replace(/\.$/, '').trim()}`;
    let notePart = cityStateLead[3].trim();
    if (cleaned.includes('(') && notePart.endsWith(')') && !notePart.includes('(')) {
      notePart = notePart.slice(0, -1).trim();
    }
    if (notePart) {
      return { facilityPart: facPart, notePart };
    }
  }

  const parenMatch = cleaned.match(/^([^()]{2,80}?)\s*\(([^()]+)\)\s*$/);
  if (parenMatch) {
    const inside = parenMatch[2].trim();
    // Do not split "(ST)" or "(City, ST)" location qualifiers into a note automatically
    if (isUsStateToken(inside) || isCityStateString(inside)) {
      return null;
    }
    return { facilityPart: parenMatch[1].trim(), notePart: inside };
  }

  const sepMatch = cleaned.match(/^(.{2,80}?)\s*(?:[-–—:;]|,\s+|\/)\s*(.+)$/);
  if (sepMatch) {
    const left = sepMatch[1].trim();
    const right = sepMatch[2].trim();
    if (left && right && !isUsStateToken(right)) {
      return { facilityPart: left, notePart: right };
    }
  }
  return null;
}

export function DestinationCleanupModal({
  visible,
  onClose,
  initialTab = 'unmapped',
  isAdmin = false,
  onChanged,
}: DestinationCleanupModalProps) {
  const { theme } = useTheme();
  const [tab, setTab] = useState<'unmapped' | 'origins' | 'facilities'>(initialTab);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{
    type: 'success' | 'error';
    text: string;
    jumpToTab?: 'unmapped' | 'origins';
    jumpToSearch?: string;
  } | null>(null);

  const [unmapped, setUnmapped] = useState<UnmappedDestinationItem[]>([]);
  const [totalDistinctUnmapped, setTotalDistinctUnmapped] = useState(0);
  const [totalUnmappedStays, setTotalUnmappedStays] = useState(0);
  const [unmappedOrigins, setUnmappedOrigins] = useState<UnmappedDestinationItem[]>([]);
  const [totalDistinctUnmappedOrigins, setTotalDistinctUnmappedOrigins] = useState(0);
  const [totalUnmappedOriginStays, setTotalUnmappedOriginStays] = useState(0);
  const [facilities, setFacilities] = useState<CanonicalFacilitySummary[]>([]);

  const [search, setSearch] = useState('');

  // Unified composable unmapped resolution state (shared by Unmapped Destinations & Unmapped Origins)
  const [activeRawText, setActiveRawText] = useState<string | null>(null);
  const [facilityMode, setFacilityMode] = useState<FacilityChoiceMode>('existing');
  const [selectedTargetFacId, setSelectedTargetFacId] = useState<number | null>(null);
  const [newFacilityName, setNewFacilityName] = useState('');
  const [newFacilityMaxCapacity, setNewFacilityMaxCapacity] = useState('');
  const [selectedOutcome, setSelectedOutcome] = useState<string>('Transferred');
  const [noteDraft, setNoteDraft] = useState<string>('');
  const [saveAlias, setSaveAlias] = useState<boolean>(true);
  const [aliasDraft, setAliasDraft] = useState<string>('');
  const [facPickerQuery, setFacPickerQuery] = useState('');

  // Canonical Facilities tab action state
  const [activeFacAction, setActiveFacAction] = useState<ActiveFacilityAction>(null);
  const [mergeTargetId, setMergeTargetId] = useState<number | null>(null);
  const [mergeExtractedNote, setMergeExtractedNote] = useState<string>('');
  const [mergeOutcomeOverride, setMergeOutcomeOverride] = useState<string>('');
  const [mergeSaveAlias, setMergeSaveAlias] = useState<boolean>(true);
  const [mergeAliasDraft, setMergeAliasDraft] = useState<string>('');
  const [convertOutcome, setConvertOutcome] = useState<string>('Released / Bond');
  const [convertNoteDraft, setConvertNoteDraft] = useState<string>('');
  const [unmapSentToChecked, setUnmapSentToChecked] = useState<boolean>(true);
  const [unmapCameFromChecked, setUnmapCameFromChecked] = useState<boolean>(true);
  const [capacityDraft, setCapacityDraft] = useState<string>('');

  useEffect(() => {
    if (visible) {
      setTab(initialTab);
      setBanner(null);
      setActiveRawText(null);
      setActiveFacAction(null);
    }
  }, [visible, initialTab]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getUnmappedDestinations({ limit: 150, offset: 0 });
      setUnmapped(res.unmapped || []);
      setTotalDistinctUnmapped(res.totalDistinctUnmapped || 0);
      setTotalUnmappedStays(res.totalUnmappedStays || 0);
      setUnmappedOrigins(res.unmappedOrigins || []);
      setTotalDistinctUnmappedOrigins(res.totalDistinctUnmappedOrigins || 0);
      setTotalUnmappedOriginStays(res.totalUnmappedOriginStays || 0);
      setFacilities(res.facilities || []);
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to load destination data.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (visible) {
      loadData();
    }
  }, [visible, loadData]);

  const s = useMemo(
    () =>
      StyleSheet.create({
        backdrop: { flex: 1, backgroundColor: theme.modalOverlay, justifyContent: 'center', alignItems: 'center', padding: 16 },
        card: { backgroundColor: theme.surface, borderColor: theme.border, borderWidth: 1, borderRadius: 14, width: '100%', maxWidth: 860, maxHeight: '92%', overflow: 'hidden' },
        header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, borderBottomWidth: 1, borderBottomColor: theme.border, gap: 10 },
        title: { fontSize: 17, fontWeight: '700', color: theme.textPrimary },
        subtitle: { fontSize: 12, color: theme.textMuted, marginTop: 2 },
        closeBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: theme.surfaceSubtle, borderWidth: 1, borderColor: theme.border },
        closeText: { fontSize: 13, fontWeight: '700', color: theme.textSecondary },
        tabBar: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: theme.border, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' },
        tabPill: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surfaceSubtle },
        tabPillActive: { backgroundColor: theme.primary, borderColor: theme.primary },
        tabPillText: { fontSize: 12, fontWeight: '700', color: theme.textSecondary },
        tabPillTextActive: { color: theme.textOnPrimary },
        body: { padding: 16, gap: 12 },
        input: { backgroundColor: theme.inputBg, borderColor: theme.border, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, color: theme.textPrimary, fontSize: 13 },
        bannerOk: { backgroundColor: theme.successBg, borderColor: theme.successBorder, borderWidth: 1, borderRadius: 8, padding: 10 },
        bannerOkText: { color: theme.successText, fontSize: 12, fontWeight: '600' },
        bannerErr: { backgroundColor: theme.dangerBg, borderColor: theme.dangerBorder, borderWidth: 1, borderRadius: 8, padding: 10 },
        bannerErrText: { color: theme.dangerText, fontSize: 12, fontWeight: '600' },
        itemCard: { backgroundColor: theme.surfaceSubtle, borderColor: theme.border, borderWidth: 1, borderRadius: 10, padding: 12, gap: 8 },
        itemHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
        itemTitle: { fontSize: 14, fontWeight: '700', color: theme.textPrimary, flex: 1, minWidth: 160 },
        itemMeta: { fontSize: 12, color: theme.textMuted },
        sectionLabel: { fontSize: 12, fontWeight: '700', color: theme.textPrimary },
        row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
        btnPrimary: { backgroundColor: theme.primary, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8 },
        btnPrimaryText: { color: theme.textOnPrimary, fontSize: 12, fontWeight: '700' },
        btnGhost: { backgroundColor: theme.surface, borderColor: theme.border, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
        btnGhostText: { color: theme.textSecondary, fontSize: 12, fontWeight: '600' },
        btnWarn: { backgroundColor: theme.warningBg, borderColor: theme.warningBorder, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
        btnWarnText: { color: theme.warningText, fontSize: 12, fontWeight: '700' },
        btnDanger: { backgroundColor: theme.dangerBg, borderColor: theme.dangerBorder, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
        btnDangerText: { color: theme.dangerText, fontSize: 12, fontWeight: '700' },
        dangerBox: { backgroundColor: theme.dangerBg, borderColor: theme.dangerBorder, borderWidth: 1, borderRadius: 10, padding: 12, gap: 8 },
        dangerTitle: { fontSize: 13, fontWeight: '700', color: theme.dangerText },
        dangerText: { fontSize: 12, color: theme.dangerText },
        aliasChip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface },
        aliasChipText: { fontSize: 11, fontWeight: '600', color: theme.textSecondary },
        btnSuggest: { backgroundColor: theme.accentTint, borderColor: theme.accentBorder, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
        btnSuggestText: { color: theme.primaryText, fontSize: 12, fontWeight: '700' },
        actionBox: { backgroundColor: theme.surface, borderColor: theme.accentBorder, borderWidth: 1, borderRadius: 10, padding: 12, gap: 10 },
        fieldBlock: { gap: 5 },
        facChip: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 8, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surfaceSubtle },
        facChipActive: { backgroundColor: theme.primary, borderColor: theme.primary },
        facChipText: { fontSize: 12, fontWeight: '600', color: theme.textPrimary },
        facChipTextActive: { color: theme.textOnPrimary },
        previewBox: { backgroundColor: theme.surfaceSubtle, borderColor: theme.border, borderWidth: 1, borderRadius: 8, padding: 9, gap: 3 },
        previewLabel: { fontSize: 11, fontWeight: '700', color: theme.textMuted, textTransform: 'uppercase' },
        previewText: { fontSize: 12, fontWeight: '600', color: theme.textPrimary },
        emptyBox: { padding: 24, alignItems: 'center', gap: 6 },
        emptyText: { fontSize: 13, color: theme.textMuted, textAlign: 'center' },
      }),
    [theme]
  );

  const isOriginsTab = tab === 'origins';
  const activeUnmappedList = isOriginsTab ? unmappedOrigins : unmapped;
  const activeTotalDistinct = isOriginsTab ? totalDistinctUnmappedOrigins : totalDistinctUnmapped;
  const activeTotalStays = isOriginsTab ? totalUnmappedOriginStays : totalUnmappedStays;

  const filteredUnmapped = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return activeUnmappedList;
    return activeUnmappedList.filter(u => u.rawText.toLowerCase().includes(q));
  }, [activeUnmappedList, search]);

  const suggestedMatchesByNorm = useMemo(() => {
    const map = new Map<string, SuggestedFacilityMatch>();
    if (facilities.length === 0) return map;
    for (const item of filteredUnmapped) {
      const m = findSuggestedFacilityMatch(item.rawText, facilities);
      if (m) map.set(item.normText, m);
    }
    return map;
  }, [filteredUnmapped, facilities]);

  const filteredFacilities = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return facilities;
    return facilities.filter(
      f =>
        f.name.toLowerCase().includes(q) ||
        f.aliases.some(a => a.toLowerCase().includes(q))
    );
  }, [facilities, search]);

  const pickerFacilities = useMemo(() => {
    const q = facPickerQuery.trim().toLowerCase();
    const list = q
      ? facilities.filter(f => f.name.toLowerCase().includes(q) || f.aliases.some(a => a.toLowerCase().includes(q)))
      : facilities;
    return list.slice(0, 24);
  }, [facilities, facPickerQuery]);

  const openEditorForUnmapped = (rawText: string, suggestion?: SuggestedFacilityMatch | null) => {
    setActiveRawText(rawText);
    setFacPickerQuery('');
    setNewFacilityMaxCapacity('');
    if (suggestion) {
      setFacilityMode('existing');
      setSelectedTargetFacId(suggestion.facility.id);
      setNewFacilityName('');
      setNoteDraft(suggestion.extractedNote);
      setSelectedOutcome(suggestion.detectedOutcome || 'Transferred');
      // Only auto-check saveAlias when there's no extra note text (pure nickname/spelling)
      const isPureSpelling = !suggestion.extractedNote;
      setSaveAlias(isPureSpelling);
      setAliasDraft(isPureSpelling ? rawText : suggestion.matchedTerm);
      return;
    }

    const detected = !isOriginsTab ? detectOutcomeHint(rawText) : null;
    if (detected) {
      setFacilityMode('none');
      setSelectedTargetFacId(null);
      setNewFacilityName('');
      setSelectedOutcome(detected);
      setNoteDraft(rawText);
      setSaveAlias(false);
      setAliasDraft('');
      return;
    }

    const splitHint = suggestSplitAtSeparator(rawText);
    if (facilities.length > 0) {
      setFacilityMode('existing');
      setSelectedTargetFacId(null);
      setNewFacilityName(splitHint ? splitHint.facilityPart : rawText);
      setSelectedOutcome('Transferred');
      setNoteDraft(splitHint ? splitHint.notePart : '');
      setSaveAlias(!splitHint);
      setAliasDraft(splitHint ? splitHint.facilityPart : rawText);
    } else {
      setFacilityMode('new');
      setSelectedTargetFacId(null);
      setNewFacilityName(splitHint ? splitHint.facilityPart : rawText);
      setSelectedOutcome('Transferred');
      setNoteDraft(splitHint ? splitHint.notePart : '');
      setSaveAlias(false);
      setAliasDraft(splitHint ? splitHint.facilityPart : rawText);
    }
  };

  const handleSelectExistingFacility = (fac: CanonicalFacilitySummary, rawText: string) => {
    setSelectedTargetFacId(fac.id);
    if (!selectedOutcome) setSelectedOutcome('Transferred');

    // If the raw string contains the chosen facility name (or one of its aliases), auto-extract just the note part!
    let extracted: string | null = null;
    for (const term of [fac.name, ...fac.aliases]) {
      const candidate = stripTermForNote(rawText, term);
      if (candidate !== null) {
        extracted = candidate;
        break;
      }
    }

    if (extracted !== null) {
      setNoteDraft(extracted);
      const hint = detectOutcomeHint(extracted);
      if (hint) setSelectedOutcome(hint);
      else setSelectedOutcome('Transferred');
      // Don't save a one-off note string as a permanent alias
      setSaveAlias(!extracted);
      setAliasDraft(extracted ? '' : rawText);
    } else {
      const splitHint = suggestSplitAtSeparator(rawText);
      if (splitHint) {
        setNoteDraft(splitHint.notePart);
        setSaveAlias(true);
        setAliasDraft(splitHint.facilityPart);
      } else {
        setNoteDraft('');
        setSaveAlias(true);
        setAliasDraft(rawText);
      }
      setSelectedOutcome('Transferred');
    }
  };

  const handleReapplyUnmapped = async () => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await reapplyUnmappedDestinations();
      setBanner({
        type: 'success',
        text:
          res.autoMatchedStays > 0
            ? `Re-scan matched ${res.autoMatchedDistinct} unmapped destination(s) across ${res.autoMatchedStays} stay(s) — preserving extracted notes alongside facilities.`
            : 'Re-scan complete: no remaining unmapped strings matched existing canonical facilities or aliases.',
      });
      await loadData();
      await onChanged?.();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to re-scan unmapped destinations.' });
    } finally {
      setBusy(false);
    }
  };

  const handleResolve = async () => {
    if (!activeRawText) return;
    setBusy(true);
    setBanner(null);
    try {
      if (facilityMode === 'existing' && !selectedTargetFacId) {
        setBanner({ type: 'error', text: 'Select an existing facility, or switch Facility to "None" or "New Facility".' });
        setBusy(false);
        return;
      }
      if (facilityMode === 'new' && !newFacilityName.trim()) {
        setBanner({ type: 'error', text: 'Enter a canonical facility name, or switch Facility to "None".' });
        setBusy(false);
        return;
      }
      if (!isOriginsTab && facilityMode === 'none' && !selectedOutcome) {
        setBanner({ type: 'error', text: 'Select an Exit Outcome when no facility is assigned.' });
        setBusy(false);
        return;
      }

      const trimmedNote = noteDraft.trim();
      const trimmedAlias = aliasDraft.trim();
      const willSaveAlias = facilityMode !== 'none' && saveAlias && trimmedAlias.length >= 2;

      const trimmedCap = facilityMode === 'new' ? newFacilityMaxCapacity.trim() : '';
      let parsedNewCap: number | null | undefined = undefined;
      if (trimmedCap) {
        if (!/^\d[\d,]*$/.test(trimmedCap)) {
          setBanner({ type: 'error', text: 'Maximum capacity must be a whole number between 1 and 1,000,000.' });
          setBusy(false);
          return;
        }
        const n = Number(trimmedCap.replace(/,/g, ''));
        if (!Number.isSafeInteger(n) || n < 1 || n > 1_000_000) {
          setBanner({ type: 'error', text: 'Maximum capacity must be a whole number between 1 and 1,000,000.' });
          setBusy(false);
          return;
        }
        parsedNewCap = n;
      }

      const res = await resolveUnmappedDestination({
        rawText: activeRawText,
        direction: isOriginsTab ? 'came_from' : 'sent_to',
        mode: 'resolve',
        targetFacilityId: facilityMode === 'existing' ? selectedTargetFacId : null,
        newFacilityName: facilityMode === 'new' ? newFacilityName.trim() : null,
        ...(parsedNewCap !== undefined ? { maxCapacity: parsedNewCap } : {}),
        exitOutcome: !isOriginsTab ? (selectedOutcome || null) : null,
        note: trimmedNote || null,
        saveAlias: willSaveAlias,
        aliasText: willSaveAlias ? trimmedAlias : null,
      });

      const parts: string[] = [];
      if (res.facilityName) parts.push(`Facility: ${res.facilityName}`);
      if (res.exitOutcome) parts.push(`Outcome: ${res.exitOutcome}`);
      if (res.savedNote) parts.push(`Note: "${res.savedNote}"`);
      if (res.savedAlias) parts.push(`Alias saved: "${res.savedAlias}"`);

      let msg = `Updated ${res.updatedStays} stay(s) (${parts.join(' • ')}).`;
      if (res.autoMatchedStays && res.autoMatchedStays > 0) {
        msg += ` Also auto-matched & split ${res.autoMatchedDistinct} related unmapped entry(ies) across ${res.autoMatchedStays} additional stay(s)!`;
      }

      setBanner({ type: 'success', text: msg });
      setActiveRawText(null);
      await loadData();
      await onChanged?.();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to update destination.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSelectMergeTarget = (sourceFac: CanonicalFacilitySummary, targetFac: CanonicalFacilitySummary) => {
    setMergeTargetId(targetFac.id);
    // If the source facility name contains the target name plus extra text (e.g. "Chase - mom called 4/12"),
    // pre-fill the extracted note and turn off saving the messy full string as an alias!
    let extracted: string | null = null;
    for (const term of [targetFac.name, ...targetFac.aliases]) {
      const candidate = stripTermForNote(sourceFac.name, term);
      if (candidate !== null && candidate.length > 0) {
        extracted = candidate;
        break;
      }
    }
    if (extracted) {
      setMergeExtractedNote(extracted);
      setMergeOutcomeOverride(detectOutcomeHint(extracted) || '');
      setMergeSaveAlias(false);
      setMergeAliasDraft('');
    } else {
      setMergeExtractedNote('');
      setMergeOutcomeOverride('');
      setMergeSaveAlias(true);
      setMergeAliasDraft(sourceFac.name);
    }
  };

  const handleFacilityAction = async () => {
    if (!activeFacAction) return;
    setBusy(true);
    setBanner(null);
    try {
      if (activeFacAction.type === 'capacity') {
        const trimmed = capacityDraft.trim();
        let nextCap: number | null = null;
        if (trimmed) {
          if (!/^\d[\d,]*$/.test(trimmed)) {
            setBanner({ type: 'error', text: 'Maximum capacity must be a whole number between 1 and 1,000,000 (or blank to clear).' });
            setBusy(false);
            return;
          }
          const n = Number(trimmed.replace(/,/g, ''));
          if (!Number.isSafeInteger(n) || n < 1 || n > 1_000_000) {
            setBanner({ type: 'error', text: 'Maximum capacity must be a whole number between 1 and 1,000,000 (or blank to clear).' });
            setBusy(false);
            return;
          }
          nextCap = n;
        }
        const res = await updateFacilityCapacity(activeFacAction.facility.id, nextCap);
        setBanner({
          type: 'success',
          text:
            res.facility.maxCapacity != null
              ? `Set Maximum Capacity for "${res.facility.name}" to ${res.facility.maxCapacity.toLocaleString()}.`
              : `Cleared Maximum Capacity for "${res.facility.name}".`,
        });
      } else if (activeFacAction.type === 'merge') {
        if (!mergeTargetId) {
          setBanner({ type: 'error', text: 'Select the canonical facility to merge into.' });
          setBusy(false);
          return;
        }
        const trimmedNote = mergeExtractedNote.trim();
        const trimmedAlias = mergeAliasDraft.trim();
        const res = await mergeFacilities(activeFacAction.facility.id, mergeTargetId, {
          extractedNote: trimmedNote || null,
          exitOutcome: mergeOutcomeOverride || null,
          saveAlias: mergeSaveAlias,
          aliasText: mergeSaveAlias && trimmedAlias ? trimmedAlias : null,
        });
        let msg = `Merged "${res.sourceName}" into "${res.targetName}" (${res.updatedCameFrom} Came From, ${res.updatedSentTo} Sent To updated`;
        if (res.extractedNote) msg += `; note "${res.extractedNote}" preserved`;
        if (res.savedAlias) msg += `; alias "${res.savedAlias}" saved`;
        msg += ').';
        if (res.autoMatchedStays && res.autoMatchedStays > 0) {
          msg += ` Also auto-matched ${res.autoMatchedDistinct} unmapped entry(ies) (${res.autoMatchedStays} stay(s))!`;
        }
        setBanner({ type: 'success', text: msg });
      } else if (activeFacAction.type === 'convert') {
        const res = await convertFacilityToOutcome(
          activeFacAction.facility.id,
          convertOutcome,
          convertNoteDraft.trim() || null
        );
        setBanner({
          type: 'success',
          text: `Converted "${res.facilityName}" to ${res.exitOutcome}${res.savedNote ? ` + note "${res.savedNote}"` : ''} across ${res.updatedStays} stay(s)${res.deletedFacilityRow ? ' and removed it from facilities' : ' (kept in facilities because Came From still references it)'}.`,
        });
      } else if (activeFacAction.type === 'unmap') {
        const fac = activeFacAction.facility;
        const doSentTo = fac.sentToCount > 0 ? unmapSentToChecked : true;
        const doCameFrom = fac.cameFromCount > 0 ? unmapCameFromChecked : true;
        if (fac.sentToCount > 0 && fac.cameFromCount > 0 && !doSentTo && !doCameFrom) {
          setBanner({ type: 'error', text: 'Select at least one side (Sent To and/or Came From) to unmap.' });
          setBusy(false);
          return;
        }
        const res = await unmapFacility(fac.id, {
          unmapSentTo: doSentTo,
          unmapCameFrom: doCameFrom,
        });
        const details: string[] = [];
        if (res.unmappedSentToStays > 0) {
          details.push(`${res.unmappedSentToStays} Sent To stay(s) reverted to Unmapped Destinations`);
        }
        if ((res.unmappedCameFromStays || 0) > 0) {
          details.push(`${res.unmappedCameFromStays} Came From stay(s) reverted to Unmapped Origins`);
        }
        if (res.removedAliases > 0) {
          details.push(`${res.removedAliases} alias(es) removed`);
        }
        details.push(
          res.deletedFacilityRow
            ? 'removed from Canonical Facilities'
            : 'kept in Canonical Facilities for remaining references'
        );
        const jumpTab: 'unmapped' | 'origins' | undefined =
          res.unmappedSentToStays > 0
            ? 'unmapped'
            : (res.unmappedCameFromStays || 0) > 0
              ? 'origins'
              : undefined;
        setBanner({
          type: 'success',
          text: `Unmapped "${res.facilityName}": ${details.join(' • ')}.`,
          jumpToTab: jumpTab,
          jumpToSearch: jumpTab ? res.facilityName : undefined,
        });
      } else if (activeFacAction.type === 'remove_alias') {
        const res = await removeFacilityAlias(activeFacAction.facility.id, activeFacAction.alias);
        setBanner({
          type: 'success',
          text: `Removed saved alias "${res.alias}" from "${res.facilityName}". Existing stays were not changed; future imports will no longer auto-map "${res.alias}" here.`,
        });
      }
      setActiveFacAction(null);
      await loadData();
      await onChanged?.();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Facility action failed.' });
    } finally {
      setBusy(false);
    }
  };

  const selectedTargetFacility = useMemo(
    () => facilities.find(f => f.id === selectedTargetFacId) || null,
    [facilities, selectedTargetFacId]
  );

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={s.backdrop}>
        <View style={s.card}>
          <View style={s.header}>
            <View style={{ flex: 1 }}>
              <Text style={s.title}>🏷️ Destination & Facility Cleanup</Text>
              <Text style={s.subtitle}>
                Pair canonical facilities with exit outcomes and destination notes (not either/or), teach aliases, and auto-split related unmapped notes.
              </Text>
            </View>
            <TouchableOpacity style={s.closeBtn} onPress={onClose}>
              <Text style={s.closeText}>✕ Close</Text>
            </TouchableOpacity>
          </View>

          <View style={s.tabBar}>
            <View style={s.row}>
              <TouchableOpacity
                style={[s.tabPill, tab === 'unmapped' && s.tabPillActive]}
                onPress={() => {
                  setTab('unmapped');
                  setActiveRawText(null);
                  setSearch('');
                }}
              >
                <Text style={[s.tabPillText, tab === 'unmapped' && s.tabPillTextActive]}>
                  Unmapped Destinations ({totalDistinctUnmapped})
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[s.tabPill, tab === 'origins' && s.tabPillActive]}
                onPress={() => {
                  setTab('origins');
                  setActiveRawText(null);
                  setSearch('');
                }}
              >
                <Text style={[s.tabPillText, tab === 'origins' && s.tabPillTextActive]}>
                  Unmapped Origins ({totalDistinctUnmappedOrigins})
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[s.tabPill, tab === 'facilities' && s.tabPillActive]}
                onPress={() => {
                  setTab('facilities');
                  setActiveRawText(null);
                  setSearch('');
                }}
              >
                <Text style={[s.tabPillText, tab === 'facilities' && s.tabPillTextActive]}>
                  Canonical Facilities ({facilities.length})
                </Text>
              </TouchableOpacity>
            </View>

            {tab !== 'facilities' && (totalDistinctUnmapped + totalDistinctUnmappedOrigins) > 0 && (
              <TouchableOpacity style={s.btnGhost} disabled={busy || loading} onPress={handleReapplyUnmapped}>
                <Text style={s.btnGhostText}>{busy ? 'Scanning...' : '🔄 Re-scan Unmapped'}</Text>
              </TouchableOpacity>
            )}
          </View>

          <ScrollView contentContainerStyle={s.body}>
            {banner && (
              <View style={banner.type === 'error' ? s.bannerErr : s.bannerOk}>
                <Text style={banner.type === 'error' ? s.bannerErrText : s.bannerOkText}>{banner.text}</Text>
                {banner.jumpToTab && (
                  <TouchableOpacity
                    style={{ marginTop: 6, alignSelf: 'flex-start' }}
                    onPress={() => {
                      const nextTab = banner.jumpToTab!;
                      const q = banner.jumpToSearch || '';
                      setTab(nextTab);
                      setSearch(q);
                      setBanner(null);
                    }}
                  >
                    <Text style={[s.bannerOkText, { textDecorationLine: 'underline' }]}>
                      {banner.jumpToTab === 'origins'
                        ? 'Go to Unmapped Origins →'
                        : 'Go to Unmapped Destinations →'}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            <TextInput
              style={s.input}
              placeholder={
                tab === 'unmapped'
                  ? 'Search unmapped destination strings...'
                  : tab === 'origins'
                    ? 'Search unmapped origin (Came From) strings...'
                    : 'Search facilities or saved aliases...'
              }
              placeholderTextColor={theme.placeholder}
              value={search}
              onChangeText={setSearch}
            />

            {loading ? (
              <View style={s.emptyBox}>
                <ActivityIndicator color={theme.primaryText} />
              </View>
            ) : tab === 'unmapped' || tab === 'origins' ? (
              filteredUnmapped.length === 0 ? (
                <View style={s.emptyBox}>
                  <Text style={s.emptyText}>
                    {activeTotalDistinct === 0
                      ? isOriginsTab
                        ? 'All origin (Came From) entries are mapped! Unrecognized origin text or unmapped Came From entries will appear here.'
                        : 'All destination entries are mapped! Unrecognized destination text from future spreadsheet imports will appear here.'
                      : isOriginsTab
                        ? 'No unmapped origins match your search.'
                        : 'No unmapped destinations match your search.'}
                  </Text>
                </View>
              ) : (
                <>
                  <Text style={s.itemMeta}>
                    {activeTotalDistinct} distinct unmapped {isOriginsTab ? 'origin' : 'destination'} string(s) across {activeTotalStays} stay(s). Confirming a facility or alias automatically re-scans remaining unmapped notes for matching compound entries.
                  </Text>
                  {filteredUnmapped.map(item => {
                    const isOpen = activeRawText === item.rawText;
                    const suggestion = suggestedMatchesByNorm.get(item.normText) || null;
                    const splitHint = isOpen ? suggestSplitAtSeparator(item.rawText) : null;

                    const previewFacility =
                      facilityMode === 'existing'
                        ? selectedTargetFacility?.name || '(select a facility)'
                        : facilityMode === 'new'
                          ? newFacilityName.trim() || '(enter facility name)'
                          : 'None';
                    const previewNote = noteDraft.trim() ? `"${noteDraft.trim()}"` : '(blank)';
                    const previewAlias =
                      facilityMode !== 'none' && saveAlias && aliasDraft.trim().length >= 2
                        ? `"${aliasDraft.trim()}"`
                        : 'None (one-off)';

                    return (
                      <View key={item.normText} style={s.itemCard}>
                        <View style={s.itemHeader}>
                          <Text style={s.itemTitle}>"{item.rawText}"</Text>
                          <Text style={s.itemMeta}>
                            {item.stayCount} stay(s) • {item.detaineeCount} detainee(s)
                          </Text>
                        </View>

                        <View style={s.row}>
                          {suggestion && (
                            <TouchableOpacity
                              style={s.btnSuggest}
                              onPress={() => openEditorForUnmapped(item.rawText, suggestion)}
                            >
                              <Text style={s.btnSuggestText}>
                                💡 Matches {suggestion.facility.name}
                                {suggestion.extractedNote ? ` + note "${suggestion.extractedNote}"` : ''} — Pre-fill
                              </Text>
                            </TouchableOpacity>
                          )}
                          <TouchableOpacity
                            style={isOpen ? s.btnPrimary : s.btnGhost}
                            onPress={() => {
                              if (isOpen) {
                                setActiveRawText(null);
                              } else {
                                openEditorForUnmapped(item.rawText, suggestion);
                              }
                            }}
                          >
                            <Text style={isOpen ? s.btnPrimaryText : s.btnGhostText}>
                              {isOpen ? '▲ Hide Editor' : '✏️ Attribute / Split'}
                            </Text>
                          </TouchableOpacity>
                        </View>

                        {isOpen && (
                          <View style={s.actionBox}>
                            {/* 1. Facility (Optional — composable with Outcome & Note) */}
                            <View style={s.fieldBlock}>
                              <Text style={s.sectionLabel}>
                                1. {isOriginsTab ? 'Came From Facility' : 'Sent To Facility'} (optional — can be paired with a note)
                              </Text>
                              <View style={s.row}>
                                <TouchableOpacity
                                  style={[s.facChip, facilityMode === 'existing' && s.facChipActive]}
                                  onPress={() => {
                                    setFacilityMode('existing');
                                    if (!isOriginsTab && !selectedOutcome) setSelectedOutcome('Transferred');
                                  }}
                                >
                                  <Text style={[s.facChipText, facilityMode === 'existing' && s.facChipTextActive]}>
                                    🔗 Existing Facility
                                  </Text>
                                </TouchableOpacity>
                                <TouchableOpacity
                                  style={[s.facChip, facilityMode === 'new' && s.facChipActive]}
                                  onPress={() => {
                                    setFacilityMode('new');
                                    if (!newFacilityName.trim()) {
                                      setNewFacilityName(splitHint ? splitHint.facilityPart : item.rawText);
                                    }
                                    if (!isOriginsTab && !selectedOutcome) setSelectedOutcome('Transferred');
                                  }}
                                >
                                  <Text style={[s.facChipText, facilityMode === 'new' && s.facChipTextActive]}>
                                    ➕ New Facility
                                  </Text>
                                </TouchableOpacity>
                                <TouchableOpacity
                                  style={[s.facChip, facilityMode === 'none' && s.facChipActive]}
                                  onPress={() => {
                                    setFacilityMode('none');
                                    setSelectedTargetFacId(null);
                                    if (!noteDraft.trim()) setNoteDraft(item.rawText);
                                    if (!isOriginsTab && selectedOutcome === 'Transferred') {
                                      setSelectedOutcome(detectOutcomeHint(item.rawText) || 'Released / Bond');
                                    }
                                  }}
                                >
                                  <Text style={[s.facChipText, facilityMode === 'none' && s.facChipTextActive]}>
                                    {isOriginsTab ? '📝 None (Keep as Note Only)' : '🏷️ None (Outcome / Note only)'}
                                  </Text>
                                </TouchableOpacity>
                              </View>

                              {facilityMode === 'existing' && (
                                <View style={{ gap: 6, marginTop: 4 }}>
                                  <TextInput
                                    style={s.input}
                                    placeholder="Filter canonical facilities..."
                                    placeholderTextColor={theme.placeholder}
                                    value={facPickerQuery}
                                    onChangeText={setFacPickerQuery}
                                  />
                                  <View style={s.row}>
                                    {pickerFacilities.map(f => (
                                      <TouchableOpacity
                                        key={f.id}
                                        style={[s.facChip, selectedTargetFacId === f.id && s.facChipActive]}
                                        onPress={() => handleSelectExistingFacility(f, item.rawText)}
                                      >
                                        <Text style={[s.facChipText, selectedTargetFacId === f.id && s.facChipTextActive]}>
                                          {f.name}
                                        </Text>
                                      </TouchableOpacity>
                                    ))}
                                    {pickerFacilities.length === 0 && (
                                      <Text style={s.itemMeta}>No matching facilities — switch to "New Facility" to add one.</Text>
                                    )}
                                  </View>
                                </View>
                              )}

                              {facilityMode === 'new' && (
                                <View style={{ gap: 6, marginTop: 4 }}>
                                  <TextInput
                                    style={s.input}
                                    value={newFacilityName}
                                    onChangeText={setNewFacilityName}
                                    placeholder="Canonical facility name (e.g., Prairieland)"
                                    placeholderTextColor={theme.placeholder}
                                    maxLength={120}
                                  />
                                  <TextInput
                                    style={s.input}
                                    value={newFacilityMaxCapacity}
                                    onChangeText={setNewFacilityMaxCapacity}
                                    placeholder="Public Maximum Capacity (optional, e.g., 1200)"
                                    placeholderTextColor={theme.placeholder}
                                    keyboardType="number-pad"
                                    maxLength={10}
                                  />
                                  {splitHint && (
                                    <TouchableOpacity
                                      style={s.btnSuggest}
                                      onPress={() => {
                                        setNewFacilityName(splitHint.facilityPart);
                                        setNoteDraft(splitHint.notePart);
                                        setSaveAlias(false);
                                        setAliasDraft('');
                                        const hint = detectOutcomeHint(splitHint.notePart);
                                        setSelectedOutcome(hint || 'Transferred');
                                      }}
                                    >
                                      <Text style={s.btnSuggestText}>
                                        ✂️ Split into Facility "{splitHint.facilityPart}" + Note "{splitHint.notePart}"
                                      </Text>
                                    </TouchableOpacity>
                                  )}
                                </View>
                              )}
                            </View>

                            {/* 2. Exit Outcome (Sent To only) */}
                            {!isOriginsTab && (
                              <View style={s.fieldBlock}>
                                <Text style={s.sectionLabel}>2. Exit Outcome</Text>
                                <View style={s.row}>
                                  {EXIT_OUTCOMES.map(o => (
                                    <TouchableOpacity
                                      key={o}
                                      style={[s.facChip, selectedOutcome === o && s.facChipActive]}
                                      onPress={() => setSelectedOutcome(o)}
                                    >
                                      <Text style={[s.facChipText, selectedOutcome === o && s.facChipTextActive]}>
                                        {o}
                                      </Text>
                                    </TouchableOpacity>
                                  ))}
                                </View>
                              </View>
                            )}

                            {/* 3. Note (Always editable — works alongside a Facility!) */}
                            <View style={s.fieldBlock}>
                              <View style={[s.row, { justifyContent: 'space-between' }]}>
                                <Text style={s.sectionLabel}>
                                  {isOriginsTab ? '2. Came From Note to Keep' : '3. Sent To Note to Keep'} (optional — saved alongside facility)
                                </Text>
                                <View style={s.row}>
                                  {noteDraft.trim().length > 0 && (
                                    <TouchableOpacity onPress={() => setNoteDraft('')}>
                                      <Text style={[s.itemMeta, { textDecorationLine: 'underline' }]}>Clear note</Text>
                                    </TouchableOpacity>
                                  )}
                                  {noteDraft.trim() !== item.rawText && (
                                    <TouchableOpacity onPress={() => setNoteDraft(item.rawText)}>
                                      <Text style={[s.itemMeta, { textDecorationLine: 'underline' }]}>Use raw text</Text>
                                    </TouchableOpacity>
                                  )}
                                </View>
                              </View>
                              <TextInput
                                style={s.input}
                                value={noteDraft}
                                onChangeText={setNoteDraft}
                                placeholder="Leave blank if no extra note, or keep just the note part (e.g., mom called 4/12)"
                                placeholderTextColor={theme.placeholder}
                                maxLength={500}
                              />
                            </View>

                            {/* 4. Optional Alias Learning (only when a facility is selected) */}
                            {facilityMode !== 'none' && (
                              <View style={s.fieldBlock}>
                                <TouchableOpacity onPress={() => setSaveAlias(prev => !prev)}>
                                  <Text style={s.sectionLabel}>
                                    {saveAlias ? '☑' : '☐'} 4. Save nickname/spelling as alias for future imports & auto-rescan
                                  </Text>
                                </TouchableOpacity>
                                {saveAlias ? (
                                  <>
                                    <TextInput
                                      style={s.input}
                                      value={aliasDraft}
                                      onChangeText={setAliasDraft}
                                      placeholder="Short nickname/spelling only (e.g., SteGen) — not one-off notes"
                                      placeholderTextColor={theme.placeholder}
                                      maxLength={120}
                                    />
                                    <Text style={s.itemMeta}>
                                      Future rows like "{aliasDraft.trim() || 'SteGen'} - note" and remaining unmapped notes will auto-split into Facility + Note.
                                    </Text>
                                  </>
                                ) : (
                                  <Text style={s.itemMeta}>
                                    Unchecked: updates these stays only without saving a one-off note as a permanent alias.
                                  </Text>
                                )}
                              </View>
                            )}

                            {/* Live Result Preview */}
                            <View style={s.previewBox}>
                              <Text style={s.previewLabel}>Preview across {item.stayCount} matching stay(s)</Text>
                              <Text style={s.previewText}>
                                {isOriginsTab ? 'Came From' : 'Facility'}: {previewFacility}
                                {!isOriginsTab ? ` • Outcome: ${selectedOutcome || 'None'}` : ''} • Note: {previewNote}
                                {facilityMode !== 'none' ? ` • Alias: ${previewAlias}` : ''}
                              </Text>
                            </View>

                            <View style={s.row}>
                              <TouchableOpacity style={s.btnPrimary} disabled={busy} onPress={handleResolve}>
                                <Text style={s.btnPrimaryText}>
                                  {busy ? 'Applying...' : `Apply to All ${item.stayCount} Matching Stay(s)`}
                                </Text>
                              </TouchableOpacity>
                              <TouchableOpacity style={s.btnGhost} disabled={busy} onPress={() => setActiveRawText(null)}>
                                <Text style={s.btnGhostText}>Cancel</Text>
                              </TouchableOpacity>
                            </View>
                          </View>
                        )}
                      </View>
                    );
                  })}
                </>
              )
            ) : filteredFacilities.length === 0 ? (
              <View style={s.emptyBox}>
                <Text style={s.emptyText}>No facilities match your search.</Text>
              </View>
            ) : (
              filteredFacilities.map(f => {
                const isOpen = activeFacAction?.facility.id === f.id;
                const isHome = Boolean(f.isHome);
                const canEditCapacity = !isHome || isAdmin;
                const hasTransferRefs = f.cameFromCount > 0 || f.sentToCount > 0;
                return (
                  <View key={f.id} style={[s.itemCard, isHome && { borderColor: theme.primaryMid, borderWidth: 1.5 }]}>
                    <View style={s.itemHeader}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Text style={s.itemTitle}>{f.name}</Text>
                        {isHome && (
                          <View style={{ backgroundColor: theme.accentTint, borderColor: theme.accentBorder, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
                            <Text style={{ fontSize: 10, fontWeight: '800', color: theme.primaryText }}>🏠 Tracked Facility (Here)</Text>
                          </View>
                        )}
                      </View>
                      <Text style={s.itemMeta}>
                        {f.maxCapacity != null ? `Max Cap: ${f.maxCapacity.toLocaleString()} • ` : ''}
                        Came From: {f.cameFromCount} • Sent To: {f.sentToCount}
                      </Text>
                    </View>
                    {f.aliases.length > 0 && (
                      <View style={s.row}>
                        <Text style={s.itemMeta}>Saved aliases:</Text>
                        {f.aliases.map(alias => (
                          <TouchableOpacity
                            key={alias}
                            style={s.aliasChip}
                            onPress={() => setActiveFacAction({ type: 'remove_alias', facility: f, alias })}
                          >
                            <Text style={s.aliasChipText}>{alias} ✕</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    )}
                    <View style={s.row}>
                      {canEditCapacity ? (
                        <TouchableOpacity
                          style={s.btnGhost}
                          onPress={() => {
                            setActiveFacAction({ type: 'capacity', facility: f });
                            setCapacityDraft(f.maxCapacity != null ? String(f.maxCapacity) : '');
                          }}
                        >
                          <Text style={s.btnGhostText}>
                            🏢 {f.maxCapacity != null ? 'Edit Capacity' : 'Set Capacity'}
                          </Text>
                        </TouchableOpacity>
                      ) : (
                        <View style={{ paddingHorizontal: 8, paddingVertical: 5, borderRadius: 6, backgroundColor: theme.surfaceSubtle, borderWidth: 1, borderColor: theme.border }}>
                          <Text style={{ fontSize: 11, fontWeight: '600', color: theme.textMuted }}>
                            🔒 Name &amp; capacity managed on Admin tab
                          </Text>
                        </View>
                      )}
                      {!isHome && (
                        <TouchableOpacity
                          style={s.btnGhost}
                          onPress={() => {
                            setActiveFacAction({ type: 'merge', facility: f });
                            setMergeTargetId(null);
                            setMergeExtractedNote('');
                            setMergeOutcomeOverride('');
                            setMergeSaveAlias(true);
                            setMergeAliasDraft(f.name);
                            setFacPickerQuery('');
                          }}
                        >
                          <Text style={s.btnGhostText}>🔀 Merge / Split into Facility</Text>
                        </TouchableOpacity>
                      )}
                      {!isHome && f.sentToCount > 0 && (
                        <TouchableOpacity
                          style={s.btnWarn}
                          onPress={() => {
                            setActiveFacAction({ type: 'convert', facility: f });
                            setConvertOutcome(detectOutcomeHint(f.name) || 'Released / Bond');
                            setConvertNoteDraft(f.name);
                          }}
                        >
                          <Text style={s.btnWarnText}>🏷️ Convert to Outcome + Note</Text>
                        </TouchableOpacity>
                      )}
                      {(!isHome || hasTransferRefs) && (
                        <TouchableOpacity
                          style={s.btnDanger}
                          onPress={() => {
                            setActiveFacAction({ type: 'unmap', facility: f });
                            setUnmapSentToChecked(f.sentToCount > 0);
                            setUnmapCameFromChecked(f.cameFromCount > 0);
                          }}
                        >
                          <Text style={s.btnDangerText}>↩️ Unmap{isHome ? ' Transfer Refs' : ''}</Text>
                        </TouchableOpacity>
                      )}
                    </View>

                    {isOpen && activeFacAction && (
                      <View style={activeFacAction.type === 'unmap' || activeFacAction.type === 'remove_alias' ? s.dangerBox : s.actionBox}>
                        {activeFacAction.type === 'capacity' ? (
                          <>
                            <Text style={s.sectionLabel}>
                              Public Maximum Capacity for "{f.name}" (leave blank to clear)
                            </Text>
                            <View style={s.row}>
                              <TextInput
                                style={[s.input, { flex: 1, minWidth: 160 }]}
                                value={capacityDraft}
                                onChangeText={setCapacityDraft}
                                placeholder="e.g., 1200"
                                placeholderTextColor={theme.placeholder}
                                keyboardType="number-pad"
                                maxLength={10}
                              />
                              {capacityDraft.trim().length > 0 && (
                                <TouchableOpacity onPress={() => setCapacityDraft('')}>
                                  <Text style={[s.itemMeta, { textDecorationLine: 'underline' }]}>Clear</Text>
                                </TouchableOpacity>
                              )}
                            </View>
                            <Text style={s.itemMeta}>
                              Records the publicly known bed capacity for this canonical facility (whole number, 1–1,000,000).
                            </Text>
                            <View style={s.row}>
                              <TouchableOpacity style={s.btnPrimary} disabled={busy} onPress={handleFacilityAction}>
                                <Text style={s.btnPrimaryText}>
                                  {busy ? 'Saving...' : 'Save Capacity'}
                                </Text>
                              </TouchableOpacity>
                              <TouchableOpacity style={s.btnGhost} disabled={busy} onPress={() => setActiveFacAction(null)}>
                                <Text style={s.btnGhostText}>Cancel</Text>
                              </TouchableOpacity>
                            </View>
                          </>
                        ) : activeFacAction.type === 'unmap' ? (
                          <>
                            <Text style={s.dangerTitle}>⚠️ Confirm Unmapping "{f.name}"</Text>
                            <Text style={s.dangerText}>
                              Unmapping reverts facility links back to plain text notes (no text is lost). Review the ramifications before confirming:
                            </Text>
                            {f.sentToCount > 0 && f.cameFromCount > 0 ? (
                              <>
                                <TouchableOpacity onPress={() => setUnmapSentToChecked(prev => !prev)}>
                                  <Text style={[s.dangerText, { fontWeight: '700' }]}>
                                    {unmapSentToChecked ? '☑' : '☐'} Unmap {f.sentToCount} Sent To stay(s) → revert "{f.name}" to Sent To Note (Unmapped Destinations)
                                  </Text>
                                </TouchableOpacity>
                                <TouchableOpacity onPress={() => setUnmapCameFromChecked(prev => !prev)}>
                                  <Text style={[s.dangerText, { fontWeight: '700' }]}>
                                    {unmapCameFromChecked ? '☑' : '☐'} Unmap {f.cameFromCount} Came From stay(s) → revert "{f.name}" to Came From Note (Unmapped Origins)
                                  </Text>
                                </TouchableOpacity>
                                {isHome ? (
                                  <Text style={s.dangerText}>
                                    • "{f.name}" is the Tracked Home Facility and will remain pinned in Canonical Facilities (only selected transfer links are unmapped).
                                  </Text>
                                ) : unmapSentToChecked && unmapCameFromChecked ? (
                                  <Text style={s.dangerText}>
                                    • Both sides selected: {f.aliases.length > 0 ? `${f.aliases.length} saved alias(es) will be removed and ` : ''}"{f.name}" will be removed from Canonical Facilities.
                                  </Text>
                                ) : (
                                  <Text style={s.dangerText}>
                                    • Only one side selected: "{f.name}"{f.aliases.length > 0 ? ' and its saved aliases' : ''} will remain in Canonical Facilities for the unchecked side.
                                  </Text>
                                )}
                              </>
                            ) : (
                              <>
                                {f.sentToCount > 0 && (
                                  <Text style={s.dangerText}>
                                    • {f.sentToCount} Sent To stay(s) will be unlinked (Sent To Facility & Exit Outcome cleared) and reverted to Unmapped Destinations with "{f.name}" preserved in Sent To Note (combined with any existing note).
                                  </Text>
                                )}
                                {f.cameFromCount > 0 && (
                                  <Text style={s.dangerText}>
                                    • {f.cameFromCount} Came From stay(s) will be unlinked and reverted to Unmapped Origins with "{f.name}" preserved in Came From Note (combined with any existing note).
                                  </Text>
                                )}
                                {!isHome && f.aliases.length > 0 && (
                                  <Text style={s.dangerText}>
                                    • {f.aliases.length} saved alias(es) ({f.aliases.join(', ')}) will be deleted, so future imports will no longer auto-map them here.
                                  </Text>
                                )}
                                <Text style={s.dangerText}>
                                  {isHome
                                    ? `• "${f.name}" is the Tracked Home Facility and will remain pinned in Canonical Facilities (only transfer links are unmapped).`
                                    : `• "${f.name}" will be removed from Canonical Facilities.`}
                                </Text>
                              </>
                            )}
                            <View style={s.row}>
                              <TouchableOpacity style={s.btnDanger} disabled={busy} onPress={handleFacilityAction}>
                                <Text style={s.btnDangerText}>
                                  {busy ? 'Unmapping...' : '⚠️ Yes, Confirm Unmap'}
                                </Text>
                              </TouchableOpacity>
                              <TouchableOpacity style={s.btnGhost} disabled={busy} onPress={() => setActiveFacAction(null)}>
                                <Text style={s.btnGhostText}>Cancel</Text>
                              </TouchableOpacity>
                            </View>
                          </>
                        ) : activeFacAction.type === 'remove_alias' ? (
                          <>
                            <Text style={s.dangerTitle}>
                              ⚠️ Remove Saved Alias "{activeFacAction.alias}"?
                            </Text>
                            <Text style={s.dangerText}>
                              Future imports will no longer auto-map "{activeFacAction.alias}" to "{f.name}". Existing stays already linked to "{f.name}" are not modified.
                            </Text>
                            <View style={s.row}>
                              <TouchableOpacity style={s.btnDanger} disabled={busy} onPress={handleFacilityAction}>
                                <Text style={s.btnDangerText}>
                                  {busy ? 'Removing...' : 'Confirm Remove Alias'}
                                </Text>
                              </TouchableOpacity>
                              <TouchableOpacity style={s.btnGhost} disabled={busy} onPress={() => setActiveFacAction(null)}>
                                <Text style={s.btnGhostText}>Cancel</Text>
                              </TouchableOpacity>
                            </View>
                          </>
                        ) : activeFacAction.type === 'merge' ? (
                          <>
                            <Text style={s.sectionLabel}>
                              Merge or split "{f.name}" into which canonical facility?
                            </Text>
                            <TextInput
                              style={s.input}
                              placeholder="Filter target facilities..."
                              placeholderTextColor={theme.placeholder}
                              value={facPickerQuery}
                              onChangeText={setFacPickerQuery}
                            />
                            <View style={s.row}>
                              {pickerFacilities
                                .filter(target => target.id !== f.id)
                                .map(target => (
                                  <TouchableOpacity
                                    key={target.id}
                                    style={[s.facChip, mergeTargetId === target.id && s.facChipActive]}
                                    onPress={() => handleSelectMergeTarget(f, target)}
                                  >
                                    <Text style={[s.facChipText, mergeTargetId === target.id && s.facChipTextActive]}>
                                      {target.name}
                                    </Text>
                                  </TouchableOpacity>
                                ))}
                            </View>

                            <View style={s.fieldBlock}>
                              <Text style={s.sectionLabel}>
                                Preserve Note on affected stays (Came From Note / Sent To Note — optional, for legacy "Facility - note" rows)
                              </Text>
                              <TextInput
                                style={s.input}
                                value={mergeExtractedNote}
                                onChangeText={val => {
                                  setMergeExtractedNote(val);
                                  if (val.trim()) setMergeSaveAlias(false);
                                }}
                                placeholder="Leave blank for plain spelling merges, or enter note to preserve"
                                placeholderTextColor={theme.placeholder}
                                maxLength={500}
                              />
                            </View>

                            {f.sentToCount > 0 && (
                              <View style={s.fieldBlock}>
                                <Text style={s.sectionLabel}>Override Exit Outcome on Sent To stays (optional)</Text>
                                <View style={s.row}>
                                  <TouchableOpacity
                                    style={[s.facChip, !mergeOutcomeOverride && s.facChipActive]}
                                    onPress={() => setMergeOutcomeOverride('')}
                                  >
                                    <Text style={[s.facChipText, !mergeOutcomeOverride && s.facChipTextActive]}>
                                      Keep existing / Transferred
                                    </Text>
                                  </TouchableOpacity>
                                  {EXIT_OUTCOMES.map(o => (
                                    <TouchableOpacity
                                      key={o}
                                      style={[s.facChip, mergeOutcomeOverride === o && s.facChipActive]}
                                      onPress={() => setMergeOutcomeOverride(o)}
                                    >
                                      <Text style={[s.facChipText, mergeOutcomeOverride === o && s.facChipTextActive]}>
                                        {o}
                                      </Text>
                                    </TouchableOpacity>
                                  ))}
                                </View>
                              </View>
                            )}

                            <View style={s.fieldBlock}>
                              <TouchableOpacity onPress={() => setMergeSaveAlias(prev => !prev)}>
                                <Text style={s.sectionLabel}>
                                  {mergeSaveAlias ? '☑' : '☐'} Save old spelling as alias for future imports & auto-rescan
                                </Text>
                              </TouchableOpacity>
                              {mergeSaveAlias && (
                                <TextInput
                                  style={s.input}
                                  value={mergeAliasDraft}
                                  onChangeText={setMergeAliasDraft}
                                  placeholder="Alias text to save (e.g., SteGen)"
                                  placeholderTextColor={theme.placeholder}
                                  maxLength={120}
                                />
                              )}
                            </View>
                          </>
                        ) : (
                          <>
                            <Text style={s.sectionLabel}>
                              Convert "{f.name}" (non-facility outcome/note) into an Exit Outcome + Sent To Note across its {f.sentToCount} Sent To stay(s):
                            </Text>
                            <View style={s.row}>
                              {EXIT_OUTCOMES.map(o => (
                                <TouchableOpacity
                                  key={o}
                                  style={[s.facChip, convertOutcome === o && s.facChipActive]}
                                  onPress={() => setConvertOutcome(o)}
                                >
                                  <Text style={[s.facChipText, convertOutcome === o && s.facChipTextActive]}>
                                    {o}
                                  </Text>
                                </TouchableOpacity>
                              ))}
                            </View>
                            <View style={s.fieldBlock}>
                              <Text style={s.sectionLabel}>Sent To Note to Keep (optional)</Text>
                              <TextInput
                                style={s.input}
                                value={convertNoteDraft}
                                onChangeText={setConvertNoteDraft}
                                placeholder="Note to save in sent_to_note (or leave blank)"
                                placeholderTextColor={theme.placeholder}
                                maxLength={500}
                              />
                            </View>
                          </>
                        )}

                        {activeFacAction.type !== 'unmap' && activeFacAction.type !== 'remove_alias' && (
                          <View style={s.row}>
                            <TouchableOpacity style={s.btnPrimary} disabled={busy} onPress={handleFacilityAction}>
                              <Text style={s.btnPrimaryText}>{busy ? 'Applying...' : 'Confirm'}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity style={s.btnGhost} disabled={busy} onPress={() => setActiveFacAction(null)}>
                              <Text style={s.btnGhostText}>Cancel</Text>
                            </TouchableOpacity>
                          </View>
                        )}
                      </View>
                    )}
                  </View>
                );
              })
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
