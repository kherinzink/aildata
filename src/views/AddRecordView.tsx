import React, { useState, useEffect, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Modal,
  useWindowDimensions
} from 'react-native';
import {
  analyzeBatchRecords,
  commitCuratedBatch,
  EXIT_OUTCOMES,
  insertRecord,
  getAnalyticsOptions,
  getPenpalVolunteers,
  getCanonicalFacilities,
  CanonicalFacilityOption,
  validateDirectEditAge,
  validateDirectEditDaysPrior,
  isValidCalendarYMD,
  AnalyticsOptions,
  PenpalVolunteer,
  FlaggedRecord,
  CleanRecord
} from '../services/dataService';
import { DatePickerInput, getTodayISO, parseISODate } from '../components/DatePicker';
import { PenpalVolunteerPicker } from '../components/PenpalVolunteerPicker';
import { FacilityPickerInput, findMatchingCanonicalFacility, isBlankOrPlaceholderFacility } from '../components/FacilityPickerInput';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';

interface AddRecordViewProps {
  onRecordSaved: (navigateToGrid: boolean) => void;
}

const SEX_OPTIONS = ['M', 'F', 'Other', 'Unknown'] as const;
const RACE_QUICK_OPTIONS = ['Hispanic', 'Black', 'White', 'Asian', 'Indigenous', 'Other'] as const;
const JUDGE_ORDER_OPTIONS = [
  { label: 'None / Pending Entry', value: '' },
  { label: 'Removal', value: 'Removal' },
  { label: 'VolDep', value: 'VolDep' },
  { label: 'Pending', value: 'Pending' },
  { label: 'No EOIR', value: 'No EOIR' },
  { label: 'Old EOIR', value: 'Old EOIR' },
  { label: 'Other', value: 'Other' }
] as const;

function computeDayDiff(startIso?: string, endIso?: string): number | null {
  const s = parseISODate(startIso);
  const e = parseISODate(endIso);
  if (!s || !e) return null;
  const diff = Math.round((e.getTime() - s.getTime()) / 86400000);
  return diff;
}

function SuggestionField({
  label,
  value,
  onChangeText,
  placeholder,
  suggestions,
  helperText,
  error
}: {
  label: string;
  value: string;
  onChangeText: (val: string) => void;
  placeholder: string;
  suggestions: string[];
  helperText?: string;
  error?: string;
}) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const [focused, setFocused] = useState(false);

  const filtered = useMemo(() => {
    const unique = Array.from(new Set(suggestions.filter(Boolean)));
    const q = value.trim().toLowerCase();
    if (!q) return unique.slice(0, 8);
    return unique
      .filter(item => item.toLowerCase().includes(q) && item.toLowerCase() !== q)
      .slice(0, 6);
  }, [suggestions, value]);

  return (
    <View style={styles.fieldBlock}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        style={[styles.input, error ? styles.inputError : null]}
        placeholder={placeholder}
        placeholderTextColor={theme.placeholder}
        value={value}
        onChangeText={onChangeText}
        onFocus={() => setFocused(true)}
        onBlur={() => setTimeout(() => setFocused(false), 160)}
      />
      {focused && filtered.length > 0 && (
        <View style={styles.suggestionChipRow}>
          {filtered.map(item => (
            <TouchableOpacity
              key={item}
              style={styles.suggestionChip}
              onPress={() => {
                onChangeText(item);
                setFocused(false);
              }}
            >
              <Text style={styles.suggestionChipText}>{item}</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
      {error ? (
        <Text style={styles.errorText}>{error}</Text>
      ) : helperText ? (
        <Text style={styles.helperText}>{helperText}</Text>
      ) : null}
    </View>
  );
}

export function AddRecordView({ onRecordSaved }: AddRecordViewProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const { width } = useWindowDimensions();
  const isDesktop = width >= 900;
  const isCompactPhone = width < 600;

  // Dynamic autocomplete options & active penpal volunteer accounts fetched from DB
  const [dbOptions, setDbOptions] = useState<AnalyticsOptions | null>(null);
  const [volunteers, setVolunteers] = useState<PenpalVolunteer[]>([]);
  const [volunteersLoading, setVolunteersLoading] = useState<boolean>(false);

  const loadVolunteers = async () => {
    setVolunteersLoading(true);
    try {
      const res = await getPenpalVolunteers();
      const list = res.volunteers || [];
      setVolunteers(list);
      return list;
    } catch {
      return [];
    } finally {
      setVolunteersLoading(false);
    }
  };

  const [canonicalFacilities, setCanonicalFacilities] = useState<CanonicalFacilityOption[]>([]);
  const [loadingFacilities, setLoadingFacilities] = useState(false);
  const [confirmNewCameFrom, setConfirmNewCameFrom] = useState(false);
  const [confirmNewSentTo, setConfirmNewSentTo] = useState(false);

  const loadCanonicalFacilitiesList = async () => {
    setLoadingFacilities(true);
    try {
      const list = await getCanonicalFacilities();
      setCanonicalFacilities(list);
    } catch {
      // Gracefully work offline / empty DB without suggestions
    } finally {
      setLoadingFacilities(false);
    }
  };

  useEffect(() => {
    let active = true;
    getAnalyticsOptions()
      .then(opts => {
        if (active) setDbOptions(opts);
      })
      .catch(() => {
        // Gracefully work offline / empty DB without suggestions
      });
    loadCanonicalFacilitiesList();
    loadVolunteers().then(list => {
      if (active && list.length === 0) {
        setPenpalMode('freetext');
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const judgeOrderChoices = useMemo(() => {
    const base: Array<{ label: string; value: string }> = JUDGE_ORDER_OPTIONS.map(o => ({ ...o }));
    const seen = new Set(base.map(o => o.value.toLowerCase()));
    for (const raw of dbOptions?.judgeOrders || []) {
      const trimmed = String(raw || '').trim();
      if (!trimmed || seen.has(trimmed.toLowerCase())) continue;
      seen.add(trimmed.toLowerCase());
      base.push({ label: trimmed, value: trimmed });
    }
    return base;
  }, [dbOptions]);

  // Section 1: Detainee Profile
  const [name, setName] = useState('');
  const [jacketNumber, setJacketNumber] = useState('');
  const [iceCaseNumber, setIceCaseNumber] = useState('');
  const [country, setCountry] = useState('');
  const [age, setAge] = useState('');
  const [sex, setSex] = useState('');
  const [race, setRace] = useState('');

  // Section 2: Custody & Facility Stay
  const [bookDate, setBookDate] = useState(getTodayISO());
  const [inCustody, setInCustody] = useState(true);
  const [departureDate, setDepartureDate] = useState('');
  const [cell, setCell] = useState('');
  const [deliveringAgency, setDeliveringAgency] = useState('');
  const [cameFrom, setCameFrom] = useState('');
  const [cameFromNote, setCameFromNote] = useState('');
  const [daysPrior, setDaysPrior] = useState('');
  const [exitOutcome, setExitOutcome] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [sentToNote, setSentToNote] = useState('');

  // Section 3: Charges & Legal
  const [chargeInput, setChargeInput] = useState('');
  const [charges, setCharges] = useState<string[]>([]);
  const [judgeOrdered, setJudgeOrdered] = useState('');
  const [decisionDate, setDecisionDate] = useState('');
  const [habeasNotes, setHabeasNotes] = useState('');

  // Section 4: Correspondence & Penpals
  const [penpalMode, setPenpalMode] = useState<'account' | 'freetext'>('account');
  const [selectedVolunteerId, setSelectedVolunteerId] = useState('');
  const [penpal, setPenpal] = useState('');
  const [locNote, setLocNote] = useState('');

  // Collapsible optional sections (collapsed by default on phones to reduce scroll; always open on desktop)
  const [legalExpanded, setLegalExpanded] = useState(!isCompactPhone);
  const [corrExpanded, setCorrExpanded] = useState(!isCompactPhone);

  useEffect(() => {
    if (!isCompactPhone) {
      setLegalExpanded(true);
      setCorrExpanded(true);
    }
  }, [isCompactPhone]);

  // Duplicate check toggle & review state
  const [checkDuplicates, setCheckDuplicates] = useState(true);
  const [duplicateReview, setDuplicateReview] = useState<{
    flagged: FlaggedRecord;
    cleanRows: CleanRecord[];
    payload: Record<string, any>;
    navigateAfter: boolean;
  } | null>(null);

  // Submission & feedback state
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [toastSuccess, setToastSuccess] = useState<string | null>(null);

  // Live computed metrics preview
  const todayIso = useMemo(() => getTodayISO(), []);
  const liveDaysInGcj = useMemo(() => {
    const endDate = !inCustody && departureDate ? departureDate : todayIso;
    const diff = computeDayDiff(bookDate, endDate);
    return diff !== null && diff >= 0 ? diff : null;
  }, [bookDate, inCustody, departureDate, todayIso]);

  const liveDaysPrior = useMemo(() => {
    const n = parseInt(daysPrior.trim(), 10);
    return daysPrior.trim() !== '' && !Number.isNaN(n) && n >= 0 ? n : null;
  }, [daysPrior]);

  const liveCombinedDays = useMemo(() => {
    if (liveDaysInGcj === null) return null;
    return liveDaysInGcj + (liveDaysPrior ?? 0);
  }, [liveDaysInGcj, liveDaysPrior]);

  const liveDayWait = useMemo(() => {
    if (inCustody || !departureDate || !decisionDate) return null;
    const diff = computeDayDiff(decisionDate, departureDate);
    return diff !== null && diff >= 0 ? diff : null;
  }, [inCustody, departureDate, decisionDate]);

  const addChargesFromInput = () => {
    const parts = chargeInput
      .split(/[;\n]/)
      .map(s => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    setCharges(prev => {
      const existingLower = new Set(prev.map(c => c.toLowerCase()));
      const next = [...prev];
      for (const p of parts) {
        if (!existingLower.has(p.toLowerCase())) {
          next.push(p);
          existingLower.add(p.toLowerCase());
        }
      }
      return next;
    });
    setChargeInput('');
  };

  const removeCharge = (idx: number) => {
    setCharges(prev => prev.filter((_, i) => i !== idx));
  };

  const resetForm = (preserveToast = false) => {
    setName('');
    setJacketNumber('');
    setIceCaseNumber('');
    setCountry('');
    setAge('');
    setSex('');
    setRace('');
    setBookDate(getTodayISO());
    setInCustody(true);
    setDepartureDate('');
    setCell('');
    setDeliveringAgency('');
    setCameFrom('');
    setCameFromNote('');
    setConfirmNewCameFrom(false);
    setDaysPrior('');
    setExitOutcome('');
    setSentTo('');
    setSentToNote('');
    setConfirmNewSentTo(false);
    setChargeInput('');
    setCharges([]);
    setJudgeOrdered('');
    setDecisionDate('');
    setHabeasNotes('');
    setSelectedVolunteerId('');
    setPenpal('');
    setPenpalMode(volunteers.length > 0 ? 'account' : 'freetext');
    setLocNote('');
    setFieldErrors({});
    setFormError(null);
    if (!preserveToast) setToastSuccess(null);
  };

  const buildPayload = (): Record<string, any> => {
    // Include any pending text still typed into the charge input box
    const pendingCharges = chargeInput
      .split(/[;\n]/)
      .map(s => s.trim())
      .filter(Boolean);
    const allCharges = Array.from(new Set([...charges, ...pendingCharges]));

    const payload: Record<string, any> = {
      'Name (From Jail Tracker)': name.trim(),
      'Book Date in GCJ': bookDate.trim() || getTodayISO()
    };

    if (jacketNumber.trim()) payload['Jacket #'] = jacketNumber.trim();
    if (iceCaseNumber.trim()) payload['ICE Case #'] = iceCaseNumber.trim();
    if (country.trim()) payload['Country'] = country.trim();
    if (age.trim()) payload['Age'] = age.trim();
    if (sex.trim()) payload['Sex'] = sex.trim();
    if (race.trim()) payload['Race'] = race.trim();
    if (!inCustody && departureDate.trim()) {
      payload['Departure date (or today)'] = departureDate.trim();
    }
    if (cell.trim()) payload['Cell'] = cell.trim();
    if (deliveringAgency.trim()) payload['Delivering Agency'] = deliveringAgency.trim();
    if (cameFrom.trim()) {
      const matchedFrom = findMatchingCanonicalFacility(cameFrom, canonicalFacilities);
      payload['Came From'] = matchedFrom ? matchedFrom.name : cameFrom.trim();
    }
    if (cameFromNote.trim()) payload['Origin Note'] = cameFromNote.trim();
    if (daysPrior.trim()) payload['Days Prior Facility'] = daysPrior.trim();
    if (exitOutcome.trim()) payload['Exit Outcome'] = exitOutcome.trim();
    if (sentTo.trim()) {
      const matchedTo = findMatchingCanonicalFacility(sentTo, canonicalFacilities);
      payload['Sent To'] = matchedTo ? matchedTo.name : sentTo.trim();
    }
    if (sentToNote.trim()) payload['Destination Note'] = sentToNote.trim();
    if (allCharges.length > 0) payload['Charges'] = allCharges.join('; ');
    if (judgeOrdered.trim()) payload['Judge Ordered'] = judgeOrdered.trim();
    if (decisionDate.trim()) payload['Decision Date'] = decisionDate.trim();
    if (habeasNotes.trim()) payload['Notes for habeas'] = habeasNotes.trim();
    if (penpalMode === 'account' && selectedVolunteerId) {
      const matchedVol = volunteers.find(v => v.id === selectedVolunteerId);
      payload['penpal_user_id'] = selectedVolunteerId;
      if (matchedVol?.name) {
        payload['Penpal'] = matchedVol.name;
      }
    } else if (penpalMode === 'freetext' && penpal.trim()) {
      payload['Penpal'] = penpal.trim();
    }
    if (locNote.trim()) payload['locnote/former penpal'] = locNote.trim();

    return payload;
  };

  const validate = (): boolean => {
    const errors: Record<string, string> = {};

    if (!name.trim()) {
      errors.name = 'Full name is required.';
    }
    if (!bookDate.trim() || !parseISODate(bookDate) || !isValidCalendarYMD(bookDate)) {
      errors.bookDate = 'A valid calendar booking date (YYYY-MM-DD) is required.';
    }
    if (!inCustody) {
      if (!departureDate.trim() || !parseISODate(departureDate) || !isValidCalendarYMD(departureDate)) {
        errors.departureDate = 'Enter a valid calendar exit date (YYYY-MM-DD) or switch status back to In Custody.';
      } else {
        const diff = computeDayDiff(bookDate, departureDate);
        if (diff !== null && diff < 0) {
          errors.departureDate = 'Exit date cannot be earlier than Book Date.';
        }
      }
    }
    const ageErr = validateDirectEditAge(age);
    if (ageErr) {
      errors.age = ageErr;
    }
    const daysPriorErr = validateDirectEditDaysPrior(daysPrior);
    if (daysPriorErr) {
      errors.daysPrior = daysPriorErr;
    }
    if (decisionDate.trim() && (!parseISODate(decisionDate) || !isValidCalendarYMD(decisionDate))) {
      errors.decisionDate = 'Decision date must be a valid calendar date (YYYY-MM-DD).';
    }
    for (const [val, key, label, noteHint, confirmed] of [
      [cameFrom, 'cameFrom', 'Came From', 'Came From Note', confirmNewCameFrom],
      [sentTo, 'sentTo', 'Sent To', 'Sent To Note', confirmNewSentTo],
    ] as const) {
      const trimmed = val.trim();
      if (!trimmed || isBlankOrPlaceholderFacility(trimmed)) continue;
      if (/^[=+@]/.test(trimmed)) {
        errors[key] = `${label} facility name cannot start with =, +, or @.`;
      } else if (trimmed.length > 120) {
        errors[key] = `${label} facility name cannot exceed 120 characters.`;
      } else if (!findMatchingCanonicalFacility(trimmed, canonicalFacilities) && !confirmed) {
        errors[key] = `“${trimmed}” is not an existing canonical facility. Select one, move free-text notes to ${noteHint}, or confirm creating it.`;
      }
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setFormError('Please fix the highlighted fields before saving.');
      return false;
    }
    setFormError(null);
    return true;
  };

  const finalizeSuccess = (savedName: string, navigateToGrid: boolean, detailMsg?: string) => {
    if (selectedVolunteerId) {
      loadVolunteers();
    }
    if (confirmNewCameFrom || confirmNewSentTo) {
      loadCanonicalFacilitiesList();
    }
    if (navigateToGrid) {
      resetForm(false);
      onRecordSaved(true);
    } else {
      resetForm(true);
      setToastSuccess(detailMsg || `✓ Saved "${savedName}" — ready for next record.`);
      onRecordSaved(false);
      setTimeout(() => setToastSuccess(null), 5000);
    }
  };

  const handleSave = async (navigateToGrid: boolean) => {
    setToastSuccess(null);
    if (!validate()) return;

    const payload = buildPayload();
    const savedName = name.trim();
    setSubmitting(true);
    setFormError(null);

    try {
      if (checkDuplicates) {
        const analysis = await analyzeBatchRecords('manual_entry', [payload]);
        if (analysis.flaggedItems && analysis.flaggedItems.length > 0) {
          setDuplicateReview({
            flagged: analysis.flaggedItems[0],
            cleanRows: analysis.cleanRows || [],
            payload,
            navigateAfter: navigateToGrid
          });
          setSubmitting(false);
          return;
        }
        await commitCuratedBatch({
          category: 'manual_entry',
          cleanRows: analysis.cleanRows,
          curatedDecisions: []
        });
      } else {
        await insertRecord('manual_entry', payload);
      }

      finalizeSuccess(savedName, navigateToGrid);
    } catch (e: any) {
      setFormError(e.message || 'Failed to save record. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolveDuplicate = async (action: 'merge' | 'create_new') => {
    if (!duplicateReview) return;
    const { flagged, cleanRows, payload, navigateAfter } = duplicateReview;
    const savedName = name.trim() || flagged.existingDetainee.name || 'Record';

    setSubmitting(true);
    setFormError(null);
    try {
      await commitCuratedBatch({
        category: 'manual_entry',
        cleanRows,
        curatedDecisions: [
          {
            id: flagged.id,
            rowIndex: flagged.rowIndex,
            action,
            chosenSource: 'incoming',
            targetDetaineeId: action === 'merge' ? flagged.existingDetainee.id : undefined,
            targetDetentionId:
              action === 'merge' && flagged.matchType !== 'REPEAT_BOOKING'
                ? flagged.existingDetention?.id
                : undefined,
            incomingRow: payload
          }
        ]
      });
      setDuplicateReview(null);
      finalizeSuccess(
        savedName,
        navigateAfter,
        action === 'merge'
          ? `✓ Updated existing detainee "${savedName}" — ready for next record.`
          : `✓ Created new separate record for "${savedName}" — ready for next record.`
      );
    } catch (e: any) {
      setFormError(e.message || 'Failed to save record.');
      setDuplicateReview(null);
    } finally {
      setSubmitting(false);
    }
  };

  const legalFilledCount =
    charges.length +
    (chargeInput.trim() ? 1 : 0) +
    (judgeOrdered ? 1 : 0) +
    (decisionDate ? 1 : 0) +
    (habeasNotes.trim() ? 1 : 0);

  const hasActivePenpal = penpalMode === 'account' ? Boolean(selectedVolunteerId) : Boolean(penpal.trim());
  const corrFilledCount = (hasActivePenpal ? 1 : 0) + (locNote.trim() ? 1 : 0);

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          isDesktop ? styles.scrollContentDesktop : styles.scrollContentMobile
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[styles.pageWrapper, isDesktop && styles.pageWrapperDesktop]}>
          {/* Top Header & Live Preview Strip */}
          <View style={styles.pageHeader}>
            <View style={{ flex: 1, minWidth: 220 }}>
              <Text style={styles.pageTitle}>Add New Detainee Record</Text>
              <Text style={styles.pageSubtitle}>
                Enter intake, custody, legal, and penpal details. Fields are normalized and saved directly to the relational database.
              </Text>
            </View>

            {/* Live Computed Status Preview */}
            <View style={styles.previewStrip}>
              <View style={[styles.statusPill, inCustody ? styles.statusPillActive : styles.statusPillDeparted]}>
                <Text style={[styles.statusPillText, inCustody ? styles.statusPillTextActive : styles.statusPillTextDeparted]}>
                  {inCustody ? '● In Custody' : '● Left Facility'}
                </Text>
              </View>
              {liveDaysInGcj !== null && (
                <View style={styles.metricPill}>
                  <Text style={styles.metricPillLabel}>GCJ</Text>
                  <Text style={styles.metricPillVal}>{liveDaysInGcj}d</Text>
                </View>
              )}
              {liveCombinedDays !== null && liveDaysPrior !== null && (
                <View style={styles.metricPill}>
                  <Text style={styles.metricPillLabel}>Total</Text>
                  <Text style={styles.metricPillVal}>{liveCombinedDays}d</Text>
                </View>
              )}
              {liveDayWait !== null && (
                <View style={styles.metricPill}>
                  <Text style={styles.metricPillLabel}>Post-Dec Wait</Text>
                  <Text style={styles.metricPillVal}>{liveDayWait}d</Text>
                </View>
              )}
            </View>
          </View>

          {/* Banners */}
          {toastSuccess && (
            <View style={styles.successBanner}>
              <Text style={styles.successBannerText}>{toastSuccess}</Text>
            </View>
          )}
          {formError && (
            <View style={styles.errorBanner}>
              <Text style={styles.errorBannerText}>⚠️ {formError}</Text>
            </View>
          )}

          {/* Responsive 2-column (Desktop) / 1-column (Phone) Card Grid */}
          <View style={[styles.cardsGrid, isDesktop && styles.cardsGridDesktop]}>
            {/* LEFT COLUMN (Desktop) / TOP CARDS (Mobile) */}
            <View style={[styles.columnStack, isDesktop && styles.columnHalf]}>
              {/* CARD 1: Detainee Profile */}
              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Text style={styles.cardTitle}>👤 Subject Profile</Text>
                  <Text style={styles.requiredHint}>* Required</Text>
                </View>

                <View style={styles.fieldBlock}>
                  <Text style={styles.label}>
                    Full Name <Text style={styles.reqStar}>*</Text>
                  </Text>
                  <TextInput
                    style={[styles.input, fieldErrors.name ? styles.inputError : null]}
                    placeholder="e.g. DOE, JOHN or JOHN DOE"
                    placeholderTextColor={theme.placeholder}
                    value={name}
                    onChangeText={t => {
                      setName(t);
                      if (fieldErrors.name) setFieldErrors(prev => ({ ...prev, name: '' }));
                    }}
                    autoCapitalize="words"
                  />
                  {fieldErrors.name ? <Text style={styles.errorText}>{fieldErrors.name}</Text> : null}
                </View>

                <View style={isCompactPhone ? styles.stackRow : styles.twoColRow}>
                  <View style={[styles.fieldBlock, !isCompactPhone && styles.flexHalf]}>
                    <Text style={styles.label}>Jacket #</Text>
                    <TextInput
                      style={styles.input}
                      placeholder="e.g. 123456"
                      placeholderTextColor={theme.placeholder}
                      value={jacketNumber}
                      onChangeText={setJacketNumber}
                    />
                  </View>
                  <View style={[styles.fieldBlock, !isCompactPhone && styles.flexHalf]}>
                    <Text style={styles.label}>ICE Case # / A-Number</Text>
                    <TextInput
                      style={styles.input}
                      placeholder="e.g. 262189018"
                      placeholderTextColor={theme.placeholder}
                      value={iceCaseNumber}
                      onChangeText={setIceCaseNumber}
                      keyboardType="numbers-and-punctuation"
                    />
                  </View>
                </View>

                <SuggestionField
                  label="Country of Origin (COO)"
                  value={country}
                  onChangeText={setCountry}
                  placeholder="e.g. Mexico, Guatemala, Haiti"
                  suggestions={dbOptions?.countries || []}
                />

                <View style={isCompactPhone ? styles.stackRow : styles.twoColRow}>
                  <View style={[styles.fieldBlock, !isCompactPhone && { flex: 0.45 }]}>
                    <Text style={styles.label}>Age</Text>
                    <TextInput
                      style={[styles.input, fieldErrors.age ? styles.inputError : null]}
                      placeholder="e.g. 32"
                      placeholderTextColor={theme.placeholder}
                      value={age}
                      onChangeText={t => {
                        setAge(t.replace(/[^\d]/g, ''));
                        if (fieldErrors.age) setFieldErrors(prev => ({ ...prev, age: '' }));
                      }}
                      keyboardType="number-pad"
                      maxLength={3}
                    />
                    {fieldErrors.age ? <Text style={styles.errorText}>{fieldErrors.age}</Text> : null}
                  </View>

                  <View style={[styles.fieldBlock, !isCompactPhone && { flex: 0.55 }]}>
                    <Text style={styles.label}>Sex</Text>
                    <View style={styles.chipRow}>
                      {SEX_OPTIONS.map(opt => {
                        const selected = sex.toLowerCase() === opt.toLowerCase();
                        return (
                          <TouchableOpacity
                            key={opt}
                            style={[styles.choiceChip, selected && styles.choiceChipSelected]}
                            onPress={() => setSex(selected ? '' : opt)}
                          >
                            <Text style={[styles.choiceChipText, selected && styles.choiceChipTextSelected]}>
                              {opt}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>
                </View>

                <View style={styles.fieldBlock}>
                  <Text style={styles.label}>Race</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="e.g. Hispanic, Black, White"
                    placeholderTextColor={theme.placeholder}
                    value={race}
                    onChangeText={setRace}
                  />
                  <View style={styles.quickChipRow}>
                    {RACE_QUICK_OPTIONS.map(opt => {
                      const selected = race.toLowerCase() === opt.toLowerCase();
                      return (
                        <TouchableOpacity
                          key={opt}
                          style={[styles.smallQuickChip, selected && styles.smallQuickChipActive]}
                          onPress={() => setRace(selected ? '' : opt)}
                        >
                          <Text style={[styles.smallQuickChipText, selected && styles.smallQuickChipTextActive]}>
                            {opt}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              </View>

              {/* CARD 3 (Desktop Left Bottom): Correspondence & Penpals */}
              <View style={styles.card}>
                <TouchableOpacity
                  style={styles.collapsibleHeader}
                  onPress={() => isCompactPhone && setCorrExpanded(prev => !prev)}
                  activeOpacity={isCompactPhone ? 0.7 : 1}
                >
                  <View style={styles.cardTitleRow}>
                    <Text style={styles.cardTitle}>✉️ Correspondence & Penpals</Text>
                    {corrFilledCount > 0 && (
                      <View style={styles.countBadge}>
                        <Text style={styles.countBadgeText}>{corrFilledCount}</Text>
                      </View>
                    )}
                  </View>
                  {isCompactPhone && (
                    <Text style={styles.chevronText}>{corrExpanded ? 'Hide ▲' : 'Optional ▼'}</Text>
                  )}
                </TouchableOpacity>

                {corrExpanded && (
                  <View style={styles.cardBody}>
                    <View style={styles.fieldBlock}>
                      <Text style={styles.label}>Current GCJ Penpal</Text>
                      <View style={styles.penpalModeRow}>
                        <TouchableOpacity
                          style={[styles.penpalModePill, penpalMode === 'account' && styles.penpalModePillActive]}
                          onPress={() => setPenpalMode('account')}
                        >
                          <Text
                            style={[
                              styles.penpalModePillText,
                              penpalMode === 'account' && styles.penpalModePillTextActive,
                            ]}
                          >
                            Registered Volunteer Account
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.penpalModePill, penpalMode === 'freetext' && styles.penpalModePillActive]}
                          onPress={() => setPenpalMode('freetext')}
                        >
                          <Text
                            style={[
                              styles.penpalModePillText,
                              penpalMode === 'freetext' && styles.penpalModePillTextActive,
                            ]}
                          >
                            Free-Text Name
                          </Text>
                        </TouchableOpacity>
                      </View>

                      {penpalMode === 'account' ? (
                        <>
                          <PenpalVolunteerPicker
                            volunteers={volunteers}
                            selectedId={selectedVolunteerId}
                            onSelect={setSelectedVolunteerId}
                            presentation="modal"
                            allowClear
                            clearLabel="None / Unassigned"
                            defaultSort="least_active"
                            loading={volunteersLoading}
                            placeholder="Select a volunteer account (optional)…"
                            modalTitle="Assign Active Penpal Volunteer"
                            modalSubtitle="Linked accounts immediately see this detainee in their My Penpals tab."
                          />
                          <Text style={styles.helperText}>
                            Optional. Leave unassigned or pick an active volunteer or team account (dedicated penpals appear first, sorted by lightest caseload).
                          </Text>
                        </>
                      ) : (
                        <>
                          <TextInput
                            style={styles.input}
                            placeholder="Active penpal name (counts toward active penpal stats)"
                            placeholderTextColor={theme.placeholder}
                            value={penpal}
                            onChangeText={setPenpal}
                          />
                          <Text style={styles.helperText}>
                            Free-text names are not linked to a volunteer login; they can be linked later in Penpal Coordination.
                          </Text>
                        </>
                      )}
                    </View>
                    <View style={[styles.fieldBlock, { marginBottom: 0 }]}>
                      <Text style={styles.label}>LocNote / Former Penpal</Text>
                      <TextInput
                        style={styles.input}
                        placeholder="Prior facility note or former penpal (separate from active stats)"
                        placeholderTextColor={theme.placeholder}
                        value={locNote}
                        onChangeText={setLocNote}
                      />
                    </View>
                  </View>
                )}
              </View>
            </View>

            {/* RIGHT COLUMN (Desktop) / LOWER CARDS (Mobile) */}
            <View style={[styles.columnStack, isDesktop && styles.columnHalf]}>
              {/* CARD 2: Custody & Facility Stay */}
              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Text style={styles.cardTitle}>🏛️ Custody & Facility Stay</Text>
                </View>

                {/* In Custody / Departed Segmented Toggle */}
                <View style={styles.fieldBlock}>
                  <Text style={styles.label}>Custody Status</Text>
                  <View style={styles.segmentedControl}>
                    <TouchableOpacity
                      style={[styles.segmentBtn, inCustody && styles.segmentBtnActiveGreen]}
                      onPress={() => {
                        setInCustody(true);
                        setDepartureDate('');
                        if (fieldErrors.departureDate) {
                          setFieldErrors(prev => ({ ...prev, departureDate: '' }));
                        }
                      }}
                    >
                      <Text style={[styles.segmentText, inCustody && styles.segmentTextActiveGreen]}>
                        ● Currently in Custody
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.segmentBtn, !inCustody && styles.segmentBtnActiveAmber]}
                      onPress={() => setInCustody(false)}
                    >
                      <Text style={[styles.segmentText, !inCustody && styles.segmentTextActiveAmber]}>
                        ↗ Released / Transferred
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <View style={isCompactPhone ? styles.stackRow : styles.twoColRow}>
                  <View style={[styles.fieldBlock, !isCompactPhone && styles.flexHalf]}>
                    <Text style={styles.label}>
                      Book Date in GCJ <Text style={styles.reqStar}>*</Text>
                    </Text>
                    <DatePickerInput
                      value={bookDate}
                      onChange={d => {
                        setBookDate(d);
                        if (fieldErrors.bookDate) setFieldErrors(prev => ({ ...prev, bookDate: '' }));
                      }}
                      title="Select GCJ Book Date"
                      placeholder="YYYY-MM-DD"
                    />
                    {fieldErrors.bookDate ? <Text style={styles.errorText}>{fieldErrors.bookDate}</Text> : null}
                  </View>

                  <View style={[styles.fieldBlock, !isCompactPhone && styles.flexHalf]}>
                    <Text style={styles.label}>
                      Exit / Release Date {!inCustody ? <Text style={styles.reqStar}>*</Text> : null}
                    </Text>
                    {inCustody ? (
                      <View style={styles.inCustodyPlaceholder}>
                        <Text style={styles.inCustodyPlaceholderText}>Currently in Custody</Text>
                      </View>
                    ) : (
                      <>
                        <DatePickerInput
                          value={departureDate}
                          onChange={d => {
                            setDepartureDate(d);
                            if (fieldErrors.departureDate) setFieldErrors(prev => ({ ...prev, departureDate: '' }));
                          }}
                          title="Select Exit / Release Date"
                          placeholder="YYYY-MM-DD"
                          allowClear
                        />
                        {fieldErrors.departureDate ? (
                          <Text style={styles.errorText}>{fieldErrors.departureDate}</Text>
                        ) : null}
                      </>
                    )}
                  </View>
                </View>

                <View style={isCompactPhone ? styles.stackRow : styles.twoColRow}>
                  <View style={[styles.fieldBlock, !isCompactPhone && styles.flexHalf]}>
                    <Text style={styles.label}>Cell / Housing Unit</Text>
                    <TextInput
                      style={styles.input}
                      placeholder="e.g. Pod B-12"
                      placeholderTextColor={theme.placeholder}
                      value={cell}
                      onChangeText={setCell}
                    />
                  </View>
                  <View style={[styles.fieldBlock, !isCompactPhone && styles.flexHalf]}>
                    <Text style={styles.label}>Days Prior Facility</Text>
                    <TextInput
                      style={[styles.input, fieldErrors.daysPrior ? styles.inputError : null]}
                      placeholder="e.g. 14"
                      placeholderTextColor={theme.placeholder}
                      value={daysPrior}
                      onChangeText={t => {
                        setDaysPrior(t.replace(/[^\d]/g, ''));
                        if (fieldErrors.daysPrior) setFieldErrors(prev => ({ ...prev, daysPrior: '' }));
                      }}
                      keyboardType="number-pad"
                    />
                    {fieldErrors.daysPrior ? <Text style={styles.errorText}>{fieldErrors.daysPrior}</Text> : null}
                  </View>
                </View>

                <SuggestionField
                  label="Delivering Agency"
                  value={deliveringAgency}
                  onChangeText={setDeliveringAgency}
                  placeholder="e.g. ICE, USMS, Local PD"
                  suggestions={dbOptions?.agencies || []}
                />

                <View style={isCompactPhone ? styles.stackRow : styles.twoColRow}>
                  <View style={[styles.fieldBlock, !isCompactPhone && styles.flexHalf]}>
                    <Text style={styles.label}>Came From (Canonical Facility)</Text>
                    <FacilityPickerInput
                      facilities={canonicalFacilities}
                      loading={loadingFacilities}
                      value={cameFrom}
                      onChangeText={val => {
                        setCameFrom(val);
                        setConfirmNewCameFrom(false);
                        if (fieldErrors.cameFrom) setFieldErrors(prev => ({ ...prev, cameFrom: '' }));
                      }}
                      confirmNew={confirmNewCameFrom}
                      onConfirmNewChange={confirmed => {
                        setConfirmNewCameFrom(confirmed);
                        if (confirmed && fieldErrors.cameFrom) setFieldErrors(prev => ({ ...prev, cameFrom: '' }));
                      }}
                      placeholder="Search canonical origin facilities…"
                      noteFieldHint="Came From Note"
                      maxListHeight={160}
                    />
                    {fieldErrors.cameFrom ? <Text style={styles.errorText}>{fieldErrors.cameFrom}</Text> : null}
                  </View>
                  <View style={[styles.fieldBlock, !isCompactPhone && styles.flexHalf]}>
                    <Text style={styles.label}>Sent To (Canonical Facility)</Text>
                    <FacilityPickerInput
                      facilities={canonicalFacilities}
                      loading={loadingFacilities}
                      value={sentTo}
                      onChangeText={val => {
                        setSentTo(val);
                        setConfirmNewSentTo(false);
                        if (val.trim() && !exitOutcome) setExitOutcome('Transferred');
                        if (fieldErrors.sentTo) setFieldErrors(prev => ({ ...prev, sentTo: '' }));
                      }}
                      confirmNew={confirmNewSentTo}
                      onConfirmNewChange={confirmed => {
                        setConfirmNewSentTo(confirmed);
                        if (confirmed && fieldErrors.sentTo) setFieldErrors(prev => ({ ...prev, sentTo: '' }));
                      }}
                      placeholder="Search canonical destination facilities…"
                      noteFieldHint="Sent To Note"
                      maxListHeight={160}
                    />
                    {fieldErrors.sentTo ? <Text style={styles.errorText}>{fieldErrors.sentTo}</Text> : null}
                  </View>
                </View>

                <View style={{ gap: 4, marginTop: 8 }}>
                  <Text style={{ fontSize: 12, fontWeight: '600', color: theme.textSecondary }}>
                    Came From Note (Optional)
                  </Text>
                  <TextInput
                    style={{
                      backgroundColor: theme.inputBg,
                      borderColor: theme.border,
                      borderWidth: 1,
                      borderRadius: 8,
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      color: theme.textPrimary,
                      fontSize: 13,
                    }}
                    value={cameFromNote}
                    onChangeText={setCameFromNote}
                    placeholder="e.g. Held 3 days prior, direct local arrest..."
                    placeholderTextColor={theme.placeholder}
                    maxLength={500}
                  />
                  <Text style={{ fontSize: 11, color: theme.textMuted }}>
                    Can be saved alongside a Came From facility or on its own when there was no prior transfer facility.
                  </Text>
                </View>

                <View style={{ gap: 6, marginTop: 8 }}>
                  <Text style={{ fontSize: 12, fontWeight: '600', color: theme.textSecondary }}>
                    Exit Outcome (Optional)
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {EXIT_OUTCOMES.map(opt => {
                      const active = exitOutcome === opt;
                      return (
                        <TouchableOpacity
                          key={opt}
                          onPress={() => setExitOutcome(prev => (prev === opt ? '' : opt))}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                            borderRadius: 999,
                            borderWidth: 1,
                            borderColor: active ? theme.primary : theme.border,
                            backgroundColor: active ? theme.primary : theme.surfaceSubtle,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 12,
                              fontWeight: '600',
                              color: active ? theme.textOnPrimary : theme.textSecondary,
                            }}
                          >
                            {opt}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>

                <View style={{ gap: 4, marginTop: 8 }}>
                  <Text style={{ fontSize: 12, fontWeight: '600', color: theme.textSecondary }}>
                    Sent To Note (Optional)
                  </Text>
                  <TextInput
                    style={{
                      backgroundColor: theme.inputBg,
                      borderColor: theme.border,
                      borderWidth: 1,
                      borderRadius: 8,
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      color: theme.textPrimary,
                      fontSize: 13,
                    }}
                    value={sentToNote}
                    onChangeText={setSentToNote}
                    placeholder="e.g. Bonded out $5k, confirmed by family 4/12..."
                    placeholderTextColor={theme.placeholder}
                    maxLength={500}
                  />
                  <Text style={{ fontSize: 11, color: theme.textMuted }}>
                    Can be saved alongside a Sent To Facility (e.g. Chase + "per family 4/12") or on its own for non-transfer exits.
                  </Text>
                </View>
              </View>

              {/* CARD 4: Charges & Legal Proceedings */}
              <View style={styles.card}>
                <TouchableOpacity
                  style={styles.collapsibleHeader}
                  onPress={() => isCompactPhone && setLegalExpanded(prev => !prev)}
                  activeOpacity={isCompactPhone ? 0.7 : 1}
                >
                  <View style={styles.cardTitleRow}>
                    <Text style={styles.cardTitle}>⚖️ Charges & Legal Proceedings</Text>
                    {legalFilledCount > 0 && (
                      <View style={styles.countBadge}>
                        <Text style={styles.countBadgeText}>{legalFilledCount}</Text>
                      </View>
                    )}
                  </View>
                  {isCompactPhone && (
                    <Text style={styles.chevronText}>{legalExpanded ? 'Hide ▲' : 'Optional ▼'}</Text>
                  )}
                </TouchableOpacity>

                {legalExpanded && (
                  <View style={styles.cardBody}>
                    {/* Interactive Charges Tag Builder */}
                    <View style={styles.fieldBlock}>
                      <Text style={styles.label}>Charges</Text>
                      <View style={styles.chargeInputRow}>
                        <TextInput
                          style={[styles.input, styles.chargeTextInput]}
                          placeholder="Type a charge and tap Add (or separate with ;)"
                          placeholderTextColor={theme.placeholder}
                          value={chargeInput}
                          onChangeText={setChargeInput}
                          onSubmitEditing={addChargesFromInput}
                          returnKeyType="done"
                        />
                        <TouchableOpacity
                          style={[styles.addChargeBtn, !chargeInput.trim() && styles.addChargeBtnDisabled]}
                          onPress={addChargesFromInput}
                          disabled={!chargeInput.trim()}
                        >
                          <Text style={styles.addChargeBtnText}>+ Add</Text>
                        </TouchableOpacity>
                      </View>
                      {charges.length > 0 && (
                        <View style={styles.chargePillWrap}>
                          {charges.map((ch, idx) => (
                            <View key={`${ch}-${idx}`} style={styles.chargePill}>
                              <Text style={styles.chargePillText}>{ch}</Text>
                              <TouchableOpacity
                                onPress={() => removeCharge(idx)}
                                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                              >
                                <Text style={styles.chargePillRemove}>✕</Text>
                              </TouchableOpacity>
                            </View>
                          ))}
                        </View>
                      )}
                    </View>

                    {/* Judge Ordered Pill Picker */}
                    <View style={styles.fieldBlock}>
                      <Text style={styles.label}>Judge Ordered (EOIR Outcome)</Text>
                      <View style={styles.chipRow}>
                        {judgeOrderChoices.map(opt => {
                          const selected = judgeOrdered === opt.value;
                          return (
                            <TouchableOpacity
                              key={opt.label}
                              style={[styles.choiceChip, selected && styles.choiceChipSelected]}
                              onPress={() => setJudgeOrdered(opt.value)}
                            >
                              <Text style={[styles.choiceChipText, selected && styles.choiceChipTextSelected]}>
                                {opt.label}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    </View>

                    <View style={styles.fieldBlock}>
                      <Text style={styles.label}>Decision Date</Text>
                      <DatePickerInput
                        value={decisionDate}
                        onChange={d => {
                          setDecisionDate(d);
                          if (fieldErrors.decisionDate) setFieldErrors(prev => ({ ...prev, decisionDate: '' }));
                        }}
                        title="Select Judge Decision Date"
                        placeholder="YYYY-MM-DD (optional)"
                        allowClear
                      />
                      {fieldErrors.decisionDate ? (
                        <Text style={styles.errorText}>{fieldErrors.decisionDate}</Text>
                      ) : null}
                    </View>

                    <View style={[styles.fieldBlock, { marginBottom: 0 }]}>
                      <Text style={styles.label}>Habeas / Legal Notes</Text>
                      <TextInput
                        style={[styles.input, styles.multilineInput]}
                        placeholder="Habeas petition notes, ongoing legal remarks, or filing URL..."
                        placeholderTextColor={theme.placeholder}
                        value={habeasNotes}
                        onChangeText={setHabeasNotes}
                        multiline
                        numberOfLines={3}
                        textAlignVertical="top"
                      />
                    </View>
                  </View>
                )}
              </View>
            </View>
          </View>

          {/* Duplicate Protection Toggle */}
          <TouchableOpacity
            style={styles.dupToggleCard}
            onPress={() => setCheckDuplicates(prev => !prev)}
            activeOpacity={0.8}
          >
            <View style={[styles.checkbox, checkDuplicates && styles.checkboxChecked]}>
              {checkDuplicates && <Text style={styles.checkboxMark}>✓</Text>}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.dupToggleTitle}>Check for existing detainee / repeat booking before saving</Text>
              <Text style={styles.dupToggleSub}>
                Prevents duplicate profiles by matching Jacket #, A-Number, and Name against D1 before inserting.
              </Text>
            </View>
          </TouchableOpacity>

          {/* Desktop Action Footer (inline inside scroll) */}
          {!isCompactPhone && (
            <View style={styles.desktopFooter}>
              <TouchableOpacity
                style={styles.resetBtn}
                onPress={() => resetForm(false)}
                disabled={submitting}
              >
                <Text style={styles.resetBtnText}>Clear Form</Text>
              </TouchableOpacity>

              <View style={styles.desktopFooterRight}>
                <TouchableOpacity
                  style={[styles.secondarySaveBtn, submitting && styles.btnDisabled]}
                  onPress={() => handleSave(false)}
                  disabled={submitting}
                >
                  {submitting ? (
                    <ActivityIndicator size="small" color={theme.primaryText} />
                  ) : (
                    <Text style={styles.secondarySaveBtnText}>Save & Add Another</Text>
                  )}
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.primarySaveBtn, submitting && styles.btnDisabled]}
                  onPress={() => handleSave(true)}
                  disabled={submitting}
                >
                  {submitting ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <Text style={styles.primarySaveBtnText}>Save & View Grid</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </ScrollView>

      {/* Mobile Sticky Bottom Action Bar (48px thumb-friendly targets) */}
      {isCompactPhone && (
        <View style={styles.mobileStickyBar}>
          <TouchableOpacity
            style={styles.mobileResetBtn}
            onPress={() => resetForm(false)}
            disabled={submitting}
          >
            <Text style={styles.mobileResetText}>Clear</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.mobileSecondaryBtn, submitting && styles.btnDisabled]}
            onPress={() => handleSave(false)}
            disabled={submitting}
          >
            <Text style={styles.mobileSecondaryText}>Save + New</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.mobilePrimaryBtn, submitting && styles.btnDisabled]}
            onPress={() => handleSave(true)}
            disabled={submitting}
          >
            {submitting ? (
              <ActivityIndicator size="small" color="#ffffff" />
            ) : (
              <Text style={styles.mobilePrimaryText}>Save Record</Text>
            )}
          </TouchableOpacity>
        </View>
      )}

      {/* Duplicate / Repeat-Booking Resolution Modal */}
      <Modal
        visible={duplicateReview !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setDuplicateReview(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalBadge}>
              {duplicateReview?.flagged.matchType === 'REPEAT_BOOKING'
                ? '🔁 Repeat Booking Detected'
                : '⚠️ Possible Duplicate Detainee'}
            </Text>
            <Text style={styles.modalTitle}>Existing Record Match Found</Text>
            <Text style={styles.modalReason}>{duplicateReview?.flagged.reason}</Text>

            {duplicateReview?.flagged.existingDetainee && (
              <View style={styles.matchBox}>
                <Text style={styles.matchBoxHeader}>Existing Record in Database</Text>
                <Text style={styles.matchBoxLine}>
                  <Text style={styles.matchBoxKey}>Name: </Text>
                  {duplicateReview.flagged.existingDetainee.name || 'UNKNOWN'}
                </Text>
                <Text style={styles.matchBoxLine}>
                  <Text style={styles.matchBoxKey}>Jacket #: </Text>
                  {duplicateReview.flagged.existingDetention?.jacket_number || duplicateReview.flagged.existingDetainee.jacket_number || 'N/A'}   •   
                  <Text style={styles.matchBoxKey}> A#: </Text>
                  {duplicateReview.flagged.existingDetainee.ice_case_number || 'N/A'}
                </Text>
                <Text style={styles.matchBoxLine}>
                  <Text style={styles.matchBoxKey}>Country: </Text>
                  {duplicateReview.flagged.existingDetainee.country || 'Unknown'}
                  {duplicateReview.flagged.existingDetention?.book_date_gcj
                    ? `   •   Last Booked: ${duplicateReview.flagged.existingDetention.book_date_gcj}`
                    : ''}
                </Text>
              </View>
            )}

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.modalPrimaryBtn}
                onPress={() => handleResolveDuplicate('merge')}
                disabled={submitting}
              >
                <Text style={styles.modalPrimaryText}>
                  {duplicateReview?.flagged.matchType === 'REPEAT_BOOKING'
                    ? 'Add as New Stay on Existing Person'
                    : 'Merge & Update Existing Record'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.modalSecondaryBtn}
                onPress={() => handleResolveDuplicate('create_new')}
                disabled={submitting}
              >
                <Text style={styles.modalSecondaryText}>Create as Separate New Person</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.modalCancelBtn}
                onPress={() => setDuplicateReview(null)}
                disabled={submitting}
              >
                <Text style={styles.modalCancelText}>Cancel & Edit Form</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const baseStyles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#f2fafb',
  },
  scrollContent: {
    flexGrow: 1,
  },
  scrollContentDesktop: {
    padding: 24,
    paddingBottom: 48,
  },
  scrollContentMobile: {
    padding: 12,
    paddingBottom: 96,
  },
  pageWrapper: {
    width: '100%',
    alignSelf: 'center',
  },
  pageWrapperDesktop: {
    maxWidth: 1160,
  },
  pageHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
    marginBottom: 16,
  },
  pageTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: '#0f172a',
  },
  pageSubtitle: {
    fontSize: 13,
    color: '#64748b',
    marginTop: 4,
    lineHeight: 18,
  },
  previewStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  statusPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
  },
  statusPillActive: {
    backgroundColor: '#ecfdf5',
    borderColor: '#a7f3d0',
  },
  statusPillDeparted: {
    backgroundColor: '#fffbeb',
    borderColor: '#fde68a',
  },
  statusPillText: {
    fontSize: 12,
    fontWeight: '700',
  },
  statusPillTextActive: {
    color: '#047857',
  },
  statusPillTextDeparted: {
    color: '#b45309',
  },
  metricPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  metricPillLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748b',
  },
  metricPillVal: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0f172a',
  },
  successBanner: {
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#6ee7b7',
    borderRadius: 10,
    padding: 12,
    marginBottom: 14,
  },
  successBannerText: {
    color: '#065f46',
    fontSize: 13,
    fontWeight: '600',
  },
  errorBanner: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    borderRadius: 10,
    padding: 12,
    marginBottom: 14,
  },
  errorBannerText: {
    color: '#991b1b',
    fontSize: 13,
    fontWeight: '600',
  },
  cardsGrid: {
    flexDirection: 'column',
    gap: 14,
  },
  cardsGridDesktop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 18,
  },
  columnStack: {
    flexDirection: 'column',
    gap: 14,
    width: '100%',
  },
  columnHalf: {
    flex: 1,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 16,
    shadowColor: '#0f172a',
    shadowOpacity: 0.03,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  cardHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    marginBottom: 14,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  collapsibleHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    minHeight: 32,
  },
  cardTitleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
  },
  requiredHint: {
    fontSize: 11,
    color: '#ef4444',
    fontWeight: '600',
  },
  chevronText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1c576d',
  },
  countBadge: {
    backgroundColor: '#d0f3f8',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 10,
  },
  countBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1c576d',
  },
  cardBody: {
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  twoColRow: {
    flexDirection: 'row',
    gap: 12,
  },
  stackRow: {
    flexDirection: 'column',
  },
  flexHalf: {
    flex: 1,
    minWidth: 0,
  },
  fieldBlock: {
    marginBottom: 14,
  },
  label: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
    marginBottom: 6,
  },
  reqStar: {
    color: '#ef4444',
  },
  input: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 44,
    fontSize: 14,
    color: '#0f172a',
  },
  inputError: {
    borderColor: '#ef4444',
    backgroundColor: '#fef2f2',
  },
  multilineInput: {
    minHeight: 84,
    paddingTop: 10,
  },
  errorText: {
    fontSize: 11,
    color: '#dc2626',
    marginTop: 4,
    fontWeight: '500',
  },
  helperText: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 4,
  },
  suggestionChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 6,
  },
  suggestionChip: {
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#b4edf4',
    borderRadius: 16,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  suggestionChipText: {
    fontSize: 12,
    color: '#1c576d',
    fontWeight: '500',
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  choiceChip: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    minHeight: 38,
    justifyContent: 'center',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#f2fafb',
  },
  choiceChipSelected: {
    backgroundColor: '#1c576d',
    borderColor: '#1c576d',
  },
  choiceChipText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#334155',
  },
  choiceChipTextSelected: {
    color: '#ffffff',
  },
  quickChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 6,
  },
  smallQuickChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 14,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  smallQuickChipActive: {
    backgroundColor: '#d0f3f8',
    borderColor: '#b4edf4',
  },
  smallQuickChipText: {
    fontSize: 11,
    fontWeight: '500',
    color: '#475569',
  },
  smallQuickChipTextActive: {
    color: '#1c576d',
    fontWeight: '700',
  },
  segmentedControl: {
    flexDirection: 'row',
    backgroundColor: '#f1f5f9',
    borderRadius: 10,
    padding: 4,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 8,
    minHeight: 42,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentBtnActiveGreen: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#6ee7b7',
  },
  segmentBtnActiveAmber: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#fcd34d',
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748b',
  },
  segmentTextActiveGreen: {
    color: '#047857',
  },
  segmentTextActiveAmber: {
    color: '#b45309',
  },
  inCustodyPlaceholder: {
    minHeight: 44,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#bbf7d0',
    backgroundColor: '#f0fdf4',
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  inCustodyPlaceholderText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#15803d',
  },
  chargeInputRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  chargeTextInput: {
    flex: 1,
    minWidth: 0,
  },
  addChargeBtn: {
    backgroundColor: '#1c576d',
    borderRadius: 8,
    paddingHorizontal: 14,
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
  },
  addChargeBtnDisabled: {
    backgroundColor: '#94a3b8',
  },
  addChargeBtnText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '700',
  },
  chargePillWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 10,
  },
  chargePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 18,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  chargePillText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#991b1b',
  },
  chargePillRemove: {
    fontSize: 12,
    fontWeight: '700',
    color: '#dc2626',
  },
  dupToggleCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 10,
    padding: 14,
    marginTop: 14,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: '#cbd5e1',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#ffffff',
  },
  checkboxChecked: {
    backgroundColor: '#1c576d',
    borderColor: '#1c576d',
  },
  checkboxMark: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '700',
  },
  dupToggleTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: '#0f172a',
  },
  dupToggleSub: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
  },
  desktopFooter: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    marginTop: 18,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
  },
  desktopFooterRight: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  resetBtn: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
  },
  resetBtnText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#475569',
  },
  secondarySaveBtn: {
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: '#1c576d',
    backgroundColor: '#e6f8fa',
    minWidth: 160,
    alignItems: 'center',
  },
  secondarySaveBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1c576d',
  },
  primarySaveBtn: {
    paddingVertical: 12,
    paddingHorizontal: 22,
    borderRadius: 8,
    backgroundColor: '#1c576d',
    minWidth: 160,
    alignItems: 'center',
  },
  primarySaveBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#ffffff',
  },
  btnDisabled: {
    opacity: 0.6,
  },
  mobileStickyBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    shadowColor: '#0f172a',
    shadowOpacity: 0.08,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: -2 },
  },
  mobileResetBtn: {
    paddingHorizontal: 12,
    minHeight: 46,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#f2fafb',
    justifyContent: 'center',
    alignItems: 'center',
  },
  mobileResetText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#475569',
  },
  mobileSecondaryBtn: {
    flex: 1,
    minHeight: 46,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: '#1c576d',
    backgroundColor: '#e6f8fa',
    justifyContent: 'center',
    alignItems: 'center',
  },
  mobileSecondaryText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1c576d',
  },
  mobilePrimaryBtn: {
    flex: 1.2,
    minHeight: 46,
    borderRadius: 8,
    backgroundColor: '#1c576d',
    justifyContent: 'center',
    alignItems: 'center',
  },
  mobilePrimaryText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#ffffff',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    maxWidth: 480,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 20,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  modalBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#fef3c7',
    color: '#92400e',
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    marginBottom: 8,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#0f172a',
    marginBottom: 6,
  },
  modalReason: {
    fontSize: 13,
    color: '#475569',
    lineHeight: 19,
    marginBottom: 14,
  },
  matchBox: {
    backgroundColor: '#f2fafb',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 10,
    padding: 12,
    marginBottom: 16,
    gap: 4,
  },
  matchBoxHeader: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748b',
    textTransform: 'uppercase',
    marginBottom: 4,
  },
  matchBoxLine: {
    fontSize: 13,
    color: '#0f172a',
  },
  matchBoxKey: {
    fontWeight: '700',
    color: '#334155',
  },
  modalActions: {
    gap: 8,
  },
  modalPrimaryBtn: {
    backgroundColor: '#1c576d',
    minHeight: 44,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 14,
  },
  modalPrimaryText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '700',
  },
  modalSecondaryBtn: {
    backgroundColor: '#e6f8fa',
    borderWidth: 1,
    borderColor: '#b4edf4',
    minHeight: 44,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 14,
  },
  modalSecondaryText: {
    color: '#1c576d',
    fontSize: 14,
    fontWeight: '600',
  },
  modalCancelBtn: {
    minHeight: 40,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalCancelText: {
    color: '#64748b',
    fontSize: 13,
    fontWeight: '600',
  },
  penpalModeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 8,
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
});
