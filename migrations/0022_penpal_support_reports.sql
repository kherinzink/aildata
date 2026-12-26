-- ============================================================================
-- Migration 0022: Penpal Support / Commissary Reports
-- Allows matched penpals (and coordinators/analysts/admins) to log dollar
-- amounts requested/sent for Commissary, IC Solutions, Goldpass, or Other
-- with a selectable date (supporting backdated entries for prior days).
-- ============================================================================

CREATE TABLE IF NOT EXISTS penpal_support_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    detainee_id TEXT NOT NULL,
    product_type TEXT NOT NULL,
    product_other_detail TEXT,
    amount_cents INTEGER NOT NULL,
    report_date TEXT NOT NULL,
    notes TEXT,
    submitted_by_user_id TEXT,
    submitted_by_email TEXT,
    submitted_by_name TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(detainee_id) REFERENCES detainees(id) ON DELETE CASCADE,
    FOREIGN KEY(submitted_by_user_id) REFERENCES user(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_penpal_support_reports_detainee
  ON penpal_support_reports(detainee_id, report_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_penpal_support_reports_submitter
  ON penpal_support_reports(submitted_by_user_id, report_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_penpal_support_reports_date_type
  ON penpal_support_reports(report_date DESC, product_type);

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0022_penpal_support_reports.sql');
