#!/usr/bin/env node
/**
 * Out-of-Band Root Administrator Bootstrap Script (Cloudflare D1)
 *
 * Security-approved replacement for public first-use HTTP registration.
 * Creates an `admin` user directly in D1 via authenticated `wrangler` CLI access.
 *
 * Usage:
 *   node scripts/bootstrap_admin.mjs <email> [--local | --remote] [--with-password] [--url <origin>] [--db <name>]
 *
 * Default mode (recommended):
 *   Creates a 24-hour one-time activation link (`/#invite=...`) so no password ever enters a terminal.
 *
 * --with-password mode:
 *   Prompts interactively with masked TTY input (never pass passwords as CLI args), hashes using
 *   PBKDF2-SHA256 (100,000 iterations, matching worker/src/auth.ts), and inserts directly into D1.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const PBKDF2_PREFIX = 'pbkdf2_v1:';
const PBKDF2_ITERATIONS = 100000;
const BOOTSTRAP_INVITE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function printUsage() {
  console.log(`
Aildata Out-of-Band Admin Bootstrap (Cloudflare D1)

Usage:
  node scripts/bootstrap_admin.mjs <email> [options]

Options:
  --local           Target local Wrangler D1 database (default)
  --remote          Target production Cloudflare D1 database
  --with-password   Prompt interactively for a password (masked TTY) instead of generating an invite link
  --url <origin>    Frontend base URL for the activation link (default: https://aildata-web.pages.dev)
  --db <name>       D1 database name (default: aildata-db)
  --dry-run         Validate inputs and preview action without executing SQL
  -h, --help        Show this help message
`);
}

function sqlQuote(str) {
  return `'${String(str).replace(/'/g, "''")}'`;
}

async function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

async function hashPasswordPbkdf2(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const subtle = crypto.webcrypto.subtle;
  const enc = new TextEncoder();
  const keyMaterial = await subtle.importKey('raw', enc.encode(password), { name: 'PBKDF2' }, false, ['deriveBits', 'deriveKey']);
  const derivedKey = await subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
  const exported = await subtle.exportKey('raw', derivedKey);
  const hex = Array.from(new Uint8Array(exported))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${PBKDF2_PREFIX}${salt}:${hex}`;
}

async function promptHidden(promptText) {
  if (!process.stdin.isTTY) {
    throw new Error('--with-password requires an interactive TTY terminal so passwords are never echoed or logged.');
  }
  return new Promise((resolve, reject) => {
    process.stdout.write(promptText);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
    };
    const onData = (ch) => {
      if (ch === '\u0003') {
        cleanup();
        process.stdout.write('\n');
        reject(new Error('Aborted by user'));
        return;
      }
      if (ch === '\r' || ch === '\n') {
        cleanup();
        process.stdout.write('\n');
        resolve(value);
        return;
      }
      if (ch === '\u007f' || ch === '\b') {
        if (value.length > 0) value = value.slice(0, -1);
        return;
      }
      value += ch;
    };
    stdin.on('data', onData);
  });
}

function parseArgs(argv) {
  const opts = {
    email: '',
    target: 'local',
    withPassword: false,
    url: '',
    db: 'aildata-db',
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--local') {
      opts.target = 'local';
    } else if (arg === '--remote') {
      opts.target = 'remote';
    } else if (arg === '--with-password') {
      opts.withPassword = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--url' && argv[i + 1]) {
      opts.url = argv[++i].replace(/\/+$/, '');
    } else if (arg === '--db' && argv[i + 1]) {
      opts.db = argv[++i];
    } else if (arg.startsWith('--password')) {
      throw new Error('Refusing --password CLI flag: passwords must never be passed in command-line arguments. Use --with-password for a hidden prompt or omit it to generate a 24-hour invite link.');
    } else if (!arg.startsWith('-') && !opts.email) {
      opts.email = arg.toLowerCase().trim();
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!opts.url) {
    opts.url = opts.target === 'remote' ? 'https://aildata-web.pages.dev' : 'http://localhost:8081';
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.email) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }

  // Strict email validation
  if (!/^[^\s@'"]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(opts.email) || opts.email.length > 254) {
    console.error('Error: Invalid email address.');
    process.exit(1);
  }
  if (!/^[a-z0-9_-]+$/i.test(opts.db)) {
    console.error('Error: Invalid D1 database name.');
    process.exit(1);
  }

  const userId = `usr_${crypto.randomUUID()}`;
  const nowMs = Date.now();
  let sqlStatements = [];
  let inviteToken = null;
  let expiresAtIso = null;

  if (opts.withPassword) {
    const pw1 = await promptHidden('Enter root admin password (min 8 chars): ');
    if (pw1.length < 8) {
      throw new Error('Password must be at least 8 characters long.');
    }
    const pw2 = await promptHidden('Confirm root admin password: ');
    if (pw1 !== pw2) {
      throw new Error('Passwords do not match.');
    }
    const passwordHash = await hashPasswordPbkdf2(pw1);
    const accountId = `acc_${crypto.randomUUID()}`;
    const auditMeta = JSON.stringify({ email: opts.email, role: 'admin', mode: 'cli_password' });

    sqlStatements = [
      `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, twoFactorEnabled, role, status) VALUES (${sqlQuote(userId)}, ${sqlQuote(opts.email)}, ${sqlQuote(opts.email)}, 1, ${nowMs}, ${nowMs}, 0, 'admin', 'active');`,
      `INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (${sqlQuote(accountId)}, ${sqlQuote(userId)}, 'credential', ${sqlQuote(userId)}, ${sqlQuote(passwordHash)}, ${nowMs}, ${nowMs});`,
      `INSERT INTO audit_logs (actor_id, actor_email, action, target_id, metadata, ip_address) VALUES (${sqlQuote(userId)}, ${sqlQuote(opts.email)}, 'ADMIN_BOOTSTRAPPED', ${sqlQuote(userId)}, ${sqlQuote(auditMeta)}, 'cli-bootstrap');`,
    ];
  } else {
    inviteToken = `inv_${crypto.randomBytes(16).toString('hex')}`;
    const tokenHash = await sha256Hex(inviteToken);
    const expiresMs = nowMs + BOOTSTRAP_INVITE_TTL_MS;
    expiresAtIso = new Date(expiresMs).toISOString();
    const auditMeta = JSON.stringify({ email: opts.email, role: 'admin', mode: 'cli_invite', expiresAt: expiresAtIso });

    sqlStatements = [
      `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, twoFactorEnabled, role, status, inviteToken, inviteExpiresAt) VALUES (${sqlQuote(userId)}, ${sqlQuote(opts.email)}, ${sqlQuote(opts.email)}, 0, ${nowMs}, ${nowMs}, 0, 'admin', 'active', ${sqlQuote(tokenHash)}, ${expiresMs});`,
      `INSERT INTO audit_logs (actor_id, actor_email, action, target_id, metadata, ip_address) VALUES (${sqlQuote(userId)}, ${sqlQuote(opts.email)}, 'ADMIN_BOOTSTRAPPED', ${sqlQuote(userId)}, ${sqlQuote(auditMeta)}, 'cli-bootstrap');`,
    ];
  }

  if (opts.dryRun) {
    console.log(`[dry-run] Target: ${opts.db} (--${opts.target})`);
    console.log(`[dry-run] Would bootstrap admin user: ${opts.email} (id: ${userId}, mode: ${opts.withPassword ? 'password' : '24h invite link'})`);
    return;
  }

  const tmpFile = path.join(os.tmpdir(), `aildata-bootstrap-${crypto.randomBytes(8).toString('hex')}.sql`);
  try {
    fs.writeFileSync(tmpFile, `${sqlStatements.join('\n')}\n`, { mode: 0o600 });
    const targetFlag = opts.target === 'remote' ? '--remote' : '--local';
    console.log(`Bootstrapping root administrator "${opts.email}" into ${opts.db} (${targetFlag})...`);

    const res = spawnSync('npx', ['wrangler', 'd1', 'execute', opts.db, targetFlag, `--file=${tmpFile}`], {
      stdio: 'inherit',
    });

    if (res.status !== 0) {
      console.error('\nFailed to execute D1 bootstrap SQL (check if this email already exists or if wrangler is authenticated).');
      process.exit(res.status || 1);
    }

    console.log(`\n✅ Root administrator provisioned: ${opts.email} (role: admin)`);
    if (inviteToken) {
      console.log(`🔗 One-time activation link (expires ${expiresAtIso}):`);
      console.log(`   ${opts.url}/#invite=${inviteToken}`);
      console.log('\nOpen this link in your browser to choose a password (or sign in with Google if configured).');
    } else {
      console.log(`Sign in at: ${opts.url}`);
    }
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // Best-effort cleanup
    }
  }
}

main().catch((err) => {
  console.error(`Error: ${err.message || err}`);
  process.exit(1);
});
