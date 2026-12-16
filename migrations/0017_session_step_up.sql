-- ============================================================================
-- Migration 0017: Session Step-Up Re-Authentication Timestamp
-- Tracks explicit in-session re-authentication (`POST /api/auth/step-up`)
-- without altering forensic `session.createdAt`.
-- ============================================================================

ALTER TABLE session ADD COLUMN stepUpVerifiedAt INTEGER;

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0017_session_step_up.sql');
