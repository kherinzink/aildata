-- ============================================================================
-- Migration 0012: Database-Enforced Audit Log Immutability
-- Prevents any UPDATE or DELETE against audit_logs via SQLite triggers.
-- ============================================================================

CREATE TRIGGER IF NOT EXISTS prevent_audit_logs_update
BEFORE UPDATE ON audit_logs
BEGIN
    SELECT RAISE(ABORT, 'audit_logs is immutable: updates are forbidden');
END;

CREATE TRIGGER IF NOT EXISTS prevent_audit_logs_delete
BEFORE DELETE ON audit_logs
BEGIN
    SELECT RAISE(ABORT, 'audit_logs is immutable: deletions are forbidden');
END;

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0012_audit_log_immutability.sql');
