-- ============================================================================
-- Migration 0016: Penpal Lifecycle History (Active / Disabled Correspondence)
-- Allows changing or disabling a detainee's penpal without losing historical
-- assignments, while keeping "Current with Penpal" metrics strictly scoped
-- to active rows (is_active = 1).
-- ============================================================================

ALTER TABLE correspondence ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;
ALTER TABLE correspondence ADD COLUMN assigned_at DATETIME;
ALTER TABLE correspondence ADD COLUMN ended_at DATETIME;

UPDATE correspondence
SET assigned_at = CURRENT_TIMESTAMP
WHERE assigned_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_correspondence_detainee_active
  ON correspondence(detainee_id, is_active);

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0016_correspondence_history.sql');
