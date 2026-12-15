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
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 3. Normalized Relational Schema

-- Detainees (Core Subject Profiles)
CREATE TABLE IF NOT EXISTS detainees (
    id TEXT PRIMARY KEY,
    jacket_number TEXT,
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
    name TEXT NOT NULL UNIQUE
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
    book_date_gcj TEXT,
    departure_date TEXT,
    cell TEXT,
    days_prior_facility INTEGER,
    came_from INTEGER,
    sent_to INTEGER,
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
    loc_note TEXT,
    FOREIGN KEY(detainee_id) REFERENCES detainees(id) ON DELETE CASCADE
);

-- 4. Users & Authentication (Email-based accounts & RBAC)
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    salt TEXT,
    role TEXT NOT NULL DEFAULT 'viewer',
    status TEXT NOT NULL DEFAULT 'active',
    token_version INTEGER NOT NULL DEFAULT 1,
    last_login DATETIME,
    invite_token TEXT,
    invite_expires_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS failed_logins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    identifier TEXT NOT NULL UNIQUE,
    attempt_count INTEGER NOT NULL DEFAULT 1,
    locked_until DATETIME,
    last_attempt DATETIME DEFAULT CURRENT_TIMESTAMP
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
    by_country_json TEXT NOT NULL,
    by_agency_json TEXT NOT NULL,
    by_sex_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 6. Indexes for Fast Lookups
CREATE INDEX IF NOT EXISTS idx_detainees_jacket ON detainees(jacket_number);
CREATE INDEX IF NOT EXISTS idx_detainees_ice_case ON detainees(ice_case_number);
CREATE INDEX IF NOT EXISTS idx_detainees_name ON detainees(name);
CREATE INDEX IF NOT EXISTS idx_detentions_detainee_id ON detentions(detainee_id);
CREATE INDEX IF NOT EXISTS idx_detentions_category ON detentions(category);
CREATE INDEX IF NOT EXISTS idx_detentions_departure ON detentions(departure_date);
CREATE INDEX IF NOT EXISTS idx_detentions_book_date ON detentions(book_date_gcj);
CREATE INDEX IF NOT EXISTS idx_detentions_book_dep ON detentions(book_date_gcj, departure_date);
CREATE INDEX IF NOT EXISTS idx_charges_detention_id ON charges(detention_id);
CREATE INDEX IF NOT EXISTS idx_correspondence_detainee_id ON correspondence(detainee_id);
CREATE INDEX IF NOT EXISTS idx_users_invite_token ON users(invite_token);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
CREATE INDEX IF NOT EXISTS idx_failed_logins_identifier ON failed_logins(identifier);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_id);
