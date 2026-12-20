import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { collectSql } from './performance-sql.ts';
import { sqlFailures } from '../../scripts/performance-report.ts';
import type { Side } from './performance-spec.ts';
import { Miniflare } from 'miniflare';
import { handleRequest } from '../../src/app.ts';
import { userRepository } from '../../src/db/users.ts';
import { signToken } from '../../src/lib/jwt.ts';
import { unusedAttachments } from '../helpers/database.ts';
import { present } from '../helpers/present.ts';
import { sqlProfiler } from '../helpers/sql-profile.ts';
import { admin, applyMigrations, leader, migrationFiles, seedSqlProfile, target, technician } from '../fixtures/sql-profile.ts';

const secret = 'isolated-sql-profile-secret-32-characters';

test('staff pages bound D1 reads and isolate reports and queues from unrelated history', async (t) => {
  const mf = new Miniflare({
    telemetry: { enabled: false },
    workers: [{
      config: {
        name: 'identity-pages',
        compatibilityDate: '2026-09-01',
        manifest: { mainModule: 'index.js', modules: {
          'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("fixture"); } }' }
        } },
        env: { DB: { type: 'd1', id: 'identity-pages' } }
      }
    }]
  });
  t.after(() => mf.dispose());
  const native = await mf.getD1Database('DB');
  await applyMigrations(native, await migrationFiles());
  await seedSqlProfile(native, 'accounts');
  const token = signToken(present(await userRepository(native).find(leader)), secret);
  const adminToken = signToken(present(await userRepository(native).find(admin)), secret);
  async function request(path: string, credential = token) {
    const profiler = sqlProfiler(native);
    const env = { DB: profiler.db, ATTACHMENTS: unusedAttachments, JWT_SECRET: secret,
      PII_ENCRYPTION_KEY: '00'.repeat(32), TELEMETRY_ENABLED: 'false' };
    const response = await handleRequest(new Request(`https://sql.test${path}`, {
      headers: { authorization: `Bearer ${credential}` }
    }), env);
    const body = await response.text();
    assert.equal(response.status, 200, body);
    return { body, rows: profiler.snapshot().rowsRead, bytes: Buffer.byteLength(body) };
  }
  async function sample(path: string, credential = token) {
    const { body, ...metrics } = await request(path, credential);
    const page = JSON.parse(body) as { items: unknown[]; nextCursor: string | null };
    return { items: page.items.length, next: page.nextCursor, ...metrics };
  }
  async function seedApplications(first: number, last: number) {
    const numbers = `WITH RECURSIVE n(x) AS (SELECT CAST(? AS INTEGER) UNION ALL SELECT x+1 FROM n WHERE x<?)`;
    await native.batch([
      native.prepare(`${numbers} INSERT INTO staff_whitelist(student_id,expected_name,expected_role,created_by,created_at)
        SELECT CAST(20262000+x AS TEXT),'Fixture '||x,'technician','20260002',datetime('2026-11-05',printf('+%d seconds',x)) FROM n`)
        .bind(first, last),
      native.prepare(`${numbers} INSERT INTO whitelist_campus_grants(student_id,campus)
        SELECT CAST(20262000+x AS TEXT),'南湖' FROM n`).bind(first, last),
      native.prepare(`${numbers} INSERT INTO activation_requests(id,student_id,name,home_campus,contact,password_hash,receipt_hash,status,created_at,reviewed_by,reviewed_at)
        SELECT 'request-'||x,CAST(20262000+x AS TEXT),'Fixture '||x,'南湖','','',printf('%064d',x),
          CASE WHEN x<=10 THEN 'pending' ELSE 'rejected' END,datetime('2026-11-05',printf('+%d seconds',x)),
          CASE WHEN x>10 THEN '20260002' END,CASE WHEN x>10 THEN '2026-11-06' END FROM n`).bind(first, last)
    ]);
  }
  const requests = '/api/activation-requests';
  await seedApplications(1, 100);
  const before = await sample(requests);
  await seedApplications(101, 1000);
  const after = await sample(requests);
  assert.equal(after.items, 10);
  assert.equal(after.next, null);
  assert.deepEqual(after, before);
  const history = await sample(`${requests}?view=history`);
  const accounts = await sample('/api/users');
  const invitations = await sample('/api/staff-whitelist');
  assert.ok(after.rows < 250);
  assert.ok(history.rows < 1000);
  assert.ok(accounts.rows < 4000);
  assert.ok(invitations.rows < 1000);
  for (const [path, page] of [[`${requests}?view=history`, history], ['/api/users', accounts], ['/api/staff-whitelist', invitations]] as const) {
    assert.equal(page.items, 50);
    assert.ok(page.next);
    const next = await sample(`${path}${path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(page.next)}`);
    assert.equal(next.items, 50);
    t.diagnostic(`${path} ${page.rows} first-page rows, ${next.rows} second-page rows, ${page.bytes} first-page bytes`);
  }
  t.diagnostic(`${requests} ${after.rows} rows, ${after.bytes} bytes with 100 and 1000 applications`);

  const directory = '/api/members';
  const firstPage = await request(directory, adminToken);
  const firstMembers = JSON.parse(firstPage.body) as { items: { memberId: string }[]; nextCursor: string };
  const secondPage = await request(`${directory}?cursor=${encodeURIComponent(firstMembers.nextCursor)}`, adminToken);
  const secondMembers = JSON.parse(secondPage.body) as typeof firstMembers;
  assert.equal(firstMembers.items.length, 100);
  assert.equal(secondMembers.items.length, 100);
  assert.equal(new Set([...firstMembers.items, ...secondMembers.items].map(({ memberId }) => memberId)).size, 200);
  assert.ok(firstPage.rows < 4000 && secondPage.rows < 4000);
  t.diagnostic(`${directory} ${firstPage.rows} first-page rows, ${secondPage.rows} second-page rows`);

  const source = JSON.stringify({ module: 'repairs', type: 'appointment', id: target });
  await native.prepare(`INSERT INTO audit_events(id,actor_member_id,actor_account,action,source_ref,occurred_at)
    VALUES('repair-start',?,?,'repairs.started',?,'2026-10-28T10:00:00Z')`)
    .bind(`member-${technician}`, technician, source).run();
  const matrix = '/api/attendance/matrix?month=2026-10';
  const beforeNoise = await request(matrix, adminToken);
  await native.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<5000)
    INSERT INTO audit_events(id,actor_member_id,actor_account,action,source_ref,occurred_at)
    SELECT 'audit-noise-'||x,?,?,'repairs.completed',?,'2026-10-28T11:00:00Z' FROM n`)
    .bind(`member-${technician}`, technician, source).run();
  assert.deepEqual(await request(matrix, adminToken), beforeNoise);
  const report = JSON.parse(beforeNoise.body) as { rows: { memberId: string; campusId: string; workload: unknown }[] };
  assert.deepEqual(new Set(report.rows.map(({ campusId }) => campusId)), new Set(['campus-nanhu', 'campus-hunnan']));
  assert.deepEqual(report.rows.find(({ memberId, campusId }) => memberId === `member-${technician}` && campusId === 'campus-nanhu')?.workload, { monthly: 1, total: 1 });
  t.diagnostic(`${matrix} ${beforeNoise.rows} rows regardless of unrelated repair events`);

  // Use the same actions for another member to expose scans by action instead of by member.
  await native.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<5020)
    INSERT INTO audit_events(id,actor_member_id,actor_account,action,source_ref,occurred_at)
    SELECT 'handling-'||x,member_id,account,
      CASE WHEN x%2=0 THEN 'repairs.started' ELSE 'repairs.transferred' END,
      json_object('module','repairs','type','appointment','id','noise-'||(2+(x-1)%999)),
      '2026-10-28T11:00:00Z' FROM n JOIN staff_accounts ON account=CASE WHEN x<=20 THEN ? ELSE ? END`)
    .bind(technician, leader).run();
  const repairs = `/api/field/member-repairs?memberId=member-${technician}`;
  const technicianToken = signToken(present(await userRepository(native).find(technician)), secret);
  for (const statistics of ['fresh', 'analyzed']) {
    if (statistics === 'analyzed') await native.prepare('ANALYZE').run();
    const first = await sample(repairs, adminToken);
    assert.equal(first.items, 20);
    assert.ok(first.next);
    const second = await sample(`${repairs}&cursor=${encodeURIComponent(first.next)}`, adminToken);
    assert.equal(second.items, 1);
    assert.equal(second.next, null);
    t.diagnostic(`${repairs} (${statistics}) ${first.rows} first-page rows, ${second.rows} second-page rows`);
    assert.ok(first.rows < 1000 && second.rows < 1000, `Member pagination scanned unrelated events (${statistics})`);
    for (const credential of [technicianToken, adminToken]) {
      const detail = await request('/api/field/appointments/noise-1', credential);
      assert.equal(!!JSON.parse(detail.body).repairHistory, credential === adminToken);
      assert.ok(detail.rows < 200, `Repair detail (${statistics}) read ${detail.rows} rows`);
    }
  }
});

test('SQL budgets, S/M scaling and the issue #144 negative controls', async () => {
  const side: Side = { versions: {}, datasets: {}, results: [], controls: [] };
  await collectSql(side, ['sql', 'scaling'], false);
  const failures = sqlFailures(side);
  const report = { passed: failures.length === 0, ...side, failures };
  await mkdir('output/sql-profile', { recursive: true });
  await writeFile('output/sql-profile/report.json', JSON.stringify(report, null, 2) + '\n');
  console.log('SQL metrics, budgets and negative controls: output/sql-profile/report.json');
  assert.deepEqual(failures, []);
});
