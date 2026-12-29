-- ============================================================================
-- Aildata Framework - Relational Database Schema Definition (SQLite)
-- Updated for Relational Redesign: Facilities, Agencies, Habeas, and Normalized Detentions
-- ============================================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 1. Schema Migrations Tracker
CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    migration_name TEXT NOT NULL UNIQUE,
    applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 2. Core Flexible Dynamic Records (For unstructured or pre-schema import caching)
CREATE TABLE IF NOT EXISTS dynamic_records (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    data_json TEXT NOT NULL,
    import_run_id TEXT,
    source_row_index INTEGER,
    import_outcome TEXT,
    match_type TEXT,
    match_reason TEXT,
    target_detainee_id TEXT,
    target_detention_id TEXT,
    report_json TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 3. Normalized Relational Schema

-- Detainees (Core Subject Profiles)
CREATE TABLE IF NOT EXISTS detainees (
    id TEXT PRIMARY KEY,
    name TEXT,
    age TEXT,
    race TEXT,
    sex TEXT,
    country TEXT,
    ice_case_number TEXT,
    is_uncharged INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Facilities (Holding & Transfer Facilities)
CREATE TABLE IF NOT EXISTS facilities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    max_capacity INTEGER,
    is_home INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_facilities_single_home
ON facilities(is_home) WHERE is_home = 1;

-- Seed default "This Facility" canonical entry representing "here" (migration 0029)
INSERT INTO facilities (name, is_home)
SELECT 'This Facility', 1
WHERE NOT EXISTS (SELECT 1 FROM facilities WHERE is_home = 1);

-- Facility Aliases (Maps spelling variants / nicknames to canonical facilities; migration 0026)
CREATE TABLE IF NOT EXISTS facility_aliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alias_norm TEXT NOT NULL UNIQUE,
    facility_id INTEGER NOT NULL,
    created_by_user_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(facility_id) REFERENCES facilities(id) ON DELETE CASCADE,
    FOREIGN KEY(created_by_user_id) REFERENCES user(id) ON DELETE SET NULL
);

-- Agencies (Arresting / delivering / receiving agencies)
CREATE TABLE IF NOT EXISTS agencies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE
);

-- Habeas (Habeas process notes, ongoing remarks)
CREATE TABLE IF NOT EXISTS habeas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    notes TEXT NOT NULL
);

-- Detentions (Booking & Facility Stays)
CREATE TABLE IF NOT EXISTS detentions (
    id TEXT PRIMARY KEY,
    detainee_id TEXT,
    category TEXT,
    jacket_number TEXT,
    book_date_gcj TEXT,
    departure_date TEXT,
    cell TEXT,
    days_prior_facility INTEGER,
    came_from INTEGER,
    came_from_note TEXT,
    came_from_note_reviewed INTEGER NOT NULL DEFAULT 0,
    sent_to INTEGER,
    exit_outcome TEXT,
    sent_to_note TEXT,
    delivering_agency INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(detainee_id) REFERENCES detainees(id) ON DELETE CASCADE,
    FOREIGN KEY(came_from) REFERENCES facilities(id) ON DELETE SET NULL,
    FOREIGN KEY(sent_to) REFERENCES facilities(id) ON DELETE SET NULL,
    FOREIGN KEY(delivering_agency) REFERENCES agencies(id) ON DELETE SET NULL
);

-- Charges (Legal Charges linked to bookings)
CREATE TABLE IF NOT EXISTS charges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    detention_id TEXT,
    charge_description TEXT,
    FOREIGN KEY(detention_id) REFERENCES detentions(id) ON DELETE CASCADE
);

-- Legal Proceedings (Judge orders, decision dates)
CREATE TABLE IF NOT EXISTS legal_proceedings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    detention_id TEXT,
    habeus_id INTEGER,
    judge_ordered TEXT,
    decision_date TEXT,
    FOREIGN KEY(detention_id) REFERENCES detentions(id) ON DELETE CASCADE,
    FOREIGN KEY(habeus_id) REFERENCES habeas(id) ON DELETE SET NULL
);

-- Correspondence (Penpals & Location / Former Penpal Notes)
CREATE TABLE IF NOT EXISTS correspondence (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    detainee_id TEXT,
    penpal TEXT,
    penpal_user_id TEXT,
    loc_note TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    assigned_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    ended_at DATETIME,
    FOREIGN KEY(detainee_id) REFERENCES detainees(id) ON DELETE CASCADE,
    FOREIGN KEY(penpal_user_id) REFERENCES user(id) ON DELETE SET NULL
);

-- Correspondence Check-In Notes (Chronological outreach updates by penpals & coordinators)
CREATE TABLE IF NOT EXISTS correspondence_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    detainee_id TEXT NOT NULL,
    correspondence_id INTEGER,
    author_user_id TEXT,
    author_email TEXT,
    author_name TEXT,
    note TEXT NOT NULL,
    is_hidden INTEGER NOT NULL DEFAULT 0,
    hidden_at DATETIME,
    hidden_by_user_id TEXT,
    hidden_by_email TEXT,
    hidden_reason TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(detainee_id) REFERENCES detainees(id) ON DELETE CASCADE,
    FOREIGN KEY(correspondence_id) REFERENCES correspondence(id) ON DELETE SET NULL,
    FOREIGN KEY(author_user_id) REFERENCES user(id) ON DELETE SET NULL,
    FOREIGN KEY(hidden_by_user_id) REFERENCES user(id) ON DELETE SET NULL
);

-- Penpal Data Change Reports (A#, Country of Origin, EOIR Case Status)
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

-- Penpal Support / Commissary Reports (Commissary, IC Solutions, Goldpass, Other)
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

-- 4. Better Auth Tables (Users, Sessions, Accounts, TOTP 2FA, Passkeys, Rate Limiting)
CREATE TABLE IF NOT EXISTS user (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    emailVerified INTEGER NOT NULL DEFAULT 0,
    image TEXT,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL,
    twoFactorEnabled INTEGER DEFAULT 0,
    role TEXT NOT NULL DEFAULT 'viewer',
    status TEXT NOT NULL DEFAULT 'active',
    lastLogin INTEGER,
    inviteToken TEXT,
    inviteExpiresAt INTEGER
);

CREATE TABLE IF NOT EXISTS session (
    id TEXT PRIMARY KEY,
    expiresAt INTEGER NOT NULL,
    token TEXT NOT NULL UNIQUE,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL,
    ipAddress TEXT,
    userAgent TEXT,
    userId TEXT NOT NULL,
    stepUpVerifiedAt INTEGER,
    FOREIGN KEY(userId) REFERENCES user(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS account (
    id TEXT PRIMARY KEY,
    accountId TEXT NOT NULL,
    providerId TEXT NOT NULL,
    userId TEXT NOT NULL,
    accessToken TEXT,
    refreshToken TEXT,
    idToken TEXT,
    accessTokenExpiresAt INTEGER,
    refreshTokenExpiresAt INTEGER,
    scope TEXT,
    password TEXT,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL,
    FOREIGN KEY(userId) REFERENCES user(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS verification (
    id TEXT PRIMARY KEY,
    identifier TEXT NOT NULL,
    value TEXT NOT NULL,
    expiresAt INTEGER NOT NULL,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS twoFactor (
    id TEXT PRIMARY KEY,
    secret TEXT NOT NULL,
    backupCodes TEXT NOT NULL,
    userId TEXT NOT NULL,
    verified INTEGER DEFAULT 0,
    failedVerificationCount INTEGER DEFAULT 0,
    lockedUntil INTEGER,
    FOREIGN KEY(userId) REFERENCES user(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS passkey (
    id TEXT PRIMARY KEY,
    name TEXT,
    publicKey TEXT NOT NULL,
    userId TEXT NOT NULL,
    credentialID TEXT NOT NULL UNIQUE,
    counter INTEGER NOT NULL DEFAULT 0,
    deviceType TEXT NOT NULL,
    backedUp INTEGER NOT NULL DEFAULT 0,
    transports TEXT,
    createdAt INTEGER,
    aaguid TEXT,
    FOREIGN KEY(userId) REFERENCES user(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS rateLimit (
    id TEXT PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    count INTEGER NOT NULL,
    lastRequest INTEGER NOT NULL
);

-- Immutable Audit Logs
CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id TEXT,
    actor_email TEXT,
    action TEXT NOT NULL,
    target_id TEXT,
    metadata TEXT,
    ip_address TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 5. Permanent Roll-up Snapshots (for historical metrics across retention sweeps)
CREATE TABLE IF NOT EXISTS aggregate_rollups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    snapshot_date DATE NOT NULL UNIQUE,
    total_active INTEGER NOT NULL,
    total_released INTEGER NOT NULL,
    with_penpal INTEGER NOT NULL,
    home_max_capacity INTEGER,
    by_country_json TEXT NOT NULL,
    by_agency_json TEXT NOT NULL,
    by_sex_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS monthly_rollups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month TEXT NOT NULL UNIQUE,
    bookings_count INTEGER NOT NULL DEFAULT 0,
    departures_count INTEGER NOT NULL DEFAULT 0,
    active_end_of_month INTEGER NOT NULL DEFAULT 0,
    with_penpal_end_of_month INTEGER NOT NULL DEFAULT 0,
    home_max_capacity INTEGER,
    los_median_days REAL,
    los_p75_days REAL,
    post_decision_wait_median_days REAL,
    exit_outcomes_json TEXT NOT NULL DEFAULT '{}',
    by_age_group_json TEXT NOT NULL DEFAULT '{}',
    by_country_json TEXT NOT NULL DEFAULT '{}',
    by_agency_json TEXT NOT NULL DEFAULT '{}',
    support_totals_cents_json TEXT NOT NULL DEFAULT '{}',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 6. Indexes for Fast Lookups
CREATE INDEX IF NOT EXISTS idx_detentions_jacket ON detentions(jacket_number);
CREATE INDEX IF NOT EXISTS idx_dynamic_records_cat_outcome ON dynamic_records(category, import_outcome, source_row_index);
CREATE INDEX IF NOT EXISTS idx_dynamic_records_run_row ON dynamic_records(import_run_id, source_row_index);
CREATE INDEX IF NOT EXISTS idx_detainees_ice_case ON detainees(ice_case_number);
CREATE INDEX IF NOT EXISTS idx_detainees_name ON detainees(name);
CREATE INDEX IF NOT EXISTS idx_detentions_detainee_id ON detentions(detainee_id);
CREATE INDEX IF NOT EXISTS idx_detentions_category ON detentions(category);
CREATE INDEX IF NOT EXISTS idx_detentions_departure ON detentions(departure_date);
CREATE INDEX IF NOT EXISTS idx_detentions_book_date ON detentions(book_date_gcj);
CREATE INDEX IF NOT EXISTS idx_detentions_book_dep ON detentions(book_date_gcj, departure_date);
CREATE INDEX IF NOT EXISTS idx_detentions_exit_outcome ON detentions(exit_outcome);
CREATE INDEX IF NOT EXISTS idx_facility_aliases_facility ON facility_aliases(facility_id);
CREATE INDEX IF NOT EXISTS idx_charges_detention_id ON charges(detention_id);
CREATE INDEX IF NOT EXISTS idx_correspondence_detainee_id ON correspondence(detainee_id);
CREATE INDEX IF NOT EXISTS idx_correspondence_detainee_active ON correspondence(detainee_id, is_active);
CREATE INDEX IF NOT EXISTS idx_correspondence_penpal_user ON correspondence(penpal_user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_correspondence_notes_detainee ON correspondence_notes(detainee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_correspondence_notes_detainee_hidden ON correspondence_notes(detainee_id, is_hidden, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_correspondence_notes_author ON correspondence_notes(author_user_id);
CREATE INDEX IF NOT EXISTS idx_penpal_change_reports_status ON penpal_change_reports(status, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_penpal_change_reports_detainee ON penpal_change_reports(detainee_id, status, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_penpal_change_reports_submitter ON penpal_change_reports(submitted_by_user_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_penpal_support_reports_detainee ON penpal_support_reports(detainee_id, report_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_penpal_support_reports_submitter ON penpal_support_reports(submitted_by_user_id, report_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_penpal_support_reports_date_type ON penpal_support_reports(report_date DESC, product_type);
CREATE INDEX IF NOT EXISTS idx_legal_proceedings_detention_id ON legal_proceedings(detention_id);
CREATE INDEX IF NOT EXISTS idx_legal_proceedings_habeus_id ON legal_proceedings(habeus_id);
CREATE INDEX IF NOT EXISTS idx_detentions_detainee_book ON detentions(detainee_id, book_date_gcj DESC);
CREATE INDEX IF NOT EXISTS idx_ba_user_email ON user(email);
CREATE INDEX IF NOT EXISTS idx_ba_user_invite_token ON user(inviteToken);
CREATE INDEX IF NOT EXISTS idx_ba_user_status ON user(status);
CREATE INDEX IF NOT EXISTS idx_ba_session_user_id ON session(userId);
CREATE INDEX IF NOT EXISTS idx_ba_session_token ON session(token);
CREATE INDEX IF NOT EXISTS idx_ba_account_user_id ON account(userId);
CREATE INDEX IF NOT EXISTS idx_ba_account_provider ON account(providerId, accountId);
CREATE INDEX IF NOT EXISTS idx_ba_verification_identifier ON verification(identifier);
CREATE INDEX IF NOT EXISTS idx_ba_two_factor_user_id ON twoFactor(userId);
CREATE INDEX IF NOT EXISTS idx_ba_passkey_user_id ON passkey(userId);
CREATE INDEX IF NOT EXISTS idx_ba_passkey_credential_id ON passkey(credentialID);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_id);
CREATE INDEX IF NOT EXISTS idx_monthly_rollups_month ON monthly_rollups(month DESC);

-- 7. Immutability Triggers for Audit Logs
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

-- 8. Penpal Groups (migration 0025)
CREATE TABLE IF NOT EXISTS penpal_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT 'blue',
    created_by_user_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(created_by_user_id) REFERENCES user(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_penpal_groups_name ON penpal_groups(LOWER(name));

CREATE TABLE IF NOT EXISTS penpal_group_members (
    group_id INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    added_by_user_id TEXT,
    added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, user_id),
    FOREIGN KEY(group_id) REFERENCES penpal_groups(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id) REFERENCES user(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_penpal_group_members_user ON penpal_group_members(user_id, group_id);
