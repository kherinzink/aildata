import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { CanonicalFacilityOption } from '../services/dataService';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';

const EMPTY_FACILITY_PLACEHOLDERS = new Set([
  'none',
  'n/a',
  'na',
  '-',
  '--',
  '?',
  'null',
  'unknown',
  '0',
  'false',
  'true',
]);

export function normalizeFacilityKey(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function isBlankOrPlaceholderFacility(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (/^#(REF!|N\/A|VALUE!|NAME\?|DIV\/0!|NUM!|NULL!|SPILL!|CALC!|GETTING_DATA)$/i.test(trimmed)) return true;
  if (/^unclear\b/i.test(trimmed)) return true;
  return EMPTY_FACILITY_PLACEHOLDERS.has(trimmed.toLowerCase());
}

/**
 * Matches a user-entered string against canonical facility names (first) and saved aliases (second).
 */
export function findMatchingCanonicalFacility(
  raw: string,
  facilities: CanonicalFacilityOption[]
): CanonicalFacilityOption | null {
  const key = normalizeFacilityKey(raw);
  if (!key) return null;
  for (const f of facilities) {
    if (normalizeFacilityKey(f.name) === key) return f;
  }
  for (const f of facilities) {
    if (Array.isArray(f.aliases) && f.aliases.some(a => normalizeFacilityKey(a) === key)) {
      return f;
    }
  }
  return null;
}

export interface FacilityPickerInputProps {
  facilities: CanonicalFacilityOption[];
  loading?: boolean;
  value: string;
  onChangeText: (val: string) => void;
  confirmNew: boolean;
  onConfirmNewChange: (confirmed: boolean) => void;
  placeholder?: string;
  noteFieldHint?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  defaultOpen?: boolean;
  maxListHeight?: number;
  onSubmitEditing?: () => void;
}

export function FacilityPickerInput({
  facilities,
  loading = false,
  value,
  onChangeText,
  confirmNew,
  onConfirmNewChange,
  placeholder = 'Search canonical facilities…',
  noteFieldHint = 'Came From Note / Sent To Note',
  disabled = false,
  autoFocus = false,
  defaultOpen = false,
  maxListHeight = 170,
  onSubmitEditing,
}: FacilityPickerInputProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const [focused, setFocused] = useState(defaultOpen);

  const trimmed = value.trim();
  const normQuery = useMemo(() => normalizeFacilityKey(value), [value]);
  const hasFormulaPrefix = /^[=+@]/.test(trimmed);
  const isTooLong = trimmed.length > 120;
  const isPlaceholder = isBlankOrPlaceholderFacility(trimmed);

  // Pre-index normalized canonical names and aliases once per facilities list update
  const indexedFacilities = useMemo(
    () =>
      facilities.map(fac => ({
        fac,
        normName: normalizeFacilityKey(fac.name),
        normAliases: Array.isArray(fac.aliases)
          ? fac.aliases.map(raw => ({ raw, norm: normalizeFacilityKey(raw) }))
          : [],
      })),
    [facilities]
  );

  const exactMatch = useMemo(() => {
    if (!trimmed || isPlaceholder || !normQuery) return null;
    for (const item of indexedFacilities) {
      if (item.normName === normQuery) return item.fac;
    }
    for (const item of indexedFacilities) {
      if (item.normAliases.some(a => a.norm === normQuery)) return item.fac;
    }
    return null;
  }, [trimmed, isPlaceholder, normQuery, indexedFacilities]);

  const needsNewConfirmation =
    Boolean(trimmed) && !isPlaceholder && !hasFormulaPrefix && !isTooLong && !exactMatch;

  const filtered = useMemo(() => {
    if (!normQuery) return indexedFacilities.slice(0, 40);
    const out: typeof indexedFacilities = [];
    for (const item of indexedFacilities) {
      if (item.normName.includes(normQuery) || item.normAliases.some(a => a.norm.includes(normQuery))) {
        out.push(item);
        if (out.length >= 40) break;
      }
    }
    return out;
  }, [indexedFacilities, normQuery]);

  const showDropdown = !disabled && (defaultOpen || focused);

  const handleTextChange = (next: string) => {
    onChangeText(next);
    if (confirmNew) onConfirmNewChange(false);
  };

  const handleSelectFacility = (fac: CanonicalFacilityOption) => {
    onChangeText(fac.name);
    onConfirmNewChange(false);
    if (!defaultOpen) setFocused(false);
  };

  const handleClear = () => {
    onChangeText('');
    onConfirmNewChange(false);
  };

  return (
    <View style={styles.wrapper}>
      <View style={styles.inputRow}>
        <TextInput
          style={[
            styles.input,
            (hasFormulaPrefix || isTooLong) && styles.inputDanger,
            needsNewConfirmation && !confirmNew && styles.inputWarn,
            exactMatch && styles.inputMatched,
          ]}
          value={value}
          onChangeText={handleTextChange}
          placeholder={placeholder}
          placeholderTextColor={theme.placeholder}
          editable={!disabled}
          autoFocus={autoFocus}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            if (!defaultOpen) {
              setTimeout(() => setFocused(false), 160);
            }
          }}
          onSubmitEditing={onSubmitEditing}
          onKeyPress={(e: any) => {
            if (Platform.OS === 'web' && e?.nativeEvent?.key === 'Enter' && onSubmitEditing) {
              e.preventDefault?.();
              onSubmitEditing();
            }
          }}
        />
        {Boolean(value) && !disabled && (
          <TouchableOpacity
            style={styles.clearBtn}
            onPress={handleClear}
            accessibilityLabel="Clear facility"
          >
            <Text style={styles.clearBtnText}>✕</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Matched Canonical Status */}
      {exactMatch && (
        <Text style={styles.matchedHint}>
          ✓ Canonical facility: <Text style={{ fontWeight: '700' }}>{exactMatch.name}</Text>
          {normalizeFacilityKey(trimmed) !== normalizeFacilityKey(exactMatch.name)
            ? ` (matched alias “${trimmed}”)`
            : ''}
        </Text>
      )}

      {/* Formula / Length Validation */}
      {hasFormulaPrefix && (
        <Text style={styles.errorText}>Facility name cannot start with =, +, or @.</Text>
      )}
      {isTooLong && (
        <Text style={styles.errorText}>Facility name cannot exceed 120 characters.</Text>
      )}

      {/* Canonical Suggestions List */}
      {showDropdown && (
        <View style={styles.dropdownBox}>
          {loading ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator size="small" color={theme.primary} />
              <Text style={styles.loadingText}>Loading canonical facilities…</Text>
            </View>
          ) : filtered.length === 0 ? (
            <Text style={styles.emptyListText}>
              {facilities.length === 0
                ? 'No canonical facilities loaded yet.'
                : `No canonical facility matches “${trimmed}”.`}
            </Text>
          ) : (
            <ScrollView
              style={{ maxHeight: maxListHeight }}
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
            >
              {filtered.map(({ fac, normName, normAliases }) => {
                const isSelected = exactMatch?.id === fac.id;
                const matchedAlias =
                  normQuery && !normName.includes(normQuery)
                    ? normAliases.find(a => a.norm.includes(normQuery))?.raw || null
                    : null;
                return (
                  <TouchableOpacity
                    key={fac.id}
                    style={[styles.optionRow, isSelected && styles.optionRowSelected]}
                    onPress={() => handleSelectFacility(fac)}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.optionName, isSelected && styles.optionNameSelected]} numberOfLines={1}>
                        {fac.isHome ? '🏠 ' : ''}
                        {fac.name}
                      </Text>
                      {matchedAlias ? (
                        <Text style={styles.optionAlias}>alias: {matchedAlias}</Text>
                      ) : fac.aliases.length > 0 ? (
                        <Text style={styles.optionAlias} numberOfLines={1}>
                          aliases: {fac.aliases.slice(0, 3).join(', ')}
                          {fac.aliases.length > 3 ? ` +${fac.aliases.length - 3}` : ''}
                        </Text>
                      ) : null}
                    </View>
                    {isSelected && <Text style={styles.selectedCheck}>✓</Text>}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}
        </View>
      )}

      {/* Explicit New-Facility Confirmation Gate */}
      {needsNewConfirmation && !disabled && (
        confirmNew ? (
          <View style={styles.confirmedBox}>
            <Text style={styles.confirmedText}>
              ✓ Confirmed: <Text style={{ fontWeight: '700' }}>“{trimmed}”</Text> will be created as a new canonical facility on save.
            </Text>
            <TouchableOpacity onPress={() => onConfirmNewChange(false)} style={styles.undoBtn}>
              <Text style={styles.undoBtnText}>Undo</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.confirmPromptBox}>
            <Text style={styles.confirmPromptText}>
              <Text style={{ fontWeight: '700' }}>“{trimmed}”</Text> is not an existing canonical facility. Select one above, put free-text context in <Text style={{ fontWeight: '700' }}>{noteFieldHint}</Text>, or explicitly confirm creating it:
            </Text>
            <TouchableOpacity
              style={styles.confirmBtn}
              onPress={() => onConfirmNewChange(true)}
            >
              <Text style={styles.confirmBtnText}>+ Confirm New Facility “{trimmed}”</Text>
            </TouchableOpacity>
          </View>
        )
      )}
    </View>
  );
}

const baseStyles = StyleSheet.create({
  wrapper: {
    gap: 6,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    position: 'relative',
  },
  input: {
    flex: 1,
    minWidth: 0,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    paddingRight: 32,
    fontSize: 13,
    color: '#0f172a',
    backgroundColor: '#ffffff',
  },
  inputMatched: {
    borderColor: '#16a34a',
  },
  inputWarn: {
    borderColor: '#d97706',
  },
  inputDanger: {
    borderColor: '#dc2626',
  },
  clearBtn: {
    position: 'absolute',
    right: 6,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  clearBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
  },
  matchedHint: {
    fontSize: 11,
    color: '#15803d',
  },
  errorText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#dc2626',
  },
  dropdownBox: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    backgroundColor: '#f8fafc',
    overflow: 'hidden',
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
  },
  loadingText: {
    fontSize: 12,
    color: '#64748b',
  },
  emptyListText: {
    fontSize: 12,
    color: '#64748b',
    fontStyle: 'italic',
    padding: 10,
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    backgroundColor: '#ffffff',
    gap: 8,
  },
  optionRowSelected: {
    backgroundColor: '#e6f8fa',
  },
  optionName: {
    fontSize: 13,
    fontWeight: '600',
    color: '#1e293b',
  },
  optionNameSelected: {
    color: '#1c576d',
    fontWeight: '700',
  },
  optionAlias: {
    fontSize: 10,
    color: '#64748b',
    marginTop: 1,
  },
  selectedCheck: {
    fontSize: 13,
    fontWeight: '800',
    color: '#1c576d',
  },
  confirmPromptBox: {
    backgroundColor: '#fef3c7',
    borderWidth: 1,
    borderColor: '#fcd34d',
    borderRadius: 8,
    padding: 9,
    gap: 8,
  },
  confirmPromptText: {
    fontSize: 11,
    color: '#92400e',
    lineHeight: 16,
  },
  confirmBtn: {
    alignSelf: 'flex-start',
    backgroundColor: '#1c576d',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  confirmBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#ffffff',
  },
  confirmedBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: '#f0fdf4',
    borderWidth: 1,
    borderColor: '#86efac',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  confirmedText: {
    flex: 1,
    fontSize: 11,
    color: '#15803d',
    lineHeight: 16,
  },
  undoBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#86efac',
    backgroundColor: '#ffffff',
  },
  undoBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#15803d',
  },
});
