-- ============================================================================
-- Migration 0013: Better Auth Schema (Email/Password, TOTP 2FA, Passkeys, Google OAuth)
-- Creates Better Auth tables and backfills existing users + PBKDF2 credentials
-- preserving exact user IDs so audit_logs.actor_id remains linked.
-- Legacy `users` and `failed_logins` are retained temporarily for safe cutover;
-- apply 0014_cleanup_legacy_auth.sql once production sign-in is verified.
-- ============================================================================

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

-- Indexes for fast Better Auth lookups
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

-- Backfill existing users from legacy `users` table (preserving exact id, role, status, invite)
INSERT OR IGNORE INTO user (
    id,
    name,
    email,
    emailVerified,
    createdAt,
    updatedAt,
    twoFactorEnabled,
    role,
    status,
    lastLogin,
    inviteToken,
    inviteExpiresAt
)
SELECT
    id,
    email,
    LOWER(TRIM(email)),
    CASE WHEN password_hash IS NOT NULL AND password_hash != '' AND password_hash != 'PENDING_ACTIVATION' THEN 1 ELSE 0 END,
    COALESCE(CAST(strftime('%s', created_at) AS INTEGER), CAST(strftime('%s', 'now') AS INTEGER)) * 1000,
    COALESCE(CAST(strftime('%s', created_at) AS INTEGER), CAST(strftime('%s', 'now') AS INTEGER)) * 1000,
    0,
    COALESCE(NULLIF(role, ''), 'viewer'),
    COALESCE(NULLIF(status, ''), 'active'),
    CASE WHEN last_login IS NOT NULL AND strftime('%s', last_login) IS NOT NULL THEN CAST(strftime('%s', last_login) AS INTEGER) * 1000 ELSE NULL END,
    invite_token,
    CASE WHEN invite_expires_at IS NOT NULL AND strftime('%s', invite_expires_at) IS NOT NULL THEN CAST(strftime('%s', invite_expires_at) AS INTEGER) * 1000 ELSE NULL END
FROM users;

-- Backfill existing PBKDF2 password credentials into Better Auth `account` table
INSERT OR IGNORE INTO account (
    id,
    accountId,
    providerId,
    userId,
    password,
    createdAt,
    updatedAt
)
SELECT
    'acc_cred_' || id,
    id,
    'credential',
    id,
    'pbkdf2_v1:' || COALESCE(NULLIF(salt, ''), 'aildata_salt') || ':' || password_hash,
    COALESCE(CAST(strftime('%s', created_at) AS INTEGER), CAST(strftime('%s', 'now') AS INTEGER)) * 1000,
    COALESCE(CAST(strftime('%s', created_at) AS INTEGER), CAST(strftime('%s', 'now') AS INTEGER)) * 1000
FROM users
WHERE password_hash IS NOT NULL
  AND password_hash != ''
  AND password_hash != 'PENDING_ACTIVATION'
  AND id IN (SELECT id FROM user);

INSERT OR IGNORE INTO schema_migrations (migration_name) VALUES ('0013_better_auth.sql');
