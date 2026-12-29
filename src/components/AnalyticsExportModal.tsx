import React, { useState } from 'react';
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
  AnalyticsDrilldownSlice,
  AnalyticsDrilldownSortBy,
  AnalyticsDrilldownSortOrder,
  AnalyticsFilter,
  exportAnalyticsAggregate,
  exportAnalyticsCohort,
  PivotDimension,
} from '../services/dataService';
import { useTheme } from '../theme/ThemeContext';

interface AnalyticsExportModalProps {
  visible: boolean;
  onClose: () => void;
  filter: AnalyticsFilter;
  rowDim: PivotDimension;
  colDim: PivotDimension;
  activeSlice?: AnalyticsDrilldownSlice | null;
  activeSliceTitle?: string;
  sortBy?: AnalyticsDrilldownSortBy;
  sortOrder?: AnalyticsDrilldownSortOrder;
}

function triggerFileDownload(content: string, filename: string, contentType: string): boolean {
  if (Platform.OS === 'web' && typeof document !== 'undefined' && typeof Blob !== 'undefined') {
    const blob = new Blob([content], { type: contentType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }
  return false;
}

export function AnalyticsExportModal({
  visible,
  onClose,
  filter,
  rowDim,
  colDim,
  activeSlice,
  activeSliceTitle,
  sortBy,
  sortOrder,
}: AnalyticsExportModalProps) {
  const { theme } = useTheme();
  const [exportKind, setExportKind] = useState<'aggregate' | 'cohort'>(
    activeSlice ? 'cohort' : 'aggregate'
  );
  const [format, setFormat] = useState<'csv' | 'json'>('csv');
  const [suppressSmallCells, setSuppressSmallCells] = useState<boolean>(true);
  const [redactionMode, setRedactionMode] = useState<'pseudonymized' | 'full'>('pseudonymized');
  const [reason, setReason] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  React.useEffect(() => {
    if (visible) {
      setExportKind(activeSlice ? 'cohort' : 'aggregate');
      setStatusMsg(null);
    }
  }, [visible, activeSlice]);

  const handleRunExport = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      if (exportKind === 'aggregate') {
        const res = await exportAnalyticsAggregate({
          filter,
          rowDim,
          colDim,
          format,
          suppressSmallCells,
        });
        const downloaded = triggerFileDownload(res.content, res.filename, res.contentType);
        setStatusMsg({
          type: 'success',
          text: downloaded
            ? `Downloaded ${res.filename} (zero PII${suppressSmallCells ? ', counts < 5 suppressed' : ''}; recorded in Audit Logs).`
            : `Generated ${res.filename} (${res.content.length.toLocaleString()} bytes).`,
        });
      } else {
        const res = await exportAnalyticsCohort({
          filter,
          slice: activeSlice || {},
          format,
          redactionMode,
          sortBy,
          sortOrder,
          reason: reason.trim() || undefined,
        });
        const downloaded = triggerFileDownload(res.content, res.filename, res.contentType);
        setStatusMsg({
          type: 'success',
          text: downloaded
            ? `Downloaded ${res.filename} (${res.rowCount.toLocaleString()} rows, ${redactionMode}${res.truncated ? ' — capped at 10,000 rows' : ''}; recorded in Audit Logs).`
            : `Generated ${res.filename} (${res.rowCount.toLocaleString()} rows).`,
        });
      }
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err?.message || 'Export failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <View style={[styles.header, { backgroundColor: theme.primary }]}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={[styles.title, { color: theme.textOnPrimary }]}>
                ⬇️ Controlled Analytics Export
              </Text>
              <Text style={[styles.subtitle, { color: theme.accent }]}>
                Formula-safe CSV / JSON exports with mandatory audit logging
              </Text>
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
              <Text style={{ color: '#ffffff', fontSize: 12, fontWeight: '700' }}>✕ Close</Text>
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={styles.body}>
            {activeSlice && activeSliceTitle && (
              <View style={[styles.infoBox, { backgroundColor: theme.accentTint, borderColor: theme.accentBorder }]}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: theme.primaryText }}>
                  Active Drill-Down Slice: {activeSliceTitle}
                </Text>
              </View>
            )}

            {/* 1. Export Mode */}
            <Text style={[styles.label, { color: theme.textSecondary }]}>1. Export Type</Text>
            <View style={styles.optionRow}>
              <TouchableOpacity
                style={[
                  styles.optionBtn,
                  {
                    backgroundColor: exportKind === 'aggregate' ? theme.primary : theme.surfaceSubtle,
                    borderColor: exportKind === 'aggregate' ? theme.primary : theme.border,
                  },
                ]}
                onPress={() => setExportKind('aggregate')}
              >
                <Text
                  style={[
                    styles.optionTitle,
                    { color: exportKind === 'aggregate' ? theme.textOnPrimary : theme.textPrimary },
                  ]}
                >
                  📊 Aggregate Summary (No PII)
                </Text>
                <Text
                  style={[
                    styles.optionDesc,
                    { color: exportKind === 'aggregate' ? theme.accent : theme.textMuted },
                  ]}
                >
                  Counts, percentages, pivot, LOS &amp; facility flows — safe for external partners
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.optionBtn,
                  {
                    backgroundColor: exportKind === 'cohort' ? theme.primary : theme.surfaceSubtle,
                    borderColor: exportKind === 'cohort' ? theme.primary : theme.border,
                  },
                ]}
                onPress={() => setExportKind('cohort')}
              >
                <Text
                  style={[
                    styles.optionTitle,
                    { color: exportKind === 'cohort' ? theme.textOnPrimary : theme.textPrimary },
                  ]}
                >
                  📋 Matching Cohort Rows
                </Text>
                <Text
                  style={[
                    styles.optionDesc,
                    { color: exportKind === 'cohort' ? theme.accent : theme.textMuted },
                  ]}
                >
                  Row-level records for the active filters{activeSlice ? ' + slice' : ''} (up to 10,000 rows)
                </Text>
              </TouchableOpacity>
            </View>

            {/* 2. Format */}
            <Text style={[styles.label, { color: theme.textSecondary, marginTop: 12 }]}>2. File Format</Text>
            <View style={styles.pillRow}>
              {(['csv', 'json'] as const).map(fmt => (
                <TouchableOpacity
                  key={fmt}
                  style={[
                    styles.pill,
                    {
                      backgroundColor: format === fmt ? theme.primary : theme.surfaceSubtle,
                      borderColor: format === fmt ? theme.primary : theme.border,
                    },
                  ]}
                  onPress={() => setFormat(fmt)}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: '700',
                      color: format === fmt ? theme.textOnPrimary : theme.textPrimary,
                    }}
                  >
                    {fmt.toUpperCase()} {fmt === 'csv' ? '(Excel / Calc Formula-Safe)' : '(Structured Data)'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* 3. Privacy & Redaction Options */}
            {exportKind === 'aggregate' ? (
              <View style={[styles.privacyBox, { backgroundColor: theme.surfaceSubtle, borderColor: theme.borderMuted }]}>
                <TouchableOpacity onPress={() => setSuppressSmallCells(prev => !prev)}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: theme.textPrimary }}>
                    {suppressSmallCells ? '☑' : '☐'} Suppress small cells (&lt; 5) — Recommended for public sharing
                  </Text>
                </TouchableOpacity>
                <Text style={{ fontSize: 11, color: theme.textMuted, marginTop: 4 }}>
                  Masks counts between 1 and 4 as "&lt;5" and applies complementary suppression ("suppressed") so rare intersections cannot be recovered by subtracting from row/column totals.
                </Text>
              </View>
            ) : (
              <View style={{ gap: 10, marginTop: 12 }}>
                <Text style={[styles.label, { color: theme.textSecondary }]}>3. Privacy / Redaction Mode</Text>
                <View style={styles.optionRow}>
                  <TouchableOpacity
                    style={[
                      styles.optionBtn,
                      {
                        backgroundColor: redactionMode === 'pseudonymized' ? theme.successBg : theme.surfaceSubtle,
                        borderColor: redactionMode === 'pseudonymized' ? theme.successBorder : theme.border,
                      },
                    ]}
                    onPress={() => setRedactionMode('pseudonymized')}
                  >
                    <Text style={[styles.optionTitle, { color: redactionMode === 'pseudonymized' ? theme.successText : theme.textPrimary }]}>
                      🛡️ Pseudonymized (Recommended)
                    </Text>
                    <Text style={[styles.optionDesc, { color: theme.textMuted }]}>
                      Replaces name, A#, jacket # with per-export ID (subj_xxxxxxxx); uses age group; strips free-text notes &amp; habeas/penpal names.
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[
                      styles.optionBtn,
                      {
                        backgroundColor: redactionMode === 'full' ? theme.warningBg : theme.surfaceSubtle,
                        borderColor: redactionMode === 'full' ? theme.warningBorder : theme.border,
                      },
                    ]}
                    onPress={() => setRedactionMode('full')}
                  >
                    <Text style={[styles.optionTitle, { color: redactionMode === 'full' ? theme.warningText : theme.textPrimary }]}>
                      ⚠️ Full Internal PII
                    </Text>
                    <Text style={[styles.optionDesc, { color: theme.textMuted }]}>
                      Includes names, A#s, jacket #s, notes, habeas &amp; penpal fields for internal casework only.
                    </Text>
                  </TouchableOpacity>
                </View>

                <View>
                  <Text style={[styles.label, { color: theme.textSecondary }]}>
                    Export Purpose / Justification (Optional — recorded in Audit Logs)
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      {
                        backgroundColor: theme.inputBg,
                        borderColor: theme.border,
                        color: theme.textPrimary,
                      },
                    ]}
                    value={reason}
                    onChangeText={setReason}
                    placeholder="e.g., Monthly legal partner briefing, grant report..."
                    placeholderTextColor={theme.placeholder}
                    maxLength={300}
                  />
                </View>
              </View>
            )}

            {statusMsg && (
              <View
                style={[
                  styles.statusBox,
                  {
                    backgroundColor: statusMsg.type === 'success' ? theme.successBg : theme.dangerBg,
                    borderColor: statusMsg.type === 'success' ? theme.successBorder : theme.dangerBorder,
                  },
                ]}
              >
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: '600',
                    color: statusMsg.type === 'success' ? theme.successText : theme.dangerText,
                  }}
                >
                  {statusMsg.type === 'success' ? '✓ ' : '⚠️ '}
                  {statusMsg.text}
                </Text>
              </View>
            )}

            <View style={styles.footerRow}>
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: theme.primary, opacity: busy ? 0.6 : 1 }]}
                disabled={busy}
                onPress={handleRunExport}
              >
                {busy ? (
                  <ActivityIndicator size="small" color={theme.textOnPrimary} />
                ) : (
                  <Text style={{ color: theme.textOnPrimary, fontSize: 13, fontWeight: '700' }}>
                    ⬇️ Download {format.toUpperCase()}
                  </Text>
                )}
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.cancelBtn, { borderColor: theme.border, backgroundColor: theme.surfaceSubtle }]}
                disabled={busy}
                onPress={onClose}
              >
                <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>Close</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  card: {
    width: '100%',
    maxWidth: 640,
    maxHeight: '90%' as any,
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: 16,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
  },
  subtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  closeBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: 'rgba(0,0,0,0.25)',
  },
  body: {
    padding: 16,
  },
  infoBox: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    marginBottom: 12,
  },
  label: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 6,
  },
  optionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  optionBtn: {
    flex: 1,
    minWidth: 230,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
  },
  optionTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  optionDesc: {
    fontSize: 11,
    marginTop: 4,
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  pill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  privacyBox: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginTop: 12,
  },
  input: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
  },
  statusBox: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    marginTop: 12,
  },
  footerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 16,
    alignItems: 'center',
  },
  primaryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    minWidth: 150,
    alignItems: 'center',
  },
  cancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
});
