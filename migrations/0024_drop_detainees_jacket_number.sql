-- ============================================================================
-- Migration 0024 (Step 2 of 2 — Zero-Downtime): Drop detainees.jacket_number
-- Run AFTER deploying the Worker updated to read/write detentions.jacket_number.
-- ============================================================================

DROP INDEX IF EXISTS idx_detainees_jacket;
ALTER TABLE detainees DROP COLUMN jacket_number;

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0024_drop_detainees_jacket_number.sql');
