-- ============================================================================
-- Migration 0014: Drop Legacy Auth Tables (`users` and `failed_logins`)
-- Run ONLY AFTER verifying Better Auth sign-in in production following 0013.
-- ============================================================================

DROP TABLE IF EXISTS failed_logins;
DROP TABLE IF EXISTS users;

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0014_cleanup_legacy_auth.sql');
