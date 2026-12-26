import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aildata-entity-test-'));

function compileWorker() {
  const tsconfigPath = path.join(TMP_DIR, 'tsconfig.worker.json');
  const outDir = path.join(TMP_DIR, 'out');
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(TMP_DIR, 'node_modules'));
  fs.writeFileSync(
    tsconfigPath,
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'CommonJS',
        moduleResolution: 'node',
        ignoreDeprecations: '6.0',
        esModuleInterop: true,
        strict: false,
        skipLibCheck: true,
        types: ['@cloudflare/workers-types'],
        rootDir: path.join(ROOT, 'worker'),
        outDir,
      },
      include: [path.join(ROOT, 'worker/**/*.ts')],
    })
  );
  execFileSync(path.join(ROOT, 'node_modules/.bin/tsc'), ['-p', tsconfigPath], {
    stdio: 'inherit',
  });
  fs.writeFileSync(path.join(outDir, 'package.json'), JSON.stringify({ type: 'commonjs' }));
  return path.join(outDir, 'index.js');
}

function createD1Adapter(db) {
  function makePrepared(sql, params = []) {
    return {
      bind(...args) {
        return makePrepared(sql, args.map(v => (v === undefined ? null : v)));
      },
      async first(colName) {
        const row = db.prepare(sql).get(...params);
        if (!row) return null;
        return colName ? row[colName] : row;
      },
      async all() {
        const results = db.prepare(sql).all(...params);
        return { results, success: true, meta: {} };
      },
      async raw(options = {}) {
        const rows = db.prepare(sql).all(...params);
        const values = rows.map(r => Object.values(r));
        if (options?.columnNames && rows.length > 0) {
          return [Object.keys(rows[0]), ...values];
        }
        return values;
      },
      async run() {
        const info = db.prepare(sql).run(...params);
        return {
          success: true,
          meta: {
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
        };
      },
    };
  }
  return {
    prepare(sql) {
      return makePrepared(sql);
    },
    async batch(statements) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const s of statements) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(sql) {
      db.exec(sql);
      return { count: 1, duration: 0 };
    },
  };
}

function seedSession(db, { id, email, name, role }) {
  const now = Date.now();
  const token = `tok_${crypto.randomBytes(24).toString('hex')}`;
  db.prepare(
    `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, twoFactorEnabled, role, status)
     VALUES (?, ?, ?, 1, ?, ?, 1, ?, 'active')`
  ).run(id, name, email, now, now, role);
  db.prepare(
    `INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId, stepUpVerifiedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(`sess_${id}`, now + 3600_000, token, now, now, id, now);
  return token;
}

function signCookieToken(token, secret) {
  const sig = crypto.createHmac('sha256', secret).update(token).digest('base64');
  return encodeURIComponent(`${token}.${sig}`);
}

async function main() {
  const workerPath = compileWorker();
  const workerMod = await import(pathToFileURL(workerPath).href);
  const worker = workerMod.default?.default || workerMod.default;

  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(fs.readFileSync(path.join(ROOT, 'src/database/d1_schema.sql'), 'utf8'));

  const secret = 'test-better-auth-secret-with-more-than-32-chars!!';
  const env = {
    DB: createD1Adapter(db),
    BETTER_AUTH_SECRET: secret,
    BETTER_AUTH_URL: 'http://localhost:8787',
    ALLOW_LOCALHOST_CORS: 'true',
  };
  const ctx = { waitUntil() {}, passThroughOnException() {} };

  const adminToken = seedSession(db, { id: 'usr_admin', email: 'admin@test.org', name: 'Admin', role: 'admin' });
  const analystToken = seedSession(db, { id: 'usr_analyst', email: 'analyst@test.org', name: 'Analyst', role: 'analyst' });
  const coordToken = seedSession(db, { id: 'usr_coord', email: 'coord@test.org', name: 'Coord', role: 'penpal_coordinator' });
  const viewerToken = seedSession(db, { id: 'usr_viewer', email: 'viewer@test.org', name: 'Viewer', role: 'viewer' });
  const penpalToken = seedSession(db, { id: 'usr_penpal', email: 'penpal@test.org', name: 'Penpal', role: 'penpal' });

  async function api(token, urlPath) {
    const cookieVal = signCookieToken(token, secret);
    const req = new Request(`http://localhost:8787${urlPath}`, {
      method: 'GET',
      headers: {
        Origin: 'http://localhost:8081',
        Cookie: `better-auth.session_token=${cookieVal}`,
      },
    });
    const res = await worker.fetch(req, env, ctx);
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  // Seed sample relational rows with intentional repeats across tables
  db.prepare(`INSERT INTO facilities (id, name) VALUES (1, 'Alpha Fac'), (2, 'Beta Fac'), (3, 'Unused Fac')`).run();
  db.prepare(`INSERT INTO agencies (id, name) VALUES (1, 'ICE ERO'), (2, 'USBP')`).run();
  db.prepare(`INSERT INTO habeas (id, notes) VALUES (1, 'Pending motion'), (2, 'Pending motion'), (3, 'Unique note')`).run();
  db.prepare(
    `INSERT INTO detainees (id, name, country, ice_case_number)
     VALUES
       ('d1', 'Juan Perez', 'Mexico', 'A111111111'),
       ('d2', 'Juan Perez', 'Mexico', 'A222222222'),
       ('d3', 'Maria Lopez', 'Guatemala', 'A333333333')`
  ).run();
  db.prepare(
    `INSERT INTO detentions (id, detainee_id, category, jacket_number, book_date_gcj, departure_date, cell, came_from, sent_to, delivering_agency)
     VALUES
       ('dt1', 'd1', 'import_a', 'J100', '2026-08-01', '2026-09-01', 'A-1', 1, 2, 1),
       ('dt2', 'd1', 'import_b', 'J100', '2026-10-01', NULL, 'A-1', 1, NULL, 1),
       ('dt3', 'd3', 'import_a', 'J200', '2026-10-05', NULL, 'B-2', 2, NULL, 2)`
  ).run();
  db.prepare(
    `INSERT INTO charges (detention_id, charge_description)
     VALUES ('dt1', 'Illegal Entry'), ('dt2', 'Illegal Entry'), ('dt2', 'Reentry'), ('dt3', 'Overstay')`
  ).run();
  db.prepare(
    `INSERT INTO legal_proceedings (detention_id, habeus_id, judge_ordered, decision_date)
     VALUES ('dt1', 1, 'Removal', '2026-08-20'), ('dt2', 2, 'Removal', '2026-10-20'), ('dt3', 3, 'Bond', '2026-10-25')`
  ).run();
  db.prepare(
    `INSERT INTO correspondence (detainee_id, penpal, penpal_user_id, loc_note, is_active)
     VALUES ('d1', 'Penpal', 'usr_penpal', 'Note A', 1), ('d3', 'Penpal', 'usr_penpal', 'Note B', 0)`
  ).run();
  db.prepare(
    `INSERT INTO correspondence_notes (detainee_id, author_user_id, author_email, author_name, note)
     VALUES ('d1', 'usr_penpal', 'penpal@test.org', 'Penpal', 'Letter 1'), ('d1', 'usr_penpal', 'penpal@test.org', 'Penpal', 'Letter 2')`
  ).run();

  console.log('1. Verifying strict Admin-only RBAC enforcement...');
  for (const tok of [analystToken, coordToken, viewerToken, penpalToken]) {
    const res = await api(tok, '/api/admin/entities/detainees');
    assert.equal(res.status, 403, `Expected 403 for non-admin, got ${res.status}`);
  }

  console.log('2. Verifying table allowlist blocks auth/sensitive tables & injection attempts...');
  for (const bad of ['user', 'session', 'account', 'twoFactor', 'passkey', 'audit_logs', 'detainees;DROP TABLE detainees']) {
    const res = await api(adminToken, `/api/admin/entities/${encodeURIComponent(bad)}`);
    assert.equal(res.status, 400, `Expected 400 for disallowed table "${bad}", got ${res.status}`);
  }

  console.log('3. Testing grouped counts, repeatsOnly (>1), search, and rows mode across all 9 tables...');
  const tables = [
    'detainees',
    'detentions',
    'charges',
    'legal_proceedings',
    'correspondence',
    'correspondence_notes',
    'facilities',
    'agencies',
    'habeas',
  ];
  for (const t of tables) {
    const grouped = await api(adminToken, `/api/admin/entities/${t}?mode=grouped&limit=10&offset=0`);
    assert.equal(grouped.status, 200, `Grouped failed for ${t}: ${JSON.stringify(grouped.json)}`);
    assert.ok(grouped.json.rows.length > 0, `Expected rows for grouped ${t}`);

    const repeats = await api(adminToken, `/api/admin/entities/${t}?mode=grouped&repeatsOnly=true&limit=10&offset=0`);
    assert.equal(repeats.status, 200, `Repeats failed for ${t}: ${JSON.stringify(repeats.json)}`);
    for (const r of repeats.json.rows) {
      assert.ok(Number(r.count) > 1, `Expected count > 1 in repeatsOnly for ${t}, got ${r.count}`);
    }

    const rawRows = await api(adminToken, `/api/admin/entities/${t}?mode=rows&limit=2&offset=0`);
    assert.equal(rawRows.status, 200, `Rows mode failed for ${t}: ${JSON.stringify(rawRows.json)}`);
    assert.ok(rawRows.json.rows.length <= 2, `Pagination limit not respected for ${t}`);
  }

  console.log('4. Verifying specific repeat counts & pagination bounds...');
  const detRepeats = await api(adminToken, '/api/admin/entities/detainees?groupBy=name&repeatsOnly=true');
  assert.equal(detRepeats.json.total, 1);
  assert.equal(detRepeats.json.rows[0].label, 'Juan Perez');
  assert.equal(Number(detRepeats.json.rows[0].count), 2);

  const stayRepeats = await api(adminToken, '/api/admin/entities/detentions?groupBy=detainee&repeatsOnly=true');
  assert.equal(stayRepeats.json.total, 1);
  assert.equal(Number(stayRepeats.json.rows[0].count), 2);

  const jacketRepeats = await api(adminToken, '/api/admin/entities/detentions?groupBy=jacket_number&repeatsOnly=true');
  assert.equal(jacketRepeats.status, 200);
  assert.equal(jacketRepeats.json.total, 1);
  assert.equal(jacketRepeats.json.rows[0].label, 'J100');
  assert.equal(Number(jacketRepeats.json.rows[0].count), 2);

  const facUsage = await api(adminToken, '/api/admin/entities/facilities?mode=grouped&sortBy=count&sortOrder=desc');
  assert.equal(facUsage.json.rows[0].label, 'Alpha Fac');
  assert.equal(Number(facUsage.json.rows[0].count), 2);
  assert.equal(facUsage.json.repeatGroupsCount, 2); // Alpha Fac (2) and Beta Fac (2)

  // Verify limit clamping (max 100 even if caller asks for 99999 or -1)
  const clampedHigh = await api(adminToken, '/api/admin/entities/detainees?limit=99999');
  assert.equal(clampedHigh.json.limit, 100);
  const clampedLow = await api(adminToken, '/api/admin/entities/detainees?limit=-1');
  assert.equal(clampedLow.json.limit, 1);

  // Verify /api/stats includes correspondence_notes count
  const stats = await api(adminToken, '/api/stats');
  assert.equal(stats.status, 200);
  assert.equal(stats.json.counts.correspondence_notes, 2);

  console.log('✅ ALL ADMIN ENTITY INSPECTOR TESTS PASSED!');
}

try {
  await main();
} finally {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
