-- ============================================================================
-- Migration 0019: Per-Row Staging Import Report Columns on dynamic_records
-- Stores exact per-record ingestion outcome, match type/reason, linked
-- detainee/detention IDs, and structured before/after diff metadata alongside
-- each raw staging row so admins can audit bulk imports and diagnose merges.
-- ============================================================================

ALTER TABLE dynamic_records ADD COLUMN import_run_id TEXT;
ALTER TABLE dynamic_records ADD COLUMN source_row_index INTEGER;
ALTER TABLE dynamic_records ADD COLUMN import_outcome TEXT;
ALTER TABLE dynamic_records ADD COLUMN match_type TEXT;
ALTER TABLE dynamic_records ADD COLUMN match_reason TEXT;
ALTER TABLE dynamic_records ADD COLUMN target_detainee_id TEXT;
ALTER TABLE dynamic_records ADD COLUMN target_detention_id TEXT;
ALTER TABLE dynamic_records ADD COLUMN report_json TEXT;

CREATE INDEX IF NOT EXISTS idx_dynamic_records_cat_outcome
  ON dynamic_records(category, import_outcome, source_row_index);

CREATE INDEX IF NOT EXISTS idx_dynamic_records_run_row
  ON dynamic_records(import_run_id, source_row_index);

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0019_staging_import_report.sql');
