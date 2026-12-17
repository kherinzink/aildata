-- ============================================================================
-- Migration 0010: Session Token Revocation Versioning
-- Adds token_version to users so role demotion, suspension, password reset,
-- and invite reset immediately invalidate all previously issued session tokens.
-- ============================================================================

ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1;

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0010_security_hardening_sessions.sql');
