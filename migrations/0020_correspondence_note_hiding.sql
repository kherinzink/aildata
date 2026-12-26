-- ============================================================================
-- Migration 0020: Admin-Only Correspondence Note Hiding
-- Allows administrators to hide correspondence_notes from all non-admin roles
-- (penpal, viewer, penpal_coordinator, analyst) — including the original author —
-- while preserving the note and moderation metadata for admin auditability.
-- ============================================================================

ALTER TABLE correspondence_notes ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE correspondence_notes ADD COLUMN hidden_at DATETIME;
ALTER TABLE correspondence_notes ADD COLUMN hidden_by_user_id TEXT REFERENCES user(id) ON DELETE SET NULL;
ALTER TABLE correspondence_notes ADD COLUMN hidden_by_email TEXT;
ALTER TABLE correspondence_notes ADD COLUMN hidden_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_correspondence_notes_detainee_hidden
  ON correspondence_notes(detainee_id, is_hidden, created_at DESC);

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0020_correspondence_note_hiding.sql');
