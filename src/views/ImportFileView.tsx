import React, { useState, useMemo, useEffect } from 'react';
import { StyleSheet, Text, View, TouchableOpacity, ActivityIndicator, Platform, ScrollView } from 'react-native';
import * as XLSX from 'xlsx';
import {
  insertBatchRecords,
  analyzeBatchRecords,
  commitCuratedBatch,
  getUnmappedDestinations,
  FlaggedRecord,
  CleanRecord,
  IngestionCommitResult
} from '../services/dataService';
import { IngestionReviewModal } from '../components/IngestionReviewModal';
import { DestinationCleanupModal } from '../components/DestinationCleanupModal';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';

interface ImportFileViewProps {
  onImportComplete: () => void;
  isAdmin?: boolean;
}

const HEADER_TOKENS = ['name', 'jacket', 'country', 'coo', 'agency', 'book', 'charge', 'cell', 'race', 'sex', 'case', 'date', 'ice', 'penpal'];

function detectHeaderRow(worksheet: XLSX.WorkSheet): { headerRowIndex: number; headers: string[] } {
  const rows: any[][] = XLSX.utils.sheet_to_json(worksheet, { header: 1, raw: false });
  const maxScan = Math.min(5, rows.length);
  
  let bestRowIndex = 0;
  let maxMatches = 0;
  let bestHeaders: string[] = [];

  for (let r = 0; r < maxScan; r++) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    const stringCells = row.map(cell => (cell ? String(cell).trim() : ''));
    let matches = 0;
    stringCells.forEach(cell => {
      const lower = cell.toLowerCase();
      if (HEADER_TOKENS.some(token => lower.includes(token))) {
        matches++;
      }
    });

    if (matches > maxMatches) {
      maxMatches = matches;
      bestRowIndex = r;
      bestHeaders = stringCells.filter(Boolean);
    }
  }

  if (maxMatches === 0 && rows.length > 0) {
    bestHeaders = (rows[0] || []).map(cell => (cell ? String(cell).trim() : '')).filter(Boolean);
  }

  return { headerRowIndex: bestRowIndex, headers: bestHeaders };
}

function sanitizeBatchSegment(raw: string, maxLen: number): string {
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[\/\\?#%']/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function formatImportTimestamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function buildImportBatchLabel(fileName: string, sheetName: string, totalSheets: number): string {
  const safeFile = sanitizeBatchSegment(fileName, 80) || 'upload';
  const safeSheet = sanitizeBatchSegment(sheetName, 40);
  const isCsv = /\.csv$/i.test(fileName.trim());
  const isDefaultSheet = safeSheet.toLowerCase() === 'sheet1';
  const includeSheet = Boolean(safeSheet) && !isCsv && (totalSheets > 1 || !isDefaultSheet);
  const base = includeSheet ? `${safeFile} [${safeSheet}]` : safeFile;
  return `${base} (${formatImportTimestamp()})`;
}

interface SheetPreview {
  sheetName: string;
  headerRowIndex: number;
  headers: string[];
  matchedCoreColumns: string[];
  totalRawRows: number;
  validRowsCount: number;
  skippedRowsCount: number;
  sampleRows: Record<string, any>[];
}

export function ImportFileView({ onImportComplete, isAdmin = false }: ImportFileViewProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  
  // Multi-sheet selection state
  const [fileData, setFileData] = useState<{ workbook: XLSX.WorkBook; fileName: string } | null>(null);
  const [sheetSelections, setSheetSelections] = useState<{ [sheetName: string]: boolean }>({});

  // Curation Review Modal State
  const [reviewModalVisible, setReviewModalVisible] = useState(false);
  const [reviewData, setReviewData] = useState<{
    category: string;
    cleanRows: CleanRecord[];
    flaggedItems: FlaggedRecord[];
  } | null>(null);
  const [unmappedDestCount, setUnmappedDestCount] = useState(0);
  const [destCleanupVisible, setDestCleanupVisible] = useState(false);

  const loadUnmappedDestCount = async () => {
    try {
      const res = await getUnmappedDestinations({ limit: 1, offset: 0 });
      setUnmappedDestCount((res.totalDistinctUnmapped || 0) + (res.totalDistinctUnmappedOrigins || 0));
    } catch {
      // Non-fatal
    }
  };

  useEffect(() => {
    loadUnmappedDestCount();
  }, []);

  const handleWebFileChange = async (event: any) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setLoading(true);
    setStatusMessage(`Analyzing ${file.name}...`);

    try {
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data, { type: 'array', cellDates: true, cellFormula: true });

      const TODAY_FORMULA_RE = /^(?:of:)?=?\s*today\s*\(\s*\)\s*$/i;
      const CONTAINS_TODAY_FORMULA_RE = /\btoday\s*\(\s*\)/i;
      const nowMs = Date.now();
      const ONE_DAY_PLUS_TZ_MS = 36 * 60 * 60 * 1000;

      const isCellEvaluatedNearToday = (cell: XLSX.CellObject): boolean => {
        if (cell.v instanceof Date && !isNaN(cell.v.getTime())) {
          return Math.abs(cell.v.getTime() - nowMs) <= ONE_DAY_PLUS_TZ_MS;
        }
        if (typeof cell.v === 'number' && cell.v >= 20000 && cell.v <= 75000) {
          const ms = (Math.floor(cell.v) - 25569) * 86400 * 1000;
          return Math.abs(ms - nowMs) <= ONE_DAY_PLUS_TZ_MS;
        }
        return false;
      };

      // 1. Treat `=TODAY()` formula cells in departure-date AND arrival/book-date columns as blank
      //    (departure = still in custody; arrival = rolling placeholder that must not trigger false new stays).
      // 2. Clear cached formatted text (`cell.w`) on native date cells (`t === 'd'`) so
      //    `sheet_to_json(..., { raw: false, dateNF: 'yyyy-mm-dd' })` honors `dateNF`
      //    instead of falling back to 2-digit-year Excel display strings like `5/15/25`.
      for (const sheetName of workbook.SheetNames) {
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) continue;

        const { headerRowIndex } = detectHeaderRow(sheet);
        const rollingDateCols = new Set<number>();

        for (const addr of Object.keys(sheet)) {
          if (addr[0] === '!') continue;
          const cell = sheet[addr];
          if (!cell) continue;

          // Identify departure-date and arrival/book-date column indices on the header row
          const rowMatch = addr.match(/\d+$/);
          if (rowMatch && parseInt(rowMatch[0], 10) - 1 === headerRowIndex) {
            const headerText = String(cell.w ?? cell.v ?? '')
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
            if (
              (headerText.includes('depart') && (headerText.includes('date') || headerText === 'depart' || headerText === 'departed' || headerText === 'departure')) ||
              headerText.includes('release date') ||
              headerText.includes('dep date') ||
              headerText.includes('arrival') ||
              headerText.includes('book date') ||
              headerText.includes('booking date') ||
              headerText === 'date booked'
            ) {
              rollingDateCols.add(XLSX.utils.decode_cell(addr).c);
            }
          }
        }

        for (const addr of Object.keys(sheet)) {
          if (addr[0] === '!') continue;
          const cell = sheet[addr];
          if (!cell) continue;

          if (typeof cell.f === 'string') {
            const formula = cell.f.trim();
            const isRollingTodayFormula =
              TODAY_FORMULA_RE.test(formula) ||
              (CONTAINS_TODAY_FORMULA_RE.test(formula) && isCellEvaluatedNearToday(cell));
            if (isRollingTodayFormula) {
              const decoded = XLSX.utils.decode_cell(addr);
              if (decoded.r > headerRowIndex && (rollingDateCols.size === 0 || rollingDateCols.has(decoded.c))) {
                delete sheet[addr];
                continue;
              }
            }
          }

          if (cell.t === 'd' && cell.w !== undefined) {
            delete cell.w;
          }
        }
      }
      
      const selections: { [sheetName: string]: boolean } = {};
      workbook.SheetNames.forEach((name, index) => {
        const isAuxiliary = name.includes('#') || name.startsWith("'file://");
        selections[name] = !isAuxiliary && index === 0;
      });

      setFileData({ workbook, fileName: file.name });
      setSheetSelections(selections);
      setStatusMessage(null);
    } catch (e: any) {
      setStatusMessage(`Error reading file: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  // Compute pre-import preview for selected sheets
  const previews: SheetPreview[] = useMemo(() => {
    if (!fileData) return [];

    return fileData.workbook.SheetNames.filter(name => sheetSelections[name]).map(sheetName => {
      const worksheet = fileData.workbook.Sheets[sheetName];
      const { headerRowIndex, headers } = detectHeaderRow(worksheet);

      const jsonRows: any[] = XLSX.utils.sheet_to_json(worksheet, {
        raw: false,
        dateNF: 'yyyy-mm-dd',
        range: headerRowIndex
      });

      const validRows: Record<string, any>[] = [];
      let skippedCount = 0;

      for (const row of jsonRows) {
        const hasValues = Object.values(row).some(val => val !== null && val !== undefined && String(val).trim() !== '');
        const hasName = Object.entries(row).some(([k, v]) => 
          k.toLowerCase().includes('name') && v !== null && String(v).trim() !== ''
        );

        if (hasValues && hasName) {
          validRows.push(row);
        } else {
          skippedCount++;
        }
      }

      const matchedCore = headers.filter(h => {
        const l = h.toLowerCase();
        return HEADER_TOKENS.some(token => l.includes(token));
      });

      return {
        sheetName,
        headerRowIndex,
        headers,
        matchedCoreColumns: matchedCore,
        totalRawRows: jsonRows.length,
        validRowsCount: validRows.length,
        skippedRowsCount: skippedCount,
        sampleRows: validRows.slice(0, 3)
      };
    });
  }, [fileData, sheetSelections]);

  const handleStartIngestion = async () => {
    if (!fileData) return;

    setLoading(true);
    setStatusMessage('Running pre-flight deduplication & entity resolution analysis...');

    try {
      for (const [sheetName, isSelected] of Object.entries(sheetSelections)) {
        if (!isSelected) continue;

        const worksheet = fileData.workbook.Sheets[sheetName];
        const { headerRowIndex } = detectHeaderRow(worksheet);

        const jsonRows: any[] = XLSX.utils.sheet_to_json(worksheet, {
          raw: false,
          dateNF: 'yyyy-mm-dd',
          range: headerRowIndex
        });

        const validRows: Record<string, any>[] = [];
        for (const row of jsonRows) {
          const hasValues = Object.values(row).some(val => val !== null && val !== undefined && String(val).trim() !== '');
          const hasName = Object.entries(row).some(([k, v]) => 
            k.toLowerCase().includes('name') && v !== null && String(v).trim() !== ''
          );

          if (hasValues && hasName) {
            validRows.push(row);
          }
        }

        if (validRows.length === 0) continue;

        const importBatchLabel = buildImportBatchLabel(
          fileData.fileName,
          sheetName,
          fileData.workbook.SheetNames.length
        );
        setStatusMessage(`Analyzing ${validRows.length} rows against existing database records...`);
        const analysis = await analyzeBatchRecords(importBatchLabel, validRows);

        if (analysis.flaggedItems.length > 0) {
          // Found duplicate / conflicting records requiring curation!
          setReviewData({
            category: importBatchLabel,
            cleanRows: analysis.cleanRows,
            flaggedItems: analysis.flaggedItems
          });
          setReviewModalVisible(true);
          setLoading(false);
          setStatusMessage(null);
          return; // Pause execution for analyst review
        } else {
          // All rows are clean new records! Commit directly
          setStatusMessage(`Committing ${analysis.cleanRows.length} clean new records...`);
          const result = await commitCuratedBatch({
            category: importBatchLabel,
            cleanRows: analysis.cleanRows,
            curatedDecisions: []
          });

          setStatusMessage(`Successfully imported ${result.insertedDetainees} new detainees from ${fileData.fileName}!`);
          setFileData(null);
          onImportComplete();
          loadUnmappedDestCount();
          return;
        }
      }
    } catch (e: any) {
      setStatusMessage(`Error during ingestion: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleReviewCommitSuccess = (result: IngestionCommitResult) => {
    setReviewModalVisible(false);
    setReviewData(null);
    setFileData(null);
    const overrideNote =
      result.manualOverrideFieldsCount && result.manualOverrideFieldsCount > 0
        ? ` (${result.manualOverrideFieldsCount} manual override${result.manualOverrideFieldsCount === 1 ? '' : 's'} across ${result.manualOverrideRecordsCount || 1} record${result.manualOverrideRecordsCount === 1 ? '' : 's'} logged to audit trail)`
        : '';
    setStatusMessage(
      `✓ Ingestion Complete: ${result.insertedDetainees} new detainees inserted, ${result.updatedDetainees} updated, ${result.insertedDetentions} stays recorded, ${result.skippedRows} duplicates skipped.${overrideNote}`
    );
    onImportComplete();
    loadUnmappedDestCount();
  };

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <View style={styles.card}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <Text style={styles.title}>📂 High-Performance Spreadsheet Ingestion</Text>
          {unmappedDestCount > 0 && (
            <TouchableOpacity
              style={{
                backgroundColor: theme.warningBg,
                borderColor: theme.warningBorder,
                borderWidth: 1,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 8,
              }}
              onPress={() => setDestCleanupVisible(true)}
            >
              <Text style={{ color: theme.warningText, fontSize: 12, fontWeight: '700' }}>
                🏷️ Unmapped Facilities ({unmappedDestCount})
              </Text>
            </TouchableOpacity>
          )}
        </View>
        <Text style={styles.description}>
          Upload any CSV, ODS, or XLSX spreadsheet. The scanner detects header rows dynamically and validates relational entities before batch ingestion.
        </Text>

        {!fileData ? (
          <View>
            {Platform.OS === 'web' ? (
              <View style={styles.uploadArea}>
                <input
                  type="file"
                  accept=".csv, .ods, .xlsx, .xls"
                  onChange={handleWebFileChange}
                  style={{ fontSize: 16, padding: 20, cursor: 'pointer', width: '100%' }}
                />
              </View>
            ) : (
              <Text style={styles.nativeNotice}>Web file picker active. On native, file system permissions apply.</Text>
            )}
          </View>
        ) : (
          <View style={styles.selectionContainer}>
            <Text style={styles.sectionHeader}>File: {fileData.fileName}</Text>
            <Text style={styles.subText}>Select sheets to inspect and import:</Text>
            
            <View style={styles.sheetList}>
              {fileData.workbook.SheetNames.map(sheetName => (
                <TouchableOpacity
                  key={sheetName}
                  style={styles.sheetItem}
                  onPress={() => setSheetSelections(prev => ({ ...prev, [sheetName]: !prev[sheetName] }))}
                >
                  <Text style={styles.checkbox}>{sheetSelections[sheetName] ? '☑️' : '☐'}</Text>
                  <Text style={styles.sheetName} numberOfLines={1}>{sheetName}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Pre-Import Previews */}
            {previews.length > 0 && (
              <View style={styles.previewContainer}>
                <Text style={styles.previewHeading}>📊 Pre-Import Validation & Column Mapping Preview</Text>
                {previews.map(preview => (
                  <View key={preview.sheetName} style={styles.previewCard}>
                    <View style={styles.previewHeader}>
                      <Text style={styles.previewSheetName}>Sheet: {preview.sheetName}</Text>
                      <Text style={styles.headerRowBadge}>Header Row: {preview.headerRowIndex + 1}</Text>
                    </View>

                    <View style={styles.statPills}>
                      <View style={[styles.statPill, { backgroundColor: theme.successBgStrong }]}>
                        <Text style={[styles.statPillText, { color: theme.successText }]}>
                          ✓ {preview.validRowsCount} Valid Rows
                        </Text>
                      </View>
                      <View style={[styles.statPill, { backgroundColor: theme.surfaceElevated }]}>
                        <Text style={[styles.statPillText, { color: theme.textSecondary }]}>
                          ⊘ {preview.skippedRowsCount} Blank/Skipped
                        </Text>
                      </View>
                    </View>

                    <Text style={styles.matchedHeading}>Matched Relational Columns:</Text>
                    <View style={styles.matchedColumns}>
                      {preview.matchedCoreColumns.map(col => (
                        <View key={col} style={styles.columnTag}>
                          <Text style={styles.columnTagText}>{col}</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                ))}
              </View>
            )}

            <View style={styles.buttonRow}>
              <TouchableOpacity style={styles.cancelButton} onPress={() => setFileData(null)}>
                <Text style={styles.cancelButtonText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity 
                style={[styles.importButton, previews.length === 0 && styles.disabledButton]} 
                disabled={previews.length === 0}
                onPress={handleStartIngestion}
              >
                <Text style={styles.importButtonText}>
                  Analyze & Ingest Selected ({previews.reduce((acc, p) => acc + p.validRowsCount, 0)} Rows)
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {loading && (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={theme.primaryText} />
            <Text style={styles.loadingText}>{statusMessage || 'Processing...'}</Text>
          </View>
        )}

        {statusMessage && !loading && (
          <View style={styles.statusBox}>
            <Text style={styles.statusText}>{statusMessage}</Text>
          </View>
        )}

        {reviewData && (
          <IngestionReviewModal
            visible={reviewModalVisible}
            category={reviewData.category}
            cleanRows={reviewData.cleanRows}
            flaggedItems={reviewData.flaggedItems}
            onClose={() => setReviewModalVisible(false)}
            onCommitSuccess={handleReviewCommitSuccess}
          />
        )}

        <DestinationCleanupModal
          visible={destCleanupVisible}
          initialTab="unmapped"
          isAdmin={isAdmin}
          onClose={() => setDestCleanupVisible(false)}
          onChanged={async () => {
            await loadUnmappedDestCount();
            onImportComplete();
          }}
        />
      </View>
    </ScrollView>
  );
}

const baseStyles = StyleSheet.create({
  container: {
    padding: 24,
    backgroundColor: '#f2fafb',
    alignItems: 'center',
    flexGrow: 1,
  },
  card: {
    backgroundColor: '#ffffff',
    padding: 30,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    maxWidth: 720,
    width: '100%',
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 3,
  },
  title: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#0f172a',
    marginBottom: 8,
  },
  description: {
    fontSize: 14,
    color: '#64748b',
    lineHeight: 20,
    marginBottom: 20,
  },
  uploadArea: {
    borderWidth: 2,
    borderColor: '#cbd5e1',
    borderStyle: 'dashed',
    borderRadius: 8,
    padding: 20,
    alignItems: 'center',
    backgroundColor: '#f2fafb',
  },
  nativeNotice: {
    color: '#64748b',
    fontStyle: 'italic',
    textAlign: 'center',
    marginVertical: 20,
  },
  selectionContainer: {
    marginTop: 10,
  },
  sectionHeader: {
    fontSize: 16,
    fontWeight: '700',
    color: '#1e293b',
  },
  subText: {
    fontSize: 13,
    color: '#64748b',
    marginBottom: 10,
  },
  sheetList: {
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 8,
    marginBottom: 16,
    backgroundColor: '#f2fafb',
  },
  sheetItem: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  checkbox: {
    fontSize: 16,
    marginRight: 10,
  },
  sheetName: {
    fontSize: 14,
    color: '#334155',
    flex: 1,
  },
  previewContainer: {
    marginVertical: 14,
  },
  previewHeading: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0f172a',
    marginBottom: 8,
  },
  previewCard: {
    backgroundColor: '#f2fafb',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 8,
    padding: 14,
    marginBottom: 10,
  },
  previewHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  previewSheetName: {
    fontSize: 14,
    fontWeight: '600',
    color: '#1e293b',
  },
  headerRowBadge: {
    fontSize: 11,
    color: '#1c576d',
    backgroundColor: '#e6f8fa',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    fontWeight: '600',
  },
  statPills: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 10,
  },
  statPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  statPillText: {
    fontSize: 12,
    fontWeight: '600',
  },
  matchedHeading: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
    marginBottom: 6,
  },
  matchedColumns: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  columnTag: {
    backgroundColor: '#e0e7ff',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
  },
  columnTagText: {
    fontSize: 11,
    color: '#3730a3',
    fontWeight: '500',
  },
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 12,
    marginTop: 10,
  },
  cancelButton: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  cancelButtonText: {
    color: '#475569',
    fontWeight: '600',
  },
  importButton: {
    backgroundColor: '#1c576d',
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 8,
  },
  disabledButton: {
    opacity: 0.5,
  },
  importButtonText: {
    color: '#ffffff',
    fontWeight: '600',
  },
  loadingContainer: {
    marginTop: 20,
    alignItems: 'center',
  },
  loadingText: {
    marginTop: 10,
    color: '#1c576d',
    fontWeight: '500',
  },
  statusBox: {
    marginTop: 20,
    backgroundColor: '#dcfce7',
    padding: 14,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#bbf7d0',
  },
  statusText: {
    color: '#166534',
    fontWeight: '600',
    textAlign: 'center',
  },
});
