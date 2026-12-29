import React, { useEffect, useMemo, useState } from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  View,
  TouchableOpacity,
  ScrollView,
  Modal,
  ActivityIndicator,
  useWindowDimensions,
} from 'react-native';
import {
  FlaggedRecord,
  CuratedDecision,
  CleanRecord,
  IngestionCommitPayload,
  IngestionCommitResult,
  commitCuratedBatch,
} from '../services/dataService';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';

interface IngestionReviewModalProps {
  visible: boolean;
  category: string;
  cleanRows: CleanRecord[];
  flaggedItems: FlaggedRecord[];
  onClose: () => void;
  onCommitSuccess: (result: IngestionCommitResult) => void;
}

type DecisionState = {
  action: 'merge' | 'create_new' | 'skip';
  chosenSource: 'existing' | 'incoming' | 'custom';
};

const REPEAT_STAY_FIELDS = new Set<string>([
  'jacket_number',
  'book_date_gcj',
  'departure_date',
  'days_prior_facility',
  'cell',
  'came_from',
  'came_from_note',
  'sent_to',
  'exit_outcome',
  'sent_to_note',
  'delivering_agency',
  'charges',
  'judge_ordered',
  'decision_date',
  'habeas_notes',
]);
const REPEAT_LEGAL_FIELDS = ['judge_ordered', 'decision_date', 'habeas_notes'] as const;

function buildInitialDecisions(items: FlaggedRecord[]): Record<string, DecisionState> {
  const initial: Record<string, DecisionState> = {};
  items.forEach(item => {
    if (item.suggestedAction === 'skip') {
      initial[item.id] = { action: 'skip', chosenSource: 'existing' };
    } else if (item.suggestedAction === 'create_new') {
      initial[item.id] = { action: 'create_new', chosenSource: 'incoming' };
    } else {
      initial[item.id] = { action: 'merge', chosenSource: 'incoming' };
    }
  });
  return initial;
}

function formatDiffValue(field: string, value: string | null): { text: string; isPlaceholder: boolean } {
  if (value && value.trim().length > 0) {
    return { text: value, isPlaceholder: false };
  }
  if (field === 'departure_date') {
    return { text: 'In Custody (Present)', isPlaceholder: true };
  }
  return { text: '(None / Empty)', isPlaceholder: true };
}

export function IngestionReviewModal({
  visible,
  category,
  cleanRows,
  flaggedItems,
  onClose,
  onCommitSuccess,
}: IngestionReviewModalProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const { width } = useWindowDimensions();
  const isCompact = width < 760;

  const [currentIndex, setCurrentIndex] = useState(0);
  const [decisions, setDecisions] = useState<Record<string, DecisionState>>(() =>
    buildInitialDecisions(flaggedItems)
  );
  const [overridesByItem, setOverridesByItem] = useState<Record<string, Record<string, string | null>>>({});
  const [editingField, setEditingField] = useState<{ itemId: string; field: string; draft: string } | null>(null);
  const [filterType, setFilterType] = useState<string>('ALL');
  const [changesOnly, setChangesOnly] = useState<boolean>(false);
  const [committing, setCommitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Reset decisions, manual overrides, and cursor whenever a new spreadsheet analysis is loaded
  useEffect(() => {
    setDecisions(buildInitialDecisions(flaggedItems));
    setOverridesByItem({});
    setEditingField(null);
    setCurrentIndex(0);
    setFilterType('ALL');
    setChangesOnly(false);
    setErrorMessage(null);
  }, [flaggedItems]);

  const countsByType = useMemo(() => {
    const counts: Record<string, number> = {
      ALL: flaggedItems.length,
      EXACT_DUPLICATE: 0,
      STAY_UPDATE: 0,
      REPEAT_BOOKING: 0,
      AMBIGUOUS_MATCH: 0,
      KEY_CONFLICT: 0,
    };
    flaggedItems.forEach(item => {
      counts[item.matchType] = (counts[item.matchType] || 0) + 1;
    });
    return counts;
  }, [flaggedItems]);

  const filteredIndices = useMemo(
    () =>
      flaggedItems
        .map((item, idx) => ({ item, idx }))
        .filter(({ item }) => filterType === 'ALL' || item.matchType === filterType)
        .map(({ idx }) => idx),
    [flaggedItems, filterType]
  );

  if (!visible || flaggedItems.length === 0) return null;

  const safeFilteredIndices = filteredIndices.length > 0 ? filteredIndices : [0];
  const filteredPos = Math.max(0, safeFilteredIndices.indexOf(currentIndex));
  const activeIndex = safeFilteredIndices[filteredPos] ?? 0;
  const currentItem = flaggedItems[activeIndex];
  const currentDecision = decisions[currentItem.id] || {
    action: currentItem.suggestedAction,
    chosenSource: currentItem.suggestedAction === 'skip' ? 'existing' : 'incoming',
  };

  const isRepeatBooking = currentItem.matchType === 'REPEAT_BOOKING';
  const currentOverrides = overridesByItem[currentItem.id] || {};
  const currentOverrideCount = Object.keys(currentOverrides).length;

  // Repeat-booking legal proceedings carry-forward state (for detainees returning while still in country)
  const priorLegalDiffs = isRepeatBooking
    ? currentItem.diffs.filter(
        d =>
          (REPEAT_LEGAL_FIELDS as readonly string[]).includes(d.field) &&
          d.existing !== null &&
          String(d.existing).trim() !== ''
      )
    : [];
  const missingPriorLegalDiffs = priorLegalDiffs.filter(
    d => d.incoming === null || String(d.incoming).trim() === ''
  );
  const targetCarryLegalDiffs =
    missingPriorLegalDiffs.length > 0
      ? missingPriorLegalDiffs
      : priorLegalDiffs.filter(d => d.status !== 'identical');
  const legalCarryForwardActive =
    targetCarryLegalDiffs.length > 0 &&
    targetCarryLegalDiffs.every(
      d =>
        Object.prototype.hasOwnProperty.call(currentOverrides, d.field) &&
        (currentOverrides[d.field] ?? null) === (d.existing ?? null)
    );
  const priorExitOutcome = currentItem.existingDetention?.exit_outcome || null;
  const priorSentTo = currentItem.existingDetention?.sent_to || null;
  const priorDepartDate = currentItem.existingDetention?.departure_date || null;
  const priorLeftCountry =
    priorExitOutcome === 'Removed / Deported' || priorExitOutcome === 'Voluntary Departure';
  const priorStayedInCountry =
    priorExitOutcome === 'Transferred' || priorExitOutcome === 'Released / Bond';

  const handleToggleCarryForwardLegal = () => {
    if (targetCarryLegalDiffs.length === 0) return;
    setOverridesByItem(prev => {
      const nextForItem = { ...(prev[currentItem.id] || {}) };
      if (legalCarryForwardActive) {
        for (const d of targetCarryLegalDiffs) {
          delete nextForItem[d.field];
        }
      } else {
        for (const d of targetCarryLegalDiffs) {
          nextForItem[d.field] = d.existing ?? null;
        }
      }
      if (Object.keys(nextForItem).length === 0) {
        const nextAll = { ...prev };
        delete nextAll[currentItem.id];
        return nextAll;
      }
      return { ...prev, [currentItem.id]: nextForItem };
    });
    if (
      editingField?.itemId === currentItem.id &&
      (REPEAT_LEGAL_FIELDS as readonly string[]).includes(editingField.field)
    ) {
      setEditingField(null);
    }
  };
  const changedCount = currentItem.diffs.filter(
    d => d.status === 'changed' || d.status === 'added' || Object.prototype.hasOwnProperty.call(currentOverrides, d.field)
  ).length;
  const visibleDiffs = changesOnly
    ? currentItem.diffs.filter(
        d => d.status !== 'identical' || Object.prototype.hasOwnProperty.call(currentOverrides, d.field)
      )
    : currentItem.diffs;

  const setFieldOverride = (itemId: string, field: string, value: string | null) => {
    setOverridesByItem(prev => ({
      ...prev,
      [itemId]: {
        ...(prev[itemId] || {}),
        [field]: value,
      },
    }));
  };

  const clearFieldOverride = (itemId: string, field: string) => {
    setOverridesByItem(prev => {
      const existing = { ...(prev[itemId] || {}) };
      delete existing[field];
      if (Object.keys(existing).length === 0) {
        const next = { ...prev };
        delete next[itemId];
        return next;
      }
      return { ...prev, [itemId]: existing };
    });
  };

  const clearAllOverridesForCurrent = () => {
    setOverridesByItem(prev => {
      const next = { ...prev };
      delete next[currentItem.id];
      return next;
    });
    if (editingField?.itemId === currentItem.id) {
      setEditingField(null);
    }
  };

  const startEditingField = (field: string, initialVal: string | null) => {
    setEditingField({
      itemId: currentItem.id,
      field,
      draft: initialVal ?? '',
    });
  };

  const saveEditingField = () => {
    if (!editingField) return;
    const trimmed = editingField.draft.trim();
    setFieldOverride(editingField.itemId, editingField.field, trimmed.length > 0 ? trimmed : null);
    setEditingField(null);
  };

  const setDecisionForCurrent = (
    action: 'merge' | 'create_new' | 'skip',
    chosenSource: 'existing' | 'incoming' | 'custom'
  ) => {
    setDecisions(prev => ({
      ...prev,
      [currentItem.id]: { action, chosenSource },
    }));
  };

  const applyActionToAllOfSameType = (
    type: string,
    action: 'merge' | 'create_new' | 'skip',
    source: 'existing' | 'incoming' | 'custom'
  ) => {
    setDecisions(prev => {
      const updated = { ...prev };
      flaggedItems.forEach(item => {
        if (item.matchType === type) {
          updated[item.id] = { action, chosenSource: source };
        }
      });
      return updated;
    });
  };

  const handleFilterChange = (nextFilter: string) => {
    setFilterType(nextFilter);
    const matching = flaggedItems.findIndex(item => nextFilter === 'ALL' || item.matchType === nextFilter);
    if (matching >= 0) {
      setCurrentIndex(matching);
    }
  };

  const handlePrev = () => {
    if (filteredPos > 0) {
      setCurrentIndex(safeFilteredIndices[filteredPos - 1]);
    }
  };

  const handleNext = () => {
    if (filteredPos < safeFilteredIndices.length - 1) {
      setCurrentIndex(safeFilteredIndices[filteredPos + 1]);
    }
  };

  const handleCommit = async () => {
    setCommitting(true);
    setErrorMessage(null);

    try {
      const curatedDecisions: CuratedDecision[] = flaggedItems.map(item => {
        const dec = decisions[item.id] || { action: item.suggestedAction, chosenSource: 'incoming' };
        const itemOverrides = dec.action !== 'skip' ? overridesByItem[item.id] : undefined;
        const hasOverrides = Boolean(itemOverrides && Object.keys(itemOverrides).length > 0);
        // For REPEAT_BOOKING, targetDetentionId MUST be undefined so commitCuratedIngestion
        // inserts a new detention stay under targetDetaineeId instead of overwriting the previous stay.
        const resolvedTargetDetentionId =
          item.matchType === 'REPEAT_BOOKING'
            ? undefined
            : item.matchedStayId !== undefined
              ? item.matchedStayId || undefined
              : item.existingDetention?.id;

        return {
          id: item.id,
          rowIndex: item.rowIndex,
          action: dec.action,
          chosenSource: hasOverrides ? 'custom' : dec.chosenSource,
          targetDetaineeId: item.existingDetainee?.id,
          targetDetentionId: resolvedTargetDetentionId,
          matchType: item.matchType,
          matchReason: item.reason,
          fieldOverrides: hasOverrides ? itemOverrides : undefined,
          incomingRow: JSON.parse(item.rawJson),
        };
      });

      const payload: IngestionCommitPayload = {
        category,
        cleanRows,
        curatedDecisions,
      };

      const result = await commitCuratedBatch(payload);
      onCommitSuccess(result);
    } catch (e: any) {
      setErrorMessage(e.message || 'Failed to commit curated records');
    } finally {
      setCommitting(false);
    }
  };

  // Decision tally (including manual field overrides across non-skipped records)
  const tally = {
    merge: 0,
    skip: 0,
    create_new: 0,
    overriddenRecords: 0,
    overriddenFields: 0,
  };
  flaggedItems.forEach(item => {
    const d = decisions[item.id] || { action: item.suggestedAction, chosenSource: 'incoming' };
    if (d.action === 'merge') tally.merge++;
    if (d.action === 'skip') tally.skip++;
    if (d.action === 'create_new') tally.create_new++;
    if (d.action !== 'skip') {
      const ovCount = Object.keys(overridesByItem[item.id] || {}).length;
      if (ovCount > 0) {
        tally.overriddenRecords++;
        tally.overriddenFields += ovCount;
      }
    }
  });

  const getBadgeStyle = (matchType: string) => {
    switch (matchType) {
      case 'EXACT_DUPLICATE':
        return { bg: theme.accentSoft, text: theme.primaryText, label: '🔵 Exact Duplicate Stay' };
      case 'STAY_UPDATE':
        return { bg: theme.warningBg, text: theme.warningText, label: '🟡 Stay Update / Enriched Data' };
      case 'REPEAT_BOOKING':
        return { bg: theme.purpleBg, text: theme.purpleText, label: '🟣 Repeat Booking (New Stay)' };
      case 'AMBIGUOUS_MATCH':
        return { bg: theme.warningBgStrong, text: theme.warningText, label: '🟠 Name & Country Match (Ambiguous)' };
      case 'KEY_CONFLICT':
        return { bg: theme.dangerBgStrong, text: theme.dangerText, label: '🔴 High Conflict (Identity / Age Mismatch)' };
      default:
        return { bg: theme.surfaceElevated, text: theme.textSecondary, label: matchType };
    }
  };

  const badge = getBadgeStyle(currentItem.matchType);

  return (
    <Modal visible={visible} animationType="slide" transparent={false} onRequestClose={onClose}>
      <View style={styles.modalOverlay}>
        <View style={styles.modalContent}>
          {/* Header */}
          <View style={[styles.header, isCompact && styles.headerCompact]}>
            <View style={{ flex: 1, minWidth: 180 }}>
              <Text style={[styles.title, isCompact && styles.titleCompact]}>
                📋 Ingestion Curation & Deduplication Review
              </Text>
              <Text style={styles.subTitle}>
                {filterType === 'ALL'
                  ? `Reviewing flagged record ${activeIndex + 1} of ${flaggedItems.length} (Row #${currentItem.rowIndex + 1} in spreadsheet)`
                  : `Showing ${filteredPos + 1} of ${safeFilteredIndices.length} filtered (${flaggedItems.length} total • Row #${currentItem.rowIndex + 1})`}
              </Text>
            </View>
            <TouchableOpacity style={styles.closeButton} onPress={onClose} disabled={committing}>
              <Text style={styles.closeButtonText}>✕ Close</Text>
            </TouchableOpacity>
          </View>

          {/* Quick Filter Bar */}
          <View style={[styles.filterBar, isCompact && styles.filterBarCompact]}>
            <Text style={styles.filterLabel}>Filter by Conflict Type:</Text>
            <View style={styles.filterChipsWrap}>
              {[
                { key: 'ALL', label: `All (${countsByType.ALL})` },
                { key: 'EXACT_DUPLICATE', label: `Exact Duplicates (${countsByType.EXACT_DUPLICATE})` },
                { key: 'STAY_UPDATE', label: `Stay Updates (${countsByType.STAY_UPDATE})` },
                { key: 'REPEAT_BOOKING', label: `Repeat Bookings (${countsByType.REPEAT_BOOKING})` },
                { key: 'AMBIGUOUS_MATCH', label: `Ambiguous (${countsByType.AMBIGUOUS_MATCH})` },
                { key: 'KEY_CONFLICT', label: `Conflicts (${countsByType.KEY_CONFLICT})` },
              ].map(f => {
                const isDisabled = f.key !== 'ALL' && (countsByType[f.key] || 0) === 0;
                return (
                  <TouchableOpacity
                    key={f.key}
                    disabled={isDisabled}
                    style={[
                      styles.filterChip,
                      filterType === f.key && styles.activeFilterChip,
                      isDisabled && styles.filterChipDisabled,
                    ]}
                    onPress={() => handleFilterChange(f.key)}
                  >
                    <Text
                      style={[
                        styles.filterChipText,
                        filterType === f.key && styles.activeFilterChipText,
                      ]}
                    >
                      {f.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          <ScrollView style={styles.bodyScroll} contentContainerStyle={[styles.bodyContainer, isCompact && styles.bodyContainerCompact]}>
            {/* Status & Match Rationale Banner */}
            <View style={[styles.rationaleCard, { backgroundColor: badge.bg, borderColor: badge.text }]}>
              <View style={styles.rationaleHeader}>
                <View style={[styles.typeBadge, { backgroundColor: badge.text }]}>
                  <Text style={styles.typeBadgeText}>{badge.label}</Text>
                </View>
                <Text style={styles.systemSuggestion}>
                  Suggested Action:{' '}
                  <Text style={{ fontWeight: 'bold' }}>{currentItem.suggestedAction.toUpperCase()}</Text>
                </Text>
              </View>
              <Text style={[styles.rationaleText, { color: badge.text }]}>{currentItem.reason}</Text>
            </View>

            {/* MASTER SELECTION SECTION */}
            <View style={styles.choiceSection}>
              <Text style={styles.choiceSectionTitle}>
                👉 SELECT YOUR DECISION: WHICH SIDE DO YOU CHOOSE FOR THIS RECORD?
              </Text>
              <Text style={styles.choiceSectionSubtitle}>
                Click one of the three options below. Your active choice is highlighted with a bold colored border and banner.
              </Text>

              <View style={[styles.cardsRow, isCompact && styles.cardsColumn]}>
                {/* CHOICE 1: KEEP DATABASE */}
                <TouchableOpacity
                  style={[
                    styles.choiceCard,
                    styles.databaseChoiceCard,
                    currentDecision.action === 'skip' && styles.databaseChoiceCardActive,
                  ]}
                  onPress={() => setDecisionForCurrent('skip', 'existing')}
                >
                  <View style={styles.cardHeader}>
                    <Text style={styles.choiceIcon}>🗄️</Text>
                    <Text style={[styles.choiceCardTitle, { color: theme.primaryText }]}>KEEP DATABASE</Text>
                  </View>
                  <Text style={styles.choiceCardSubtitle}>(Discard Incoming Spreadsheet Row)</Text>
                  <Text style={styles.choiceCardDesc}>
                    Preserve the current database values exactly as they are. The incoming spreadsheet row is ignored.
                  </Text>

                  {currentDecision.action === 'skip' ? (
                    <View style={[styles.selectedBanner, { backgroundColor: '#1c576d' }]}>
                      <Text style={styles.selectedBannerText}>✓ ACTIVE: DATABASE PRESERVED</Text>
                    </View>
                  ) : (
                    <View style={styles.unselectedBanner}>
                      <Text style={styles.unselectedBannerText}>Click to Choose Database</Text>
                    </View>
                  )}
                </TouchableOpacity>

                {/* CHOICE 2: UPDATE / ADD STAY FROM SPREADSHEET */}
                <TouchableOpacity
                  style={[
                    styles.choiceCard,
                    styles.spreadsheetChoiceCard,
                    currentDecision.action === 'merge' && styles.spreadsheetChoiceCardActive,
                  ]}
                  onPress={() => setDecisionForCurrent('merge', 'incoming')}
                >
                  <View style={styles.cardHeader}>
                    <Text style={styles.choiceIcon}>📊</Text>
                    <Text style={[styles.choiceCardTitle, { color: theme.successText }]}>
                      {isRepeatBooking ? 'ADD REPEAT STAY' : 'UPDATE FROM SPREADSHEET'}
                    </Text>
                  </View>
                  <Text style={styles.choiceCardSubtitle}>
                    {isRepeatBooking
                      ? '(Link to Existing Person & Add New Stay)'
                      : '(Merge & Update Database Fields)'}
                  </Text>
                  <Text style={styles.choiceCardDesc}>
                    {isRepeatBooking
                      ? 'Keep the existing prior detention stay intact and attach this new booking as an additional stay for the same detainee.'
                      : 'Update this existing detainee and stay with new or changed fields (dates, facilities, charges, legal/habeas, penpal/loc note).'}
                  </Text>

                  {currentDecision.action === 'merge' ? (
                    <View style={[styles.selectedBanner, { backgroundColor: '#059669' }]}>
                      <Text style={styles.selectedBannerText}>
                        {isRepeatBooking ? '✓ ACTIVE: ADDING REPEAT STAY' : '✓ ACTIVE: SPREADSHEET WINS'}
                      </Text>
                    </View>
                  ) : (
                    <View style={styles.unselectedBanner}>
                      <Text style={styles.unselectedBannerText}>
                        {isRepeatBooking ? 'Click to Add Repeat Stay' : 'Click to Choose Spreadsheet'}
                      </Text>
                    </View>
                  )}
                </TouchableOpacity>

                {/* CHOICE 3: CREATE AS NEW INDIVIDUAL */}
                <TouchableOpacity
                  style={[
                    styles.choiceCard,
                    styles.splitChoiceCard,
                    currentDecision.action === 'create_new' && styles.splitChoiceCardActive,
                  ]}
                  onPress={() => setDecisionForCurrent('create_new', 'incoming')}
                >
                  <View style={styles.cardHeader}>
                    <Text style={styles.choiceIcon}>👤➕</Text>
                    <Text style={[styles.choiceCardTitle, { color: theme.purpleText }]}>
                      CREATE AS SEPARATE PERSON
                    </Text>
                  </View>
                  <Text style={styles.choiceCardSubtitle}>(Do Not Merge — Split Profiles)</Text>
                  <Text style={styles.choiceCardDesc}>
                    Do not link to this existing detainee. Create a completely separate person (e.g. recycled jacket # or different person).
                  </Text>

                  {currentDecision.action === 'create_new' ? (
                    <View style={[styles.selectedBanner, { backgroundColor: '#7c3aed' }]}>
                      <Text style={styles.selectedBannerText}>✓ ACTIVE: SPLIT AS NEW PERSON</Text>
                    </View>
                  ) : (
                    <View style={styles.unselectedBanner}>
                      <Text style={styles.unselectedBannerText}>Click to Split Profile</Text>
                    </View>
                  )}
                </TouchableOpacity>
              </View>
            </View>

            {/* REPEAT BOOKING: PRIOR STAY LEGAL PROCEEDINGS CARRY-FORWARD BANNER */}
            {isRepeatBooking && currentDecision.action === 'merge' && priorLegalDiffs.length > 0 && (
              <View
                style={[
                  styles.repeatLegalCard,
                  {
                    backgroundColor: legalCarryForwardActive
                      ? theme.successBg
                      : priorLeftCountry
                        ? theme.warningBg
                        : theme.accentTint,
                    borderColor: legalCarryForwardActive
                      ? theme.successBorder
                      : priorLeftCountry
                        ? theme.warningBorder
                        : theme.accentBorder,
                  },
                ]}
              >
                <View style={styles.repeatLegalHeader}>
                  <Text
                    style={[
                      styles.repeatLegalTitle,
                      {
                        color: legalCarryForwardActive
                          ? theme.successText
                          : priorLeftCountry
                            ? theme.warningText
                            : theme.primaryText,
                      },
                    ]}
                  >
                    🏛️ Repeat Stay — Prior Legal Proceedings
                  </Text>
                  {(priorExitOutcome || priorDepartDate) && (
                    <View
                      style={[
                        styles.repeatExitPill,
                        {
                          backgroundColor: theme.surface,
                          borderColor: priorLeftCountry ? theme.warningBorder : theme.borderStrong,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.repeatExitPillText,
                          { color: priorLeftCountry ? theme.warningText : theme.textPrimary },
                        ]}
                      >
                        Prior Exit: {priorExitOutcome || 'Unspecified'}
                        {priorSentTo ? ` → ${priorSentTo}` : ''}
                        {priorDepartDate ? ` (${priorDepartDate})` : ''}
                      </Text>
                    </View>
                  )}
                </View>

                <Text
                  style={[
                    styles.repeatLegalDesc,
                    {
                      color: legalCarryForwardActive
                        ? theme.successText
                        : priorLeftCountry
                          ? theme.warningText
                          : theme.textSecondary,
                    },
                  ]}
                >
                  {priorStayedInCountry
                    ? `Prior stay ended via ${priorExitOutcome} (detainee likely remained in the US). Stay-level legal proceedings do not copy automatically to a new stay — carry them forward if the same immigration case is still active.`
                    : priorLeftCountry
                      ? `Prior stay ended via ${priorExitOutcome}. If this return is a new entry/case, leave legal fields blank; otherwise you can carry forward the prior legal proceedings below.`
                      : 'Prior stay has recorded legal proceedings that do not copy automatically onto the new stay. Carry them forward if this return continues the same case.'}
                </Text>

                <View style={styles.repeatLegalPreviewRow}>
                  {priorLegalDiffs.map(d => (
                    <View
                      key={d.field}
                      style={[
                        styles.repeatLegalChip,
                        { backgroundColor: theme.surface, borderColor: theme.border },
                      ]}
                    >
                      <Text style={[styles.repeatLegalChipLabel, { color: theme.textMuted }]}>
                        {d.label}:
                      </Text>
                      <Text
                        style={[styles.repeatLegalChipVal, { color: theme.textPrimary }]}
                        numberOfLines={2}
                      >
                        {d.existing}
                      </Text>
                    </View>
                  ))}
                </View>

                <View style={styles.repeatLegalActions}>
                  {targetCarryLegalDiffs.length === 0 ? (
                    <Text style={[styles.repeatLegalMatchedNote, { color: theme.successText }]}>
                      ✓ Incoming spreadsheet row already includes matching legal data.
                    </Text>
                  ) : (
                    <TouchableOpacity
                      style={[
                        styles.repeatLegalBtn,
                        legalCarryForwardActive
                          ? { backgroundColor: theme.surface, borderColor: theme.successBorder, borderWidth: 1 }
                          : { backgroundColor: theme.primary },
                      ]}
                      onPress={handleToggleCarryForwardLegal}
                    >
                      <Text
                        style={[
                          styles.repeatLegalBtnText,
                          { color: legalCarryForwardActive ? theme.successText : '#ffffff' },
                        ]}
                      >
                        {legalCarryForwardActive
                          ? `✓ Legal Data Carried Forward (${targetCarryLegalDiffs.length}) • Undo`
                          : missingPriorLegalDiffs.length > 0
                            ? `📋 Carry Forward Prior Legal Data (${targetCarryLegalDiffs.length})`
                            : `📋 Use Prior Stay's Legal Data (${targetCarryLegalDiffs.length})`}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            )}

            {/* SIDE-BY-SIDE FIELD COMPARISON TABLE */}
            <View style={styles.diffTableSection}>
              <View style={styles.diffTableHeadingBar}>
                <View style={styles.diffTableHeadingRow}>
                  <View style={{ flex: 1, minWidth: 200 }}>
                    <Text style={styles.diffTableTitle}>
                      🔍 Side-by-Side Field Attribute Comparison ({currentItem.diffs.length} Fields)
                    </Text>
                    <Text style={styles.diffTableHint}>
                      {currentDecision.action === 'skip' &&
                        '🗄️ Currently set to KEEP DATABASE: Left column values will be preserved (select Update or Create New above to manually override individual fields).'}
                      {currentDecision.action === 'merge' &&
                        (isRepeatBooking
                          ? '📊 Currently set to ADD REPEAT STAY: Prior stay on left stays untouched; stay-level fields (including Legal & Charges) start fresh unless you click → Carry Forward or ✏️ Edit (logged in audit trail).'
                          : '📊 Currently set to SPREADSHEET MERGE: Right column values will update the database; use Use DB / ✏️ Edit on any row to tweak specific fields (logged in audit trail).')}
                      {currentDecision.action === 'create_new' &&
                        '👤➕ Currently set to CREATE NEW: Right column values will create a brand new profile; use ✏️ Edit on any row to manually override values (logged in audit trail).'}
                    </Text>
                  </View>
                  <View style={styles.diffHeadingActions}>
                    {currentDecision.action !== 'skip' && currentOverrideCount > 0 && (
                      <TouchableOpacity
                        style={styles.resetOverridesBtn}
                        onPress={clearAllOverridesForCurrent}
                      >
                        <Text style={styles.resetOverridesBtnText}>
                          ↺ Reset {currentOverrideCount} Override{currentOverrideCount === 1 ? '' : 's'}
                        </Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity
                      style={[styles.diffToggleBtn, changesOnly && styles.diffToggleBtnActive]}
                      onPress={() => setChangesOnly(prev => !prev)}
                    >
                      <Text style={[styles.diffToggleText, changesOnly && styles.diffToggleTextActive]}>
                        {changesOnly
                          ? `Showing Differences (${visibleDiffs.length}) • Show All`
                          : `Changed / New: ${changedCount} • Show Differences Only`}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>

              {/* Table Column Headers */}
              <View style={styles.tableHeaderRow}>
                <View
                  style={[
                    styles.columnHeader,
                    styles.leftColumnHeader,
                    currentDecision.action === 'skip' && styles.activeColumnHeaderBlue,
                  ]}
                >
                  <Text style={styles.columnHeaderText}>
                    {isRepeatBooking ? '🗄️ PRIOR STAY IN DB' : '🗄️ CURRENT IN DATABASE'}
                  </Text>
                  <Text style={styles.columnSubheader}>
                    ID: {currentItem.existingDetainee?.id?.substring(0, 16)}...
                  </Text>
                </View>

                <View style={[styles.columnHeader, styles.centerColumnHeader]}>
                  <Text style={styles.columnHeaderTextCenter}>FIELD</Text>
                  <Text style={styles.columnSubheaderCenter}>Status</Text>
                </View>

                <View
                  style={[
                    styles.columnHeader,
                    styles.rightColumnHeader,
                    currentDecision.action === 'merge' && styles.activeColumnHeaderGreen,
                    currentDecision.action === 'create_new' && styles.activeColumnHeaderPurple,
                  ]}
                >
                  <Text style={styles.columnHeaderText}>📊 INCOMING SPREADSHEET</Text>
                  <Text style={styles.columnSubheader}>Row #{currentItem.rowIndex + 1}</Text>
                </View>
              </View>

              {/* Table Rows */}
              {visibleDiffs.length === 0 ? (
                <View style={styles.noDiffsRow}>
                  <Text style={styles.noDiffsText}>
                    All {currentItem.diffs.length} fields are identical between the database and incoming spreadsheet row.
                  </Text>
                </View>
              ) : (
                visibleDiffs.map((diff, dIdx) => {
                  const isChanged = diff.status === 'changed';
                  const isAdded = diff.status === 'added';
                  const isIdentical = diff.status === 'identical';
                  const hasOverride =
                    currentDecision.action !== 'skip' &&
                    Object.prototype.hasOwnProperty.call(currentOverrides, diff.field);
                  const overrideRawVal = hasOverride ? currentOverrides[diff.field] : undefined;
                  const isEditingThis =
                    editingField?.itemId === currentItem.id && editingField?.field === diff.field;

                  const leftVal = formatDiffValue(diff.field, diff.existing);
                  const rightVal = formatDiffValue(
                    diff.field,
                    hasOverride ? (overrideRawVal ?? null) : diff.incoming
                  );
                  const originalIncomingVal = formatDiffValue(diff.field, diff.incoming);

                  const leftHighlight =
                    currentDecision.action === 'skip' ||
                    (currentDecision.action === 'merge' && !hasOverride && (isIdentical || isRepeatBooking));
                  const rightHighlight =
                    hasOverride ||
                    (currentDecision.action === 'merge' && (isChanged || isAdded || isRepeatBooking)) ||
                    currentDecision.action === 'create_new';
                  const willOverwrite =
                    currentDecision.action === 'merge' && !isRepeatBooking && (hasOverride || isChanged || isAdded);
                  const isRepeatStayField =
                    isRepeatBooking && currentDecision.action === 'merge' && REPEAT_STAY_FIELDS.has(diff.field);
                  const isCarriedForward =
                    isRepeatStayField &&
                    hasOverride &&
                    diff.existing !== null &&
                    String(diff.existing).trim() !== '' &&
                    (overrideRawVal ?? null) === diff.existing;

                  return (
                    <View key={diff.field} style={[styles.tableRow, dIdx % 2 === 1 && styles.tableRowAlt]}>
                      {/* Left Cell: Database */}
                      <View
                        style={[
                          styles.cell,
                          styles.leftCell,
                          isCompact && styles.cellCompact,
                          leftHighlight && styles.cellChosenBlue,
                          willOverwrite && styles.cellReplaced,
                        ]}
                      >
                        <Text
                          style={[
                            styles.cellValue,
                            leftVal.isPlaceholder && styles.emptyValue,
                            willOverwrite && styles.cellValueOverwritten,
                          ]}
                        >
                          {leftVal.text}
                        </Text>
                        {currentDecision.action === 'skip' && (
                          <Text style={styles.badgeLeftKept}>✓ PRESERVED</Text>
                        )}
                        {currentDecision.action === 'merge' && isRepeatBooking && !hasOverride && (
                          <Text style={styles.badgeLeftKept}>✓ PRIOR STAY KEPT</Text>
                        )}
                        {currentDecision.action !== 'skip' && !isIdentical && (
                          isRepeatStayField ? (
                            diff.existing !== null && String(diff.existing).trim() !== '' && !isCarriedForward ? (
                              <TouchableOpacity
                                style={styles.useDbBtn}
                                onPress={() => {
                                  setFieldOverride(currentItem.id, diff.field, diff.existing ?? null);
                                  if (isEditingThis) setEditingField(null);
                                }}
                              >
                                <Text style={styles.useDbBtnText}>→ Carry Forward</Text>
                              </TouchableOpacity>
                            ) : null
                          ) : (
                            <TouchableOpacity
                              style={styles.useDbBtn}
                              onPress={() => {
                                setFieldOverride(currentItem.id, diff.field, diff.existing ?? null);
                                if (isEditingThis) setEditingField(null);
                              }}
                            >
                              <Text style={styles.useDbBtnText}>← Keep DB Value</Text>
                            </TouchableOpacity>
                          )
                        )}
                      </View>

                      {/* Center Cell: Attribute & Status */}
                      <View style={[styles.cell, styles.centerCell, isCompact && styles.cellCompact]}>
                        <Text style={styles.fieldLabel}>{diff.label}</Text>
                        {hasOverride ? (
                          <Text style={styles.statusOverridden}>
                            {isCarriedForward ? '📋 Carried Forward' : '✏️ Overridden'}
                          </Text>
                        ) : (
                          <>
                            {isIdentical && <Text style={styles.statusIdentical}>= Same</Text>}
                            {isChanged && <Text style={styles.statusChanged}>⚠️ Changed</Text>}
                            {isAdded && <Text style={styles.statusAdded}>🟢 New Data</Text>}
                            {diff.status === 'removed' && (
                              <Text style={styles.statusRemoved}>
                                {isRepeatStayField ? '— Not Copied' : 'ℹ️ Kept in DB'}
                              </Text>
                            )}
                          </>
                        )}
                      </View>

                      {/* Right Cell: Spreadsheet / Manual Override */}
                      <View
                        style={[
                          styles.cell,
                          styles.rightCell,
                          isCompact && styles.cellCompact,
                          hasOverride
                            ? styles.cellOverridden
                            : rightHighlight &&
                              (currentDecision.action === 'create_new'
                                ? styles.cellChosenPurple
                                : styles.cellChosenGreen),
                          currentDecision.action === 'skip' && (isChanged || isAdded) && styles.cellIgnored,
                        ]}
                      >
                        {isEditingThis ? (
                          <View style={styles.overrideEditorBox}>
                            <TextInput
                              style={styles.overrideInput}
                              value={editingField.draft}
                              onChangeText={(text) =>
                                setEditingField(prev => (prev ? { ...prev, draft: text } : null))
                              }
                              placeholder={
                                diff.field === 'departure_date'
                                  ? 'YYYY-MM-DD (blank = In Custody)'
                                  : diff.field === 'charges'
                                    ? 'Separate multiple with ;'
                                    : 'Enter override value (blank to clear)...'
                              }
                              placeholderTextColor={theme.placeholder}
                              autoFocus
                            />
                            <View style={styles.overrideEditorBtns}>
                              <TouchableOpacity style={styles.overrideSaveBtn} onPress={saveEditingField}>
                                <Text style={styles.overrideSaveBtnText}>Save</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                style={styles.overrideClearBtn}
                                onPress={() => {
                                  setFieldOverride(currentItem.id, diff.field, null);
                                  setEditingField(null);
                                }}
                              >
                                <Text style={styles.overrideClearBtnText}>Clear</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                style={styles.overrideCancelBtn}
                                onPress={() => setEditingField(null)}
                              >
                                <Text style={styles.overrideCancelBtnText}>Cancel</Text>
                              </TouchableOpacity>
                            </View>
                          </View>
                        ) : (
                          <>
                            <Text
                              style={[
                                styles.cellValue,
                                rightVal.isPlaceholder && styles.emptyValue,
                                hasOverride
                                  ? styles.cellValueOverriddenFinal
                                  : rightHighlight &&
                                    (currentDecision.action === 'create_new'
                                      ? styles.cellValuePurple
                                      : styles.cellValueHighlight),
                              ]}
                            >
                              {rightVal.text}
                            </Text>
                            {hasOverride && (
                              <Text style={styles.overrideOrigNote}>
                                Sheet: {originalIncomingVal.text}
                              </Text>
                            )}
                            {hasOverride ? (
                              <Text style={styles.badgeRightOverridden}>
                                {isCarriedForward ? '📋 CARRIED FORWARD (LOGGED)' : '✏️ MANUAL OVERRIDE (LOGGED)'}
                              </Text>
                            ) : (
                              <>
                                {willOverwrite && <Text style={styles.badgeRightApplied}>🟢 WILL UPDATE</Text>}
                                {currentDecision.action === 'merge' && isRepeatBooking && !rightVal.isPlaceholder && (
                                  <Text style={styles.badgeRightApplied}>🟢 NEW STAY</Text>
                                )}
                                {currentDecision.action === 'create_new' && !rightVal.isPlaceholder && (
                                  <Text style={styles.badgeRightPurple}>🟣 NEW PROFILE</Text>
                                )}
                                {currentDecision.action === 'skip' && (
                                  <Text style={styles.badgeRightIgnored}>✕ DROPPED</Text>
                                )}
                              </>
                            )}
                            {currentDecision.action !== 'skip' && (
                              <View style={styles.fieldActionRow}>
                                <TouchableOpacity
                                  style={styles.overrideEditBtn}
                                  onPress={() =>
                                    startEditingField(
                                      diff.field,
                                      hasOverride ? (overrideRawVal ?? '') : (diff.incoming ?? diff.existing ?? '')
                                    )
                                  }
                                >
                                  <Text style={styles.overrideEditBtnText}>✏️ Edit</Text>
                                </TouchableOpacity>
                                {hasOverride && (
                                  <TouchableOpacity
                                    style={styles.overrideRevertBtn}
                                    onPress={() => clearFieldOverride(currentItem.id, diff.field)}
                                  >
                                    <Text style={styles.overrideRevertBtnText}>↺ Revert</Text>
                                  </TouchableOpacity>
                                )}
                              </View>
                            )}
                          </>
                        )}
                      </View>
                    </View>
                  );
                })
              )}
            </View>

            {/* Quick Bulk Action for this specific type */}
            <View style={[styles.bulkShortcutCard, isCompact && styles.bulkShortcutColumn]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.bulkShortcutTitle}>⚡ Batch Action for Similar Records:</Text>
                <Text style={styles.bulkShortcutText}>
                  Apply your current choice ({currentDecision.action.toUpperCase()}) to all{' '}
                  {countsByType[currentItem.matchType] || 0} records of type "{currentItem.matchType}":
                </Text>
              </View>
              <TouchableOpacity
                style={styles.bulkShortcutButton}
                onPress={() =>
                  applyActionToAllOfSameType(
                    currentItem.matchType,
                    currentDecision.action,
                    currentDecision.chosenSource
                  )
                }
              >
                <Text style={styles.bulkShortcutButtonText}>
                  Apply "
                  {currentDecision.action === 'skip'
                    ? 'Keep Database'
                    : currentDecision.action === 'merge'
                      ? isRepeatBooking
                        ? 'Add Repeat Stay'
                        : 'Update from Spreadsheet'
                      : 'Create New'}
                  " to All {currentItem.matchType}
                </Text>
              </TouchableOpacity>
            </View>
          </ScrollView>

          {/* Error display */}
          {errorMessage && (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>⚠️ Error: {errorMessage}</Text>
            </View>
          )}

          {/* Footer Bar */}
          <View style={[styles.footer, isCompact && styles.footerCompact]}>
            {/* Stepper Navigation (steps cleanly through active filteredIndices) */}
            <View style={styles.stepperContainer}>
              <TouchableOpacity
                style={[styles.stepperButton, filteredPos <= 0 && styles.stepperButtonDisabled]}
                disabled={filteredPos <= 0}
                onPress={handlePrev}
              >
                <Text style={styles.stepperButtonText}>⬅️ Prev</Text>
              </TouchableOpacity>

              <Text style={styles.stepperStatusText}>
                Record {filteredPos + 1} of {safeFilteredIndices.length}
              </Text>

              <TouchableOpacity
                style={[
                  styles.stepperButton,
                  filteredPos >= safeFilteredIndices.length - 1 && styles.stepperButtonDisabled,
                ]}
                disabled={filteredPos >= safeFilteredIndices.length - 1}
                onPress={handleNext}
              >
                <Text style={styles.stepperButtonText}>Next ➡️</Text>
              </TouchableOpacity>
            </View>

            {/* Tally & Final Commit Action */}
            <View style={[styles.commitContainer, isCompact && styles.commitContainerCompact]}>
              <View style={[styles.tallyBox, isCompact && styles.tallyBoxCompact]}>
                <Text style={styles.tallyText}>
                  Decisions:{' '}
                  <Text style={{ color: theme.successText, fontWeight: 'bold' }}>{tally.merge} Update/Merge</Text> •{' '}
                  <Text style={{ color: theme.primaryText, fontWeight: 'bold' }}>{tally.skip} Keep DB</Text> •{' '}
                  <Text style={{ color: theme.purpleText, fontWeight: 'bold' }}>{tally.create_new} Split New</Text>
                  {tally.overriddenFields > 0 && (
                    <>
                      {' '}•{' '}
                      <Text style={{ color: theme.warningText, fontWeight: 'bold' }}>
                        ✏️ {tally.overriddenFields} Manual Override{tally.overriddenFields === 1 ? '' : 's'} ({tally.overriddenRecords} rec)
                      </Text>
                    </>
                  )}
                </Text>
                <Text style={styles.cleanCountNotice}>
                  +{cleanRows.length} clean new rows will also be ingested
                </Text>
              </View>

              <TouchableOpacity
                style={[styles.commitButton, committing && styles.commitButtonDisabled]}
                disabled={committing}
                onPress={handleCommit}
              >
                {committing ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text style={styles.commitButtonText}>
                    ✓ Confirm & Ingest All ({cleanRows.length + flaggedItems.length} Total Rows)
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const baseStyles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: '#0f172a',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalContent: {
    width: '100%',
    height: '100%',
    backgroundColor: '#f2fafb',
    display: 'flex',
    flexDirection: 'column',
  },
  header: {
    backgroundColor: '#ffffff',
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
  },
  headerCompact: {
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  title: {
    fontSize: 20,
    fontWeight: '800',
    color: '#0f172a',
  },
  titleCompact: {
    fontSize: 16,
  },
  subTitle: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 3,
  },
  closeButton: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    backgroundColor: '#f1f5f9',
    borderRadius: 8,
  },
  closeButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#475569',
  },
  filterBar: {
    backgroundColor: '#ffffff',
    paddingHorizontal: 24,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  filterBarCompact: {
    paddingHorizontal: 14,
  },
  filterLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
  },
  filterChipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    maxWidth: '100%',
  },
  filterChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 16,
    backgroundColor: '#f1f5f9',
  },
  activeFilterChip: {
    backgroundColor: '#1c576d',
  },
  filterChipDisabled: {
    opacity: 0.45,
  },
  filterChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  activeFilterChipText: {
    color: '#ffffff',
  },
  bodyScroll: {
    flex: 1,
  },
  bodyContainer: {
    padding: 24,
    maxWidth: 1200,
    alignSelf: 'center',
    width: '100%',
  },
  bodyContainerCompact: {
    padding: 12,
  },
  rationaleCard: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 2,
    marginBottom: 16,
  },
  rationaleHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  typeBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  typeBadgeText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '800',
  },
  systemSuggestion: {
    fontSize: 12,
    color: '#1e293b',
  },
  rationaleText: {
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 19,
  },
  repeatLegalCard: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 1.5,
    marginBottom: 16,
    gap: 10,
  },
  repeatLegalHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  repeatLegalTitle: {
    fontSize: 14,
    fontWeight: '800',
  },
  repeatExitPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  repeatExitPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  repeatLegalDesc: {
    fontSize: 12,
    lineHeight: 18,
  },
  repeatLegalPreviewRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  repeatLegalChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    maxWidth: 360,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
    alignItems: 'center',
  },
  repeatLegalChipLabel: {
    fontSize: 11,
    fontWeight: '700',
  },
  repeatLegalChipVal: {
    fontSize: 12,
    fontWeight: '600',
  },
  repeatLegalActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  repeatLegalBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  repeatLegalBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  repeatLegalMatchedNote: {
    fontSize: 12,
    fontWeight: '700',
  },
  choiceSection: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 16,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
  },
  choiceSectionTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0f172a',
    letterSpacing: 0.3,
  },
  choiceSectionSubtitle: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 4,
    marginBottom: 14,
  },
  cardsRow: {
    flexDirection: 'row',
    gap: 14,
  },
  cardsColumn: {
    flexDirection: 'column',
  },
  choiceCard: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 2,
    padding: 14,
    backgroundColor: '#ffffff',
    borderColor: '#cbd5e1',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    minHeight: 155,
  },
  databaseChoiceCard: {
    backgroundColor: '#f2fafb',
  },
  databaseChoiceCardActive: {
    borderColor: '#1c576d',
    backgroundColor: '#e6f8fa',
    borderWidth: 3,
  },
  spreadsheetChoiceCard: {
    backgroundColor: '#f2fafb',
  },
  spreadsheetChoiceCardActive: {
    borderColor: '#059669',
    backgroundColor: '#ecfdf5',
    borderWidth: 3,
  },
  splitChoiceCard: {
    backgroundColor: '#f2fafb',
  },
  splitChoiceCardActive: {
    borderColor: '#7c3aed',
    backgroundColor: '#f5f3ff',
    borderWidth: 3,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
  },
  choiceIcon: {
    fontSize: 20,
  },
  choiceCardTitle: {
    fontSize: 14,
    fontWeight: '800',
    flexShrink: 1,
  },
  choiceCardSubtitle: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 6,
  },
  choiceCardDesc: {
    fontSize: 12,
    color: '#64748b',
    lineHeight: 17,
    flex: 1,
  },
  selectedBanner: {
    paddingVertical: 7,
    borderRadius: 6,
    alignItems: 'center',
    marginTop: 10,
  },
  selectedBannerText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  unselectedBanner: {
    paddingVertical: 7,
    borderRadius: 6,
    alignItems: 'center',
    marginTop: 10,
    backgroundColor: '#e2e8f0',
  },
  unselectedBannerText: {
    color: '#64748b',
    fontSize: 11,
    fontWeight: '600',
  },
  diffTableSection: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    overflow: 'hidden',
    marginBottom: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
  },
  diffTableHeadingBar: {
    padding: 14,
    backgroundColor: '#f2fafb',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  diffTableHeadingRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  diffTableTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0f172a',
  },
  diffTableHint: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1c576d',
    marginTop: 4,
  },
  diffToggleBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
  },
  diffToggleBtnActive: {
    backgroundColor: '#1e293b',
    borderColor: '#1e293b',
  },
  diffToggleText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#334155',
  },
  diffToggleTextActive: {
    color: '#ffffff',
  },
  diffHeadingActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    alignItems: 'center',
  },
  resetOverridesBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#fcd34d',
    backgroundColor: '#fef3c7',
  },
  resetOverridesBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#92400e',
  },
  cellOverridden: {
    backgroundColor: '#fffbeb',
  },
  cellValueOverriddenFinal: {
    color: '#92400e',
    fontWeight: '700',
  },
  overrideOrigNote: {
    fontSize: 10,
    color: '#94a3b8',
    marginTop: 2,
    fontStyle: 'italic',
  },
  statusOverridden: {
    fontSize: 10,
    fontWeight: '800',
    color: '#b45309',
    marginTop: 2,
  },
  badgeRightOverridden: {
    fontSize: 10,
    fontWeight: '800',
    color: '#b45309',
    marginTop: 4,
  },
  useDbBtn: {
    alignSelf: 'flex-start',
    marginTop: 6,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#b4edf4',
  },
  useDbBtnText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#1c576d',
  },
  fieldActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 6,
  },
  overrideEditBtn: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  overrideEditBtnText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#334155',
  },
  overrideRevertBtn: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
    backgroundColor: '#fef3c7',
    borderWidth: 1,
    borderColor: '#fcd34d',
  },
  overrideRevertBtnText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#92400e',
  },
  overrideEditorBox: {
    gap: 6,
  },
  overrideInput: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#f59e0b',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    fontSize: 12,
    color: '#0f172a',
  },
  overrideEditorBtns: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  overrideSaveBtn: {
    backgroundColor: '#d97706',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 5,
  },
  overrideSaveBtnText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '700',
  },
  overrideClearBtn: {
    backgroundColor: '#fee2e2',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 5,
  },
  overrideClearBtnText: {
    color: '#991b1b',
    fontSize: 11,
    fontWeight: '600',
  },
  overrideCancelBtn: {
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 5,
  },
  overrideCancelBtnText: {
    color: '#475569',
    fontSize: 11,
    fontWeight: '600',
  },
  tableHeaderRow: {
    flexDirection: 'row',
    backgroundColor: '#f1f5f9',
    borderBottomWidth: 2,
    borderBottomColor: '#cbd5e1',
  },
  columnHeader: {
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  leftColumnHeader: {
    flex: 2,
    borderRightWidth: 1,
    borderRightColor: '#e2e8f0',
  },
  centerColumnHeader: {
    flex: 1.3,
    alignItems: 'center',
    borderRightWidth: 1,
    borderRightColor: '#e2e8f0',
  },
  rightColumnHeader: {
    flex: 2,
  },
  activeColumnHeaderBlue: {
    backgroundColor: '#d0f3f8',
  },
  activeColumnHeaderGreen: {
    backgroundColor: '#d1fae5',
  },
  activeColumnHeaderPurple: {
    backgroundColor: '#ede9fe',
  },
  columnHeaderText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#0f172a',
  },
  columnSubheader: {
    fontSize: 10,
    color: '#64748b',
    marginTop: 2,
  },
  columnHeaderTextCenter: {
    fontSize: 11,
    fontWeight: '800',
    color: '#475569',
  },
  columnSubheaderCenter: {
    fontSize: 10,
    color: '#94a3b8',
  },
  noDiffsRow: {
    padding: 20,
    alignItems: 'center',
  },
  noDiffsText: {
    fontSize: 13,
    color: '#64748b',
    textAlign: 'center',
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    minHeight: 48,
  },
  tableRowAlt: {
    backgroundColor: '#fafbfc',
  },
  cell: {
    paddingVertical: 9,
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  cellCompact: {
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  leftCell: {
    flex: 2,
    borderRightWidth: 1,
    borderRightColor: '#e2e8f0',
  },
  centerCell: {
    flex: 1.3,
    alignItems: 'center',
    borderRightWidth: 1,
    borderRightColor: '#e2e8f0',
  },
  rightCell: {
    flex: 2,
  },
  cellChosenBlue: {
    backgroundColor: '#e6f8fa',
  },
  cellChosenGreen: {
    backgroundColor: '#f0fdf4',
  },
  cellChosenPurple: {
    backgroundColor: '#f5f3ff',
  },
  cellReplaced: {
    opacity: 0.6,
  },
  cellIgnored: {
    opacity: 0.5,
  },
  cellValue: {
    fontSize: 12,
    color: '#1e293b',
    fontWeight: '500',
  },
  cellValueHighlight: {
    color: '#065f46',
    fontWeight: '700',
  },
  cellValuePurple: {
    color: '#5b21b6',
    fontWeight: '700',
  },
  cellValueOverwritten: {
    textDecorationLine: 'line-through',
    color: '#94a3b8',
  },
  emptyValue: {
    fontStyle: 'italic',
    color: '#94a3b8',
  },
  badgeLeftKept: {
    fontSize: 10,
    fontWeight: '800',
    color: '#1c576d',
    marginTop: 4,
  },
  badgeRightApplied: {
    fontSize: 10,
    fontWeight: '800',
    color: '#059669',
    marginTop: 4,
  },
  badgeRightPurple: {
    fontSize: 10,
    fontWeight: '800',
    color: '#7c3aed',
    marginTop: 4,
  },
  badgeRightIgnored: {
    fontSize: 10,
    fontWeight: '800',
    color: '#94a3b8',
    marginTop: 4,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#334155',
    textAlign: 'center',
  },
  statusIdentical: {
    fontSize: 10,
    color: '#64748b',
    marginTop: 2,
  },
  statusChanged: {
    fontSize: 10,
    fontWeight: '700',
    color: '#d97706',
    marginTop: 2,
  },
  statusAdded: {
    fontSize: 10,
    fontWeight: '700',
    color: '#16a34a',
    marginTop: 2,
  },
  statusRemoved: {
    fontSize: 10,
    color: '#94a3b8',
    marginTop: 2,
  },
  bulkShortcutCard: {
    backgroundColor: '#f2fafb',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginBottom: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  bulkShortcutColumn: {
    flexDirection: 'column',
    alignItems: 'stretch',
  },
  bulkShortcutTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
  },
  bulkShortcutText: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
  bulkShortcutButton: {
    backgroundColor: '#334155',
    paddingVertical: 9,
    paddingHorizontal: 14,
    borderRadius: 8,
    alignItems: 'center',
  },
  bulkShortcutButtonText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  errorBox: {
    backgroundColor: '#fef2f2',
    borderTopWidth: 1,
    borderTopColor: '#fecaca',
    padding: 12,
  },
  errorText: {
    color: '#dc2626',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  footer: {
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    paddingHorizontal: 24,
    paddingVertical: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 14,
  },
  footerCompact: {
    flexDirection: 'column',
    alignItems: 'stretch',
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  stepperContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  stepperButton: {
    paddingVertical: 9,
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: '#f1f5f9',
  },
  stepperButtonDisabled: {
    opacity: 0.4,
  },
  stepperButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#1e293b',
  },
  stepperStatusText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
  },
  commitContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  commitContainerCompact: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 10,
  },
  tallyBox: {
    alignItems: 'flex-end',
  },
  tallyBoxCompact: {
    alignItems: 'center',
  },
  tallyText: {
    fontSize: 12,
    color: '#334155',
    textAlign: 'center',
  },
  cleanCountNotice: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
  },
  commitButton: {
    backgroundColor: '#059669',
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 10,
    alignItems: 'center',
    shadowColor: '#059669',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
  },
  commitButtonDisabled: {
    backgroundColor: '#94a3b8',
  },
  commitButtonText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '700',
  },
});
