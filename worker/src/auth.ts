import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { twoFactor } from 'better-auth/plugins';
import { passkey } from '@better-auth/passkey';
import { drizzle } from 'drizzle-orm/d1';
import * as authSchema from './authSchema';
import { recordAuditLog } from './auditLogger';

export interface AuthEnv {
  DB: D1Database;
  BETTER_AUTH_SECRET?: string;
  JWT_SECRET?: string; // Backward-compatible secret fallback during cutover
  BETTER_AUTH_URL?: string;
  ALLOW_LOCALHOST_CORS?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

const MIN_AUTH_SECRET_LENGTH = 32;
const PBKDF2_PREFIX = 'pbkdf2_v1:';
const PBKDF2_ITERATIONS = 100000;

export function getValidatedAuthSecret(env: AuthEnv): string | null {
  const candidate = env.BETTER_AUTH_SECRET || env.JWT_SECRET;
  if (typeof candidate === 'string' && candidate.length >= MIN_AUTH_SECRET_LENGTH) {
    return candidate;
  }
  return null;
}

export function isGoogleOAuthConfigured(env: AuthEnv): boolean {
  return Boolean(
    typeof env.GOOGLE_CLIENT_ID === 'string' &&
      env.GOOGLE_CLIENT_ID.trim().length > 0 &&
      typeof env.GOOGLE_CLIENT_SECRET === 'string' &&
      env.GOOGLE_CLIENT_SECRET.trim().length > 0
  );
}

export function generateSaltHex(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Hex(value: string): Promise<string> {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  if (aBytes.length !== bBytes.length) {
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

async function derivePbkdf2Hex(password: string, salt: string): Promise<string> {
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
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256'
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
  const exported = await crypto.subtle.exportKey('raw', derivedKey);
  return Array.from(new Uint8Array(exported))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// Workers-safe Web Crypto PBKDF2 password hashing (compatible with migrated legacy users)
export async function hashPasswordPbkdf2(password: string): Promise<string> {
  const salt = generateSaltHex();
  const hex = await derivePbkdf2Hex(password, salt);
  return `${PBKDF2_PREFIX}${salt}:${hex}`;
}

export async function verifyPasswordPbkdf2(storedHash: string, password: string): Promise<boolean> {
  if (!storedHash || typeof storedHash !== 'string' || typeof password !== 'string') {
    return false;
  }
  if (!storedHash.startsWith(PBKDF2_PREFIX)) {
    return false;
  }
  const rest = storedHash.slice(PBKDF2_PREFIX.length);
  const sepIdx = rest.indexOf(':');
  if (sepIdx <= 0) return false;
  const salt = rest.slice(0, sepIdx);
  const expectedHex = rest.slice(sepIdx + 1);
  const derived = await derivePbkdf2Hex(password, salt);
  return timingSafeEqualHex(derived, expectedHex);
}

function resolveBaseUrl(env: AuthEnv, request?: Request): string {
  if (env.BETTER_AUTH_URL && env.BETTER_AUTH_URL.trim()) {
    return env.BETTER_AUTH_URL.trim().replace(/\/+$/, '');
  }
  if (request) {
    try {
      const u = new URL(request.url);
      return `${u.protocol}//${u.host}`;
    } catch {
      // Fallback below
    }
  }
  return 'https://aildata-web.pages.dev';
}

function getTrustedOrigins(env: AuthEnv, baseUrl: string): string[] {
  const origins = new Set<string>([
    'https://aildata-web.pages.dev',
    baseUrl
  ]);
  if (env.ALLOW_LOCALHOST_CORS === 'true') {
    origins.add('http://localhost:8081');
    origins.add('http://localhost:19006');
    origins.add('http://localhost:3000');
    origins.add('http://localhost:8787');
    origins.add('http://127.0.0.1:8081');
    origins.add('http://127.0.0.1:8787');
  }
  return Array.from(origins);
}

function getPasskeyOrigins(env: AuthEnv, parsedBase: URL): string | string[] {
  const baseOrigin = parsedBase.origin;
  if (
    env.ALLOW_LOCALHOST_CORS === 'true' &&
    parsedBase.protocol === 'http:' &&
    parsedBase.hostname === 'localhost'
  ) {
    return Array.from(
      new Set([
        baseOrigin,
        'http://localhost:8081',
        'http://localhost:19006',
        'http://localhost:3000',
        'http://localhost:8787'
      ])
    );
  }
  return baseOrigin;
}

export function createAuth(env: AuthEnv, request?: Request) {
  const secret = getValidatedAuthSecret(env);
  if (!secret) {
    throw new Error('AUTH_SECRET_MISCONFIGURED');
  }

  const baseURL = resolveBaseUrl(env, request);
  const parsedBase = new URL(baseURL);
  const isHttps = parsedBase.protocol === 'https:';
  const rpID = parsedBase.hostname;
  const googleEnabled = isGoogleOAuthConfigured(env);

  const db = drizzle(env.DB, { schema: authSchema });

  return betterAuth({
    appName: 'Aildata',
    baseURL,
    basePath: '/api/auth',
    secret,
    disabledPaths: ['/update-user', '/delete-user'],
    database: drizzleAdapter(db, {
      provider: 'sqlite',
      schema: authSchema
    }),
    trustedOrigins: getTrustedOrigins(env, baseURL),
    user: {
      additionalFields: {
        role: {
          type: 'string',
          required: false,
          defaultValue: 'viewer',
          input: false
        },
        status: {
          type: 'string',
          required: false,
          defaultValue: 'active',
          input: false
        },
        lastLogin: {
          type: 'date',
          required: false,
          input: false
        },
        inviteToken: {
          type: 'string',
          required: false,
          input: false
        },
        inviteExpiresAt: {
          type: 'date',
          required: false,
          input: false
        }
      }
    },
    emailAndPassword: {
      enabled: true,
      // Public self-registration is permanently disabled; admins invite/provision users and root admin is bootstrapped via scripts/bootstrap_admin.mjs
      disableSignUp: true,
      minPasswordLength: 8,
      password: {
        hash: (password) => hashPasswordPbkdf2(password),
        verify: ({ hash, password }) => verifyPasswordPbkdf2(hash, password)
      }
    },
    socialProviders: googleEnabled
      ? {
          google: {
            clientId: env.GOOGLE_CLIENT_ID!.trim(),
            clientSecret: env.GOOGLE_CLIENT_SECRET!.trim(),
            // Never auto-create accounts for unknown Google emails; users must be pre-added by an Admin
            disableImplicitSignUp: true
          }
        }
      : undefined,
    account: {
      accountLinking: {
        enabled: true,
        // Allow pre-added users (created by Admin in D1) to link their Google account on first Google sign-in
        trustedProviders: ['google'],
        allowDifferentEmails: false
      }
    },
    session: {
      expiresIn: 60 * 60 * 24, // 24 hours
      updateAge: 60 * 60, // Sliding refresh every 1 hour of activity
      cookieCache: {
        enabled: false // Always verify live session & user status/role in D1 for instant revocation
      }
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 60,
      customRules: {
        '/sign-in/email': { window: 900, max: 10 },
        '/two-factor/verify-totp': { window: 900, max: 10 },
        '/two-factor/verify-backup-code': { window: 900, max: 5 },
        '/passkey/verify-authentication': { window: 900, max: 15 }
      }
    },
    advanced: {
      useSecureCookies: isHttps,
      defaultCookieAttributes: {
        httpOnly: true,
        secure: isHttps,
        sameSite: 'lax',
        path: '/'
      },
      ipAddress: {
        ipAddressHeaders: ['cf-connecting-ip']
      }
    },
    plugins: [
      twoFactor({
        issuer: 'Aildata'
      }),
      passkey({
        rpID,
        rpName: 'Aildata',
        origin: getPasskeyOrigins(env, parsedBase)
      })
    ],
    databaseHooks: {
      user: {
        create: {
          before: async () => {
            // Hard safety net: never allow Better Auth public HTTP handlers to create users (even on an empty DB).
            // Initial admin is bootstrapped out-of-band via scripts/bootstrap_admin.mjs; team users are invited by an Admin.
            throw new APIError('FORBIDDEN', {
              message: 'Access denied: ask an administrator to add your email before signing in.'
            });
          }
        }
      },
      session: {
        create: {
          before: async (sess) => {
            const dbUser = await env.DB.prepare(
              'SELECT id, email, status FROM user WHERE id = ?'
            )
              .bind(sess.userId)
              .first<{ id: string; email: string; status: string | null }>();

            if (!dbUser || (dbUser.status || 'active') !== 'active') {
              if (dbUser) {
                await recordAuditLog(
                  env.DB,
                  { id: dbUser.id, email: dbUser.email },
                  'LOGIN_FAILED',
                  dbUser.id,
                  { reason: 'account_suspended' },
                  request
                );
              }
              throw new APIError('FORBIDDEN', {
                message: 'Account has been deactivated. Please contact an administrator.'
              });
            }
            return { data: sess };
          },
          after: async (sess) => {
            const dbUser = await env.DB.prepare(
              'SELECT id, email, inviteToken FROM user WHERE id = ?'
            )
              .bind(sess.userId)
              .first<{ id: string; email: string; inviteToken: string | null }>();
            if (dbUser) {
              // Update lastLogin and clear any pending invite token once user completes sign-in (e.g. Google OAuth)
              await env.DB.prepare(
                'UPDATE user SET lastLogin = ?, inviteToken = NULL, inviteExpiresAt = NULL, emailVerified = 1, updatedAt = ? WHERE id = ?'
              )
                .bind(Date.now(), Date.now(), dbUser.id)
                .run();
              await recordAuditLog(
                env.DB,
                { id: dbUser.id, email: dbUser.email },
                'LOGIN_SUCCESS',
                dbUser.id,
                null,
                request
              );
            }
          }
        }
      }
    }
  });
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: string;
  twoFactorEnabled: boolean;
  passkeyCount: number;
  mfaEnrolled: boolean;
  mfaRequired: boolean;
  sessionId: string;
  sessionCreatedAt: number;
  stepUpVerifiedAt: number | null;
}

export const STEP_UP_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

export function isSessionFreshForStepUp(user: AuthenticatedUser, nowMs = Date.now()): boolean {
  const latestProofMs = Math.max(user.sessionCreatedAt || 0, user.stepUpVerifiedAt || 0);
  return latestProofMs > 0 && nowMs - latestProofMs <= STEP_UP_WINDOW_MS;
}

export class SessionServiceUnavailableError extends Error {
  constructor(message = 'Session verification temporarily unavailable; please retry.') {
    super(message);
    this.name = 'SessionServiceUnavailableError';
  }
}

export async function getAuthenticatedSessionUser(
  request: Request,
  env: AuthEnv
): Promise<AuthenticatedUser | null> {
  const cookieHeader = request.headers.get('cookie') || '';
  if (!/session_token=/i.test(cookieHeader)) {
    return null;
  }

  try {
    const auth = createAuth(env, request);
    const sessionRes = await auth.api.getSession({ headers: request.headers });
    if (!sessionRes?.user?.id || !sessionRes?.session?.id) {
      return null;
    }

    // Live D1 lookup ensures suspended/deleted users, role changes, MFA enrollment, and step-up freshness take effect immediately
    const [dbUser, dbSess] = await Promise.all([
      env.DB.prepare(`
        SELECT u.id, u.email, u.name, u.role, u.status, u.twoFactorEnabled,
               (SELECT COUNT(*) FROM passkey p WHERE p.userId = u.id) as passkeyCount
        FROM user u
        WHERE u.id = ?
      `)
        .bind(sessionRes.user.id)
        .first<{
          id: string;
          email: string;
          name: string;
          role: string;
          status: string | null;
          twoFactorEnabled: number | null;
          passkeyCount: number | null;
        }>(),
      env.DB.prepare('SELECT id, createdAt, stepUpVerifiedAt FROM session WHERE id = ?')
        .bind(sessionRes.session.id)
        .first<{
          id: string;
          createdAt: number | string | null;
          stepUpVerifiedAt: number | string | null;
        }>()
    ]);

    if (!dbUser || (dbUser.status || 'active') !== 'active') {
      return null;
    }

    const twoFactorEnabled = Boolean(dbUser.twoFactorEnabled);
    const passkeyCount = Number(dbUser.passkeyCount || 0);
    const mfaEnrolled = twoFactorEnabled || passkeyCount > 0;
    const rawCreated = dbSess?.createdAt ?? sessionRes.session.createdAt;
    const sessionCreatedAt =
      rawCreated instanceof Date
        ? rawCreated.getTime()
        : typeof rawCreated === 'number'
          ? rawCreated
          : Number(new Date(rawCreated || 0).getTime()) || 0;
    const rawStepUp = dbSess?.stepUpVerifiedAt;
    const stepUpVerifiedAt =
      rawStepUp !== null && rawStepUp !== undefined && Number.isFinite(Number(rawStepUp))
        ? Number(rawStepUp)
        : null;

    return {
      id: dbUser.id,
      email: dbUser.email,
      name: dbUser.name || dbUser.email,
      role: dbUser.role || 'viewer',
      twoFactorEnabled,
      passkeyCount,
      mfaEnrolled,
      mfaRequired: true,
      sessionId: sessionRes.session.id,
      sessionCreatedAt,
      stepUpVerifiedAt
    };
  } catch (err: any) {
    // Only treat genuine 401/403 API errors as unauthenticated; surface transient D1/network errors
    // as 503 so temporary database load never silently boots active users out of their session.
    if (err instanceof APIError && (err.statusCode === 401 || err.statusCode === 403)) {
      return null;
    }
    console.error('[AUTH] Session lookup error (returning 503 instead of 401):', err);
    throw new SessionServiceUnavailableError();
  }
}

export async function revokeAllUserSessions(db: D1Database, userId: string): Promise<void> {
  await db.prepare('DELETE FROM session WHERE userId = ?').bind(userId).run();
}
