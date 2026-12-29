import { normalizeSpreadsheetRow, normalizeDateString, normalizeStrictDateString, normalizeCountry, normalizeIceCaseNumber, normalizePenpal, normalizeLocNote, normalizeHabeasNotes, normalizeFacilityName, normalizeAgencyName, normalizeExitOutcome, normalizeSentToNote, normalizeFacilityAliasKey, classifyDestinationText, classifyOriginText, EXIT_OUTCOMES, NormalizedEntity, normalizeJudgeOrdered } from './src/normalizer';
import { runRetentionJob } from './src/retention';
import {
  analyzeSpreadsheetRows,
  commitCuratedIngestion,
  resolveValidPenpalUsers,
  buildActivePenpalNameLookup,
  matchActivePenpalByName,
} from './src/deduplicator';
import { recordAuditLog } from './src/auditLogger';
import { PENPAL_GROUP_COLORS, isValidGroupColor, isGroupEligibleRole, sanitizeGroupName, coordinatorDetaineeScopeSql, coordinatorCanAccessDetainee, coordinatorCanAssignUser, COORD_GROUP_MEMBERS_SQL } from './src/penpalGroups';
import { resolveLookupIds, resolveSingleLookupId, findExistingFacility, loadFacilityAliasMap, lookupId, parseOptionalInt, insertHabeasRecords } from './src/lookupResolver';
import {
  getAnalyticsFilterOptions,
  runAnalyticsSummary,
  runAnalyticsDrilldown,
  ALLOWED_DIMENSIONS,
  ALLOWED_DRILLDOWN_SORT_FIELDS,
  PivotDimension,
  AnalyticsDrilldownSortBy,
  AnalyticsDrilldownSortOrder,
} from './src/analytics';
import { runAnalyticsTimeSeries, runAnalyticsPeriodCompare, TimeSeriesGranularity } from './src/analyticsTimeSeries';
import { runAnalyticsOutreach } from './src/analyticsOutreach';
import { buildAggregateAnalyticsExport, buildCohortAnalyticsExport, CohortRedactionMode, ExportFormat } from './src/analyticsExport';
import { buildAgeGroupCaseSql, buildAgeGroupOrderSql } from './src/ageGroups';
import { inspectAdminEntityTable, isAllowedEntityTable } from './src/entityInspector';
import {
  AuthenticatedUser,
  AuthEnv,
  createAuth,
  getAuthenticatedSessionUser,
  getValidatedAuthSecret,
  hashPasswordPbkdf2,
  isGoogleOAuthConfigured,
  isSessionFreshForStepUp,
  revokeAllUserSessions,
  SessionServiceUnavailableError,
  sha256Hex,
  STEP_UP_WINDOW_MS,
  verifyPasswordPbkdf2
} from './src/auth';

export interface Env extends AuthEnv {
  DB: D1Database;
}

const MAX_INGESTION_ROWS = 50000;
const MAX_STANDARD_BODY_BYTES = 64 * 1024; // 64 KB for standard JSON API routes
const MAX_INGESTION_BODY_BYTES = 100 * 1024 * 1024; // 100 MB for bulk ingestion routes

class PayloadTooLargeError extends Error {
  readonly maxBytes: number;
  constructor(maxBytes: number) {
    super(`Payload too large (max ${maxBytes >= 1048576 ? `${Math.round(maxBytes / 1048576)} MB` : `${Math.round(maxBytes / 1024)} KB`} per request)`);
    this.name = 'PayloadTooLargeError';
    this.maxBytes = maxBytes;
  }
}

class InvalidJsonError extends Error {
  constructor() {
    super('Invalid JSON request body');
    this.name = 'InvalidJsonError';
  }
}

// Strictly validate optional user-configured public Maximum Capacity for canonical facilities.
function parseFacilityMaxCapacity(
  raw: unknown
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: null };
    if (!/^\d[\d,]*$/.test(trimmed)) {
      return { ok: false, error: 'Maximum capacity must be a whole number between 1 and 1,000,000 (or blank to clear)' };
    }
    const parsed = Number(trimmed.replace(/,/g, ''));
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1_000_000) {
      return { ok: false, error: 'Maximum capacity must be a whole number between 1 and 1,000,000 (or blank to clear)' };
    }
    return { ok: true, value: parsed };
  }
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 1 || raw > 1_000_000) {
      return { ok: false, error: 'Maximum capacity must be a whole number between 1 and 1,000,000 (or blank to clear)' };
    }
    return { ok: true, value: raw };
  }
  return { ok: false, error: 'Maximum capacity must be a whole number between 1 and 1,000,000 (or blank to clear)' };
}

// Stream-bounded JSON body parser: enforces byte limit even when Content-Length is omitted or spoofed
async function readJsonWithLimit(request: Request, maxBytes: number, allowEmpty = false): Promise<any> {
  const declaredLength = Number.parseInt(request.headers.get('Content-Length') || '', 10);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }

  if (!request.body) {
    if (allowEmpty) return {};
    throw new InvalidJsonError();
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new PayloadTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    if (allowEmpty) return {};
    throw new InvalidJsonError();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder().decode(combined));
  } catch {
    throw new InvalidJsonError();
  }
}

function parseBoundedInt(raw: string | null, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

// Exact Origin allowlist (no wildcard preview subdomains) shared by CORS and CSRF/Origin enforcement
function isAllowedOrigin(origin: string, env: Env): boolean {
  try {
    const parsed = new URL(origin);
    const normalized = `${parsed.protocol}//${parsed.host}`;
    if (normalized === 'https://aildata-web.pages.dev') {
      return true;
    }
    if (env.BETTER_AUTH_URL && env.BETTER_AUTH_URL.trim()) {
      try {
        const configured = new URL(env.BETTER_AUTH_URL.trim());
        if (configured.protocol === 'https:' && normalized === `${configured.protocol}//${configured.host}`) {
          return true;
        }
      } catch {
        // Ignore malformed BETTER_AUTH_URL
      }
    }
    if (
      env.ALLOW_LOCALHOST_CORS === 'true' &&
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
      ['8081', '19006', '3000', '8787'].includes(parsed.port)
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// Strict Origin-Restricted CORS & Defensive Security Headers (supports credentialed HttpOnly cookies)
function getCorsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin');
  let allowOrigin = 'https://aildata-web.pages.dev';
  if (origin && isAllowedOrigin(origin, env)) {
    allowOrigin = origin;
  }

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Confirm-Destructive',
    'Access-Control-Expose-Headers': 'Content-Disposition, X-Export-Row-Count, X-Export-Truncated',
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0',
    'Vary': 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains'
  };
}

// Merge CORS + defensive headers onto Better Auth responses while preserving Set-Cookie / Location / Content-Type
function applySecurityHeadersToAuthResponse(authResp: Response, corsHeaders: Record<string, string>): Response {
  const headers = new Headers(authResp.headers);
  for (const [k, v] of Object.entries(corsHeaders)) {
    if (k.toLowerCase() === 'content-type' && headers.has('content-type')) continue;
    headers.set(k, v);
  }
  return new Response(authResp.body, {
    status: authResp.status,
    statusText: authResp.statusText,
    headers
  });
}

function appendSetCookieHeaders(targetHeaders: Headers, sourceResponse: Response): void {
  const getSetCookie = (sourceResponse.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getSetCookie === 'function') {
    for (const cookie of getSetCookie.call(sourceResponse.headers)) {
      targetHeaders.append('Set-Cookie', cookie);
    }
  } else {
    const single = sourceResponse.headers.get('Set-Cookie');
    if (single) targetHeaders.append('Set-Cookie', single);
  }
}

function requireMfaResponse(user: AuthenticatedUser, corsHeaders: Record<string, string>): Response | null {
  if (!user.mfaEnrolled) {
    return new Response(
      JSON.stringify({
        error: 'Multi-Factor Authentication enrollment is required for all accounts. Enable Authenticator App 2FA or register a Passkey to continue.',
        code: 'MFA_ENROLLMENT_REQUIRED'
      }),
      { status: 403, headers: corsHeaders }
    );
  }
  return null;
}

function requireStepUpResponse(user: AuthenticatedUser, corsHeaders: Record<string, string>): Response | null {
  if (!isSessionFreshForStepUp(user)) {
    return new Response(
      JSON.stringify({
        error: 'Recent authentication required (within the last 10 minutes). Please confirm your identity to perform this sensitive action.',
        code: 'STEP_UP_REQUIRED',
        stepUpWindowSeconds: Math.round(STEP_UP_WINDOW_MS / 1000)
      }),
      { status: 403, headers: corsHeaders }
    );
  }
  return null;
}

function formatClientAuthUser(user: AuthenticatedUser) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    twoFactorEnabled: user.twoFactorEnabled,
    passkeyCount: user.passkeyCount,
    mfaEnrolled: user.mfaEnrolled,
    mfaRequired: user.mfaRequired,
    sessionCreatedAt: user.sessionCreatedAt,
    stepUpVerifiedAt: user.stepUpVerifiedAt
  };
}

const VALID_ROLES = new Set(['admin', 'analyst', 'penpal_coordinator', 'viewer', 'penpal']);
type AppRole = 'admin' | 'analyst' | 'penpal_coordinator' | 'viewer' | 'penpal';

function isValidRole(role: unknown): role is AppRole {
  return typeof role === 'string' && VALID_ROLES.has(role);
}

function canManagePenpals(role: string): boolean {
  return role === 'admin' || role === 'analyst' || role === 'penpal_coordinator';
}

// Penpal coordinators are scoped to their group(s) and therefore have no access to cross-cohort analytics.
function canAccessAnalytics(role: string): boolean {
  return role === 'admin' || role === 'analyst';
}

const PENPAL_COORDINATOR_EDITABLE_FIELDS = new Set(['penpal', 'penpal_user_id', 'loc_note']);

function sanitizeAndValidateDisplayName(raw: unknown): { value?: string; error?: string } {
  if (typeof raw !== 'string') {
    return { error: 'Display name must be a string' };
  }
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) {
    return { error: 'Display name cannot be empty' };
  }
  if (cleaned.length > 80) {
    return { error: 'Display name must be 80 characters or fewer' };
  }
  if (/^[=+@]/.test(cleaned)) {
    return { error: 'Display name cannot start with =, +, or @' };
  }
  return { value: cleaned };
}

async function syncActivePenpalDisplayName(db: D1Database, userId: string, nextDisplayName: string): Promise<number> {
  const res = await db.prepare(
    'UPDATE correspondence SET penpal = ? WHERE penpal_user_id = ? AND COALESCE(is_active, 1) = 1'
  ).bind(nextDisplayName, userId).run();
  return Number(res.meta?.changes ?? 0);
}

async function hasDisplayNameCollision(db: D1Database, candidateName: string, excludeUserId: string): Promise<boolean> {
  const hit = await db.prepare(
    `SELECT id FROM user
     WHERE id != ?
       AND (LOWER(TRIM(COALESCE(name, ''))) = LOWER(TRIM(?)) OR LOWER(TRIM(COALESCE(email, ''))) = LOWER(TRIM(?)))
     LIMIT 1`
  ).bind(excludeUserId, candidateName, candidateName).first<{ id: string }>();
  return Boolean(hit?.id);
}

// Shared SQL predicate for a detention stay that is currently active (in custody) as of a YYYY-MM-DD date.
// Expects 2 bound parameters: (asOfDate, asOfDate) referencing table alias `dt`.
const ACTIVE_CUSTODY_DETENTION_SQL = `(
  (
    dt.book_date_gcj IS NULL
    OR TRIM(dt.book_date_gcj) = ''
    OR dt.book_date_gcj NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
    OR substr(dt.book_date_gcj, 1, 10) <= ?
  )
  AND (
    dt.departure_date IS NULL
    OR TRIM(dt.departure_date) = ''
    OR LOWER(TRIM(dt.departure_date)) IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
    OR dt.departure_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
    OR substr(dt.departure_date, 1, 10) > ?
  )
)`;

const VALID_PENPAL_NAME_SQL = `(
  cp.penpal IS NOT NULL
  AND TRIM(cp.penpal) != ''
  AND LOWER(TRIM(cp.penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0')
)`;

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

async function autoEndPenpalAssignments(
  db: D1Database,
  actor: AuthenticatedUser,
  targetUser: { id: string; email: string; role: string },
  reason: 'user_suspended' | 'user_deleted' | 'role_changed_to_viewer',
  request: Request
): Promise<number> {
  const activeRows = (await db.prepare(
    'SELECT id, detainee_id, penpal FROM correspondence WHERE penpal_user_id = ? AND COALESCE(is_active, 1) = 1'
  ).bind(targetUser.id).all<{ id: number; detainee_id: string; penpal: string | null }>()).results || [];

  if (activeRows.length === 0) return 0;

  await db.prepare(
    'UPDATE correspondence SET is_active = 0, ended_at = CURRENT_TIMESTAMP WHERE penpal_user_id = ? AND COALESCE(is_active, 1) = 1'
  ).bind(targetUser.id).run();

  await recordAuditLog(
    db,
    actor,
    'CORRESPONDENCE_AUTO_ENDED',
    targetUser.id,
    {
      reason,
      targetEmail: targetUser.email,
      targetRole: targetUser.role,
      endedCount: activeRows.length,
      detaineeIds: activeRows.map(r => r.detainee_id).slice(0, 50)
    },
    request
  );

  return activeRows.length;
}

export default {
  // Cloudflare Workers Scheduled Cron Trigger Handler (Daily at 03:00 UTC)
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runRetentionJob(env.DB));
  },

  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const corsHeaders = getCorsHeaders(request, env);

    if (method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    // Server-side Origin & Fetch Metadata CSRF enforcement on all state-changing /api/* routes
    const isMutatingMethod = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
    if (isMutatingMethod && path.startsWith('/api/')) {
      const originHeader = request.headers.get('Origin');
      if (originHeader && !isAllowedOrigin(originHeader, env)) {
        return new Response(
          JSON.stringify({ error: 'Forbidden: Untrusted request origin' }),
          { status: 403, headers: corsHeaders }
        );
      }
      const secFetchSite = (request.headers.get('Sec-Fetch-Site') || '').toLowerCase();
      if (secFetchSite === 'cross-site' && !(originHeader && env.ALLOW_LOCALHOST_CORS === 'true' && isAllowedOrigin(originHeader, env))) {
        return new Response(
          JSON.stringify({ error: 'Forbidden: Cross-site state-changing request rejected' }),
          { status: 403, headers: corsHeaders }
        );
      }
    }

    // Root status route
    if (path === '/' && method === 'GET') {
      const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Aildata Edge API</title>
  <style>
    body { font-family: -apple-system, sans-serif; background: #f8fafc; color: #0f172a; padding: 40px; display: flex; justify-content: center; }
    .card { background: #fff; border-radius: 12px; padding: 32px; max-width: 600px; border: 1px solid #e2e8f0; }
    h1 { margin-top: 0; font-size: 22px; color: #1e293b; }
    .badge { display: inline-block; background: #dcfce7; color: #166534; padding: 4px 10px; border-radius: 12px; font-weight: 600; font-size: 12px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">Aildata D1 Edge Worker Active</div>
    <h1>Aildata Relational & Ingestion Gateway</h1>
    <p>Connected to Cloudflare D1 with Role-Based Access Control, Better Auth sessions, and automated 3-year retention lifecycle.</p>
  </div>
</body>
</html>`;
      return new Response(html, {
        status: 200,
        headers: {
          'Content-Type': 'text/html;charset=UTF-8',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'no-referrer',
          'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"
        }
      });
    }

    // Fail closed if BETTER_AUTH_SECRET (or legacy JWT_SECRET) is missing or weak
    const authSecret = getValidatedAuthSecret(env);
    if (!authSecret) {
      console.error('[SECURITY] BETTER_AUTH_SECRET is missing or shorter than 32 characters. Refusing API request.');
      return new Response(
        JSON.stringify({ error: 'Server authentication configuration error' }),
        { status: 500, headers: corsHeaders }
      );
    }

    try {
      // 1. Auth: Public Auth Provider Status (never exposes user count or open setup state)
      if (path === '/api/auth/setup-status' && method === 'GET') {
        return new Response(
          JSON.stringify({
            googleEnabled: isGoogleOAuthConfigured(env)
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      // 2. Auth: Current Authenticated Session Profile
      if (path === '/api/auth/me' && method === 'GET') {
        const current = await getAuthenticatedSessionUser(request, env);
        if (!current) {
          return new Response(JSON.stringify({ authenticated: false, user: null }), { status: 401, headers: corsHeaders });
        }
        return new Response(
          JSON.stringify({ authenticated: true, user: formatClientAuthUser(current) }),
          { status: 200, headers: corsHeaders }
        );
      }

      // 3. Auth: Register (Strictly Admin-only at all times; initial admin is bootstrapped out-of-band via scripts/bootstrap_admin.mjs)
      if (path === '/api/auth/register' && method === 'POST') {
        const caller = await getAuthenticatedSessionUser(request, env);
        if (!caller) {
          return new Response(
            JSON.stringify({ error: 'Unauthorized: Authentication required' }),
            { status: 401, headers: corsHeaders }
          );
        }
        const mfaErr = requireMfaResponse(caller, corsHeaders);
        if (mfaErr) return mfaErr;
        if (caller.role !== 'admin') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Account provisioning is restricted to administrators' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const { email, password, role, name } = body || {};

        if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
          return new Response(JSON.stringify({ error: 'Email and password are required' }), { status: 400, headers: corsHeaders });
        }
        if (password.length < 8) {
          return new Response(JSON.stringify({ error: 'Password must be at least 8 characters' }), { status: 400, headers: corsHeaders });
        }

        const cleanEmail = email.toLowerCase().trim();
        let displayName = cleanEmail;
        if (typeof name === 'string' && name.trim()) {
          const validated = sanitizeAndValidateDisplayName(name);
          if (validated.error) {
            return new Response(JSON.stringify({ error: validated.error }), { status: 400, headers: corsHeaders });
          }
          displayName = validated.value!;
        }
        const assignedRole = isValidRole(role) ? role : 'viewer';
        if (assignedRole === 'admin') {
          const stepUpErr = requireStepUpResponse(caller, corsHeaders);
          if (stepUpErr) return stepUpErr;
        }
        const userId = `usr_${crypto.randomUUID()}`;
        const accountId = `acc_${crypto.randomUUID()}`;
        const nowMs = Date.now();
        const passwordHash = await hashPasswordPbkdf2(password);

        try {
          await env.DB.batch([
            env.DB.prepare(
              `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, twoFactorEnabled, role, status)
               VALUES (?, ?, ?, 1, ?, ?, 0, ?, 'active')`
            ).bind(userId, displayName, cleanEmail, nowMs, nowMs, assignedRole),
            env.DB.prepare(
              `INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt)
               VALUES (?, ?, 'credential', ?, ?, ?, ?)`
            ).bind(accountId, userId, userId, passwordHash, nowMs, nowMs)
          ]);

          await recordAuditLog(
            env.DB,
            caller,
            'USER_REGISTERED',
            userId,
            { email: cleanEmail, name: displayName, role: assignedRole },
            request
          );

          return new Response(
            JSON.stringify({
              success: true,
              user: { id: userId, email: cleanEmail, name: displayName, role: assignedRole, status: 'active' }
            }),
            { status: 201, headers: corsHeaders }
          );
        } catch {
          return new Response(JSON.stringify({ error: 'Email already registered or invalid data' }), { status: 400, headers: corsHeaders });
        }
      }

      // 4. Auth: Validate Invite Token (Public)
      if (path.startsWith('/api/auth/invite/') && method === 'GET') {
        const rawToken = decodeURIComponent(path.slice('/api/auth/invite/'.length)).trim();
        if (!rawToken) {
          return new Response(JSON.stringify({ valid: false, error: 'Invite token is required' }), { status: 400, headers: corsHeaders });
        }

        const tokenHash = await sha256Hex(rawToken);
        const invitedUser: any = await env.DB.prepare(
          'SELECT email, name, role, status, inviteExpiresAt FROM user WHERE inviteToken = ?'
        ).bind(tokenHash).first();

        if (!invitedUser) {
          return new Response(JSON.stringify({ valid: false, error: 'Invalid or already activated invitation link' }), { status: 404, headers: corsHeaders });
        }

        if ((invitedUser.status || 'active') === 'suspended') {
          return new Response(JSON.stringify({ valid: false, error: 'This account has been suspended. Please contact an administrator.' }), { status: 403, headers: corsHeaders });
        }

        const expiresMs = typeof invitedUser.inviteExpiresAt === 'number' ? invitedUser.inviteExpiresAt : Number(invitedUser.inviteExpiresAt);
        if (!Number.isFinite(expiresMs) || expiresMs < Date.now()) {
          return new Response(JSON.stringify({ valid: false, error: 'This invitation link has expired' }), { status: 410, headers: corsHeaders });
        }

        return new Response(JSON.stringify({ valid: true, email: invitedUser.email, name: invitedUser.name || '', role: invitedUser.role }), { status: 200, headers: corsHeaders });
      }

      // 5. Auth: Activate Account (Public - invited user sets their display name & password and receives HttpOnly session)
      if (path === '/api/auth/activate' && method === 'POST') {
        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const { token, password, name } = body || {};

        if (typeof token !== 'string' || !token.trim() || typeof password !== 'string' || !password) {
          return new Response(JSON.stringify({ error: 'Token and password are required' }), { status: 400, headers: corsHeaders });
        }
        if (password.length < 8) {
          return new Response(JSON.stringify({ error: 'Password must be at least 8 characters' }), { status: 400, headers: corsHeaders });
        }

        let validatedDisplayName: string | null = null;
        if (typeof name === 'string' && name.trim()) {
          const validated = sanitizeAndValidateDisplayName(name);
          if (validated.error) {
            return new Response(JSON.stringify({ error: validated.error }), { status: 400, headers: corsHeaders });
          }
          validatedDisplayName = validated.value!;
        }

        const tokenHash = await sha256Hex(token.trim());
        const invitedUser: any = await env.DB.prepare(
          'SELECT id, email, name, role, status, inviteExpiresAt FROM user WHERE inviteToken = ?'
        ).bind(tokenHash).first();

        if (!invitedUser) {
          return new Response(JSON.stringify({ error: 'Invalid or already activated invitation link' }), { status: 400, headers: corsHeaders });
        }

        if ((invitedUser.status || 'active') === 'suspended') {
          await recordAuditLog(
            env.DB,
            { id: invitedUser.id, email: invitedUser.email },
            'LOGIN_FAILED',
            invitedUser.id,
            { reason: 'suspended_invite_activation_blocked' },
            request
          );
          return new Response(JSON.stringify({ error: 'Account has been suspended. Please contact an administrator.' }), { status: 403, headers: corsHeaders });
        }

        const expiresMs = typeof invitedUser.inviteExpiresAt === 'number' ? invitedUser.inviteExpiresAt : Number(invitedUser.inviteExpiresAt);
        if (!Number.isFinite(expiresMs) || expiresMs < Date.now()) {
          return new Response(JSON.stringify({ error: 'This invitation link has expired' }), { status: 410, headers: corsHeaders });
        }

        const finalDisplayName = validatedDisplayName || invitedUser.name || invitedUser.email;
        const nowMs = Date.now();
        // Atomically consume the invite token ONLY if the account is still not suspended
        const consumeRes = await env.DB.prepare(
          `UPDATE user
           SET name = ?, inviteToken = NULL, inviteExpiresAt = NULL, emailVerified = 1, lastLogin = ?, updatedAt = ?
           WHERE id = ? AND inviteToken = ? AND COALESCE(status, 'active') != 'suspended'`
        ).bind(finalDisplayName, nowMs, nowMs, invitedUser.id, tokenHash).run();

        if ((consumeRes.meta?.changes ?? 0) === 0) {
          return new Response(JSON.stringify({ error: 'Invitation is no longer valid or account has been suspended' }), { status: 403, headers: corsHeaders });
        }

        const passwordHash = await hashPasswordPbkdf2(password);
        const existingCred = await env.DB.prepare(
          "SELECT id FROM account WHERE userId = ? AND providerId = 'credential' LIMIT 1"
        ).bind(invitedUser.id).first<{ id: string }>();

        const activationBatch: D1PreparedStatement[] = [
          env.DB.prepare('DELETE FROM session WHERE userId = ?').bind(invitedUser.id)
        ];

        if (existingCred?.id) {
          activationBatch.push(
            env.DB.prepare('UPDATE account SET password = ?, updatedAt = ? WHERE id = ?').bind(passwordHash, nowMs, existingCred.id)
          );
        } else {
          activationBatch.push(
            env.DB.prepare(
              `INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt)
               VALUES (?, ?, 'credential', ?, ?, ?, ?)`
            ).bind(`acc_${crypto.randomUUID()}`, invitedUser.id, invitedUser.id, passwordHash, nowMs, nowMs)
          );
        }

        await env.DB.batch(activationBatch);
        const syncedActiveMatches = validatedDisplayName
          ? await syncActivePenpalDisplayName(env.DB, invitedUser.id, finalDisplayName)
          : 0;
        await recordAuditLog(
          env.DB,
          { id: invitedUser.id, email: invitedUser.email },
          'USER_ACTIVATED',
          invitedUser.id,
          { name: finalDisplayName, ...(syncedActiveMatches > 0 ? { syncedActiveMatches } : {}) },
          request
        );

        const auth = createAuth(env, request);
        const signInResp = await auth.api.signInEmail({
          body: { email: invitedUser.email, password },
          headers: request.headers,
          asResponse: true
        });
        const responseHeaders = new Headers(corsHeaders);
        appendSetCookieHeaders(responseHeaders, signInResp);

        return new Response(
          JSON.stringify({
            success: true,
            user: { id: invitedUser.id, email: invitedUser.email, name: finalDisplayName, role: invitedUser.role, status: 'active' }
          }),
          { status: 200, headers: responseHeaders }
        );
      }

      // 5b. Better Auth Catch-All Handler (/api/auth/sign-in/*, /two-factor/*, /passkey/*, /callback/google, /sign-out, /list-sessions, etc.)
      // Excludes our custom authenticated endpoints POST /api/auth/invite, POST /api/auth/step-up, and PATCH/PUT /api/auth/profile which are handled below.
      if (
        path.startsWith('/api/auth/') &&
        !(path === '/api/auth/invite' && method === 'POST') &&
        !(path === '/api/auth/step-up' && method === 'POST') &&
        !(path === '/api/auth/profile' && (method === 'PATCH' || method === 'PUT'))
      ) {
        // Explicitly block Better Auth built-in profile/deletion routes that would bypass custom MFA, validation, sync & audit logging
        if (path === '/api/auth/update-user') {
          return new Response(
            JSON.stringify({ error: 'Method not allowed: use PATCH /api/auth/profile to update your display name.' }),
            { status: 405, headers: corsHeaders }
          );
        }
        if (path === '/api/auth/delete-user') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Account deletion is restricted to administrators.' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const isEmailSignIn = method === 'POST' && path === '/api/auth/sign-in/email';
        const isChangePassword = method === 'POST' && path === '/api/auth/change-password';
        const isPasskeyVerify = method === 'POST' && path === '/api/auth/passkey/verify-authentication';
        const isTwoFactorVerify =
          method === 'POST' &&
          (path === '/api/auth/two-factor/verify-totp' || path === '/api/auth/two-factor/verify-backup-code');

        let changePasswordActor: AuthenticatedUser | null = null;
        if (isChangePassword) {
          changePasswordActor = await getAuthenticatedSessionUser(request, env);
          if (!changePasswordActor) {
            return new Response(
              JSON.stringify({ error: 'Unauthorized: Session missing, invalid, or expired' }),
              { status: 401, headers: corsHeaders }
            );
          }
          const cpMfaErr = requireMfaResponse(changePasswordActor, corsHeaders);
          if (cpMfaErr) return cpMfaErr;
        }

        // Capture active session prior to Passkey verification so in-session Passkey Step-Up
        // can revoke the superseded session, mark stepUpVerifiedAt, and audit STEP_UP_VERIFIED/FAILED.
        let passkeyStepUpActor: AuthenticatedUser | null = null;
        if (isPasskeyVerify) {
          try {
            passkeyStepUpActor = await getAuthenticatedSessionUser(request, env);
          } catch {
            passkeyStepUpActor = null;
          }
        }

        let attemptedEmail: string | null = null;
        if (isEmailSignIn) {
          let parsedBody: any = null;
          try {
            parsedBody = await readJsonWithLimit(request.clone() as unknown as Request, MAX_STANDARD_BODY_BYTES, true);
          } catch (err) {
            if (err instanceof PayloadTooLargeError) throw err;
            // Non-JSON or unreadable body; let Better Auth handle validation
          }
          if (typeof parsedBody?.email === 'string' && parsedBody.email.trim()) {
            attemptedEmail = parsedBody.email.toLowerCase().trim().slice(0, 254);
          }

          // Prevent single-factor password login bypass on accounts that satisfied MFA via Passkey only (no TOTP 2FA)
          if (attemptedEmail) {
            const signInUser = await env.DB.prepare(`
              SELECT u.id, u.email, COALESCE(u.twoFactorEnabled, 0) as twoFactorEnabled,
                     (SELECT COUNT(*) FROM passkey p WHERE p.userId = u.id) as passkeyCount
              FROM user u
              WHERE LOWER(u.email) = ?
              LIMIT 1
            `).bind(attemptedEmail).first<{
              id: string;
              email: string;
              twoFactorEnabled: number | null;
              passkeyCount: number | null;
            }>();

            if (signInUser && Number(signInUser.passkeyCount || 0) > 0 && !Number(signInUser.twoFactorEnabled || 0)) {
              await recordAuditLog(
                env.DB,
                { id: signInUser.id, email: signInUser.email },
                'LOGIN_FAILED',
                signInUser.id,
                { path, reason: 'passkey_only_mfa_blocks_password_signin' },
                request
              );
              return new Response(
                JSON.stringify({
                  error: 'This account uses a Passkey for MFA without Authenticator App 2FA. Please sign in with your Passkey or Google, or enable Authenticator App 2FA to allow password sign-in.',
                  code: 'PASSKEY_SIGN_IN_REQUIRED'
                }),
                { status: 403, headers: corsHeaders }
              );
            }
          }
        }

        const auth = createAuth(env, request);
        const authResp = await auth.handler(request);

        if (isChangePassword && authResp.ok && changePasswordActor) {
          await recordAuditLog(
            env.DB,
            changePasswordActor,
            'PASSWORD_CHANGED',
            changePasswordActor.id,
            { selfService: true },
            request
          );
        }

        // In-session Passkey Step-Up cleanup & audit logging (keeps a single active session row)
        if (isPasskeyVerify && passkeyStepUpActor) {
          if (authResp.ok) {
            const verifiedPayload: any = await authResp.clone().json().catch(() => null);
            const verifiedUserId = verifiedPayload?.user?.id;
            const newSessionId = typeof verifiedPayload?.session?.id === 'string' ? verifiedPayload.session.id : null;
            if (verifiedUserId === passkeyStepUpActor.id) {
              const nowMs = Date.now();
              const stepUpBatch: D1PreparedStatement[] = [];
              if (newSessionId && newSessionId !== passkeyStepUpActor.sessionId) {
                stepUpBatch.push(
                  env.DB.prepare('DELETE FROM session WHERE id = ? AND userId = ?').bind(
                    passkeyStepUpActor.sessionId,
                    passkeyStepUpActor.id
                  ),
                  env.DB.prepare('UPDATE session SET stepUpVerifiedAt = ? WHERE id = ? AND userId = ?').bind(
                    nowMs,
                    newSessionId,
                    passkeyStepUpActor.id
                  )
                );
              } else {
                stepUpBatch.push(
                  env.DB.prepare('UPDATE session SET stepUpVerifiedAt = ? WHERE id = ? AND userId = ?').bind(
                    nowMs,
                    passkeyStepUpActor.sessionId,
                    passkeyStepUpActor.id
                  )
                );
              }
              await env.DB.batch(stepUpBatch);
              await recordAuditLog(
                env.DB,
                passkeyStepUpActor,
                'STEP_UP_VERIFIED',
                passkeyStepUpActor.id,
                { method: 'passkey', windowSeconds: Math.round(STEP_UP_WINDOW_MS / 1000) },
                request
              );
            }
          } else {
            await recordAuditLog(
              env.DB,
              passkeyStepUpActor,
              'STEP_UP_FAILED',
              passkeyStepUpActor.id,
              { method: 'passkey', status: authResp.status },
              request
            );
          }
        }

        // Audit failed credential/2FA attempts and D1 rate-limit lockouts (never log secrets/passwords/codes)
        if ((isEmailSignIn || isTwoFactorVerify) && !authResp.ok) {
          if (authResp.status === 429) {
            await recordAuditLog(
              env.DB,
              attemptedEmail ? { email: attemptedEmail } : null,
              'ACCOUNT_LOCKED',
              null,
              { path, reason: 'rate_limit_exceeded' },
              request
            );
          } else if (authResp.status === 401 || (isTwoFactorVerify && authResp.status === 400)) {
            await recordAuditLog(
              env.DB,
              attemptedEmail ? { email: attemptedEmail } : null,
              'LOGIN_FAILED',
              null,
              { path, reason: isTwoFactorVerify ? 'invalid_two_factor_code' : 'invalid_credentials' },
              request
            );
          }
        }

        return applySecurityHeadersToAuthResponse(authResp, corsHeaders);
      }

      // Authentication & Mandatory MFA checkpoint for all protected /api endpoints (all roles must enroll TOTP 2FA or Passkey)
      const authUser = await getAuthenticatedSessionUser(request, env);
      if (!authUser) {
        return new Response(JSON.stringify({ error: 'Unauthorized: Session missing, invalid, or expired' }), { status: 401, headers: corsHeaders });
      }
      const mfaGateResp = requireMfaResponse(authUser, corsHeaders);
      if (mfaGateResp) {
        return mfaGateResp;
      }

      // 5c. Auth: In-Session Step-Up Re-Authentication (verifies current password to refresh 10-min step-up window)
      if (path === '/api/auth/step-up' && method === 'POST') {
        if (authUser.passkeyCount > 0 && !authUser.twoFactorEnabled) {
          return new Response(
            JSON.stringify({
              error: 'Passkey-only accounts must confirm with a Passkey (or enable Authenticator App 2FA) to refresh the step-up window.',
              code: 'PASSKEY_REAUTH_REQUIRED'
            }),
            { status: 403, headers: corsHeaders }
          );
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const { password } = body || {};
        if (typeof password !== 'string' || !password) {
          return new Response(JSON.stringify({ error: 'Current password is required for identity confirmation.' }), { status: 400, headers: corsHeaders });
        }

        const nowMs = Date.now();
        const ip = request.headers.get('CF-Connecting-IP')?.trim() || 'unknown';
        const rlKey = `step-up|${ip}|${authUser.id}`;
        const rlWindowMs = 15 * 60 * 1000;
        const rlMax = 5;

        const existingRl = await env.DB.prepare('SELECT id, count, lastRequest FROM rateLimit WHERE key = ?')
          .bind(rlKey)
          .first<{ id: string; count: number; lastRequest: number }>();

        if (existingRl && nowMs - Number(existingRl.lastRequest || 0) < rlWindowMs && Number(existingRl.count || 0) >= rlMax) {
          await recordAuditLog(env.DB, authUser, 'ACCOUNT_LOCKED', authUser.id, { path, reason: 'step_up_rate_limit_exceeded' }, request);
          return new Response(
            JSON.stringify({ error: 'Too many failed confirmation attempts. Please wait 15 minutes or sign out and sign in again.' }),
            { status: 429, headers: corsHeaders }
          );
        }

        const credRow = await env.DB.prepare(
          "SELECT password FROM account WHERE userId = ? AND providerId = 'credential' LIMIT 1"
        )
          .bind(authUser.id)
          .first<{ password: string | null }>();

        if (!credRow?.password) {
          return new Response(
            JSON.stringify({ error: 'This account does not have a local password. Sign out and re-authenticate with Passkey or Google to refresh your session.' }),
            { status: 400, headers: corsHeaders }
          );
        }

        const passwordOk = await verifyPasswordPbkdf2(credRow.password, password);
        if (!passwordOk) {
          const nextCount =
            existingRl && nowMs - Number(existingRl.lastRequest || 0) < rlWindowMs
              ? Number(existingRl.count || 0) + 1
              : 1;
          await env.DB.prepare(
            `INSERT INTO rateLimit (id, key, count, lastRequest)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET count = excluded.count, lastRequest = excluded.lastRequest`
          )
            .bind(`rl_${crypto.randomUUID()}`, rlKey, nextCount, nowMs)
            .run();
          await recordAuditLog(env.DB, authUser, 'STEP_UP_FAILED', authUser.id, { reason: 'invalid_password' }, request);
          return new Response(
            JSON.stringify({ error: 'Incorrect password. Identity confirmation failed.', code: 'INVALID_STEP_UP_PASSWORD' }),
            { status: 401, headers: corsHeaders }
          );
        }

        await env.DB.batch([
          env.DB.prepare('UPDATE session SET stepUpVerifiedAt = ? WHERE id = ? AND userId = ?')
            .bind(nowMs, authUser.sessionId, authUser.id),
          env.DB.prepare('DELETE FROM rateLimit WHERE key = ?').bind(rlKey)
        ]);

        await recordAuditLog(env.DB, authUser, 'STEP_UP_VERIFIED', authUser.id, { method: 'password', windowSeconds: Math.round(STEP_UP_WINDOW_MS / 1000) }, request);

        return new Response(
          JSON.stringify({
            success: true,
            stepUpVerifiedAt: nowMs,
            expiresAt: new Date(nowMs + STEP_UP_WINDOW_MS).toISOString()
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      // 5c. Self-Service Profile: Update Own Display Name (All authenticated MFA-enrolled roles)
      // Syncs only the caller's own already-linked active correspondence rows (never auto-claims unlinked rows).
      if (path === '/api/auth/profile' && (method === 'PATCH' || method === 'PUT')) {
        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const validated = sanitizeAndValidateDisplayName(body?.name);
        if (validated.error) {
          return new Response(JSON.stringify({ error: validated.error }), { status: 400, headers: corsHeaders });
        }

        const nextName = validated.value!;
        if (await hasDisplayNameCollision(env.DB, nextName, authUser.id)) {
          return new Response(
            JSON.stringify({ error: 'This display name is already in use by another team member.' }),
            { status: 409, headers: corsHeaders }
          );
        }
        const previousName = authUser.name || authUser.email;
        const nowMs = Date.now();

        await env.DB.prepare('UPDATE user SET name = ?, updatedAt = ? WHERE id = ?')
          .bind(nextName, nowMs, authUser.id)
          .run();

        const syncedActiveMatches = await syncActivePenpalDisplayName(env.DB, authUser.id, nextName);

        await recordAuditLog(
          env.DB,
          authUser,
          'USER_DISPLAY_NAME_UPDATED',
          authUser.id,
          { field: 'name', before: previousName, after: nextName, selfUpdate: true, syncedActiveMatches },
          request
        );

        return new Response(
          JSON.stringify({
            success: true,
            user: formatClientAuthUser({ ...authUser, name: nextName }),
            syncedActiveMatches
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      // 6. Auth: Invite / Pre-Authorize Team Member (Admin only)
      // Pre-creates the user in D1 so they can EITHER sign in with Google immediately OR set a password via /#invite=...
      if (path === '/api/auth/invite' && method === 'POST') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Only administrators can invite users' }), { status: 403, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const { email, role, name } = body || {};

        if (typeof email !== 'string' || !email.trim()) {
          return new Response(JSON.stringify({ error: 'Email is required' }), { status: 400, headers: corsHeaders });
        }

        const assignedRole = isValidRole(role) ? role : 'viewer';
        if (assignedRole === 'admin') {
          const stepUpErr = requireStepUpResponse(authUser, corsHeaders);
          if (stepUpErr) return stepUpErr;
        }
        const cleanEmail = email.toLowerCase().trim();
        let displayName = cleanEmail;
        if (typeof name === 'string' && name.trim()) {
          const validated = sanitizeAndValidateDisplayName(name);
          if (validated.error) {
            return new Response(JSON.stringify({ error: validated.error }), { status: 400, headers: corsHeaders });
          }
          displayName = validated.value!;
        }

        const existing: any = await env.DB.prepare(
          `SELECT u.id, (SELECT COUNT(*) FROM account a WHERE a.userId = u.id) as accountCount
           FROM user u WHERE u.email = ?`
        ).bind(cleanEmail).first();

        if (existing && Number(existing.accountCount || 0) > 0) {
          return new Response(JSON.stringify({ error: 'A registered account already exists for this email address' }), { status: 400, headers: corsHeaders });
        }

        const inviteToken = 'inv_' + crypto.randomUUID().replace(/-/g, '');
        const inviteTokenHash = await sha256Hex(inviteToken);
        const nowMs = Date.now();
        const expiresMs = nowMs + 7 * 86400000;
        const expiresAt = new Date(expiresMs).toISOString();
        const newUserId = `usr_${crypto.randomUUID()}`;

        const targetId = existing ? existing.id : newUserId;
        if (existing) {
          await env.DB.prepare(
            'UPDATE user SET name = ?, role = ?, inviteToken = ?, inviteExpiresAt = ?, updatedAt = ? WHERE id = ?'
          ).bind(displayName, assignedRole, inviteTokenHash, expiresMs, nowMs, existing.id).run();
          await revokeAllUserSessions(env.DB, existing.id);
        } else {
          await env.DB.prepare(
            `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, twoFactorEnabled, role, status, inviteToken, inviteExpiresAt)
             VALUES (?, ?, ?, 0, ?, ?, 0, ?, 'active', ?, ?)`
          ).bind(targetId, displayName, cleanEmail, nowMs, nowMs, assignedRole, inviteTokenHash, expiresMs).run();
        }

        await recordAuditLog(env.DB, authUser, 'USER_INVITED', targetId, { email: cleanEmail, name: displayName, role: assignedRole }, request);

        return new Response(JSON.stringify({
          success: true,
          inviteToken,
          email: cleanEmail,
          name: displayName,
          role: assignedRole,
          expiresAt
        }), { status: 201, headers: corsHeaders });
      }

      // ======================================================================
      // Admin User Management Endpoints (Admin role strictly required)
      // ======================================================================

      // 6a. Admin: List All Users with Status, 2FA, Passkeys & Active Session Metrics
      if (path === '/api/admin/users' && method === 'GET') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const nowMs = Date.now();
        const { results } = await env.DB.prepare(`
          SELECT
            u.id,
            u.name,
            u.email,
            u.role,
            COALESCE(u.status, 'active') as status,
            u.createdAt,
            u.lastLogin,
            u.inviteExpiresAt,
            u.inviteToken,
            COALESCE(u.twoFactorEnabled, 0) as two_factor_enabled,
            (SELECT COUNT(*) FROM account a WHERE a.userId = u.id) as account_count,
            (SELECT COUNT(*) FROM account a WHERE a.userId = u.id AND a.providerId = 'google') as has_google,
            (SELECT COUNT(*) FROM passkey p WHERE p.userId = u.id) as passkey_count,
            (SELECT COUNT(*) FROM session s WHERE s.userId = u.id AND s.expiresAt > ?) as active_sessions,
            (SELECT tf.lockedUntil FROM twoFactor tf WHERE tf.userId = u.id LIMIT 1) as two_factor_locked_until,
            (SELECT COUNT(*) FROM correspondence cp WHERE cp.penpal_user_id = u.id AND COALESCE(cp.is_active, 1) = 1) as active_penpal_matches
          FROM user u
          ORDER BY u.createdAt DESC;
        `).bind(nowMs).all();

        const mapped = (results || []).map((r: any) => {
          const tfLockedUntil = typeof r.two_factor_locked_until === 'number' ? r.two_factor_locked_until : null;
          const isLocked = tfLockedUntil !== null && tfLockedUntil > nowMs ? 1 : 0;
          return {
            id: r.id,
            name: r.name || r.email,
            email: r.email,
            role: r.role,
            status: r.status || 'active',
            created_at: r.createdAt ? new Date(Number(r.createdAt)).toISOString() : new Date().toISOString(),
            last_login: r.lastLogin ? new Date(Number(r.lastLogin)).toISOString() : null,
            invite_expires_at: r.inviteExpiresAt ? new Date(Number(r.inviteExpiresAt)).toISOString() : null,
            is_pending_invite: r.inviteToken && Number(r.account_count || 0) === 0 ? 1 : 0,
            failed_attempts: 0,
            locked_until: isLocked && tfLockedUntil ? new Date(tfLockedUntil).toISOString() : null,
            is_locked: isLocked,
            two_factor_enabled: Boolean(r.two_factor_enabled),
            passkey_count: Number(r.passkey_count || 0),
            has_google: Number(r.has_google || 0) > 0,
            active_sessions: Number(r.active_sessions || 0),
            active_penpal_matches: Number(r.active_penpal_matches || 0)
          };
        });

        return new Response(JSON.stringify({ users: mapped }), { status: 200, headers: corsHeaders });
      }

      // 6a2. Admin: List Active Sessions Across Users (or for a single ?userId=...) — NEVER exposes session tokens
      if (path === '/api/admin/sessions' && method === 'GET') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const nowMs = Date.now();
        const filterUserId = url.searchParams.get('userId')?.trim() || '';
        const params: any[] = [nowMs];
        let whereClause = 'WHERE s.expiresAt > ?';
        if (filterUserId) {
          whereClause += ' AND s.userId = ?';
          params.push(filterUserId);
        }

        const { results } = await env.DB.prepare(`
          SELECT
            s.id,
            s.userId,
            s.ipAddress,
            s.userAgent,
            s.createdAt,
            s.updatedAt,
            s.expiresAt,
            s.stepUpVerifiedAt,
            u.name as userName,
            u.email as userEmail,
            u.role as userRole,
            COALESCE(u.status, 'active') as userStatus
          FROM session s
          INNER JOIN user u ON u.id = s.userId
          ${whereClause}
          ORDER BY s.updatedAt DESC, s.createdAt DESC
          LIMIT 500;
        `).bind(...params).all();

        const sessions = (results || []).map((s: any) => ({
          id: s.id,
          userId: s.userId,
          userName: s.userName || s.userEmail,
          userEmail: s.userEmail,
          userRole: s.userRole || 'viewer',
          userStatus: s.userStatus || 'active',
          ipAddress: s.ipAddress || null,
          userAgent: s.userAgent || null,
          createdAt: s.createdAt ? new Date(Number(s.createdAt)).toISOString() : null,
          updatedAt: s.updatedAt ? new Date(Number(s.updatedAt)).toISOString() : null,
          expiresAt: s.expiresAt ? new Date(Number(s.expiresAt)).toISOString() : null,
          stepUpVerifiedAt: s.stepUpVerifiedAt ? new Date(Number(s.stepUpVerifiedAt)).toISOString() : null,
          isCurrentSession: s.id === authUser.sessionId
        }));

        return new Response(JSON.stringify({ sessions }), { status: 200, headers: corsHeaders });
      }

      // 6a3. Admin: Terminate One or More Selected Active Sessions (Step-Up required if targeting any admin session)
      if (path === '/api/admin/sessions/terminate' && method === 'POST') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const rawIds: unknown[] = Array.isArray(body?.sessionIds) ? body.sessionIds : [];
        const sessionIds = Array.from(
          new Set(
            rawIds
              .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
              .map(v => v.trim())
          )
        );

        if (sessionIds.length === 0) {
          return new Response(JSON.stringify({ error: 'Select at least one session to terminate.' }), { status: 400, headers: corsHeaders });
        }
        if (sessionIds.length > 100) {
          return new Response(JSON.stringify({ error: 'Cannot terminate more than 100 sessions in a single request.' }), { status: 400, headers: corsHeaders });
        }

        const placeholders = sessionIds.map(() => '?').join(', ');
        const matchedRes = await env.DB.prepare(`
          SELECT s.id, s.userId, s.ipAddress, u.email as userEmail, u.role as userRole
          FROM session s
          LEFT JOIN user u ON u.id = s.userId
          WHERE s.id IN (${placeholders})
        `).bind(...sessionIds).all<{ id: string; userId: string; ipAddress: string | null; userEmail: string | null; userRole: string | null }>();

        const matched = matchedRes.results || [];
        if (matched.length === 0) {
          return new Response(JSON.stringify({ success: true, terminatedCount: 0, terminatedOwnCurrentSession: false }), { status: 200, headers: corsHeaders });
        }

        const targetsAdmin = matched.some(m => m.userRole === 'admin');
        if (targetsAdmin) {
          const stepUpErr = requireStepUpResponse(authUser, corsHeaders);
          if (stepUpErr) return stepUpErr;
        }

        const matchedIds = matched.map(m => m.id);
        const delPlaceholders = matchedIds.map(() => '?').join(', ');
        const delRes = await env.DB.prepare(`DELETE FROM session WHERE id IN (${delPlaceholders})`)
          .bind(...matchedIds)
          .run();

        const terminatedCount = Number(delRes.meta?.changes ?? matchedIds.length);
        const terminatedOwnCurrentSession = matchedIds.includes(authUser.sessionId);
        const targetUsers = Array.from(new Set(matched.map(m => m.userEmail || m.userId)));

        await recordAuditLog(
          env.DB,
          authUser,
          'ADMIN_SESSIONS_TERMINATED',
          targetUsers.length === 1 ? matched[0].userId : null,
          {
            terminatedCount,
            sessionIds: matchedIds,
            targetUsers,
            terminatedOwnCurrentSession
          },
          request
        );

        return new Response(
          JSON.stringify({
            success: true,
            terminatedCount,
            terminatedOwnCurrentSession
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      // 6h2. Admin: Paginated Normalized Relational Entity Inspector (Repeats, Counts & Rows — Admin strictly required)
      if (path.startsWith('/api/admin/entities/') && method === 'GET') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const rawTable = decodeURIComponent(path.slice('/api/admin/entities/'.length)).trim().toLowerCase();
        if (!rawTable || rawTable.includes('/') || !isAllowedEntityTable(rawTable)) {
          return new Response(JSON.stringify({ error: 'Invalid or unsupported entity table specified' }), { status: 400, headers: corsHeaders });
        }

        const modeParam = url.searchParams.get('mode') === 'rows' ? 'rows' : 'grouped';
        const groupByParam = url.searchParams.get('groupBy')?.trim() || undefined;
        const repeatsOnly = url.searchParams.get('repeatsOnly') === 'true' || url.searchParams.get('repeatsOnly') === '1';
        const searchParam = url.searchParams.get('search') || undefined;
        const sortByParam = url.searchParams.get('sortBy') === 'label' ? 'label' : 'count';
        const sortOrderParam = url.searchParams.get('sortOrder') === 'asc' ? 'asc' : 'desc';
        const limit = parseBoundedInt(url.searchParams.get('limit'), 25, 1, 100);
        const offset = parseBoundedInt(url.searchParams.get('offset'), 0, 0, 1000000);

        const inspection = await inspectAdminEntityTable(env.DB, {
          table: rawTable,
          mode: modeParam,
          groupBy: groupByParam,
          repeatsOnly,
          search: searchParam,
          sortBy: sortByParam,
          sortOrder: sortOrderParam,
          limit,
          offset
        });

        return new Response(JSON.stringify(inspection), { status: 200, headers: corsHeaders });
      }

      // 6h2a. Admin: Configure Tracked Home ("Here") Facility Name & Public Maximum Capacity (strictly Admin-only)
      if (path === '/api/admin/home-facility' && (method === 'PUT' || method === 'PATCH')) {
        if (authUser.role !== 'admin') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Configuring the tracked facility requires administrator permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const hasName = typeof body?.name === 'string' && body.name.trim().length > 0;
        const hasMaxCapacity = Object.prototype.hasOwnProperty.call(body || {}, 'maxCapacity');
        const hasExistingId =
          body?.existingFacilityId !== undefined &&
          body?.existingFacilityId !== null &&
          String(body.existingFacilityId).trim() !== '';

        if (!hasName && !hasMaxCapacity && !hasExistingId) {
          return new Response(
            JSON.stringify({ error: 'Provide a facility name, existingFacilityId, or maxCapacity to update' }),
            { status: 400, headers: corsHeaders }
          );
        }

        let parsedCapacityValue: number | null | undefined = undefined;
        if (hasMaxCapacity) {
          const parsedCap = parseFacilityMaxCapacity(body.maxCapacity);
          if (!parsedCap.ok) {
            return new Response(JSON.stringify({ error: parsedCap.error }), { status: 400, headers: corsHeaders });
          }
          parsedCapacityValue = parsedCap.value;
        }

        let cleanedName: string | null = null;
        if (hasName) {
          const rawName = body.name.trim();
          if (rawName.length > 120) {
            return new Response(JSON.stringify({ error: 'Facility name must be 120 characters or fewer' }), { status: 400, headers: corsHeaders });
          }
          if (/^[=+@]/.test(rawName)) {
            return new Response(JSON.stringify({ error: 'Facility name cannot start with =, +, or @' }), { status: 400, headers: corsHeaders });
          }
          const normalized = normalizeFacilityName(rawName);
          if (!normalized) {
            return new Response(JSON.stringify({ error: 'Valid facility name is required' }), { status: 400, headers: corsHeaders });
          }
          cleanedName = normalized;
        }

        const currentHome = await env.DB.prepare(
          'SELECT id, name, max_capacity FROM facilities WHERE is_home = 1 LIMIT 1'
        ).first<{ id: number; name: string; max_capacity: number | null }>();

        // Helper: check if an existing home row is still the untouched "This Facility" default placeholder
        const isUnusedDefaultPlaceholder = async (row: { id: number; name: string } | null): Promise<boolean> => {
          if (!row || row.name.trim().toLowerCase() !== 'this facility') return false;
          const [cf, st, al] = await Promise.all([
            env.DB.prepare('SELECT COUNT(*) AS c FROM detentions WHERE came_from = ?').bind(row.id).first<{ c: number }>(),
            env.DB.prepare('SELECT COUNT(*) AS c FROM detentions WHERE sent_to = ?').bind(row.id).first<{ c: number }>(),
            env.DB.prepare('SELECT COUNT(*) AS c FROM facility_aliases WHERE facility_id = ?').bind(row.id).first<{ c: number }>(),
          ]);
          return Number(cf?.c || 0) === 0 && Number(st?.c || 0) === 0 && Number(al?.c || 0) === 0;
        };

        let resultFacility: { id: number; name: string; maxCapacity: number | null };
        let mode: 'created' | 'renamed' | 'designated' = 'renamed';
        const beforeName = currentHome?.name ?? null;
        const beforeMaxCapacity = currentHome?.max_capacity != null ? Number(currentHome.max_capacity) : null;

        if (hasExistingId) {
          const targetId = Number(body.existingFacilityId);
          if (!Number.isSafeInteger(targetId) || targetId <= 0) {
            return new Response(JSON.stringify({ error: 'Valid numeric existingFacilityId is required' }), { status: 400, headers: corsHeaders });
          }
          const targetFac = await env.DB.prepare(
            'SELECT id, name, max_capacity, is_home FROM facilities WHERE id = ?'
          ).bind(targetId).first<{ id: number; name: string; max_capacity: number | null; is_home: number }>();
          if (!targetFac) {
            return new Response(JSON.stringify({ error: 'Selected canonical facility not found' }), { status: 404, headers: corsHeaders });
          }

          const nextName = cleanedName ?? targetFac.name;
          if (cleanedName && cleanedName.toLowerCase() !== targetFac.name.trim().toLowerCase()) {
            const collision = await env.DB.prepare(
              'SELECT id, name FROM facilities WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != ? LIMIT 1'
            ).bind(cleanedName, targetFac.id).first<{ id: number; name: string }>();
            if (collision) {
              return new Response(
                JSON.stringify({ error: `A canonical facility named "${collision.name}" already exists.` }),
                { status: 409, headers: corsHeaders }
              );
            }
          }
          const nextCap = hasMaxCapacity
            ? (parsedCapacityValue ?? null)
            : (targetFac.max_capacity != null ? Number(targetFac.max_capacity) : null);

          const batchStmts: D1PreparedStatement[] = [];
          const deleteOldPlaceholder =
            currentHome && currentHome.id !== targetFac.id
              ? await isUnusedDefaultPlaceholder(currentHome)
              : false;
          if (currentHome && currentHome.id !== targetFac.id) {
            batchStmts.push(env.DB.prepare('UPDATE facilities SET is_home = 0 WHERE id = ?').bind(currentHome.id));
          }
          batchStmts.push(
            env.DB.prepare('UPDATE facilities SET is_home = 1, name = ?, max_capacity = ? WHERE id = ?')
              .bind(nextName, nextCap, targetFac.id)
          );
          if (deleteOldPlaceholder && currentHome) {
            batchStmts.push(env.DB.prepare('DELETE FROM facilities WHERE id = ?').bind(currentHome.id));
          }
          await env.DB.batch(batchStmts);

          mode = currentHome && currentHome.id === targetFac.id ? 'renamed' : 'designated';
          resultFacility = { id: targetFac.id, name: nextName, maxCapacity: nextCap };
        } else if (currentHome) {
          const nextName = cleanedName ?? currentHome.name;
          const nextCap = hasMaxCapacity ? (parsedCapacityValue ?? null) : beforeMaxCapacity;

          // Check if another canonical facility already has this name
          const collision = cleanedName
            ? await env.DB.prepare(
                'SELECT id, name, max_capacity FROM facilities WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != ? LIMIT 1'
              ).bind(cleanedName, currentHome.id).first<{ id: number; name: string; max_capacity: number | null }>()
            : null;

          if (collision) {
            // If current home is still the unused default "This Facility" placeholder, promote the existing row seamlessly
            if (await isUnusedDefaultPlaceholder(currentHome)) {
              const promotedCap = hasMaxCapacity
                ? (parsedCapacityValue ?? null)
                : (collision.max_capacity != null ? Number(collision.max_capacity) : null);
              await env.DB.batch([
                env.DB.prepare('UPDATE facilities SET is_home = 0 WHERE id = ?').bind(currentHome.id),
                env.DB.prepare('UPDATE facilities SET is_home = 1, name = ?, max_capacity = ? WHERE id = ?')
                  .bind(cleanedName!, promotedCap, collision.id),
                env.DB.prepare('DELETE FROM facilities WHERE id = ?').bind(currentHome.id),
              ]);
              mode = 'designated';
              resultFacility = { id: collision.id, name: cleanedName!, maxCapacity: promotedCap };
            } else {
              return new Response(
                JSON.stringify({
                  error: `A canonical facility named "${collision.name}" already exists. Choose it from the existing facilities list or merge duplicates in Facility Cleanup.`,
                }),
                { status: 409, headers: corsHeaders }
              );
            }
          } else {
            await env.DB.prepare('UPDATE facilities SET name = ?, max_capacity = ? WHERE id = ?')
              .bind(nextName, nextCap, currentHome.id)
              .run();
            mode = 'renamed';
            resultFacility = { id: currentHome.id, name: nextName, maxCapacity: nextCap };
          }
        } else {
          // No home facility exists yet
          const nextName = cleanedName ?? 'This Facility';
          const nextCap = hasMaxCapacity ? (parsedCapacityValue ?? null) : null;
          const existing = await env.DB.prepare(
            'SELECT id, name, max_capacity FROM facilities WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1'
          ).bind(nextName).first<{ id: number; name: string; max_capacity: number | null }>();

          if (existing) {
            const promotedCap = hasMaxCapacity
              ? (parsedCapacityValue ?? null)
              : (existing.max_capacity != null ? Number(existing.max_capacity) : null);
            await env.DB.prepare('UPDATE facilities SET is_home = 1, name = ?, max_capacity = ? WHERE id = ?')
              .bind(nextName, promotedCap, existing.id)
              .run();
            mode = 'designated';
            resultFacility = { id: existing.id, name: nextName, maxCapacity: promotedCap };
          } else {
            const ins = await env.DB.prepare(
              'INSERT INTO facilities (name, max_capacity, is_home) VALUES (?, ?, 1) RETURNING id, name, max_capacity'
            ).bind(nextName, nextCap).first<{ id: number; name: string; max_capacity: number | null }>();
            mode = 'created';
            resultFacility = {
              id: Number(ins!.id),
              name: ins!.name,
              maxCapacity: ins!.max_capacity != null ? Number(ins!.max_capacity) : null,
            };
          }
        }

        await recordAuditLog(
          env.DB,
          authUser,
          'HOME_FACILITY_UPDATED',
          String(resultFacility.id),
          {
            mode,
            beforeName,
            afterName: resultFacility.name,
            beforeMaxCapacity,
            afterMaxCapacity: resultFacility.maxCapacity,
          },
          request
        );

        return new Response(
          JSON.stringify({
            success: true,
            mode,
            facility: {
              ...resultFacility,
              isHome: true,
            },
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      // 6h2b. Admin: Hide or Unhide a Correspondence Note (strictly Admin-only; hidden notes are invisible to all non-admin roles)
      if (path.startsWith('/api/admin/correspondence-notes/') && (method === 'PATCH' || method === 'PUT')) {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const rawNoteId = decodeURIComponent(path.slice('/api/admin/correspondence-notes/'.length)).trim();
        if (!/^\d+$/.test(rawNoteId)) {
          return new Response(JSON.stringify({ error: 'Valid numeric correspondence note ID is required' }), { status: 400, headers: corsHeaders });
        }
        const noteId = Number(rawNoteId);
        if (!Number.isSafeInteger(noteId) || noteId <= 0) {
          return new Response(JSON.stringify({ error: 'Valid numeric correspondence note ID is required' }), { status: 400, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        if (typeof body?.hidden !== 'boolean') {
          return new Response(JSON.stringify({ error: 'Boolean "hidden" field is required' }), { status: 400, headers: corsHeaders });
        }
        const shouldHide = body.hidden;

        let cleanedReason: string | null = null;
        if (shouldHide && body?.reason !== undefined && body?.reason !== null) {
          if (typeof body.reason !== 'string') {
            return new Response(JSON.stringify({ error: 'Reason must be a string' }), { status: 400, headers: corsHeaders });
          }
          const trimmedReason = body.reason.trim();
          if (trimmedReason.length > 500) {
            return new Response(JSON.stringify({ error: 'Reason must be 500 characters or fewer' }), { status: 400, headers: corsHeaders });
          }
          cleanedReason = trimmedReason || null;
        }

        const existingNote = await env.DB.prepare(
          `SELECT id, detainee_id, author_user_id, author_email, is_hidden, hidden_reason
           FROM correspondence_notes
           WHERE id = ?`
        ).bind(noteId).first<{
          id: number;
          detainee_id: string;
          author_user_id: string | null;
          author_email: string | null;
          is_hidden: number | null;
          hidden_reason: string | null;
        }>();

        if (!existingNote) {
          return new Response(JSON.stringify({ error: 'Correspondence note not found' }), { status: 404, headers: corsHeaders });
        }
        if (body?.detaineeId && String(body.detaineeId) !== existingNote.detainee_id) {
          return new Response(JSON.stringify({ error: 'Correspondence note not found for detainee' }), { status: 404, headers: corsHeaders });
        }

        const updatedNote = shouldHide
          ? await env.DB.prepare(
              `UPDATE correspondence_notes
               SET is_hidden = 1,
                   hidden_at = CURRENT_TIMESTAMP,
                   hidden_by_user_id = ?,
                   hidden_by_email = ?,
                   hidden_reason = ?
               WHERE id = ?
               RETURNING id, detainee_id, correspondence_id, author_user_id, author_email, author_name, note,
                         is_hidden, hidden_at, hidden_by_user_id, hidden_by_email, hidden_reason, created_at`
            ).bind(authUser.id, authUser.email, cleanedReason, noteId).first<any>()
          : await env.DB.prepare(
              `UPDATE correspondence_notes
               SET is_hidden = 0,
                   hidden_at = NULL,
                   hidden_by_user_id = NULL,
                   hidden_by_email = NULL,
                   hidden_reason = NULL
               WHERE id = ?
               RETURNING id, detainee_id, correspondence_id, author_user_id, author_email, author_name, note,
                         is_hidden, hidden_at, hidden_by_user_id, hidden_by_email, hidden_reason, created_at`
            ).bind(noteId).first<any>();

        await recordAuditLog(
          env.DB,
          authUser,
          shouldHide ? 'CORRESPONDENCE_NOTE_HIDDEN' : 'CORRESPONDENCE_NOTE_UNHIDDEN',
          existingNote.detainee_id,
          {
            noteId,
            detaineeId: existingNote.detainee_id,
            previousHidden: Number(existingNote.is_hidden || 0) === 1,
            hidden: shouldHide,
            reason: shouldHide ? cleanedReason : null,
            authorUserId: existingNote.author_user_id || null,
            authorEmail: existingNote.author_email || null
          },
          request
        );

        return new Response(JSON.stringify({ success: true, note: updatedNote }), { status: 200, headers: corsHeaders });
      }

      // 6h3. Admin: Per-Row Staging Import Report (inspect merges, skips, inserts & diffs stored on dynamic_records)
      if (path.startsWith('/api/admin/import-reports/') && method === 'GET') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        let category = '';
        try {
          category = decodeURIComponent(path.slice('/api/admin/import-reports/'.length)).trim();
        } catch {
          return new Response(JSON.stringify({ error: 'Invalid category encoding' }), { status: 400, headers: corsHeaders });
        }
        if (!category) {
          return new Response(JSON.stringify({ error: 'Category is required' }), { status: 400, headers: corsHeaders });
        }

        const runIdParam = url.searchParams.get('runId')?.trim() || '';
        const outcomeParam = (url.searchParams.get('outcome')?.trim() || 'ALL').toUpperCase();
        const searchParam = (url.searchParams.get('search')?.trim().toLowerCase() || '').slice(0, 200);
        const formatParam = (url.searchParams.get('format') || 'json').toLowerCase();
        const limit = parseBoundedInt(url.searchParams.get('limit'), 50, 1, 200);
        const offset = parseBoundedInt(url.searchParams.get('offset'), 0, 0, 1000000);

        const ALLOWED_OUTCOMES = new Set([
          'ALL',
          'MERGED_ONLY',
          'INTRA_BATCH_ONLY',
          'CLEAN_INSERTED',
          'INTRA_BATCH_MERGED_STAY',
          'INTRA_BATCH_REPEAT_STAY',
          'CURATED_MERGED_STAY',
          'CURATED_REPEAT_STAY',
          'CURATED_CREATED_NEW',
          'SKIPPED',
          'BATCH_INSERTED',
          'LEGACY'
        ]);
        const safeOutcome = ALLOWED_OUTCOMES.has(outcomeParam) ? outcomeParam : 'ALL';

        // 1. Available import runs for this category
        const runsRes = await env.DB.prepare(`
          SELECT
            COALESCE(import_run_id, 'legacy') AS run_id,
            MIN(created_at) AS started_at,
            COUNT(*) AS total_rows,
            SUM(CASE WHEN import_outcome IN ('INTRA_BATCH_MERGED_STAY', 'INTRA_BATCH_REPEAT_STAY') THEN 1 ELSE 0 END) AS intra_batch_count,
            SUM(CASE WHEN import_outcome IN ('CURATED_MERGED_STAY', 'CURATED_REPEAT_STAY') THEN 1 ELSE 0 END) AS curated_merged_count,
            SUM(CASE WHEN import_outcome = 'SKIPPED' THEN 1 ELSE 0 END) AS skipped_count
          FROM dynamic_records
          WHERE category = ?
          GROUP BY COALESCE(import_run_id, 'legacy')
          ORDER BY started_at DESC
        `).bind(category).all<any>();

        const runs = (runsRes.results || []).map((r: any) => ({
          runId: String(r.run_id),
          startedAt: r.started_at || null,
          totalRows: Number(r.total_rows || 0),
          intraBatchCount: Number(r.intra_batch_count || 0),
          curatedMergedCount: Number(r.curated_merged_count || 0),
          skippedCount: Number(r.skipped_count || 0),
        }));

        // 2. Per-outcome summary counts (scoped to category + optional runId)
        const baseWhere: string[] = ['category = ?'];
        const baseBindings: any[] = [category];
        if (runIdParam) {
          if (runIdParam === 'legacy') {
            baseWhere.push('import_run_id IS NULL');
          } else {
            baseWhere.push('import_run_id = ?');
            baseBindings.push(runIdParam);
          }
        }

        const countsRes = await env.DB.prepare(`
          SELECT COALESCE(import_outcome, 'LEGACY') AS outcome, COUNT(*) AS cnt
          FROM dynamic_records
          WHERE ${baseWhere.join(' AND ')}
          GROUP BY COALESCE(import_outcome, 'LEGACY')
        `).bind(...baseBindings).all<any>();

        const outcomeCounts: Record<string, number> = {
          ALL: 0,
          MERGED_ONLY: 0,
          INTRA_BATCH_ONLY: 0,
          CLEAN_INSERTED: 0,
          INTRA_BATCH_MERGED_STAY: 0,
          INTRA_BATCH_REPEAT_STAY: 0,
          CURATED_MERGED_STAY: 0,
          CURATED_REPEAT_STAY: 0,
          CURATED_CREATED_NEW: 0,
          SKIPPED: 0,
          BATCH_INSERTED: 0,
          LEGACY: 0,
        };
        for (const r of countsRes.results || []) {
          const key = String(r.outcome || 'LEGACY');
          const c = Number(r.cnt || 0);
          outcomeCounts.ALL += c;
          if (key in outcomeCounts) {
            outcomeCounts[key] += c;
          }
          if (
            key === 'INTRA_BATCH_MERGED_STAY' ||
            key === 'INTRA_BATCH_REPEAT_STAY' ||
            key === 'CURATED_MERGED_STAY' ||
            key === 'CURATED_REPEAT_STAY'
          ) {
            outcomeCounts.MERGED_ONLY += c;
          }
          if (key === 'INTRA_BATCH_MERGED_STAY' || key === 'INTRA_BATCH_REPEAT_STAY') {
            outcomeCounts.INTRA_BATCH_ONLY += c;
          }
        }

        // 3. Filtered query (outcome + search)
        const filterWhere = [...baseWhere];
        const filterBindings = [...baseBindings];

        if (safeOutcome === 'MERGED_ONLY') {
          filterWhere.push(
            "import_outcome IN ('INTRA_BATCH_MERGED_STAY', 'INTRA_BATCH_REPEAT_STAY', 'CURATED_MERGED_STAY', 'CURATED_REPEAT_STAY')"
          );
        } else if (safeOutcome === 'INTRA_BATCH_ONLY') {
          filterWhere.push("import_outcome IN ('INTRA_BATCH_MERGED_STAY', 'INTRA_BATCH_REPEAT_STAY')");
        } else if (safeOutcome === 'LEGACY') {
          filterWhere.push('import_outcome IS NULL');
        } else if (safeOutcome !== 'ALL') {
          filterWhere.push('import_outcome = ?');
          filterBindings.push(safeOutcome);
        }

        if (searchParam) {
          const pattern = `%${searchParam}%`;
          filterWhere.push(
            `(LOWER(COALESCE(data_json, '')) LIKE ? OR LOWER(COALESCE(report_json, '')) LIKE ? OR LOWER(COALESCE(match_reason, '')) LIKE ? OR LOWER(COALESCE(target_detainee_id, '')) LIKE ? OR LOWER(COALESCE(target_detention_id, '')) LIKE ?)`
          );
          filterBindings.push(pattern, pattern, pattern, pattern, pattern);
        }

        const whereSql = filterWhere.join(' AND ');

        if (formatParam === 'csv') {
          const csvRes = await env.DB.prepare(`
            SELECT id, import_run_id, source_row_index, import_outcome, match_type, match_reason,
                   target_detainee_id, target_detention_id, report_json, created_at
            FROM dynamic_records
            WHERE ${whereSql}
            ORDER BY CASE WHEN source_row_index IS NULL THEN 1 ELSE 0 END, source_row_index ASC, created_at ASC
            LIMIT 50000
          `).bind(...filterBindings).all<any>();

          const csvRows = csvRes.results || [];
          const headers = [
            'Import Run',
            'Row #',
            'Outcome',
            'Match Type',
            'Reason',
            'Target Detainee ID',
            'Target Detention ID',
            'Incoming Name',
            'Incoming Age',
            'Incoming Country',
            'Incoming ICE A#',
            'Incoming Jacket #',
            'Incoming Book Date',
            'Incoming Departure',
            'Matched/Existing Name',
            'Matched/Existing Age',
            'Matched/Existing Country',
            'Matched/Existing ICE A#',
            'Matched Same-File Row #',
            'Field Changes',
            'Imported At'
          ];
          const lines = [
            headers.map(escapeCsvCell).join(','),
            ...csvRows.map((r: any) => {
              let parsedReport: any = null;
              try {
                parsedReport = r.report_json ? JSON.parse(r.report_json) : null;
              } catch {
                parsedReport = null;
              }
              const inc = parsedReport?.incoming || {};
              const ex = parsedReport?.existing || {};
              const changes = Array.isArray(parsedReport?.fieldChanges)
                ? parsedReport.fieldChanges
                    .map((c: any) => `${c.field}: ${c.before ?? '(empty)'} -> ${c.after ?? '(empty)'}`)
                    .join(' | ')
                : '';
              return [
                r.import_run_id || 'legacy',
                r.source_row_index !== null && r.source_row_index !== undefined ? Number(r.source_row_index) + 1 : '',
                r.import_outcome || 'LEGACY',
                r.match_type || '',
                r.match_reason || '',
                r.target_detainee_id || '',
                r.target_detention_id || '',
                inc.name || '',
                inc.age || '',
                inc.country || '',
                inc.ice_case_number || '',
                inc.jacket_number || '',
                inc.book_date_gcj || '',
                inc.departure_date || '',
                ex.name || '',
                ex.age || '',
                ex.country || '',
                ex.ice_case_number || '',
                ex.matchedBatchRowIndex !== undefined ? Number(ex.matchedBatchRowIndex) + 1 : '',
                changes,
                r.created_at || ''
              ].map(escapeCsvCell).join(',');
            })
          ];

          const safeFileCat = category.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 60);
          const today = new Date().toISOString().split('T')[0];
          const filename = `import_report_${safeFileCat}_${safeOutcome.toLowerCase()}_${today}.csv`;

          await recordAuditLog(
            env.DB,
            authUser,
            'IMPORT_REPORT_EXPORTED',
            null,
            { category, runId: runIdParam || null, outcome: safeOutcome, rowCount: csvRows.length, filename },
            request
          );

          return new Response(
            JSON.stringify({ success: true, filename, rowCount: csvRows.length, csv: lines.join('\r\n') }),
            { status: 200, headers: corsHeaders }
          );
        }

        const [totalRow, pageRes] = await Promise.all([
          env.DB.prepare(`SELECT COUNT(*) AS total FROM dynamic_records WHERE ${whereSql}`)
            .bind(...filterBindings)
            .first<{ total: number }>(),
          env.DB.prepare(`
            SELECT id, import_run_id, source_row_index, import_outcome, match_type, match_reason,
                   target_detainee_id, target_detention_id, report_json, data_json, created_at
            FROM dynamic_records
            WHERE ${whereSql}
            ORDER BY CASE WHEN source_row_index IS NULL THEN 1 ELSE 0 END, source_row_index ASC, created_at ASC
            LIMIT ? OFFSET ?
          `).bind(...filterBindings, limit, offset).all<any>()
        ]);

        const rows = (pageRes.results || []).map((r: any) => {
          let report: any = null;
          let rawRow: Record<string, any> | null = null;
          try {
            report = r.report_json ? JSON.parse(r.report_json) : null;
          } catch {
            report = null;
          }
          try {
            rawRow = r.data_json ? JSON.parse(r.data_json) : null;
          } catch {
            rawRow = null;
          }
          return {
            id: r.id,
            importRunId: r.import_run_id || null,
            sourceRowIndex: r.source_row_index !== null && r.source_row_index !== undefined ? Number(r.source_row_index) : null,
            outcome: r.import_outcome || 'LEGACY',
            matchType: r.match_type || null,
            matchReason: r.match_reason || null,
            targetDetaineeId: r.target_detainee_id || null,
            targetDetentionId: r.target_detention_id || null,
            report,
            rawRow,
            createdAt: r.created_at || null,
          };
        });

        return new Response(
          JSON.stringify({
            category,
            runId: runIdParam || null,
            outcome: safeOutcome,
            runs,
            outcomeCounts,
            totalFiltered: Number(totalRow?.total || 0),
            limit,
            offset,
            rows
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      // 6h. Admin: Get Audit Logs (Admin role strictly required; supports ?action=SINGLE or ?actions=A,B,C)
      if (path === '/api/admin/audit-logs' && method === 'GET') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const limit = parseBoundedInt(url.searchParams.get('limit'), 100, 1, 500);
        const offset = parseBoundedInt(url.searchParams.get('offset'), 0, 0, 1000000);
        const actionFilter = url.searchParams.get('action')?.trim() || '';
        const actionsParam = url.searchParams.get('actions')?.trim() || '';
        const actionsList = actionsParam
          ? Array.from(
              new Set(
                actionsParam
                  .split(',')
                  .map(s => s.trim())
                  .filter(s => s.length > 0 && s.length <= 80)
              )
            ).slice(0, 90)
          : [];

        let query = 'SELECT id, actor_id, actor_email, action, target_id, metadata, ip_address, created_at FROM audit_logs';
        let countQuery = 'SELECT COUNT(*) as total FROM audit_logs';
        const filterParams: any[] = [];

        if (actionsList.length > 0) {
          const placeholders = actionsList.map(() => '?').join(', ');
          query += ` WHERE action IN (${placeholders})`;
          countQuery += ` WHERE action IN (${placeholders})`;
          filterParams.push(...actionsList);
        } else if (actionFilter) {
          query += ' WHERE action = ?';
          countQuery += ' WHERE action = ?';
          filterParams.push(actionFilter);
        }

        query += ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?;';

        const [logsRes, countRes, actionCountsRes] = await Promise.all([
          env.DB.prepare(query).bind(...filterParams, limit, offset).all(),
          env.DB.prepare(countQuery).bind(...filterParams).first<{ total: number }>(),
          env.DB.prepare('SELECT action, COUNT(*) AS count FROM audit_logs GROUP BY action ORDER BY action ASC;').all<{ action: string; count: number }>(),
        ]);

        const availableActions: string[] = [];
        const actionCounts: Record<string, number> = {};
        for (const r of actionCountsRes.results || []) {
          if (typeof r.action === 'string' && r.action.length > 0) {
            availableActions.push(r.action);
            actionCounts[r.action] = Number(r.count || 0);
          }
        }

        return new Response(JSON.stringify({
          logs: logsRes.results || [],
          total: Number(countRes?.total || 0),
          limit,
          offset,
          availableActions,
          actionCounts
        }), { status: 200, headers: corsHeaders });
      }

      // 6b0. Admin: Update Any User's Display Name (syncs already-linked active penpal matches)
      if (path.startsWith('/api/admin/users/') && path.endsWith('/name') && (method === 'PATCH' || method === 'PUT')) {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const userId = decodeURIComponent(path.split('/api/admin/users/')[1].replace(/\/name$/, ''));
        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const validated = sanitizeAndValidateDisplayName(body?.name);
        if (validated.error) {
          return new Response(JSON.stringify({ error: validated.error }), { status: 400, headers: corsHeaders });
        }

        const targetUser: any = await env.DB.prepare('SELECT id, email, name, role, status FROM user WHERE id = ?').bind(userId).first();
        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
        }

        const nextName = validated.value!;
        const previousName = targetUser.name || targetUser.email;

        await env.DB.prepare('UPDATE user SET name = ?, updatedAt = ? WHERE id = ?')
          .bind(nextName, Date.now(), userId)
          .run();

        const syncedActiveMatches = await syncActivePenpalDisplayName(env.DB, userId, nextName);

        await recordAuditLog(
          env.DB,
          authUser,
          'ADMIN_USER_DISPLAY_NAME_UPDATED',
          userId,
          { email: targetUser.email, field: 'name', before: previousName, after: nextName, syncedActiveMatches },
          request
        );

        return new Response(
          JSON.stringify({
            success: true,
            user: { id: userId, email: targetUser.email, name: nextName },
            syncedActiveMatches
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      // 6b. Admin: Update User Role (Promote / Demote)
      if (path.startsWith('/api/admin/users/') && path.endsWith('/role') && (method === 'PATCH' || method === 'PUT')) {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const userId = path.split('/api/admin/users/')[1].replace('/role', '');
        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const { role: newRole } = body || {};

        if (!isValidRole(newRole)) {
          return new Response(JSON.stringify({ error: 'Invalid role specified. Must be admin, analyst, penpal_coordinator, viewer, or penpal.' }), { status: 400, headers: corsHeaders });
        }

        const targetUser: any = await env.DB.prepare('SELECT id, email, role, status FROM user WHERE id = ?').bind(userId).first();
        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
        }

        // Promoting to admin or demoting an admin requires recent step-up authentication
        if (newRole === 'admin' || targetUser.role === 'admin') {
          const stepUpErr = requireStepUpResponse(authUser, corsHeaders);
          if (stepUpErr) return stepUpErr;
        }

        // Prevent demoting the last active administrator
        if (targetUser.role === 'admin' && newRole !== 'admin') {
          const adminCountRes = await env.DB.prepare("SELECT COUNT(*) as count FROM user WHERE role = 'admin' AND COALESCE(status, 'active') = 'active'").first<{ count: number }>();
          if ((adminCountRes?.count ?? 0) <= 1) {
            return new Response(JSON.stringify({ error: 'Cannot demote the only remaining active administrator.' }), { status: 400, headers: corsHeaders });
          }
        }

        await env.DB.prepare('UPDATE user SET role = ?, updatedAt = ? WHERE id = ?').bind(newRole, Date.now(), userId).run();
        await revokeAllUserSessions(env.DB, userId);
        // Enforce penpal group eligibility & 1-group-max invariant for `penpal`
        let removedFromGroupIds: number[] = [];
        if (!isGroupEligibleRole(newRole)) {
          const existingGroups = await env.DB.prepare('SELECT group_id FROM penpal_group_members WHERE user_id = ?').bind(userId).all<{ group_id: number }>();
          removedFromGroupIds = (existingGroups.results || []).map((r) => Number(r.group_id));
          if (removedFromGroupIds.length > 0) {
            await env.DB.prepare('DELETE FROM penpal_group_members WHERE user_id = ?').bind(userId).run();
          }
        } else if (newRole === 'penpal') {
          const existingGroups = await env.DB.prepare(
            'SELECT group_id FROM penpal_group_members WHERE user_id = ? ORDER BY added_at DESC, group_id DESC'
          ).bind(userId).all<{ group_id: number }>();
          const allIds = (existingGroups.results || []).map((r) => Number(r.group_id));
          if (allIds.length > 1) {
            const keepId = allIds[0];
            removedFromGroupIds = allIds.slice(1);
            await env.DB.prepare('DELETE FROM penpal_group_members WHERE user_id = ? AND group_id != ?').bind(userId, keepId).run();
          }
        }
        // Viewers cannot participate as penpals, so auto-end any active penpal matches when moving a user to `viewer`
        const autoEndedMatches =
          newRole === 'viewer'
            ? await autoEndPenpalAssignments(env.DB, authUser, targetUser, 'role_changed_to_viewer', request)
            : 0;
        await recordAuditLog(
          env.DB,
          authUser,
          'ROLE_CHANGED',
          userId,
          {
            field: 'role',
            before: targetUser.role,
            after: newRole,
            previousRole: targetUser.role,
            newRole,
            ...(autoEndedMatches > 0 ? { autoEndedMatches } : {}),
            ...(removedFromGroupIds.length > 0 ? { removedFromGroupIds } : {})
          },
          request
        );

        return new Response(JSON.stringify({
          success: true,
          autoEndedMatches,
          user: { id: userId, email: targetUser.email, role: newRole }
        }), { status: 200, headers: corsHeaders });
      }

      // 6c. Admin: Update User Status (Activate / Suspend)
      if (path.startsWith('/api/admin/users/') && path.endsWith('/status') && (method === 'PATCH' || method === 'PUT')) {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const userId = path.split('/api/admin/users/')[1].replace('/status', '');
        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const { status: newStatus } = body || {};

        if (!['active', 'suspended'].includes(newStatus)) {
          return new Response(JSON.stringify({ error: 'Invalid status specified. Must be active or suspended.' }), { status: 400, headers: corsHeaders });
        }

        const targetUser: any = await env.DB.prepare('SELECT id, email, role, status FROM user WHERE id = ?').bind(userId).first();
        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
        }

        if (targetUser.role === 'admin') {
          const stepUpErr = requireStepUpResponse(authUser, corsHeaders);
          if (stepUpErr) return stepUpErr;
        }

        if (targetUser.id === authUser.id && newStatus === 'suspended') {
          return new Response(JSON.stringify({ error: 'You cannot suspend your own administrator account.' }), { status: 400, headers: corsHeaders });
        }

        if (targetUser.role === 'admin' && newStatus === 'suspended') {
          const adminCountRes = await env.DB.prepare("SELECT COUNT(*) as count FROM user WHERE role = 'admin' AND COALESCE(status, 'active') = 'active'").first<{ count: number }>();
          if ((adminCountRes?.count ?? 0) <= 1) {
            return new Response(JSON.stringify({ error: 'Cannot suspend the only remaining active administrator.' }), { status: 400, headers: corsHeaders });
          }
        }

        let autoEndedMatches = 0;
        let removedFromGroupIds: number[] = [];
        if (newStatus === 'suspended') {
          // Immediately revoke any unused invite/reset link so a suspended user cannot self-reactivate
          await env.DB.prepare(
            'UPDATE user SET status = ?, inviteToken = NULL, inviteExpiresAt = NULL, updatedAt = ? WHERE id = ?'
          ).bind(newStatus, Date.now(), userId).run();
          // Automatically deactivate any active penpal assignments linked to the suspended user
          autoEndedMatches = await autoEndPenpalAssignments(env.DB, authUser, targetUser, 'user_suspended', request);
          // Remove suspended user from any penpal groups so group rosters and coordinator scopes stay consistent
          const existingGroups = await env.DB.prepare('SELECT group_id FROM penpal_group_members WHERE user_id = ?').bind(userId).all<{ group_id: number }>();
          removedFromGroupIds = (existingGroups.results || []).map((r) => Number(r.group_id));
          if (removedFromGroupIds.length > 0) {
            await env.DB.prepare('DELETE FROM penpal_group_members WHERE user_id = ?').bind(userId).run();
          }
        } else {
          await env.DB.prepare('UPDATE user SET status = ?, updatedAt = ? WHERE id = ?').bind(newStatus, Date.now(), userId).run();
        }
        await revokeAllUserSessions(env.DB, userId);
        await recordAuditLog(env.DB, authUser, 'STATUS_CHANGED', userId, {
          field: 'status',
          before: targetUser.status,
          after: newStatus,
          previousStatus: targetUser.status,
          newStatus,
          autoEndedMatches,
          ...(removedFromGroupIds.length > 0 ? { removedFromGroupIds } : {})
        }, request);

        return new Response(JSON.stringify({
          success: true,
          autoEndedMatches,
          user: { id: userId, email: targetUser.email, status: newStatus }
        }), { status: 200, headers: corsHeaders });
      }

      // 6d. Admin: Unlock Rate-Limited / 2FA-Locked Account
      if (path.startsWith('/api/admin/users/') && path.endsWith('/unlock') && method === 'POST') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const userId = path.split('/api/admin/users/')[1].replace('/unlock', '');
        const targetUser: any = await env.DB.prepare('SELECT id, email FROM user WHERE id = ?').bind(userId).first();
        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
        }

        // Reset user's 2FA lockout and clear only sign-in / 2FA / step-up rate-limit buckets (never wipe unrelated global buckets)
        await env.DB.batch([
          env.DB.prepare('UPDATE twoFactor SET failedVerificationCount = 0, lockedUntil = NULL WHERE userId = ?').bind(userId),
          env.DB.prepare("DELETE FROM rateLimit WHERE key LIKE '%/sign-in/%' OR key LIKE '%/two-factor/%' OR key LIKE ?").bind(`step-up|%|${userId}`)
        ]);
        await recordAuditLog(env.DB, authUser, 'ACCOUNT_UNLOCKED', userId, { email: targetUser.email, scopedRateLimitClear: true }, request);

        return new Response(JSON.stringify({
          success: true,
          message: `Account for ${targetUser.email} has been unlocked.`
        }), { status: 200, headers: corsHeaders });
      }

      // 6e. Admin: Re-issue / Reset Activation or Password Link (Step-Up Required)
      if (path.startsWith('/api/admin/users/') && path.endsWith('/reset-invite') && method === 'POST') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }
        const stepUpErr = requireStepUpResponse(authUser, corsHeaders);
        if (stepUpErr) return stepUpErr;

        const userId = path.split('/api/admin/users/')[1].replace('/reset-invite', '');
        const targetUser: any = await env.DB.prepare('SELECT id, email, role FROM user WHERE id = ?').bind(userId).first();
        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
        }

        const inviteToken = 'inv_' + crypto.randomUUID().replace(/-/g, '');
        const inviteTokenHash = await sha256Hex(inviteToken);
        const nowMs = Date.now();
        const expiresMs = nowMs + 7 * 86400000;
        const expiresAt = new Date(expiresMs).toISOString();

        await env.DB.batch([
          env.DB.prepare('UPDATE user SET inviteToken = ?, inviteExpiresAt = ?, updatedAt = ? WHERE id = ?')
            .bind(inviteTokenHash, expiresMs, nowMs, userId),
          // Revoke all login methods (password, OAuth accounts, passkeys) and active sessions on invite reset
          env.DB.prepare('DELETE FROM account WHERE userId = ?').bind(userId),
          env.DB.prepare('DELETE FROM passkey WHERE userId = ?').bind(userId),
          env.DB.prepare('DELETE FROM session WHERE userId = ?').bind(userId)
        ]);

        await recordAuditLog(env.DB, authUser, 'INVITE_RESET', userId, { email: targetUser.email, role: targetUser.role, expiresAt }, request);

        return new Response(JSON.stringify({
          success: true,
          inviteToken,
          email: targetUser.email,
          role: targetUser.role,
          expiresAt
        }), { status: 200, headers: corsHeaders });
      }

      // 6f. Admin: Direct Manual Password Reset (Step-Up Required)
      if (path.startsWith('/api/admin/users/') && path.endsWith('/password') && method === 'POST') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }
        const stepUpErr = requireStepUpResponse(authUser, corsHeaders);
        if (stepUpErr) return stepUpErr;

        const userId = path.split('/api/admin/users/')[1].replace('/password', '');
        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const { password } = body || {};

        if (typeof password !== 'string' || password.length < 8) {
          return new Response(JSON.stringify({ error: 'Password must be at least 8 characters' }), { status: 400, headers: corsHeaders });
        }

        const targetUser: any = await env.DB.prepare('SELECT id, email FROM user WHERE id = ?').bind(userId).first();
        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
        }

        const nowMs = Date.now();
        const passwordHash = await hashPasswordPbkdf2(password);
        const existingCred = await env.DB.prepare(
          "SELECT id FROM account WHERE userId = ? AND providerId = 'credential' LIMIT 1"
        ).bind(userId).first<{ id: string }>();

        const resetBatch: D1PreparedStatement[] = [
          env.DB.prepare('UPDATE user SET inviteToken = NULL, inviteExpiresAt = NULL, updatedAt = ? WHERE id = ?').bind(nowMs, userId),
          env.DB.prepare('DELETE FROM session WHERE userId = ?').bind(userId)
        ];

        if (existingCred?.id) {
          resetBatch.push(
            env.DB.prepare('UPDATE account SET password = ?, updatedAt = ? WHERE id = ?').bind(passwordHash, nowMs, existingCred.id)
          );
        } else {
          resetBatch.push(
            env.DB.prepare(
              `INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt)
               VALUES (?, ?, 'credential', ?, ?, ?, ?)`
            ).bind(`acc_${crypto.randomUUID()}`, userId, userId, passwordHash, nowMs, nowMs)
          );
        }

        await env.DB.batch(resetBatch);
        await recordAuditLog(env.DB, authUser, 'PASSWORD_RESET', userId, { email: targetUser.email }, request);

        return new Response(JSON.stringify({
          success: true,
          message: `Password successfully updated for ${targetUser.email}.`
        }), { status: 200, headers: corsHeaders });
      }

      // 6g. Admin: Permanently Delete User (Step-Up Required)
      if (path.startsWith('/api/admin/users/') && method === 'DELETE') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }
        const stepUpErr = requireStepUpResponse(authUser, corsHeaders);
        if (stepUpErr) return stepUpErr;

        const userId = path.split('/api/admin/users/')[1];
        if (!userId) {
          return new Response(JSON.stringify({ error: 'User ID is required' }), { status: 400, headers: corsHeaders });
        }

        const targetUser: any = await env.DB.prepare('SELECT id, email, role FROM user WHERE id = ?').bind(userId).first();
        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
        }

        if (targetUser.id === authUser.id) {
          return new Response(JSON.stringify({ error: 'You cannot delete your own account.' }), { status: 400, headers: corsHeaders });
        }

        if (targetUser.role === 'admin') {
          const adminCountRes = await env.DB.prepare("SELECT COUNT(*) as count FROM user WHERE role = 'admin'").first<{ count: number }>();
          if ((adminCountRes?.count ?? 0) <= 1) {
            return new Response(JSON.stringify({ error: 'Cannot delete the only remaining administrator.' }), { status: 400, headers: corsHeaders });
          }
        }

        // Auto-end any active penpal matches BEFORE deleting user (ON DELETE SET NULL would clear penpal_user_id)
        const autoEndedMatches = await autoEndPenpalAssignments(env.DB, authUser, targetUser, 'user_deleted', request);

        await env.DB.batch([
          env.DB.prepare('UPDATE penpal_group_members SET added_by_user_id = NULL WHERE added_by_user_id = ?').bind(userId),
          env.DB.prepare('UPDATE facility_aliases SET created_by_user_id = NULL WHERE created_by_user_id = ?').bind(userId),
          env.DB.prepare('DELETE FROM user WHERE id = ?').bind(userId),
        ]);
        await recordAuditLog(env.DB, authUser, 'USER_DELETED', userId, { email: targetUser.email, role: targetUser.role, autoEndedMatches }, request);

        return new Response(JSON.stringify({
          success: true,
          autoEndedMatches,
          message: `User ${targetUser.email} has been permanently deleted.`
        }), { status: 200, headers: corsHeaders });
      }

      // 7. Dynamic Records: Get Raw Staging Snapshots (Analyst+ only, bounded pagination)
      if (path === '/api/records' && method === 'GET') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Raw staging records require analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        const category = url.searchParams.get('category');
        const limit = parseBoundedInt(url.searchParams.get('limit'), 100, 1, 500);
        const offset = parseBoundedInt(url.searchParams.get('offset'), 0, 0, 1000000);

        let query = 'SELECT id, category, data_json as dataJson, created_at as createdAt, updated_at as updatedAt FROM dynamic_records';
        let stmt;

        if (category) {
          query += ' WHERE category = ? ORDER BY created_at DESC LIMIT ? OFFSET ?;';
          stmt = env.DB.prepare(query).bind(category, limit, offset);
        } else {
          query += ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?;';
          stmt = env.DB.prepare(query).bind(limit, offset);
        }

        const { results } = await stmt.all();
        return new Response(JSON.stringify(results), { status: 200, headers: corsHeaders });
      }

      // 7b. Imported File / Batch Staging Breakdown (Analyst / Admin only — blocked for penpal, viewer, & penpal_coordinator)
      // Only returns batches currently present in dynamic_records staging, ordered newest-first,
      // including per-run breakdown so legacy multi-upload categories can be inspected or deleted per run.
      if (path === '/api/records/categories' && method === 'GET') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Dataset categories require analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }
        const summaryQuery = `
          SELECT 
            dr.category,
            COUNT(dr.id) as stagingCount,
            COALESCE(dt_counts.detention_count, 0) as detentionCount,
            MAX(dr.created_at) as latestImportedAt,
            COUNT(DISTINCT COALESCE(dr.import_run_id, 'legacy')) as runCount
          FROM dynamic_records dr
          LEFT JOIN (
            SELECT category, COUNT(*) as detention_count 
            FROM detentions 
            WHERE category IS NOT NULL 
            GROUP BY category
          ) dt_counts ON dr.category = dt_counts.category
          WHERE dr.category IS NOT NULL
          GROUP BY dr.category
          ORDER BY MAX(dr.created_at) DESC, dr.category ASC;
        `;
        const runsQuery = `
          SELECT
            dr.category,
            COALESCE(dr.import_run_id, 'legacy') AS run_id,
            MIN(dr.created_at) AS started_at,
            COUNT(dr.id) AS staging_count,
            COUNT(DISTINCT CASE
              WHEN dr.target_detention_id IS NOT NULL
                AND dr.import_outcome IN ('CLEAN_INSERTED', 'INTRA_BATCH_REPEAT_STAY', 'CURATED_REPEAT_STAY', 'CURATED_CREATED_NEW', 'BATCH_INSERTED')
                AND EXISTS (SELECT 1 FROM detentions dt WHERE dt.id = dr.target_detention_id)
              THEN dr.target_detention_id
            END) AS detention_count
          FROM dynamic_records dr
          WHERE dr.category IS NOT NULL
          GROUP BY dr.category, COALESCE(dr.import_run_id, 'legacy')
          ORDER BY started_at DESC;
        `;
        const [summaryRes, runsRes] = await Promise.all([
          env.DB.prepare(summaryQuery).all(),
          env.DB.prepare(runsQuery).all()
        ]);

        const runsByCategory = new Map<string, Array<{
          runId: string;
          startedAt: string | null;
          stagingCount: number;
          detentionCount: number;
        }>>();
        for (const r of (runsRes.results || []) as any[]) {
          const cat = String(r.category);
          const list = runsByCategory.get(cat) || [];
          list.push({
            runId: String(r.run_id || 'legacy'),
            startedAt: r.started_at || null,
            stagingCount: Number(r.staging_count || 0),
            detentionCount: Number(r.detention_count || 0)
          });
          runsByCategory.set(cat, list);
        }

        const mapped = ((summaryRes.results || []) as any[]).map((r: any) => {
          const cat = String(r.category);
          const runs = runsByCategory.get(cat) || [];
          return {
            category: cat,
            stagingCount: Number(r.stagingCount || 0),
            detentionCount: Number(r.detentionCount || 0),
            latestImportedAt: r.latestImportedAt || null,
            runCount: Number(r.runCount || runs.length || 1),
            runs
          };
        });
        return new Response(JSON.stringify(mapped), { status: 200, headers: corsHeaders });
      }

      // 8. Detainees: Get Normalized Detainees list with latest detention summary
      // - `penpal`: strictly scoped server-side to detainees with an active or former match for authUser.id
      // - `viewer` / `penpal_coordinator` / `analyst` / `admin`: full roster with optional custody & penpal filters
      if (path === '/api/detainees' && method === 'GET') {
        const limit = parseBoundedInt(url.searchParams.get('limit'), 100, 1, 1000);
        const offset = parseBoundedInt(url.searchParams.get('offset'), 0, 0, 1000000);
        const search = url.searchParams.get('search')?.toLowerCase().trim();
        const sortBy = url.searchParams.get('sortBy');
        const sortOrder = url.searchParams.get('sortOrder')?.toLowerCase() === 'asc' ? 'ASC' : 'DESC';
        const matchStatus = (url.searchParams.get('matchStatus') || 'all').toLowerCase().trim();
        const custodyFilter = (url.searchParams.get('custody') || 'all').toLowerCase().trim();
        const penpalFilter = (url.searchParams.get('penpalFilter') || 'all').toLowerCase().trim();
        const penpalUserIdFilter = url.searchParams.get('penpalUserId')?.trim() || '';
        const rawGroupId = url.searchParams.get('groupId')?.trim() || '';
        const groupIdFilter = /^\d+$/.test(rawGroupId) && Number(rawGroupId) > 0 ? Number(rawGroupId) : null;
        const isPenpalRole = authUser.role === 'penpal';
        const scopeToMyMatches =
          isPenpalRole ||
          (authUser.role !== 'viewer' &&
            (url.searchParams.get('myMatches') === 'true' ||
              url.searchParams.get('myMatches') === '1'));
        const includeRecentActivity =
          url.searchParams.get('includeRecent') !== 'false' &&
          url.searchParams.get('includeRecent') !== '0';
        // Coordinators viewing their own My Penpals tab receive the same temporal & replacement-penpal isolation
        // as `penpal` accounts so former personal matches never leak another group's active penpal or post-match stays.
        const isPenpalScopedList = isPenpalRole || (authUser.role === 'penpal_coordinator' && scopeToMyMatches);

        const today = new Date().toISOString().split('T')[0];

        const validSortColumns: Record<string, string> = {
          name: 'd.name',
          jacket_number: 'dt.jacket_number',
          ice_case_number: 'd.ice_case_number',
          country: 'd.country',
          age: 'd.age',
          race: 'd.race',
          sex: 'd.sex',
          book_date_gcj: 'dt.book_date_gcj',
          departure_date: `CASE WHEN dt.departure_date IS NULL OR TRIM(dt.departure_date) = '' OR LOWER(TRIM(dt.departure_date)) IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current') THEN '9999-12-31' ELSE dt.departure_date END`,
          days_in_gcj: 'days_in_gcj',
          cell: 'dt.cell',
          days_prior_facility: 'dt.days_prior_facility',
          came_from: 'f_from.name',
          came_from_note: 'dt.came_from_note',
          sent_to: 'f_to.name',
          exit_outcome: 'dt.exit_outcome',
          sent_to_note: 'dt.sent_to_note',
          delivering_agency: 'a.name',
          stay_count: 'stay_count',
          charges: 'charges_summary',
          judge_ordered: 'judge_ordered',
          decision_date: 'decision_date',
          day_wait: 'day_wait',
          habeas_notes: 'habeas_notes',
          penpal: 'penpal',
          loc_note: 'loc_note',
          note_count: 'note_count',
          created_at: 'd.created_at'
        };

        const sortCol = sortBy && Object.prototype.hasOwnProperty.call(validSortColumns, sortBy)
          ? validSortColumns[sortBy]
          : 'd.created_at';

        const canViewPenpalUserIds = canManagePenpals(authUser.role);

        // Temporal isolation predicate for `penpal` accounts:
        // Active matches see all stays; former-only matches only see stays booked (or created, when book_date_gcj is blank)
        // on or before their latest match's ended_at timestamp. Expects 3 bound params: [authUser.id, authUser.id, authUser.id].
        const penpalStayVisibilitySql = (alias: string) => `(
          EXISTS (
            SELECT 1 FROM correspondence cp_va
            WHERE cp_va.detainee_id = d.id
              AND cp_va.penpal_user_id = ?
              AND COALESCE(cp_va.is_active, 1) = 1
          )
          OR (
            CASE
              WHEN ${alias}.book_date_gcj GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
              THEN substr(${alias}.book_date_gcj, 1, 10) <= substr(COALESCE((SELECT MAX(cp_ve.ended_at) FROM correspondence cp_ve WHERE cp_ve.detainee_id = d.id AND cp_ve.penpal_user_id = ? AND COALESCE(cp_ve.is_active, 1) = 0), ''), 1, 10)
              ELSE ${alias}.created_at <= COALESCE((SELECT MAX(cp_ve.ended_at) FROM correspondence cp_ve WHERE cp_ve.detainee_id = d.id AND cp_ve.penpal_user_id = ? AND COALESCE(cp_ve.is_active, 1) = 0), '')
            END
          )
        )`;

        const fromJoins = isPenpalScopedList
          ? `
            FROM detainees d
            LEFT JOIN detentions dt ON dt.detainee_id = d.id AND dt.id = (
              SELECT d_lat.id FROM detentions d_lat
              WHERE d_lat.detainee_id = d.id AND ${penpalStayVisibilitySql('d_lat')}
              ORDER BY d_lat.book_date_gcj DESC, d_lat.created_at DESC
              LIMIT 1
            )
            LEFT JOIN facilities f_from ON f_from.id = dt.came_from
            LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
            LEFT JOIN agencies a ON a.id = dt.delivering_agency
          `
          : `
            FROM detainees d
            LEFT JOIN detentions dt ON dt.detainee_id = d.id AND dt.id = (
              SELECT id FROM detentions WHERE detainee_id = d.id ORDER BY book_date_gcj DESC LIMIT 1
            )
            LEFT JOIN facilities f_from ON f_from.id = dt.came_from
            LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
            LEFT JOIN agencies a ON a.id = dt.delivering_agency
          `;
        const fromParams: any[] = isPenpalScopedList ? [authUser.id, authUser.id, authUser.id] : [];

        const stayCountSql = isPenpalScopedList
          ? `(SELECT COUNT(*) FROM detentions d2 WHERE d2.detainee_id = d.id AND ${penpalStayVisibilitySql('d2')}) as stay_count`
          : `(SELECT COUNT(*) FROM detentions d2 WHERE d2.detainee_id = d.id) as stay_count`;

        const selectParams: any[] = isPenpalScopedList ? [authUser.id, authUser.id, authUser.id, today] : [today];
        const penpalSelectExtra = scopeToMyMatches
          ? `,
            EXISTS (SELECT 1 FROM correspondence cp_me WHERE cp_me.detainee_id = d.id AND cp_me.penpal_user_id = ? AND COALESCE(cp_me.is_active, 1) = 1) as my_match_active,
            (SELECT cp_me.assigned_at FROM correspondence cp_me WHERE cp_me.detainee_id = d.id AND cp_me.penpal_user_id = ? ORDER BY COALESCE(cp_me.is_active, 1) DESC, cp_me.id DESC LIMIT 1) as my_assigned_at,
            (SELECT cp_me.ended_at FROM correspondence cp_me WHERE cp_me.detainee_id = d.id AND cp_me.penpal_user_id = ? ORDER BY COALESCE(cp_me.is_active, 1) DESC, cp_me.id DESC LIMIT 1) as my_ended_at`
          : '';
        const correspondenceSummarySql = isPenpalScopedList
          ? `
            (SELECT penpal FROM correspondence cp WHERE cp.detainee_id = d.id AND cp.penpal_user_id = ? AND cp.penpal IS NOT NULL AND TRIM(cp.penpal) != '' ORDER BY COALESCE(cp.is_active, 1) DESC, cp.id DESC LIMIT 1) as penpal,
            (SELECT penpal_user_id FROM correspondence cp WHERE cp.detainee_id = d.id AND cp.penpal_user_id = ? ORDER BY COALESCE(cp.is_active, 1) DESC, cp.id DESC LIMIT 1) as penpal_user_id,
            (SELECT loc_note FROM correspondence cp WHERE cp.detainee_id = d.id AND cp.penpal_user_id = ? AND cp.loc_note IS NOT NULL AND TRIM(cp.loc_note) != '' ORDER BY COALESCE(cp.is_active, 1) DESC, cp.id DESC LIMIT 1) as loc_note,
            (SELECT COUNT(*) FROM correspondence_notes cn LEFT JOIN user cu ON cu.id = cn.author_user_id
             WHERE cn.detainee_id = d.id
               AND COALESCE(cn.is_hidden, 0) = 0
               AND (
                 cn.author_user_id = ?
                 OR (
                   COALESCE(cu.role, '') != 'penpal'
                   AND (
                     EXISTS (SELECT 1 FROM correspondence cp_act WHERE cp_act.detainee_id = d.id AND cp_act.penpal_user_id = ? AND COALESCE(cp_act.is_active, 1) = 1)
                     OR cn.created_at <= COALESCE((SELECT MAX(cp_end.ended_at) FROM correspondence cp_end WHERE cp_end.detainee_id = d.id AND cp_end.penpal_user_id = ?), '')
                   )
                 )
               )
            ) as note_count`
          : `
            (SELECT penpal FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND cp.penpal IS NOT NULL AND TRIM(cp.penpal) != '' ORDER BY cp.id DESC LIMIT 1) as penpal,
            ${canViewPenpalUserIds
              ? '(SELECT penpal_user_id FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 ORDER BY cp.id DESC LIMIT 1) as penpal_user_id'
              : 'NULL as penpal_user_id'},
            (SELECT loc_note FROM correspondence cp WHERE cp.detainee_id = d.id AND cp.loc_note IS NOT NULL AND TRIM(cp.loc_note) != '' ORDER BY COALESCE(cp.is_active, 1) DESC, cp.id DESC LIMIT 1) as loc_note,
            ${authUser.role === 'admin'
              ? '(SELECT COUNT(*) FROM correspondence_notes cn WHERE cn.detainee_id = d.id) as note_count'
              : '(SELECT COUNT(*) FROM correspondence_notes cn WHERE cn.detainee_id = d.id AND COALESCE(cn.is_hidden, 0) = 0) as note_count'}`;
        if (isPenpalScopedList) {
          selectParams.push(authUser.id, authUser.id, authUser.id, authUser.id, authUser.id, authUser.id);
        }
        if (scopeToMyMatches) {
          selectParams.push(authUser.id, authUser.id, authUser.id);
        }

        let query = `
          SELECT 
            d.id, dt.jacket_number, d.name, d.age, d.race, d.sex, d.country, d.ice_case_number, d.created_at, d.updated_at,
            dt.id as detention_id, dt.book_date_gcj, dt.departure_date, dt.cell, dt.days_prior_facility,
            f_from.name as came_from, dt.came_from_note, f_to.name as sent_to, dt.exit_outcome, dt.sent_to_note,
            a.name as delivering_agency,
            ${stayCountSql},
            CASE
              WHEN dt.book_date_gcj GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
              THEN CAST(
                MAX(0, julianday(
                  CASE
                    WHEN dt.departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
                    THEN substr(dt.departure_date, 1, 10)
                    ELSE ?
                  END
                ) - julianday(substr(dt.book_date_gcj, 1, 10)))
                AS INTEGER
              )
              ELSE NULL
            END as days_in_gcj,
            (SELECT COUNT(*) FROM charges c WHERE c.detention_id = dt.id) as charge_count,
            (SELECT GROUP_CONCAT(c.charge_description, '; ') FROM charges c WHERE c.detention_id = dt.id) as charges_summary,
            (SELECT judge_ordered FROM legal_proceedings lp WHERE lp.detention_id = dt.id LIMIT 1) as judge_ordered,
            (SELECT decision_date FROM legal_proceedings lp WHERE lp.detention_id = dt.id LIMIT 1) as decision_date,
            CASE
              WHEN dt.departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
               AND (SELECT lp.decision_date FROM legal_proceedings lp WHERE lp.detention_id = dt.id LIMIT 1) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
              THEN CAST(
                MAX(0, julianday(substr(dt.departure_date, 1, 10)) - julianday(substr((SELECT lp.decision_date FROM legal_proceedings lp WHERE lp.detention_id = dt.id LIMIT 1), 1, 10)))
                AS INTEGER
              )
              ELSE NULL
            END as day_wait,
            (SELECT h.notes FROM legal_proceedings lp LEFT JOIN habeas h ON h.id = lp.habeus_id WHERE lp.detention_id = dt.id AND h.notes IS NOT NULL LIMIT 1) as habeas_notes,${correspondenceSummarySql}${penpalSelectExtra}
          ${fromJoins}
        `;

        const whereParts: string[] = [];
        const whereParams: any[] = [];

        // Mandatory server-side row scoping for `penpal` accounts, or opt-in `?myMatches=true` for any role's My Penpals tab.
        // Uses `d.id IN (SELECT ...)` with `IS NOT NULL` guards so SQLite drives from idx_correspondence_penpal_user
        // instead of scanning every detainee row and running correlated subqueries across all detentions.
        if (scopeToMyMatches) {
          if (matchStatus === 'active') {
            whereParts.push(`d.id IN (SELECT cp_scope.detainee_id FROM correspondence cp_scope WHERE cp_scope.detainee_id IS NOT NULL AND cp_scope.penpal_user_id = ? AND COALESCE(cp_scope.is_active, 1) = 1)`);
            whereParams.push(authUser.id);
          } else if (matchStatus === 'former') {
            whereParts.push(`d.id IN (SELECT cp_scope.detainee_id FROM correspondence cp_scope WHERE cp_scope.detainee_id IS NOT NULL AND cp_scope.penpal_user_id = ? AND COALESCE(cp_scope.is_active, 1) = 0) AND d.id NOT IN (SELECT cp_scope2.detainee_id FROM correspondence cp_scope2 WHERE cp_scope2.detainee_id IS NOT NULL AND cp_scope2.penpal_user_id = ? AND COALESCE(cp_scope2.is_active, 1) = 1)`);
            whereParams.push(authUser.id, authUser.id);
          } else {
            whereParts.push(`d.id IN (SELECT cp_scope.detainee_id FROM correspondence cp_scope WHERE cp_scope.detainee_id IS NOT NULL AND cp_scope.penpal_user_id = ?)`);
            whereParams.push(authUser.id);
          }
        }

        // Penpal coordinators are scoped to detainees actively matched to members of their group(s).
        if (authUser.role === 'penpal_coordinator' && !scopeToMyMatches) {
          whereParts.push(coordinatorDetaineeScopeSql('d.id'));
          whereParams.push(authUser.id);
        }

        // Custody status filter (supported both for full roster and My Penpals)
        if (custodyFilter === 'active') {
          whereParts.push(`(dt.id IS NOT NULL AND ${ACTIVE_CUSTODY_DETENTION_SQL})`);
          whereParams.push(today, today);
        } else if (custodyFilter === 'released') {
          whereParts.push(`(dt.id IS NOT NULL AND NOT ${ACTIVE_CUSTODY_DETENTION_SQL})`);
          whereParams.push(today, today);
        }

        if (!scopeToMyMatches) {
          if (penpalFilter === 'unassigned') {
            whereParts.push(`NOT EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND ${VALID_PENPAL_NAME_SQL})`);
          } else if (penpalFilter === 'assigned') {
            whereParts.push(`EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND ${VALID_PENPAL_NAME_SQL})`);
          } else if (penpalFilter === 'linked') {
            whereParts.push(`EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND cp.penpal_user_id IS NOT NULL)`);
          } else if (penpalFilter === 'unlinked') {
            whereParts.push(`EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND ${VALID_PENPAL_NAME_SQL} AND cp.penpal_user_id IS NULL)`);
          }

          if (penpalUserIdFilter && canViewPenpalUserIds) {
            whereParts.push(`d.id IN (SELECT cp.detainee_id FROM correspondence cp WHERE cp.detainee_id IS NOT NULL AND COALESCE(cp.is_active, 1) = 1 AND cp.penpal_user_id = ?)`);
            whereParams.push(penpalUserIdFilter);
          }

          if (groupIdFilter !== null && canViewPenpalUserIds) {
            if (authUser.role === 'penpal_coordinator') {
              whereParts.push(`d.id IN (SELECT cp_g.detainee_id FROM correspondence cp_g INNER JOIN penpal_group_members gm_f ON gm_f.user_id = cp_g.penpal_user_id INNER JOIN penpal_group_members gm_self ON gm_self.group_id = gm_f.group_id AND gm_self.user_id = ? WHERE cp_g.detainee_id IS NOT NULL AND COALESCE(cp_g.is_active, 1) = 1 AND gm_f.group_id = ?)`);
              whereParams.push(authUser.id, groupIdFilter);
            } else {
              whereParts.push(`d.id IN (SELECT cp_g.detainee_id FROM correspondence cp_g INNER JOIN penpal_group_members gm_f ON gm_f.user_id = cp_g.penpal_user_id WHERE cp_g.detainee_id IS NOT NULL AND COALESCE(cp_g.is_active, 1) = 1 AND gm_f.group_id = ?)`);
              whereParams.push(groupIdFilter);
            }
          }
        }

        if (search) {
          const likePattern = `%${search}%`;
          const clauses = [
            `INSTR(LOWER(COALESCE(d.id, '')), ?) > 0`,
            `LOWER(COALESCE(d.name, '')) LIKE ?`,
            `LOWER(COALESCE(d.ice_case_number, '')) LIKE ?`,
            `LOWER(COALESCE(d.country, '')) LIKE ?`,
            `LOWER(COALESCE(d.age, '')) LIKE ?`,
            `LOWER(COALESCE(d.race, '')) LIKE ?`,
            `LOWER(COALESCE(d.sex, '')) LIKE ?`,
            `LOWER(COALESCE(dt.book_date_gcj, '')) LIKE ?`,
            `LOWER(COALESCE(dt.departure_date, '')) LIKE ?`,
            `LOWER(COALESCE(dt.cell, '')) LIKE ?`,
            `CAST(COALESCE(dt.days_prior_facility, '') AS TEXT) LIKE ?`,
            `LOWER(COALESCE(f_from.name, '')) LIKE ?`,
            `LOWER(COALESCE(dt.came_from_note, '')) LIKE ?`,
            `LOWER(COALESCE(f_to.name, '')) LIKE ?`,
            `LOWER(COALESCE(dt.exit_outcome, '')) LIKE ?`,
            `LOWER(COALESCE(dt.sent_to_note, '')) LIKE ?`,
            `LOWER(COALESCE(a.name, '')) LIKE ?`,
            `EXISTS (SELECT 1 FROM charges c WHERE c.detention_id = dt.id AND LOWER(COALESCE(c.charge_description, '')) LIKE ?)`,
            `EXISTS (SELECT 1 FROM legal_proceedings lp LEFT JOIN habeas h ON h.id = lp.habeus_id WHERE lp.detention_id = dt.id AND (LOWER(COALESCE(lp.judge_ordered, '')) LIKE ? OR LOWER(COALESCE(lp.decision_date, '')) LIKE ? OR LOWER(COALESCE(h.notes, '')) LIKE ?))`,
            isPenpalScopedList
              ? `EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND cp.penpal_user_id = ? AND (LOWER(COALESCE(cp.penpal, '')) LIKE ? OR LOWER(COALESCE(cp.loc_note, '')) LIKE ?))`
              : `EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND (LOWER(COALESCE(cp.penpal, '')) LIKE ? OR LOWER(COALESCE(cp.loc_note, '')) LIKE ?))`,
            isPenpalScopedList
              ? `EXISTS (SELECT 1 FROM detentions d_jk WHERE d_jk.detainee_id = d.id AND ${penpalStayVisibilitySql('d_jk')} AND LOWER(COALESCE(d_jk.jacket_number, '')) LIKE ?)`
              : `EXISTS (SELECT 1 FROM detentions d_jk WHERE d_jk.detainee_id = d.id AND LOWER(COALESCE(d_jk.jacket_number, '')) LIKE ?)`
          ];
          whereParams.push(search);
          for (let i = 0; i < 20; i++) whereParams.push(likePattern);
          if (isPenpalScopedList) {
            whereParams.push(authUser.id, likePattern, likePattern);
            whereParams.push(authUser.id, authUser.id, authUser.id, likePattern);
          } else {
            whereParams.push(likePattern, likePattern);
            whereParams.push(likePattern);
          }

          // Also match displayed "In Custody" label when user searches for "in custody" / "custody"
          if ('in custody'.includes(search)) {
            clauses.push(`(dt.departure_date IS NULL OR TRIM(dt.departure_date) = '' OR LOWER(TRIM(dt.departure_date)) IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current'))`);
          }

          whereParts.push(`(${clauses.join(' OR ')})`);
        }

        const whereSql = whereParts.length > 0 ? ` WHERE ${whereParts.join(' AND ')}` : '';
        const countNeedsDetentionJoins =
          custodyFilter === 'active' || custodyFilter === 'released' || Boolean(search);

        const countQuery = whereParts.length > 0
          ? countNeedsDetentionJoins
            ? `SELECT COUNT(*) as total ${fromJoins} ${whereSql};`
            : `SELECT COUNT(*) as total FROM detainees d ${whereSql};`
          : `SELECT COUNT(*) as total FROM detainees d;`;
        const countStmt = whereParts.length > 0
          ? countNeedsDetentionJoins
            ? env.DB.prepare(countQuery).bind(...fromParams, ...whereParams)
            : env.DB.prepare(countQuery).bind(...whereParams)
          : env.DB.prepare(countQuery);
        const countRes = await countStmt.first<{ total: number }>();
        const total = countRes?.total || 0;
        if (total === 0) {
          return new Response(JSON.stringify({ results: [], total: 0 }), { status: 200, headers: corsHeaders });
        }

        const secondaryOrder = sortBy === 'departure_date' ? 'days_in_gcj DESC, d.created_at DESC' : 'd.created_at DESC';
        query += `${whereSql} ORDER BY ${sortCol} ${sortOrder}, ${secondaryOrder} LIMIT ? OFFSET ?;`;
        const stmt = env.DB.prepare(query).bind(...selectParams, ...fromParams, ...whereParams, limit, offset);

        const { results } = await stmt.all();

        // For My Penpals (`?myMatches=true`, non-viewer roles only), attach the last 3 visible correspondence log notes AND
        // last 3 visible logged support amounts per detainee (unless `?includeRecent=false` for count-only requests),
        // enforcing the exact same visibility, temporal-cutoff, admin-hidden, and email-redaction rules.
        if (
          scopeToMyMatches &&
          authUser.role !== 'viewer' &&
          includeRecentActivity &&
          Array.isArray(results) &&
          results.length > 0
        ) {
          const detaineeIds = results
            .map((r: any) => String(r.id || ''))
            .filter(Boolean);
          const recentNotesMap = new Map<string, any[]>();
          const recentSupportMap = new Map<string, any[]>();
          const supportCountMap = new Map<string, number>();
          const chunkSize = 80;
          const chunks: string[][] = [];
          for (let i = 0; i < detaineeIds.length; i += chunkSize) {
            chunks.push(detaineeIds.slice(i, i + chunkSize));
          }

          const chunkResults = await Promise.all(
            chunks.map(async chunk => {
              const placeholders = chunk.map(() => '?').join(', ');
              let notesQuery: string;
              let notesParams: any[];
              let supportQuery: string;
              let supportParams: any[];

              if (isPenpalScopedList) {
                notesQuery = `
                  SELECT id, detainee_id, author_user_id, author_name, note, created_at, is_hidden
                  FROM (
                    SELECT
                      cn.id,
                      cn.detainee_id,
                      cn.author_user_id,
                      cn.author_name,
                      cn.note,
                      cn.created_at,
                      cn.is_hidden AS is_hidden,
                      ROW_NUMBER() OVER (PARTITION BY cn.detainee_id ORDER BY cn.created_at DESC, cn.id DESC) AS rn
                    FROM correspondence_notes cn
                    LEFT JOIN user cu ON cu.id = cn.author_user_id
                    WHERE cn.detainee_id IN (${placeholders})
                      AND cn.is_hidden = 0
                      AND (
                        cn.author_user_id = ?
                        OR (
                          COALESCE(cu.role, '') != 'penpal'
                          AND (
                            EXISTS (
                              SELECT 1 FROM correspondence cp_act
                              WHERE cp_act.detainee_id = cn.detainee_id
                                AND cp_act.penpal_user_id = ?
                                AND COALESCE(cp_act.is_active, 1) = 1
                            )
                            OR cn.created_at <= COALESCE(
                              (SELECT MAX(cp_end.ended_at) FROM correspondence cp_end WHERE cp_end.detainee_id = cn.detainee_id AND cp_end.penpal_user_id = ?),
                              ''
                            )
                          )
                        )
                      )
                  )
                  WHERE rn <= 3
                  ORDER BY detainee_id ASC, created_at DESC, id DESC
                `;
                notesParams = [...chunk, authUser.id, authUser.id, authUser.id];
                supportQuery = `
                  SELECT id, detainee_id, product_type, product_other_detail, amount_cents, report_date, notes, submitted_by_name, total_cnt
                  FROM (
                    SELECT
                      r.id,
                      r.detainee_id,
                      r.product_type,
                      r.product_other_detail,
                      r.amount_cents,
                      r.report_date,
                      r.notes,
                      r.submitted_by_name,
                      COUNT(*) OVER (PARTITION BY r.detainee_id) AS total_cnt,
                      ROW_NUMBER() OVER (PARTITION BY r.detainee_id ORDER BY r.report_date DESC, r.id DESC) AS rn
                    FROM penpal_support_reports r
                    WHERE r.detainee_id IN (${placeholders})
                      AND r.submitted_by_user_id = ?
                  )
                  WHERE rn <= 3
                  ORDER BY detainee_id ASC, report_date DESC, id DESC
                `;
                supportParams = [...chunk, authUser.id];
              } else {
                const hiddenClause = authUser.role === 'admin' ? '' : 'AND cn.is_hidden = 0';
                notesQuery = `
                  SELECT id, detainee_id, author_user_id, author_name, author_email, note, created_at, is_hidden
                  FROM (
                    SELECT
                      cn.id,
                      cn.detainee_id,
                      cn.author_user_id,
                      cn.author_name,
                      cn.author_email,
                      cn.note,
                      cn.created_at,
                      cn.is_hidden AS is_hidden,
                      ROW_NUMBER() OVER (PARTITION BY cn.detainee_id ORDER BY cn.created_at DESC, cn.id DESC) AS rn
                    FROM correspondence_notes cn
                    WHERE cn.detainee_id IN (${placeholders})
                      ${hiddenClause}
                  )
                  WHERE rn <= 3
                  ORDER BY detainee_id ASC, created_at DESC, id DESC
                `;
                notesParams = [...chunk];
                supportQuery = `
                  SELECT id, detainee_id, product_type, product_other_detail, amount_cents, report_date, notes, submitted_by_name, submitted_by_email, total_cnt
                  FROM (
                    SELECT
                      r.id,
                      r.detainee_id,
                      r.product_type,
                      r.product_other_detail,
                      r.amount_cents,
                      r.report_date,
                      r.notes,
                      r.submitted_by_name,
                      r.submitted_by_email,
                      COUNT(*) OVER (PARTITION BY r.detainee_id) AS total_cnt,
                      ROW_NUMBER() OVER (PARTITION BY r.detainee_id ORDER BY r.report_date DESC, r.id DESC) AS rn
                    FROM penpal_support_reports r
                    WHERE r.detainee_id IN (${placeholders})
                  )
                  WHERE rn <= 3
                  ORDER BY detainee_id ASC, report_date DESC, id DESC
                `;
                supportParams = [...chunk];
              }

              const [notesRes, supportRes] = await Promise.all([
                env.DB.prepare(notesQuery).bind(...notesParams).all<any>(),
                env.DB.prepare(supportQuery).bind(...supportParams).all<any>(),
              ]);
              return { notes: notesRes.results || [], supports: supportRes.results || [] };
            })
          );

          for (const { notes, supports } of chunkResults) {
            for (const row of notes) {
              const detId = String(row.detainee_id);
              const list = recentNotesMap.get(detId) || [];
              if (isPenpalScopedList) {
                const isOwn = row.author_user_id === authUser.id;
                const rawAuthorName = typeof row.author_name === 'string' ? row.author_name.trim() : '';
                const safeAuthorName =
                  rawAuthorName && (isOwn || !rawAuthorName.includes('@'))
                    ? rawAuthorName
                    : isOwn
                      ? 'You'
                      : 'Staff';
                list.push({
                  id: Number(row.id),
                  detainee_id: detId,
                  author_name: safeAuthorName,
                  author_email: null,
                  note: row.note,
                  created_at: row.created_at,
                  is_hidden: 0,
                });
              } else {
                list.push({
                  id: Number(row.id),
                  detainee_id: detId,
                  author_name: row.author_name || row.author_email || 'Staff',
                  author_email: row.author_email || null,
                  note: row.note,
                  created_at: row.created_at,
                  is_hidden: authUser.role === 'admin' ? Number(row.is_hidden || 0) : 0,
                });
              }
              recentNotesMap.set(detId, list);
            }

            for (const row of supports) {
              const detId = String(row.detainee_id);
              const list = recentSupportMap.get(detId) || [];
              const rawSubmitterName = typeof row.submitted_by_name === 'string' ? row.submitted_by_name.trim() : '';
              list.push({
                id: Number(row.id),
                detainee_id: detId,
                product_type: row.product_type,
                product_other_detail: row.product_other_detail ?? null,
                amount_cents: Number(row.amount_cents || 0),
                report_date: row.report_date,
                notes: row.notes ?? null,
                submitted_by_name: isPenpalScopedList
                  ? (rawSubmitterName || 'You')
                  : (rawSubmitterName || row.submitted_by_email || 'Staff'),
              });
              recentSupportMap.set(detId, list);
              if (!supportCountMap.has(detId)) {
                supportCountMap.set(detId, Number(row.total_cnt || 0));
              }
            }
          }

          for (const item of results as any[]) {
            const detId = String(item.id);
            item.recent_notes = recentNotesMap.get(detId) || [];
            item.recent_support_reports = recentSupportMap.get(detId) || [];
            item.support_report_count = supportCountMap.get(detId) || 0;
          }
        }

        return new Response(JSON.stringify({ results, total }), { status: 200, headers: corsHeaders });
      }

      // 8b. Detainees: Log Correspondence Note (Coordinator+ on any detainee; Penpal on own active matches only; Viewer blocked)
      if (path.startsWith('/api/detainees/') && path.endsWith('/correspondence-notes') && method === 'POST') {
        if (authUser.role === 'viewer') {
          return new Response(JSON.stringify({ error: 'Forbidden: Viewers cannot log correspondence notes' }), { status: 403, headers: corsHeaders });
        }

        const detaineeId = path.slice('/api/detainees/'.length, -'/correspondence-notes'.length);
        if (!detaineeId || detaineeId.includes('/')) {
          return new Response(JSON.stringify({ error: 'Detainee ID required' }), { status: 400, headers: corsHeaders });
        }

        const existingDetainee = await env.DB.prepare('SELECT id, name FROM detainees WHERE id = ?').bind(detaineeId).first<{ id: string; name: string | null }>();
        if (!existingDetainee) {
          return new Response(JSON.stringify({ error: 'Detainee not found' }), { status: 404, headers: corsHeaders });
        }

        let linkedCorrId: number | null = null;
        const isStaffNoteWriter = authUser.role === 'admin' || authUser.role === 'analyst';
        const isCoordInGroupScope = authUser.role === 'penpal_coordinator' && (await coordinatorCanAccessDetainee(env.DB, authUser.id, detaineeId));
        if (isStaffNoteWriter || isCoordInGroupScope) {
          const activeCorr = await env.DB.prepare(
            'SELECT id FROM correspondence WHERE detainee_id = ? AND COALESCE(is_active, 1) = 1 ORDER BY id DESC LIMIT 1'
          ).bind(detaineeId).first<{ id: number }>();
          linkedCorrId = activeCorr?.id ?? null;
        } else if (authUser.role === 'penpal' || authUser.role === 'penpal_coordinator') {
          const activeMatch = await env.DB.prepare(
            'SELECT id FROM correspondence WHERE detainee_id = ? AND penpal_user_id = ? AND COALESCE(is_active, 1) = 1 ORDER BY id DESC LIMIT 1'
          ).bind(detaineeId, authUser.id).first<{ id: number }>();

          if (!activeMatch) {
            const anyMatch = await env.DB.prepare(
              'SELECT id FROM correspondence WHERE detainee_id = ? AND penpal_user_id = ? LIMIT 1'
            ).bind(detaineeId, authUser.id).first<{ id: number }>();
            if (!anyMatch) {
              return new Response(JSON.stringify({ error: 'Detainee not found' }), { status: 404, headers: corsHeaders });
            }
            return new Response(
              JSON.stringify({ error: 'Forbidden: Correspondence notes can only be logged on your active penpal matches.' }),
              { status: 403, headers: corsHeaders }
            );
          }
          linkedCorrId = activeMatch.id;
        } else {
          return new Response(JSON.stringify({ error: 'Forbidden: Insufficient permissions to log correspondence notes' }), { status: 403, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const rawNote = typeof body?.note === 'string' ? body.note.trim() : '';
        if (!rawNote) {
          return new Response(JSON.stringify({ error: 'Note text is required' }), { status: 400, headers: corsHeaders });
        }
        if (rawNote.length > 2000) {
          return new Response(JSON.stringify({ error: 'Note must be 2000 characters or fewer' }), { status: 400, headers: corsHeaders });
        }

        const inserted = await env.DB.prepare(
          `INSERT INTO correspondence_notes (detainee_id, correspondence_id, author_user_id, author_email, author_name, note)
           VALUES (?, ?, ?, ?, ?, ?)
           RETURNING id, detainee_id, correspondence_id, author_user_id, author_email, author_name, note, created_at`
        ).bind(
          detaineeId,
          linkedCorrId,
          authUser.id,
          authUser.email,
          authUser.name || authUser.email,
          rawNote
        ).first<any>();

        await recordAuditLog(
          env.DB,
          authUser,
          'CORRESPONDENCE_NOTE_ADDED',
          detaineeId,
          {
            noteId: inserted?.id ?? null,
            correspondenceId: linkedCorrId,
            authorRole: authUser.role,
            notePreview: rawNote.slice(0, 120)
          },
          request
        );

        return new Response(JSON.stringify({ success: true, note: inserted }), { status: 201, headers: corsHeaders });
      }

      // 8c. Detainees: Submit Penpal Data Change Report (A#, Country of Origin, EOIR Case Status)
      // - `penpal`: strictly scoped to own active penpal matches (404 non-matched, 403 former-only)
      // - `penpal_coordinator`: scoped to in-group active matches or own active matches (404 out of scope, 403 former-only)
      // - `analyst` | `admin`: allowed on any detainee
      // - `viewer`: blocked (403)
      if (path.startsWith('/api/detainees/') && path.endsWith('/change-reports') && method === 'POST') {
        if (authUser.role === 'viewer') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Viewers cannot submit data change reports' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const detaineeId = path.slice('/api/detainees/'.length, -'/change-reports'.length);
        if (!detaineeId || detaineeId.includes('/')) {
          return new Response(JSON.stringify({ error: 'Detainee ID required' }), { status: 400, headers: corsHeaders });
        }

        const existingDetainee = await env.DB.prepare(
          'SELECT id, name, ice_case_number, country FROM detainees WHERE id = ?'
        ).bind(detaineeId).first<{
          id: string;
          name: string | null;
          ice_case_number: string | null;
          country: string | null;
        }>();

        if (!existingDetainee) {
          return new Response(JSON.stringify({ error: 'Detainee not found' }), { status: 404, headers: corsHeaders });
        }

        const isCoordChangeInScope = authUser.role === 'penpal_coordinator' && (await coordinatorCanAccessDetainee(env.DB, authUser.id, detaineeId));
        if (authUser.role === 'penpal' || (authUser.role === 'penpal_coordinator' && !isCoordChangeInScope)) {
          const activeMatch = await env.DB.prepare(
            'SELECT id FROM correspondence WHERE detainee_id = ? AND penpal_user_id = ? AND COALESCE(is_active, 1) = 1 ORDER BY id DESC LIMIT 1'
          ).bind(detaineeId, authUser.id).first<{ id: number }>();

          if (!activeMatch) {
            const anyMatch = await env.DB.prepare(
              'SELECT id FROM correspondence WHERE detainee_id = ? AND penpal_user_id = ? LIMIT 1'
            ).bind(detaineeId, authUser.id).first<{ id: number }>();
            if (!anyMatch) {
              return new Response(JSON.stringify({ error: 'Detainee not found' }), { status: 404, headers: corsHeaders });
            }
            return new Response(
              JSON.stringify({ error: 'Forbidden: Data change reports can only be submitted for your active penpal matches.' }),
              { status: 403, headers: corsHeaders }
            );
          }
        } else if (!canManagePenpals(authUser.role)) {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Insufficient permissions to submit data change reports' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const ALLOWED_CHANGE_FIELDS = new Set(['ice_case_number', 'country', 'judge_ordered']);
        const fieldName = typeof body?.fieldName === 'string' ? body.fieldName.trim() : '';
        if (!ALLOWED_CHANGE_FIELDS.has(fieldName)) {
          return new Response(
            JSON.stringify({ error: 'Invalid fieldName. Must be one of: ice_case_number, country, judge_ordered' }),
            { status: 400, headers: corsHeaders }
          );
        }

        const proposedValue = typeof body?.proposedValue === 'string' ? body.proposedValue.trim() : '';
        if (!proposedValue) {
          return new Response(JSON.stringify({ error: 'Proposed value is required' }), { status: 400, headers: corsHeaders });
        }
        if (proposedValue.length > 200) {
          return new Response(JSON.stringify({ error: 'Proposed value must be 200 characters or fewer' }), { status: 400, headers: corsHeaders });
        }
        if (/^[=+@]/.test(proposedValue)) {
          return new Response(JSON.stringify({ error: 'Proposed value cannot start with =, +, or @' }), { status: 400, headers: corsHeaders });
        }

        let reporterNotes: string | null = null;
        if (body?.reporterNotes !== undefined && body?.reporterNotes !== null) {
          if (typeof body.reporterNotes !== 'string') {
            return new Response(JSON.stringify({ error: 'reporterNotes must be a string' }), { status: 400, headers: corsHeaders });
          }
          const trimmedNotes = body.reporterNotes.trim();
          if (trimmedNotes.length > 1000) {
            return new Response(JSON.stringify({ error: 'Reporter notes must be 1000 characters or fewer' }), { status: 400, headers: corsHeaders });
          }
          reporterNotes = trimmedNotes || null;
        }

        // Resolve target detention & current value snapshot
        let targetDetentionId: string | null = null;
        if (typeof body?.detentionId === 'string' && body.detentionId.trim()) {
          const ownedStay = await env.DB.prepare(
            'SELECT id FROM detentions WHERE id = ? AND detainee_id = ?'
          ).bind(body.detentionId.trim(), detaineeId).first<{ id: string }>();
          if (!ownedStay) {
            return new Response(JSON.stringify({ error: 'Detention record not found for this detainee' }), { status: 404, headers: corsHeaders });
          }
          targetDetentionId = ownedStay.id;
        } else {
          const latestStay = await env.DB.prepare(
            'SELECT id FROM detentions WHERE detainee_id = ? ORDER BY book_date_gcj DESC, created_at DESC LIMIT 1'
          ).bind(detaineeId).first<{ id: string }>();
          targetDetentionId = latestStay?.id ?? null;
        }

        let currentValue: string | null = null;
        if (fieldName === 'ice_case_number') {
          currentValue = existingDetainee.ice_case_number ?? null;
        } else if (fieldName === 'country') {
          currentValue = existingDetainee.country ?? null;
        } else if (fieldName === 'judge_ordered') {
          if (targetDetentionId) {
            const lpRow = await env.DB.prepare(
              'SELECT judge_ordered FROM legal_proceedings WHERE detention_id = ? ORDER BY id DESC LIMIT 1'
            ).bind(targetDetentionId).first<{ judge_ordered: string | null }>();
            currentValue = lpRow?.judge_ordered ?? null;
          }
        }

        // Prevent duplicate identical pending report for the same detainee + field + proposed value
        const existingPending = await env.DB.prepare(
          `SELECT id FROM penpal_change_reports
           WHERE detainee_id = ? AND field_name = ? AND status = 'pending'
             AND LOWER(TRIM(proposed_value)) = LOWER(?)
           LIMIT 1`
        ).bind(detaineeId, fieldName, proposedValue).first<{ id: number }>();

        if (existingPending) {
          return new Response(
            JSON.stringify({ error: 'An identical pending change report for this field has already been submitted.' }),
            { status: 409, headers: corsHeaders }
          );
        }

        const inserted = await env.DB.prepare(
          `INSERT INTO penpal_change_reports (
             detainee_id, detention_id, field_name, current_value, proposed_value, reporter_notes,
             status, submitted_by_user_id, submitted_by_email, submitted_by_name
           )
           VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
           RETURNING id, detainee_id, detention_id, field_name, current_value, proposed_value, reporter_notes,
                     status, submitted_by_user_id, submitted_by_email, submitted_by_name, submitted_at,
                     reviewed_by_user_id, reviewed_by_email, reviewed_by_name, reviewed_at, review_note, applied_value`
        ).bind(
          detaineeId,
          targetDetentionId,
          fieldName,
          currentValue,
          proposedValue,
          reporterNotes,
          authUser.id,
          authUser.email,
          authUser.name || authUser.email
        ).first<any>();

        await recordAuditLog(
          env.DB,
          authUser,
          'CHANGE_REPORT_SUBMITTED',
          detaineeId,
          {
            reportId: inserted?.id ?? null,
            fieldName,
            currentValue,
            proposedValue,
            submitterRole: authUser.role,
            hasReporterNotes: Boolean(reporterNotes)
          },
          request
        );

        return new Response(JSON.stringify({ success: true, report: inserted }), { status: 201, headers: corsHeaders });
      }

      // 8d. Change Reports: List Queue (Analyst/Admin see all; Penpal/Coordinator see own submissions only; Viewer blocked)
      if (path === '/api/change-reports' && method === 'GET') {
        if (authUser.role === 'viewer') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Viewers cannot access data change reports' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const isReviewer = authUser.role === 'admin' || authUser.role === 'analyst';
        const mineOnly = !isReviewer || url.searchParams.get('mineOnly') === 'true' || url.searchParams.get('mineOnly') === '1';
        const statusParam = (url.searchParams.get('status') || (mineOnly ? 'all' : 'pending')).toLowerCase().trim();
        const fieldParam = (url.searchParams.get('field') || 'all').trim();
        const detaineeIdParam = url.searchParams.get('detaineeId')?.trim() || '';
        const searchParam = url.searchParams.get('search')?.toLowerCase().trim() || '';
        const limit = parseBoundedInt(url.searchParams.get('limit'), 50, 1, 200);
        const offset = parseBoundedInt(url.searchParams.get('offset'), 0, 0, 1000000);

        const scopeWhere: string[] = [];
        const scopeParams: any[] = [];
        if (mineOnly) {
          scopeWhere.push('r.submitted_by_user_id = ?');
          scopeParams.push(authUser.id);
        }

        const countsWhereSql = scopeWhere.length > 0 ? `WHERE ${scopeWhere.join(' AND ')}` : '';
        const countsRow = await env.DB.prepare(`
          SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN r.status = 'pending' THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN r.status = 'approved' THEN 1 ELSE 0 END) AS approved,
            SUM(CASE WHEN r.status = 'rejected' THEN 1 ELSE 0 END) AS rejected
          FROM penpal_change_reports r
          ${countsWhereSql}
        `).bind(...scopeParams).first<any>();

        const whereParts: string[] = [...scopeWhere];
        const whereParams: any[] = [...scopeParams];

        if (statusParam === 'pending' || statusParam === 'approved' || statusParam === 'rejected') {
          whereParts.push('r.status = ?');
          whereParams.push(statusParam);
        }
        if (fieldParam === 'ice_case_number' || fieldParam === 'country' || fieldParam === 'judge_ordered') {
          whereParts.push('r.field_name = ?');
          whereParams.push(fieldParam);
        }
        if (detaineeIdParam) {
          whereParts.push('r.detainee_id = ?');
          whereParams.push(detaineeIdParam);
        }
        if (searchParam) {
          const like = `%${searchParam}%`;
          whereParts.push(`(
            LOWER(COALESCE(d.name, '')) LIKE ?
            OR EXISTS (SELECT 1 FROM detentions dt_s WHERE dt_s.detainee_id = r.detainee_id AND LOWER(COALESCE(dt_s.jacket_number, '')) LIKE ?)
            OR LOWER(COALESCE(r.proposed_value, '')) LIKE ?
            OR LOWER(COALESCE(r.current_value, '')) LIKE ?
            OR LOWER(COALESCE(r.reporter_notes, '')) LIKE ?
            OR LOWER(COALESCE(r.submitted_by_name, '')) LIKE ?
            OR LOWER(COALESCE(r.submitted_by_email, '')) LIKE ?
          )`);
          whereParams.push(like, like, like, like, like, like, like);
        }

        const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
        const totalRow = await env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM penpal_change_reports r
          LEFT JOIN detainees d ON d.id = r.detainee_id
          ${whereSql}
        `).bind(...whereParams).first<{ total: number }>();

        const rowsRes = await env.DB.prepare(`
          SELECT
            r.id, r.detainee_id, r.detention_id, r.field_name, r.current_value, r.proposed_value,
            r.reporter_notes, r.status,
            r.submitted_by_user_id, r.submitted_by_email, r.submitted_by_name, r.submitted_at,
            r.reviewed_by_user_id, r.reviewed_by_email, r.reviewed_by_name, r.reviewed_at,
            r.review_note, r.applied_value,
            d.name AS detainee_name,
            (
              SELECT dt_j.jacket_number
              FROM detentions dt_j
              WHERE dt_j.detainee_id = r.detainee_id
                AND dt_j.jacket_number IS NOT NULL
                AND TRIM(dt_j.jacket_number) != ''
              ORDER BY CASE WHEN dt_j.id = r.detention_id THEN 0 ELSE 1 END ASC, dt_j.book_date_gcj DESC, dt_j.created_at DESC
              LIMIT 1
            ) AS jacket_number,
            d.country AS detainee_country,
            d.ice_case_number AS detainee_ice_case_number,
            CASE
              WHEN r.field_name = 'ice_case_number' THEN d.ice_case_number
              WHEN r.field_name = 'country' THEN d.country
              WHEN r.field_name = 'judge_ordered' THEN (
                SELECT lp.judge_ordered
                FROM legal_proceedings lp
                WHERE lp.detention_id = COALESCE(
                  r.detention_id,
                  (SELECT dt.id FROM detentions dt WHERE dt.detainee_id = r.detainee_id ORDER BY dt.book_date_gcj DESC, dt.created_at DESC LIMIT 1)
                )
                ORDER BY lp.id DESC
                LIMIT 1
              )
              ELSE NULL
            END AS live_current_value
          FROM penpal_change_reports r
          LEFT JOIN detainees d ON d.id = r.detainee_id
          ${whereSql}
          ORDER BY
            CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END ASC,
            r.submitted_at DESC,
            r.id DESC
          LIMIT ? OFFSET ?
        `).bind(...whereParams, limit, offset).all<any>();

        const rawReports = rowsRes.results || [];
        const reports = isReviewer
          ? rawReports
          : rawReports.map((r: any) => {
              const rawRevName = typeof r.reviewed_by_name === 'string' ? r.reviewed_by_name.trim() : '';
              return {
                ...r,
                reviewed_by_user_id: null,
                reviewed_by_email: null,
                reviewed_by_name:
                  rawRevName && !rawRevName.includes('@')
                    ? rawRevName
                    : r.reviewed_at
                      ? 'Reviewer'
                      : null,
                review_note: null,
              };
            });

        return new Response(
          JSON.stringify({
            reports,
            total: Number(totalRow?.total || 0),
            counts: {
              pending: Number(countsRow?.pending || 0),
              approved: Number(countsRow?.approved || 0),
              rejected: Number(countsRow?.rejected || 0),
              total: Number(countsRow?.total || 0),
            },
            limit,
            offset,
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      // 8e. Change Reports: Analyst/Admin Review (Approve & Apply OR Reject)
      if (path.startsWith('/api/change-reports/') && path.endsWith('/review') && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Reviewing and applying data change reports requires analyst or admin permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const rawId = decodeURIComponent(path.slice('/api/change-reports/'.length, -'/review'.length)).trim();
        if (!/^\d+$/.test(rawId)) {
          return new Response(JSON.stringify({ error: 'Valid numeric change report ID is required' }), { status: 400, headers: corsHeaders });
        }
        const reportId = Number(rawId);
        if (!Number.isSafeInteger(reportId) || reportId <= 0) {
          return new Response(JSON.stringify({ error: 'Valid numeric change report ID is required' }), { status: 400, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const decision = typeof body?.decision === 'string' ? body.decision.trim().toLowerCase() : '';
        if (decision !== 'approve' && decision !== 'reject') {
          return new Response(JSON.stringify({ error: 'Decision must be "approve" or "reject"' }), { status: 400, headers: corsHeaders });
        }

        let reviewNote: string | null = null;
        if (body?.reviewNote !== undefined && body?.reviewNote !== null) {
          if (typeof body.reviewNote !== 'string') {
            return new Response(JSON.stringify({ error: 'reviewNote must be a string' }), { status: 400, headers: corsHeaders });
          }
          const trimmed = body.reviewNote.trim();
          if (trimmed.length > 1000) {
            return new Response(JSON.stringify({ error: 'Review note must be 1000 characters or fewer' }), { status: 400, headers: corsHeaders });
          }
          reviewNote = trimmed || null;
        }

        const report = await env.DB.prepare(
          `SELECT id, detainee_id, detention_id, field_name, current_value, proposed_value, reporter_notes,
                  status, submitted_by_user_id, submitted_by_email, submitted_by_name
           FROM penpal_change_reports
           WHERE id = ?`
        ).bind(reportId).first<any>();

        if (!report) {
          return new Response(JSON.stringify({ error: 'Change report not found' }), { status: 404, headers: corsHeaders });
        }
        if (report.status !== 'pending') {
          return new Response(
            JSON.stringify({ error: `Change report has already been ${report.status}` }),
            { status: 409, headers: corsHeaders }
          );
        }

        if (decision === 'reject') {
          const rejectRes = await env.DB.prepare(
            `UPDATE penpal_change_reports
             SET status = 'rejected',
                 reviewed_by_user_id = ?,
                 reviewed_by_email = ?,
                 reviewed_by_name = ?,
                 reviewed_at = CURRENT_TIMESTAMP,
                 review_note = ?
             WHERE id = ? AND status = 'pending'`
          ).bind(
            authUser.id,
            authUser.email,
            authUser.name || authUser.email,
            reviewNote,
            reportId
          ).run();

          if (!rejectRes.meta?.changes) {
            return new Response(JSON.stringify({ error: 'Change report was already reviewed' }), { status: 409, headers: corsHeaders });
          }

          await recordAuditLog(
            env.DB,
            authUser,
            'CHANGE_REPORT_REJECTED',
            report.detainee_id,
            {
              reportId,
              fieldName: report.field_name,
              proposedValue: report.proposed_value,
              reviewNote,
              submittedByEmail: report.submitted_by_email || null
            },
            request
          );

          const updated = await env.DB.prepare('SELECT * FROM penpal_change_reports WHERE id = ?').bind(reportId).first<any>();
          return new Response(JSON.stringify({ success: true, report: updated }), { status: 200, headers: corsHeaders });
        }

        // Decision === 'approve' -> Validate, normalize, and apply atomically
        const overrideVal = typeof body?.appliedValue === 'string' ? body.appliedValue.trim() : '';
        const rawValueToApply = overrideVal || String(report.proposed_value || '').trim();
        if (!rawValueToApply || rawValueToApply.length > 200 || /^[=+@]/.test(rawValueToApply)) {
          return new Response(JSON.stringify({ error: 'Valid non-empty value to apply is required (max 200 chars, cannot start with =, +, or @)' }), { status: 400, headers: corsHeaders });
        }

        const detaineeRow = await env.DB.prepare(
          'SELECT id, ice_case_number, country FROM detainees WHERE id = ?'
        ).bind(report.detainee_id).first<{ id: string; ice_case_number: string | null; country: string | null }>();

        if (!detaineeRow) {
          return new Response(JSON.stringify({ error: 'Associated detainee record no longer exists' }), { status: 404, headers: corsHeaders });
        }

        let normalizedApplied: string | null = null;
        let previousValue: string | null = null;
        const batchStmts: D1PreparedStatement[] = [];
        let underlyingAuditAction = 'DETAINEE_UPDATED';

        if (report.field_name === 'ice_case_number') {
          normalizedApplied = normalizeIceCaseNumber(rawValueToApply) ?? null;
          if (!normalizedApplied) {
            return new Response(
              JSON.stringify({ error: 'Value could not be normalized as a valid A# / ICE Case Number' }),
              { status: 400, headers: corsHeaders }
            );
          }
          previousValue = detaineeRow.ice_case_number ?? null;
          batchStmts.push(
            env.DB.prepare(
              `UPDATE detainees
               SET ice_case_number = ?, updated_at = CURRENT_TIMESTAMP
               WHERE id = ? AND EXISTS (SELECT 1 FROM penpal_change_reports WHERE id = ? AND status = 'pending')`
            ).bind(normalizedApplied, report.detainee_id, reportId)
          );
        } else if (report.field_name === 'country') {
          normalizedApplied = normalizeCountry(rawValueToApply) ?? null;
          if (!normalizedApplied) {
            return new Response(
              JSON.stringify({ error: 'Value could not be normalized as a valid Country of Origin' }),
              { status: 400, headers: corsHeaders }
            );
          }
          previousValue = detaineeRow.country ?? null;
          batchStmts.push(
            env.DB.prepare(
              `UPDATE detainees
               SET country = ?, updated_at = CURRENT_TIMESTAMP
               WHERE id = ? AND EXISTS (SELECT 1 FROM penpal_change_reports WHERE id = ? AND status = 'pending')`
            ).bind(normalizedApplied, report.detainee_id, reportId)
          );
        } else if (report.field_name === 'judge_ordered') {
          normalizedApplied = normalizeJudgeOrdered(rawValueToApply) ?? null;
          if (!normalizedApplied) {
            return new Response(
              JSON.stringify({ error: 'Value could not be normalized as a valid EOIR Case Status' }),
              { status: 400, headers: corsHeaders }
            );
          }
          underlyingAuditAction = 'LEGAL_PROCEEDING_MODIFIED';

          let targetDetentionId: string | null = null;
          if (report.detention_id) {
            const owned = await env.DB.prepare(
              'SELECT id FROM detentions WHERE id = ? AND detainee_id = ?'
            ).bind(report.detention_id, report.detainee_id).first<{ id: string }>();
            targetDetentionId = owned?.id ?? null;
          }
          if (!targetDetentionId) {
            const latestStay = await env.DB.prepare(
              'SELECT id FROM detentions WHERE detainee_id = ? ORDER BY book_date_gcj DESC, created_at DESC LIMIT 1'
            ).bind(report.detainee_id).first<{ id: string }>();
            targetDetentionId = latestStay?.id ?? null;
          }
          if (!targetDetentionId) {
            return new Response(
              JSON.stringify({ error: 'Cannot apply EOIR Case Status because this detainee has no detention stay record' }),
              { status: 400, headers: corsHeaders }
            );
          }

          const existingLp = await env.DB.prepare(
            'SELECT id, judge_ordered FROM legal_proceedings WHERE detention_id = ? ORDER BY id DESC LIMIT 1'
          ).bind(targetDetentionId).first<{ id: number; judge_ordered: string | null }>();
          previousValue = existingLp?.judge_ordered ?? null;

          if (existingLp?.id) {
            batchStmts.push(
              env.DB.prepare(
                `UPDATE legal_proceedings
                 SET judge_ordered = ?
                 WHERE id = ? AND EXISTS (SELECT 1 FROM penpal_change_reports WHERE id = ? AND status = 'pending')`
              ).bind(normalizedApplied, existingLp.id, reportId)
            );
          } else {
            batchStmts.push(
              env.DB.prepare(
                `INSERT INTO legal_proceedings (detention_id, judge_ordered)
                 SELECT ?, ?
                 WHERE EXISTS (SELECT 1 FROM penpal_change_reports WHERE id = ? AND status = 'pending')`
              ).bind(targetDetentionId, normalizedApplied, reportId)
            );
          }
        } else {
          return new Response(JSON.stringify({ error: 'Unsupported report field_name' }), { status: 400, headers: corsHeaders });
        }

        batchStmts.push(
          env.DB.prepare(
            `UPDATE penpal_change_reports
             SET status = 'approved',
                 reviewed_by_user_id = ?,
                 reviewed_by_email = ?,
                 reviewed_by_name = ?,
                 reviewed_at = CURRENT_TIMESTAMP,
                 review_note = ?,
                 applied_value = ?
             WHERE id = ? AND status = 'pending'`
          ).bind(
            authUser.id,
            authUser.email,
            authUser.name || authUser.email,
            reviewNote,
            normalizedApplied,
            reportId
          )
        );

        const batchResults = await env.DB.batch(batchStmts);
        const statusUpdateResult = batchResults[batchResults.length - 1];
        if (!statusUpdateResult?.meta?.changes) {
          return new Response(JSON.stringify({ error: 'Change report was already reviewed' }), { status: 409, headers: corsHeaders });
        }

        await recordAuditLog(
          env.DB,
          authUser,
          'CHANGE_REPORT_APPROVED',
          report.detainee_id,
          {
            reportId,
            fieldName: report.field_name,
            before: previousValue,
            proposedValue: report.proposed_value,
            appliedValue: normalizedApplied,
            reviewNote,
            submittedByEmail: report.submitted_by_email || null
          },
          request
        );

        if (String(previousValue ?? '') !== String(normalizedApplied ?? '')) {
          await recordAuditLog(
            env.DB,
            authUser,
            underlyingAuditAction,
            report.detainee_id,
            {
              source: 'penpal_change_report',
              reportId,
              changedFields: [report.field_name],
              diffs: [{ field: report.field_name, before: previousValue, after: normalizedApplied }]
            },
            request
          );
        }

        const updated = await env.DB.prepare('SELECT * FROM penpal_change_reports WHERE id = ?').bind(reportId).first<any>();
        return new Response(
          JSON.stringify({
            success: true,
            report: updated,
            appliedValue: normalizedApplied,
            previousValue
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      // 8f. Detainees: Submit Penpal Support / Commissary Report (Commissary, IC Solutions, Goldpass, Other)
      // - `penpal`: strictly scoped to own matched detainees (404 non-matched, 403 former-only)
      // - `penpal_coordinator`: scoped to in-group active matches or own active matches (404 out of scope, 403 former-only)
      // - `analyst` | `admin`: allowed on any existing detainee
      // - `viewer`: blocked (403)
      if (path.startsWith('/api/detainees/') && path.endsWith('/support-reports') && method === 'POST') {
        if (authUser.role === 'viewer') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Viewers cannot submit commissary/support reports' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const detaineeId = path.slice('/api/detainees/'.length, -'/support-reports'.length);
        if (!detaineeId || detaineeId.includes('/')) {
          return new Response(JSON.stringify({ error: 'Detainee ID required' }), { status: 400, headers: corsHeaders });
        }

        const existingDetainee = await env.DB.prepare('SELECT id, name FROM detainees WHERE id = ?')
          .bind(detaineeId)
          .first<{ id: string; name: string | null }>();
        if (!existingDetainee) {
          return new Response(JSON.stringify({ error: 'Detainee not found' }), { status: 404, headers: corsHeaders });
        }

        const isCoordSupportInScope = authUser.role === 'penpal_coordinator' && (await coordinatorCanAccessDetainee(env.DB, authUser.id, detaineeId));
        if (authUser.role === 'penpal' || (authUser.role === 'penpal_coordinator' && !isCoordSupportInScope)) {
          const activeMatch = await env.DB.prepare(
            'SELECT id FROM correspondence WHERE detainee_id = ? AND penpal_user_id = ? AND COALESCE(is_active, 1) = 1 ORDER BY id DESC LIMIT 1'
          ).bind(detaineeId, authUser.id).first<{ id: number }>();

          if (!activeMatch) {
            const anyMatch = await env.DB.prepare(
              'SELECT id FROM correspondence WHERE detainee_id = ? AND penpal_user_id = ? LIMIT 1'
            ).bind(detaineeId, authUser.id).first<{ id: number }>();
            if (!anyMatch) {
              return new Response(JSON.stringify({ error: 'Detainee not found' }), { status: 404, headers: corsHeaders });
            }
            return new Response(
              JSON.stringify({ error: 'Forbidden: Support reports can only be submitted for your current penpal matches.' }),
              { status: 403, headers: corsHeaders }
            );
          }
        } else if (!canManagePenpals(authUser.role)) {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Insufficient permissions to submit support reports' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const ALLOWED_PRODUCT_TYPES = new Set(['Commissary', 'IC Solutions', 'Goldpass', 'Other']);
        const productType = typeof body?.productType === 'string' ? body.productType.trim() : '';
        if (!ALLOWED_PRODUCT_TYPES.has(productType)) {
          return new Response(
            JSON.stringify({ error: 'Invalid productType. Must be one of: Commissary, IC Solutions, Goldpass, Other' }),
            { status: 400, headers: corsHeaders }
          );
        }

        let productOtherDetail: string | null = null;
        if (productType === 'Other' && body?.productOtherDetail !== undefined && body?.productOtherDetail !== null) {
          if (typeof body.productOtherDetail !== 'string') {
            return new Response(JSON.stringify({ error: 'productOtherDetail must be a string' }), { status: 400, headers: corsHeaders });
          }
          const trimmedOther = body.productOtherDetail.trim();
          if (trimmedOther.length > 120) {
            return new Response(JSON.stringify({ error: 'Other product description must be 120 characters or fewer' }), { status: 400, headers: corsHeaders });
          }
          if (/^[=+@]/.test(trimmedOther)) {
            return new Response(JSON.stringify({ error: 'Other product description cannot start with =, +, or @' }), { status: 400, headers: corsHeaders });
          }
          productOtherDetail = trimmedOther || null;
        }

        // Parse & validate dollar amount -> integer cents ($0.01 .. $100,000.00)
        const rawAmountStr =
          typeof body?.amount === 'number'
            ? String(body.amount)
            : typeof body?.amount === 'string'
              ? body.amount.trim().replace(/^\$\s*/, '').replace(/,/g, '')
              : '';
        if (!rawAmountStr || !/^\d+(\.\d{1,2})?$/.test(rawAmountStr)) {
          return new Response(
            JSON.stringify({ error: 'Valid dollar amount is required (e.g., 25 or 25.50)' }),
            { status: 400, headers: corsHeaders }
          );
        }
        const amountCents = Math.round(Number(rawAmountStr) * 100);
        if (!Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > 10000000) {
          return new Response(
            JSON.stringify({ error: 'Amount must be between $0.01 and $100,000.00' }),
            { status: 400, headers: corsHeaders }
          );
        }

        // Parse & validate calendar YYYY-MM-DD reportDate (supports past dates; blocks invalid/far-future dates)
        const rawDate = typeof body?.reportDate === 'string' ? body.reportDate.trim() : '';
        const dateMatch = rawDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!dateMatch) {
          return new Response(JSON.stringify({ error: 'Valid date in YYYY-MM-DD format is required' }), { status: 400, headers: corsHeaders });
        }
        const y = Number(dateMatch[1]);
        const m = Number(dateMatch[2]);
        const dNum = Number(dateMatch[3]);
        const checkDt = new Date(Date.UTC(y, m - 1, dNum));
        if (
          checkDt.getUTCFullYear() !== y ||
          checkDt.getUTCMonth() !== m - 1 ||
          checkDt.getUTCDate() !== dNum
        ) {
          return new Response(JSON.stringify({ error: 'Invalid calendar date' }), { status: 400, headers: corsHeaders });
        }
        const maxAllowedDate = new Date(Date.now() + 86400_000).toISOString().split('T')[0];
        if (rawDate < '2000-01-01' || rawDate > maxAllowedDate) {
          return new Response(
            JSON.stringify({ error: 'Report date cannot be in the future or earlier than 2000-01-01' }),
            { status: 400, headers: corsHeaders }
          );
        }

        let notes: string | null = null;
        if (body?.notes !== undefined && body?.notes !== null) {
          if (typeof body.notes !== 'string') {
            return new Response(JSON.stringify({ error: 'notes must be a string' }), { status: 400, headers: corsHeaders });
          }
          const trimmedNotes = body.notes.trim();
          if (trimmedNotes.length > 500) {
            return new Response(JSON.stringify({ error: 'Notes must be 500 characters or fewer' }), { status: 400, headers: corsHeaders });
          }
          notes = trimmedNotes || null;
        }

        const inserted = await env.DB.prepare(
          `INSERT INTO penpal_support_reports (
             detainee_id, product_type, product_other_detail, amount_cents, report_date, notes,
             submitted_by_user_id, submitted_by_email, submitted_by_name
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           RETURNING id, detainee_id, product_type, product_other_detail, amount_cents, report_date, notes,
                     submitted_by_user_id, submitted_by_email, submitted_by_name, created_at`
        ).bind(
          detaineeId,
          productType,
          productOtherDetail,
          amountCents,
          rawDate,
          notes,
          authUser.id,
          authUser.email,
          authUser.name || authUser.email
        ).first<any>();

        await recordAuditLog(
          env.DB,
          authUser,
          'SUPPORT_REPORT_SUBMITTED',
          detaineeId,
          {
            reportId: inserted?.id ?? null,
            productType,
            productOtherDetail,
            amountCents,
            reportDate: rawDate,
            submitterRole: authUser.role
          },
          request
        );

        return new Response(
          JSON.stringify({
            success: true,
            report: inserted
              ? {
                  ...inserted,
                  detainee_name: existingDetainee.name,
                  amount: Number((Number(inserted.amount_cents || 0) / 100).toFixed(2)),
                }
              : null
          }),
          { status: 201, headers: corsHeaders }
        );
      }

      // 8g. Support Reports: List (Analyst/Admin see all; Coordinator scoped to own group(s); Penpal sees own submissions only; Viewer blocked)
      if (path === '/api/support-reports' && method === 'GET') {
        if (authUser.role === 'viewer') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Viewers cannot access commissary/support reports' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const canViewAll = canManagePenpals(authUser.role);
        const mineOnly = !canViewAll || url.searchParams.get('mineOnly') === 'true' || url.searchParams.get('mineOnly') === '1';
        const productTypeParam = (url.searchParams.get('productType') || 'all').trim();
        const detaineeIdParam = url.searchParams.get('detaineeId')?.trim() || '';
        const rawSupGroupId = url.searchParams.get('groupId')?.trim() || '';
        const supportGroupIdFilter = /^\d+$/.test(rawSupGroupId) && Number(rawSupGroupId) > 0 ? Number(rawSupGroupId) : null;
        const dateFromParam = url.searchParams.get('dateFrom')?.trim() || '';
        const dateToParam = url.searchParams.get('dateTo')?.trim() || '';
        const searchParam = url.searchParams.get('search')?.toLowerCase().trim() || '';
        const limit = parseBoundedInt(url.searchParams.get('limit'), 50, 1, 200);
        const offset = parseBoundedInt(url.searchParams.get('offset'), 0, 0, 1000000);

        const whereParts: string[] = [];
        const whereParams: any[] = [];

        if (mineOnly) {
          whereParts.push('r.submitted_by_user_id = ?');
          whereParams.push(authUser.id);
        } else if (authUser.role === 'penpal_coordinator') {
          // Coordinators see their own submitted reports (including on personal out-of-group matches)
          // plus reports on in-group detainees submitted by members of their group(s), analysts/admins, or deleted users
          // (preventing cross-group volunteer report/email leakage if a detainee transferred between groups).
          whereParts.push(`(
            r.submitted_by_user_id = ?
            OR (
              ${coordinatorDetaineeScopeSql('r.detainee_id')}
              AND (
                r.submitted_by_user_id IS NULL
                OR r.submitted_by_user_id IN ${COORD_GROUP_MEMBERS_SQL}
                OR EXISTS (SELECT 1 FROM user u_sr WHERE u_sr.id = r.submitted_by_user_id AND u_sr.role IN ('admin', 'analyst'))
              )
            )
          )`);
          whereParams.push(authUser.id, authUser.id, authUser.id);
        }
        if (supportGroupIdFilter !== null && !mineOnly && canViewAll) {
          if (authUser.role === 'penpal_coordinator') {
            whereParts.push(`r.detainee_id IN (SELECT cp_g.detainee_id FROM correspondence cp_g INNER JOIN penpal_group_members gm_f ON gm_f.user_id = cp_g.penpal_user_id INNER JOIN penpal_group_members gm_self ON gm_self.group_id = gm_f.group_id AND gm_self.user_id = ? WHERE cp_g.detainee_id IS NOT NULL AND COALESCE(cp_g.is_active, 1) = 1 AND gm_f.group_id = ?)`);
            whereParams.push(authUser.id, supportGroupIdFilter);
          } else {
            whereParts.push(`r.detainee_id IN (SELECT cp_g.detainee_id FROM correspondence cp_g INNER JOIN penpal_group_members gm_f ON gm_f.user_id = cp_g.penpal_user_id WHERE cp_g.detainee_id IS NOT NULL AND COALESCE(cp_g.is_active, 1) = 1 AND gm_f.group_id = ?)`);
            whereParams.push(supportGroupIdFilter);
          }
        }
        if (['Commissary', 'IC Solutions', 'Goldpass', 'Other'].includes(productTypeParam)) {
          whereParts.push('r.product_type = ?');
          whereParams.push(productTypeParam);
        }
        if (detaineeIdParam) {
          whereParts.push('r.detainee_id = ?');
          whereParams.push(detaineeIdParam);
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateFromParam)) {
          whereParts.push('r.report_date >= ?');
          whereParams.push(dateFromParam);
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateToParam)) {
          whereParts.push('r.report_date <= ?');
          whereParams.push(dateToParam);
        }
        if (searchParam) {
          const like = `%${searchParam}%`;
          whereParts.push(`(
            LOWER(COALESCE(d.name, '')) LIKE ?
            OR EXISTS (SELECT 1 FROM detentions dt_s WHERE dt_s.detainee_id = r.detainee_id AND LOWER(COALESCE(dt_s.jacket_number, '')) LIKE ?)
            OR LOWER(COALESCE(r.product_type, '')) LIKE ?
            OR LOWER(COALESCE(r.product_other_detail, '')) LIKE ?
            OR LOWER(COALESCE(r.notes, '')) LIKE ?
            OR LOWER(COALESCE(r.submitted_by_name, '')) LIKE ?
            OR LOWER(COALESCE(r.submitted_by_email, '')) LIKE ?
          )`);
          whereParams.push(like, like, like, like, like, like, like);
        }

        const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

        const summaryRow = await env.DB.prepare(`
          SELECT
            COUNT(*) AS total_count,
            COALESCE(SUM(r.amount_cents), 0) AS total_cents,
            COALESCE(SUM(CASE WHEN r.product_type = 'Commissary' THEN r.amount_cents ELSE 0 END), 0) AS commissary_cents,
            COALESCE(SUM(CASE WHEN r.product_type = 'IC Solutions' THEN r.amount_cents ELSE 0 END), 0) AS ic_solutions_cents,
            COALESCE(SUM(CASE WHEN r.product_type = 'Goldpass' THEN r.amount_cents ELSE 0 END), 0) AS goldpass_cents,
            COALESCE(SUM(CASE WHEN r.product_type = 'Other' THEN r.amount_cents ELSE 0 END), 0) AS other_cents
          FROM penpal_support_reports r
          LEFT JOIN detainees d ON d.id = r.detainee_id
          ${whereSql}
        `).bind(...whereParams).first<any>();

        const rowsRes = await env.DB.prepare(`
          SELECT
            r.id, r.detainee_id, r.product_type, r.product_other_detail, r.amount_cents,
            r.report_date, r.notes,
            r.submitted_by_user_id, r.submitted_by_email, r.submitted_by_name, r.created_at,
            d.name AS detainee_name,
            (
              SELECT dt_j.jacket_number
              FROM detentions dt_j
              WHERE dt_j.detainee_id = r.detainee_id
                AND dt_j.jacket_number IS NOT NULL
                AND TRIM(dt_j.jacket_number) != ''
              ORDER BY dt_j.book_date_gcj DESC, dt_j.created_at DESC
              LIMIT 1
            ) AS jacket_number,
            d.country AS detainee_country
          FROM penpal_support_reports r
          LEFT JOIN detainees d ON d.id = r.detainee_id
          ${whereSql}
          ORDER BY r.report_date DESC, r.created_at DESC, r.id DESC
          LIMIT ? OFFSET ?
        `).bind(...whereParams, limit, offset).all<any>();

        const reports = (rowsRes.results || []).map((r: any) => ({
          ...r,
          amount: Number((Number(r.amount_cents || 0) / 100).toFixed(2)),
        }));

        return new Response(
          JSON.stringify({
            reports,
            total: Number(summaryRow?.total_count || 0),
            summary: {
              totalCount: Number(summaryRow?.total_count || 0),
              totalCents: Number(summaryRow?.total_cents || 0),
              byProductType: {
                Commissary: Number(summaryRow?.commissary_cents || 0),
                'IC Solutions': Number(summaryRow?.ic_solutions_cents || 0),
                Goldpass: Number(summaryRow?.goldpass_cents || 0),
                Other: Number(summaryRow?.other_cents || 0),
              },
            },
            limit,
            offset,
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      // 8h. Support Reports: Delete Entry (Admin only; audited)
      if (path.startsWith('/api/support-reports/') && method === 'DELETE') {
        if (authUser.role !== 'admin') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Only administrators can delete support reports' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const rawId = decodeURIComponent(path.slice('/api/support-reports/'.length)).trim();
        if (!/^\d+$/.test(rawId)) {
          return new Response(JSON.stringify({ error: 'Valid numeric support report ID is required' }), { status: 400, headers: corsHeaders });
        }
        const reportId = Number(rawId);
        if (!Number.isSafeInteger(reportId) || reportId <= 0) {
          return new Response(JSON.stringify({ error: 'Valid numeric support report ID is required' }), { status: 400, headers: corsHeaders });
        }

        const existing = await env.DB.prepare(
          'SELECT id, detainee_id, product_type, amount_cents, report_date, submitted_by_email FROM penpal_support_reports WHERE id = ?'
        ).bind(reportId).first<any>();
        if (!existing) {
          return new Response(JSON.stringify({ error: 'Support report not found' }), { status: 404, headers: corsHeaders });
        }

        await env.DB.prepare('DELETE FROM penpal_support_reports WHERE id = ?').bind(reportId).run();

        await recordAuditLog(
          env.DB,
          authUser,
          'SUPPORT_REPORT_DELETED',
          existing.detainee_id,
          {
            reportId,
            productType: existing.product_type,
            amountCents: existing.amount_cents,
            reportDate: existing.report_date,
            submittedByEmail: existing.submitted_by_email || null
          },
          request
        );

        return new Response(JSON.stringify({ success: true, deletedId: reportId }), { status: 200, headers: corsHeaders });
      }

      // 9. Detainees: Master-Detail by ID (All roles; `penpal` strictly scoped to active/former matches)
      if (path.startsWith('/api/detainees/') && method === 'GET') {
        const detaineeId = path.split('/api/detainees/')[1];
        if (!detaineeId || detaineeId.includes('/')) {
          return new Response(JSON.stringify({ error: 'Detainee ID required' }), { status: 400, headers: corsHeaders });
        }

        const matchRow = await env.DB.prepare(
          `SELECT
             MAX(CASE WHEN COALESCE(is_active, 1) = 1 THEN 1 ELSE 0 END) as has_active,
             COUNT(*) as match_count,
             MAX(CASE WHEN COALESCE(is_active, 1) = 0 THEN ended_at ELSE NULL END) as latest_ended_at
           FROM correspondence
           WHERE detainee_id = ? AND penpal_user_id = ?`
        ).bind(detaineeId, authUser.id).first<{ has_active: number | null; match_count: number; latest_ended_at: string | null }>();

        const hasPersonalMatch = Number(matchRow?.match_count || 0) > 0;
        const hasActivePenpalMatch = Number(matchRow?.has_active || 0) === 1;
        const latestFormerEndedAt = !hasActivePenpalMatch ? (matchRow?.latest_ended_at || null) : null;

        let inCoordinatorScope = false;
        if (authUser.role === 'penpal_coordinator') {
          inCoordinatorScope = await coordinatorCanAccessDetainee(env.DB, authUser.id, detaineeId);
          if (!inCoordinatorScope && !hasPersonalMatch) {
            return new Response(JSON.stringify({ error: 'Detainee not found' }), { status: 404, headers: corsHeaders });
          }
        } else if (authUser.role === 'penpal' && !hasPersonalMatch) {
          return new Response(JSON.stringify({ error: 'Detainee not found' }), { status: 404, headers: corsHeaders });
        }

        // Coordinators viewing their own personal match outside group oversight (e.g. a former match in My Penpals)
        // receive the same penpal-level redaction & temporal isolation.
        const isPenpalScopedDetail = authUser.role === 'penpal' || (authUser.role === 'penpal_coordinator' && !inCoordinatorScope);
        const isFormerPenpalOnly = isPenpalScopedDetail && !hasActivePenpalMatch;

        const detainee = await env.DB.prepare(
          'SELECT * FROM detainees WHERE id = ?'
        ).bind(detaineeId).first();

        if (!detainee) {
          return new Response(JSON.stringify({ error: 'Detainee not found' }), { status: 404, headers: corsHeaders });
        }

        const detentionsQuery = isFormerPenpalOnly && latestFormerEndedAt
          ? env.DB.prepare(`
              SELECT dt.id, dt.detainee_id, dt.category, dt.jacket_number, dt.book_date_gcj, dt.departure_date, dt.cell,
                     dt.days_prior_facility,
                     f_from.name AS came_from,
                     dt.came_from_note,
                     f_to.name AS sent_to,
                     dt.exit_outcome,
                     dt.sent_to_note,
                     a.name AS delivering_agency,
                     dt.created_at
              FROM detentions dt
              LEFT JOIN facilities f_from ON f_from.id = dt.came_from
              LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
              LEFT JOIN agencies a ON a.id = dt.delivering_agency
              WHERE dt.detainee_id = ?
                AND (
                  CASE
                    WHEN dt.book_date_gcj GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
                    THEN substr(dt.book_date_gcj, 1, 10) <= substr(?, 1, 10)
                    ELSE dt.created_at <= ?
                  END
                )
              ORDER BY dt.book_date_gcj DESC
            `).bind(detaineeId, latestFormerEndedAt, latestFormerEndedAt)
          : env.DB.prepare(`
              SELECT dt.id, dt.detainee_id, dt.category, dt.jacket_number, dt.book_date_gcj, dt.departure_date, dt.cell,
                     dt.days_prior_facility,
                     f_from.name AS came_from,
                     dt.came_from_note,
                     f_to.name AS sent_to,
                     dt.exit_outcome,
                     dt.sent_to_note,
                     a.name AS delivering_agency,
                     dt.created_at
              FROM detentions dt
              LEFT JOIN facilities f_from ON f_from.id = dt.came_from
              LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
              LEFT JOIN agencies a ON a.id = dt.delivering_agency
              WHERE dt.detainee_id = ?
              ORDER BY dt.book_date_gcj DESC
            `).bind(detaineeId);

        const detentions = (await detentionsQuery.all()).results || [];

        const detentionIds = detentions.map((d: any) => d.id);
        let charges: any[] = [];
        let legalProceedings: any[] = [];

        if (detentionIds.length > 0) {
          const placeholders = detentionIds.map(() => '?').join(',');
          charges = (await env.DB.prepare(
            `SELECT * FROM charges WHERE detention_id IN (${placeholders})`
          ).bind(...detentionIds).all()).results || [];

          legalProceedings = (await env.DB.prepare(
            `SELECT lp.*, h.notes AS notes
             FROM legal_proceedings lp
             LEFT JOIN habeas h ON h.id = lp.habeus_id
             WHERE lp.detention_id IN (${placeholders})`
          ).bind(...detentionIds).all()).results || [];
        }

        const rawCorrespondence = (await env.DB.prepare(`
          SELECT c.*, u.name AS penpal_user_name, u.email AS penpal_user_email
          FROM correspondence c
          LEFT JOIN user u ON u.id = c.penpal_user_id
          WHERE c.detainee_id = ?
          ORDER BY COALESCE(c.is_active, 1) DESC, c.id DESC
        `).bind(detaineeId).all()).results || [];

        const rawCorrespondenceNotes = (await env.DB.prepare(`
          SELECT cn.id, cn.detainee_id, cn.correspondence_id, cn.author_user_id, cn.author_email, cn.author_name, cn.note,
                 cn.is_hidden, cn.hidden_at, cn.hidden_by_user_id, cn.hidden_by_email, cn.hidden_reason, cn.created_at,
                 u.role AS author_role
          FROM correspondence_notes cn
          LEFT JOIN user u ON u.id = cn.author_user_id
          WHERE cn.detainee_id = ?
          ORDER BY cn.created_at DESC, cn.id DESC
        `).bind(detaineeId).all()).results || [];

        const isAdminRole = authUser.role === 'admin';
        const canViewVolunteerEmails = canManagePenpals(authUser.role);
        let correspondence: any[];
        let correspondenceNotes: any[];

        const stripHiddenMeta = ({
          author_role: _role,
          is_hidden: _isHidden,
          hidden_at: _hiddenAt,
          hidden_by_user_id: _hiddenByUserId,
          hidden_by_email: _hiddenByEmail,
          hidden_reason: _hiddenReason,
          ...rest
        }: any) => rest;

        if (isPenpalScopedDetail) {
          correspondence = rawCorrespondence
            .filter((c: any) => {
              if (c.penpal_user_id === authUser.id) return true;
              if (hasActivePenpalMatch) return true;
              // Former penpal only: hide active replacement penpal and any rows created after their match ended
              if (Number(c.is_active ?? 1) === 1) return false;
              if (latestFormerEndedAt && c.assigned_at && String(c.assigned_at) > String(latestFormerEndedAt)) {
                return false;
              }
              return true;
            })
            .map((c: any) => ({
              ...c,
              penpal_user_id: c.penpal_user_id === authUser.id ? c.penpal_user_id : null,
              penpal_user_email: null
            }));

          correspondenceNotes = rawCorrespondenceNotes
            .filter((n: any) => {
              // Admin-hidden notes are invisible to all non-admin roles (including the original author)
              if (Number(n.is_hidden || 0) === 1) return false;
              if (n.author_user_id === authUser.id) return true;
              // Never expose another penpal volunteer's notes
              if (n.author_role === 'penpal') return false;
              // Former penpal only: do not expose staff notes created after their match ended
              if (isFormerPenpalOnly && latestFormerEndedAt && n.created_at && String(n.created_at) > String(latestFormerEndedAt)) {
                return false;
              }
              return true;
            })
            .map((n: any) => ({
              ...stripHiddenMeta(n),
              author_user_id: n.author_user_id === authUser.id ? n.author_user_id : null,
              author_email: null
            }));
        } else if (!canViewVolunteerEmails) {
          // Viewer role: redact internal user emails/IDs and exclude admin-hidden notes
          correspondence = rawCorrespondence.map((c: any) => ({
            ...c,
            penpal_user_id: null,
            penpal_user_email: null
          }));
          correspondenceNotes = rawCorrespondenceNotes
            .filter((n: any) => Number(n.is_hidden || 0) === 0)
            .map((n: any) => ({
              ...stripHiddenMeta(n),
              author_user_id: null,
              author_email: null
            }));
        } else if (!isAdminRole) {
          // Coordinator / Analyst: exclude admin-hidden notes and strip moderation metadata
          correspondence = rawCorrespondence;
          correspondenceNotes = rawCorrespondenceNotes
            .filter((n: any) => Number(n.is_hidden || 0) === 0)
            .map((n: any) => stripHiddenMeta(n));
        } else {
          // Admin: full visibility including hidden notes & moderation metadata
          correspondence = rawCorrespondence;
          correspondenceNotes = rawCorrespondenceNotes.map(({ author_role: _role, ...n }: any) => n);
        }

        const canEditCorrespondence =
          authUser.role === 'admin' ||
          authUser.role === 'analyst' ||
          (authUser.role === 'penpal_coordinator' && inCoordinatorScope);

        const canAddCorrespondenceNote = authUser.role === 'viewer'
          ? false
          : canEditCorrespondence || hasActivePenpalMatch;

        const derivedJacketNumber =
          (detentions as any[]).find((s) => s?.jacket_number && String(s.jacket_number).trim() !== '')?.jacket_number ?? null;

        return new Response(JSON.stringify({
          detainee: { ...(detainee as Record<string, any>), jacket_number: derivedJacketNumber },
          detentions,
          charges,
          legalProceedings,
          correspondence,
          correspondenceNotes,
          canAddCorrespondenceNote,
          canEditCorrespondence,
          hasActivePenpalMatch
        }), { status: 200, headers: corsHeaders });
      }

      // 9b. Detainees: Update Detainee & Detention In-Place (Analyst+ full edit; penpal_coordinator correspondence-only)
      if (path.startsWith('/api/detainees/') && (method === 'PATCH' || method === 'PUT')) {
        if (!canManagePenpals(authUser.role)) {
          return new Response(JSON.stringify({ error: 'Forbidden: Editing detainee records requires coordinator, analyst, or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        const detaineeId = path.split('/api/detainees/')[1];
        if (!detaineeId || detaineeId.includes('/')) {
          return new Response(JSON.stringify({ error: 'Detainee ID required' }), { status: 400, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        if (authUser.role === 'penpal_coordinator') {
          if (!(await coordinatorCanAccessDetainee(env.DB, authUser.id, detaineeId))) {
            return new Response(JSON.stringify({ error: 'Detainee not found' }), { status: 404, headers: corsHeaders });
          }
          const submittedKeys = Object.keys(body || {}).filter(k => body[k] !== undefined);
          const forbiddenKeys = submittedKeys.filter(k => !PENPAL_COORDINATOR_EDITABLE_FIELDS.has(k));
          if (forbiddenKeys.length > 0) {
            return new Response(
              JSON.stringify({
                error: `Forbidden: Penpal coordinators can only edit correspondence fields (penpal, penpal_user_id, loc_note). Disallowed fields: ${forbiddenKeys.join(', ')}`
              }),
              { status: 403, headers: corsHeaders }
            );
          }
          const requestedPenpalUserId = body?.penpal_user_id !== undefined && body?.penpal_user_id !== null ? String(body.penpal_user_id).trim() : '';
          if (requestedPenpalUserId && !(await coordinatorCanAssignUser(env.DB, authUser.id, requestedPenpalUserId))) {
            return new Response(JSON.stringify({ error: 'Forbidden: Penpal coordinators can only assign penpals who are members of their own group(s)' }), { status: 403, headers: corsHeaders });
          }
          // Block free-text (unlinked) penpal assignment by coordinators; clearing/ending a match (null/empty) remains allowed
          if (body?.penpal !== undefined) {
            const normalizedIncomingPenpal = normalizePenpal(body.penpal) ?? null;
            if (normalizedIncomingPenpal !== null && !requestedPenpalUserId) {
              return new Response(
                JSON.stringify({
                  error: 'Forbidden: Penpal coordinators can only assign registered penpal accounts in their own group(s) (free-text names require analyst or admin permissions)'
                }),
                { status: 403, headers: corsHeaders }
              );
            }
          }
        }
        const statements: D1PreparedStatement[] = [];
        const changedFields: string[] = [];

        const existingDetainee = await env.DB.prepare('SELECT * FROM detainees WHERE id = ?').bind(detaineeId).first<any>();
        if (!existingDetainee) {
          return new Response(JSON.stringify({ error: 'Detainee not found' }), { status: 404, headers: corsHeaders });
        }

        let targetDetentionId = body.detention_id;
        if (targetDetentionId) {
          const ownedStay = await env.DB.prepare(
            'SELECT id FROM detentions WHERE id = ? AND detainee_id = ?'
          ).bind(targetDetentionId, detaineeId).first<{ id: string }>();
          if (!ownedStay) {
            return new Response(
              JSON.stringify({ error: 'Detention record not found for this detainee' }),
              { status: 404, headers: corsHeaders }
            );
          }
        } else {
          const latestStay = await env.DB.prepare(
            'SELECT * FROM detentions WHERE detainee_id = ? ORDER BY book_date_gcj DESC, created_at DESC LIMIT 1'
          ).bind(detaineeId).first<any>();
          targetDetentionId = latestStay?.id;
        }

        const existingDetention = targetDetentionId
          ? await env.DB.prepare(`
              SELECT dt.id, dt.jacket_number, dt.book_date_gcj, dt.departure_date, dt.cell, dt.days_prior_facility,
                     f_from.name AS came_from,
                     dt.came_from_note,
                     f_to.name AS sent_to,
                     dt.exit_outcome,
                     dt.sent_to_note,
                     a.name AS delivering_agency
              FROM detentions dt
              LEFT JOIN facilities f_from ON f_from.id = dt.came_from
              LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
              LEFT JOIN agencies a ON a.id = dt.delivering_agency
              WHERE dt.id = ?
            `).bind(targetDetentionId).first<any>()
          : null;
        const existingCharges = targetDetentionId ? (await env.DB.prepare('SELECT charge_description FROM charges WHERE detention_id = ?').bind(targetDetentionId).all()).results?.map((c: any) => c.charge_description) || [] : [];
        const existingCorr = await env.DB.prepare(
          'SELECT id, penpal, penpal_user_id, loc_note, is_active, assigned_at, ended_at FROM correspondence WHERE detainee_id = ? AND COALESCE(is_active, 1) = 1 ORDER BY id DESC LIMIT 1'
        ).bind(detaineeId).first<any>();
        const existingProc = targetDetentionId
          ? await env.DB.prepare(
              'SELECT lp.id, lp.habeus_id, lp.decision_date, lp.judge_ordered, h.notes as habeas_notes FROM legal_proceedings lp LEFT JOIN habeas h ON h.id = lp.habeus_id WHERE lp.detention_id = ? LIMIT 1'
            ).bind(targetDetentionId).first<any>()
          : null;

        const diffs: { field: string; before: any; after: any }[] = [];
        const createdFacilities: { id: number; name: string; field: string }[] = [];

        // Pre-validate decision_date up front so no lookup inserts occur if decision_date is invalid
        if (body.decision_date !== undefined && body.decision_date !== null && String(body.decision_date).trim() !== '') {
          if (!normalizeStrictDateString(String(body.decision_date).trim())) {
            return new Response(
              JSON.stringify({ error: 'Invalid Decision Date: enter a valid calendar date (YYYY-MM-DD) or leave blank.' }),
              { status: 400, headers: corsHeaders }
            );
          }
        }

        // 1. Detainee profile updates
        const detaineeFields: Record<string, string> = {
          name: 'name',
          country: 'country',
          age: 'age',
          sex: 'sex',
          race: 'race',
          ice_case_number: 'ice_case_number'
        };

        const detaineeUpdates: string[] = [];
        const detaineeParams: any[] = [];
        for (const [key, col] of Object.entries(detaineeFields)) {
          if (body[key] !== undefined) {
            changedFields.push(key);
            const rawVal = body[key] !== null && String(body[key]).trim() !== '' ? String(body[key]).trim() : null;
            let newVal: string | null = rawVal;
            if (col === 'name' && !rawVal) {
              return new Response(
                JSON.stringify({ error: 'Detainee name cannot be empty' }),
                { status: 400, headers: corsHeaders }
              );
            }
            if (col === 'age' && rawVal !== null) {
              if (!/^\d+$/.test(rawVal)) {
                return new Response(
                  JSON.stringify({ error: 'Invalid Age: must be a whole number between 1 and 120 (or blank).' }),
                  { status: 400, headers: corsHeaders }
                );
              }
              const parsedAge = Number.parseInt(rawVal, 10);
              if (parsedAge < 1 || parsedAge > 120) {
                return new Response(
                  JSON.stringify({ error: 'Invalid Age: must be a whole number between 1 and 120 (or blank).' }),
                  { status: 400, headers: corsHeaders }
                );
              }
              newVal = String(parsedAge);
            } else if (col === 'country') {
              newVal = normalizeCountry(rawVal) ?? null;
            } else if (col === 'ice_case_number') {
              newVal = normalizeIceCaseNumber(rawVal) ?? null;
            }
            const oldVal = existingDetainee[col] ?? null;
            if (String(oldVal ?? '') !== String(newVal ?? '')) {
              diffs.push({ field: key, before: oldVal, after: newVal });
            }
            detaineeUpdates.push(`${col} = ?`);
            detaineeParams.push(newVal);
          }
        }

        if (detaineeUpdates.length > 0) {
          detaineeUpdates.push('updated_at = CURRENT_TIMESTAMP');
          detaineeParams.push(detaineeId);
          statements.push(
            env.DB.prepare(
              `UPDATE detainees SET ${detaineeUpdates.join(', ')} WHERE id = ?`
            ).bind(...detaineeParams)
          );
        }

        // 2. Detention stay updates
        const detentionFields: Record<string, string> = {
          jacket_number: 'jacket_number',
          book_date_gcj: 'book_date_gcj',
          departure_date: 'departure_date',
          cell: 'cell',
          days_prior_facility: 'days_prior_facility',
          came_from: 'came_from',
          came_from_note: 'came_from_note',
          sent_to: 'sent_to',
          exit_outcome: 'exit_outcome',
          sent_to_note: 'sent_to_note',
          delivering_agency: 'delivering_agency'
        };

        const hasDetentionFields = Object.keys(detentionFields).some(k => body[k] !== undefined);
        const hasCharges = body.charges !== undefined;
        let detentionEdited = false;

        if (hasDetentionFields || hasCharges) {
          if (targetDetentionId) {
            if (hasDetentionFields) {
              const detentionUpdates: string[] = [];
              const detentionParams: any[] = [];
              const pendingFacilityCreates: { paramIdx: number; name: string; field: string }[] = [];
              let setSentToFacilityNonEmpty = false;
              for (const [key, col] of Object.entries(detentionFields)) {
                if (body[key] !== undefined) {
                  changedFields.push(`detention_${key}`);
                  const rawNewVal = body[key] !== null && String(body[key]).trim() !== '' ? String(body[key]).trim() : null;
                  let newVal: string | number | null = rawNewVal;
                  let resolvedFacilityId: number | null = null;
                  let needsFacilityCreate = false;
                  if (col === 'book_date_gcj' && rawNewVal) {
                    const parsedDate = normalizeStrictDateString(rawNewVal);
                    if (!parsedDate) {
                      return new Response(
                        JSON.stringify({ error: 'Invalid Book Date: enter a valid calendar date (YYYY-MM-DD) or leave blank.' }),
                        { status: 400, headers: corsHeaders }
                      );
                    }
                    newVal = parsedDate;
                  } else if (col === 'departure_date' && rawNewVal) {
                    const lowerDep = rawNewVal.toLowerCase();
                    if (
                      lowerDep === 'present' ||
                      lowerDep === 'today' ||
                      lowerDep === 'ongoing' ||
                      lowerDep === 'in custody' ||
                      lowerDep === 'active' ||
                      lowerDep === 'current'
                    ) {
                      newVal = rawNewVal;
                    } else {
                      const parsedDate = normalizeStrictDateString(rawNewVal);
                      if (!parsedDate) {
                        return new Response(
                          JSON.stringify({ error: 'Invalid Departure Date: enter a valid calendar date (YYYY-MM-DD) or leave blank for In Custody.' }),
                          { status: 400, headers: corsHeaders }
                        );
                      }
                      newVal = parsedDate;
                    }
                  } else if (col === 'days_prior_facility') {
                    if (rawNewVal !== null) {
                      if (!/^\d+$/.test(rawNewVal)) {
                        return new Response(
                          JSON.stringify({ error: 'Invalid Days Prior Facility: must be a whole number (0 or greater, or blank).' }),
                          { status: 400, headers: corsHeaders }
                        );
                      }
                      const parsedDays = Number.parseInt(rawNewVal, 10);
                      if (parsedDays < 0 || parsedDays > 36500) {
                        return new Response(
                          JSON.stringify({ error: 'Invalid Days Prior Facility: must be a whole number between 0 and 36,500.' }),
                          { status: 400, headers: corsHeaders }
                        );
                      }
                      newVal = parsedDays;
                    } else {
                      newVal = null;
                    }
                  } else if (col === 'came_from' || col === 'sent_to') {
                    if (rawNewVal && /^[=+@]/.test(rawNewVal)) {
                      return new Response(JSON.stringify({ error: 'Facility name cannot start with =, +, or @' }), { status: 400, headers: corsHeaders });
                    }
                    if (rawNewVal && rawNewVal.length > 120) {
                      return new Response(JSON.stringify({ error: 'Facility name cannot exceed 120 characters' }), { status: 400, headers: corsHeaders });
                    }
                    const cleanedFac = normalizeFacilityName(rawNewVal) ?? null;
                    if (cleanedFac) {
                      const existingFac = await findExistingFacility(env.DB, cleanedFac);
                      if (existingFac) {
                        resolvedFacilityId = existingFac.id;
                        newVal = existingFac.name;
                      } else {
                        const allowNew = Boolean(
                          body.allowNewFacility ||
                            (col === 'came_from' ? body.allowNewCameFrom : body.allowNewSentTo)
                        );
                        if (!allowNew) {
                          return new Response(
                            JSON.stringify({
                              error: `Facility "${cleanedFac}" is not in canonical facilities. Select an existing facility, use ${col === 'came_from' ? 'Came From Note' : 'Sent To Note'} for free-text notes, or confirm creating it as a new canonical facility.`,
                              code: 'UNKNOWN_FACILITY_CONFIRMATION_REQUIRED',
                              field: col,
                              value: cleanedFac,
                            }),
                            { status: 400, headers: corsHeaders }
                          );
                        }
                        needsFacilityCreate = true;
                        newVal = cleanedFac;
                      }
                      if (col === 'sent_to') setSentToFacilityNonEmpty = true;
                    } else {
                      newVal = null;
                      resolvedFacilityId = null;
                    }
                  } else if (col === 'exit_outcome') {
                    if (rawNewVal) {
                      const normOutcome = normalizeExitOutcome(rawNewVal);
                      if (!normOutcome) {
                        return new Response(
                          JSON.stringify({ error: `Invalid exit_outcome. Must be one of: ${EXIT_OUTCOMES.join(', ')}` }),
                          { status: 400, headers: corsHeaders }
                        );
                      }
                      newVal = normOutcome;
                    } else {
                      newVal = null;
                    }
                  } else if (col === 'sent_to_note' || col === 'came_from_note') {
                    newVal = rawNewVal ? (normalizeSentToNote(rawNewVal) ?? null) : null;
                  } else if (col === 'delivering_agency') {
                    if (rawNewVal && /^[=+@]/.test(rawNewVal)) {
                      return new Response(JSON.stringify({ error: 'Agency name cannot start with =, +, or @' }), { status: 400, headers: corsHeaders });
                    }
                    if (rawNewVal && rawNewVal.length > 120) {
                      return new Response(JSON.stringify({ error: 'Agency name cannot exceed 120 characters' }), { status: 400, headers: corsHeaders });
                    }
                    newVal = normalizeAgencyName(rawNewVal) ?? null;
                  }
                  const oldVal = existingDetention ? existingDetention[col] ?? null : null;
                  if (String(oldVal ?? '') !== String(newVal ?? '')) {
                    diffs.push({ field: `detention_${key}`, before: oldVal, after: newVal });
                  }
                  detentionUpdates.push(`${col} = ?`);
                  if (col === 'delivering_agency') {
                    detentionParams.push(await resolveSingleLookupId(env.DB, 'agencies', newVal ? String(newVal) : null));
                  } else if (col === 'came_from' || col === 'sent_to') {
                    if (needsFacilityCreate && typeof newVal === 'string') {
                      pendingFacilityCreates.push({ paramIdx: detentionParams.length, name: newVal, field: col });
                      detentionParams.push(null);
                    } else {
                      detentionParams.push(resolvedFacilityId);
                    }
                  } else {
                    detentionParams.push(newVal);
                  }
                }
              }

              // All detention fields validated — now insert any explicitly confirmed new canonical facilities
              const seenCreatedFacilityIds = new Set<number>();
              for (const pending of pendingFacilityCreates) {
                const newFacId = await resolveSingleLookupId(env.DB, 'facilities', pending.name);
                detentionParams[pending.paramIdx] = newFacId;
                if (newFacId !== null && !seenCreatedFacilityIds.has(newFacId)) {
                  seenCreatedFacilityIds.add(newFacId);
                  createdFacilities.push({ id: newFacId, name: pending.name, field: pending.field });
                }
              }

              // Auto-set exit_outcome = 'Transferred' when a destination facility is assigned and exit_outcome was not explicitly specified
              if (setSentToFacilityNonEmpty && body.exit_outcome === undefined && !existingDetention?.exit_outcome) {
                changedFields.push('detention_exit_outcome');
                diffs.push({ field: 'detention_exit_outcome', before: null, after: 'Transferred' });
                detentionUpdates.push('exit_outcome = ?');
                detentionParams.push('Transferred');
              }

              if (detentionUpdates.length > 0) {
                detentionEdited = true;
                detentionParams.push(targetDetentionId, detaineeId);
                statements.push(
                  env.DB.prepare(
                    `UPDATE detentions SET ${detentionUpdates.join(', ')} WHERE id = ? AND detainee_id = ?`
                  ).bind(...detentionParams)
                );
              }
            }

            // Update charges if provided
            if (hasCharges) {
              changedFields.push('charges');
              const rawCharges: string[] = Array.isArray(body.charges)
                ? body.charges
                : String(body.charges || '').split(/[;\n]/).map(c => c.trim()).filter(Boolean);

              const oldChargesStr = existingCharges.join('; ');
              const newChargesStr = rawCharges.join('; ');
              if (oldChargesStr !== newChargesStr) {
                diffs.push({ field: 'charges', before: oldChargesStr || null, after: newChargesStr || null });
              }

              statements.push(
                env.DB.prepare('DELETE FROM charges WHERE detention_id = ?').bind(targetDetentionId)
              );

              for (const ch of rawCharges) {
                statements.push(
                  env.DB.prepare('INSERT INTO charges (detention_id, charge_description) VALUES (?, ?)').bind(targetDetentionId, ch)
                );
              }

              // Keep detainees.is_uncharged in sync with actual charges across all stays
              statements.push(
                env.DB.prepare(
                  `UPDATE detainees
                   SET is_uncharged = CASE
                     WHEN EXISTS (
                       SELECT 1 FROM charges c
                       INNER JOIN detentions dt ON dt.id = c.detention_id
                       WHERE dt.detainee_id = ?
                     ) THEN 0
                     ELSE 1
                   END,
                   updated_at = CURRENT_TIMESTAMP
                   WHERE id = ?`
                ).bind(detaineeId, detaineeId)
              );
            }
          }
        }

        let correspondenceModified = false;
        // 3. Correspondence (penpal, penpal_user_id & loc_note) updates — preserve old penpal as disabled history when changed/cleared
        const hasPenpal = body.penpal !== undefined;
        const hasPenpalUserId = body.penpal_user_id !== undefined;
        const hasLocNote = body.loc_note !== undefined;
        if (hasPenpal || hasPenpalUserId || hasLocNote) {
          correspondenceModified = true;
          const oldPenpal: string | null = existingCorr?.penpal?.trim() ? String(existingCorr.penpal).trim() : null;
          const oldPenpalUserId: string | null = existingCorr?.penpal_user_id?.trim() ? String(existingCorr.penpal_user_id).trim() : null;
          const oldLocNote: string | null = existingCorr?.loc_note?.trim() ? String(existingCorr.loc_note).trim() : null;

          let nextPenpalUserId: string | null = oldPenpalUserId;
          let resolvedLinkedUserName: string | null = null;

          if (hasPenpalUserId) {
            const rawUserId = body.penpal_user_id !== null && String(body.penpal_user_id).trim() !== ''
              ? String(body.penpal_user_id).trim()
              : null;
            if (rawUserId) {
              const targetPenpalUser = await env.DB.prepare(
                "SELECT id, name, email, role, COALESCE(status, 'active') as status FROM user WHERE id = ?"
              ).bind(rawUserId).first<{ id: string; name: string | null; email: string; role: string; status: string }>();
              if (!targetPenpalUser) {
                return new Response(JSON.stringify({ error: 'Selected penpal user account was not found' }), { status: 400, headers: corsHeaders });
              }
              if (targetPenpalUser.status !== 'active') {
                return new Response(JSON.stringify({ error: 'Cannot assign a suspended user as penpal' }), { status: 400, headers: corsHeaders });
              }
              if (targetPenpalUser.role === 'viewer') {
                return new Response(JSON.stringify({ error: 'Viewer accounts cannot be assigned as penpals' }), { status: 400, headers: corsHeaders });
              }
              nextPenpalUserId = targetPenpalUser.id;
              resolvedLinkedUserName = (targetPenpalUser.name && targetPenpalUser.name.trim()) ? targetPenpalUser.name.trim() : targetPenpalUser.email;
            } else {
              nextPenpalUserId = null;
            }
          }

          let nextPenpal: string | null;
          if (hasPenpal) {
            const normalizedIncoming = normalizePenpal(body.penpal) ?? null;
            if (normalizedIncoming !== null) {
              nextPenpal = normalizedIncoming;
              // If caller changed free-text penpal without specifying penpal_user_id, unlink previous user ID if name changed
              if (!hasPenpalUserId && oldPenpal && normalizedIncoming.toLowerCase() !== oldPenpal.toLowerCase()) {
                nextPenpalUserId = null;
              }
            } else if (hasPenpalUserId && resolvedLinkedUserName) {
              nextPenpal = resolvedLinkedUserName;
            } else {
              nextPenpal = null;
              if (!hasPenpalUserId) {
                nextPenpalUserId = null;
              }
            }
          } else if (hasPenpalUserId) {
            nextPenpal = nextPenpalUserId ? resolvedLinkedUserName : null;
          } else {
            nextPenpal = oldPenpal;
          }

          const nextLocNote: string | null = hasLocNote ? (normalizeLocNote(body.loc_note) ?? null) : oldLocNote;

          if ((hasPenpal || hasPenpalUserId) && String(oldPenpal ?? '') !== String(nextPenpal ?? '')) {
            changedFields.push('penpal');
            diffs.push({ field: 'penpal', before: oldPenpal, after: nextPenpal });
          } else if (hasPenpal) {
            changedFields.push('penpal');
          }

          if ((hasPenpalUserId || hasPenpal) && String(oldPenpalUserId ?? '') !== String(nextPenpalUserId ?? '')) {
            changedFields.push('penpal_user_id');
            diffs.push({ field: 'penpal_user_id', before: oldPenpalUserId, after: nextPenpalUserId });
          }

          if (hasLocNote && String(oldLocNote ?? '') !== String(nextLocNote ?? '')) {
            changedFields.push('loc_note');
            diffs.push({ field: 'loc_note', before: oldLocNote, after: nextLocNote });
          } else if (hasLocNote) {
            changedFields.push('loc_note');
          }

          const penpalNameChanged =
            (hasPenpal || hasPenpalUserId) &&
            oldPenpal !== null &&
            (nextPenpal === null || oldPenpal.toLowerCase() !== nextPenpal.toLowerCase());
          const penpalUserRotated =
            (hasPenpal || hasPenpalUserId) &&
            oldPenpalUserId !== null &&
            oldPenpalUserId !== nextPenpalUserId;
          // If linking an unlinked free-text penpal (oldPenpalUserId === null) to a user account whose name matches or differs,
          // treat it as rotation only if the person is changing or a previous linked user is being replaced/cleared.
          const penpalChanged = penpalNameChanged || penpalUserRotated;

          if (penpalChanged) {
            // Deactivate current penpal row(s) so previous penpal remains preserved as disabled history
            statements.push(
              env.DB.prepare(
                'UPDATE correspondence SET is_active = 0, ended_at = CURRENT_TIMESTAMP WHERE detainee_id = ? AND COALESCE(is_active, 1) = 1'
              ).bind(detaineeId)
            );
            // Insert a new active row if there is a new penpal or a loc_note to carry forward
            if (nextPenpal !== null || nextPenpalUserId !== null || nextLocNote !== null) {
              statements.push(
                env.DB.prepare(
                  'INSERT INTO correspondence (detainee_id, penpal, penpal_user_id, loc_note, is_active, assigned_at) VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP)'
                ).bind(detaineeId, nextPenpal, nextPenpalUserId, nextLocNote)
              );
            }
          } else if (existingCorr?.id) {
            // Same penpal (or activating first penpal on a loc_note-only row, or linking free-text to account, or updating loc_note only)
            const corrUpdates: string[] = [];
            const corrParams: any[] = [];
            if (hasPenpal || hasPenpalUserId) {
              corrUpdates.push('penpal = ?');
              corrParams.push(nextPenpal);
              corrUpdates.push('penpal_user_id = ?');
              corrParams.push(nextPenpalUserId);
              if (nextPenpal !== null && oldPenpal === null) {
                corrUpdates.push('assigned_at = CURRENT_TIMESTAMP');
              }
            }
            if (hasLocNote) {
              corrUpdates.push('loc_note = ?');
              corrParams.push(nextLocNote);
            }
            if (corrUpdates.length > 0) {
              corrParams.push(existingCorr.id, detaineeId);
              statements.push(
                env.DB.prepare(
                  `UPDATE correspondence SET ${corrUpdates.join(', ')} WHERE id = ? AND detainee_id = ?`
                ).bind(...corrParams)
              );
            }
          } else if (nextPenpal !== null || nextPenpalUserId !== null || nextLocNote !== null) {
            statements.push(
              env.DB.prepare(
                'INSERT INTO correspondence (detainee_id, penpal, penpal_user_id, loc_note, is_active, assigned_at) VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP)'
              ).bind(detaineeId, nextPenpal, nextPenpalUserId, nextLocNote)
            );
          }
        }

        let legalModified = false;
        // 4–6. Legal Proceedings (decision_date, judge_ordered, habeas_notes) scoped strictly to targetDetentionId
        const hasDecisionDate = body.decision_date !== undefined;
        const hasJudgeOrdered = body.judge_ordered !== undefined;
        const hasHabeasNotes = body.habeas_notes !== undefined;

        if ((hasDecisionDate || hasJudgeOrdered || hasHabeasNotes) && targetDetentionId) {
          legalModified = true;
          const lpUpdates: string[] = [];
          const lpParams: any[] = [];
          let nextDecisionDate: string | null = existingProc?.decision_date ?? null;
          let nextJudgeOrdered: string | null = existingProc?.judge_ordered ?? null;
          let nextHabeusId: number | null = existingProc?.habeus_id ?? null;

          if (hasDecisionDate) {
            changedFields.push('decision_date');
            const rawDecVal = body.decision_date !== null && String(body.decision_date).trim() !== '' ? String(body.decision_date).trim() : null;
            if (rawDecVal !== null) {
              const parsedDec = normalizeStrictDateString(rawDecVal);
              if (!parsedDec) {
                return new Response(
                  JSON.stringify({ error: 'Invalid Decision Date: enter a valid calendar date (YYYY-MM-DD) or leave blank.' }),
                  { status: 400, headers: corsHeaders }
                );
              }
              nextDecisionDate = parsedDec;
            } else {
              nextDecisionDate = null;
            }
            const oldDec = existingProc?.decision_date || null;
            if (String(oldDec ?? '') !== String(nextDecisionDate ?? '')) {
              diffs.push({ field: 'decision_date', before: oldDec, after: nextDecisionDate });
            }
            lpUpdates.push('decision_date = ?');
            lpParams.push(nextDecisionDate);
          }

          if (hasJudgeOrdered) {
            changedFields.push('judge_ordered');
            nextJudgeOrdered = body.judge_ordered !== null && String(body.judge_ordered).trim() !== '' ? (normalizeJudgeOrdered(String(body.judge_ordered)) ?? null) : null;
            const oldJudge = existingProc?.judge_ordered || null;
            if (String(oldJudge ?? '') !== String(nextJudgeOrdered ?? '')) {
              diffs.push({ field: 'judge_ordered', before: oldJudge, after: nextJudgeOrdered });
            }
            lpUpdates.push('judge_ordered = ?');
            lpParams.push(nextJudgeOrdered);
          }

          let deleteOrphanedHabeasId: number | null = null;
          if (hasHabeasNotes) {
            changedFields.push('habeas_notes');
            const noteVal = normalizeHabeasNotes(body.habeas_notes) ?? null;
            const oldNote = existingProc?.habeas_notes || null;
            if (String(oldNote ?? '') !== String(noteVal ?? '')) {
              diffs.push({ field: 'habeas_notes', before: oldNote, after: noteVal });
            }

            if (existingProc?.habeus_id) {
              if (noteVal) {
                statements.push(
                  env.DB.prepare('UPDATE habeas SET notes = ? WHERE id = ?').bind(noteVal, existingProc.habeus_id)
                );
              } else {
                nextHabeusId = null;
                lpUpdates.push('habeus_id = ?');
                lpParams.push(null);
                deleteOrphanedHabeasId = existingProc.habeus_id;
              }
            } else if (noteVal) {
              const insertedHabeas = await env.DB.prepare('INSERT INTO habeas (notes) VALUES (?) RETURNING id')
                .bind(noteVal)
                .first<{ id: number }>();
              if (insertedHabeas?.id) {
                nextHabeusId = insertedHabeas.id;
                lpUpdates.push('habeus_id = ?');
                lpParams.push(insertedHabeas.id);
              }
            }
          }

          if (existingProc?.id) {
            if (lpUpdates.length > 0) {
              lpParams.push(existingProc.id, targetDetentionId);
              statements.push(
                env.DB.prepare(
                  `UPDATE legal_proceedings SET ${lpUpdates.join(', ')} WHERE id = ? AND detention_id = ?`
                ).bind(...lpParams)
              );
            }
            if (deleteOrphanedHabeasId !== null) {
              statements.push(
                env.DB.prepare('DELETE FROM habeas WHERE id = ?').bind(deleteOrphanedHabeasId)
              );
            }
          } else if (nextDecisionDate !== null || nextJudgeOrdered !== null || nextHabeusId !== null) {
            statements.push(
              env.DB.prepare(
                'INSERT INTO legal_proceedings (detention_id, habeus_id, judge_ordered, decision_date) VALUES (?, ?, ?, ?)'
              ).bind(targetDetentionId, nextHabeusId, nextJudgeOrdered, nextDecisionDate)
            );
          }
        }

        if (statements.length > 0) {
          await env.DB.batch(statements);

          // Record audit logs for modified entity types with before/after diffs
          if (detaineeUpdates.length > 0) {
            const dDiffs = diffs.filter(d => ['name', 'country', 'age', 'sex', 'race', 'ice_case_number'].includes(d.field));
            await recordAuditLog(env.DB, authUser, 'DETAINEE_UPDATED', detaineeId, { changedFields, diffs: dDiffs }, request);
          }
          if (detentionEdited) {
            const dtDiffs = diffs.filter(d => d.field.startsWith('detention_'));
            await recordAuditLog(env.DB, authUser, 'DETAINED_RECORD_EDITED', detaineeId, { changedFields, diffs: dtDiffs }, request);
          }
          if (hasCharges) {
            const chDiffs = diffs.filter(d => d.field === 'charges');
            await recordAuditLog(env.DB, authUser, 'CHARGE_MODIFIED', detaineeId, { changedFields, diffs: chDiffs }, request);
          }
          if (legalModified) {
            const lgDiffs = diffs.filter(d => d.field === 'decision_date' || d.field === 'judge_ordered' || d.field === 'habeas_notes');
            await recordAuditLog(env.DB, authUser, 'LEGAL_PROCEEDING_MODIFIED', detaineeId, { changedFields, diffs: lgDiffs }, request);
          }
          if (correspondenceModified) {
            const corrDiffs = diffs.filter(d => d.field === 'penpal' || d.field === 'penpal_user_id' || d.field === 'loc_note');
            await recordAuditLog(env.DB, authUser, 'CORRESPONDENCE_MODIFIED', detaineeId, { changedFields, diffs: corrDiffs }, request);
          }
          for (const cf of createdFacilities) {
            await recordAuditLog(
              env.DB,
              authUser,
              'FACILITY_CREATED',
              String(cf.id),
              { name: cf.name, source: 'direct_edit', field: cf.field, detaineeId },
              request
            );
          }
        }

        return new Response(JSON.stringify({ success: true, detaineeId }), { status: 200, headers: corsHeaders });
      }

      // 10. Stats: Server-side SQL Aggregations (All authenticated MFA-enrolled roles — aggregate counts only, zero individual PII)
      if (path === '/api/stats' && method === 'GET') {
        const today = new Date().toISOString().split('T')[0];
        const rawAsOf = url.searchParams.get('asOf')?.trim();
        const asOf = rawAsOf && /^\d{4}-\d{2}-\d{2}$/.test(rawAsOf) && !isNaN(Date.parse(rawAsOf))
          ? rawAsOf
          : today;

        // Shared predicate: detention stay was active (in custody) on `asOf`
        // (booked on/before `asOf` AND not yet departed on/before `asOf`). Expects `.bind(asOf, asOf)`.
        const ACTIVE_DETENTION_SQL = `(
          (
            dt.book_date_gcj IS NULL
            OR TRIM(dt.book_date_gcj) = ''
            OR dt.book_date_gcj NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
            OR substr(dt.book_date_gcj, 1, 10) <= ?
          )
          AND (
            dt.departure_date IS NULL
            OR TRIM(dt.departure_date) = ''
            OR LOWER(TRIM(dt.departure_date)) IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
            OR dt.departure_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
            OR substr(dt.departure_date, 1, 10) > ?
          )
        )`;

        // Counts
        const totalDynamic = (await env.DB.prepare('SELECT COUNT(*) as c FROM dynamic_records').first<{ c: number }>())?.c ?? 0;
        const totalDetainees = (await env.DB.prepare('SELECT COUNT(*) as c FROM detainees').first<{ c: number }>())?.c ?? 0;
        const totalDetentions = (await env.DB.prepare('SELECT COUNT(*) as c FROM detentions').first<{ c: number }>())?.c ?? 0;
        const totalCharges = (await env.DB.prepare('SELECT COUNT(*) as c FROM charges').first<{ c: number }>())?.c ?? 0;
        const totalLegal = (await env.DB.prepare('SELECT COUNT(*) as c FROM legal_proceedings').first<{ c: number }>())?.c ?? 0;
        const totalCorrespondence = (await env.DB.prepare('SELECT COUNT(*) as c FROM correspondence').first<{ c: number }>())?.c ?? 0;
        const totalCorrespondenceNotes = (
          await env.DB.prepare(
            authUser.role === 'admin'
              ? 'SELECT COUNT(*) as c FROM correspondence_notes'
              : 'SELECT COUNT(*) as c FROM correspondence_notes WHERE COALESCE(is_hidden, 0) = 0'
          ).first<{ c: number }>()
        )?.c ?? 0;
        const totalFacilities = (await env.DB.prepare('SELECT COUNT(*) as c FROM facilities').first<{ c: number }>())?.c ?? 0;
        const totalAgencies = (await env.DB.prepare('SELECT COUNT(*) as c FROM agencies').first<{ c: number }>())?.c ?? 0;
        const totalHabeas = (await env.DB.prepare('SELECT COUNT(*) as c FROM habeas').first<{ c: number }>())?.c ?? 0;

        // Custody status as of `asOf`
        const activeCustody = (await env.DB.prepare(`
          SELECT COUNT(DISTINCT dt.detainee_id) as c FROM detentions dt
          WHERE ${ACTIVE_DETENTION_SQL}
        `).bind(asOf, asOf).first<{ c: number }>())?.c ?? 0;

        const releasedCustody = (await env.DB.prepare(`
          SELECT COUNT(DISTINCT detainee_id) as c FROM detentions
          WHERE departure_date IS NOT NULL 
            AND TRIM(departure_date) != '' 
            AND LOWER(TRIM(departure_date)) NOT IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
            AND departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
            AND substr(departure_date, 1, 10) <= ?
        `).bind(asOf).first<{ c: number }>())?.c ?? 0;

        const penpalCount = (await env.DB.prepare(`
          SELECT COUNT(DISTINCT c.detainee_id) as c
          FROM correspondence c
          INNER JOIN detentions dt ON dt.detainee_id = c.detainee_id
          WHERE COALESCE(c.is_active, 1) = 1
            AND c.penpal IS NOT NULL
            AND TRIM(c.penpal) != ''
            AND LOWER(TRIM(c.penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0')
            AND ${ACTIVE_DETENTION_SQL}
        `).bind(asOf, asOf).first<{ c: number }>())?.c ?? 0;

        // Metric 1: Removed in last 6 calendar months ending at `asOf` (anchored to the 1st of the 6th month back,
        // i.e., 5 prior full months + current month-to-date, avoiding a tiny 1–3 day sliver in the earliest bar)
        const removedLast6MonthsRes = await env.DB.prepare(`
          SELECT COUNT(DISTINCT detainee_id) as c FROM detentions
          WHERE departure_date IS NOT NULL 
            AND TRIM(departure_date) != '' 
            AND LOWER(TRIM(departure_date)) NOT IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
            AND departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
            AND substr(departure_date, 1, 10) >= date(?, 'start of month', '-5 months')
            AND substr(departure_date, 1, 10) <= ?
        `).bind(asOf, asOf).first<{ c: number }>();
        const removedLast6Months = removedLast6MonthsRes?.c ?? 0;

        // Metric 1b: Removals broken down by month (6 calendar months ending at `asOf`)
        const removalsByMonthRaw = (await env.DB.prepare(`
          SELECT 
            substr(departure_date, 1, 7) as month,
            COUNT(DISTINCT detainee_id) as count
          FROM detentions
          WHERE departure_date IS NOT NULL 
            AND TRIM(departure_date) != '' 
            AND LOWER(TRIM(departure_date)) NOT IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
            AND departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
            AND substr(departure_date, 1, 10) >= date(?, 'start of month', '-5 months')
            AND substr(departure_date, 1, 10) <= ?
          GROUP BY month
          ORDER BY month ASC
        `).bind(asOf, asOf).all<{ month: string; count: number }>()).results || [];

        // Metric 2: Average new per day per month (6 calendar months ending at `asOf`)
        const intakeVelocityRaw = (await env.DB.prepare(`
          SELECT 
            substr(book_date_gcj, 1, 7) as month,
            COUNT(*) as total,
            COUNT(DISTINCT substr(book_date_gcj, 1, 10)) as active_days
          FROM detentions
          WHERE book_date_gcj IS NOT NULL 
            AND TRIM(book_date_gcj) != ''
            AND book_date_gcj GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
            AND substr(book_date_gcj, 1, 10) >= date(?, 'start of month', '-5 months')
            AND substr(book_date_gcj, 1, 10) <= ?
          GROUP BY month
          ORDER BY month ASC
        `).bind(asOf, asOf).all<{ month: string; total: number; active_days: number }>()).results || [];

        const intakeVelocity = intakeVelocityRaw.map(r => ({
          month: r.month,
          total: r.total,
          avgPerDay: Number(((r.total / Math.max(r.active_days || 1, 1))).toFixed(1))
        }));

        // Metric 3: Stats by age group (from normalized detainees — all & current in custody)
        const ageDistributionRaw = (await env.DB.prepare(`
          SELECT 
            ${buildAgeGroupCaseSql('age')} as age_group,
            COUNT(*) as count
          FROM detainees
          GROUP BY age_group
          ORDER BY 
            ${buildAgeGroupOrderSql('age_group')}
        `).all<{ age_group: string; count: number }>()).results || [];

        const totalAgeCount = ageDistributionRaw.reduce((acc, curr) => acc + curr.count, 0) || 1;
        const ageDistribution = ageDistributionRaw.map(r => ({
          group: r.age_group,
          count: r.count,
          percentage: Number(((r.count / totalAgeCount) * 100).toFixed(1))
        }));

        const ageDistributionCurrentRaw = (await env.DB.prepare(`
          SELECT 
            ${buildAgeGroupCaseSql('d.age')} as age_group,
            COUNT(DISTINCT d.id) as count
          FROM detainees d
          INNER JOIN detentions dt ON dt.detainee_id = d.id
          WHERE ${ACTIVE_DETENTION_SQL}
          GROUP BY age_group
          ORDER BY 
            ${buildAgeGroupOrderSql('age_group')}
        `).bind(asOf, asOf).all<{ age_group: string; count: number }>()).results || [];

        const totalAgeCurrentCount = ageDistributionCurrentRaw.reduce((acc, curr) => acc + curr.count, 0) || 1;
        const ageDistributionCurrent = ageDistributionCurrentRaw.map(r => ({
          group: r.age_group,
          count: r.count,
          percentage: Number(((r.count / totalAgeCurrentCount) * 100).toFixed(1))
        }));

        // Metric 4: Stats by origin (country from normalized detainees — all & current in custody, case-insensitive)
        const allCountriesRaw = (await env.DB.prepare(`
          SELECT 
            MIN(COALESCE(NULLIF(TRIM(country), ''), 'Unknown')) as country,
            COUNT(*) as count
          FROM detainees
          GROUP BY LOWER(COALESCE(NULLIF(TRIM(country), ''), 'Unknown'))
          ORDER BY count DESC
        `).all<{ country: string; count: number }>()).results || [];

        const totalOriginCount = allCountriesRaw.reduce((acc, curr) => acc + curr.count, 0) || 1;
        const originMapAll = allCountriesRaw.map(r => ({
          country: r.country,
          count: r.count,
          percentage: Number(((r.count / totalOriginCount) * 100).toFixed(1))
        }));

        const currentCountriesRaw = (await env.DB.prepare(`
          SELECT
            MIN(COALESCE(NULLIF(TRIM(d.country), ''), 'Unknown')) as country,
            COUNT(DISTINCT d.id) as count
          FROM detainees d
          INNER JOIN detentions dt ON dt.detainee_id = d.id
          WHERE ${ACTIVE_DETENTION_SQL}
          GROUP BY LOWER(COALESCE(NULLIF(TRIM(d.country), ''), 'Unknown'))
          ORDER BY count DESC
        `).bind(asOf, asOf).all<{ country: string; count: number }>()).results || [];

        const totalCurrentOriginCount = Math.max(
          activeCustody,
          currentCountriesRaw.reduce((acc, curr) => acc + curr.count, 0),
          1
        );
        const originMapCurrent = currentCountriesRaw.map(r => ({
          country: r.country,
          count: r.count,
          percentage: Number(((r.count / totalCurrentOriginCount) * 100).toFixed(1))
        }));

        const buildOriginDonut = (rows: { country: string; count: number }[], denom: number) => {
          const top5 = rows.slice(0, 5);
          const otherCount = rows.slice(5).reduce((acc, curr) => acc + curr.count, 0);
          const list = top5.map(r => ({
            country: r.country,
            count: r.count,
            percentage: Number(((r.count / denom) * 100).toFixed(1))
          }));
          if (otherCount > 0) {
            list.push({
              country: 'Other',
              count: otherCount,
              percentage: Number(((otherCount / denom) * 100).toFixed(1))
            });
          }
          return list;
        };

        const originDistribution = buildOriginDonut(allCountriesRaw, totalOriginCount);
        const originDistributionCurrent = buildOriginDonut(currentCountriesRaw, totalCurrentOriginCount);

        // Top countries (all & current in custody)
        const topCountries = allCountriesRaw.slice(0, 5);
        const topCountriesCurrent = currentCountriesRaw.slice(0, 5);

        // Top agencies (all & current in custody, case-insensitive)
        const topAgencies = (await env.DB.prepare(`
          SELECT MIN(COALESCE(NULLIF(TRIM(a.name), ''), 'Unknown')) as agency, COUNT(*) as count
          FROM detentions dt
          LEFT JOIN agencies a ON a.id = dt.delivering_agency
          GROUP BY LOWER(COALESCE(NULLIF(TRIM(a.name), ''), 'Unknown'))
          ORDER BY count DESC
          LIMIT 5
        `).all<{ agency: string; count: number }>()).results || [];

        const topAgenciesCurrent = (await env.DB.prepare(`
          SELECT MIN(COALESCE(NULLIF(TRIM(a.name), ''), 'Unknown')) as agency, COUNT(*) as count
          FROM detentions dt
          LEFT JOIN agencies a ON a.id = dt.delivering_agency
          WHERE ${ACTIVE_DETENTION_SQL}
          GROUP BY LOWER(COALESCE(NULLIF(TRIM(a.name), ''), 'Unknown'))
          ORDER BY count DESC
          LIMIT 5
        `).bind(asOf, asOf).all<{ agency: string; count: number }>()).results || [];

        // Sex breakdown (all & current in custody, case-insensitive)
        const sexDistribution = (await env.DB.prepare(`
          SELECT MIN(COALESCE(NULLIF(TRIM(sex), ''), 'Unknown')) as sex, COUNT(*) as count
          FROM detainees
          GROUP BY LOWER(COALESCE(NULLIF(TRIM(sex), ''), 'Unknown'))
          ORDER BY count DESC
        `).all<{ sex: string; count: number }>()).results || [];

        const sexDistributionCurrent = (await env.DB.prepare(`
          SELECT MIN(COALESCE(NULLIF(TRIM(d.sex), ''), 'Unknown')) as sex, COUNT(DISTINCT d.id) as count
          FROM detainees d
          INNER JOIN detentions dt ON dt.detainee_id = d.id
          WHERE ${ACTIVE_DETENTION_SQL}
          GROUP BY LOWER(COALESCE(NULLIF(TRIM(d.sex), ''), 'Unknown'))
          ORDER BY count DESC
        `).bind(asOf, asOf).all<{ sex: string; count: number }>()).results || [];

        // Tracked Home ("Here") Facility metadata (zero PII; daily rollups are admin-only via /api/admin/rollups/status)
        const homeFacilityRow = await env.DB.prepare(
          `SELECT id, name, max_capacity FROM facilities WHERE is_home = 1 LIMIT 1`
        ).first<{ id: number; name: string; max_capacity: number | null }>();
        const homeFacility = homeFacilityRow
          ? {
              id: Number(homeFacilityRow.id),
              name: homeFacilityRow.name,
              maxCapacity: homeFacilityRow.max_capacity != null ? Number(homeFacilityRow.max_capacity) : null,
            }
          : null;

        return new Response(JSON.stringify({
          asOfDate: asOf,
          homeFacility,
          totalDynamic,
          counts: {
            detainees: totalDetainees,
            detentions: totalDetentions,
            charges: totalCharges,
            legal_proceedings: totalLegal,
            correspondence: totalCorrespondence,
            correspondence_notes: totalCorrespondenceNotes,
            facilities: totalFacilities,
            agencies: totalAgencies,
            habeas: totalHabeas
          },
          currentCount: activeCustody,
          releasedCount: releasedCustody,
          withPenpalCount: penpalCount,
          removedLast6Months,
          removalsByMonth: removalsByMonthRaw,
          intakeVelocity,
          ageDistribution,
          ageDistributionCurrent,
          originDistribution,
          originDistributionCurrent,
          originMapAll,
          originMapCurrent,
          topCountries: topCountries.map(r => [r.country, r.count]),
          topCountriesCurrent: topCountriesCurrent.map(r => [r.country, r.count]),
          topAgencies: topAgencies.map(r => [r.agency, r.count]),
          topAgenciesCurrent: topAgenciesCurrent.map(r => [r.agency, r.count]),
          sexDistribution: sexDistribution.map(r => [r.sex, r.count]),
          sexDistributionCurrent: sexDistributionCurrent.map(r => [r.sex, r.count])
        }), { status: 200, headers: corsHeaders });
      }

      // 10-admin. Rollup Archive Health Status (Admin only — zero PII)
      if (path === '/api/admin/rollups/status' && method === 'GET') {
        if (authUser.role !== 'admin') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Administrator privileges required' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const [dailyRow, monthlyRow] = await Promise.all([
          env.DB.prepare(
            'SELECT COUNT(*) AS cnt, MIN(snapshot_date) AS oldest, MAX(snapshot_date) AS latest FROM aggregate_rollups'
          ).first<{ cnt: number; oldest: string | null; latest: string | null }>(),
          env.DB.prepare(
            'SELECT COUNT(*) AS cnt, MIN(month) AS oldest, MAX(month) AS latest FROM monthly_rollups'
          ).first<{ cnt: number; oldest: string | null; latest: string | null }>().catch(() => null),
        ]);

        return new Response(
          JSON.stringify({
            dailyCount: Number(dailyRow?.cnt || 0),
            oldestDaily: dailyRow?.oldest || null,
            latestDaily: dailyRow?.latest || null,
            monthlyCount: Number(monthlyRow?.cnt || 0),
            oldestMonth: monthlyRow?.oldest || null,
            latestMonth: monthlyRow?.latest || null,
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      // 10a. Advanced Analytics: Filter Options (Analyst & Admin only)
      if (path === '/api/analytics/options' && method === 'GET') {
        if (!canAccessAnalytics(authUser.role)) {
          return new Response(JSON.stringify({ error: 'Forbidden: Advanced Analytics requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }
        const options = await getAnalyticsFilterOptions(env.DB);
        return new Response(JSON.stringify(options), { status: 200, headers: corsHeaders });
      }

      // 10a2. Advanced Analytics: Cohort Summary, Pivot, LOS, Facility Flows, Legal & Charges (Analyst & Admin only)
      if (path === '/api/analytics/summary' && method === 'POST') {
        if (!canAccessAnalytics(authUser.role)) {
          return new Response(JSON.stringify({ error: 'Forbidden: Advanced Analytics requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }
        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES, true);
        const filter = body?.filter && typeof body.filter === 'object' ? body.filter : {};
        const rowDim: PivotDimension = ALLOWED_DIMENSIONS.has(body?.rowDim) ? body.rowDim : 'country';
        const colDim: PivotDimension = ALLOWED_DIMENSIONS.has(body?.colDim) ? body.colDim : 'judge_ordered';

        const summary = await runAnalyticsSummary(env.DB, filter, rowDim, colDim);
        return new Response(JSON.stringify(summary), { status: 200, headers: corsHeaders });
      }

      // 10a3. Advanced Analytics: Paginated Cohort Drill-Down (Analyst & Admin only)
      if (path === '/api/analytics/drilldown' && method === 'POST') {
        if (!canAccessAnalytics(authUser.role)) {
          return new Response(JSON.stringify({ error: 'Forbidden: Advanced Analytics drill-down requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }
        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES, true);
        const filter = body?.filter && typeof body.filter === 'object' ? body.filter : {};
        const slice = body?.slice && typeof body.slice === 'object' ? body.slice : {};
        const limit = Math.min(Math.max(1, Number(body?.limit) || 50), 200);
        const offset = Math.max(0, Number(body?.offset) || 0);
        const rawSortBy = typeof body?.sortBy === 'string' ? body.sortBy.trim() : '';
        const sortBy: AnalyticsDrilldownSortBy = ALLOWED_DRILLDOWN_SORT_FIELDS.has(rawSortBy as AnalyticsDrilldownSortBy)
          ? (rawSortBy as AnalyticsDrilldownSortBy)
          : 'book_date_gcj';
        const sortOrder: AnalyticsDrilldownSortOrder = body?.sortOrder === 'asc' ? 'asc' : 'desc';

        const drilldown = await runAnalyticsDrilldown(env.DB, filter, slice, limit, offset, sortBy, sortOrder, {
          isAdmin: authUser.role === 'admin',
        });

        return new Response(JSON.stringify(drilldown), { status: 200, headers: corsHeaders });
      }

      // 10a4. Advanced Analytics: Historical Census & Net-Flow Time Series (Analyst & Admin only)
      if (path === '/api/analytics/timeseries' && method === 'POST') {
        if (!canAccessAnalytics(authUser.role)) {
          return new Response(JSON.stringify({ error: 'Forbidden: Advanced Analytics time series requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }
        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES, true);
        const filter = body?.filter && typeof body.filter === 'object' ? body.filter : {};
        const startDate = typeof body?.startDate === 'string' ? body.startDate : undefined;
        const endDate = typeof body?.endDate === 'string' ? body.endDate : undefined;
        const granularity: TimeSeriesGranularity =
          body?.granularity === 'day' || body?.granularity === 'week' || body?.granularity === 'month'
            ? body.granularity
            : 'month';

        const result = await runAnalyticsTimeSeries(env.DB, filter, startDate, endDate, granularity);
        return new Response(JSON.stringify(result), { status: 200, headers: corsHeaders });
      }

      // 10a5. Advanced Analytics: Period-over-Period Comparison (Analyst & Admin only)
      if (path === '/api/analytics/compare' && method === 'POST') {
        if (!canAccessAnalytics(authUser.role)) {
          return new Response(JSON.stringify({ error: 'Forbidden: Advanced Analytics comparison requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }
        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES, true);
        const filter = body?.filter && typeof body.filter === 'object' ? body.filter : {};
        const periodA = body?.periodA && typeof body.periodA === 'object' ? body.periodA : undefined;
        const periodB = body?.periodB && typeof body.periodB === 'object' ? body.periodB : undefined;

        const result = await runAnalyticsPeriodCompare(env.DB, filter, periodA, periodB);
        return new Response(JSON.stringify(result), { status: 200, headers: corsHeaders });
      }

      // 10a6. Advanced Analytics: Module 6 Outreach, Penpal Groups, Freshness & Support Trends (Analyst & Admin only)
      if (path === '/api/analytics/outreach' && method === 'POST') {
        if (!canAccessAnalytics(authUser.role)) {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Outreach Analytics requires analyst or admin permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }
        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES, true);
        const filter = body?.filter && typeof body.filter === 'object' ? body.filter : {};
        const result = await runAnalyticsOutreach(env.DB, filter, { isAdmin: authUser.role === 'admin' });
        return new Response(JSON.stringify(result), { status: 200, headers: corsHeaders });
      }

      // 10a7. Advanced Analytics: Module 7 Aggregate Summary Export (PII-stripped, optional <5 suppression — Analyst & Admin only)
      if (path === '/api/analytics/export/aggregate' && method === 'POST') {
        if (!canAccessAnalytics(authUser.role)) {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Aggregate analytics export requires analyst or admin permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }
        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES, true);
        const filter = body?.filter && typeof body.filter === 'object' ? body.filter : {};
        const rowDim: PivotDimension = ALLOWED_DIMENSIONS.has(body?.rowDim) ? body.rowDim : 'country';
        const colDim: PivotDimension = ALLOWED_DIMENSIONS.has(body?.colDim) ? body.colDim : 'judge_ordered';
        const format: ExportFormat = body?.format === 'json' ? 'json' : 'csv';
        const suppressSmallCells = body?.suppressSmallCells !== false;

        const exp = await buildAggregateAnalyticsExport(env.DB, {
          filter,
          rowDim,
          colDim,
          format,
          suppressSmallCells,
        });

        await recordAuditLog(
          env.DB,
          authUser,
          'ANALYTICS_AGGREGATE_EXPORTED',
          null,
          {
            format,
            suppressSmallCells,
            rowDim,
            colDim,
            rowCount: exp.rowCount,
            asOfDate: exp.asOfDate,
          },
          request
        );

        return new Response(exp.content, {
          status: 200,
          headers: {
            ...corsHeaders,
            'Content-Type': exp.contentType,
            'Content-Disposition': `attachment; filename="${exp.filename}"`,
          },
        });
      }

      // 10a8. Advanced Analytics: Module 7 Filtered Cohort Export (Pseudonymized or Full Internal PII — Analyst & Admin only)
      if (path === '/api/analytics/export/cohort' && method === 'POST') {
        if (!canAccessAnalytics(authUser.role)) {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Cohort analytics export requires analyst or admin permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }
        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES, true);
        const filter = body?.filter && typeof body.filter === 'object' ? body.filter : {};
        const slice = body?.slice && typeof body.slice === 'object' ? body.slice : {};
        const format: ExportFormat = body?.format === 'json' ? 'json' : 'csv';
        const redactionMode: CohortRedactionMode = body?.redactionMode === 'full' ? 'full' : 'pseudonymized';
        const rawSortBy = typeof body?.sortBy === 'string' ? body.sortBy.trim() : '';
        const sortBy: AnalyticsDrilldownSortBy = ALLOWED_DRILLDOWN_SORT_FIELDS.has(rawSortBy as AnalyticsDrilldownSortBy)
          ? (rawSortBy as AnalyticsDrilldownSortBy)
          : 'book_date_gcj';
        const sortOrder: AnalyticsDrilldownSortOrder = body?.sortOrder === 'asc' ? 'asc' : 'desc';
        const reason =
          typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) || null : null;

        const exp = await buildCohortAnalyticsExport(env.DB, {
          filter,
          slice,
          format,
          redactionMode,
          sortBy,
          sortOrder,
          isAdmin: authUser.role === 'admin',
        });

        await recordAuditLog(
          env.DB,
          authUser,
          redactionMode === 'pseudonymized' ? 'ANALYTICS_PSEUDONYMIZED_EXPORTED' : 'ANALYTICS_COHORT_EXPORTED',
          null,
          {
            format,
            redactionMode,
            rowCount: exp.rowCount,
            totalMatching: exp.totalMatching,
            truncated: exp.truncated,
            asOfDate: exp.asOfDate,
            reason,
          },
          request
        );

        return new Response(exp.content, {
          status: 200,
          headers: {
            ...corsHeaders,
            'Content-Type': exp.contentType,
            'Content-Disposition': `attachment; filename="${exp.filename}"`,
            'X-Export-Row-Count': String(exp.rowCount),
            'X-Export-Truncated': exp.truncated ? 'true' : 'false',
          },
        });
      }

      // ======================================================================
      // Penpal Coordination Endpoints (penpal_coordinator | analyst | admin)
      // ======================================================================

      // ======================================================================
      // Penpal Groups (color-themed groups linking penpals and penpal coordinators)
      // - Read: any non-viewer (admin/analyst: all groups; coordinator/penpal: only groups they belong to; penpals never see the member list)
      // - Manage (create / edit / delete / assign members): admin | analyst — all mutations audited
      // ======================================================================
      if (path === '/api/penpal-groups' || path.startsWith('/api/penpal-groups/')) {
        if (authUser.role === 'viewer') {
          return new Response(JSON.stringify({ error: 'Forbidden: Viewers cannot access penpal groups' }), { status: 403, headers: corsHeaders });
        }
        const isGroupManager = authUser.role === 'admin' || authUser.role === 'analyst';
        const groupRoute = path.match(/^\/api\/penpal-groups(?:\/(\d+)(?:\/(members)(?:\/([^/]+))?)?)?\/?$/);
        if (!groupRoute) {
          return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: corsHeaders });
        }
        const groupIdParam = groupRoute[1] ? Number(groupRoute[1]) : null;
        const isMembersRoute = groupRoute[2] === 'members';
        let memberIdParam: string | null = null;
        if (groupRoute[3]) {
          try {
            memberIdParam = decodeURIComponent(groupRoute[3]);
          } catch {
            return new Response(JSON.stringify({ error: 'Invalid member ID encoding' }), { status: 400, headers: corsHeaders });
          }
        }

        if (path.replace(/\/$/, '') === '/api/penpal-groups' && method === 'GET') {
          const groupsRes = isGroupManager
            ? await env.DB.prepare('SELECT id, name, color, created_at FROM penpal_groups ORDER BY LOWER(name) ASC').all<any>()
            : await env.DB.prepare(
                `SELECT g.id, g.name, g.color, g.created_at FROM penpal_groups g
                 WHERE g.id IN (SELECT group_id FROM penpal_group_members WHERE user_id = ?)
                 ORDER BY LOWER(g.name) ASC`
              ).bind(authUser.id).all<any>();
          const groupRows = groupsRes.results || [];
          const ids = groupRows.map((g: any) => g.id);
          // Penpals only see their own group's name and color — skip member query completely (no roster or headcount disclosure)
          let memberRows: any[] = [];
          if (ids.length > 0 && authUser.role !== 'penpal') {
            const placeholders = ids.map(() => '?').join(',');
            const activeOnlySql = isGroupManager ? '' : "AND COALESCE(u.status, 'active') = 'active'";
            const memRes = await env.DB.prepare(
              `SELECT gm.group_id, u.id AS user_id, u.name, u.email, u.role, COALESCE(u.status, 'active') AS status
               FROM penpal_group_members gm JOIN user u ON u.id = gm.user_id
               WHERE gm.group_id IN (${placeholders}) ${activeOnlySql}
               ORDER BY CASE WHEN u.role = 'penpal_coordinator' THEN 0 ELSE 1 END, LOWER(COALESCE(u.name, u.email)) ASC`
            ).bind(...ids).all<any>();
            memberRows = memRes.results || [];
          }
          const groups = groupRows.map((g: any) => {
            if (authUser.role === 'penpal') {
              return {
                id: g.id,
                name: g.name,
                color: g.color,
                createdAt: g.created_at,
                memberCount: 0,
                members: []
              };
            }
            const members = memberRows.filter((m) => m.group_id === g.id);
            return {
              id: g.id,
              name: g.name,
              color: g.color,
              createdAt: g.created_at,
              memberCount: members.length,
              members: members.map((m) => ({ userId: m.user_id, name: m.name || m.email, email: m.email, role: m.role, status: m.status }))
            };
          });
          return new Response(JSON.stringify({ groups, colors: PENPAL_GROUP_COLORS, canManage: isGroupManager }), { status: 200, headers: corsHeaders });
        }

        if (!isGroupManager) {
          return new Response(JSON.stringify({ error: 'Forbidden: Managing penpal groups requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        // Create group
        if (groupIdParam === null && method === 'POST') {
          const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
          const name = sanitizeGroupName(body?.name);
          if (name.error) return new Response(JSON.stringify({ error: name.error }), { status: 400, headers: corsHeaders });
          const color = body?.color ?? 'blue';
          if (!isValidGroupColor(color)) {
            return new Response(JSON.stringify({ error: `Invalid color. Must be one of: ${PENPAL_GROUP_COLORS.join(', ')}` }), { status: 400, headers: corsHeaders });
          }
          let newId: number;
          try {
            const ins = await env.DB.prepare('INSERT INTO penpal_groups (name, color, created_by_user_id) VALUES (?, ?, ?)').bind(name.value, color, authUser.id).run();
            newId = Number((ins as any).meta?.last_row_id);
          } catch (err: any) {
            if (String(err?.message || '').toUpperCase().includes('UNIQUE')) {
              return new Response(JSON.stringify({ error: 'A group with that name already exists' }), { status: 409, headers: corsHeaders });
            }
            throw err;
          }
          await recordAuditLog(env.DB, authUser, 'PENPAL_GROUP_CREATED', String(newId), { name: name.value, color }, request);
          return new Response(JSON.stringify({ success: true, group: { id: newId, name: name.value, color } }), { status: 201, headers: corsHeaders });
        }

        if (groupIdParam === null) {
          return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405, headers: corsHeaders });
        }

        const group = await env.DB.prepare('SELECT id, name, color FROM penpal_groups WHERE id = ?').bind(groupIdParam).first<{ id: number; name: string; color: string }>();
        if (!group) return new Response(JSON.stringify({ error: 'Group not found' }), { status: 404, headers: corsHeaders });

        // Edit group (name / color)
        if (!isMembersRoute && (method === 'PATCH' || method === 'PUT')) {
          const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
          let nextName = group.name;
          let nextColor = group.color;
          if (body?.name !== undefined) {
            const name = sanitizeGroupName(body.name);
            if (name.error) return new Response(JSON.stringify({ error: name.error }), { status: 400, headers: corsHeaders });
            nextName = name.value!;
          }
          if (body?.color !== undefined) {
            if (!isValidGroupColor(body.color)) {
              return new Response(JSON.stringify({ error: `Invalid color. Must be one of: ${PENPAL_GROUP_COLORS.join(', ')}` }), { status: 400, headers: corsHeaders });
            }
            nextColor = body.color;
          }
          try {
            await env.DB.prepare('UPDATE penpal_groups SET name = ?, color = ? WHERE id = ?').bind(nextName, nextColor, group.id).run();
          } catch (err: any) {
            if (String(err?.message || '').toUpperCase().includes('UNIQUE')) {
              return new Response(JSON.stringify({ error: 'A group with that name already exists' }), { status: 409, headers: corsHeaders });
            }
            throw err;
          }
          await recordAuditLog(env.DB, authUser, 'PENPAL_GROUP_UPDATED', String(group.id), { before: { name: group.name, color: group.color }, after: { name: nextName, color: nextColor } }, request);
          return new Response(JSON.stringify({ success: true, group: { id: group.id, name: nextName, color: nextColor } }), { status: 200, headers: corsHeaders });
        }

        // Delete group atomically (memberships removed; matches and notes are untouched)
        if (!isMembersRoute && method === 'DELETE') {
          const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM penpal_group_members WHERE group_id = ?').bind(group.id).first<{ c: number }>();
          await env.DB.batch([
            env.DB.prepare('DELETE FROM penpal_group_members WHERE group_id = ?').bind(group.id),
            env.DB.prepare('DELETE FROM penpal_groups WHERE id = ?').bind(group.id),
          ]);
          await recordAuditLog(env.DB, authUser, 'PENPAL_GROUP_DELETED', String(group.id), { name: group.name, color: group.color, removedMembers: Number(countRow?.c || 0) }, request);
          return new Response(JSON.stringify({ success: true }), { status: 200, headers: corsHeaders });
        }

        // Add member atomically (a penpal moves out of any previous group; coordinators may be in several)
        if (isMembersRoute && memberIdParam === null && method === 'POST') {
          const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
          const userId = typeof body?.userId === 'string' ? body.userId.trim() : '';
          if (!userId) return new Response(JSON.stringify({ error: 'userId is required' }), { status: 400, headers: corsHeaders });
          const target = await env.DB.prepare("SELECT id, name, email, role, COALESCE(status, 'active') AS status FROM user WHERE id = ?").bind(userId).first<{ id: string; name: string | null; email: string; role: string; status: string }>();
          if (!target) return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
          if (!isGroupEligibleRole(target.role)) {
            return new Response(JSON.stringify({ error: 'Only penpal and penpal_coordinator accounts can belong to a group' }), { status: 400, headers: corsHeaders });
          }
          if (target.status !== 'active') {
            return new Response(JSON.stringify({ error: 'Cannot add a suspended user to a group' }), { status: 400, headers: corsHeaders });
          }
          let movedFrom: number[] = [];
          const batchStmts: D1PreparedStatement[] = [];
          if (target.role === 'penpal') {
            const prev = await env.DB.prepare('SELECT group_id FROM penpal_group_members WHERE user_id = ? AND group_id != ?').bind(userId, group.id).all<{ group_id: number }>();
            movedFrom = (prev.results || []).map((r) => Number(r.group_id));
            // Always delete any other group memberships inside the same atomic batch to prevent concurrent multi-group races
            batchStmts.push(env.DB.prepare('DELETE FROM penpal_group_members WHERE user_id = ? AND group_id != ?').bind(userId, group.id));
          }
          batchStmts.push(env.DB.prepare('INSERT OR IGNORE INTO penpal_group_members (group_id, user_id, added_by_user_id) VALUES (?, ?, ?)').bind(group.id, userId, authUser.id));
          await env.DB.batch(batchStmts);
          await recordAuditLog(env.DB, authUser, 'PENPAL_GROUP_MEMBER_ADDED', String(group.id), { groupName: group.name, userId, userEmail: target.email, userRole: target.role, ...(movedFrom.length > 0 ? { movedFromGroupIds: movedFrom } : {}) }, request);
          return new Response(JSON.stringify({ success: true, movedFromGroupIds: movedFrom }), { status: 200, headers: corsHeaders });
        }

        // Remove member
        if (isMembersRoute && memberIdParam !== null && method === 'DELETE') {
          const target = await env.DB.prepare('SELECT email, role FROM user WHERE id = ?').bind(memberIdParam).first<{ email: string; role: string }>();
          const res = await env.DB.prepare('DELETE FROM penpal_group_members WHERE group_id = ? AND user_id = ?').bind(group.id, memberIdParam).run();
          if (!Number((res as any).meta?.changes || 0)) {
            return new Response(JSON.stringify({ error: 'Member not found in group' }), { status: 404, headers: corsHeaders });
          }
          await recordAuditLog(env.DB, authUser, 'PENPAL_GROUP_MEMBER_REMOVED', String(group.id), {
            groupName: group.name,
            userId: memberIdParam,
            ...(target?.email ? { userEmail: target.email } : {}),
            ...(target?.role ? { userRole: target.role } : {}),
          }, request);
          return new Response(JSON.stringify({ success: true }), { status: 200, headers: corsHeaders });
        }

        return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405, headers: corsHeaders });
      }

      // 10a6. Penpal Volunteers Directory, Legacy Unlinked Names & Summary Counts
      if (path === '/api/penpals/volunteers' && method === 'GET') {
        if (!canManagePenpals(authUser.role)) {
          return new Response(JSON.stringify({ error: 'Forbidden: Penpal coordination requires penpal_coordinator, analyst, or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        const today = new Date().toISOString().split('T')[0];

        const isScopedCoordinator = authUser.role === 'penpal_coordinator';
        const coordScopeUserSql = isScopedCoordinator ? `AND u.id IN ${COORD_GROUP_MEMBERS_SQL}` : '';
        const groupIdsSubquery = isScopedCoordinator
          ? `(SELECT GROUP_CONCAT(gm.group_id) FROM penpal_group_members gm WHERE gm.user_id = u.id AND gm.group_id IN (SELECT gm1.group_id FROM penpal_group_members gm1 WHERE gm1.user_id = ?)) as groupIds`
          : `(SELECT GROUP_CONCAT(gm.group_id) FROM penpal_group_members gm WHERE gm.user_id = u.id) as groupIds`;
        const volunteersStmt = env.DB.prepare(`
          SELECT
            u.id,
            u.name,
            u.email,
            u.role,
            u.createdAt,
            ${groupIdsSubquery},
            (SELECT COUNT(DISTINCT cp.detainee_id) FROM correspondence cp WHERE cp.penpal_user_id = u.id AND COALESCE(cp.is_active, 1) = 1) as activeMatches,
            (SELECT COUNT(DISTINCT cp.detainee_id) FROM correspondence cp WHERE cp.penpal_user_id = u.id) as totalMatches
          FROM user u
          WHERE COALESCE(u.status, 'active') = 'active'
            AND u.role != 'viewer'
            ${coordScopeUserSql}
          ORDER BY CASE WHEN u.role = 'penpal' THEN 0 ELSE 1 END ASC, LOWER(COALESCE(u.name, u.email)) ASC;
        `).bind(...(isScopedCoordinator ? [authUser.id, authUser.id] : []));

        // Run independent directory/KPI queries in parallel; scoped coordinators skip global legacy & duplicate custody scans.
        const [volunteersRes, unlinkedRes, inCustodyTotalRow, inCustodyWithPenpalRow, unlinkedActiveRow] = await Promise.all([
          volunteersStmt.all(),
          isScopedCoordinator
            ? Promise.resolve({ results: [] as any[] })
            : env.DB.prepare(`
                SELECT
                  TRIM(cp.penpal) as penpalName,
                  SUM(CASE WHEN COALESCE(cp.is_active, 1) = 1 THEN 1 ELSE 0 END) as activeCount,
                  COUNT(*) as totalCount
                FROM correspondence cp
                WHERE cp.penpal_user_id IS NULL AND ${VALID_PENPAL_NAME_SQL}
                GROUP BY LOWER(TRIM(cp.penpal))
                ORDER BY activeCount DESC, totalCount DESC, penpalName ASC;
              `).all(),
          isScopedCoordinator
            ? Promise.resolve(null)
            : env.DB.prepare(`
                SELECT COUNT(DISTINCT dt.detainee_id) as c
                FROM detentions dt
                WHERE ${ACTIVE_CUSTODY_DETENTION_SQL}
              `).bind(today, today).first<{ c: number }>(),
          env.DB.prepare(`
            SELECT COUNT(DISTINCT dt.detainee_id) as c
            FROM detentions dt
            WHERE ${ACTIVE_CUSTODY_DETENTION_SQL}
              AND EXISTS (
                SELECT 1 FROM correspondence cp
                WHERE cp.detainee_id = dt.detainee_id
                  AND COALESCE(cp.is_active, 1) = 1
                  AND ${VALID_PENPAL_NAME_SQL}
              )
              ${isScopedCoordinator ? `AND ${coordinatorDetaineeScopeSql('dt.detainee_id')}` : ''}
          `).bind(today, today, ...(isScopedCoordinator ? [authUser.id] : [])).first<{ c: number }>(),
          isScopedCoordinator
            ? Promise.resolve(null)
            : env.DB.prepare(`
                SELECT COUNT(*) as c
                FROM correspondence cp
                WHERE cp.penpal_user_id IS NULL
                  AND COALESCE(cp.is_active, 1) = 1
                  AND ${VALID_PENPAL_NAME_SQL}
              `).first<{ c: number }>(),
        ]);

        const inCustodyWithPenpal = inCustodyWithPenpalRow?.c ?? 0;
        const inCustodyTotal = isScopedCoordinator ? inCustodyWithPenpal : (inCustodyTotalRow?.c ?? 0);
        const unlinkedActiveCount = unlinkedActiveRow?.c ?? 0;

        const volunteers = (volunteersRes.results || []).map((v: any) => ({
          id: v.id,
          name: v.name || v.email,
          email: v.email,
          role: v.role || 'viewer',
          groupIds: v.groupIds ? String(v.groupIds).split(',').map((g: string) => Number(g)).filter((g: number) => Number.isFinite(g)) : [],
          activeMatches: Number(v.activeMatches || 0),
          totalMatches: Number(v.totalMatches || 0),
          createdAt: v.createdAt ? new Date(Number(v.createdAt)).toISOString() : null
        }));

        const unlinkedNames = (unlinkedRes.results || []).map((r: any) => ({
          penpalName: r.penpalName,
          activeCount: Number(r.activeCount || 0),
          totalCount: Number(r.totalCount || 0)
        }));

        const participatingVolunteerCount = volunteers.filter((v: any) => v.role === 'penpal' || v.activeMatches > 0).length;

        return new Response(JSON.stringify({
          volunteers,
          unlinkedNames,
          summary: {
            inCustodyTotal,
            inCustodyWithPenpal,
            inCustodyUnassigned: Math.max(0, inCustodyTotal - inCustodyWithPenpal),
            activeVolunteerCount: participatingVolunteerCount,
            unlinkedActiveCount
          }
        }), { status: 200, headers: corsHeaders });
      }

      // 10a7. Batch-Link Legacy Free-Text Penpal Name to a Registered Penpal User Account
      if (path === '/api/penpals/link-legacy' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Linking legacy penpal names requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const penpalName = typeof body?.penpalName === 'string' ? body.penpalName.trim() : '';
        const penpalUserId = typeof body?.penpalUserId === 'string' ? body.penpalUserId.trim() : '';
        const includeHistory = body?.includeHistory !== false;

        if (!penpalName || !penpalUserId) {
          return new Response(JSON.stringify({ error: 'penpalName and penpalUserId are required' }), { status: 400, headers: corsHeaders });
        }

        const targetUser = await env.DB.prepare(
          "SELECT id, name, email, role, COALESCE(status, 'active') as status FROM user WHERE id = ?"
        ).bind(penpalUserId).first<{ id: string; name: string | null; email: string; role: string; status: string }>();

        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'Target penpal user not found' }), { status: 404, headers: corsHeaders });
        }
        if (targetUser.status !== 'active' || targetUser.role === 'viewer') {
          return new Response(JSON.stringify({ error: 'Target account must be an active penpal, coordinator, analyst, or admin account' }), { status: 400, headers: corsHeaders });
        }

        const displayName = (targetUser.name && targetUser.name.trim()) ? targetUser.name.trim() : targetUser.email;
        const activeFilterSql = includeHistory ? '' : ' AND COALESCE(is_active, 1) = 1';
        const updateRes = await env.DB.prepare(
          `UPDATE correspondence
           SET penpal_user_id = ?, penpal = ?
           WHERE penpal_user_id IS NULL
             AND LOWER(TRIM(penpal)) = LOWER(TRIM(?))${activeFilterSql}`
        ).bind(targetUser.id, displayName, penpalName).run();

        const updatedRows = updateRes.meta?.changes ?? 0;

        await recordAuditLog(
          env.DB,
          authUser,
          'PENPAL_ACCOUNT_LINKED',
          targetUser.id,
          {
            legacyPenpalName: penpalName,
            linkedUserEmail: targetUser.email,
            linkedDisplayName: displayName,
            includeHistory,
            updatedRows
          },
          request
        );

        return new Response(JSON.stringify({
          success: true,
          updatedRows,
          linkedDisplayName: displayName
        }), { status: 200, headers: corsHeaders });
      }

      // 10a8. Scoped Penpal / Mailing Roster CSV Export (penpal_coordinator | analyst | admin — strictly audited)
      if (path === '/api/penpals/export' && method === 'POST') {
        if (!canManagePenpals(authUser.role)) {
          return new Response(JSON.stringify({ error: 'Forbidden: Penpal roster export requires penpal_coordinator, analyst, or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES, true);
        const isScopedCoordinator = authUser.role === 'penpal_coordinator';
        let scope = typeof body?.scope === 'string' ? body.scope.trim() : 'active_matches';
        // Scoped coordinators can only export matches within their own group(s)
        if (isScopedCoordinator && scope !== 'all_matches') scope = 'active_matches';
        const penpalUserId = typeof body?.penpalUserId === 'string' ? body.penpalUserId.trim() : '';
        const rawExportGroupId = body?.groupId !== undefined && body?.groupId !== null ? String(body.groupId).trim() : '';
        const exportGroupId = /^\d+$/.test(rawExportGroupId) && Number(rawExportGroupId) > 0 ? Number(rawExportGroupId) : null;
        const today = new Date().toISOString().split('T')[0];

        const whereParts: string[] = [];
        const params: any[] = [];

        if (scope === 'unassigned_in_custody') {
          whereParts.push(`dt.id IS NOT NULL AND ${ACTIVE_CUSTODY_DETENTION_SQL}`);
          params.push(today, today);
          whereParts.push(`NOT EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND ${VALID_PENPAL_NAME_SQL})`);
        } else if (scope === 'all_in_custody') {
          whereParts.push(`dt.id IS NOT NULL AND ${ACTIVE_CUSTODY_DETENTION_SQL}`);
          params.push(today, today);
        } else if (scope === 'all_matches') {
          whereParts.push(`EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND ${VALID_PENPAL_NAME_SQL})`);
        } else {
          // Default: active_matches (currently in custody with an active penpal)
          whereParts.push(`dt.id IS NOT NULL AND ${ACTIVE_CUSTODY_DETENTION_SQL}`);
          params.push(today, today);
          whereParts.push(`EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND ${VALID_PENPAL_NAME_SQL})`);
        }

        if (penpalUserId) {
          whereParts.push(`EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND cp.penpal_user_id = ?)`);
          params.push(penpalUserId);
        }
        if (exportGroupId !== null) {
          if (isScopedCoordinator) {
            whereParts.push(`d.id IN (SELECT cp_g.detainee_id FROM correspondence cp_g INNER JOIN penpal_group_members gm_f ON gm_f.user_id = cp_g.penpal_user_id INNER JOIN penpal_group_members gm_self ON gm_self.group_id = gm_f.group_id AND gm_self.user_id = ? WHERE cp_g.detainee_id IS NOT NULL AND COALESCE(cp_g.is_active, 1) = 1 AND gm_f.group_id = ?)`);
            params.push(authUser.id, exportGroupId);
          } else {
            whereParts.push(`d.id IN (SELECT cp_g.detainee_id FROM correspondence cp_g INNER JOIN penpal_group_members gm_f ON gm_f.user_id = cp_g.penpal_user_id WHERE cp_g.detainee_id IS NOT NULL AND COALESCE(cp_g.is_active, 1) = 1 AND gm_f.group_id = ?)`);
            params.push(exportGroupId);
          }
        }
        if (isScopedCoordinator) {
          whereParts.push(coordinatorDetaineeScopeSql('d.id'));
          params.push(authUser.id);
        }

        const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
        const exportSelectParams: any[] = isScopedCoordinator ? [authUser.id] : [];
        const penpalGroupColSql = isScopedCoordinator
          ? `(SELECT GROUP_CONCAT(g.name, ', ') FROM penpal_groups g INNER JOIN penpal_group_members gm ON gm.group_id = g.id INNER JOIN penpal_group_members gm_self ON gm_self.group_id = g.id AND gm_self.user_id = ? WHERE gm.user_id = (SELECT cp.penpal_user_id FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 ORDER BY cp.id DESC LIMIT 1)) as penpal_group`
          : `(SELECT GROUP_CONCAT(g.name, ', ') FROM penpal_groups g INNER JOIN penpal_group_members gm ON gm.group_id = g.id WHERE gm.user_id = (SELECT cp.penpal_user_id FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 ORDER BY cp.id DESC LIMIT 1)) as penpal_group`;
        const rowsRes = await env.DB.prepare(`
          SELECT
            d.name,
            dt.jacket_number,
            d.ice_case_number,
            d.country,
            d.sex,
            d.age,
            dt.cell,
            dt.book_date_gcj,
            dt.departure_date,
            f_from.name as came_from,
            dt.came_from_note,
            f_to.name as sent_to,
            dt.exit_outcome,
            dt.sent_to_note,
            (SELECT cp.penpal FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND ${VALID_PENPAL_NAME_SQL} ORDER BY cp.id DESC LIMIT 1) as penpal,
            (SELECT u.email FROM correspondence cp LEFT JOIN user u ON u.id = cp.penpal_user_id WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 ORDER BY cp.id DESC LIMIT 1) as penpal_email,
            ${penpalGroupColSql},
            (SELECT cp.loc_note FROM correspondence cp WHERE cp.detainee_id = d.id AND cp.loc_note IS NOT NULL AND TRIM(cp.loc_note) != '' ORDER BY COALESCE(cp.is_active, 1) DESC, cp.id DESC LIMIT 1) as loc_note,
            (SELECT cp.assigned_at FROM correspondence cp WHERE cp.detainee_id = d.id AND COALESCE(cp.is_active, 1) = 1 AND ${VALID_PENPAL_NAME_SQL} ORDER BY cp.id DESC LIMIT 1) as assigned_at
          FROM detainees d
          LEFT JOIN detentions dt ON dt.detainee_id = d.id AND dt.id = (
            SELECT id FROM detentions WHERE detainee_id = d.id ORDER BY book_date_gcj DESC LIMIT 1
          )
          LEFT JOIN facilities f_from ON f_from.id = dt.came_from
          LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
          ${whereSql}
          ORDER BY COALESCE(d.name, '') ASC
          LIMIT 10000;
        `).bind(...exportSelectParams, ...params).all();

        const rows = rowsRes.results || [];
        const headers = [
          'Name',
          'Jacket #',
          'ICE Case #',
          'Country',
          'Sex',
          'Age',
          'Cell',
          'Book Date',
          'Departure Date',
          'Came From',
          'Came From Note',
          'Exit Outcome',
          'Sent To',
          'Sent To Note',
          'Active Penpal',
          'Penpal Email',
          'Penpal Group',
          'LocNote / Fmr. Penpal',
          'Assigned At'
        ];
        const lines = [
          headers.map(escapeCsvCell).join(','),
          ...rows.map((r: any) =>
            [
              r.name,
              r.jacket_number,
              r.ice_case_number,
              r.country,
              r.sex,
              r.age,
              r.cell,
              r.book_date_gcj,
              (!r.departure_date || ['present', 'today', 'ongoing', 'in custody', 'active', 'current'].includes(String(r.departure_date).trim().toLowerCase()))
                ? 'In Custody'
                : r.departure_date,
              r.came_from,
              r.came_from_note,
              r.exit_outcome,
              r.sent_to,
              r.sent_to_note,
              r.penpal,
              r.penpal_email,
              r.penpal_group,
              r.loc_note,
              r.assigned_at
            ].map(escapeCsvCell).join(',')
          )
        ];

        const csv = lines.join('\r\n');
        const filename = `aildata_penpals_${scope}_${today}.csv`;

        await recordAuditLog(
          env.DB,
          authUser,
          'PENPAL_ROSTER_EXPORTED',
          null,
          {
            scope,
            penpalUserId: penpalUserId || null,
            groupId: exportGroupId,
            rowCount: rows.length,
            filename
          },
          request
        );

        return new Response(JSON.stringify({
          success: true,
          filename,
          rowCount: rows.length,
          csv
        }), { status: 200, headers: corsHeaders });
      }

      // ======================================================================
      // Destination & Facility Curation Endpoints (Analyst | Admin)
      // - Canonical facility list (autocomplete), unmapped triage, aliases, merge & legacy outcome conversion
      // ======================================================================
      if (path === '/api/facilities' && method === 'GET') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Listing canonical facilities requires analyst or admin permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const [facRes, aliasRes] = await Promise.all([
          env.DB.prepare(
            'SELECT id, name, max_capacity, COALESCE(is_home, 0) AS is_home FROM facilities ORDER BY COALESCE(is_home, 0) DESC, LOWER(name) ASC, id ASC'
          ).all<{ id: number; name: string; max_capacity: number | null; is_home: number }>(),
          env.DB.prepare('SELECT facility_id, alias_norm FROM facility_aliases ORDER BY alias_norm ASC')
            .all<{ facility_id: number; alias_norm: string }>()
            .catch(() => ({ results: [] as Array<{ facility_id: number; alias_norm: string }> })),
        ]);

        const aliasesByFac = new Map<number, string[]>();
        for (const a of aliasRes.results || []) {
          const list = aliasesByFac.get(a.facility_id) || [];
          list.push(a.alias_norm);
          aliasesByFac.set(a.facility_id, list);
        }

        const facilities = (facRes.results || []).map(f => ({
          id: Number(f.id),
          name: f.name,
          maxCapacity: f.max_capacity != null ? Number(f.max_capacity) : null,
          isHome: Number(f.is_home || 0) === 1,
          aliases: aliasesByFac.get(Number(f.id)) || [],
        }));

        return new Response(JSON.stringify({ facilities }), { status: 200, headers: corsHeaders });
      }

      if (path === '/api/facilities/unmapped' && method === 'GET') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Managing facilities requires analyst or admin permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const limit = parseBoundedInt(url.searchParams.get('limit'), 100, 1, 200);
        const offset = parseBoundedInt(url.searchParams.get('offset'), 0, 0, 1000000);
        const searchParam = url.searchParams.get('search')?.toLowerCase().trim() || '';

        const unmappedWhereParts = [
          'sent_to IS NULL',
          "(exit_outcome IS NULL OR TRIM(exit_outcome) = '')",
          "sent_to_note IS NOT NULL AND TRIM(sent_to_note) != ''",
        ];
        const unmappedParams: any[] = [];
        if (searchParam) {
          unmappedWhereParts.push("LOWER(TRIM(sent_to_note)) LIKE ?");
          unmappedParams.push(`%${searchParam}%`);
        }
        const unmappedWhereSql = `WHERE ${unmappedWhereParts.join(' AND ')}`;

        const unmappedOriginWhereParts = [
          'came_from IS NULL',
          'COALESCE(came_from_note_reviewed, 0) = 0',
          "came_from_note IS NOT NULL AND TRIM(came_from_note) != ''",
        ];
        const unmappedOriginParams: any[] = [];
        if (searchParam) {
          unmappedOriginWhereParts.push("LOWER(TRIM(came_from_note)) LIKE ?");
          unmappedOriginParams.push(`%${searchParam}%`);
        }
        const unmappedOriginWhereSql = `WHERE ${unmappedOriginWhereParts.join(' AND ')}`;

        const [unmappedRes, totalsRow, unmappedOriginsRes, originTotalsRow, facilitiesRes] = await Promise.all([
          env.DB.prepare(`
            SELECT
              MIN(TRIM(sent_to_note)) AS rawText,
              LOWER(TRIM(sent_to_note)) AS normText,
              COUNT(*) AS stayCount,
              COUNT(DISTINCT detainee_id) AS detaineeCount
            FROM detentions
            ${unmappedWhereSql}
            GROUP BY LOWER(TRIM(sent_to_note))
            ORDER BY stayCount DESC, rawText ASC
            LIMIT ? OFFSET ?
          `).bind(...unmappedParams, limit, offset).all<any>(),
          env.DB.prepare(`
            SELECT
              COUNT(*) AS totalUnmappedStays,
              COUNT(DISTINCT LOWER(TRIM(sent_to_note))) AS totalDistinctUnmapped
            FROM detentions
            WHERE sent_to IS NULL
              AND (exit_outcome IS NULL OR TRIM(exit_outcome) = '')
              AND sent_to_note IS NOT NULL
              AND TRIM(sent_to_note) != ''
          `).first<{ totalUnmappedStays: number; totalDistinctUnmapped: number }>(),
          env.DB.prepare(`
            SELECT
              MIN(TRIM(came_from_note)) AS rawText,
              LOWER(TRIM(came_from_note)) AS normText,
              COUNT(*) AS stayCount,
              COUNT(DISTINCT detainee_id) AS detaineeCount
            FROM detentions
            ${unmappedOriginWhereSql}
            GROUP BY LOWER(TRIM(came_from_note))
            ORDER BY stayCount DESC, rawText ASC
            LIMIT ? OFFSET ?
          `).bind(...unmappedOriginParams, limit, offset).all<any>(),
          env.DB.prepare(`
            SELECT
              COUNT(*) AS totalUnmappedOriginStays,
              COUNT(DISTINCT LOWER(TRIM(came_from_note))) AS totalDistinctUnmappedOrigins
            FROM detentions
            WHERE came_from IS NULL
              AND COALESCE(came_from_note_reviewed, 0) = 0
              AND came_from_note IS NOT NULL
              AND TRIM(came_from_note) != ''
          `).first<{ totalUnmappedOriginStays: number; totalDistinctUnmappedOrigins: number }>(),
          env.DB.prepare(`
            SELECT
              f.id,
              f.name,
              f.max_capacity,
              COALESCE(f.is_home, 0) AS is_home,
              COALESCE(cf.c, 0) AS cameFromCount,
              COALESCE(st.c, 0) AS sentToCount,
              COALESCE(al.aliases, '') AS aliases
            FROM facilities f
            LEFT JOIN (SELECT came_from AS fid, COUNT(*) AS c FROM detentions WHERE came_from IS NOT NULL GROUP BY came_from) cf ON cf.fid = f.id
            LEFT JOIN (SELECT sent_to AS fid, COUNT(*) AS c FROM detentions WHERE sent_to IS NOT NULL GROUP BY sent_to) st ON st.fid = f.id
            LEFT JOIN (SELECT facility_id AS fid, GROUP_CONCAT(alias_norm, '||') AS aliases FROM facility_aliases GROUP BY facility_id) al ON al.fid = f.id
            ORDER BY COALESCE(f.is_home, 0) DESC, (COALESCE(cf.c, 0) + COALESCE(st.c, 0)) DESC, LOWER(f.name) ASC
            LIMIT 500
          `).all<any>(),
        ]);

        const facilities = (facilitiesRes.results || []).map((f: any) => ({
          id: Number(f.id),
          name: f.name,
          maxCapacity: f.max_capacity != null ? Number(f.max_capacity) : null,
          isHome: Number(f.is_home || 0) === 1,
          cameFromCount: Number(f.cameFromCount || 0),
          sentToCount: Number(f.sentToCount || 0),
          aliases: f.aliases ? String(f.aliases).split('||').filter(Boolean) : [],
        }));

        const unmapped = (unmappedRes.results || []).map((u: any) => ({
          rawText: u.rawText,
          normText: u.normText,
          stayCount: Number(u.stayCount || 0),
          detaineeCount: Number(u.detaineeCount || 0),
        }));

        const unmappedOrigins = (unmappedOriginsRes.results || []).map((u: any) => ({
          rawText: u.rawText,
          normText: u.normText,
          stayCount: Number(u.stayCount || 0),
          detaineeCount: Number(u.detaineeCount || 0),
        }));

        return new Response(
          JSON.stringify({
            unmapped,
            totalUnmappedStays: Number(totalsRow?.totalUnmappedStays || 0),
            totalDistinctUnmapped: Number(totalsRow?.totalDistinctUnmapped || 0),
            unmappedOrigins,
            totalUnmappedOriginStays: Number(originTotalsRow?.totalUnmappedOriginStays || 0),
            totalDistinctUnmappedOrigins: Number(originTotalsRow?.totalDistinctUnmappedOrigins || 0),
            facilities,
            exitOutcomes: EXIT_OUTCOMES,
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      // Helper: re-run deterministic destination classification across remaining unmapped stays.
      // Always uses the full `loadFacilityAliasMap` so longest-match & exact-match precedence is preserved.
      // - Automatic post-confirm sweeps pass `allowedKeys` (newly created facility / newly saved alias) + `allowCityState: false`
      //   so unrelated unmapped entries (including recently unmapped "City, ST" or Came From-referenced rows) stay untouched.
      // - Manual `POST /api/facilities/reapply-unmapped` omits `allowedKeys` and passes `allowCityState: true`.
      const reapplyUnmappedDestinations = async (options?: {
        allowedKeys?: Set<string>;
        allowCityState?: boolean;
        allowAutoFacility?: boolean;
      }): Promise<{
        autoMatchedDistinct: number;
        autoMatchedStays: number;
      }> => {
        const allowAutoFacility =
          options?.allowAutoFacility !== undefined
            ? options.allowAutoFacility
            : options?.allowCityState === true;
        const allowedKeys = options?.allowedKeys;
        if (allowedKeys && allowedKeys.size === 0) {
          return { autoMatchedDistinct: 0, autoMatchedStays: 0 };
        }

        const aliasMap = await loadFacilityAliasMap(env.DB);
        const [unmappedDestRows, unmappedOriginRows] = await Promise.all([
          env.DB.prepare(
            `SELECT DISTINCT TRIM(sent_to_note) AS rawText
             FROM detentions
             WHERE sent_to IS NULL
               AND (exit_outcome IS NULL OR TRIM(exit_outcome) = '')
               AND sent_to_note IS NOT NULL
               AND TRIM(sent_to_note) != ''
             LIMIT 2000`
          ).all<{ rawText: string }>(),
          env.DB.prepare(
            `SELECT DISTINCT TRIM(came_from_note) AS rawText
             FROM detentions
             WHERE came_from IS NULL
               AND COALESCE(came_from_note_reviewed, 0) = 0
               AND came_from_note IS NOT NULL
               AND TRIM(came_from_note) != ''
             LIMIT 2000`
          ).all<{ rawText: string }>(),
        ]);

        const seenDestSqlKey = new Set<string>();
        const matchedDestItems: Array<{
          sqlKey: string;
          sentToId?: number;
          sentToName: string;
          exitOutcome: string;
          note: string | null;
        }> = [];
        const seenOriginSqlKey = new Set<string>();
        const matchedOriginItems: Array<{
          sqlKey: string;
          cameFromId?: number;
          cameFromName: string;
          note: string | null;
        }> = [];
        const newFacilityNames: string[] = [];

        for (const row of unmappedDestRows.results || []) {
          const raw = typeof row.rawText === 'string' ? row.rawText.trim() : '';
          if (!raw) continue;
          const sqlKey = raw.toLowerCase();
          if (!sqlKey || seenDestSqlKey.has(sqlKey)) continue;
          seenDestSqlKey.add(sqlKey);

          const classified = classifyDestinationText(raw, aliasMap, undefined, undefined, { allowAutoFacility });
          if (!classified.sent_to) continue;

          if (allowedKeys) {
            if (!classified.sent_to_id || !classified.matched_key || !allowedKeys.has(classified.matched_key)) {
              continue;
            }
          }

          if (!classified.sent_to_id) {
            newFacilityNames.push(classified.sent_to);
          }
          matchedDestItems.push({
            sqlKey,
            sentToId: classified.sent_to_id,
            sentToName: classified.sent_to,
            exitOutcome: classified.exit_outcome || 'Transferred',
            note: classified.sent_to_note ?? null,
          });
        }

        for (const row of unmappedOriginRows.results || []) {
          const raw = typeof row.rawText === 'string' ? row.rawText.trim() : '';
          if (!raw) continue;
          const sqlKey = raw.toLowerCase();
          if (!sqlKey || seenOriginSqlKey.has(sqlKey)) continue;
          seenOriginSqlKey.add(sqlKey);

          const classified = classifyOriginText(raw, aliasMap, undefined, { allowAutoFacility });
          if (!classified.came_from) continue;

          if (allowedKeys) {
            if (!classified.came_from_id || !classified.matched_key || !allowedKeys.has(classified.matched_key)) {
              continue;
            }
          }

          if (!classified.came_from_id) {
            newFacilityNames.push(classified.came_from);
          }
          matchedOriginItems.push({
            sqlKey,
            cameFromId: classified.came_from_id,
            cameFromName: classified.came_from,
            note: classified.came_from_note ?? null,
          });
        }

        if (matchedDestItems.length === 0 && matchedOriginItems.length === 0) {
          return { autoMatchedDistinct: 0, autoMatchedStays: 0 };
        }

        const resolvedNewFacMap =
          newFacilityNames.length > 0
            ? await resolveLookupIds(env.DB, 'facilities', newFacilityNames, aliasMap)
            : new Map<string, number>();

        const updateStmts: D1PreparedStatement[] = [];
        for (const item of matchedDestItems) {
          const facId = item.sentToId ?? resolvedNewFacMap.get(item.sentToName);
          if (!facId) continue;
          updateStmts.push(
            env.DB.prepare(
              `UPDATE detentions
               SET sent_to = ?,
                   exit_outcome = ?,
                   sent_to_note = ?
               WHERE sent_to IS NULL
                 AND (exit_outcome IS NULL OR TRIM(exit_outcome) = '')
                 AND LOWER(TRIM(sent_to_note)) = ?`
            ).bind(facId, item.exitOutcome, item.note, item.sqlKey)
          );
        }
        for (const item of matchedOriginItems) {
          const facId = item.cameFromId ?? resolvedNewFacMap.get(item.cameFromName);
          if (!facId) continue;
          updateStmts.push(
            env.DB.prepare(
              `UPDATE detentions
               SET came_from = ?,
                   came_from_note = ?,
                   came_from_note_reviewed = 1
               WHERE came_from IS NULL
                 AND COALESCE(came_from_note_reviewed, 0) = 0
                 AND LOWER(TRIM(came_from_note)) = ?`
            ).bind(facId, item.note, item.sqlKey)
          );
        }

        if (updateStmts.length === 0) {
          return { autoMatchedDistinct: 0, autoMatchedStays: 0 };
        }

        let autoMatchedStays = 0;
        let autoMatchedDistinct = 0;
        const CHUNK_SIZE = 50;
        for (let i = 0; i < updateStmts.length; i += CHUNK_SIZE) {
          const chunk = updateStmts.slice(i, i + CHUNK_SIZE);
          const batchRes = await env.DB.batch(chunk);
          for (const res of batchRes) {
            const ch = Number((res as any)?.meta?.changes || 0);
            if (ch > 0) {
              autoMatchedDistinct += 1;
              autoMatchedStays += ch;
            }
          }
        }
        return { autoMatchedDistinct, autoMatchedStays };
      };

      if (path === '/api/facilities/reapply-unmapped' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Re-scanning unmapped destinations requires analyst or admin permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const { autoMatchedDistinct, autoMatchedStays } = await reapplyUnmappedDestinations({
          allowAutoFacility: true,
        });
        await recordAuditLog(
          env.DB,
          authUser,
          'DESTINATION_UNMAPPED_REAPPLIED',
          null,
          { autoMatchedDistinct, autoMatchedStays },
          request
        );

        return new Response(
          JSON.stringify({ success: true, autoMatchedDistinct, autoMatchedStays }),
          { status: 200, headers: corsHeaders }
        );
      }

      if (path === '/api/facilities/resolve-unmapped' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Resolving destinations requires analyst or admin permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const rawText = typeof body?.rawText === 'string' ? body.rawText.trim() : '';
        const mode = typeof body?.mode === 'string' ? body.mode.trim() : 'resolve';
        const direction: 'sent_to' | 'came_from' = body?.direction === 'came_from' ? 'came_from' : 'sent_to';
        if (!rawText) {
          return new Response(JSON.stringify({ error: 'rawText is required' }), { status: 400, headers: corsHeaders });
        }
        const exactLowerTrim = rawText.trim().toLowerCase();

        if (!['resolve', 'map_alias', 'create_facility', 'set_outcome'].includes(mode)) {
          return new Response(
            JSON.stringify({ error: 'mode must be one of: resolve, map_alias, create_facility, set_outcome' }),
            { status: 400, headers: corsHeaders }
          );
        }

        const hasTargetFacilityId = body?.targetFacilityId !== undefined && body?.targetFacilityId !== null && body?.targetFacilityId !== '';
        const rawNewFacilityName = typeof body?.newFacilityName === 'string' ? body.newFacilityName.trim() : '';
        const hasNewFacilityName = rawNewFacilityName.length > 0;

        if (hasTargetFacilityId && hasNewFacilityName) {
          return new Response(
            JSON.stringify({ error: 'Provide either targetFacilityId or newFacilityName, not both' }),
            { status: 400, headers: corsHeaders }
          );
        }

        // Resolve optional canonical facility (existing or newly created)
        let facilityId: number | null = null;
        let facilityName: string | null = null;
        let createdNewFacility = false;
        let createdFacilityMaxCapacity: number | null = null;

        if (mode === 'map_alias' || (mode === 'resolve' && hasTargetFacilityId)) {
          const targetFacilityId = Number(body?.targetFacilityId);
          if (!Number.isSafeInteger(targetFacilityId) || targetFacilityId <= 0) {
            return new Response(JSON.stringify({ error: 'Valid targetFacilityId is required' }), { status: 400, headers: corsHeaders });
          }
          const targetFac = await env.DB.prepare('SELECT id, name FROM facilities WHERE id = ?')
            .bind(targetFacilityId)
            .first<{ id: number; name: string }>();
          if (!targetFac) {
            return new Response(JSON.stringify({ error: 'Target facility not found' }), { status: 404, headers: corsHeaders });
          }
          facilityId = targetFac.id;
          facilityName = targetFac.name;
        } else if (mode === 'create_facility' || (mode === 'resolve' && hasNewFacilityName)) {
          const requestedName = hasNewFacilityName ? rawNewFacilityName : rawText;
          const cleanedName = normalizeFacilityName(requestedName);
          if (!cleanedName || cleanedName.length > 120) {
            return new Response(JSON.stringify({ error: 'Valid facility name is required (1–120 chars)' }), { status: 400, headers: corsHeaders });
          }
          if (/^[=+@]/.test(cleanedName)) {
            return new Response(JSON.stringify({ error: 'Facility name cannot start with =, +, or @' }), { status: 400, headers: corsHeaders });
          }

          let newFacilityMaxCapacity: number | null = null;
          if (body?.maxCapacity !== undefined) {
            const parsedCap = parseFacilityMaxCapacity(body.maxCapacity);
            if (!parsedCap.ok) {
              return new Response(JSON.stringify({ error: parsedCap.error }), { status: 400, headers: corsHeaders });
            }
            newFacilityMaxCapacity = parsedCap.value;
          }

          const existingFac = await env.DB.prepare('SELECT id, name FROM facilities WHERE LOWER(TRIM(name)) = ? LIMIT 1')
            .bind(normalizeFacilityAliasKey(cleanedName))
            .first<{ id: number; name: string }>();
          if (existingFac) {
            facilityId = existingFac.id;
            facilityName = existingFac.name;
          } else {
            const ins = await env.DB.prepare('INSERT INTO facilities (name, max_capacity) VALUES (?, ?)')
              .bind(cleanedName, newFacilityMaxCapacity)
              .run();
            facilityId = Number((ins as any).meta?.last_row_id);
            facilityName = cleanedName;
            createdNewFacility = true;
            createdFacilityMaxCapacity = newFacilityMaxCapacity;
          }
        }

        // Resolve Exit Outcome (applies to sent_to only; came_from has no exit_outcome)
        let exitOutcome: string | undefined;
        if (direction === 'sent_to') {
          if (body?.exitOutcome !== undefined && body?.exitOutcome !== null && String(body.exitOutcome).trim() !== '') {
            exitOutcome = normalizeExitOutcome(body.exitOutcome);
            if (!exitOutcome) {
              return new Response(
                JSON.stringify({ error: `Valid exitOutcome is required (${EXIT_OUTCOMES.join(', ')})` }),
                { status: 400, headers: corsHeaders }
              );
            }
          } else if (facilityId !== null) {
            exitOutcome = 'Transferred';
          }

          if (facilityId === null && !exitOutcome) {
            return new Response(
              JSON.stringify({ error: 'Select a facility, an exit outcome, or both' }),
              { status: 400, headers: corsHeaders }
            );
          }
        }

        // Resolve editable Destination Note (fully independent of facility!)
        // - If `body.note` is explicitly provided (string or null): use it (empty/null clears note)
        // - Otherwise fallback for backward compatibility: `keepNote === true` or no facility keeps rawText; else clears
        let finalNote: string | null;
        if (body?.note !== undefined) {
          const rawNote = body.note === null ? '' : String(body.note);
          finalNote = rawNote.trim() ? (normalizeSentToNote(rawNote) ?? null) : null;
        } else if (facilityId === null) {
          finalNote = normalizeSentToNote(rawText) ?? rawText;
        } else {
          finalNote = body?.keepNote === true ? (normalizeSentToNote(rawText) ?? rawText) : null;
        }

        // Resolve optional alias saving (only when a facility is set)
        // Explicit `saveAlias` boolean wins; legacy `map_alias`/`create_facility` without explicit `note` default to true
        const shouldSaveAlias =
          facilityId !== null &&
          (typeof body?.saveAlias === 'boolean'
            ? body.saveAlias
            : body?.note === undefined && (mode === 'map_alias' || mode === 'create_facility'));

        let savedAliasNorm: string | null = null;
        if (shouldSaveAlias && facilityId !== null && facilityName !== null) {
          const aliasCandidate =
            typeof body?.aliasText === 'string' && body.aliasText.trim()
              ? body.aliasText.trim()
              : rawText;
          if (/^[=+@]/.test(aliasCandidate)) {
            return new Response(JSON.stringify({ error: 'Alias cannot start with =, +, or @' }), { status: 400, headers: corsHeaders });
          }
          const aliasNorm = normalizeFacilityAliasKey(aliasCandidate);
          if (aliasNorm.length < 2 || aliasNorm.length > 120) {
            return new Response(JSON.stringify({ error: 'Alias must be 2–120 characters' }), { status: 400, headers: corsHeaders });
          }
          if (aliasNorm !== normalizeFacilityAliasKey(facilityName)) {
            const conflictingFac = await env.DB.prepare(
              'SELECT id, name FROM facilities WHERE LOWER(TRIM(name)) = ? AND id != ? LIMIT 1'
            ).bind(aliasNorm, facilityId).first<{ id: number; name: string }>();
            if (conflictingFac) {
              return new Response(
                JSON.stringify({
                  error: `Cannot save "${aliasCandidate}" as an alias for "${facilityName}" because "${conflictingFac.name}" is already an active canonical facility. Use Merge in the Canonical Facilities tab to combine them.`,
                }),
                { status: 409, headers: corsHeaders }
              );
            }
            savedAliasNorm = aliasNorm;
          }
        }

        const batchStmts: D1PreparedStatement[] = [
          direction === 'came_from'
            ? env.DB.prepare(
                `UPDATE detentions
                 SET came_from = ?,
                     came_from_note = ?,
                     came_from_note_reviewed = 1
                 WHERE came_from IS NULL
                   AND COALESCE(came_from_note_reviewed, 0) = 0
                   AND LOWER(TRIM(came_from_note)) = ?`
              ).bind(facilityId, finalNote, exactLowerTrim)
            : env.DB.prepare(
                `UPDATE detentions
                 SET sent_to = ?,
                     exit_outcome = ?,
                     sent_to_note = ?
                 WHERE sent_to IS NULL
                   AND (exit_outcome IS NULL OR TRIM(exit_outcome) = '')
                   AND LOWER(TRIM(sent_to_note)) = ?`
              ).bind(facilityId, exitOutcome || null, finalNote, exactLowerTrim),
        ];
        if (savedAliasNorm && facilityId !== null) {
          batchStmts.push(
            env.DB.prepare(
              `INSERT INTO facility_aliases (alias_norm, facility_id, created_by_user_id)
               VALUES (?, ?, ?)
               ON CONFLICT(alias_norm) DO UPDATE SET facility_id = excluded.facility_id`
            ).bind(savedAliasNorm, facilityId, authUser.id)
          );
        }

        const results = await env.DB.batch(batchStmts);
        const updatedStays = Number((results[0] as any)?.meta?.changes || 0);

        // Scoped auto-rescan: ONLY sweep remaining unmapped notes (both destinations & origins) that match
        // the newly created facility name and/or newly saved alias (never touches unrelated or recently unmapped entries).
        let autoMatchedDistinct = 0;
        let autoMatchedStays = 0;
        if (facilityId !== null && facilityName !== null && (createdNewFacility || savedAliasNorm !== null)) {
          const allowedKeys = new Set<string>();
          if (createdNewFacility) allowedKeys.add(normalizeFacilityAliasKey(facilityName));
          if (savedAliasNorm) allowedKeys.add(savedAliasNorm);
          const sweep = await reapplyUnmappedDestinations({
            allowedKeys,
            allowAutoFacility: false,
          });
          autoMatchedDistinct = sweep.autoMatchedDistinct;
          autoMatchedStays = sweep.autoMatchedStays;
        }

        const auditAction = createdNewFacility
          ? 'FACILITY_CREATED'
          : facilityId !== null
            ? 'FACILITY_ALIAS_CREATED'
            : 'DESTINATION_OUTCOME_ATTRIBUTED';

        await recordAuditLog(
          env.DB,
          authUser,
          auditAction,
          facilityId !== null ? String(facilityId) : null,
          {
            direction,
            rawText,
            facilityId,
            facilityName,
            ...(createdNewFacility && createdFacilityMaxCapacity !== null ? { maxCapacity: createdFacilityMaxCapacity } : {}),
            exitOutcome: exitOutcome || null,
            savedNote: finalNote,
            savedAlias: savedAliasNorm,
            updatedStays,
            autoMatchedDistinct,
            autoMatchedStays,
          },
          request
        );

        return new Response(
          JSON.stringify({
            success: true,
            direction,
            mode,
            facilityId,
            facilityName,
            ...(createdNewFacility && createdFacilityMaxCapacity !== null ? { maxCapacity: createdFacilityMaxCapacity } : {}),
            exitOutcome: exitOutcome || null,
            savedNote: finalNote,
            savedAlias: savedAliasNorm,
            updatedStays,
            autoMatchedDistinct,
            autoMatchedStays,
          }),
          { status: createdNewFacility ? 201 : 200, headers: corsHeaders }
        );
      }

      if (path === '/api/facilities/merge' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Merging facilities requires analyst or admin permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const sourceFacilityId = Number(body?.sourceFacilityId);
        const targetFacilityId = Number(body?.targetFacilityId);
        if (
          !Number.isSafeInteger(sourceFacilityId) ||
          !Number.isSafeInteger(targetFacilityId) ||
          sourceFacilityId <= 0 ||
          targetFacilityId <= 0 ||
          sourceFacilityId === targetFacilityId
        ) {
          return new Response(
            JSON.stringify({ error: 'Valid distinct sourceFacilityId and targetFacilityId are required' }),
            { status: 400, headers: corsHeaders }
          );
        }

        const [sourceFac, targetFac] = await Promise.all([
          env.DB.prepare('SELECT id, name, max_capacity, COALESCE(is_home, 0) AS is_home FROM facilities WHERE id = ?')
            .bind(sourceFacilityId)
            .first<{ id: number; name: string; max_capacity: number | null; is_home: number }>(),
          env.DB.prepare('SELECT id, name, max_capacity, COALESCE(is_home, 0) AS is_home FROM facilities WHERE id = ?')
            .bind(targetFacilityId)
            .first<{ id: number; name: string; max_capacity: number | null; is_home: number }>(),
        ]);
        if (!sourceFac || !targetFac) {
          return new Response(JSON.stringify({ error: 'Source or target facility not found' }), { status: 404, headers: corsHeaders });
        }
        if (Number(sourceFac.is_home || 0) === 1) {
          return new Response(
            JSON.stringify({ error: `Cannot merge away the tracked Home Facility ("${sourceFac.name}"). Merge duplicate facilities into it instead, or change the tracked facility on the Admin tab.` }),
            { status: 400, headers: corsHeaders }
          );
        }

        // Optional note extraction & exit outcome override when splitting a legacy compound facility row
        // (e.g. "Chase - mom called 4/12" -> Target: "Chase", extractedNote: "mom called 4/12")
        const extractedNote =
          typeof body?.extractedNote === 'string' && body.extractedNote.trim()
            ? (normalizeSentToNote(body.extractedNote) ?? null)
            : null;

        let exitOutcomeOverride: string | null = null;
        if (body?.exitOutcome !== undefined && body?.exitOutcome !== null && String(body.exitOutcome).trim() !== '') {
          const parsedOutcome = normalizeExitOutcome(body.exitOutcome);
          if (!parsedOutcome) {
            return new Response(
              JSON.stringify({ error: `Valid exitOutcome is required (${EXIT_OUTCOMES.join(', ')})` }),
              { status: 400, headers: corsHeaders }
            );
          }
          exitOutcomeOverride = parsedOutcome;
        }

        const shouldSaveAlias =
          typeof body?.saveAlias === 'boolean' ? body.saveAlias : !extractedNote;

        const targetNorm = normalizeFacilityAliasKey(targetFac.name);
        let savedAliasNorm: string | null = null;
        if (shouldSaveAlias) {
          const aliasCandidate =
            typeof body?.aliasText === 'string' && body.aliasText.trim()
              ? body.aliasText.trim()
              : sourceFac.name;
          if (/^[=+@]/.test(aliasCandidate)) {
            return new Response(JSON.stringify({ error: 'Alias cannot start with =, +, or @' }), { status: 400, headers: corsHeaders });
          }
          const aliasNorm = normalizeFacilityAliasKey(aliasCandidate);
          if (aliasNorm.length >= 2 && aliasNorm.length <= 120 && aliasNorm !== targetNorm) {
            const conflictingFac = await env.DB.prepare(
              'SELECT id, name FROM facilities WHERE LOWER(TRIM(name)) = ? AND id NOT IN (?, ?) LIMIT 1'
            ).bind(aliasNorm, sourceFac.id, targetFac.id).first<{ id: number; name: string }>();
            if (conflictingFac) {
              return new Response(
                JSON.stringify({
                  error: `Cannot save "${aliasCandidate}" as an alias for "${targetFac.name}" because "${conflictingFac.name}" is already an active canonical facility.`,
                }),
                { status: 409, headers: corsHeaders }
              );
            }
            savedAliasNorm = aliasNorm;
          }
        }

        const updateCameFromStmt = extractedNote
          ? env.DB.prepare(
              `UPDATE detentions
               SET came_from = ?,
                   came_from_note = CASE
                     WHEN came_from_note IS NULL OR TRIM(came_from_note) = '' THEN ?
                     WHEN LOWER(TRIM(came_from_note)) = LOWER(TRIM(?)) THEN came_from_note
                     ELSE substr(TRIM(came_from_note) || ' — ' || ?, 1, 500)
                   END
               WHERE came_from = ?`
            ).bind(targetFac.id, extractedNote, extractedNote, extractedNote, sourceFac.id)
          : env.DB.prepare('UPDATE detentions SET came_from = ? WHERE came_from = ?').bind(targetFac.id, sourceFac.id);

        const updateSentToStmt = extractedNote
          ? env.DB.prepare(
              `UPDATE detentions
               SET sent_to = ?,
                   exit_outcome = COALESCE(?, NULLIF(TRIM(exit_outcome), ''), 'Transferred'),
                   sent_to_note = CASE
                     WHEN sent_to_note IS NULL OR TRIM(sent_to_note) = '' THEN ?
                     WHEN LOWER(TRIM(sent_to_note)) = LOWER(TRIM(?)) THEN sent_to_note
                     ELSE substr(TRIM(sent_to_note) || ' — ' || ?, 1, 500)
                   END
               WHERE sent_to = ?`
            ).bind(targetFac.id, exitOutcomeOverride, extractedNote, extractedNote, extractedNote, sourceFac.id)
          : exitOutcomeOverride
            ? env.DB.prepare(
                'UPDATE detentions SET sent_to = ?, exit_outcome = ? WHERE sent_to = ?'
              ).bind(targetFac.id, exitOutcomeOverride, sourceFac.id)
            : env.DB.prepare('UPDATE detentions SET sent_to = ? WHERE sent_to = ?').bind(targetFac.id, sourceFac.id);

        const carriedCapacity =
          targetFac.max_capacity == null && sourceFac.max_capacity != null
            ? Number(sourceFac.max_capacity)
            : null;
        const mergeStmts: D1PreparedStatement[] = [
          updateCameFromStmt,
          updateSentToStmt,
          env.DB.prepare('UPDATE facility_aliases SET facility_id = ? WHERE facility_id = ?').bind(targetFac.id, sourceFac.id),
          ...(carriedCapacity !== null
            ? [env.DB.prepare('UPDATE facilities SET max_capacity = ? WHERE id = ?').bind(carriedCapacity, targetFac.id)]
            : []),
          env.DB.prepare('DELETE FROM facilities WHERE id = ?').bind(sourceFac.id),
        ];
        if (savedAliasNorm) {
          mergeStmts.push(
            env.DB.prepare(
              `INSERT INTO facility_aliases (alias_norm, facility_id, created_by_user_id)
               VALUES (?, ?, ?)
               ON CONFLICT(alias_norm) DO UPDATE SET facility_id = excluded.facility_id`
            ).bind(savedAliasNorm, targetFac.id, authUser.id)
          );
        }

        const results = await env.DB.batch(mergeStmts);
        const updatedCameFrom = Number((results[0] as any)?.meta?.changes || 0);
        const updatedSentTo = Number((results[1] as any)?.meta?.changes || 0);

        let autoMatchedDistinct = 0;
        let autoMatchedStays = 0;
        if (savedAliasNorm) {
          const sweep = await reapplyUnmappedDestinations({
            allowedKeys: new Set([savedAliasNorm]),
            allowAutoFacility: false,
          });
          autoMatchedDistinct = sweep.autoMatchedDistinct;
          autoMatchedStays = sweep.autoMatchedStays;
        }

        await recordAuditLog(
          env.DB,
          authUser,
          'FACILITY_MERGED',
          String(targetFac.id),
          {
            sourceFacilityId: sourceFac.id,
            sourceName: sourceFac.name,
            sourceMaxCapacity: sourceFac.max_capacity ?? null,
            targetFacilityId: targetFac.id,
            targetName: targetFac.name,
            targetMaxCapacity: targetFac.max_capacity ?? carriedCapacity ?? null,
            carriedCapacity,
            extractedNote,
            exitOutcome: exitOutcomeOverride,
            savedAlias: savedAliasNorm,
            updatedCameFrom,
            updatedSentTo,
            autoMatchedDistinct,
            autoMatchedStays,
          },
          request
        );

        return new Response(
          JSON.stringify({
            success: true,
            sourceName: sourceFac.name,
            targetName: targetFac.name,
            extractedNote,
            savedAlias: savedAliasNorm,
            updatedCameFrom,
            updatedSentTo,
            autoMatchedDistinct,
            autoMatchedStays,
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      if (path.startsWith('/api/facilities/') && path.endsWith('/convert-to-outcome') && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Converting facility rows requires analyst or admin permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const rawId = path.slice('/api/facilities/'.length, -'/convert-to-outcome'.length).trim();
        const facilityId = /^\d+$/.test(rawId) ? Number(rawId) : NaN;
        if (!Number.isSafeInteger(facilityId) || facilityId <= 0) {
          return new Response(JSON.stringify({ error: 'Valid numeric facility ID required' }), { status: 400, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const exitOutcome = normalizeExitOutcome(body?.exitOutcome);
        if (!exitOutcome) {
          return new Response(
            JSON.stringify({ error: `Valid exitOutcome is required (${EXIT_OUTCOMES.join(', ')})` }),
            { status: 400, headers: corsHeaders }
          );
        }

        const fac = await env.DB.prepare('SELECT id, name, COALESCE(is_home, 0) AS is_home FROM facilities WHERE id = ?')
          .bind(facilityId)
          .first<{ id: number; name: string; is_home: number }>();
        if (!fac) {
          return new Response(JSON.stringify({ error: 'Facility not found' }), { status: 404, headers: corsHeaders });
        }
        if (Number(fac.is_home || 0) === 1) {
          return new Response(
            JSON.stringify({ error: `Cannot convert the tracked Home Facility ("${fac.name}") into an exit outcome.` }),
            { status: 400, headers: corsHeaders }
          );
        }

        const noteToKeep =
          body?.note !== undefined
            ? (body.note === null || String(body.note).trim() === '' ? null : (normalizeSentToNote(body.note) ?? null))
            : fac.name;

        const cameFromCountRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM detentions WHERE came_from = ?')
          .bind(fac.id)
          .first<{ c: number }>();
        const stillUsedByCameFrom = Number(cameFromCountRow?.c || 0) > 0;

        const batchStmts: D1PreparedStatement[] = [
          noteToKeep !== null
            ? env.DB.prepare(
                `UPDATE detentions
                 SET sent_to = NULL,
                     exit_outcome = ?,
                     sent_to_note = COALESCE(NULLIF(TRIM(sent_to_note), ''), ?)
                 WHERE sent_to = ?`
              ).bind(exitOutcome, noteToKeep, fac.id)
            : env.DB.prepare(
                `UPDATE detentions
                 SET sent_to = NULL,
                     exit_outcome = ?
                 WHERE sent_to = ?`
              ).bind(exitOutcome, fac.id),
        ];
        if (!stillUsedByCameFrom) {
          batchStmts.push(env.DB.prepare('DELETE FROM facility_aliases WHERE facility_id = ?').bind(fac.id));
          batchStmts.push(env.DB.prepare('DELETE FROM facilities WHERE id = ?').bind(fac.id));
        }

        const results = await env.DB.batch(batchStmts);
        const updatedStays = Number((results[0] as any)?.meta?.changes || 0);

        await recordAuditLog(
          env.DB,
          authUser,
          'FACILITY_CONVERTED_TO_OUTCOME',
          String(fac.id),
          {
            facilityName: fac.name,
            exitOutcome,
            savedNote: noteToKeep,
            updatedStays,
            deletedFacilityRow: !stillUsedByCameFrom,
          },
          request
        );

        return new Response(
          JSON.stringify({
            success: true,
            facilityName: fac.name,
            exitOutcome,
            savedNote: noteToKeep,
            updatedStays,
            deletedFacilityRow: !stillUsedByCameFrom,
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      if (path.startsWith('/api/facilities/') && path.endsWith('/unmap') && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Unmapping facilities requires analyst or admin permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const rawId = path.slice('/api/facilities/'.length, -'/unmap'.length).trim();
        const facilityId = /^\d+$/.test(rawId) ? Number(rawId) : NaN;
        if (!Number.isSafeInteger(facilityId) || facilityId <= 0) {
          return new Response(JSON.stringify({ error: 'Valid numeric facility ID required' }), { status: 400, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES, true);
        if (body?.confirm !== true) {
          return new Response(
            JSON.stringify({ error: 'Explicit confirmation (confirm: true) is required to unmap a canonical facility' }),
            { status: 400, headers: corsHeaders }
          );
        }

        const fac = await env.DB.prepare('SELECT id, name, COALESCE(is_home, 0) AS is_home FROM facilities WHERE id = ?')
          .bind(facilityId)
          .first<{ id: number; name: string; is_home: number }>();
        if (!fac) {
          return new Response(JSON.stringify({ error: 'Facility not found' }), { status: 404, headers: corsHeaders });
        }
        const isHomeFacility = Number(fac.is_home || 0) === 1;

        const [cameFromRow, sentToRow, aliasCountRow] = await Promise.all([
          env.DB.prepare('SELECT COUNT(*) AS c FROM detentions WHERE came_from = ?').bind(fac.id).first<{ c: number }>(),
          env.DB.prepare('SELECT COUNT(*) AS c FROM detentions WHERE sent_to = ?').bind(fac.id).first<{ c: number }>(),
          env.DB.prepare('SELECT COUNT(*) AS c FROM facility_aliases WHERE facility_id = ?').bind(fac.id).first<{ c: number }>(),
        ]);
        const existingCameFromCount = Number(cameFromRow?.c || 0);
        const existingSentToCount = Number(sentToRow?.c || 0);

        if (isHomeFacility && existingCameFromCount === 0 && existingSentToCount === 0) {
          return new Response(
            JSON.stringify({ error: `The tracked Home Facility ("${fac.name}") cannot be removed via Unmap.` }),
            { status: 400, headers: corsHeaders }
          );
        }

        // Lossless unmap: callers can choose `unmapSentTo` and/or `unmapCameFrom` (both default to true unless explicitly false).
        // Backward-compatible with `includeCameFrom: boolean`.
        const unmapSentTo =
          typeof body?.unmapSentTo === 'boolean' ? body.unmapSentTo : true;
        const unmapCameFrom =
          typeof body?.unmapCameFrom === 'boolean'
            ? body.unmapCameFrom
            : typeof body?.includeCameFrom === 'boolean'
              ? body.includeCameFrom
              : true;

        if (!unmapSentTo && !unmapCameFrom) {
          return new Response(
            JSON.stringify({ error: 'Select at least one side (Sent To and/or Came From) to unmap' }),
            { status: 400, headers: corsHeaders }
          );
        }

        const remainingSentTo = unmapSentTo ? 0 : existingSentToCount;
        const remainingCameFrom = unmapCameFrom ? 0 : existingCameFromCount;
        const shouldDeleteFacility = !isHomeFacility && remainingSentTo === 0 && remainingCameFrom === 0;
        const removedAliases = shouldDeleteFacility ? Number(aliasCountRow?.c || 0) : 0;

        const batchStmts: D1PreparedStatement[] = [];
        const sentToStmtIdx = unmapSentTo ? batchStmts.length : -1;
        if (sentToStmtIdx !== -1) {
          batchStmts.push(
            env.DB.prepare(
              `UPDATE detentions
               SET sent_to = NULL,
                   exit_outcome = NULL,
                   sent_to_note = CASE
                     WHEN sent_to_note IS NULL OR TRIM(sent_to_note) = '' THEN ?
                     WHEN LOWER(TRIM(sent_to_note)) = LOWER(TRIM(?)) THEN sent_to_note
                     ELSE substr(? || ' - ' || TRIM(sent_to_note), 1, 500)
                   END
               WHERE sent_to = ?`
            ).bind(fac.name, fac.name, fac.name, fac.id)
          );
        }
        const cameFromStmtIdx = unmapCameFrom ? batchStmts.length : -1;
        if (cameFromStmtIdx !== -1) {
          batchStmts.push(
            env.DB.prepare(
              `UPDATE detentions
               SET came_from = NULL,
                   came_from_note_reviewed = 0,
                   came_from_note = CASE
                     WHEN came_from_note IS NULL OR TRIM(came_from_note) = '' THEN ?
                     WHEN LOWER(TRIM(came_from_note)) = LOWER(TRIM(?)) THEN came_from_note
                     ELSE substr(? || ' - ' || TRIM(came_from_note), 1, 500)
                   END
               WHERE came_from = ?`
            ).bind(fac.name, fac.name, fac.name, fac.id)
          );
        }
        if (shouldDeleteFacility) {
          batchStmts.push(env.DB.prepare('DELETE FROM facility_aliases WHERE facility_id = ?').bind(fac.id));
          batchStmts.push(env.DB.prepare('DELETE FROM facilities WHERE id = ?').bind(fac.id));
        }

        const results = batchStmts.length > 0 ? await env.DB.batch(batchStmts) : [];
        const unmappedSentToStays =
          sentToStmtIdx !== -1 ? Number((results[sentToStmtIdx] as any)?.meta?.changes || 0) : 0;
        const unmappedCameFromStays =
          cameFromStmtIdx !== -1 ? Number((results[cameFromStmtIdx] as any)?.meta?.changes || 0) : 0;

        await recordAuditLog(
          env.DB,
          authUser,
          'FACILITY_UNMAPPED',
          String(fac.id),
          {
            facilityName: fac.name,
            unmapSentTo,
            unmapCameFrom,
            unmappedSentToStays,
            unmappedCameFromStays,
            removedAliases,
            deletedFacilityRow: shouldDeleteFacility,
            remainingSentTo,
            remainingCameFrom,
          },
          request
        );

        return new Response(
          JSON.stringify({
            success: true,
            facilityName: fac.name,
            unmappedSentToStays,
            unmappedCameFromStays,
            removedAliases,
            deletedFacilityRow: shouldDeleteFacility,
            keptForCameFromCount: remainingCameFrom,
            keptForSentToCount: remainingSentTo,
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      if (path.startsWith('/api/facilities/') && path.endsWith('/aliases/remove') && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Managing facility aliases requires analyst or admin permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const rawId = path.slice('/api/facilities/'.length, -'/aliases/remove'.length).trim();
        const facilityId = /^\d+$/.test(rawId) ? Number(rawId) : NaN;
        if (!Number.isSafeInteger(facilityId) || facilityId <= 0) {
          return new Response(JSON.stringify({ error: 'Valid numeric facility ID required' }), { status: 400, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        const rawAlias = typeof body?.alias === 'string' ? body.alias.trim() : '';
        if (!rawAlias) {
          return new Response(JSON.stringify({ error: 'alias is required' }), { status: 400, headers: corsHeaders });
        }
        const aliasNorm = normalizeFacilityAliasKey(rawAlias);

        const fac = await env.DB.prepare('SELECT id, name FROM facilities WHERE id = ?')
          .bind(facilityId)
          .first<{ id: number; name: string }>();
        if (!fac) {
          return new Response(JSON.stringify({ error: 'Facility not found' }), { status: 404, headers: corsHeaders });
        }

        const delRes = await env.DB.prepare('DELETE FROM facility_aliases WHERE facility_id = ? AND alias_norm = ?')
          .bind(fac.id, aliasNorm)
          .run();
        const removed = Number((delRes as any)?.meta?.changes || 0);
        if (removed === 0) {
          return new Response(JSON.stringify({ error: 'Alias not found on this facility' }), { status: 404, headers: corsHeaders });
        }

        await recordAuditLog(
          env.DB,
          authUser,
          'FACILITY_ALIAS_REMOVED',
          String(fac.id),
          { facilityName: fac.name, alias: aliasNorm },
          request
        );

        return new Response(
          JSON.stringify({ success: true, facilityName: fac.name, alias: aliasNorm }),
          { status: 200, headers: corsHeaders }
        );
      }

      // Canonical Facility metadata update (public Maximum Capacity — Analyst & Admin only)
      if (path.startsWith('/api/facilities/') && (method === 'PATCH' || method === 'PUT')) {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Updating facility capacity requires analyst or admin permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const rawId = path.slice('/api/facilities/'.length).trim();
        if (!/^\d+$/.test(rawId)) {
          return new Response(JSON.stringify({ error: 'Valid numeric facility ID required' }), { status: 400, headers: corsHeaders });
        }
        const facilityId = Number(rawId);
        if (!Number.isSafeInteger(facilityId) || facilityId <= 0) {
          return new Response(JSON.stringify({ error: 'Valid numeric facility ID required' }), { status: 400, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES);
        if (!body || !Object.prototype.hasOwnProperty.call(body, 'maxCapacity')) {
          return new Response(JSON.stringify({ error: 'maxCapacity field is required (integer or null)' }), { status: 400, headers: corsHeaders });
        }

        const parsedCap = parseFacilityMaxCapacity(body.maxCapacity);
        if (!parsedCap.ok) {
          return new Response(JSON.stringify({ error: parsedCap.error }), { status: 400, headers: corsHeaders });
        }

        const fac = await env.DB.prepare('SELECT id, name, max_capacity, COALESCE(is_home, 0) AS is_home FROM facilities WHERE id = ?')
          .bind(facilityId)
          .first<{ id: number; name: string; max_capacity: number | null; is_home: number }>();
        if (!fac) {
          return new Response(JSON.stringify({ error: 'Canonical facility not found' }), { status: 404, headers: corsHeaders });
        }
        if (Number(fac.is_home || 0) === 1 && authUser.role !== 'admin') {
          return new Response(
            JSON.stringify({ error: 'Forbidden: Updating capacity for the tracked Home Facility requires administrator permissions' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const beforeCap = fac.max_capacity != null ? Number(fac.max_capacity) : null;
        await env.DB.prepare('UPDATE facilities SET max_capacity = ? WHERE id = ?')
          .bind(parsedCap.value, fac.id)
          .run();

        await recordAuditLog(
          env.DB,
          authUser,
          'FACILITY_CAPACITY_UPDATED',
          String(fac.id),
          {
            facilityName: fac.name,
            before: beforeCap,
            after: parsedCap.value,
          },
          request
        );

        return new Response(
          JSON.stringify({
            success: true,
            facility: {
              id: fac.id,
              name: fac.name,
              maxCapacity: parsedCap.value,
            },
          }),
          { status: 200, headers: corsHeaders }
        );
      }

      // 10b. Pre-Flight Analysis for Curation & Deduplication (Analyst+)
      if (path === '/api/records/analyze' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Analysis requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_INGESTION_BODY_BYTES);
        const { category, rows } = body || {};

        if (!category || !rows || !Array.isArray(rows)) {
          return new Response(JSON.stringify({ error: 'Category and rows array required' }), { status: 400, headers: corsHeaders });
        }
        if (rows.length > MAX_INGESTION_ROWS) {
          return new Response(JSON.stringify({ error: `Too many rows: maximum ${MAX_INGESTION_ROWS} rows per analysis request` }), { status: 413, headers: corsHeaders });
        }

        const analysis = await analyzeSpreadsheetRows(env.DB, category, rows);

        await recordAuditLog(env.DB, authUser, 'INGESTION_ANALYZED', null, { category, rowCount: rows.length, flaggedCount: analysis.flaggedItems.length, cleanCount: analysis.cleanRows.length }, request);

        return new Response(JSON.stringify(analysis), { status: 200, headers: corsHeaders });
      }

      // 10c. Curated Ingestion Commit (Analyst+)
      if (path === '/api/records/commit' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Ingestion requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_INGESTION_BODY_BYTES);
        const { category, cleanRows, curatedDecisions } = body || {};

        if (!category || !Array.isArray(cleanRows) || !Array.isArray(curatedDecisions)) {
          return new Response(JSON.stringify({ error: 'category, cleanRows, and curatedDecisions arrays are required' }), { status: 400, headers: corsHeaders });
        }
        if (cleanRows.length + curatedDecisions.length > MAX_INGESTION_ROWS) {
          return new Response(JSON.stringify({ error: `Too many rows: maximum ${MAX_INGESTION_ROWS} combined rows per commit request` }), { status: 413, headers: corsHeaders });
        }

        let result;
        try {
          result = await commitCuratedIngestion(env.DB, {
            category,
            cleanRows,
            curatedDecisions
          });
        } catch (err: any) {
          if (typeof err?.message === 'string' && err.message.startsWith('DETENTION_OWNERSHIP_ERROR:')) {
            return new Response(JSON.stringify({ error: 'Invalid merge target: detention does not belong to specified detainee' }), { status: 400, headers: corsHeaders });
          }
          if (typeof err?.message === 'string' && err.message.startsWith('INVALID_PENPAL_USER_ERROR:')) {
            return new Response(JSON.stringify({ error: err.message.replace(/^INVALID_PENPAL_USER_ERROR:\s*/, '') }), { status: 400, headers: corsHeaders });
          }
          throw err;
        }

        await recordAuditLog(env.DB, authUser, 'CURATED_INGESTION_COMMITTED', null, {
          category,
          importRunId: result.importRunId,
          insertedDetainees: result.insertedDetainees,
          updatedDetainees: result.updatedDetainees,
          insertedDetentions: result.insertedDetentions,
          updatedDetentions: result.updatedDetentions,
          skippedRows: result.skippedRows,
          manualOverrideRecordsCount: result.manualOverrideRecordsCount,
          manualOverrideFieldsCount: result.manualOverrideFieldsCount,
          ...(result.autoLinkedPenpalMatches > 0 ? { autoLinkedPenpalMatches: result.autoLinkedPenpalMatches } : {})
        }, request);

        // Emit per-record immutable audit trail for every record manually overridden during import
        if (result.appliedOverrides.length > 0) {
          const MAX_INDIVIDUAL_OVERRIDE_LOGS = 200;
          const toLog = result.appliedOverrides.slice(0, MAX_INDIVIDUAL_OVERRIDE_LOGS);
          for (const ov of toLog) {
            await recordAuditLog(
              env.DB,
              authUser,
              'IMPORT_MANUAL_OVERRIDE',
              ov.detaineeId,
              {
                category,
                rowNumber: ov.rowIndex + 1,
                action: ov.action,
                detentionId: ov.detentionId,
                changedFields: ov.diffs.map((d) => d.field),
                diffs: ov.diffs,
              },
              request
            );
          }
          if (result.appliedOverrides.length > MAX_INDIVIDUAL_OVERRIDE_LOGS) {
            await recordAuditLog(
              env.DB,
              authUser,
              'IMPORT_MANUAL_OVERRIDE',
              null,
              {
                category,
                truncated: true,
                omittedRecordCount: result.appliedOverrides.length - MAX_INDIVIDUAL_OVERRIDE_LOGS,
                totalOverriddenRecords: result.appliedOverrides.length,
              },
              request
            );
          }
        }

        return new Response(JSON.stringify(result), { status: 200, headers: corsHeaders });
      }

      // 10d. Data Export & Reports Endpoint (Analyst+)
      if (path === '/api/export' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Export requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_STANDARD_BODY_BYTES, true);
        const format = typeof body?.format === 'string' ? body.format.slice(0, 16) : 'json';
        const entityType = body?.entityType === 'detentions' || body?.entityType === 'dynamic_records' ? body.entityType : 'detainees';

        let items: any[] = [];
        if (entityType === 'detainees') {
          items = (await env.DB.prepare(`
            SELECT id,
                   (SELECT dt.jacket_number FROM detentions dt WHERE dt.detainee_id = detainees.id ORDER BY dt.book_date_gcj DESC, dt.created_at DESC LIMIT 1) AS jacket_number,
                   name, age, race, sex, country, ice_case_number, is_uncharged, created_at, updated_at
            FROM detainees
            ORDER BY created_at DESC
            LIMIT 1000
          `).all()).results || [];
        } else if (entityType === 'detentions') {
          items = (await env.DB.prepare(`
            SELECT dt.id, dt.detainee_id, dt.category, dt.jacket_number, dt.book_date_gcj, dt.departure_date, dt.cell,
                   dt.days_prior_facility,
                   f_from.name AS came_from,
                   dt.came_from_note,
                   f_to.name AS sent_to,
                   dt.exit_outcome,
                   dt.sent_to_note,
                   a.name AS delivering_agency,
                   dt.created_at
            FROM detentions dt
            LEFT JOIN facilities f_from ON f_from.id = dt.came_from
            LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
            LEFT JOIN agencies a ON a.id = dt.delivering_agency
            ORDER BY dt.book_date_gcj DESC
            LIMIT 1000
          `).all()).results || [];
        } else {
          items = (await env.DB.prepare('SELECT id, category, data_json as dataJson, created_at as createdAt FROM dynamic_records LIMIT 1000').all()).results || [];
        }

        await recordAuditLog(env.DB, authUser, 'DATA_EXPORTED', null, { format, entityType, rowCount: items.length }, request);

        return new Response(JSON.stringify({ format, entityType, rowCount: items.length, data: items }), { status: 200, headers: corsHeaders });
      }

      // 11. Batch Ingest & Relational Normalization (Analyst+)
      if (path === '/api/records/batch' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Ingestion requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        const body: any = await readJsonWithLimit(request, MAX_INGESTION_BODY_BYTES);
        const { category, rows } = body || {};

        if (!category || !rows || !Array.isArray(rows)) {
          return new Response(JSON.stringify({ error: 'Category and rows array required' }), { status: 400, headers: corsHeaders });
        }
        if (rows.length > MAX_INGESTION_ROWS) {
          return new Response(JSON.stringify({ error: `Too many rows: maximum ${MAX_INGESTION_ROWS} rows per batch request` }), { status: 413, headers: corsHeaders });
        }

        const facilityAliasMap = await loadFacilityAliasMap(env.DB);
        const normalizedRows = rows.map((row: any) => {
          const norm = normalizeSpreadsheetRow(row);
          if (category === 'manual_entry') {
            if (norm.detention.came_from) {
              const originHit = facilityAliasMap.get(normalizeFacilityAliasKey(norm.detention.came_from));
              if (originHit) norm.detention.came_from = originHit.name;
            }
            norm.detention.came_from_note = normalizeSentToNote(norm.detention.came_from_note);
            if (norm.detention.sent_to) {
              const hit = facilityAliasMap.get(normalizeFacilityAliasKey(norm.detention.sent_to));
              if (hit) norm.detention.sent_to = hit.name;
              if (!norm.detention.exit_outcome) norm.detention.exit_outcome = 'Transferred';
            }
            norm.detention.exit_outcome = normalizeExitOutcome(norm.detention.exit_outcome);
            norm.detention.sent_to_note = normalizeSentToNote(norm.detention.sent_to_note);
          } else {
            const origin = classifyOriginText(
              norm.detention.came_from,
              facilityAliasMap,
              norm.detention.came_from_note
            );
            norm.detention.came_from = origin.came_from;
            norm.detention.came_from_note = origin.came_from_note;

            const dest = classifyDestinationText(
              norm.detention.sent_to,
              facilityAliasMap,
              norm.detention.exit_outcome,
              norm.detention.sent_to_note
            );
            norm.detention.exit_outcome = dest.exit_outcome;
            norm.detention.sent_to = dest.sent_to;
            norm.detention.sent_to_note = dest.sent_to_note;
          }
          return norm;
        });

        // Resolve lookup tables (facilities, agencies, habeas) before building relational inserts
        const facilityNames: (string | null | undefined)[] = [];
        const agencyNames: (string | null | undefined)[] = [];
        for (const norm of normalizedRows) {
          facilityNames.push(norm.detention.came_from, norm.detention.sent_to);
          agencyNames.push(norm.detention.delivering_agency);
        }

        const [facilityMap, agencyMap] = await Promise.all([
          resolveLookupIds(env.DB, 'facilities', facilityNames, facilityAliasMap),
          resolveLookupIds(env.DB, 'agencies', agencyNames)
        ]);
        const habeasIds = await insertHabeasRecords(
          env.DB,
          normalizedRows.map((norm) => norm.habeas?.notes)
        );

        const statements: D1PreparedStatement[] = [];

        // Validate any explicitly linked penpal_user_id accounts & prepare active display-name auto-matcher
        let validBatchPenpals: Map<string, { id: string; displayName: string }>;
        try {
          validBatchPenpals = await resolveValidPenpalUsers(
            env.DB,
            normalizedRows.map(r => r.correspondence?.penpal_user_id)
          );
        } catch (err: any) {
          if (typeof err?.message === 'string' && err.message.startsWith('INVALID_PENPAL_USER_ERROR:')) {
            return new Response(JSON.stringify({ error: err.message.replace(/^INVALID_PENPAL_USER_ERROR:\s*/, '') }), { status: 400, headers: corsHeaders });
          }
          throw err;
        }
        const batchPenpalNameLookup = await buildActivePenpalNameLookup(env.DB);
        let batchAutoLinkedPenpalMatches = 0;

        const batchRunId = `run_${crypto.randomUUID()}`;

        for (let idx = 0; idx < normalizedRows.length; idx++) {
          const dynamicId = `rec_${crypto.randomUUID()}`;
          const normalized = normalizedRows[idx];

          // 2. Entity Resolution & Relational Normalization
          const d = normalized.detainee;
          const dt = normalized.detention;
          const detaineeId = `det_${crypto.randomUUID()}`;
          const detentionId = `dtn_${crypto.randomUUID()}`;

          // 1. Raw Staging Insert (with per-row import report metadata)
          const batchReportJson = JSON.stringify({
            incoming: {
              name: d.name || null,
              age: d.age || null,
              country: d.country || null,
              sex: d.sex || null,
              race: d.race || null,
              ice_case_number: d.ice_case_number || null,
              jacket_number: dt.jacket_number || null,
              book_date_gcj: dt.book_date_gcj || null,
              departure_date: dt.departure_date || null,
              cell: dt.cell || null
            },
            existing: null,
            fieldChanges: []
          });
          statements.push(
            env.DB.prepare(
              `INSERT INTO dynamic_records (
                id, category, data_json, import_run_id, source_row_index,
                import_outcome, match_type, match_reason, target_detainee_id, target_detention_id, report_json,
                created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, 'BATCH_INSERTED', 'BATCH', 'Direct batch insert (bypassed pre-flight deduplication).', ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
            ).bind(dynamicId, category, normalized.rawJson, batchRunId, idx, detaineeId, detentionId, batchReportJson)
          );

          // Insert detainee
          statements.push(
            env.DB.prepare(`
              INSERT INTO detainees (id, name, age, race, sex, country, ice_case_number, is_uncharged, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
              ON CONFLICT(id) DO UPDATE SET
                age = COALESCE(excluded.age, detainees.age),
                updated_at = CURRENT_TIMESTAMP;
            `).bind(
              detaineeId,
              d.name || 'UNKNOWN',
              d.age || null,
              d.race || null,
              d.sex || null,
              d.country || null,
              d.ice_case_number || null,
              normalized.charges.length === 0 ? 1 : 0
            )
          );

          // Insert detention
          statements.push(
            env.DB.prepare(`
              INSERT INTO detentions (id, detainee_id, category, jacket_number, book_date_gcj, departure_date, cell, days_prior_facility, came_from, came_from_note, sent_to, exit_outcome, sent_to_note, delivering_agency, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP);
            `).bind(
              detentionId,
              detaineeId,
              category,
              dt.jacket_number || null,
              dt.book_date_gcj || null,
              dt.departure_date || null,
              dt.cell || null,
              parseOptionalInt(dt.days_prior_facility),
              lookupId(facilityMap, dt.came_from),
              dt.came_from_note || null,
              lookupId(facilityMap, dt.sent_to),
              dt.exit_outcome || null,
              dt.sent_to_note || null,
              lookupId(agencyMap, dt.delivering_agency)
            )
          );

          // Insert charges
          for (const charge of normalized.charges) {
            statements.push(
              env.DB.prepare(
                'INSERT INTO charges (detention_id, charge_description) VALUES (?, ?)'
              ).bind(detentionId, charge)
            );
          }

          // Insert legal proceedings (linking habeas record if present)
          const habeusId = habeasIds[idx];
          if (normalized.legal.judge_ordered || normalized.legal.decision_date || habeusId !== null) {
            statements.push(
              env.DB.prepare(
                'INSERT INTO legal_proceedings (detention_id, habeus_id, judge_ordered, decision_date) VALUES (?, ?, ?, ?)'
              ).bind(
                detentionId,
                habeusId,
                normalized.legal.judge_ordered || null,
                normalized.legal.decision_date || null
              )
            );
          }

          // Insert correspondence if present (auto-matching plain-text penpal name to unambiguous active penpal account)
          const rawBatchPenpalUid = normalized.correspondence.penpal_user_id?.trim() || '';
          const validBatchPenpal = rawBatchPenpalUid ? validBatchPenpals.get(rawBatchPenpalUid) : undefined;
          const autoMatchedBatchPenpal = !validBatchPenpal && normalized.correspondence.penpal
            ? matchActivePenpalByName(batchPenpalNameLookup, normalized.correspondence.penpal)
            : null;
          if (autoMatchedBatchPenpal) batchAutoLinkedPenpalMatches++;
          const resolvedBatchPenpalName = validBatchPenpal
            ? validBatchPenpal.displayName
            : autoMatchedBatchPenpal
            ? autoMatchedBatchPenpal.displayName
            : (normalized.correspondence.penpal || null);
          const resolvedBatchPenpalUserId = validBatchPenpal
            ? validBatchPenpal.id
            : autoMatchedBatchPenpal
            ? autoMatchedBatchPenpal.id
            : null;
          if (resolvedBatchPenpalName || resolvedBatchPenpalUserId || normalized.correspondence.loc_note) {
            statements.push(
              env.DB.prepare(
                'INSERT INTO correspondence (detainee_id, penpal, penpal_user_id, loc_note, is_active, assigned_at) VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP)'
              ).bind(
                detaineeId,
                resolvedBatchPenpalName,
                resolvedBatchPenpalUserId,
                normalized.correspondence.loc_note || null
              )
            );
          }
        }

        // Execute in chunks of up to 80 statements to respect D1 limits
        const CHUNK_SIZE = 80;
        for (let i = 0; i < statements.length; i += CHUNK_SIZE) {
          const chunk = statements.slice(i, i + CHUNK_SIZE);
          await env.DB.batch(chunk);
        }

        await recordAuditLog(
          env.DB,
          authUser,
          'BATCH_INGESTION',
          null,
          {
            category,
            rowCount: rows.length,
            ...(batchAutoLinkedPenpalMatches > 0 ? { autoLinkedPenpalMatches: batchAutoLinkedPenpalMatches } : {})
          },
          request
        );

        return new Response(JSON.stringify({ success: true, count: rows.length }), { status: 200, headers: corsHeaders });
      }

      // 12. Records: Clear Database (Admin only + explicit confirmation header + Step-Up Required)
      if (path === '/api/records' && method === 'DELETE') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Admin role required to reset database' }), { status: 403, headers: corsHeaders });
        }
        if (request.headers.get('X-Confirm-Destructive') !== 'true') {
          return new Response(
            JSON.stringify({ error: 'Confirmation required: include X-Confirm-Destructive: true header for database reset' }),
            { status: 400, headers: corsHeaders }
          );
        }
        const stepUpErr = requireStepUpResponse(authUser, corsHeaders);
        if (stepUpErr) return stepUpErr;
        const scope = url.searchParams.get('scope') || 'all';
        const includeRollups = url.searchParams.get('includeRollups') === 'true';

        if (scope === 'staging') {
          // Purge all raw staging records and safely orphan all detentions without removing them from normalized tables
          await env.DB.batch([
            env.DB.prepare('DELETE FROM dynamic_records;'),
            env.DB.prepare('UPDATE detentions SET category = NULL WHERE category IS NOT NULL;')
          ]);
          await recordAuditLog(env.DB, authUser, 'DATABASE_STAGING_PURGED', null, { scope: 'staging', orphanedRelational: true }, request);
          return new Response(JSON.stringify({ success: true, scope: 'staging', orphanedRelational: true }), { status: 200, headers: corsHeaders });
        } else if (scope === 'relational') {
          const stmts: D1PreparedStatement[] = [
            env.DB.prepare('DELETE FROM penpal_support_reports;'),
            env.DB.prepare('DELETE FROM penpal_change_reports;'),
            env.DB.prepare('DELETE FROM correspondence_notes;'),
            env.DB.prepare('DELETE FROM correspondence;'),
            env.DB.prepare('DELETE FROM legal_proceedings;'),
            env.DB.prepare('DELETE FROM habeas;'),
            env.DB.prepare('DELETE FROM charges;'),
            env.DB.prepare('DELETE FROM detentions;'),
            env.DB.prepare('DELETE FROM detainees;'),
            env.DB.prepare('DELETE FROM facility_aliases;'),
            env.DB.prepare('DELETE FROM facilities;'),
            env.DB.prepare("INSERT INTO facilities (name, is_home) VALUES ('This Facility', 1);"),
            env.DB.prepare('DELETE FROM agencies;'),
          ];
          if (includeRollups) {
            stmts.push(env.DB.prepare('DELETE FROM aggregate_rollups;'));
            stmts.push(env.DB.prepare('DELETE FROM monthly_rollups;'));
          }
          await env.DB.batch(stmts);
          await recordAuditLog(env.DB, authUser, 'DATABASE_RELATIONAL_CLEARED', null, { scope: 'relational', rollupsCleared: includeRollups }, request);
          return new Response(JSON.stringify({ success: true, scope: 'relational', rollupsCleared: includeRollups }), { status: 200, headers: corsHeaders });
        } else {
          // Full Reset (scope === 'all') — permanent anonymous rollups are preserved unless includeRollups=true
          const stmts: D1PreparedStatement[] = [
            env.DB.prepare('DELETE FROM dynamic_records;'),
            env.DB.prepare('DELETE FROM penpal_support_reports;'),
            env.DB.prepare('DELETE FROM penpal_change_reports;'),
            env.DB.prepare('DELETE FROM correspondence_notes;'),
            env.DB.prepare('DELETE FROM correspondence;'),
            env.DB.prepare('DELETE FROM legal_proceedings;'),
            env.DB.prepare('DELETE FROM habeas;'),
            env.DB.prepare('DELETE FROM charges;'),
            env.DB.prepare('DELETE FROM detentions;'),
            env.DB.prepare('DELETE FROM detainees;'),
            env.DB.prepare('DELETE FROM facility_aliases;'),
            env.DB.prepare('DELETE FROM facilities;'),
            env.DB.prepare("INSERT INTO facilities (name, is_home) VALUES ('This Facility', 1);"),
            env.DB.prepare('DELETE FROM agencies;'),
          ];
          if (includeRollups) {
            stmts.push(env.DB.prepare('DELETE FROM aggregate_rollups;'));
            stmts.push(env.DB.prepare('DELETE FROM monthly_rollups;'));
          }
          await env.DB.batch(stmts);
          await recordAuditLog(env.DB, authUser, 'DATABASE_CLEARED', null, { scope: 'all', rollupsCleared: includeRollups }, request);
          return new Response(JSON.stringify({ success: true, scope: 'all', rollupsCleared: includeRollups }), { status: 200, headers: corsHeaders });
        }
      }

      // 13. Records: Delete By Import Batch / Category (Admin only + explicit confirmation header + Step-Up Required)
      // Supports optional ?runId=<import_run_id|legacy> to delete a single upload run without affecting sibling runs.
      if (path.startsWith('/api/records/category/') && method === 'DELETE') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Admin role required to delete category records' }), { status: 403, headers: corsHeaders });
        }
        if (request.headers.get('X-Confirm-Destructive') !== 'true') {
          return new Response(
            JSON.stringify({ error: 'Confirmation required: include X-Confirm-Destructive: true header for category deletion' }),
            { status: 400, headers: corsHeaders }
          );
        }
        const stepUpErr = requireStepUpResponse(authUser, corsHeaders);
        if (stepUpErr) return stepUpErr;
        let category = '';
        try {
          category = decodeURIComponent(path.slice('/api/records/category/'.length)).trim();
        } catch {
          return new Response(JSON.stringify({ error: 'Invalid category encoding' }), { status: 400, headers: corsHeaders });
        }
        if (!category) {
          return new Response(JSON.stringify({ error: 'Category required' }), { status: 400, headers: corsHeaders });
        }
        const scope = url.searchParams.get('scope') || 'all';
        const runIdParam = url.searchParams.get('runId')?.trim() || '';

        if (runIdParam) {
          const isLegacyRun = runIdParam === 'legacy';
          const runFilterSql = isLegacyRun ? 'import_run_id IS NULL' : 'import_run_id = ?';
          const runBindings = isLegacyRun ? [category] : [category, runIdParam];

          if (scope === 'staging') {
            await env.DB.batch([
              env.DB.prepare(`
                UPDATE detentions
                SET category = NULL
                WHERE category = ?
                  AND id IN (
                    SELECT DISTINCT target_detention_id
                    FROM dynamic_records
                    WHERE category = ? AND ${runFilterSql} AND target_detention_id IS NOT NULL
                  );
              `).bind(category, ...runBindings),
              env.DB.prepare(`DELETE FROM dynamic_records WHERE category = ? AND ${runFilterSql};`).bind(...runBindings)
            ]);
            // If no staging rows remain for this batch at all, safely clear any remaining category tags on detentions
            const remaining = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM dynamic_records WHERE category = ?')
              .bind(category)
              .first<{ cnt: number }>();
            if (!remaining || Number(remaining.cnt) === 0) {
              await env.DB.prepare('UPDATE detentions SET category = NULL WHERE category = ?;').bind(category).run();
            }
            await recordAuditLog(
              env.DB,
              authUser,
              'CATEGORY_STAGING_DELETED',
              null,
              { category, runId: runIdParam, scope: 'staging', orphanedRelational: true },
              request
            );
            return new Response(
              JSON.stringify({ success: true, category, runId: runIdParam, scope: 'staging', orphanedRelational: true }),
              { status: 200, headers: corsHeaders }
            );
          }

          // Run-scoped relational deletion (only detentions created by this specific upload run)
          const createdDetentionsRes = await env.DB.prepare(`
            SELECT DISTINCT dr.target_detention_id AS id
            FROM dynamic_records dr
            INNER JOIN detentions dt ON dt.id = dr.target_detention_id
            WHERE dr.category = ?
              AND ${isLegacyRun ? 'dr.import_run_id IS NULL' : 'dr.import_run_id = ?'}
              AND dr.import_outcome IN ('CLEAN_INSERTED', 'INTRA_BATCH_REPEAT_STAY', 'CURATED_REPEAT_STAY', 'CURATED_CREATED_NEW', 'BATCH_INSERTED')
          `).bind(...runBindings).all<{ id: string }>();

          const detentionIds = (createdDetentionsRes.results || []).map(r => r.id).filter(Boolean);
          const deleteStmts: D1PreparedStatement[] = [];
          const CHUNK = 50;
          for (let i = 0; i < detentionIds.length; i += CHUNK) {
            const chunk = detentionIds.slice(i, i + CHUNK);
            const ph = chunk.map(() => '?').join(', ');
            deleteStmts.push(env.DB.prepare(`DELETE FROM charges WHERE detention_id IN (${ph})`).bind(...chunk));
            deleteStmts.push(env.DB.prepare(`DELETE FROM legal_proceedings WHERE detention_id IN (${ph})`).bind(...chunk));
            deleteStmts.push(env.DB.prepare(`DELETE FROM detentions WHERE id IN (${ph})`).bind(...chunk));
          }
          if (scope !== 'relational') {
            deleteStmts.push(
              env.DB.prepare(`DELETE FROM dynamic_records WHERE category = ? AND ${runFilterSql};`).bind(...runBindings)
            );
          }
          deleteStmts.push(
            env.DB.prepare(`
              DELETE FROM habeas
              WHERE id NOT IN (SELECT DISTINCT habeus_id FROM legal_proceedings WHERE habeus_id IS NOT NULL)
            `),
            env.DB.prepare(`
              DELETE FROM penpal_support_reports
              WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            env.DB.prepare(`
              DELETE FROM penpal_change_reports
              WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            env.DB.prepare(`
              DELETE FROM correspondence_notes
              WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            env.DB.prepare(`
              DELETE FROM correspondence
              WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            env.DB.prepare(`
              DELETE FROM detainees
              WHERE id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            env.DB.prepare(`
              DELETE FROM facilities
              WHERE id NOT IN (
                SELECT came_from FROM detentions WHERE came_from IS NOT NULL
                UNION
                SELECT sent_to FROM detentions WHERE sent_to IS NOT NULL
              )
            `),
            env.DB.prepare(`
              DELETE FROM facility_aliases
              WHERE facility_id NOT IN (SELECT id FROM facilities)
            `),
            env.DB.prepare(`
              DELETE FROM agencies
              WHERE id NOT IN (SELECT DISTINCT delivering_agency FROM detentions WHERE delivering_agency IS NOT NULL)
            `)
          );

          for (let i = 0; i < deleteStmts.length; i += 80) {
            await env.DB.batch(deleteStmts.slice(i, i + 80));
          }

          const auditAction = scope === 'relational' ? 'CATEGORY_RELATIONAL_DELETED' : 'CATEGORY_DELETED';
          await recordAuditLog(
            env.DB,
            authUser,
            auditAction,
            null,
            { category, runId: runIdParam, scope, deletedDetentions: detentionIds.length },
            request
          );
          return new Response(
            JSON.stringify({ success: true, category, runId: runIdParam, scope, deletedDetentions: detentionIds.length }),
            { status: 200, headers: corsHeaders }
          );
        }

        if (scope === 'staging') {
          // Delete raw staging records and safely orphan related detentions without removing them from normalized tables
          await env.DB.batch([
            env.DB.prepare('DELETE FROM dynamic_records WHERE category = ?;').bind(category),
            env.DB.prepare('UPDATE detentions SET category = NULL WHERE category = ?;').bind(category)
          ]);
          await recordAuditLog(env.DB, authUser, 'CATEGORY_STAGING_DELETED', null, { category, scope: 'staging', orphanedRelational: true }, request);
          return new Response(JSON.stringify({ success: true, category, scope: 'staging', orphanedRelational: true }), { status: 200, headers: corsHeaders });
        } else if (scope === 'relational') {
          // Delete ONLY normalized relational records linked to detentions in this category
          await env.DB.batch([
            // 1. Delete charges linked to detentions in this category
            env.DB.prepare(`
              DELETE FROM charges 
              WHERE detention_id IN (SELECT id FROM detentions WHERE category = ?)
            `).bind(category),
            // 2. Delete legal proceedings linked to detentions in this category
            env.DB.prepare(`
              DELETE FROM legal_proceedings 
              WHERE detention_id IN (SELECT id FROM detentions WHERE category = ?)
            `).bind(category),
            // 2b. Prune orphaned habeas notes
            env.DB.prepare(`
              DELETE FROM habeas
              WHERE id NOT IN (SELECT DISTINCT habeus_id FROM legal_proceedings WHERE habeus_id IS NOT NULL)
            `),
            // 3. Delete detentions in this category
            env.DB.prepare('DELETE FROM detentions WHERE category = ?;').bind(category),
            // 4. Delete correspondence & notes for detainees who no longer have detentions
            env.DB.prepare(`
              DELETE FROM penpal_support_reports
              WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            env.DB.prepare(`
              DELETE FROM penpal_change_reports
              WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            env.DB.prepare(`
              DELETE FROM correspondence_notes
              WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            env.DB.prepare(`
              DELETE FROM correspondence 
              WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            // 5. Delete orphaned detainees who no longer have detentions
            env.DB.prepare(`
              DELETE FROM detainees 
              WHERE id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            // 6. Prune orphaned facilities & agencies no longer referenced by any detention
            env.DB.prepare(`
              DELETE FROM facilities
              WHERE id NOT IN (
                SELECT came_from FROM detentions WHERE came_from IS NOT NULL
                UNION
                SELECT sent_to FROM detentions WHERE sent_to IS NOT NULL
              )
            `),
            env.DB.prepare(`
              DELETE FROM facility_aliases
              WHERE facility_id NOT IN (SELECT id FROM facilities)
            `),
            env.DB.prepare(`
              DELETE FROM agencies
              WHERE id NOT IN (SELECT DISTINCT delivering_agency FROM detentions WHERE delivering_agency IS NOT NULL)
            `)
          ]);
          await recordAuditLog(env.DB, authUser, 'CATEGORY_RELATIONAL_DELETED', null, { category, scope: 'relational' }, request);
          return new Response(JSON.stringify({ success: true, category, scope: 'relational' }), { status: 200, headers: corsHeaders });
        } else {
          // Default / Legacy 'all' cascade
          await env.DB.batch([
            env.DB.prepare('DELETE FROM dynamic_records WHERE category = ?;').bind(category),
            env.DB.prepare(`
              DELETE FROM charges 
              WHERE detention_id IN (SELECT id FROM detentions WHERE category = ?)
            `).bind(category),
            env.DB.prepare(`
              DELETE FROM legal_proceedings 
              WHERE detention_id IN (SELECT id FROM detentions WHERE category = ?)
            `).bind(category),
            env.DB.prepare(`
              DELETE FROM habeas
              WHERE id NOT IN (SELECT DISTINCT habeus_id FROM legal_proceedings WHERE habeus_id IS NOT NULL)
            `),
            env.DB.prepare('DELETE FROM detentions WHERE category = ?;').bind(category),
            env.DB.prepare(`
              DELETE FROM penpal_support_reports
              WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            env.DB.prepare(`
              DELETE FROM penpal_change_reports
              WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            env.DB.prepare(`
              DELETE FROM correspondence_notes
              WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            env.DB.prepare(`
              DELETE FROM correspondence 
              WHERE detainee_id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            env.DB.prepare(`
              DELETE FROM detainees 
              WHERE id NOT IN (SELECT DISTINCT detainee_id FROM detentions)
            `),
            env.DB.prepare(`
              DELETE FROM facilities
              WHERE id NOT IN (
                SELECT came_from FROM detentions WHERE came_from IS NOT NULL
                UNION
                SELECT sent_to FROM detentions WHERE sent_to IS NOT NULL
              )
            `),
            env.DB.prepare(`
              DELETE FROM facility_aliases
              WHERE facility_id NOT IN (SELECT id FROM facilities)
            `),
            env.DB.prepare(`
              DELETE FROM agencies
              WHERE id NOT IN (SELECT DISTINCT delivering_agency FROM detentions WHERE delivering_agency IS NOT NULL)
            `)
          ]);
          await recordAuditLog(env.DB, authUser, 'CATEGORY_DELETED', null, { category, scope: 'all' }, request);
          return new Response(JSON.stringify({ success: true, category, scope: 'all' }), { status: 200, headers: corsHeaders });
        }
      }

      // 14. Maintenance: Run 3-Year Retention Purge & Rollup (Admin only)
      if (path === '/api/maintenance/purge' && method === 'POST') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Admin role required to trigger retention purge' }), { status: 403, headers: corsHeaders });
        }
        const result = await runRetentionJob(env.DB);
        await recordAuditLog(env.DB, authUser, 'RETENTION_PURGE', null, { ...result }, request);
        return new Response(JSON.stringify({ success: true, result }), { status: 200, headers: corsHeaders });
      }

      return new Response(JSON.stringify({ error: 'Not Found' }), { status: 404, headers: corsHeaders });

    } catch (err: any) {
      if (err instanceof PayloadTooLargeError) {
        return new Response(JSON.stringify({ error: err.message }), { status: 413, headers: corsHeaders });
      }
      if (err instanceof InvalidJsonError) {
        return new Response(JSON.stringify({ error: err.message }), { status: 400, headers: corsHeaders });
      }
      if (err instanceof SessionServiceUnavailableError) {
        return new Response(JSON.stringify({ error: err.message }), { status: 503, headers: corsHeaders });
      }
      console.error('API Error:', err);
      return new Response(JSON.stringify({ error: 'An unexpected internal error occurred.' }), { status: 500, headers: corsHeaders });
    }
  }
};
