-- ============================================================================
-- Migration 0023 (Step 1 of 2 — Zero-Downtime): Add jacket_number to detentions
-- Adds jacket_number to detentions, backfills every stay from detainees.jacket_number,
-- and indexes detentions(jacket_number). Deploy the updated Worker before running
-- 0024_drop_detainees_jacket_number.sql so live traffic experiences zero downtime.
-- ============================================================================

ALTER TABLE detentions ADD COLUMN jacket_number TEXT;

UPDATE detentions
SET jacket_number = (
    SELECT d.jacket_number
    FROM detainees d
    WHERE d.id = detentions.detainee_id
)
WHERE jacket_number IS NULL;

CREATE INDEX IF NOT EXISTS idx_detentions_jacket ON detentions(jacket_number);

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0023_add_detentions_jacket_number.sql');
