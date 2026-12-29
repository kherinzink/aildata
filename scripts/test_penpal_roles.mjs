import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aildata-worker-test-'));

function compileWorker() {
  const tsconfigPath = path.join(TMP_DIR, 'tsconfig.worker.json');
  const outDir = path.join(TMP_DIR, 'out');
  // Symlink node_modules before tsc so both compilation and runtime resolve project dependencies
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
        strictNullChecks: true,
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
        const stmt = db.prepare(sql);
        const row = stmt.get(...params);
        if (!row) return null;
        return colName ? row[colName] : row;
      },
      async all() {
        const stmt = db.prepare(sql);
        const results = stmt.all(...params);
        return { results, success: true, meta: {} };
      },
      async raw(options = {}) {
        const stmt = db.prepare(sql);
        const rows = stmt.all(...params);
        const values = rows.map(r => Object.values(r));
        if (options?.columnNames && rows.length > 0) {
          return [Object.keys(rows[0]), ...values];
        }
        return values;
      },
      async run() {
        const stmt = db.prepare(sql);
        const info = stmt.run(...params);
        return {
          success: true,
          meta: {
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
        };
      },
      _sql: sql,
      _params: params,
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
        for (const s of statements) {
          out.push(await s.run());
        }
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

function seedSession(db, { id, email, name, role, mfaEnrolled = true }) {
  const now = Date.now();
  const token = `tok_${crypto.randomBytes(24).toString('hex')}`;
  db.prepare(
    `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, twoFactorEnabled, role, status)
     VALUES (?, ?, ?, 1, ?, ?, ?, ?, 'active')`
  ).run(id, name, email, now, now, mfaEnrolled ? 1 : 0, role);

  db.prepare(
    `INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId, stepUpVerifiedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(`sess_${id}`, now + 3600_000, token, now, now, id, now);

  // Better Auth uses signed cookie format `<token>.<hmac>` verified against BETTER_AUTH_SECRET,
  // or we can sign it with HMAC-SHA256 using the exact Better Auth cookie signer.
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
  const schemaSql = fs.readFileSync(path.join(ROOT, 'src/database/d1_schema.sql'), 'utf8');
  db.exec(schemaSql);

  const secret = 'test-better-auth-secret-with-more-than-32-chars!!';
  const env = {
    DB: createD1Adapter(db),
    BETTER_AUTH_SECRET: secret,
    BETTER_AUTH_URL: 'http://localhost:8787',
    ALLOW_LOCALHOST_CORS: 'true',
  };

  const ctx = { waitUntil() {}, passThroughOnException() {} };

  const adminToken = seedSession(db, {
    id: 'usr_admin',
    email: 'admin@test.org',
    name: 'Root Admin',
    role: 'admin',
  });
  const analystToken = seedSession(db, {
    id: 'usr_analyst',
    email: 'analyst@test.org',
    name: 'Alex Analyst',
    role: 'analyst',
  });
  const coordToken = seedSession(db, {
    id: 'usr_coord',
    email: 'coord@test.org',
    name: 'Sam Coordinator',
    role: 'penpal_coordinator',
  });
  const viewerToken = seedSession(db, {
    id: 'usr_viewer',
    email: 'viewer@test.org',
    name: 'Vic Viewer',
    role: 'viewer',
  });
  const penpalAToken = seedSession(db, {
    id: 'usr_penpal_a',
    email: 'jane@test.org',
    name: 'Jane Volunteer',
    role: 'penpal',
  });
  const penpalBToken = seedSession(db, {
    id: 'usr_penpal_b',
    email: 'bob@test.org',
    name: 'Bob Volunteer',
    role: 'penpal',
  });

  async function api(token, method, urlPath, body) {
    const cookieVal = signCookieToken(token, secret);
    const headers = {
      Origin: 'http://localhost:8081',
      Cookie: `better-auth.session_token=${cookieVal}`,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const req = new Request(`http://localhost:8787${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const res = await worker.fetch(req, env, ctx);
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  // Seed detainees & detentions (preserve default id=1 'This Facility' is_home=1 row)
  db.prepare(`INSERT INTO facilities (id, name) VALUES (10, 'Origin Fac'), (11, 'Transfer Fac')`).run();
  db.prepare(`INSERT INTO agencies (id, name) VALUES (1, 'ICE ERO')`).run();
  db.prepare(
    `INSERT INTO detainees (id, name, age, race, sex, country, ice_case_number)
     VALUES
       ('det_1', 'Alice Detainee', '30', 'H', 'F', 'Mexico', 'A123456789'),
       ('det_2', 'Carlos Detainee', '35', 'H', 'M', 'Guatemala', 'A987654321'),
       ('det_3', '=FORMULA(1+1)', '28', 'B', 'M', 'Haiti', 'A555555555')`
  ).run();
  db.prepare(
    `INSERT INTO detentions (id, detainee_id, category, jacket_number, book_date_gcj, departure_date, cell, came_from, sent_to, delivering_agency)
     VALUES
       ('dt_1', 'det_1', 'roster.xlsx', 'J100', '2026-10-01', NULL, 'A-12', 10, NULL, 1),
       ('dt_2', 'det_2', 'roster.xlsx', 'J200', '2026-09-01', '2026-11-15', 'B-04', 10, 11, 1),
       ('dt_3', 'det_3', 'roster.xlsx', 'J300', '2026-11-01', NULL, 'C-09', 10, NULL, 1)`
  ).run();
  // Legacy free-text penpal on det_2 & prior inactive penpal on det_1
  db.prepare(
    `INSERT INTO correspondence (detainee_id, penpal, penpal_user_id, loc_note, is_active, assigned_at, ended_at)
     VALUES
       ('det_1', 'Prior Volunteer', NULL, 'Old note', 0, '2026-10-02', '2026-10-10'),
       ('det_2', 'Jane Legacy', NULL, 'Transferred to Transfer Fac', 1, '2026-09-05', NULL)`
  ).run();

  console.log('1. Testing Admin invite & role validation for penpal and penpal_coordinator...');
  const invRes = await api(adminToken, 'POST', '/api/auth/invite', {
    email: 'newpenpal@test.org',
    name: 'New Penpal',
    role: 'penpal',
  });
  assert.equal(invRes.status, 201, `Expected 201, got ${invRes.status}: ${JSON.stringify(invRes.json)}`);
  assert.equal(invRes.json.role, 'penpal');
  assert.equal(invRes.json.name, 'New Penpal');

  const badRoleRes = await api(adminToken, 'PATCH', '/api/admin/users/usr_viewer/role', { role: 'superuser' });
  assert.equal(badRoleRes.status, 400);

  console.log('2a. Testing Penpal Groups CRUD, color palette, membership rules & audit...');
  assert.equal((await api(coordToken, 'POST', '/api/penpal-groups', { name: 'Nope', color: 'blue' })).status, 403);
  assert.equal((await api(penpalAToken, 'POST', '/api/penpal-groups', { name: 'Nope', color: 'blue' })).status, 403);
  assert.equal((await api(viewerToken, 'GET', '/api/penpal-groups')).status, 403);
  assert.equal((await api(analystToken, 'POST', '/api/penpal-groups', { name: 'Bad', color: 'chartreuse' })).status, 400);
  assert.equal((await api(analystToken, 'POST', '/api/penpal-groups', { name: '   ', color: 'blue' })).status, 400);
  const blueRes = await api(analystToken, 'POST', '/api/penpal-groups', { name: 'Blue Team', color: 'blue' });
  assert.equal(blueRes.status, 201, JSON.stringify(blueRes.json));
  const blueId = blueRes.json.group.id;
  assert.equal((await api(adminToken, 'POST', '/api/penpal-groups', { name: 'blue team', color: 'teal' })).status, 409);
  const orangeRes = await api(adminToken, 'POST', '/api/penpal-groups', { name: 'Orange Team', color: 'orange' });
  assert.equal(orangeRes.status, 201);
  const orangeId = orangeRes.json.group.id;
  assert.equal((await api(analystToken, 'PATCH', `/api/penpal-groups/${orangeId}`, { color: 'purple' })).status, 200);
  assert.equal((await api(analystToken, 'PATCH', `/api/penpal-groups/${orangeId}`, { color: 'nope' })).status, 400);
  assert.equal((await api(analystToken, 'POST', `/api/penpal-groups/${blueId}/members`, { userId: 'usr_viewer' })).status, 400);
  assert.equal((await api(analystToken, 'POST', `/api/penpal-groups/${blueId}/members`, { userId: 'usr_analyst' })).status, 400);
  assert.equal((await api(analystToken, 'POST', `/api/penpal-groups/${blueId}/members`, { userId: 'missing' })).status, 404);
  for (const uid of ['usr_coord', 'usr_penpal_a', 'usr_penpal_b']) {
    assert.equal((await api(analystToken, 'POST', `/api/penpal-groups/${blueId}/members`, { userId: uid })).status, 200);
  }
  // A penpal belongs to only one group: adding penpal B to Orange moves them out of Blue
  const moveRes = await api(analystToken, 'POST', `/api/penpal-groups/${orangeId}/members`, { userId: 'usr_penpal_b' });
  assert.equal(moveRes.status, 200);
  assert.deepEqual(moveRes.json.movedFromGroupIds, [blueId]);
  assert.equal((await api(analystToken, 'POST', `/api/penpal-groups/${blueId}/members`, { userId: 'usr_penpal_b' })).status, 200);
  const penpalBGroups = db.prepare('SELECT COUNT(*) AS c FROM penpal_group_members WHERE user_id = ?').get('usr_penpal_b');
  assert.equal(Number(penpalBGroups.c), 1);
  // Coordinators may belong to multiple groups
  assert.equal((await api(analystToken, 'POST', `/api/penpal-groups/${orangeId}/members`, { userId: 'usr_coord' })).status, 200);
  assert.equal((await api(analystToken, 'DELETE', `/api/penpal-groups/${orangeId}/members/usr_coord`)).status, 200);
  assert.equal((await api(analystToken, 'DELETE', `/api/penpal-groups/${orangeId}/members/usr_coord`)).status, 404);

  // Visibility: staff see all, coordinator sees own groups w/ members, penpal sees own group w/o member list
  const staffGroups = await api(analystToken, 'GET', '/api/penpal-groups');
  assert.equal(staffGroups.json.groups.length, 2);
  assert.equal(staffGroups.json.canManage, true);
  const coordGroups = await api(coordToken, 'GET', '/api/penpal-groups');
  assert.equal(coordGroups.json.groups.length, 1);
  assert.equal(coordGroups.json.groups[0].color, 'blue');
  assert.equal(coordGroups.json.groups[0].members.length, 3);
  assert.equal(coordGroups.json.canManage, false);
  const penpalGroups = await api(penpalAToken, 'GET', '/api/penpal-groups');
  assert.equal(penpalGroups.json.groups.length, 1);
  assert.equal(penpalGroups.json.groups[0].members.length, 0, 'Penpals must never receive the group roster');
  assert.equal(penpalGroups.json.groups[0].memberCount, 0, 'Penpals must not receive group headcount');
  // Malformed URI encoding on member delete returns 400 (not 500)
  assert.equal((await api(analystToken, 'DELETE', `/api/penpal-groups/${blueId}/members/%E0%A4%A`)).status, 400);
  // Ungrouped coordinator sees 0 groups, 0 volunteers, 0 detainees, 0 export rows, and is blocked from /api/records/categories
  const ungroupedCoordToken = seedSession(db, {
    id: 'usr_coord_ungrouped',
    email: 'ungrouped@test.org',
    name: 'Ungrouped Coord',
    role: 'penpal_coordinator',
  });
  assert.equal((await api(ungroupedCoordToken, 'GET', '/api/penpal-groups')).json.groups.length, 0);
  assert.equal((await api(ungroupedCoordToken, 'GET', '/api/penpals/volunteers')).json.volunteers.length, 0);
  assert.equal((await api(ungroupedCoordToken, 'GET', '/api/detainees')).json.total, 0);
  assert.equal((await api(ungroupedCoordToken, 'POST', '/api/penpals/export', { scope: 'active_matches' })).json.rowCount, 0);
  assert.equal((await api(ungroupedCoordToken, 'GET', '/api/records/categories')).status, 403);
  const groupAuditActions = db.prepare("SELECT DISTINCT action FROM audit_logs WHERE action LIKE 'PENPAL_GROUP_%'").all().map(r => r.action);
  for (const a of ['PENPAL_GROUP_CREATED', 'PENPAL_GROUP_UPDATED', 'PENPAL_GROUP_MEMBER_ADDED', 'PENPAL_GROUP_MEMBER_REMOVED']) {
    assert.ok(groupAuditActions.includes(a), `Expected audit action ${a}`);
  }

  console.log('2. Testing Coordinator RBAC boundaries (allowed vs blocked routes)...');
  assert.equal((await api(coordToken, 'GET', '/api/stats')).status, 200);
  // Group-scoped coordinators have no cross-cohort analytics or dataset category listing
  assert.equal((await api(coordToken, 'GET', '/api/records/categories')).status, 403);
  assert.equal((await api(coordToken, 'GET', '/api/analytics/options')).status, 403);
  assert.equal((await api(coordToken, 'POST', '/api/analytics/summary', {})).status, 403);
  assert.equal((await api(coordToken, 'POST', '/api/analytics/drilldown', {})).status, 403);
  assert.equal((await api(analystToken, 'POST', '/api/analytics/summary', {})).status, 200);
  assert.equal((await api(coordToken, 'GET', '/api/penpals/volunteers')).status, 200);
  // Nothing is matched yet, so a group-scoped coordinator sees no detainees at all
  const coordEmpty = await api(coordToken, 'GET', '/api/detainees');
  assert.equal(coordEmpty.json.total, 0);
  assert.equal((await api(coordToken, 'GET', '/api/detainees/det_2')).status, 404);

  // Blocked routes for coordinator
  assert.equal((await api(coordToken, 'GET', '/api/records')).status, 403);
  assert.equal((await api(coordToken, 'POST', '/api/records/analyze', { category: 'x', rows: [] })).status, 403);
  assert.equal((await api(coordToken, 'POST', '/api/export', {})).status, 403);
  assert.equal((await api(coordToken, 'GET', '/api/admin/users')).status, 403);
  assert.equal((await api(coordToken, 'POST', '/api/auth/invite', { email: 'x@test.org', role: 'penpal' })).status, 403);

  console.log('3. Testing Coordinator assigning linked penpal user + rotation (group-scoped)...');
  // Unmatched detainees are invisible to coordinators; an analyst makes the initial matches
  assert.equal((await api(coordToken, 'PATCH', '/api/detainees/det_1', { penpal_user_id: 'usr_penpal_a' })).status, 404);
  const assignRes = await api(analystToken, 'PATCH', '/api/detainees/det_1', {
    penpal_user_id: 'usr_penpal_a',
    loc_note: 'Cell A-12 verified',
  });
  assert.equal(assignRes.status, 200, JSON.stringify(assignRes.json));

  // Assign det_3 to penpal B, then the in-group coordinator rotates to penpal A so penpal B has a former match
  assert.equal(
    (await api(analystToken, 'PATCH', '/api/detainees/det_3', { penpal_user_id: 'usr_penpal_b' })).status,
    200
  );
  // Coordinator can see in-group matches but not unmatched det_2 (legacy free-text only)
  const coordScoped = await api(coordToken, 'GET', '/api/detainees');
  assert.deepEqual(coordScoped.json.results.map(r => r.id).sort(), ['det_1', 'det_3']);
  assert.equal((await api(coordToken, 'GET', '/api/detainees/det_1')).status, 200);
  assert.equal((await api(coordToken, 'GET', '/api/detainees/det_2')).status, 404);
  assert.equal((await api(coordToken, 'POST', '/api/detainees/det_2/correspondence-notes', { note: 'x' })).status, 404);
  assert.equal((await api(coordToken, 'POST', '/api/detainees/det_2/change-reports', { field: 'country', newValue: 'X' })).status, 404);
  assert.equal((await api(coordToken, 'POST', '/api/detainees/det_2/support-reports', { productType: 'Commissary', amount: 5, reportDate: '2026-11-01' })).status, 404);
  // (in-group) Coordinator cannot edit non-correspondence detainee fields
  const forbiddenEdit = await api(coordToken, 'PATCH', '/api/detainees/det_1', {
    penpal: 'Jane Volunteer',
    name: 'Hacked Name',
  });
  assert.equal(forbiddenEdit.status, 403);

  // Coordinator may only assign members of their own group(s) — and cannot bypass via free-text penpal names
  const outsiderToken = seedSession(db, { id: 'usr_penpal_out', email: 'out@test.org', name: 'Outside Penpal', role: 'penpal' });
  assert.equal((await api(analystToken, 'POST', `/api/penpal-groups/${orangeId}/members`, { userId: 'usr_penpal_out' })).status, 200);
  assert.equal((await api(coordToken, 'PATCH', '/api/detainees/det_3', { penpal_user_id: 'usr_penpal_out' })).status, 403);
  assert.equal((await api(coordToken, 'PATCH', '/api/detainees/det_3', { penpal: 'Random Free Text', penpal_user_id: null })).status, 403);
  assert.equal((await api(coordToken, 'PATCH', '/api/detainees/det_3', { penpal: 'Random Free Text' })).status, 403);
  assert.ok(outsiderToken);
  // Shared co-coordinator in both Blue and Orange must not leak Orange's group ID to Blue-only coordToken
  const sharedCoordToken = seedSession(db, { id: 'usr_coord_shared', email: 'shared@test.org', name: 'Shared Coord', role: 'penpal_coordinator' });
  assert.equal((await api(analystToken, 'POST', `/api/penpal-groups/${blueId}/members`, { userId: 'usr_coord_shared' })).status, 200);
  assert.equal((await api(analystToken, 'POST', `/api/penpal-groups/${orangeId}/members`, { userId: 'usr_coord_shared' })).status, 200);
  const coordVolCheck = await api(coordToken, 'GET', '/api/penpals/volunteers');
  const sharedVolRow = coordVolCheck.json.volunteers.find(v => v.id === 'usr_coord_shared');
  assert.ok(sharedVolRow, 'Shared co-coordinator should appear in Blue coordinator directory');
  assert.deepEqual(sharedVolRow.groupIds, [blueId], 'Must NOT leak Orange group ID to Blue-only coordinator');
  // Demoting a multi-group coordinator to `penpal` enforces the 1-group-per-penpal invariant
  assert.equal((await api(adminToken, 'PATCH', '/api/admin/users/usr_coord_shared/role', { role: 'penpal' })).status, 200);
  const demotedGroupCount = db.prepare('SELECT COUNT(*) AS c FROM penpal_group_members WHERE user_id = ?').get('usr_coord_shared');
  assert.equal(Number(demotedGroupCount.c), 1, 'Demoted coordinator must belong to at most 1 group as penpal');
  // Clean up test user so volunteer count assertions stay deterministic
  assert.equal((await api(adminToken, 'DELETE', '/api/admin/users/usr_coord_shared')).status, 200);
  assert.ok(sharedCoordToken);

  assert.equal(
    (await api(coordToken, 'PATCH', '/api/detainees/det_3', { penpal_user_id: 'usr_penpal_a' })).status,
    200
  );

  console.log('4. Testing legacy free-text linking (analyst) and coordinator group-scoped directory...');
  const coordVolDir = await api(coordToken, 'GET', '/api/penpals/volunteers');
  assert.equal(coordVolDir.status, 200);
  assert.deepEqual(coordVolDir.json.unlinkedNames, [], 'Scoped coordinators never see legacy names');
  const coordVolIds = coordVolDir.json.volunteers.map(v => v.id).sort();
  assert.deepEqual(coordVolIds, ['usr_coord', 'usr_penpal_a', 'usr_penpal_b']);
  assert.ok(coordVolDir.json.volunteers.every(v => v.groupIds.includes(blueId)));
  assert.equal(
    (await api(coordToken, 'POST', '/api/penpals/link-legacy', { penpalName: 'Jane Legacy', penpalUserId: 'usr_penpal_a' })).status,
    403
  );
  const volDirBefore = await api(analystToken, 'GET', '/api/penpals/volunteers');
  assert.equal(volDirBefore.status, 200);
  assert.ok(volDirBefore.json.unlinkedNames.some(u => u.penpalName === 'Jane Legacy'));

  const linkRes = await api(analystToken, 'POST', '/api/penpals/link-legacy', {
    penpalName: 'Jane Legacy',
    penpalUserId: 'usr_penpal_a',
    includeHistory: true,
  });
  assert.equal(linkRes.status, 200);
  assert.equal(linkRes.json.updatedRows, 1);

  console.log('5. Testing Penpal Volunteer strict scoping, prior history, and active-only notes...');
  // Penpal CAN access aggregate Dashboard stats (/api/stats), while other endpoints stay blocked
  assert.equal((await api(penpalAToken, 'GET', '/api/stats')).status, 200);
  assert.equal((await api(penpalAToken, 'GET', '/api/records/categories')).status, 403);
  assert.equal((await api(penpalAToken, 'GET', '/api/analytics/options')).status, 403);
  assert.equal((await api(penpalAToken, 'GET', '/api/penpals/volunteers')).status, 403);
  assert.equal((await api(penpalAToken, 'POST', '/api/penpals/export', {})).status, 403);
  assert.equal((await api(penpalAToken, 'PATCH', '/api/detainees/det_1', { loc_note: 'nope' })).status, 403);

  // Penpal B only has a FORMER match on det_3, and ZERO access to det_1 / det_2
  const penpalBAll = await api(penpalBToken, 'GET', '/api/detainees');
  assert.equal(penpalBAll.status, 200);
  assert.equal(penpalBAll.json.total, 1);
  assert.equal(penpalBAll.json.results[0].id, 'det_3');
  assert.equal(Number(penpalBAll.json.results[0].my_match_active), 0);

  const penpalBActive = await api(penpalBToken, 'GET', '/api/detainees?matchStatus=active');
  assert.equal(penpalBActive.json.total, 0);
  const penpalBFormer = await api(penpalBToken, 'GET', '/api/detainees?matchStatus=former');
  assert.equal(penpalBFormer.json.total, 1);

  // Penpal B gets 404 on non-matched det_1 (no ID enumeration)
  assert.equal((await api(penpalBToken, 'GET', '/api/detainees/det_1')).status, 404);
  // Penpal B CAN view former match det_3, but replacement penpal & emails/post-match notes are hidden
  const penpalBDet3 = await api(penpalBToken, 'GET', '/api/detainees/det_3');
  assert.equal(penpalBDet3.status, 200);
  assert.equal(penpalBDet3.json.canAddCorrespondenceNote, false);
  assert.ok(
    penpalBDet3.json.correspondence.every(c => c.penpal_user_email === null),
    'Penpal must never receive other volunteers emails'
  );
  assert.ok(
    !penpalBDet3.json.correspondence.some(c => Number(c.is_active ?? 1) === 1 && c.penpal_user_id !== 'usr_penpal_b'),
    'Former penpal must not see active replacement penpal'
  );
  // Penpal B CANNOT log note on former match (403) or non-matched detainee (404)
  assert.equal(
    (await api(penpalBToken, 'POST', '/api/detainees/det_3/correspondence-notes', { note: 'Former note' })).status,
    403
  );
  assert.equal(
    (await api(penpalBToken, 'POST', '/api/detainees/det_1/correspondence-notes', { note: 'Unauthorized' })).status,
    404
  );

  // Penpal A has active matches on det_1, det_2, det_3 and CAN see prior correspondence + log notes (without other emails)
  const penpalAInCustody = await api(penpalAToken, 'GET', '/api/detainees?matchStatus=active&custody=active');
  assert.equal(penpalAInCustody.status, 200);
  assert.equal(penpalAInCustody.json.total, 2, 'Expected 2 in-custody matches for Penpal A (det_1, det_3)');
  const penpalALeftFacility = await api(penpalAToken, 'GET', '/api/detainees?matchStatus=active&custody=released');
  assert.equal(penpalALeftFacility.status, 200);
  assert.equal(penpalALeftFacility.json.total, 1, 'Expected 1 left-facility match for Penpal A (det_2)');
  assert.equal(penpalALeftFacility.json.results[0].id, 'det_2');

  const penpalADet1 = await api(penpalAToken, 'GET', '/api/detainees/det_1');
  assert.equal(penpalADet1.status, 200);
  assert.equal(penpalADet1.json.canAddCorrespondenceNote, true);
  assert.ok(penpalADet1.json.correspondence.some(c => c.penpal === 'Prior Volunteer'), 'Should include prior correspondence row');
  assert.ok(penpalADet1.json.correspondence.every(c => c.penpal_user_email === null), 'Active penpal must not see user emails');

  const noteRes = await api(penpalAToken, 'POST', '/api/detainees/det_1/correspondence-notes', {
    note: 'Sent intro letter today.',
  });
  assert.equal(noteRes.status, 201);
  assert.equal(noteRes.json.note.note, 'Sent intro letter today.');

  // Viewer cannot log notes, access coordinator endpoints, or read volunteer/staff emails on detainee detail
  assert.equal(
    (await api(viewerToken, 'POST', '/api/detainees/det_1/correspondence-notes', { note: 'Viewer note' })).status,
    403
  );
  assert.equal((await api(viewerToken, 'GET', '/api/penpals/volunteers')).status, 403);
  assert.equal((await api(viewerToken, 'GET', '/api/records/categories')).status, 403);
  const viewerMyMatchesAttempt = await api(viewerToken, 'GET', '/api/detainees?myMatches=true&matchStatus=all');
  assert.equal(viewerMyMatchesAttempt.status, 200);
  assert.ok(
    (viewerMyMatchesAttempt.json.results || []).every(
      r => r.recent_support_reports === undefined && r.recent_notes === undefined && r.support_report_count === undefined
    ),
    'Viewer must never receive My Penpals recent_notes or recent_support_reports enrichment'
  );
  const viewerDet1 = await api(viewerToken, 'GET', '/api/detainees/det_1');
  assert.equal(viewerDet1.status, 200);
  assert.ok(viewerDet1.json.correspondence.every(c => c.penpal_user_email === null && c.penpal_user_id === null));
  assert.ok(viewerDet1.json.correspondenceNotes.every(n => n.author_email === null && n.author_user_id === null));

  console.log('5a. Testing Admin-only Correspondence Note Hiding across all 5 roles...');
  // Add a second visible note by Coordinator on det_1
  const coordNoteRes = await api(coordToken, 'POST', '/api/detainees/det_1/correspondence-notes', {
    note: 'Coordinator follow-up check.',
  });
  assert.equal(coordNoteRes.status, 201);
  const dangerousNoteId = noteRes.json.note.id;

  // All non-admin roles must receive 403 when attempting to hide a note
  for (const [label, tok] of [
    ['analyst', analystToken],
    ['penpal_coordinator', coordToken],
    ['viewer', viewerToken],
    ['penpal', penpalAToken],
  ]) {
    const denyRes = await api(tok, 'PATCH', `/api/admin/correspondence-notes/${dangerousNoteId}`, {
      hidden: true,
      reason: 'Unauthorized attempt',
    });
    assert.equal(denyRes.status, 403, `Expected 403 for ${label}, got ${denyRes.status}`);
  }

  // Validation checks for admin
  assert.equal((await api(adminToken, 'PATCH', '/api/admin/correspondence-notes/not-a-number', { hidden: true })).status, 400);
  assert.equal((await api(adminToken, 'PATCH', `/api/admin/correspondence-notes/${dangerousNoteId}`, { hidden: 'yes' })).status, 400);
  assert.equal((await api(adminToken, 'PATCH', '/api/admin/correspondence-notes/999999', { hidden: true })).status, 404);

  // Admin hides penpalA's note with a moderation reason
  const hideRes = await api(adminToken, 'PATCH', `/api/admin/correspondence-notes/${dangerousNoteId}`, {
    hidden: true,
    reason: 'Contains unsafe personal information',
    detaineeId: 'det_1',
  });
  assert.equal(hideRes.status, 200, JSON.stringify(hideRes.json));
  assert.equal(Number(hideRes.json.note.is_hidden), 1);
  assert.equal(hideRes.json.note.hidden_by_email, 'admin@test.org');
  assert.equal(hideRes.json.note.hidden_reason, 'Contains unsafe personal information');
  assert.ok(hideRes.json.note.hidden_at, 'Expected hidden_at timestamp');

  // Verify ALL non-admin roles (including the original author penpalA!) cannot see the hidden note,
  // cannot see moderation metadata, and do not have it counted in note_count or /api/stats
  for (const [label, tok] of [
    ['penpal (author)', penpalAToken],
    ['viewer', viewerToken],
    ['penpal_coordinator', coordToken],
    ['analyst', analystToken],
  ]) {
    const detail = await api(tok, 'GET', '/api/detainees/det_1');
    assert.equal(detail.status, 200);
    assert.equal(
      detail.json.correspondenceNotes.length,
      1,
      `Expected only 1 visible note for ${label}, got ${detail.json.correspondenceNotes.length}`
    );
    assert.equal(detail.json.correspondenceNotes[0].id, coordNoteRes.json.note.id);
    assert.equal(detail.json.correspondenceNotes[0].is_hidden, undefined, `Moderation metadata must be stripped for ${label}`);
    assert.equal(detail.json.correspondenceNotes[0].hidden_reason, undefined);

    const list = await api(tok, 'GET', '/api/detainees?search=Alice');
    const det1Summary = list.json.results.find(r => r.id === 'det_1');
    assert.equal(Number(det1Summary?.note_count), 1, `Hidden note must be excluded from note_count for ${label}`);

    const stats = await api(tok, 'GET', '/api/stats');
    assert.equal(Number(stats.json.counts.correspondence_notes), 1, `Hidden note must be excluded from /api/stats for ${label}`);
  }

  // Verify Admin still sees BOTH notes (including the hidden note with metadata), total note_count=2, stats=2, and entity inspector visibility
  const adminDet1 = await api(adminToken, 'GET', '/api/detainees/det_1');
  assert.equal(adminDet1.status, 200);
  assert.equal(adminDet1.json.correspondenceNotes.length, 2);
  const adminHiddenNote = adminDet1.json.correspondenceNotes.find(n => n.id === dangerousNoteId);
  assert.ok(adminHiddenNote, 'Admin must still see hidden note');
  assert.equal(Number(adminHiddenNote.is_hidden), 1);
  assert.equal(adminHiddenNote.hidden_reason, 'Contains unsafe personal information');

  const adminList = await api(adminToken, 'GET', '/api/detainees?search=Alice');
  assert.equal(Number(adminList.json.results.find(r => r.id === 'det_1')?.note_count), 2);
  const sortedByNotes = await api(adminToken, 'GET', '/api/detainees?sortBy=note_count&sortOrder=desc');
  assert.equal(sortedByNotes.status, 200);
  assert.equal(sortedByNotes.json.results[0].id, 'det_1', 'det_1 should sort first when sorting by note_count DESC');
  const adminStats = await api(adminToken, 'GET', '/api/stats');
  assert.equal(Number(adminStats.json.counts.correspondence_notes), 2);

  const entityVis = await api(adminToken, 'GET', '/api/admin/entities/correspondence_notes?mode=grouped&groupBy=visibility');
  assert.equal(entityVis.status, 200);
  assert.ok(entityVis.json.rows.some(r => r.label === 'Hidden (Admin Only)' && Number(r.count) === 1));
  const entityRows = await api(adminToken, 'GET', '/api/admin/entities/correspondence_notes?mode=rows');
  assert.equal(entityRows.status, 200);
  assert.ok(entityRows.json.rows.some(r => Number(r.id) === dangerousNoteId && Number(r.is_hidden) === 1 && r.visibility === 'Hidden'));

  // Admin unhides the note and verifies restoration
  const unhideRes = await api(adminToken, 'PATCH', `/api/admin/correspondence-notes/${dangerousNoteId}`, {
    hidden: false,
  });
  assert.equal(unhideRes.status, 200);
  assert.equal(Number(unhideRes.json.note.is_hidden), 0);
  assert.equal(unhideRes.json.note.hidden_at, null);
  assert.equal(unhideRes.json.note.hidden_by_email, null);
  assert.equal(unhideRes.json.note.hidden_reason, null);

  const penpalAfterUnhide = await api(penpalAToken, 'GET', '/api/detainees/det_1');
  assert.equal(penpalAfterUnhide.json.correspondenceNotes.length, 2, 'Unhidden note should be visible again');

  console.log('5a2. Testing Penpal Data Change Reports (A#, Country, EOIR Status) & Analyst/Admin Review Workflow...');
  // Viewer blocked from submitting or viewing change reports
  assert.equal(
    (await api(viewerToken, 'POST', '/api/detainees/det_1/change-reports', { fieldName: 'country', proposedValue: 'Honduras' })).status,
    403
  );
  assert.equal((await api(viewerToken, 'GET', '/api/change-reports')).status, 403);

  // Penpal B: 404 on non-matched det_1, 403 on former-only match det_3
  assert.equal(
    (await api(penpalBToken, 'POST', '/api/detainees/det_1/change-reports', { fieldName: 'country', proposedValue: 'Honduras' })).status,
    404
  );
  assert.equal(
    (await api(penpalBToken, 'POST', '/api/detainees/det_3/change-reports', { fieldName: 'country', proposedValue: 'Honduras' })).status,
    403
  );

  // Validation: disallowed field & formula prefix rejected
  assert.equal(
    (await api(penpalAToken, 'POST', '/api/detainees/det_1/change-reports', { fieldName: 'name', proposedValue: 'New Name' })).status,
    400
  );
  assert.equal(
    (await api(penpalAToken, 'POST', '/api/detainees/det_1/change-reports', { fieldName: 'country', proposedValue: '=HYPERLINK("x")' })).status,
    400
  );

  // Penpal A submits reports for all 3 fields on active match det_1
  const repA = await api(penpalAToken, 'POST', '/api/detainees/det_1/change-reports', {
    fieldName: 'ice_case_number',
    proposedValue: '222-333-444',
    reporterNotes: 'Detainee shared A# in letter dated Dec 20',
  });
  assert.equal(repA.status, 201, JSON.stringify(repA.json));
  // Duplicate pending report rejected with 409
  assert.equal(
    (await api(penpalAToken, 'POST', '/api/detainees/det_1/change-reports', {
      fieldName: 'ice_case_number',
      proposedValue: '222-333-444',
    })).status,
    409
  );

  const repCountry = await api(penpalAToken, 'POST', '/api/detainees/det_1/change-reports', {
    fieldName: 'country',
    proposedValue: 'Honduras',
    reporterNotes: 'Corrected country of origin',
  });
  assert.equal(repCountry.status, 201);

  const repEoir = await api(penpalAToken, 'POST', '/api/detainees/det_1/change-reports', {
    fieldName: 'judge_ordered',
    proposedValue: 'VolDep',
    reporterNotes: 'Confirmed via EOIR automated case status line',
  });
  assert.equal(repEoir.status, 201);

  // Scoping: Penpal B sees 0 reports; Coordinator sees 0 (only own); Penpal A sees 3; Analyst & Admin see 3 pending
  assert.equal((await api(penpalBToken, 'GET', '/api/change-reports')).json.total, 0);
  assert.equal((await api(coordToken, 'GET', '/api/change-reports')).json.total, 0);
  assert.equal((await api(penpalAToken, 'GET', '/api/change-reports')).json.total, 3);
  const analystQueue = await api(analystToken, 'GET', '/api/change-reports?status=pending');
  assert.equal(analystQueue.status, 200);
  assert.equal(analystQueue.json.counts.pending, 3);

  // Only Analyst & Admin can review; Penpal, Viewer, and Coordinator must receive 403
  for (const [label, tok] of [
    ['penpal', penpalAToken],
    ['viewer', viewerToken],
    ['penpal_coordinator', coordToken],
  ]) {
    const denyRev = await api(tok, 'POST', `/api/change-reports/${repA.json.report.id}/review`, {
      decision: 'approve',
    });
    assert.equal(denyRev.status, 403, `Expected 403 for ${label} reviewing change report, got ${denyRev.status}`);
  }

  // Analyst approves A# report (adjusting formatting via appliedValue) -> writes to detainees.ice_case_number
  const approveA = await api(analystToken, 'POST', `/api/change-reports/${repA.json.report.id}/review`, {
    decision: 'approve',
    appliedValue: 'A222333444',
    reviewNote: 'Verified against ICE locator',
  });
  assert.equal(approveA.status, 200, JSON.stringify(approveA.json));
  assert.equal(approveA.json.appliedValue, 'A222333444');
  assert.equal(db.prepare('SELECT ice_case_number FROM detainees WHERE id = ?').get('det_1').ice_case_number, 'A222333444');

  // Re-reviewing already-approved report must fail with 409
  assert.equal(
    (await api(adminToken, 'POST', `/api/change-reports/${repA.json.report.id}/review`, { decision: 'reject' })).status,
    409
  );

  // Admin approves Country report -> normalizes to 'Honduras' and writes to detainees.country
  const approveCountry = await api(adminToken, 'POST', `/api/change-reports/${repCountry.json.report.id}/review`, {
    decision: 'approve',
  });
  assert.equal(approveCountry.status, 200, JSON.stringify(approveCountry.json));
  assert.equal(approveCountry.json.appliedValue, 'Honduras');
  assert.equal(db.prepare('SELECT country FROM detainees WHERE id = ?').get('det_1').country, 'Honduras');

  // Analyst approves EOIR Case Status report -> creates/updates legal_proceedings.judge_ordered on dt_1
  const approveEoir = await api(analystToken, 'POST', `/api/change-reports/${repEoir.json.report.id}/review`, {
    decision: 'approve',
    reviewNote: 'Confirmed EOIR voluntary departure',
  });
  assert.equal(approveEoir.status, 200, JSON.stringify(approveEoir.json));
  assert.equal(approveEoir.json.appliedValue, 'VolDep');
  assert.equal(
    db.prepare('SELECT judge_ordered FROM legal_proceedings WHERE detention_id = ?').get('dt_1').judge_ordered,
    'VolDep'
  );

  // Penpal A submits a report that Admin rejects -> live DB value must NOT change, reviewer email redacted for Penpal A
  const repRejectTarget = await api(penpalAToken, 'POST', '/api/detainees/det_1/change-reports', {
    fieldName: 'country',
    proposedValue: 'El Salvador',
  });
  assert.equal(repRejectTarget.status, 201);
  const rejectRes = await api(adminToken, 'POST', `/api/change-reports/${repRejectTarget.json.report.id}/review`, {
    decision: 'reject',
    reviewNote: 'Confirmed Honduras on intake sheet',
  });
  assert.equal(rejectRes.status, 200);
  assert.equal(db.prepare('SELECT country FROM detainees WHERE id = ?').get('det_1').country, 'Honduras');

  const penpalAReportsAfter = await api(penpalAToken, 'GET', '/api/change-reports');
  assert.equal(penpalAReportsAfter.json.counts.approved, 3);
  assert.equal(penpalAReportsAfter.json.counts.rejected, 1);
  assert.ok(
    penpalAReportsAfter.json.reports.every(
      r =>
        r.reviewed_by_email === null &&
        r.reviewed_by_user_id === null &&
        r.review_note === null &&
        (!r.reviewed_by_name || !String(r.reviewed_by_name).includes('@'))
    ),
    'Reviewer internal emails/IDs, email-shaped display names, and review notes must be redacted for non-approving roles'
  );
  const analystReportsAfter = await api(analystToken, 'GET', '/api/change-reports?status=all');
  const rejectedForAnalyst = analystReportsAfter.json.reports.find(r => r.id === repRejectTarget.json.report.id);
  assert.equal(
    rejectedForAnalyst?.review_note,
    'Confirmed Honduras on intake sheet',
    'Approving roles (analyst/admin) must still see review_note'
  );

  console.log('5a3. Testing Penpal Support / Commissary Reporting (Commissary, IC Solutions, Goldpass, Other)...');
  // Viewer blocked
  assert.equal(
    (await api(viewerToken, 'POST', '/api/detainees/det_1/support-reports', {
      productType: 'Commissary',
      amount: '25.00',
      reportDate: '2026-12-20',
    })).status,
    403
  );
  assert.equal((await api(viewerToken, 'GET', '/api/support-reports')).status, 403);

  // Penpal B: 404 on non-matched det_1, 403 on former match det_3
  assert.equal(
    (await api(penpalBToken, 'POST', '/api/detainees/det_1/support-reports', {
      productType: 'Commissary',
      amount: 10,
      reportDate: '2026-12-20',
    })).status,
    404
  );
  assert.equal(
    (await api(penpalBToken, 'POST', '/api/detainees/det_3/support-reports', {
      productType: 'Commissary',
      amount: 10,
      reportDate: '2026-12-20',
    })).status,
    403
  );

  // Validation checks
  assert.equal(
    (await api(penpalAToken, 'POST', '/api/detainees/det_1/support-reports', {
      productType: 'UnknownProduct',
      amount: '20.00',
      reportDate: '2026-12-20',
    })).status,
    400
  );
  assert.equal(
    (await api(penpalAToken, 'POST', '/api/detainees/det_1/support-reports', {
      productType: 'Commissary',
      amount: '0',
      reportDate: '2026-12-20',
    })).status,
    400
  );
  assert.equal(
    (await api(penpalAToken, 'POST', '/api/detainees/det_1/support-reports', {
      productType: 'Commissary',
      amount: '25.00',
      reportDate: '2026-02-31',
    })).status,
    400
  );
  assert.equal(
    (await api(penpalAToken, 'POST', '/api/detainees/det_1/support-reports', {
      productType: 'Commissary',
      amount: '25.00',
      reportDate: '2099-01-01',
    })).status,
    400
  );
  assert.equal(
    (await api(penpalAToken, 'POST', '/api/detainees/det_1/support-reports', {
      productType: 'Other',
      productOtherDetail: '=EVIL()',
      amount: '15.00',
      reportDate: '2026-12-20',
    })).status,
    400
  );

  // Penpal A logs backdated Commissary, IC Solutions, Goldpass, and Other reports
  const supComm = await api(penpalAToken, 'POST', '/api/detainees/det_1/support-reports', {
    productType: 'Commissary',
    amount: '$25.50',
    reportDate: '2026-12-18',
    notes: 'Monthly commissary deposit',
  });
  assert.equal(supComm.status, 201, JSON.stringify(supComm.json));
  assert.equal(supComm.json.report.amount_cents, 2550);
  assert.equal(supComm.json.report.amount, 25.5);

  const supIc = await api(penpalAToken, 'POST', '/api/detainees/det_1/support-reports', {
    productType: 'IC Solutions',
    amount: 15,
    reportDate: '2026-12-19',
  });
  assert.equal(supIc.status, 201);

  const supOther = await api(penpalAToken, 'POST', '/api/detainees/det_1/support-reports', {
    productType: 'Other',
    productOtherDetail: 'Books',
    amount: '12.25',
    reportDate: '2026-12-20',
  });
  assert.equal(supOther.status, 201);

  // Scoping & aggregation
  assert.equal((await api(penpalBToken, 'GET', '/api/support-reports')).json.total, 0);
  const penpalASup = await api(penpalAToken, 'GET', '/api/support-reports');
  assert.equal(penpalASup.status, 200);
  assert.equal(penpalASup.json.total, 3);
  assert.equal(penpalASup.json.summary.totalCents, 5275);
  assert.equal(penpalASup.json.summary.byProductType.Commissary, 2550);
  assert.equal(penpalASup.json.summary.byProductType['IC Solutions'], 1500);
  assert.equal(penpalASup.json.summary.byProductType.Other, 1225);

  const coordSupFiltered = await api(coordToken, 'GET', '/api/support-reports?productType=IC%20Solutions');
  assert.equal(coordSupFiltered.status, 200);
  assert.equal(coordSupFiltered.json.total, 1);
  assert.equal(coordSupFiltered.json.summary.totalCents, 1500);

  // Only Admin can delete support reports
  for (const tok of [penpalAToken, coordToken, analystToken, viewerToken]) {
    assert.equal((await api(tok, 'DELETE', `/api/support-reports/${supOther.json.report.id}`)).status, 403);
  }
  const delSupRes = await api(adminToken, 'DELETE', `/api/support-reports/${supOther.json.report.id}`);
  assert.equal(delSupRes.status, 200);
  assert.equal((await api(coordToken, 'GET', '/api/support-reports')).json.total, 2);

  console.log('5a4. Testing Per-Stay detentions.jacket_number (Multi-Stay, Search, Edit, Dedup, & 2-Step Migration)...');
  // Repeat booking for det_2 (departed stay dt_2 had J200) returning with a brand-new Jacket # J299
  const repeatAnalyze = await api(analystToken, 'POST', '/api/records/analyze', {
    category: 'return_test.xlsx',
    rows: [
      {
        Name: 'Carlos Detainee',
        'Jacket #': 'J299',
        'ICE Case #': 'A987654321',
        Country: 'Guatemala',
        'Book Date': '2026-12-10',
        Cell: 'D-01',
      },
    ],
  });
  assert.equal(repeatAnalyze.status, 200, JSON.stringify(repeatAnalyze.json));
  assert.equal(repeatAnalyze.json.flaggedItems.length, 1);
  assert.equal(repeatAnalyze.json.flaggedItems[0].matchType, 'REPEAT_BOOKING');
  assert.equal(repeatAnalyze.json.flaggedItems[0].matchedStayId, null);

  const repeatCommit = await api(analystToken, 'POST', '/api/records/commit', {
    category: 'return_test.xlsx',
    cleanRows: [],
    curatedDecisions: [
      {
        id: repeatAnalyze.json.flaggedItems[0].id,
        rowIndex: 0,
        action: 'merge',
        chosenSource: 'incoming',
        targetDetaineeId: 'det_2',
        incomingRow: {
          Name: 'Carlos Detainee',
          'Jacket #': 'J299',
          'ICE Case #': 'A987654321',
          Country: 'Guatemala',
          'Book Date': '2026-12-10',
          Cell: 'D-01',
        },
      },
    ],
  });
  assert.equal(repeatCommit.status, 200, JSON.stringify(repeatCommit.json));

  // Verify BOTH stays preserve their own distinct Jacket #s
  const det2Detail = await api(adminToken, 'GET', '/api/detainees/det_2');
  assert.equal(det2Detail.status, 200);
  assert.equal(det2Detail.json.detentions.length, 2);
  assert.equal(det2Detail.json.detentions[0].jacket_number, 'J299');
  assert.equal(det2Detail.json.detentions[1].jacket_number, 'J200');
  assert.equal(det2Detail.json.detainee.jacket_number, 'J299');

  // Verify search matches BOTH the older stay's Jacket # (J200) and the latest stay's Jacket # (J299)
  const searchOldJkt = await api(adminToken, 'GET', '/api/detainees?search=J200');
  assert.ok(searchOldJkt.json.results.some(r => r.id === 'det_2'), 'Search by previous stay Jacket # must find detainee');
  const searchNewJkt = await api(adminToken, 'GET', '/api/detainees?search=J299');
  assert.equal(searchNewJkt.json.results[0].id, 'det_2');
  assert.equal(searchNewJkt.json.results[0].jacket_number, 'J299');

  // Verify search matches detainee ID (e.g. det_... from Admin Audit Logs) while preserving RBAC scoping
  const searchById = await api(adminToken, 'GET', '/api/detainees?search=DET_2');
  assert.equal(searchById.status, 200);
  assert.equal(searchById.json.total, 1);
  assert.equal(searchById.json.results[0].id, 'det_2');
  const searchByIdBlocked = await api(penpalBToken, 'GET', '/api/detainees?search=det_2');
  assert.equal(searchByIdBlocked.status, 200);
  assert.equal(searchByIdBlocked.json.total, 0, 'Out-of-scope penpal must not discover unmatched detainee by ID');

  // Verify Active-Custody Jacket # matching on detentions.jacket_number + concurrent custody conflict detection
  const activeJktAnalyze = await api(analystToken, 'POST', '/api/records/analyze', {
    category: 'active_jkt_test.xlsx',
    rows: [
      { Name: 'Carlos Detainee', 'Jacket #': 'J299', Cell: 'D-02' },
      { Name: 'Carlos Detainee', 'Jacket #': 'J888', Country: 'Guatemala', 'Book Date': '2026-12-12' },
    ],
  });
  assert.equal(activeJktAnalyze.status, 200);
  assert.equal(activeJktAnalyze.json.flaggedItems[0].matchType, 'STAY_UPDATE');
  assert.equal(activeJktAnalyze.json.flaggedItems[1].matchType, 'KEY_CONFLICT');

  // Verify PATCH /api/detainees/:id updates detentions.jacket_number on target stay
  const patchJkt = await api(analystToken, 'PATCH', '/api/detainees/det_1', {
    detention_id: 'dt_1',
    jacket_number: 'J101',
  });
  assert.equal(patchJkt.status, 200);
  assert.equal(db.prepare('SELECT jacket_number FROM detentions WHERE id = ?').get('dt_1').jacket_number, 'J101');

  // Dry-run migrations 0023 + 0024 on a legacy DB with detainees.jacket_number -> verify lossless backfill & drop
  const migDb = new DatabaseSync(':memory:');
  migDb.exec(`
    CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, migration_name TEXT NOT NULL UNIQUE, applied_at DATETIME DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE detainees (id TEXT PRIMARY KEY, jacket_number TEXT, name TEXT);
    CREATE TABLE detentions (id TEXT PRIMARY KEY, detainee_id TEXT, book_date_gcj TEXT);
    CREATE INDEX idx_detainees_jacket ON detainees(jacket_number);
    INSERT INTO detainees (id, jacket_number, name) VALUES ('leg_1', 'J777', 'Legacy Person');
    INSERT INTO detentions (id, detainee_id, book_date_gcj) VALUES ('leg_dt_1', 'leg_1', '2025-01-01'), ('leg_dt_2', 'leg_1', '2025-06-01');
  `);
  migDb.exec(fs.readFileSync(path.join(ROOT, 'migrations/0023_add_detentions_jacket_number.sql'), 'utf8'));
  const backfilled = migDb.prepare('SELECT jacket_number FROM detentions ORDER BY id').all();
  assert.deepEqual(backfilled.map(r => r.jacket_number), ['J777', 'J777']);
  migDb.exec(fs.readFileSync(path.join(ROOT, 'migrations/0024_drop_detainees_jacket_number.sql'), 'utf8'));
  const detaineeCols = migDb.prepare('PRAGMA table_info(detainees)').all().map(c => c.name);
  assert.ok(!detaineeCols.includes('jacket_number'), 'detainees.jacket_number must be dropped after 0024');
  const detentionColsAfter = migDb.prepare('PRAGMA table_info(detentions)').all().map(c => c.name);
  assert.ok(detentionColsAfter.includes('jacket_number'), 'detentions.jacket_number must exist after 0023+0024');
  // Restore det_2's departure_date on new stay so downstream export count check (det_1 + det_3 = 2) stays unchanged
  db.prepare("DELETE FROM detentions WHERE detainee_id = 'det_2' AND id != 'dt_2'").run();

  console.log('5b. Testing Security Hardening (Passkey-only password block, blocked update-user, display-name collision & no name-based auto-link)...');
  // Blocked Better Auth /api/auth/update-user & /api/auth/delete-user
  assert.equal((await api(penpalAToken, 'POST', '/api/auth/update-user', { name: '=EVIL()' })).status, 405);
  assert.equal((await api(penpalAToken, 'POST', '/api/auth/delete-user', {})).status, 403);

  // Display-name collision rejected on self-service profile update
  assert.equal((await api(penpalAToken, 'PATCH', '/api/auth/profile', { name: 'Bob Volunteer' })).status, 409);
  assert.equal((await api(penpalAToken, 'PATCH', '/api/auth/profile', { name: 'bob@test.org' })).status, 409);

  // Self-renaming to an unlinked volunteer name must NOT auto-link on batch ingestion
  assert.equal((await api(penpalBToken, 'PATCH', '/api/auth/profile', { name: 'External Volunteer' })).status, 200);
  const batchRes = await api(adminToken, 'POST', '/api/records/batch', {
    category: 'sec_test.xlsx',
    rows: [{ Name: 'Hijack Target', 'Jacket #': 'J999', 'Departure Date': '2026-10-01', Penpal: 'External Volunteer' }],
  });
  assert.equal(batchRes.status, 200);
  const hijackedRow = db
    .prepare("SELECT penpal, penpal_user_id FROM correspondence WHERE penpal = 'External Volunteer'")
    .get();
  assert.equal(hijackedRow.penpal_user_id, null, 'Display name alone must NOT auto-link penpal_user_id');

  // Passkey-only user (passkeyCount > 0, twoFactorEnabled = 0) must be blocked from password-only sign-in & step-up
  const passkeyOnlyToken = seedSession(db, {
    id: 'usr_pk_only',
    email: 'pkonly@test.org',
    name: 'Passkey Only Admin',
    role: 'admin',
    mfaEnrolled: false,
  });
  db.prepare(
    `INSERT INTO passkey (id, name, publicKey, userId, credentialID, counter, deviceType, backedUp)
     VALUES ('pk_1', 'YubiKey', 'pub', 'usr_pk_only', 'cred_1', 0, 'singleDevice', 0)`
  ).run();
  const pkPasswordSignIn = await api(passkeyOnlyToken, 'POST', '/api/auth/sign-in/email', {
    email: 'pkonly@test.org',
    password: 'SomePassword123!',
  });
  assert.equal(pkPasswordSignIn.status, 403);
  assert.equal(pkPasswordSignIn.json.code, 'PASSKEY_SIGN_IN_REQUIRED');
  const pkStepUp = await api(passkeyOnlyToken, 'POST', '/api/auth/step-up', {
    password: 'SomePassword123!',
  });
  assert.equal(pkStepUp.status, 403);
  assert.equal(pkStepUp.json.code, 'PASSKEY_REAUTH_REQUIRED');

  console.log('6. Testing Coordinator audited CSV export with formula-injection protection...');
  const exportRes = await api(coordToken, 'POST', '/api/penpals/export', { scope: 'active_matches' });
  assert.equal(exportRes.status, 200);
  assert.equal(exportRes.json.rowCount, 2); // det_1 and det_3 are in custody with active penpals
  assert.ok(exportRes.json.csv.includes("'=FORMULA(1+1)"), 'Expected formula-injection prefix on =FORMULA(1+1)');

  console.log('7. Testing Auto-End on Suspend & Delete...');
  const suspRes = await api(adminToken, 'PATCH', '/api/admin/users/usr_penpal_a/status', { status: 'suspended' });
  assert.equal(suspRes.status, 200);
  assert.equal(suspRes.json.autoEndedMatches, 3);

  const remainingActiveA = db
    .prepare('SELECT COUNT(*) as c FROM correspondence WHERE penpal_user_id = ? AND COALESCE(is_active, 1) = 1')
    .get('usr_penpal_a');
  assert.equal(Number(remainingActiveA.c), 0, 'All active matches for suspended penpal must be ended');

  // Now det_1 is unmatched (usr_penpal_a was suspended), so group-scoped coordToken gets 404;
  // an analyst re-assigns det_1 to penpal B and deletes penpal B to test auto-end on DELETE
  assert.equal(
    (await api(coordToken, 'PATCH', '/api/detainees/det_1', { penpal_user_id: 'usr_penpal_b' })).status,
    404
  );
  assert.equal(
    (await api(analystToken, 'PATCH', '/api/detainees/det_1', { penpal_user_id: 'usr_penpal_b' })).status,
    200
  );
  // Test coordinator viewing own former personal match via My Penpals (200 read-only, 403 on new note)
  db.prepare(
    `INSERT INTO correspondence (detainee_id, penpal, penpal_user_id, loc_note, is_active, assigned_at, ended_at)
     VALUES ('det_2', 'Ungrouped Coord', 'usr_coord_ungrouped', NULL, 0, '2026-09-01', '2026-09-10')`
  ).run();
  const formerDetail = await api(ungroupedCoordToken, 'GET', '/api/detainees/det_2');
  assert.equal(formerDetail.status, 200, 'Coordinator must still be able to open own former personal match from My Penpals');
  assert.equal(formerDetail.json.canEditCorrespondence, false);
  assert.equal(formerDetail.json.canAddCorrespondenceNote, false);
  assert.equal(
    (await api(ungroupedCoordToken, 'POST', '/api/detainees/det_2/correspondence-notes', { note: 'late note' })).status,
    403
  );

  // Test deleting a penpal group atomically removes memberships & logs PENPAL_GROUP_DELETED
  const tempGroupRes = await api(analystToken, 'POST', '/api/penpal-groups', { name: 'Temp Group', color: 'teal' });
  assert.equal(tempGroupRes.status, 201);
  const tempGroupId = tempGroupRes.json.group.id;
  assert.equal((await api(analystToken, 'DELETE', `/api/penpal-groups/${tempGroupId}`)).status, 200);
  assert.equal((await api(analystToken, 'DELETE', `/api/penpal-groups/${tempGroupId}`)).status, 404);

  const delRes = await api(adminToken, 'DELETE', '/api/admin/users/usr_penpal_b');
  assert.equal(delRes.status, 200, JSON.stringify(delRes.json));
  assert.equal(delRes.json.autoEndedMatches, 1);

  const det1ActiveAfterDel = db
    .prepare('SELECT COUNT(*) as c FROM correspondence WHERE detainee_id = ? AND COALESCE(is_active, 1) = 1')
    .get('det_1');
  assert.equal(Number(det1ActiveAfterDel.c), 0, 'Active match for deleted penpal must be deactivated before user delete');

  console.log('7b. Testing GET /api/facilities RBAC and PATCH /api/detainees/:id strict input & facility confirmation guards...');
  for (const [label, tok] of [
    ['penpal', outsiderToken],
    ['viewer', viewerToken],
    ['penpal_coordinator', coordToken],
  ]) {
    assert.equal(
      (await api(tok, 'GET', '/api/facilities')).status,
      403,
      `Expected 403 for ${label} on GET /api/facilities`
    );
  }
  const facListRes = await api(analystToken, 'GET', '/api/facilities');
  assert.equal(facListRes.status, 200);
  assert.ok(Array.isArray(facListRes.json.facilities) && facListRes.json.facilities.length >= 1);

  // Strict date validation (impossible calendar date & garbage text rejected with 400; never silently wipes decision_date)
  assert.equal((await api(analystToken, 'PATCH', '/api/detainees/det_1', { book_date_gcj: '2026-02-30' })).status, 400);
  assert.equal((await api(analystToken, 'PATCH', '/api/detainees/det_1', { departure_date: 'garbage-text' })).status, 400);
  assert.equal((await api(analystToken, 'PATCH', '/api/detainees/det_1', { decision_date: 'not-a-date' })).status, 400);

  // Strict age (1..120) and days_prior_facility (0..36500) validation
  assert.equal((await api(analystToken, 'PATCH', '/api/detainees/det_1', { age: 'abc' })).status, 400);
  assert.equal((await api(analystToken, 'PATCH', '/api/detainees/det_1', { age: '0' })).status, 400);
  assert.equal((await api(analystToken, 'PATCH', '/api/detainees/det_1', { age: '121' })).status, 400);
  assert.equal((await api(analystToken, 'PATCH', '/api/detainees/det_1', { days_prior_facility: '-5' })).status, 400);
  assert.equal((await api(analystToken, 'PATCH', '/api/detainees/det_1', { days_prior_facility: '12abc' })).status, 400);

  // Canonical facility confirmation guard on came_from / sent_to
  const unconfirmedFac = await api(analystToken, 'PATCH', '/api/detainees/det_1', {
    came_from: 'Brand New Test Facility',
  });
  assert.equal(unconfirmedFac.status, 400);
  assert.equal(unconfirmedFac.json.code, 'UNKNOWN_FACILITY_CONFIRMATION_REQUIRED');
  assert.equal(
    db.prepare('SELECT id FROM facilities WHERE name = ?').get('Brand New Test Facility'),
    undefined,
    'Unconfirmed unknown facility must NOT be inserted into facilities'
  );

  // Explicit confirmation creates canonical facility and emits FACILITY_CREATED
  const confirmedFac = await api(analystToken, 'PATCH', '/api/detainees/det_1', {
    came_from: 'Brand New Test Facility',
    allowNewCameFrom: true,
    age: '34',
    days_prior_facility: '7',
  });
  assert.equal(confirmedFac.status, 200, JSON.stringify(confirmedFac.json));
  assert.ok(
    db.prepare('SELECT id FROM facilities WHERE name = ?').get('Brand New Test Facility'),
    'Confirmed new facility must be inserted into facilities'
  );

  console.log('8. Verifying immutable audit logs recorded all new actions...');
  const auditActions = db
    .prepare('SELECT DISTINCT action FROM audit_logs')
    .all()
    .map(r => r.action);
  for (const expected of [
    'CORRESPONDENCE_MODIFIED',
    'CORRESPONDENCE_NOTE_ADDED',
    'CORRESPONDENCE_NOTE_HIDDEN',
    'CORRESPONDENCE_NOTE_UNHIDDEN',
    'CHANGE_REPORT_SUBMITTED',
    'CHANGE_REPORT_APPROVED',
    'CHANGE_REPORT_REJECTED',
    'SUPPORT_REPORT_SUBMITTED',
    'SUPPORT_REPORT_DELETED',
    'PENPAL_ACCOUNT_LINKED',
    'PENPAL_GROUP_CREATED',
    'PENPAL_GROUP_UPDATED',
    'PENPAL_GROUP_DELETED',
    'PENPAL_GROUP_MEMBER_ADDED',
    'PENPAL_GROUP_MEMBER_REMOVED',
    'PENPAL_ROSTER_EXPORTED',
    'CORRESPONDENCE_AUTO_ENDED',
    'FACILITY_CREATED',
    'STATUS_CHANGED',
    'USER_DELETED',
  ]) {
    assert.ok(auditActions.includes(expected), `Missing expected audit log action: ${expected}`);
  }

  console.log('✅ ALL PENPAL & COORDINATOR RBAC / WORKFLOW TESTS PASSED!');
}

try {
  await main();
} finally {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
