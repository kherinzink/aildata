-- ============================================================================
-- Migration 0021: Penpal Data Change Reports & Analyst/Admin Review Workflow
-- Enables active penpal volunteers to submit suggested updates for:
--   - ice_case_number (A#)
--   - country (Country of Origin)
--   - judge_ordered (EOIR Case Status)
-- Reports remain pending until an analyst or admin approves (applying the
-- normalized value to the live record) or rejects them.
-- ============================================================================

CREATE TABLE IF NOT EXISTS penpal_change_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    detainee_id TEXT NOT NULL,
    detention_id TEXT,
    field_name TEXT NOT NULL,
    current_value TEXT,
    proposed_value TEXT NOT NULL,
    reporter_notes TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    submitted_by_user_id TEXT,
    submitted_by_email TEXT,
    submitted_by_name TEXT,
    submitted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    reviewed_by_user_id TEXT,
    reviewed_by_email TEXT,
    reviewed_by_name TEXT,
    reviewed_at DATETIME,
    review_note TEXT,
    applied_value TEXT,
    FOREIGN KEY(detainee_id) REFERENCES detainees(id) ON DELETE CASCADE,
    FOREIGN KEY(detention_id) REFERENCES detentions(id) ON DELETE SET NULL,
    FOREIGN KEY(submitted_by_user_id) REFERENCES user(id) ON DELETE SET NULL,
    FOREIGN KEY(reviewed_by_user_id) REFERENCES user(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_penpal_change_reports_status
  ON penpal_change_reports(status, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_penpal_change_reports_detainee
  ON penpal_change_reports(detainee_id, status, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_penpal_change_reports_submitter
  ON penpal_change_reports(submitted_by_user_id, submitted_at DESC);

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0021_penpal_change_reports.sql');
