import { normalizeSpreadsheetRow, normalizeDateString, normalizeStrictDateString, normalizeCountry, normalizeIceCaseNumber, normalizePenpal, normalizeLocNote, normalizeHabeasNotes, normalizeFacilityName, normalizeAgencyName, NormalizedEntity, normalizeJudgeOrdered } from './src/normalizer';
import { runRetentionJob } from './src/retention';
import { analyzeSpreadsheetRows, commitCuratedIngestion } from './src/deduplicator';
import { recordAuditLog } from './src/auditLogger';
import { resolveLookupIds, resolveSingleLookupId, lookupId, parseOptionalInt, insertHabeasRecords } from './src/lookupResolver';
import { getAnalyticsFilterOptions, runAnalyticsSummary, runAnalyticsDrilldown, ALLOWED_DIMENSIONS, PivotDimension } from './src/analytics';
import { runAnalyticsTimeSeries, runAnalyticsPeriodCompare, TimeSeriesGranularity } from './src/analyticsTimeSeries';

export interface Env {
  DB: D1Database;
  JWT_SECRET?: string;
  ALLOW_LOCALHOST_CORS?: string;
}

const MIN_JWT_SECRET_LENGTH = 32;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const DUMMY_PBKDF2_SALT = '00000000000000000000000000000000';
const MAX_INGESTION_ROWS = 50000;
const MAX_INGESTION_BODY_BYTES = 100 * 1024 * 1024; // 100 MB

function getValidatedJwtSecret(env: Env): string | null {
  if (typeof env.JWT_SECRET === 'string' && env.JWT_SECRET.length >= MIN_JWT_SECRET_LENGTH) {
    return env.JWT_SECRET;
  }
  return null;
}

function parseBoundedInt(raw: string | null, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function parseUtcTimestampMs(raw: string | null | undefined): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // SQLite datetime() emits "YYYY-MM-DD HH:MM:SS" in UTC without a timezone indicator
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)
    ? trimmed.replace(' ', 'T') + 'Z'
    : trimmed;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

async function sha256Hex(value: string): Promise<string> {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(value));
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeEqualHex(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  if (aBytes.length !== bBytes.length) {
    // Still perform constant-time work so length mismatches do not short-circuit early
    let dummy = 0;
    for (let i = 0; i < aBytes.length; i++) {
      dummy |= aBytes[i] ^ aBytes[i];
    }
    return dummy !== 0 && false;
  }
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBufferView | ArrayBuffer, b: ArrayBufferView | ArrayBuffer) => boolean;
  };
  if (typeof subtle.timingSafeEqual === 'function') {
    return subtle.timingSafeEqual(aBytes, bBytes);
  }
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

// Base64URL encoding/decoding utilities (standard Web Crypto compatible)
function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// Generate a 16-byte cryptographically secure random salt in hex
function generateSalt(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Web Crypto PBKDF2 password hashing helper (100,000 iterations)
async function hashPassword(password: string, salt: string = 'aildata_salt'): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits', 'deriveKey']
  );
  const derivedKey = await crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: enc.encode(salt),
      iterations: 100000,
      hash: 'SHA-256'
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
  const exported = await crypto.subtle.exportKey('raw', derivedKey);
  return Array.from(new Uint8Array(exported))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

// Cryptographic HMAC-SHA256 Token Signing
async function createSignedToken(payload: { id: string; email: string; role: string; status: string; tv: number; exp: number }, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const payloadB64 = toBase64Url(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payloadB64));
  const sigB64 = toBase64Url(new Uint8Array(sig));
  return `${payloadB64}.${sigB64}`;
}

// Cryptographic HMAC-SHA256 Token Verification
async function verifySignedToken(token: string, secret: string): Promise<{ id: string; email: string; role: string; tv: number; exp: number } | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, sigB64] = parts;
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const sigBytes = fromBase64Url(sigB64);
    const valid = await crypto.subtle.verify('HMAC', key, sigBytes.buffer as ArrayBuffer, enc.encode(payloadB64));
    if (!valid) return null;

    const payloadJson = new TextDecoder().decode(fromBase64Url(payloadB64));
    const payload = JSON.parse(payloadJson);
    if (
      !payload ||
      typeof payload.id !== 'string' ||
      payload.id.length === 0 ||
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp) ||
      payload.exp <= Date.now() ||
      typeof payload.tv !== 'number' ||
      !Number.isInteger(payload.tv) ||
      payload.tv < 1
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

// Extract, cryptographically verify, and validate session token against live D1 user state
async function getAuthenticatedUser(request: Request, env: Env, jwtSecret: string): Promise<{ id: string; email: string; role: string } | null> {
  try {
    const authHeader = request.headers.get('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7).trim();
    if (!token) return null;
    const payload = await verifySignedToken(token, jwtSecret);
    if (!payload) return null;

    const dbUser = await env.DB.prepare(
      'SELECT id, email, role, status, COALESCE(token_version, 1) as token_version FROM users WHERE id = ?'
    ).bind(payload.id).first<{ id: string; email: string; role: string; status: string | null; token_version: number }>();

    if (!dbUser) return null;
    if ((dbUser.status || 'active') !== 'active') return null;
    if (Number(dbUser.token_version) !== payload.tv) return null;

    // Always enforce live DB role rather than trusting the token's cached role
    return {
      id: dbUser.id,
      email: dbUser.email,
      role: dbUser.role
    };
  } catch {
    return null;
  }
}

// Strict Origin-Restricted CORS & Defensive Security Headers
function getCorsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin');
  const allowLocalhost = env.ALLOW_LOCALHOST_CORS === 'true';

  let allowOrigin = 'https://aildata-web.pages.dev';
  if (origin) {
    try {
      const parsed = new URL(origin);
      const isProdPages =
        parsed.protocol === 'https:' &&
        (parsed.hostname === 'aildata-web.pages.dev' || parsed.hostname.endsWith('.aildata-web.pages.dev'));
      const isAllowedDevLocalhost =
        allowLocalhost &&
        parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
        ['8081', '19006', '3000'].includes(parsed.port);

      if (isProdPages || isAllowedDevLocalhost) {
        allowOrigin = origin;
      }
    } catch {
      // Malformed Origin header: keep default allowOrigin
    }
  }

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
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
    <p>Connected to Cloudflare D1 with Role-Based Access Control, HMAC token signatures, and automated 1-year retention lifecycle.</p>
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

    // Fail closed if JWT_SECRET is missing or weak
    const jwtSecret = getValidatedJwtSecret(env);
    if (!jwtSecret) {
      console.error('[SECURITY] JWT_SECRET is missing or shorter than 32 characters. Refusing API request.');
      return new Response(
        JSON.stringify({ error: 'Server authentication configuration error' }),
        { status: 500, headers: corsHeaders }
      );
    }

    try {
      // 1. Auth: Setup Status (Public - checks if initial administrator onboarding is required)
      if (path === '/api/auth/setup-status' && method === 'GET') {
        const userCountRes = await env.DB.prepare('SELECT COUNT(*) as count FROM users').first<{ count: number }>();
        const totalUsers = userCountRes?.count ?? 0;
        return new Response(JSON.stringify({ needsSetup: totalUsers === 0 }), { status: 200, headers: corsHeaders });
      }

      // 2. Auth: Login (Public with rate limiting, timing mitigation & transparent salt upgrade)
      if (path === '/api/auth/login' && method === 'POST') {
        const body: any = await request.json();
        const { email, password } = body || {};

        if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
          return new Response(JSON.stringify({ error: 'Email and password are required' }), { status: 400, headers: corsHeaders });
        }

        const cleanEmail = email.toLowerCase().trim();

        // Check brute-force lock using UTC timestamp parsing
        const lockRes: any = await env.DB.prepare(
          'SELECT attempt_count, locked_until FROM failed_logins WHERE identifier = ?'
        ).bind(cleanEmail).first();

        const lockedUntilMs = parseUtcTimestampMs(lockRes?.locked_until);
        const nowMs = Date.now();
        if (lockedUntilMs !== null && lockedUntilMs > nowMs) {
          const remainingMinutes = Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 60000));
          return new Response(JSON.stringify({ 
            error: `Account temporarily locked due to too many failed attempts. Please try again in ${remainingMinutes} minute(s).` 
          }), { status: 429, headers: corsHeaders });
        }

        // If a previous lock window has expired, reset prior attempt count so the user gets a fresh window
        const priorAttempts = (lockedUntilMs !== null && lockedUntilMs <= nowMs)
          ? 0
          : Number(lockRes?.attempt_count || 0);

        const user: any = await env.DB.prepare(
          'SELECT id, email, role, status, password_hash, salt, COALESCE(token_version, 1) as token_version FROM users WHERE email = ?'
        ).bind(cleanEmail).first();

        let passwordValid = false;
        let needsSaltUpgrade = false;

        if (user) {
          if (user.salt) {
            // Modern format: unique per-user salt with constant-time comparison
            const hash = await hashPassword(password, user.salt);
            passwordValid = timingSafeEqualHex(hash, String(user.password_hash || ''));
          } else {
            // Backward-compatible check against legacy static salt with constant-time comparison
            const legacyHash = await hashPassword(password, 'aildata_salt');
            if (timingSafeEqualHex(legacyHash, String(user.password_hash || ''))) {
              passwordValid = true;
              needsSaltUpgrade = true;
            }
          }
        } else {
          // Run dummy PBKDF2 work to equalize latency and prevent email-enumeration timing oracle
          await hashPassword(password, DUMMY_PBKDF2_SALT);
        }

        if (!user || !passwordValid) {
          // Increment failed attempt counter
          const attempts = priorAttempts + 1;
          if (attempts >= 5) {
            const lockedUntilIso = new Date(Date.now() + 15 * 60000).toISOString();
            await env.DB.prepare(`
              INSERT INTO failed_logins (identifier, attempt_count, locked_until, last_attempt)
              VALUES (?, ?, ?, CURRENT_TIMESTAMP)
              ON CONFLICT(identifier) DO UPDATE SET
                attempt_count = excluded.attempt_count,
                locked_until = excluded.locked_until,
                last_attempt = CURRENT_TIMESTAMP;
            `).bind(cleanEmail, attempts, lockedUntilIso).run();

            await recordAuditLog(
              env.DB,
              { email: cleanEmail },
              'ACCOUNT_LOCKED',
              user?.id ?? null,
              { attempts, lockedUntil: lockedUntilIso },
              request
            );
          } else {
            await env.DB.prepare(`
              INSERT INTO failed_logins (identifier, attempt_count, locked_until, last_attempt)
              VALUES (?, ?, NULL, CURRENT_TIMESTAMP)
              ON CONFLICT(identifier) DO UPDATE SET
                attempt_count = excluded.attempt_count,
                locked_until = NULL,
                last_attempt = CURRENT_TIMESTAMP;
            `).bind(cleanEmail, attempts).run();
          }

          await recordAuditLog(env.DB, { email: cleanEmail }, 'LOGIN_FAILED', null, { attempts }, request);
          return new Response(JSON.stringify({ error: 'Invalid email or password' }), { status: 401, headers: corsHeaders });
        }

        // Check if account has been deactivated or suspended
        if (user.status === 'suspended') {
          await recordAuditLog(env.DB, { id: user.id, email: user.email }, 'LOGIN_FAILED', user.id, { reason: 'account_suspended' }, request);
          return new Response(JSON.stringify({ 
            error: 'Account has been deactivated. Please contact an administrator.' 
          }), { status: 403, headers: corsHeaders });
        }

        // On successful authentication, clear any failed login lock
        if (lockRes) {
          await env.DB.prepare('DELETE FROM failed_logins WHERE identifier = ?').bind(cleanEmail).run();
        }

        // Transparently upgrade legacy salt to unique random salt
        if (needsSaltUpgrade) {
          const newSalt = generateSalt();
          const newHash = await hashPassword(password, newSalt);
          await env.DB.prepare('UPDATE users SET password_hash = ?, salt = ?, last_login = CURRENT_TIMESTAMP WHERE id = ?').bind(newHash, newSalt, user.id).run();
        } else {
          await env.DB.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').bind(user.id).run();
        }

        await recordAuditLog(env.DB, { id: user.id, email: user.email }, 'LOGIN_SUCCESS', user.id, null, request);

        // Issue cryptographically signed HMAC token (24h TTL, bound to live token_version)
        const token = await createSignedToken(
          {
            id: user.id,
            email: user.email,
            role: user.role,
            status: user.status || 'active',
            tv: Number(user.token_version ?? 1),
            exp: Date.now() + SESSION_TTL_MS
          },
          jwtSecret
        );

        return new Response(JSON.stringify({ 
          success: true, 
          token, 
          user: { id: user.id, email: user.email, role: user.role, status: user.status || 'active' } 
        }), { status: 200, headers: corsHeaders });
      }

      // 3. Auth: Register (Admin only, except when 0 users exist to bootstrap initial admin)
      if (path === '/api/auth/register' && method === 'POST') {
        const caller = await getAuthenticatedUser(request, env, jwtSecret);
        
        // Count existing users
        const userCountRes = await env.DB.prepare('SELECT COUNT(*) as count FROM users').first<{ count: number }>();
        const totalUsers = userCountRes?.count ?? 0;

        // If system is already initialized, strictly require an existing admin token
        if (totalUsers > 0 && caller?.role !== 'admin') {
          return new Response(
            JSON.stringify({ error: 'Unauthorized: Account provisioning is restricted to administrators' }),
            { status: 403, headers: corsHeaders }
          );
        }

        const body: any = await request.json();
        const { email, password, role } = body || {};

        if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
          return new Response(JSON.stringify({ error: 'Email and password are required' }), { status: 400, headers: corsHeaders });
        }

        if (password.length < 8) {
          return new Response(JSON.stringify({ error: 'Password must be at least 8 characters' }), { status: 400, headers: corsHeaders });
        }

        const cleanEmail = email.toLowerCase().trim();
        const assignedRole = totalUsers === 0 ? 'admin' : ((role === 'admin' || role === 'analyst') ? role : 'viewer');
        const userId = 'usr_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);
        const salt = generateSalt();
        const passwordHash = await hashPassword(password, salt);

        try {
          await env.DB.prepare(
            'INSERT INTO users (id, email, password_hash, salt, role, status, token_version) VALUES (?, ?, ?, ?, ?, ?, 1)'
          ).bind(userId, cleanEmail, passwordHash, salt, assignedRole, 'active').run();

          await recordAuditLog(
            env.DB, 
            totalUsers === 0 ? { id: userId, email: cleanEmail } : caller, 
            'USER_REGISTERED', 
            userId, 
            { email: cleanEmail, role: assignedRole }, 
            request
          );

          // Only issue an auto-login token if this was first-time setup (0 existing users)
          const token = totalUsers === 0
            ? await createSignedToken(
                { id: userId, email: cleanEmail, role: assignedRole, status: 'active', tv: 1, exp: Date.now() + SESSION_TTL_MS },
                jwtSecret
              )
            : undefined;

          return new Response(JSON.stringify({ 
            success: true, 
            token, 
            user: { id: userId, email: cleanEmail, role: assignedRole, status: 'active' } 
          }), { status: 201, headers: corsHeaders });
        } catch (err: any) {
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
        const user: any = await env.DB.prepare(
          'SELECT email, role, invite_expires_at FROM users WHERE invite_token = ? AND password_hash = ?'
        ).bind(tokenHash, 'PENDING_ACTIVATION').first();

        if (!user) {
          return new Response(JSON.stringify({ valid: false, error: 'Invalid or already activated invitation link' }), { status: 404, headers: corsHeaders });
        }

        const expiresMs = parseUtcTimestampMs(user.invite_expires_at);
        if (expiresMs === null || expiresMs < Date.now()) {
          return new Response(JSON.stringify({ valid: false, error: 'This invitation link has expired' }), { status: 410, headers: corsHeaders });
        }

        return new Response(JSON.stringify({ valid: true, email: user.email, role: user.role }), { status: 200, headers: corsHeaders });
      }

      // 5. Auth: Activate Account (Public - user sets their own password)
      if (path === '/api/auth/activate' && method === 'POST') {
        const body: any = await request.json();
        const { token, password } = body || {};

        if (typeof token !== 'string' || !token.trim() || typeof password !== 'string' || !password) {
          return new Response(JSON.stringify({ error: 'Token and password are required' }), { status: 400, headers: corsHeaders });
        }

        if (password.length < 8) {
          return new Response(JSON.stringify({ error: 'Password must be at least 8 characters' }), { status: 400, headers: corsHeaders });
        }

        const tokenHash = await sha256Hex(token.trim());
        const user: any = await env.DB.prepare(
          'SELECT id, email, role, invite_expires_at, COALESCE(token_version, 1) as token_version FROM users WHERE invite_token = ? AND password_hash = ?'
        ).bind(tokenHash, 'PENDING_ACTIVATION').first();

        if (!user) {
          return new Response(JSON.stringify({ error: 'Invalid or already activated invitation link' }), { status: 400, headers: corsHeaders });
        }

        const expiresMs = parseUtcTimestampMs(user.invite_expires_at);
        if (expiresMs === null || expiresMs < Date.now()) {
          return new Response(JSON.stringify({ error: 'This invitation link has expired' }), { status: 410, headers: corsHeaders });
        }

        const nextTokenVersion = Number(user.token_version ?? 1) + 1;
        const salt = generateSalt();
        const passwordHash = await hashPassword(password, salt);
        await env.DB.prepare(
          'UPDATE users SET password_hash = ?, salt = ?, invite_token = NULL, invite_expires_at = NULL, status = ?, token_version = ?, last_login = CURRENT_TIMESTAMP WHERE id = ?'
        ).bind(passwordHash, salt, 'active', nextTokenVersion, user.id).run();

        await recordAuditLog(env.DB, { id: user.id, email: user.email }, 'USER_ACTIVATED', user.id, null, request);

        const sessionToken = await createSignedToken(
          { id: user.id, email: user.email, role: user.role, status: 'active', tv: nextTokenVersion, exp: Date.now() + SESSION_TTL_MS },
          jwtSecret
        );

        return new Response(JSON.stringify({ 
          success: true, 
          token: sessionToken, 
          user: { id: user.id, email: user.email, role: user.role, status: 'active' } 
        }), { status: 200, headers: corsHeaders });
      }

      // Authentication checkpoint for all protected /api endpoints
      const authUser = await getAuthenticatedUser(request, env, jwtSecret);
      if (!authUser) {
        return new Response(JSON.stringify({ error: 'Unauthorized: Session missing, invalid, or expired' }), { status: 401, headers: corsHeaders });
      }

      // 6. Auth: Invite Team Member (Admin only)
      if (path === '/api/auth/invite' && method === 'POST') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Only administrators can invite users' }), { status: 403, headers: corsHeaders });
        }

        const body: any = await request.json();
        const { email, role } = body || {};

        if (typeof email !== 'string' || !email.trim()) {
          return new Response(JSON.stringify({ error: 'Email is required' }), { status: 400, headers: corsHeaders });
        }

        const assignedRole = (role === 'admin' || role === 'analyst') ? role : 'viewer';
        const cleanEmail = email.toLowerCase().trim();

        const existing: any = await env.DB.prepare('SELECT id, password_hash FROM users WHERE email = ?').bind(cleanEmail).first();
        if (existing && existing.password_hash !== 'PENDING_ACTIVATION') {
          return new Response(JSON.stringify({ error: 'A registered account already exists for this email address' }), { status: 400, headers: corsHeaders });
        }

        const inviteToken = 'inv_' + crypto.randomUUID().replace(/-/g, '');
        const inviteTokenHash = await sha256Hex(inviteToken);
        const expiresAt = new Date(Date.now() + 7 * 86400000).toISOString();
        const newUserId = 'usr_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);

        const targetId = existing ? existing.id : newUserId;
        if (existing) {
          await env.DB.prepare(
            'UPDATE users SET role = ?, invite_token = ?, invite_expires_at = ?, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?'
          ).bind(assignedRole, inviteTokenHash, expiresAt, existing.id).run();
        } else {
          await env.DB.prepare(
            'INSERT INTO users (id, email, password_hash, role, invite_token, invite_expires_at, token_version, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)'
          ).bind(targetId, cleanEmail, 'PENDING_ACTIVATION', assignedRole, inviteTokenHash, expiresAt).run();
        }

        await recordAuditLog(env.DB, authUser, 'USER_INVITED', targetId, { email: cleanEmail, role: assignedRole }, request);

        return new Response(JSON.stringify({ 
          success: true, 
          inviteToken, 
          email: cleanEmail, 
          role: assignedRole, 
          expiresAt 
        }), { status: 201, headers: corsHeaders });
      }

      // ======================================================================
      // Admin User Management Endpoints (Admin role strictly required)
      // ======================================================================

      // 6a. Admin: List All Users with Status and Lock Metrics
      if (path === '/api/admin/users' && method === 'GET') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const { results } = await env.DB.prepare(`
          SELECT 
            u.id, 
            u.email, 
            u.role, 
            COALESCE(u.status, 'active') as status,
            u.created_at, 
            u.last_login,
            u.invite_expires_at,
            CASE WHEN u.password_hash = 'PENDING_ACTIVATION' THEN 1 ELSE 0 END as is_pending_invite,
            COALESCE(fl.attempt_count, 0) as failed_attempts,
            fl.locked_until,
            CASE WHEN fl.locked_until IS NOT NULL AND datetime(fl.locked_until) > datetime('now') THEN 1 ELSE 0 END as is_locked
          FROM users u
          LEFT JOIN failed_logins fl ON LOWER(fl.identifier) = LOWER(u.email)
          ORDER BY u.created_at DESC;
        `).all();

        return new Response(JSON.stringify({ users: results || [] }), { status: 200, headers: corsHeaders });
      }

      // 6h. Admin: Get Audit Logs (Admin role strictly required)
      if (path === '/api/admin/audit-logs' && method === 'GET') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const limit = parseBoundedInt(url.searchParams.get('limit'), 100, 1, 500);
        const offset = parseBoundedInt(url.searchParams.get('offset'), 0, 0, 1000000);
        const actionFilter = url.searchParams.get('action');

        let query = 'SELECT id, actor_id, actor_email, action, target_id, metadata, ip_address, created_at FROM audit_logs';
        let countQuery = 'SELECT COUNT(*) as total FROM audit_logs';
        const params: any[] = [];

        if (actionFilter) {
          query += ' WHERE action = ?';
          countQuery += ' WHERE action = ?';
          params.push(actionFilter);
        }

        query += ' ORDER BY created_at DESC LIMIT ? OFFSET ?;';
        params.push(limit, offset);

        const logsRes = await env.DB.prepare(query).bind(...params).all();
        const countRes = await env.DB.prepare(countQuery).bind(...(actionFilter ? [actionFilter] : [])).first<{ total: number }>();

        return new Response(JSON.stringify({
          logs: logsRes.results || [],
          total: countRes?.total || 0,
          limit,
          offset
        }), { status: 200, headers: corsHeaders });
      }

      // 6b. Admin: Update User Role (Promote / Demote)
      if (path.startsWith('/api/admin/users/') && path.endsWith('/role') && (method === 'PATCH' || method === 'PUT')) {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const userId = path.split('/api/admin/users/')[1].replace('/role', '');
        const body: any = await request.json();
        const { role: newRole } = body;

        if (!['admin', 'analyst', 'viewer'].includes(newRole)) {
          return new Response(JSON.stringify({ error: 'Invalid role specified. Must be admin, analyst, or viewer.' }), { status: 400, headers: corsHeaders });
        }

        const targetUser: any = await env.DB.prepare('SELECT id, email, role, status FROM users WHERE id = ?').bind(userId).first();
        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
        }

        // Prevent demoting the last active administrator
        if (targetUser.role === 'admin' && newRole !== 'admin') {
          const adminCountRes = await env.DB.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin' AND COALESCE(status, 'active') = 'active'").first<{ count: number }>();
          if ((adminCountRes?.count ?? 0) <= 1) {
            return new Response(JSON.stringify({ error: 'Cannot demote the only remaining active administrator.' }), { status: 400, headers: corsHeaders });
          }
        }

        await env.DB.prepare('UPDATE users SET role = ?, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?').bind(newRole, userId).run();
        await recordAuditLog(env.DB, authUser, 'ROLE_CHANGED', userId, { field: 'role', before: targetUser.role, after: newRole, previousRole: targetUser.role, newRole }, request);

        return new Response(JSON.stringify({ 
          success: true, 
          user: { id: userId, email: targetUser.email, role: newRole } 
        }), { status: 200, headers: corsHeaders });
      }

      // 6c. Admin: Update User Status (Activate / Suspend)
      if (path.startsWith('/api/admin/users/') && path.endsWith('/status') && (method === 'PATCH' || method === 'PUT')) {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const userId = path.split('/api/admin/users/')[1].replace('/status', '');
        const body: any = await request.json();
        const { status: newStatus } = body;

        if (!['active', 'suspended'].includes(newStatus)) {
          return new Response(JSON.stringify({ error: 'Invalid status specified. Must be active or suspended.' }), { status: 400, headers: corsHeaders });
        }

        const targetUser: any = await env.DB.prepare('SELECT id, email, role, status FROM users WHERE id = ?').bind(userId).first();
        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
        }

        // Guard: Admin cannot suspend their own account
        if (targetUser.id === authUser.id && newStatus === 'suspended') {
          return new Response(JSON.stringify({ error: 'You cannot suspend your own administrator account.' }), { status: 400, headers: corsHeaders });
        }

        // Guard: Cannot suspend the last active administrator
        if (targetUser.role === 'admin' && newStatus === 'suspended') {
          const adminCountRes = await env.DB.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin' AND COALESCE(status, 'active') = 'active'").first<{ count: number }>();
          if ((adminCountRes?.count ?? 0) <= 1) {
            return new Response(JSON.stringify({ error: 'Cannot suspend the only remaining active administrator.' }), { status: 400, headers: corsHeaders });
          }
        }

        await env.DB.prepare('UPDATE users SET status = ?, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?').bind(newStatus, userId).run();
        await recordAuditLog(env.DB, authUser, 'STATUS_CHANGED', userId, { field: 'status', before: targetUser.status, after: newStatus, previousStatus: targetUser.status, newStatus }, request);

        return new Response(JSON.stringify({ 
          success: true, 
          user: { id: userId, email: targetUser.email, status: newStatus } 
        }), { status: 200, headers: corsHeaders });
      }

      // 6d. Admin: Unlock Rate-Limited / Brute-Force Locked Account
      if (path.startsWith('/api/admin/users/') && path.endsWith('/unlock') && method === 'POST') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const userId = path.split('/api/admin/users/')[1].replace('/unlock', '');
        const targetUser: any = await env.DB.prepare('SELECT id, email FROM users WHERE id = ?').bind(userId).first();
        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
        }

        await env.DB.prepare('DELETE FROM failed_logins WHERE LOWER(identifier) = LOWER(?)').bind(targetUser.email).run();
        await recordAuditLog(env.DB, authUser, 'ACCOUNT_UNLOCKED', userId, { email: targetUser.email }, request);

        return new Response(JSON.stringify({ 
          success: true, 
          message: `Account for ${targetUser.email} has been unlocked.` 
        }), { status: 200, headers: corsHeaders });
      }

      // 6e. Admin: Re-issue / Reset Activation or Password Link
      if (path.startsWith('/api/admin/users/') && path.endsWith('/reset-invite') && method === 'POST') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const userId = path.split('/api/admin/users/')[1].replace('/reset-invite', '');
        const targetUser: any = await env.DB.prepare('SELECT id, email, role FROM users WHERE id = ?').bind(userId).first();
        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
        }

        const inviteToken = 'inv_' + crypto.randomUUID().replace(/-/g, '');
        const inviteTokenHash = await sha256Hex(inviteToken);
        const expiresAt = new Date(Date.now() + 7 * 86400000).toISOString();

        await env.DB.batch([
          env.DB.prepare('UPDATE users SET password_hash = ?, invite_token = ?, invite_expires_at = ?, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?')
            .bind('PENDING_ACTIVATION', inviteTokenHash, expiresAt, userId),
          env.DB.prepare('DELETE FROM failed_logins WHERE LOWER(identifier) = LOWER(?)')
            .bind(targetUser.email)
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

      // 6f. Admin: Direct Manual Password Reset
      if (path.startsWith('/api/admin/users/') && path.endsWith('/password') && method === 'POST') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const userId = path.split('/api/admin/users/')[1].replace('/password', '');
        const body: any = await request.json();
        const { password } = body || {};

        if (typeof password !== 'string' || password.length < 8) {
          return new Response(JSON.stringify({ error: 'Password must be at least 8 characters' }), { status: 400, headers: corsHeaders });
        }

        const targetUser: any = await env.DB.prepare('SELECT id, email FROM users WHERE id = ?').bind(userId).first();
        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
        }

        const salt = generateSalt();
        const passwordHash = await hashPassword(password, salt);

        await env.DB.batch([
          env.DB.prepare('UPDATE users SET password_hash = ?, salt = ?, invite_token = NULL, invite_expires_at = NULL, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?')
            .bind(passwordHash, salt, userId),
          env.DB.prepare('DELETE FROM failed_logins WHERE LOWER(identifier) = LOWER(?)')
            .bind(targetUser.email)
        ]);

        await recordAuditLog(env.DB, authUser, 'PASSWORD_RESET', userId, { email: targetUser.email }, request);

        return new Response(JSON.stringify({ 
          success: true, 
          message: `Password successfully updated for ${targetUser.email}.` 
        }), { status: 200, headers: corsHeaders });
      }

      // 6g. Admin: Permanently Delete User
      if (path.startsWith('/api/admin/users/') && method === 'DELETE') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Administrator privileges required' }), { status: 403, headers: corsHeaders });
        }

        const userId = path.split('/api/admin/users/')[1];
        if (!userId) {
          return new Response(JSON.stringify({ error: 'User ID is required' }), { status: 400, headers: corsHeaders });
        }

        const targetUser: any = await env.DB.prepare('SELECT id, email, role FROM users WHERE id = ?').bind(userId).first();
        if (!targetUser) {
          return new Response(JSON.stringify({ error: 'User not found' }), { status: 404, headers: corsHeaders });
        }

        // Prevent admin from deleting their own account
        if (targetUser.id === authUser.id) {
          return new Response(JSON.stringify({ error: 'You cannot delete your own account.' }), { status: 400, headers: corsHeaders });
        }

        // Prevent deleting the last administrator
        if (targetUser.role === 'admin') {
          const adminCountRes = await env.DB.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin'").first<{ count: number }>();
          if ((adminCountRes?.count ?? 0) <= 1) {
            return new Response(JSON.stringify({ error: 'Cannot delete the only remaining administrator.' }), { status: 400, headers: corsHeaders });
          }
        }

        await env.DB.batch([
          env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId),
          env.DB.prepare('DELETE FROM failed_logins WHERE LOWER(identifier) = LOWER(?)').bind(targetUser.email)
        ]);

        await recordAuditLog(env.DB, authUser, 'USER_DELETED', userId, { email: targetUser.email, role: targetUser.role }, request);

        return new Response(JSON.stringify({ 
          success: true, 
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
          query += ' ORDER BY created_at DESC LIMIT ? OFFSET ?;';
          stmt = env.DB.prepare(query).bind(limit, offset);
        }

        const { results } = await stmt.all();
        return new Response(JSON.stringify(results), { status: 200, headers: corsHeaders });
      }

      // 7b. Imported Spreadsheet Staging Categories Breakdown (Viewer+)
      // Only returns categories currently present in dynamic_records staging.
      if (path === '/api/records/categories' && method === 'GET') {
        const query = `
          SELECT 
            dr.category,
            COUNT(dr.id) as stagingCount,
            COALESCE(dt_counts.detention_count, 0) as detentionCount
          FROM dynamic_records dr
          LEFT JOIN (
            SELECT category, COUNT(*) as detention_count 
            FROM detentions 
            WHERE category IS NOT NULL 
            GROUP BY category
          ) dt_counts ON dr.category = dt_counts.category
          WHERE dr.category IS NOT NULL
          GROUP BY dr.category
          ORDER BY dr.category ASC;
        `;
        const { results } = await env.DB.prepare(query).all();
        const mapped = (results || []).map((r: any) => ({
          category: r.category,
          stagingCount: Number(r.stagingCount || 0),
          detentionCount: Number(r.detentionCount || 0)
        }));
        return new Response(JSON.stringify(mapped), { status: 200, headers: corsHeaders });
      }

      // 8. Detainees: Get Normalized Detainees list with latest detention summary (Viewer+)
      if (path === '/api/detainees' && method === 'GET') {
        const limit = parseBoundedInt(url.searchParams.get('limit'), 100, 1, 1000);
        const offset = parseBoundedInt(url.searchParams.get('offset'), 0, 0, 1000000);
        const search = url.searchParams.get('search')?.toLowerCase().trim();
        const sortBy = url.searchParams.get('sortBy');
        const sortOrder = url.searchParams.get('sortOrder')?.toLowerCase() === 'asc' ? 'ASC' : 'DESC';

        const today = new Date().toISOString().split('T')[0];

        const validSortColumns: Record<string, string> = {
          name: 'd.name',
          jacket_number: 'd.jacket_number',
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
          sent_to: 'f_to.name',
          delivering_agency: 'a.name',
          stay_count: 'stay_count',
          charges: 'charges_summary',
          judge_ordered: 'judge_ordered',
          decision_date: 'decision_date',
          day_wait: 'day_wait',
          habeas_notes: 'habeas_notes',
          penpal: 'penpal',
          loc_note: 'loc_note',
          created_at: 'd.created_at'
        };

        const sortCol = sortBy && Object.prototype.hasOwnProperty.call(validSortColumns, sortBy)
          ? validSortColumns[sortBy]
          : 'd.created_at';

        const fromJoins = `
          FROM detainees d
          LEFT JOIN detentions dt ON dt.detainee_id = d.id AND dt.id = (
            SELECT id FROM detentions WHERE detainee_id = d.id ORDER BY book_date_gcj DESC LIMIT 1
          )
          LEFT JOIN facilities f_from ON f_from.id = dt.came_from
          LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
          LEFT JOIN agencies a ON a.id = dt.delivering_agency
        `;

        let query = `
          SELECT 
            d.id, d.jacket_number, d.name, d.age, d.race, d.sex, d.country, d.ice_case_number, d.created_at, d.updated_at,
            dt.id as detention_id, dt.book_date_gcj, dt.departure_date, dt.cell, dt.days_prior_facility,
            f_from.name as came_from, f_to.name as sent_to, f_to.name as sent_to_note,
            a.name as delivering_agency,
            (SELECT COUNT(*) FROM detentions d2 WHERE d2.detainee_id = d.id) as stay_count,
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
            (SELECT h.notes FROM legal_proceedings lp LEFT JOIN habeas h ON h.id = lp.habeus_id WHERE lp.detention_id = dt.id AND h.notes IS NOT NULL LIMIT 1) as habeas_notes,
            (SELECT penpal FROM correspondence cp WHERE cp.detainee_id = d.id LIMIT 1) as penpal,
            (SELECT loc_note FROM correspondence cp WHERE cp.detainee_id = d.id LIMIT 1) as loc_note
          ${fromJoins}
        `;

        let searchWhere = '';
        const searchParams: string[] = [];
        if (search) {
          const likePattern = `%${search}%`;
          const clauses = [
            `LOWER(COALESCE(d.name, '')) LIKE ?`,
            `LOWER(COALESCE(d.jacket_number, '')) LIKE ?`,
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
            `LOWER(COALESCE(f_to.name, '')) LIKE ?`,
            `LOWER(COALESCE(a.name, '')) LIKE ?`,
            `EXISTS (SELECT 1 FROM charges c WHERE c.detention_id = dt.id AND LOWER(COALESCE(c.charge_description, '')) LIKE ?)`,
            `EXISTS (SELECT 1 FROM legal_proceedings lp LEFT JOIN habeas h ON h.id = lp.habeus_id WHERE lp.detention_id = dt.id AND (LOWER(COALESCE(lp.judge_ordered, '')) LIKE ? OR LOWER(COALESCE(lp.decision_date, '')) LIKE ? OR LOWER(COALESCE(h.notes, '')) LIKE ?))`,
            `EXISTS (SELECT 1 FROM correspondence cp WHERE cp.detainee_id = d.id AND (LOWER(COALESCE(cp.penpal, '')) LIKE ? OR LOWER(COALESCE(cp.loc_note, '')) LIKE ?))`
          ];
          for (let i = 0; i < 20; i++) searchParams.push(likePattern);

          // Also match displayed "In Custody" label when user searches for "in custody" / "custody"
          if ('in custody'.includes(search)) {
            clauses.push(`(dt.departure_date IS NULL OR TRIM(dt.departure_date) = '' OR LOWER(TRIM(dt.departure_date)) IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current'))`);
          }

          searchWhere = ` WHERE ${clauses.join(' OR ')}`;
        }

        const countQuery = search
          ? `SELECT COUNT(*) as total ${fromJoins} ${searchWhere};`
          : `SELECT COUNT(*) as total FROM detainees d;`;
        const countStmt = search
          ? env.DB.prepare(countQuery).bind(...searchParams)
          : env.DB.prepare(countQuery);
        const countRes = await countStmt.first<{ total: number }>();
        const total = countRes?.total || 0;

        const secondaryOrder = sortBy === 'departure_date' ? 'days_in_gcj DESC, d.created_at DESC' : 'd.created_at DESC';
        query += `${searchWhere} ORDER BY ${sortCol} ${sortOrder}, ${secondaryOrder} LIMIT ? OFFSET ?;`;
        const stmt = search
          ? env.DB.prepare(query).bind(today, ...searchParams, limit, offset)
          : env.DB.prepare(query).bind(today, limit, offset);

        const { results } = await stmt.all();
        return new Response(JSON.stringify({ results, total }), { status: 200, headers: corsHeaders });
      }

      // 9. Detainees: Master-Detail by ID (Viewer+)
      if (path.startsWith('/api/detainees/') && method === 'GET') {
        const detaineeId = path.split('/api/detainees/')[1];
        if (!detaineeId) {
          return new Response(JSON.stringify({ error: 'Detainee ID required' }), { status: 400, headers: corsHeaders });
        }

        const detainee = await env.DB.prepare(
          'SELECT * FROM detainees WHERE id = ?'
        ).bind(detaineeId).first();

        if (!detainee) {
          return new Response(JSON.stringify({ error: 'Detainee not found' }), { status: 404, headers: corsHeaders });
        }

        // Optional high-assurance logging for sensitive detainee record access
        await recordAuditLog(env.DB, authUser, 'SENSITIVE_RECORD_ACCESSED', detaineeId, { detaineeId }, request);

        const detentions = (await env.DB.prepare(`
          SELECT dt.id, dt.detainee_id, dt.category, dt.book_date_gcj, dt.departure_date, dt.cell,
                 dt.days_prior_facility,
                 f_from.name AS came_from,
                 f_to.name AS sent_to,
                 f_to.name AS sent_to_note,
                 a.name AS delivering_agency,
                 dt.created_at
          FROM detentions dt
          LEFT JOIN facilities f_from ON f_from.id = dt.came_from
          LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
          LEFT JOIN agencies a ON a.id = dt.delivering_agency
          WHERE dt.detainee_id = ?
          ORDER BY dt.book_date_gcj DESC
        `).bind(detaineeId).all()).results || [];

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

        const correspondence = (await env.DB.prepare(
          'SELECT * FROM correspondence WHERE detainee_id = ?'
        ).bind(detaineeId).all()).results || [];

        return new Response(JSON.stringify({
          detainee,
          detentions,
          charges,
          legalProceedings,
          correspondence
        }), { status: 200, headers: corsHeaders });
      }

      // 9b. Detainees: Update Detainee & Detention In-Place (Analyst+)
      if (path.startsWith('/api/detainees/') && (method === 'PATCH' || method === 'PUT')) {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Editing detainee records requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        const detaineeId = path.split('/api/detainees/')[1];
        if (!detaineeId) {
          return new Response(JSON.stringify({ error: 'Detainee ID required' }), { status: 400, headers: corsHeaders });
        }

        const body: any = await request.json();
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
              SELECT dt.id, dt.book_date_gcj, dt.departure_date, dt.cell, dt.days_prior_facility,
                     f_from.name AS came_from,
                     f_to.name AS sent_to,
                     a.name AS delivering_agency
              FROM detentions dt
              LEFT JOIN facilities f_from ON f_from.id = dt.came_from
              LEFT JOIN facilities f_to ON f_to.id = dt.sent_to
              LEFT JOIN agencies a ON a.id = dt.delivering_agency
              WHERE dt.id = ?
            `).bind(targetDetentionId).first<any>()
          : null;
        const existingCharges = targetDetentionId ? (await env.DB.prepare('SELECT charge_description FROM charges WHERE detention_id = ?').bind(targetDetentionId).all()).results?.map((c: any) => c.charge_description) || [] : [];
        const existingCorr = await env.DB.prepare('SELECT id, penpal, loc_note FROM correspondence WHERE detainee_id = ? LIMIT 1').bind(detaineeId).first<any>();
        const existingProc = targetDetentionId
          ? await env.DB.prepare(
              'SELECT lp.id, lp.habeus_id, lp.decision_date, lp.judge_ordered, h.notes as habeas_notes FROM legal_proceedings lp LEFT JOIN habeas h ON h.id = lp.habeus_id WHERE lp.detention_id = ? LIMIT 1'
            ).bind(targetDetentionId).first<any>()
          : null;

        const diffs: { field: string; before: any; after: any }[] = [];

        // 1. Detainee profile updates
        const detaineeFields: Record<string, string> = {
          name: 'name',
          jacket_number: 'jacket_number',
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
            if (col === 'country') {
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
          book_date_gcj: 'book_date_gcj',
          departure_date: 'departure_date',
          cell: 'cell',
          days_prior_facility: 'days_prior_facility',
          came_from: 'came_from',
          sent_to: 'sent_to',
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
              for (const [key, col] of Object.entries(detentionFields)) {
                if (body[key] !== undefined) {
                  changedFields.push(`detention_${key}`);
                  const rawNewVal = body[key] !== null && String(body[key]).trim() !== '' ? String(body[key]).trim() : null;
                  let newVal: string | number | null = rawNewVal;
                  if ((col === 'book_date_gcj' || col === 'departure_date') && rawNewVal) {
                    newVal = normalizeDateString(rawNewVal);
                  } else if (col === 'days_prior_facility') {
                    newVal = parseOptionalInt(rawNewVal);
                  } else if (col === 'came_from' || col === 'sent_to') {
                    newVal = normalizeFacilityName(rawNewVal) ?? null;
                  } else if (col === 'delivering_agency') {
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
                    detentionParams.push(await resolveSingleLookupId(env.DB, 'facilities', newVal ? String(newVal) : null));
                  } else {
                    detentionParams.push(newVal);
                  }
                }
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
            }
          }
        }

        let correspondenceModified = false;
        // 3. Correspondence (penpal & loc_note) updates
        const hasPenpal = body.penpal !== undefined;
        const hasLocNote = body.loc_note !== undefined;
        if (hasPenpal || hasLocNote) {
          correspondenceModified = true;
          const corrUpdates: string[] = [];
          const corrParams: any[] = [];
          let nextPenpal: string | null = existingCorr?.penpal ?? null;
          let nextLocNote: string | null = existingCorr?.loc_note ?? null;

          if (hasPenpal) {
            changedFields.push('penpal');
            nextPenpal = normalizePenpal(body.penpal) ?? null;
            const oldPenpal = existingCorr?.penpal || null;
            if (String(oldPenpal ?? '') !== String(nextPenpal ?? '')) {
              diffs.push({ field: 'penpal', before: oldPenpal, after: nextPenpal });
            }
            corrUpdates.push('penpal = ?');
            corrParams.push(nextPenpal);
          }

          if (hasLocNote) {
            changedFields.push('loc_note');
            nextLocNote = normalizeLocNote(body.loc_note) ?? null;
            const oldLocNote = existingCorr?.loc_note || null;
            if (String(oldLocNote ?? '') !== String(nextLocNote ?? '')) {
              diffs.push({ field: 'loc_note', before: oldLocNote, after: nextLocNote });
            }
            corrUpdates.push('loc_note = ?');
            corrParams.push(nextLocNote);
          }

          if (existingCorr?.id) {
            corrParams.push(existingCorr.id, detaineeId);
            statements.push(
              env.DB.prepare(
                `UPDATE correspondence SET ${corrUpdates.join(', ')} WHERE id = ? AND detainee_id = ?`
              ).bind(...corrParams)
            );
          } else if (nextPenpal !== null || nextLocNote !== null) {
            statements.push(
              env.DB.prepare('INSERT INTO correspondence (detainee_id, penpal, loc_note) VALUES (?, ?, ?)').bind(
                detaineeId,
                nextPenpal,
                nextLocNote
              )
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
            nextDecisionDate = rawDecVal ? normalizeStrictDateString(rawDecVal) : null;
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
            const dDiffs = diffs.filter(d => ['name', 'jacket_number', 'country', 'age', 'sex', 'race', 'ice_case_number'].includes(d.field));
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
            const corrDiffs = diffs.filter(d => d.field === 'penpal' || d.field === 'loc_note');
            await recordAuditLog(env.DB, authUser, 'CORRESPONDENCE_MODIFIED', detaineeId, { changedFields, diffs: corrDiffs }, request);
          }
        }

        return new Response(JSON.stringify({ success: true, detaineeId }), { status: 200, headers: corsHeaders });
      }

      // 10. Stats: Server-side SQL Aggregations (Viewer+)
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
          WHERE c.penpal IS NOT NULL
            AND TRIM(c.penpal) != ''
            AND LOWER(TRIM(c.penpal)) NOT IN ('none', 'n/a', 'na', 'no', '-', '--', 'null', 'false', '0')
            AND ${ACTIVE_DETENTION_SQL}
        `).bind(asOf, asOf).first<{ c: number }>())?.c ?? 0;

        // Metric 1: Removed in last 6 months ending at `asOf` (Distinct departed detainees)
        const removedLast6MonthsRes = await env.DB.prepare(`
          SELECT COUNT(DISTINCT detainee_id) as c FROM detentions
          WHERE departure_date IS NOT NULL 
            AND TRIM(departure_date) != '' 
            AND LOWER(TRIM(departure_date)) NOT IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
            AND departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
            AND substr(departure_date, 1, 10) >= date(?, '-6 months')
            AND substr(departure_date, 1, 10) <= ?
        `).bind(asOf, asOf).first<{ c: number }>();
        const removedLast6Months = removedLast6MonthsRes?.c ?? 0;

        // Metric 1b: Removals broken down by month (6 months ending at `asOf`)
        const removalsByMonthRaw = (await env.DB.prepare(`
          SELECT 
            substr(departure_date, 1, 7) as month,
            COUNT(DISTINCT detainee_id) as count
          FROM detentions
          WHERE departure_date IS NOT NULL 
            AND TRIM(departure_date) != '' 
            AND LOWER(TRIM(departure_date)) NOT IN ('present', 'today', 'ongoing', 'in custody', 'active', 'current')
            AND departure_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
            AND substr(departure_date, 1, 10) >= date(?, '-6 months')
            AND substr(departure_date, 1, 10) <= ?
          GROUP BY month
          ORDER BY month ASC
        `).bind(asOf, asOf).all<{ month: string; count: number }>()).results || [];

        // Metric 2: Average new per day per month (6 months ending at `asOf`)
        const intakeVelocityRaw = (await env.DB.prepare(`
          SELECT 
            substr(book_date_gcj, 1, 7) as month,
            COUNT(*) as total,
            COUNT(DISTINCT substr(book_date_gcj, 1, 10)) as active_days
          FROM detentions
          WHERE book_date_gcj IS NOT NULL 
            AND TRIM(book_date_gcj) != ''
            AND book_date_gcj GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
            AND substr(book_date_gcj, 1, 10) >= date(?, '-6 months')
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
            CASE 
              WHEN age IS NULL OR TRIM(age) = '' OR CAST(age AS INT) <= 0 THEN 'Unknown'
              WHEN CAST(age AS INT) < 18 THEN 'Under 18'
              WHEN CAST(age AS INT) BETWEEN 18 AND 25 THEN '18–25'
              WHEN CAST(age AS INT) BETWEEN 26 AND 35 THEN '26–35'
              WHEN CAST(age AS INT) BETWEEN 36 AND 50 THEN '36–50'
              WHEN CAST(age AS INT) >= 51 THEN '51+'
              ELSE 'Unknown'
            END as age_group,
            COUNT(*) as count
          FROM detainees
          GROUP BY age_group
          ORDER BY 
            CASE age_group
              WHEN 'Under 18' THEN 1
              WHEN '18–25' THEN 2
              WHEN '26–35' THEN 3
              WHEN '36–50' THEN 4
              WHEN '51+' THEN 5
              ELSE 6
            END
        `).all<{ age_group: string; count: number }>()).results || [];

        const totalAgeCount = ageDistributionRaw.reduce((acc, curr) => acc + curr.count, 0) || 1;
        const ageDistribution = ageDistributionRaw.map(r => ({
          group: r.age_group,
          count: r.count,
          percentage: Number(((r.count / totalAgeCount) * 100).toFixed(1))
        }));

        const ageDistributionCurrentRaw = (await env.DB.prepare(`
          SELECT 
            CASE 
              WHEN d.age IS NULL OR TRIM(d.age) = '' OR CAST(d.age AS INT) <= 0 THEN 'Unknown'
              WHEN CAST(d.age AS INT) < 18 THEN 'Under 18'
              WHEN CAST(d.age AS INT) BETWEEN 18 AND 25 THEN '18–25'
              WHEN CAST(d.age AS INT) BETWEEN 26 AND 35 THEN '26–35'
              WHEN CAST(d.age AS INT) BETWEEN 36 AND 50 THEN '36–50'
              WHEN CAST(d.age AS INT) >= 51 THEN '51+'
              ELSE 'Unknown'
            END as age_group,
            COUNT(DISTINCT d.id) as count
          FROM detainees d
          INNER JOIN detentions dt ON dt.detainee_id = d.id
          WHERE ${ACTIVE_DETENTION_SQL}
          GROUP BY age_group
          ORDER BY 
            CASE age_group
              WHEN 'Under 18' THEN 1
              WHEN '18–25' THEN 2
              WHEN '26–35' THEN 3
              WHEN '36–50' THEN 4
              WHEN '51+' THEN 5
              ELSE 6
            END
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

        // Recent aggregate rollups
        const rollups = (await env.DB.prepare(`
          SELECT * FROM aggregate_rollups ORDER BY snapshot_date DESC LIMIT 7
        `).all()).results || [];

        return new Response(JSON.stringify({
          asOfDate: asOf,
          totalDynamic,
          counts: {
            detainees: totalDetainees,
            detentions: totalDetentions,
            charges: totalCharges,
            legal_proceedings: totalLegal,
            correspondence: totalCorrespondence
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
          sexDistributionCurrent: sexDistributionCurrent.map(r => [r.sex, r.count]),
          rollups
        }), { status: 200, headers: corsHeaders });
      }

      // 10a. Advanced Analytics: Filter Options (Analyst & Admin ONLY)
      if (path === '/api/analytics/options' && method === 'GET') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Advanced Analytics requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }
        const options = await getAnalyticsFilterOptions(env.DB);
        return new Response(JSON.stringify(options), { status: 200, headers: corsHeaders });
      }

      // 10a2. Advanced Analytics: Cohort Summary, Pivot, LOS, Facility Flows, Legal & Charges (Analyst & Admin ONLY)
      if (path === '/api/analytics/summary' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Advanced Analytics requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }
        const body: any = await request.json().catch(() => ({}));
        const filter = body?.filter && typeof body.filter === 'object' ? body.filter : {};
        const rowDim: PivotDimension = ALLOWED_DIMENSIONS.has(body?.rowDim) ? body.rowDim : 'country';
        const colDim: PivotDimension = ALLOWED_DIMENSIONS.has(body?.colDim) ? body.colDim : 'judge_ordered';

        const summary = await runAnalyticsSummary(env.DB, filter, rowDim, colDim);
        return new Response(JSON.stringify(summary), { status: 200, headers: corsHeaders });
      }

      // 10a3. Advanced Analytics: Paginated Cohort Drill-Down (Analyst & Admin ONLY, audit-logged)
      if (path === '/api/analytics/drilldown' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Advanced Analytics drill-down requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }
        const body: any = await request.json().catch(() => ({}));
        const filter = body?.filter && typeof body.filter === 'object' ? body.filter : {};
        const slice = body?.slice && typeof body.slice === 'object' ? body.slice : {};
        const limit = Math.min(Math.max(1, Number(body?.limit) || 50), 200);
        const offset = Math.max(0, Number(body?.offset) || 0);

        const drilldown = await runAnalyticsDrilldown(env.DB, filter, slice, limit, offset);
        await recordAuditLog(env.DB, authUser, 'ANALYTICS_DRILLDOWN_ACCESSED', null, {
          filter,
          slice,
          resultTotal: drilldown.total,
          limit,
          offset
        }, request);

        return new Response(JSON.stringify(drilldown), { status: 200, headers: corsHeaders });
      }

      // 10a4. Advanced Analytics: Historical Census & Net-Flow Time Series (Analyst & Admin ONLY)
      if (path === '/api/analytics/timeseries' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Advanced Analytics time series requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }
        const body: any = await request.json().catch(() => ({}));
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

      // 10a5. Advanced Analytics: Period-over-Period Comparison (Analyst & Admin ONLY)
      if (path === '/api/analytics/compare' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Advanced Analytics comparison requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }
        const body: any = await request.json().catch(() => ({}));
        const filter = body?.filter && typeof body.filter === 'object' ? body.filter : {};
        const periodA = body?.periodA && typeof body.periodA === 'object' ? body.periodA : undefined;
        const periodB = body?.periodB && typeof body.periodB === 'object' ? body.periodB : undefined;

        const result = await runAnalyticsPeriodCompare(env.DB, filter, periodA, periodB);
        return new Response(JSON.stringify(result), { status: 200, headers: corsHeaders });
      }

      // 10b. Pre-Flight Analysis for Curation & Deduplication (Analyst+)
      if (path === '/api/records/analyze' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Analysis requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        const contentLength = Number.parseInt(request.headers.get('Content-Length') || '0', 10);
        if (Number.isFinite(contentLength) && contentLength > MAX_INGESTION_BODY_BYTES) {
          return new Response(JSON.stringify({ error: 'Payload too large (max 100 MB per request)' }), { status: 413, headers: corsHeaders });
        }

        const body: any = await request.json();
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

        const contentLength = Number.parseInt(request.headers.get('Content-Length') || '0', 10);
        if (Number.isFinite(contentLength) && contentLength > MAX_INGESTION_BODY_BYTES) {
          return new Response(JSON.stringify({ error: 'Payload too large (max 100 MB per request)' }), { status: 413, headers: corsHeaders });
        }

        const body: any = await request.json();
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
          throw err;
        }

        await recordAuditLog(env.DB, authUser, 'CURATED_INGESTION_COMMITTED', null, { category, insertedDetainees: result.insertedDetainees, updatedDetainees: result.updatedDetainees }, request);

        return new Response(JSON.stringify(result), { status: 200, headers: corsHeaders });
      }

      // 10d. Data Export & Reports Endpoint (Analyst+)
      if (path === '/api/export' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Export requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        const body: any = await request.json();
        const { format = 'json', entityType = 'detainees', filterCriteria = {} } = body || {};

        let items: any[] = [];
        if (entityType === 'detainees') {
          items = (await env.DB.prepare('SELECT * FROM detainees ORDER BY created_at DESC LIMIT 1000').all()).results || [];
        } else if (entityType === 'detentions') {
          items = (await env.DB.prepare(`
            SELECT dt.id, dt.detainee_id, dt.category, dt.book_date_gcj, dt.departure_date, dt.cell,
                   dt.days_prior_facility,
                   f_from.name AS came_from,
                   f_to.name AS sent_to,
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

        await recordAuditLog(env.DB, authUser, 'DATA_EXPORTED', null, { format, entityType, rowCount: items.length, filterCriteria }, request);

        return new Response(JSON.stringify({ format, entityType, rowCount: items.length, data: items }), { status: 200, headers: corsHeaders });
      }

      // 11. Batch Ingest & Relational Normalization (Analyst+)
      if (path === '/api/records/batch' && method === 'POST') {
        if (authUser.role !== 'admin' && authUser.role !== 'analyst') {
          return new Response(JSON.stringify({ error: 'Forbidden: Ingestion requires analyst or admin permissions' }), { status: 403, headers: corsHeaders });
        }

        const contentLength = Number.parseInt(request.headers.get('Content-Length') || '0', 10);
        if (Number.isFinite(contentLength) && contentLength > MAX_INGESTION_BODY_BYTES) {
          return new Response(JSON.stringify({ error: 'Payload too large (max 100 MB per request)' }), { status: 413, headers: corsHeaders });
        }

        const body: any = await request.json();
        const { category, rows } = body || {};

        if (!category || !rows || !Array.isArray(rows)) {
          return new Response(JSON.stringify({ error: 'Category and rows array required' }), { status: 400, headers: corsHeaders });
        }
        if (rows.length > MAX_INGESTION_ROWS) {
          return new Response(JSON.stringify({ error: `Too many rows: maximum ${MAX_INGESTION_ROWS} rows per batch request` }), { status: 413, headers: corsHeaders });
        }

        const normalizedRows = rows.map((row: any) => normalizeSpreadsheetRow(row));

        // Resolve lookup tables (facilities, agencies, habeas) before building relational inserts
        const facilityNames: (string | null | undefined)[] = [];
        const agencyNames: (string | null | undefined)[] = [];
        for (const norm of normalizedRows) {
          facilityNames.push(norm.detention.came_from, norm.detention.sent_to);
          agencyNames.push(norm.detention.delivering_agency);
        }

        const [facilityMap, agencyMap] = await Promise.all([
          resolveLookupIds(env.DB, 'facilities', facilityNames),
          resolveLookupIds(env.DB, 'agencies', agencyNames)
        ]);
        const habeasIds = await insertHabeasRecords(
          env.DB,
          normalizedRows.map((norm) => norm.habeas?.notes)
        );

        const statements: D1PreparedStatement[] = [];

        for (let idx = 0; idx < normalizedRows.length; idx++) {
          const dynamicId = `rec_${Date.now()}_${idx}_${Math.random().toString(36).substring(2, 5)}`;
          const normalized = normalizedRows[idx];

          // 1. Raw Staging Insert
          statements.push(
            env.DB.prepare(
              'INSERT INTO dynamic_records (id, category, data_json, created_at, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)'
            ).bind(dynamicId, category, normalized.rawJson)
          );

          // 2. Entity Resolution & Relational Normalization
          const d = normalized.detainee;
          const dt = normalized.detention;
          const detaineeId = `det_${d.jacket_number || d.ice_case_number || (d.name ? d.name.replace(/\s+/g, '_') : 'unk')}_${Math.random().toString(36).substring(2, 7)}`;
          const detentionId = `dtn_${Date.now()}_${idx}_${Math.random().toString(36).substring(2, 6)}`;

          // Insert detainee
          statements.push(
            env.DB.prepare(`
              INSERT INTO detainees (id, jacket_number, name, age, race, sex, country, ice_case_number, is_uncharged, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
              ON CONFLICT(id) DO UPDATE SET
                age = COALESCE(excluded.age, detainees.age),
                updated_at = CURRENT_TIMESTAMP;
            `).bind(
              detaineeId,
              d.jacket_number || null,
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
              INSERT INTO detentions (id, detainee_id, category, book_date_gcj, departure_date, cell, days_prior_facility, came_from, sent_to, delivering_agency, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP);
            `).bind(
              detentionId,
              detaineeId,
              category,
              dt.book_date_gcj || null,
              dt.departure_date || null,
              dt.cell || null,
              parseOptionalInt(dt.days_prior_facility),
              lookupId(facilityMap, dt.came_from),
              lookupId(facilityMap, dt.sent_to),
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

          // Insert correspondence if present
          if (normalized.correspondence.penpal || normalized.correspondence.loc_note) {
            statements.push(
              env.DB.prepare(
                'INSERT INTO correspondence (detainee_id, penpal, loc_note) VALUES (?, ?, ?)'
              ).bind(
                detaineeId,
                normalized.correspondence.penpal || null,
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

        await recordAuditLog(env.DB, authUser, 'BATCH_INGESTION', null, { category, rowCount: rows.length }, request);

        return new Response(JSON.stringify({ success: true, count: rows.length }), { status: 200, headers: corsHeaders });
      }

      // 12. Records: Clear Database (Admin only)
      if (path === '/api/records' && method === 'DELETE') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Admin role required to reset database' }), { status: 403, headers: corsHeaders });
        }
        const scope = url.searchParams.get('scope') || 'all';

        if (scope === 'staging') {
          // Purge all raw staging records and safely orphan all detentions without removing them from normalized tables
          await env.DB.batch([
            env.DB.prepare('DELETE FROM dynamic_records;'),
            env.DB.prepare('UPDATE detentions SET category = NULL WHERE category IS NOT NULL;')
          ]);
          await recordAuditLog(env.DB, authUser, 'DATABASE_STAGING_PURGED', null, { scope: 'staging', orphanedRelational: true }, request);
          return new Response(JSON.stringify({ success: true, scope: 'staging', orphanedRelational: true }), { status: 200, headers: corsHeaders });
        } else if (scope === 'relational') {
          await env.DB.batch([
            env.DB.prepare('DELETE FROM correspondence;'),
            env.DB.prepare('DELETE FROM legal_proceedings;'),
            env.DB.prepare('DELETE FROM habeas;'),
            env.DB.prepare('DELETE FROM charges;'),
            env.DB.prepare('DELETE FROM detentions;'),
            env.DB.prepare('DELETE FROM detainees;'),
            env.DB.prepare('DELETE FROM facilities;'),
            env.DB.prepare('DELETE FROM agencies;'),
            env.DB.prepare('DELETE FROM aggregate_rollups;')
          ]);
          await recordAuditLog(env.DB, authUser, 'DATABASE_RELATIONAL_CLEARED', null, { scope: 'relational' }, request);
          return new Response(JSON.stringify({ success: true, scope: 'relational' }), { status: 200, headers: corsHeaders });
        } else {
          // Full Reset (scope === 'all')
          await env.DB.batch([
            env.DB.prepare('DELETE FROM dynamic_records;'),
            env.DB.prepare('DELETE FROM correspondence;'),
            env.DB.prepare('DELETE FROM legal_proceedings;'),
            env.DB.prepare('DELETE FROM habeas;'),
            env.DB.prepare('DELETE FROM charges;'),
            env.DB.prepare('DELETE FROM detentions;'),
            env.DB.prepare('DELETE FROM detainees;'),
            env.DB.prepare('DELETE FROM facilities;'),
            env.DB.prepare('DELETE FROM agencies;'),
            env.DB.prepare('DELETE FROM aggregate_rollups;')
          ]);
          await recordAuditLog(env.DB, authUser, 'DATABASE_CLEARED', null, { scope: 'all' }, request);
          return new Response(JSON.stringify({ success: true, scope: 'all' }), { status: 200, headers: corsHeaders });
        }
      }

      // 13. Records: Delete By Category (Admin only)
      if (path.startsWith('/api/records/category/') && method === 'DELETE') {
        if (authUser.role !== 'admin') {
          return new Response(JSON.stringify({ error: 'Forbidden: Admin role required to delete category records' }), { status: 403, headers: corsHeaders });
        }
        const category = decodeURIComponent(path.split('/api/records/category/')[1] || '');
        if (!category) {
          return new Response(JSON.stringify({ error: 'Category required' }), { status: 400, headers: corsHeaders });
        }
        const scope = url.searchParams.get('scope') || 'all';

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
            // 4. Delete correspondence for detainees who no longer have detentions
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
              DELETE FROM agencies
              WHERE id NOT IN (SELECT DISTINCT delivering_agency FROM detentions WHERE delivering_agency IS NOT NULL)
            `)
          ]);
          await recordAuditLog(env.DB, authUser, 'CATEGORY_DELETED', null, { category, scope: 'all' }, request);
          return new Response(JSON.stringify({ success: true, category, scope: 'all' }), { status: 200, headers: corsHeaders });
        }
      }

      // 14. Maintenance: Run 1-Year Retention Purge & Rollup (Admin only)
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
      console.error('API Error:', err);
      return new Response(JSON.stringify({ error: 'An unexpected internal error occurred.' }), { status: 500, headers: corsHeaders });
    }
  }
};
