import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { PenpalGroup, PenpalVolunteer } from '../services/dataService';
import { ThemeColors } from '../theme/colors';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';
import { PenpalGroupBadge } from './PenpalGroupBadge';

export type VolunteerSortMode = 'name' | 'least_active' | 'most_active';

interface PenpalVolunteerPickerProps {
  volunteers: PenpalVolunteer[];
  selectedId: string;
  onSelect: (volunteerId: string) => void;
  /** 'modal' opens a centered searchable picker modal (best for pages, tables, filter bars).
   *  'inline' renders a compact expandable searchable combobox inline (best inside existing Modals to avoid nested iOS Modal issues). */
  presentation?: 'modal' | 'inline';
  /** For 'inline' mode: whether the search list starts expanded when no volunteer is selected yet. */
  defaultExpanded?: boolean;
  /** Optional loading indicator while volunteers are fetched asynchronously. */
  loading?: boolean;
  disabled?: boolean;
  placeholder?: string;
  modalTitle?: string;
  modalSubtitle?: string;
  allowClear?: boolean;
  clearLabel?: string;
  defaultSort?: VolunteerSortMode;
  /** Optional legacy/free-text name hint (e.g. in Legacy Linker) to bubble likely matches to the top. */
  suggestedMatchText?: string;
  /** Compact trigger styling for tight table/row layouts (like Legacy Linker). */
  compact?: boolean;
  /** Max height of the scrollable list in inline mode (default 220). */
  inlineMaxHeight?: number;
  /** Optional map of groupId -> PenpalGroup to display color-themed group badges on volunteer rows. */
  groupById?: Map<number, PenpalGroup>;
  /** Optional message shown when `volunteers` is empty (overrides default hint). */
  emptyMessage?: string;
}

function getMatchScore(volunteer: PenpalVolunteer, hint: string): number {
  const normHint = hint.trim().toLowerCase();
  if (!normHint) return 0;
  const name = (volunteer.name || '').trim().toLowerCase();
  const email = (volunteer.email || '').trim().toLowerCase();
  const emailLocal = email.split('@')[0] || '';

  if (name === normHint) return 100;
  if (name.startsWith(normHint) || normHint.startsWith(name)) return 80;
  if (name.includes(normHint) || emailLocal.includes(normHint)) return 60;

  const hintTokens = normHint.split(/[\s._-]+/).filter(t => t.length >= 2);
  if (hintTokens.length === 0) return 0;
  let tokenHits = 0;
  for (const token of hintTokens) {
    if (name.includes(token) || emailLocal.includes(token)) {
      tokenHits += 1;
    }
  }
  if (tokenHits === 0) return 0;
  return Math.round((tokenHits / hintTokens.length) * 50);
}

function isDedicatedPenpal(volunteer: PenpalVolunteer): boolean {
  return !volunteer.role || volunteer.role === 'penpal';
}

function isAdminOrAnalyst(volunteer: PenpalVolunteer): boolean {
  const role = (volunteer.role || '').toLowerCase();
  return role === 'admin' || role === 'analyst';
}

function formatTeamRoleTag(role?: string): string | null {
  if (!role || role === 'penpal') return null;
  if (role === 'penpal_coordinator') return 'COORDINATOR';
  return role.toUpperCase();
}

function getCaseloadColors(activeMatches: number, theme: ThemeColors): { bg: string; border: string; text: string } {
  if (activeMatches === 0) {
    return { bg: theme.successBg, border: theme.successBorder, text: theme.successText };
  }
  if (activeMatches >= 5) {
    return { bg: theme.warningBg, border: theme.warningBorder, text: theme.warningText };
  }
  return { bg: theme.accentTint, border: theme.accentBorder, text: theme.primaryText };
}

interface VolunteerSearchListProps {
  volunteers: PenpalVolunteer[];
  selectedId: string;
  onSelect: (volunteerId: string) => void;
  loading?: boolean;
  allowClear?: boolean;
  clearLabel?: string;
  defaultSort?: VolunteerSortMode;
  suggestedMatchText?: string;
  maxListHeight?: number;
  autoFocusSearch?: boolean;
  onRequestClose?: () => void;
  groupById?: Map<number, PenpalGroup>;
  emptyMessage?: string;
}

function VolunteerSearchList({
  volunteers,
  selectedId,
  onSelect,
  loading = false,
  allowClear = false,
  clearLabel = 'All Volunteers',
  defaultSort = 'name',
  suggestedMatchText,
  maxListHeight = 320,
  autoFocusSearch = false,
  onRequestClose,
  groupById,
  emptyMessage,
}: VolunteerSearchListProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const [query, setQuery] = useState('');
  const [sortMode, setSortMode] = useState<VolunteerSortMode>(defaultSort);
  const [includeStaffAccounts, setIncludeStaffAccounts] = useState<boolean>(false);
  const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    setSortMode(defaultSort);
  }, [defaultSort]);

  useEffect(() => {
    if (autoFocusSearch) {
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [autoFocusSearch]);

  const suggestedScores = useMemo(() => {
    const map = new Map<string, number>();
    if (!suggestedMatchText || !suggestedMatchText.trim()) return map;
    for (const v of volunteers) {
      const score = getMatchScore(v, suggestedMatchText);
      if (score > 0) map.set(v.id, score);
    }
    return map;
  }, [volunteers, suggestedMatchText]);

  const staffAccountCount = useMemo(
    () => volunteers.filter(isAdminOrAnalyst).length,
    [volunteers]
  );

  const visiblePool = useMemo(
    () =>
      includeStaffAccounts
        ? volunteers
        : volunteers.filter(v => !isAdminOrAnalyst(v) || (selectedId !== '' && v.id === selectedId)),
    [volunteers, includeStaffAccounts, selectedId]
  );

  const filteredVolunteers = useMemo(() => {
    const tokens = query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    const matched = tokens.length === 0
      ? [...visiblePool]
      : visiblePool.filter(v => {
          const haystack = `${v.name || ''} ${v.email || ''}`.toLowerCase();
          return tokens.every(tok => haystack.includes(tok));
        });

    matched.sort((a, b) => {
      // Dedicated `penpal` users always sort above non-penpal team roles (coordinator/analyst/admin sort to the bottom)
      const aDedicated = isDedicatedPenpal(a) ? 0 : 1;
      const bDedicated = isDedicatedPenpal(b) ? 0 : 1;
      if (aDedicated !== bDedicated) return aDedicated - bDedicated;

      // When search is empty and a legacy hint is provided, bubble strong name matches to top within each tier
      if (tokens.length === 0 && suggestedScores.size > 0) {
        const sa = suggestedScores.get(a.id) || 0;
        const sb = suggestedScores.get(b.id) || 0;
        if (sa !== sb) return sb - sa;
      }

      if (sortMode === 'least_active') {
        if (a.activeMatches !== b.activeMatches) return a.activeMatches - b.activeMatches;
      } else if (sortMode === 'most_active') {
        if (a.activeMatches !== b.activeMatches) return b.activeMatches - a.activeMatches;
      }
      return (a.name || a.email).localeCompare(b.name || b.email, undefined, { sensitivity: 'base' });
    });

    return matched;
  }, [visiblePool, query, sortMode, suggestedScores]);

  const handleKeyPress = (e: any) => {
    if (Platform.OS !== 'web') return;
    const key = e?.nativeEvent?.key;
    if (key === 'Escape') {
      onRequestClose?.();
    } else if (key === 'Enter' && filteredVolunteers.length === 1) {
      e.preventDefault?.();
      onSelect(filteredVolunteers[0].id);
    }
  };

  if (loading) {
    return (
      <View style={styles.stateBox}>
        <ActivityIndicator size="small" color={theme.primaryText} />
        <Text style={styles.stateText}>Loading penpal volunteers…</Text>
      </View>
    );
  }

  if (volunteers.length === 0) {
    return (
      <View style={styles.stateBox}>
        <Text style={styles.stateText}>
          {emptyMessage || 'No active penpal-eligible accounts are available yet. Ask an Admin to invite volunteer accounts.'}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.listContainer}>
      {/* Search bar */}
      <View style={styles.searchRow}>
        <TextInput
          ref={inputRef}
          style={styles.searchInput}
          placeholder="Search volunteer by name or email…"
          placeholderTextColor={theme.placeholder}
          value={query}
          onChangeText={setQuery}
          onKeyPress={handleKeyPress}
          autoCapitalize="none"
          autoCorrect={false}
        />
        {query.length > 0 && (
          <TouchableOpacity
            style={styles.clearQueryBtn}
            onPress={() => setQuery('')}
            accessibilityLabel="Clear volunteer search"
          >
            <Text style={styles.clearQueryText}>✕</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Sort pills, admin/analyst toggle & result counter */}
      <View style={styles.controlsRow}>
        <View style={styles.sortPills}>
          {(
            [
              { key: 'name', label: 'Name A–Z' },
              { key: 'least_active', label: 'Fewest Matched' },
              { key: 'most_active', label: 'Most Matched' },
            ] as const
          ).map(opt => {
            const active = sortMode === opt.key;
            return (
              <TouchableOpacity
                key={opt.key}
                style={[styles.sortChip, active && styles.sortChipActive]}
                onPress={() => setSortMode(opt.key)}
              >
                <Text style={[styles.sortChipText, active && styles.sortChipTextActive]}>
                  {opt.label}
                </Text>
              </TouchableOpacity>
            );
          })}
          {staffAccountCount > 0 && (
            <TouchableOpacity
              style={[styles.staffToggleChip, includeStaffAccounts && styles.staffToggleChipActive]}
              onPress={() => setIncludeStaffAccounts(prev => !prev)}
              accessibilityRole="button"
            >
              <Text
                style={[
                  styles.staffToggleChipText,
                  includeStaffAccounts && styles.staffToggleChipTextActive,
                ]}
              >
                {includeStaffAccounts
                  ? `✓ Admins/Analysts (${staffAccountCount})`
                  : `+ Include Admins/Analysts (${staffAccountCount})`}
              </Text>
            </TouchableOpacity>
          )}
        </View>
        <Text style={styles.resultCountText}>
          {filteredVolunteers.length === visiblePool.length
            ? `${visiblePool.length} volunteer${visiblePool.length === 1 ? '' : 's'}`
            : `${filteredVolunteers.length} of ${visiblePool.length}`}
        </Text>
      </View>

      {/* Optional Clear / All Volunteers item */}
      {allowClear && query.trim().length === 0 && (
        <TouchableOpacity
          style={[styles.optionRow, !selectedId && styles.optionRowSelected]}
          onPress={() => onSelect('')}
        >
          <View style={{ flex: 1 }}>
            <Text style={[styles.optionName, !selectedId && styles.optionNameSelected]}>
              {clearLabel}
            </Text>
            <Text style={styles.optionSub}>Show or include all volunteers</Text>
          </View>
          {!selectedId && <Text style={styles.checkMark}>✓</Text>}
        </TouchableOpacity>
      )}

      {/* Virtualized list */}
      {filteredVolunteers.length === 0 ? (
        <View style={styles.stateBox}>
          <Text style={styles.stateText}>
            {query.trim()
              ? `No volunteers match "${query.trim()}".`
              : 'No dedicated penpal volunteers found.'}
          </Text>
          <View style={styles.emptyActionRow}>
            {query.trim().length > 0 && (
              <TouchableOpacity style={styles.resetSearchBtn} onPress={() => setQuery('')}>
                <Text style={styles.resetSearchBtnText}>Clear Search</Text>
              </TouchableOpacity>
            )}
            {!includeStaffAccounts && staffAccountCount > 0 && (
              <TouchableOpacity
                style={styles.staffToggleChip}
                onPress={() => setIncludeStaffAccounts(true)}
              >
                <Text style={styles.staffToggleChipText}>
                  + Include Admins/Analysts ({staffAccountCount})
                </Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      ) : (
        <FlatList
          data={filteredVolunteers}
          keyExtractor={item => item.id}
          style={[styles.flatList, { maxHeight: maxListHeight }]}
          contentContainerStyle={{ gap: 6, paddingBottom: 2 }}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
          initialNumToRender={15}
          maxToRenderPerBatch={20}
          windowSize={7}
          renderItem={({ item }) => {
            const isSelected = selectedId === item.id;
            const caseloadStyle = getCaseloadColors(item.activeMatches, theme);
            const isSuggested = query.trim().length === 0 && (suggestedScores.get(item.id) || 0) >= 40;
            const roleTag = formatTeamRoleTag(item.role);
            return (
              <TouchableOpacity
                style={[styles.optionRow, isSelected && styles.optionRowSelected]}
                onPress={() => onSelect(item.id)}
                activeOpacity={0.75}
              >
                <View style={{ flex: 1, minWidth: 140 }}>
                  <View style={styles.optionTitleRow}>
                    <Text
                      style={[styles.optionName, isSelected && styles.optionNameSelected]}
                      numberOfLines={1}
                    >
                      {item.name}
                    </Text>
                    {roleTag && (
                      <View style={styles.roleTagPill}>
                        <Text style={styles.roleTagText}>{roleTag}</Text>
                      </View>
                    )}
                    {groupById && (item.groupIds || []).map(gid => {
                      const g = groupById.get(gid);
                      return g ? <PenpalGroupBadge key={gid} name={g.name} color={g.color} /> : null;
                    })}
                    {isSuggested && (
                      <View style={styles.suggestedPill}>
                        <Text style={styles.suggestedPillText}>Likely match</Text>
                      </View>
                    )}
                  </View>
                  <Text style={styles.optionSub} numberOfLines={1}>
                    {item.email}
                  </Text>
                </View>
                <View style={styles.optionRight}>
                  <View
                    style={[
                      styles.caseloadBadge,
                      { backgroundColor: caseloadStyle.bg, borderColor: caseloadStyle.border },
                    ]}
                  >
                    <Text style={[styles.caseloadBadgeText, { color: caseloadStyle.text }]}>
                      {item.activeMatches} matched
                    </Text>
                  </View>
                  {isSelected && <Text style={styles.checkMark}>✓</Text>}
                </View>
              </TouchableOpacity>
            );
          }}
        />
      )}
    </View>
  );
}

export function PenpalVolunteerPicker({
  volunteers,
  selectedId,
  onSelect,
  presentation = 'modal',
  defaultExpanded = false,
  loading = false,
  disabled = false,
  placeholder = 'Select a volunteer account…',
  modalTitle = 'Select Penpal Volunteer',
  modalSubtitle,
  allowClear = false,
  clearLabel = 'All Volunteers',
  defaultSort = 'name',
  suggestedMatchText,
  compact = false,
  inlineMaxHeight = 220,
  groupById,
  emptyMessage,
}: PenpalVolunteerPickerProps) {
  const styles = useThemedStyles(baseStyles);
  const [modalOpen, setModalOpen] = useState(false);
  const [inlineExpanded, setInlineExpanded] = useState(defaultExpanded && !selectedId);

  const selectedVolunteer = useMemo(
    () => volunteers.find(v => v.id === selectedId) || null,
    [volunteers, selectedId]
  );

  // Sync expansion if defaultExpanded changes or selectedId becomes empty while mounted
  useEffect(() => {
    if (presentation === 'inline') {
      setInlineExpanded(defaultExpanded && !selectedId);
    }
  }, [presentation, defaultExpanded]);

  const handleChoose = (id: string) => {
    onSelect(id);
    if (presentation === 'modal') {
      setModalOpen(false);
    } else {
      setInlineExpanded(false);
    }
  };

  const triggerText = selectedVolunteer
    ? selectedVolunteer.name
    : allowClear
    ? clearLabel
    : placeholder;

  const isPlaceholder = !selectedVolunteer && !allowClear;

  return (
    <View style={styles.wrapper}>
      {/* Compact Trigger */}
      <View style={styles.triggerOuter}>
        <TouchableOpacity
          style={[
            styles.triggerBtn,
            compact && styles.triggerBtnCompact,
            selectedVolunteer && styles.triggerBtnSelected,
            disabled && styles.triggerBtnDisabled,
          ]}
          disabled={disabled}
          activeOpacity={0.75}
          onPress={() => {
            if (presentation === 'modal') {
              setModalOpen(true);
            } else {
              setInlineExpanded(prev => !prev);
            }
          }}
          accessibilityLabel={modalTitle}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text
              style={[
                styles.triggerPrimaryText,
                compact && styles.triggerPrimaryTextCompact,
                isPlaceholder && styles.triggerPlaceholderText,
              ]}
              numberOfLines={1}
            >
              {loading && !selectedVolunteer ? 'Loading volunteers…' : triggerText}
            </Text>
            {selectedVolunteer && !compact && (
              <Text style={styles.triggerSubText} numberOfLines={1}>
                {selectedVolunteer.email} • {selectedVolunteer.activeMatches} matched
              </Text>
            )}
          </View>

          {selectedVolunteer && compact && (
            <View style={styles.compactCountPill}>
              <Text style={styles.compactCountText}>{selectedVolunteer.activeMatches}</Text>
            </View>
          )}

          {allowClear && selectedVolunteer && !disabled && (
            <TouchableOpacity
              style={styles.triggerClearBtn}
              onPress={e => {
                e.stopPropagation?.();
                onSelect('');
              }}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              accessibilityLabel="Clear selected volunteer"
            >
              <Text style={styles.triggerClearText}>✕</Text>
            </TouchableOpacity>
          )}

          <Text style={styles.chevron}>
            {presentation === 'inline' && inlineExpanded ? '▲' : '▾'}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Inline expandable combobox panel */}
      {presentation === 'inline' && inlineExpanded && !disabled && (
        <View style={styles.inlinePanel}>
          <VolunteerSearchList
            volunteers={volunteers}
            selectedId={selectedId}
            onSelect={handleChoose}
            loading={loading}
            allowClear={allowClear}
            clearLabel={clearLabel}
            defaultSort={defaultSort}
            suggestedMatchText={suggestedMatchText}
            maxListHeight={inlineMaxHeight}
            autoFocusSearch
            onRequestClose={() => setInlineExpanded(false)}
            groupById={groupById}
            emptyMessage={emptyMessage}
          />
        </View>
      )}

      {/* Modal picker */}
      {presentation === 'modal' && (
        <Modal
          visible={modalOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setModalOpen(false)}
        >
          <KeyboardAvoidingView
            style={styles.modalBackdrop}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          >
            <View style={styles.modalCard}>
              <View style={styles.modalHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.modalTitle}>{modalTitle}</Text>
                  {modalSubtitle ? (
                    <Text style={styles.modalSubtitle} numberOfLines={2}>
                      {modalSubtitle}
                    </Text>
                  ) : null}
                </View>
                <TouchableOpacity
                  style={styles.modalCloseBtn}
                  onPress={() => setModalOpen(false)}
                  accessibilityLabel="Close volunteer picker"
                >
                  <Text style={styles.modalCloseText}>✕</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.modalBody}>
                <VolunteerSearchList
                  volunteers={volunteers}
                  selectedId={selectedId}
                  onSelect={handleChoose}
                  loading={loading}
                  allowClear={allowClear}
                  clearLabel={clearLabel}
                  defaultSort={defaultSort}
                  suggestedMatchText={suggestedMatchText}
                  maxListHeight={360}
                  autoFocusSearch
                  onRequestClose={() => setModalOpen(false)}
                  groupById={groupById}
                  emptyMessage={emptyMessage}
                />
              </View>
            </View>
          </KeyboardAvoidingView>
        </Modal>
      )}
    </View>
  );
}

const baseStyles = StyleSheet.create({
  wrapper: {
    width: '100%',
  },
  triggerOuter: {
    width: '100%',
  },
  triggerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 44,
  },
  triggerBtnCompact: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    minHeight: 36,
  },
  triggerBtnSelected: {
    borderColor: '#b4edf4',
    backgroundColor: '#f8fbff',
  },
  triggerBtnDisabled: {
    opacity: 0.55,
  },
  triggerPrimaryText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#0f172a',
  },
  triggerPrimaryTextCompact: {
    fontSize: 12,
  },
  triggerPlaceholderText: {
    color: '#64748b',
    fontWeight: '500',
  },
  triggerSubText: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
  },
  compactCountPill: {
    backgroundColor: '#e6f8fa',
    borderColor: '#b4edf4',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  compactCountText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#1c576d',
  },
  triggerClearBtn: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: '#e2e8f0',
  },
  triggerClearText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  chevron: {
    fontSize: 12,
    color: '#64748b',
    fontWeight: '700',
  },
  inlinePanel: {
    marginTop: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    backgroundColor: '#ffffff',
    padding: 10,
  },
  listContainer: {
    gap: 8,
  },
  searchRow: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    backgroundColor: '#f2fafb',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: 8,
    paddingRight: 32,
    fontSize: 13,
    color: '#0f172a',
  },
  clearQueryBtn: {
    position: 'absolute',
    right: 8,
    padding: 4,
  },
  clearQueryText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  sortPills: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
  },
  sortChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  sortChipActive: {
    backgroundColor: '#e6f8fa',
    borderColor: '#1c576d',
  },
  sortChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  sortChipTextActive: {
    color: '#1c576d',
  },
  staffToggleChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#8fdce6',
  },
  staffToggleChipActive: {
    backgroundColor: '#1c576d',
    borderColor: '#1c576d',
  },
  staffToggleChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1c576d',
  },
  staffToggleChipTextActive: {
    color: '#ffffff',
  },
  emptyActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
  },
  resultCountText: {
    fontSize: 11,
    color: '#64748b',
    fontWeight: '600',
  },
  flatList: {
    width: '100%',
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    backgroundColor: '#f2fafb',
  },
  optionRowSelected: {
    backgroundColor: '#e6f8fa',
    borderColor: '#1c576d',
  },
  optionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  optionName: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
    flexShrink: 1,
  },
  optionNameSelected: {
    color: '#1c576d',
  },
  optionSub: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 1,
  },
  suggestedPill: {
    backgroundColor: '#fef3c7',
    borderColor: '#fde68a',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  suggestedPillText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#92400e',
  },
  roleTagPill: {
    backgroundColor: '#f1f5f9',
    borderColor: '#cbd5e1',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  roleTagText: {
    fontSize: 9,
    fontWeight: '700',
    color: '#475569',
  },
  optionRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  caseloadBadge: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  caseloadBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  checkMark: {
    fontSize: 14,
    fontWeight: '800',
    color: '#1c576d',
  },
  stateBox: {
    padding: 16,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#f2fafb',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  stateText: {
    fontSize: 12,
    color: '#64748b',
    textAlign: 'center',
  },
  resetSearchBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#b4edf4',
  },
  resetSearchBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1c576d',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.58)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    width: '100%',
    maxWidth: 520,
    maxHeight: '85%',
    overflow: 'hidden',
  },
  modalHeader: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0f172a',
  },
  modalSubtitle: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
  modalCloseBtn: {
    padding: 6,
    borderRadius: 6,
    backgroundColor: '#f1f5f9',
  },
  modalCloseText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#64748b',
  },
  modalBody: {
    padding: 14,
  },
});
