import React, { useState, useEffect } from 'react';
import { StyleSheet, Text, TextInput, View, Modal, TouchableOpacity, ScrollView, ActivityIndicator } from 'react-native';
import { DatePickerModal } from './DatePicker';
import { updateDetainee, getDetaineeDetail, getAuthUser } from '../services/dataService';

export interface CorrespondenceHistoryItem {
  id?: number | string;
  penpal?: string | null;
  loc_note?: string | null;
  is_active?: number | boolean | null;
  assigned_at?: string | null;
  ended_at?: string | null;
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
  sent_to_note?: string;
  delivering_agency?: string;
  duplicate_jacket_returned?: string;
  // Charges & Legal
  charges?: string[];
  judge_ordered?: string;
  decision_date?: string;
  day_wait?: string;
  notes?: string;
  // Correspondence
  penpal?: string;
  loc_note?: string;
  correspondenceHistory?: CorrespondenceHistoryItem[];
  // Raw Data fallback
  rawAttributes?: Record<string, any>;
}

interface DetaineeDetailModalProps {
  visible: boolean;
  onClose: () => void;
  detainee: DetaineeDetailRecord | null;
  onDetaineeUpdated?: () => void;
}

export function DetaineeDetailModal({ visible, onClose, detainee, onDetaineeUpdated }: DetaineeDetailModalProps) {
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

  // Penpal editing & history state
  const [activePenpal, setActivePenpal] = useState<string>('');
  const [correspondenceHistory, setCorrespondenceHistory] = useState<CorrespondenceHistoryItem[]>([]);
  const [editingPenpal, setEditingPenpal] = useState<boolean>(false);
  const [penpalDraft, setPenpalDraft] = useState<string>('');

  const authUser = getAuthUser();
  const canEdit = authUser?.role === 'admin' || authUser?.role === 'analyst';

  useEffect(() => {
    if (detainee) {
      setLocalDates({
        book_date_gcj: detainee.book_date_gcj || '',
        departure_date: detainee.departure_date || '',
        decision_date: detainee.decision_date || ''
      });
      setActivePenpal(detainee.penpal || '');
      setCorrespondenceHistory(detainee.correspondenceHistory || []);
      setEditingPenpal(false);
      setPenpalDraft(detainee.penpal || '');
      setToastMessage(null);
    }
  }, [detainee]);

  if (!detainee) return null;

  const formatShortDate = (val?: string | null) => {
    if (!val) return null;
    const s = String(val).trim();
    const match = s.match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : s;
  };

  const disabledPenpals = correspondenceHistory.filter(
    item => Number(item.is_active ?? 1) === 0 && item.penpal && String(item.penpal).trim() !== ''
  );

  const handleSavePenpal = async (nextValue: string) => {
    if (!detainee.id) return;
    const cleaned = nextValue.trim();
    setSavingField('penpal');
    try {
      await updateDetainee(detainee.id, { penpal: cleaned });
      const refreshed = await getDetaineeDetail(detainee.id);
      const corrList: CorrespondenceHistoryItem[] = Array.isArray(refreshed.correspondence)
        ? (refreshed.correspondence as CorrespondenceHistoryItem[])
        : [];
      const activeRow = corrList.find(
        c => Number(c.is_active ?? 1) === 1 && c.penpal && String(c.penpal).trim() !== ''
      );
      const resolvedPenpal = activeRow?.penpal || '';
      setActivePenpal(resolvedPenpal);
      setCorrespondenceHistory(corrList);
      detainee.penpal = resolvedPenpal || undefined;
      detainee.correspondenceHistory = corrList;
      setEditingPenpal(false);
      setPenpalDraft(resolvedPenpal);
      setToastMessage(cleaned ? `✓ Penpal updated to "${cleaned}"` : '✓ Active penpal disabled and moved to history');
      setTimeout(() => setToastMessage(null), 3500);
      onDetaineeUpdated?.();
    } catch (e: any) {
      setToastMessage(`⚠️ Failed to update penpal: ${e.message}`);
      setTimeout(() => setToastMessage(null), 4000);
    } finally {
      setSavingField(null);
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
      await updateDetainee(detainee.id, { [key]: newDateStr });
      if (key === 'book_date_gcj') detainee.book_date_gcj = newDateStr;
      if (key === 'departure_date') detainee.departure_date = newDateStr;
      if (key === 'decision_date') detainee.decision_date = newDateStr;
      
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
                Jacket: {detainee.jacket_number || 'N/A'} • ICE Case / A#: {detainee.ice_case_number || 'N/A'}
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

            {/* Detention & Custody Info */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>🏢 Detention & Facility History</Text>
              <View style={styles.grid}>
                <View style={styles.field}>
                  <View style={styles.dateLabelRow}>
                    <Text style={styles.label}>Book Date in GCJ</Text>
                    {detainee.id && (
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
                    {savingField === 'book_date_gcj' && <ActivityIndicator size="small" color="#2563eb" style={{ marginLeft: 6 }} />}
                  </View>
                </View>

                <View style={styles.field}>
                  <View style={styles.dateLabelRow}>
                    <Text style={styles.label}>Departure / Release Date</Text>
                    {detainee.id && (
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
                    <Text style={styles.value}>{localDates.departure_date || 'Present / In Custody'}</Text>
                    {savingField === 'departure_date' && <ActivityIndicator size="small" color="#2563eb" style={{ marginLeft: 6 }} />}
                  </View>
                </View>

                <View style={styles.field}>
                  <Text style={styles.label}>Housing Cell</Text>
                  <Text style={styles.value}>{detainee.cell || 'N/A'}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Days in GCJ</Text>
                  <Text style={styles.value}>{detainee.days_in_gcj || 'N/A'}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Days Prior Facility</Text>
                  <Text style={styles.value}>{detainee.days_prior_facility || 'N/A'}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Delivering Agency</Text>
                  <Text style={styles.value}>{detainee.delivering_agency || 'N/A'}</Text>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Came From</Text>
                  <Text style={styles.value}>{detainee.came_from || 'N/A'}</Text>
                </View>
                <View style={styles.fieldFull}>
                  <Text style={styles.label}>Sent To / Release Note</Text>
                  <Text style={styles.value}>{detainee.sent_to_note || 'None recorded'}</Text>
                </View>
              </View>
            </View>

            {/* Charges */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>⚖️ Charges & Offenses</Text>
              {detainee.charges && detainee.charges.length > 0 ? (
                detainee.charges.map((charge, idx) => (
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
              <Text style={styles.sectionTitle}>🏛️ Legal Proceedings & Orders</Text>
              <View style={styles.grid}>
                <View style={styles.field}>
                  <Text style={styles.label}>Judge Ordered?</Text>
                  <Text style={styles.value}>{detainee.judge_ordered || 'N/A'}</Text>
                </View>
                <View style={styles.field}>
                  <View style={styles.dateLabelRow}>
                    <Text style={styles.label}>Decision Date</Text>
                    {detainee.id && (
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
                    {savingField === 'decision_date' && <ActivityIndicator size="small" color="#2563eb" style={{ marginLeft: 6 }} />}
                  </View>
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>Day Wait</Text>
                  <Text style={styles.value}>{detainee.day_wait || 'N/A'}</Text>
                </View>
                <View style={styles.fieldFull}>
                  <Text style={styles.label}>Habeas / Legal Notes</Text>
                  <Text style={styles.value}>{detainee.notes || 'None recorded'}</Text>
                </View>
              </View>
            </View>

            {/* Correspondence */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>✉️ Correspondence & Penpals</Text>
              <View style={styles.grid}>
                <View style={styles.field}>
                  <Text style={styles.label}>Active Penpal</Text>
                  {editingPenpal ? (
                    <View style={styles.penpalEditBox}>
                      <TextInput
                        style={styles.penpalInput}
                        value={penpalDraft}
                        onChangeText={setPenpalDraft}
                        placeholder="Enter penpal name..."
                        placeholderTextColor="#94a3b8"
                        autoFocus
                      />
                      <View style={styles.penpalActionRow}>
                        <TouchableOpacity
                          style={styles.penpalSaveBtn}
                          disabled={savingField === 'penpal'}
                          onPress={() => handleSavePenpal(penpalDraft)}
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
                        <View style={styles.activePill}>
                          <Text style={styles.activePillText}>ACTIVE</Text>
                        </View>
                      )}
                      {canEdit && Boolean(detainee.id) && (
                        <View style={styles.penpalActionRow}>
                          <TouchableOpacity
                            style={styles.penpalEditBtn}
                            disabled={savingField === 'penpal'}
                            onPress={() => {
                              setPenpalDraft(activePenpal);
                              setEditingPenpal(true);
                            }}
                          >
                            <Text style={styles.penpalEditBtnText}>
                              {activePenpal ? '✏️ Change' : '➕ Assign'}
                            </Text>
                          </TouchableOpacity>
                          {Boolean(activePenpal) && (
                            <TouchableOpacity
                              style={styles.penpalDisableBtn}
                              disabled={savingField === 'penpal'}
                              onPress={() => handleSavePenpal('')}
                            >
                              <Text style={styles.penpalDisableBtnText}>Disable</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      )}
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
                          <Text style={styles.historyPenpalName}>{entry.penpal}</Text>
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
            </View>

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

const styles = StyleSheet.create({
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
    backgroundColor: '#f8fafc',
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
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
  },
  dateEditBtnText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#1d4ed8',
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
    color: '#2563eb',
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
    borderBottomColor: '#f8fafc',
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
    backgroundColor: '#2563eb',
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
    marginTop: 4,
    gap: 6,
  },
  penpalInput: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 13,
    color: '#0f172a',
    backgroundColor: '#f8fafc',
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
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
  },
  penpalEditBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#1d4ed8',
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
    backgroundColor: '#2563eb',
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
    backgroundColor: '#f8fafc',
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
});
