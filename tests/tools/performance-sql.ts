import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Miniflare } from 'miniflare';
import { handleRequest } from '../../src/app.ts';
import { userRepository } from '../../src/db/users.ts';
import { appointmentRepository } from '../../src/db/appointments.ts';
import { attachmentRepository } from '../../src/db/attachments.ts';
import { signToken } from '../../src/lib/jwt.ts';
import type { PioneerEnvironment } from '../../src/platform/environment.ts';
import { expireAppointments } from '../../scripts/expire-appointments.ts';
import { cleanupAttachments } from '../../scripts/cleanup-attachments.ts';
import { addDays, weekRange } from '../../shared/time.ts';
import { AGREEMENT_VERSION } from '../../shared/student-booking.ts';
import { signatureFixture } from '../fixtures/signature.ts';
import { STAFF_PASSWORD } from '../fixtures/workflow-seed.ts';
import { applyMigrations, migrationFiles, seedSqlProfile, historicalBoundary, day, target, member, leader, admin, receptionist, technician, alternate } from '../fixtures/sql-profile.ts';
import { present } from '../helpers/present.ts';
import { sqlProfiler } from '../helpers/sql-profile.ts';
import { clock, matrix, type Group, type Result, type Side } from './performance-spec.ts';

const secret = 'isolated-local-performance-secret-32-characters';
const nanhu = 'campus-nanhu';
const campus = encodeURIComponent('南湖');
const calendar = `/api/booking-availability?campus=${campus}`;
const weekStart = weekRange(day).start;
const board = `/api/field/board?campusId=${nanhu}`;
const duty = `/api/attendance/day?campusId=${nanhu}&businessDate=${day}`;
const roster = `/api/rosters/campus-week?campusId=${nanhu}&weekStart=${weekStart}`;
const requestId = () => crypto.randomUUID();
const origin = 'http://127.0.0.1';

type Http = ReturnType<typeof http>;
function http(env: PioneerEnvironment, tokens: Record<string, string>) {
  let requests = 0, bytes = 0;
  async function send(path: string, account?: string, method = 'GET', body?: object, headers?: Record<string, string>) {
    requests++;
    const response = await handleRequest(new Request(origin + path, {
      method,
      headers: { ...(account ? { authorization: `Bearer ${present(tokens[account])}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body && JSON.stringify(body)
    }), env);
    const text = await response.text();
    bytes += Buffer.byteLength(text);
    const data = response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text;
    assert.ok(response.ok, `${method} ${path.split('?')[0]} returned HTTP ${response.status} (${data.error ?? ''})`);
    return data;
  }
  return { send, setToken: (account: string, token: string) => { tokens[account] = token; }, counts: () => ({ requests, bytes }) };
}

const sql: Record<string, (client: Http, users: ReturnType<typeof userRepository>) => Promise<void>> = {
  'account.find': async (_, users) => { assert.equal((await users.find(member))?.account, member); },
  'auth.member': async ({ send }) => { assert.equal((await send('/api/auth/me', member)).account, member); },
  'auth.leader': async ({ send }) => { assert.deepEqual((await send('/api/auth/me', leader)).authorizedCampuses.sort(), ['南湖', '浑南']); },
  'auth.admin': async ({ send }) => { assert.equal((await send('/api/auth/me', admin)).account, admin); },
  'auth.login': async ({ send }) => { assert.ok((await send('/api/auth/login', undefined, 'POST', { account: member, password: STAFF_PASSWORD })).token); },
  availability: async ({ send }) => { assert.equal((await send(`${calendar}&date=${day}`)).slots['19:00–19:30'], 1); },
  'booking.next-date': async ({ send }) => { assert.equal((await send(calendar)).items[0]?.date, day); },
  logout: async ({ send }) => { assert.equal((await send('/api/auth/logout', member, 'POST')).ok, true); },
  'appointments.page-search': async ({ send }) => {
    const path = `/api/appointments?campus=${campus}&limit=10&deferCounts=1`;
    const first = await send(path, admin);
    const second = await send(`${path}&cursor=${encodeURIComponent(first.nextCursor)}`, admin);
    assert.notEqual(first.items[0]?.id, second.items[0]?.id);
    const found = await send(`${path}&q=20269991`, admin);
    assert.ok(found.items.some((item: { id: string }) => item.id === target));
  },
  'appointments.overview': async ({ send }) => { await send('/api/appointments/overview', admin); },
  'appointments.statistics': async ({ send }) => { await send('/api/stats/summary', admin); },
  'field.board': async ({ send }) => { await send(board, admin); },
  'field.detail': async ({ send }) => { await send(`/api/field/appointments/${target}`, technician); },
  'staff.workbench': async ({ send }) => { await send('/api/field/home', technician); },
  'members.list': async ({ send }) => { await send('/api/members', admin); },
  'members.detail-permissions': async ({ send }) => { await send(`/api/members/member-${member}`, admin); await send('/api/permissions', admin); },
  'accounts.list': async ({ send }) => { await send('/api/users', admin); },
  'attendance.history': async ({ send }) => { await send('/api/attendance/matrix?month=2026-10', admin); },
  'attendance.volunteer-export': async ({ send }) => {
    await send('/api/attendance/volunteer-report?month=2026-10', admin);
    await send('/api/attendance/export.csv?month=2026-10', admin);
  },
  'roster.week': async ({ send }) => { await send(roster, admin); }
};

const workload: Record<string, (client: Http, profiler: ReturnType<typeof sqlProfiler>, storage: PioneerEnvironment['ATTACHMENTS']) => Promise<void>> = {
  'workload.booking': async ({ send }) => {
    await send(calendar);
    await send(`${calendar}&date=${day}`);
    const created = await send('/api/appointments', undefined, 'POST', {
      studentId: '20269981', name: '预约测试', college: '计算机科学与工程学院', campus: '南湖', deviceType: '笔记本',
      brand: '联想', deviceModel: '', warranty: '否', liquidMetal: '不清楚', faultType: '蓝屏', date: day,
      timeSlot: '19:00–19:30', contactType: 'qq', contactValue: '123456789', agreementAccepted: true,
      agreementVersion: AGREEMENT_VERSION, agreementAt: clock, signature: signatureFixture()
    }, { 'Idempotency-Key': 'bench-student-appointment-key'.padEnd(43, '0') });
    const credential = { 'X-Appointment-Token': created.accessToken };
    const path = `/api/appointments/${created.id}`;
    await send(path, undefined, 'GET', undefined, credential);
    await send(`${path}/status`, undefined, 'PATCH', { status: 'cancelled', revision: created.revision }, credential);
    assert.equal((await send(path, undefined, 'GET', undefined, credential)).status, 'cancelled');
    await send(`${calendar}&date=${day}`);
  },
  'workload.duty': async ({ send, setToken }) => {
    mock.timers.setTime(Date.parse(`${day}T19:10:00+08:00`));
    try {
      for (const [account, password] of [[receptionist, STAFF_PASSWORD], [technician, STAFF_PASSWORD], [admin, STAFF_PASSWORD]]) {
        const login = await send('/api/auth/login', undefined, 'POST', { account, password });
        setToken(account, login.token);
      }
      await send('/api/field/home', technician);
      const checked = await send('/api/attendance/self-check-in', receptionist, 'POST', { campusId: nanhu, requestId: requestId() });
      const { token } = await send(`/api/attendance/events/${checked.eventId}/token`, receptionist, 'POST', {});
      await send('/api/attendance/check-ins', technician, 'POST', { campusId: nanhu, token, requestId: requestId() });
      await send('/api/me/attendance', technician);
      await send(duty, admin);
    } finally { mock.timers.setTime(Date.parse(clock)); }
  },
  'workload.repair': async ({ send }) => {
    const path = `/api/appointments/${target}`;
    await send('/api/auth/me', receptionist);
    await send(board, receptionist);
    const { revision } = await send(`/api/field/appointments/${target}`, receptionist);
    const received = await send(`${path}/receive`, receptionist, 'POST', { revision, requestId: requestId(), photosCaptured: true, uploadTimedOut: true });
    await send(board, receptionist);
    const started = await send(`${path}/status`, technician, 'PATCH', { status: 'in_progress', revision: received.revision, requestId: requestId() });
    const transferred = await send(`${path}/transfer`, alternate, 'POST', { revision: started.revision, receivedDevice: true, reason: '交接测试', requestId: requestId() });
    const finished = await send(`${path}/status`, alternate, 'PATCH', { status: 'completed', outcome: 'unrepaired', repairNote: '测试', revision: transferred.revision, requestId: requestId() });
    await send(`${path}/correction`, admin, 'PATCH', { outcome: 'repaired', repairNote: '复核测试', revision: finished.revision, requestId: requestId() });
    await send(board, admin);
    await send(`/api/field/appointments/${target}`, admin);
  },
  'workload.attendance-50': async ({ send }) => {
    await send('/api/auth/me', admin);
    const history = '/api/attendance/matrix?month=2026-09';
    await send(history, admin);
    for (let i = 0; i < 50; i++) {
      // 50 sequential one-record corrections, with the invalidated history
      // query after each write. The browser case measures actual invalidation.
      const businessDate = addDays('2026-09-01', i % 25);
      const memberId = `member-${i < 25 ? technician : member}`;
      await send('/api/attendance/corrections', admin, 'POST', { businessDate, campusId: nanhu, memberId,
        timeMode: 'duty_start', reason: '测试纸质签到补录', requestId: requestId() });
      await send(`${history}&campusId=${nanhu}&memberId=${memberId}`, admin);
    }
  },
  'workload.members': async ({ send }) => {
    await send('/api/auth/me', admin);
    await send('/api/members', admin);
    const csv = 'studentId,name,homeCampusId,departmentId\n20269981,测试成员甲,campus-nanhu,dept-hardware\n20269982,测试成员乙,campus-hunnan,dept-network';
    const preview = await send('/api/members/import', admin, 'POST', { csv });
    const applied = await send('/api/members/import', admin, 'POST', { csv, confirm: true, previewToken: preview.previewToken, requestId: requestId() });
    assert.equal(applied.count, 2);
    await send('/api/members?q=20269981', admin);
    await send('/api/users', admin);
  },
  'workload.roster-cover': async ({ send }) => {
    const current = await send(roster, admin);
    const data = await send('/api/rosters/campus-week', admin, 'PUT', {
      campusId: nanhu, weekStart, sourceVersion: current.sourceVersion, requestId: requestId(),
      rosters: current.rosters.map((row: { dutyType: string }) => ({ ...row, assignments: row.dutyType === 'repair' ?
        [technician, member].map((person) => ({ memberId: `member-${person}`, businessDate: day, startAt: '19:00', endAt: '21:00' })) : [] }))
    });
    assert.ok(data);
    const mine = await send(`/api/me/roster?weekStart=${weekStart}`, technician);
    const shift = present<{ id: string; revision: number }>(mine.items[0]);
    const candidates = await send(`/api/rosters/assignments/${shift.id}/cover-candidates`, technician);
    const targetShift = present<{ id: string; revision: number }>(candidates.items[0]);
    const invite = await send(`/api/rosters/assignments/${shift.id}/cover`, technician, 'POST', {
      revision: shift.revision, exchangeAssignmentId: targetShift.id, exchangeRevision: targetShift.revision, requestId: requestId()
    });
    await send('/api/rosters/covers', member);
    await send(`/api/rosters/covers/${invite.id}/response`, member, 'POST', { revision: 0, decision: 'accepted', requestId: requestId() });
    await send(roster, admin);
  },
  'workload.cleanup': async (_, { db }, storage) => {
    assert.equal((await expireAppointments(appointmentRepository(db), { apply: true })).ended, 1);
    const result = await cleanupAttachments(attachmentRepository(db), (key) => storage.delete(key), { apply: true });
    assert.equal(result.deleted, 1);
    assert.equal(result.failed, 0);
  }
};

function localD1(path: string) {
  return new Miniflare({
    telemetry: { enabled: false }, resourcePersistencePath: path, host: '127.0.0.1',
    workers: [{ config: { name: 'performance', compatibilityDate: '2026-09-01', manifest: { mainModule: 'index.js', modules: {
      'index.js': { type: 'esm', contents: 'export default {fetch(){return new Response("fixture")}}' }
    } }, env: { DB: { type: 'd1', id: 'performance' }, ATTACHMENTS: { type: 'r2', name: 'performance' } } } }]
  });
}

const mutableSql = new Set(['auth.login', 'logout', 'appointments.page-search', 'field.detail']);

export async function collectSql(side: Side, selected: Group[], stress: boolean) {
  const cases = matrix(selected, stress).filter(({ size }) => size !== 'browser');
  if (!cases.length) return;
  const temp = await mkdtemp(join(tmpdir(), 'pioneer-d1-'));
  mock.timers.enable({ apis: ['Date'], now: Date.parse(clock) });
  try {
    const migrations = await migrationFiles();
    const later = migrations.filter((name) => name >= historicalBoundary);
    assert.equal(later[0], historicalBoundary);
    const sizes = [...new Set(cases.map(({ size }) => size))];
    for (const size of sizes) {
      if (size === 'browser') continue;
      const historical = size === 'historical';
      const template = join(temp, 'template');
      const instance = localD1(template);
      try {
        const native = await instance.getD1Database('DB');
        await applyMigrations(native, historical ? migrations.filter((name) => name < historicalBoundary) : migrations);
        side.datasets[size] = await seedSqlProfile(native, historical ? 'S' : size, historical);
      } catch (error) {
        console.error(`D1 fixture ${size}:`, error instanceof Error ? error.message : 'fixture failed');
        for (const item of cases.filter((entry) => entry.size === size)) side.results.push({ id: item.id, size, runs: [], queries: [], issue: 'fixture' });
      } finally { await instance.dispose(); }
      if (!side.datasets[size]) { await rm(template, { recursive: true, force: true }); continue; }
      const pristine = join(temp, 'pristine');
      await cp(template, pristine, { recursive: true });
      let readonly = historical ? undefined : localD1(template);
      try {
        const tokens: Record<string, string> = {};
        if (readonly) {
          const native = await readonly.getD1Database('DB');
          for (const account of [member, leader, admin, receptionist, technician, alternate])
            tokens[account] = signToken(present(await userRepository(native).find(account)), secret);
        }
        for (const item of cases.filter((entry) => entry.size === size)) {
          const result: Result = { id: item.id, size, runs: [], queries: [] };
          side.results.push(result);
          for (let i = 0; i < item.repetitions; i++) {
            const path = join(temp, `iteration-${item.id}-${i}`);
            // Opt in only cases proven to make zero row writes on dev. Any new
            // write is surfaced and stops that dataset from sharing mutated state.
            const shares = readonly && item.group !== 'workload' && !mutableSql.has(item.id);
            if (!shares) await cp(pristine, path, { recursive: true });
            const run = shares && readonly ? readonly : localD1(path);
            let phase: Result['issue'] = 'fixture';
            try {
              const native = await run.getD1Database('DB');
              const storage = await run.getR2Bucket('ATTACHMENTS') as unknown as PioneerEnvironment['ATTACHMENTS'];
              if (item.id === 'workload.cleanup') {
                await native.prepare('UPDATE appointments SET expires_at=? WHERE id=?').bind('2026-11-05T00:00:00.000Z', target).run();
                await native.prepare("INSERT INTO attachment_storage(id,object_key,size,state,created_at,expires_at,appointment_id,purpose) VALUES('bench-expired','local/expired',5,'complete','2026-01-01','2026-02-01T00:00:00.000Z',?,'general')").bind(target).run();
                await storage.put('local/expired', 'local');
              }
              const profiler = sqlProfiler(native, i === 0);
              const client = http({ DB: profiler.db, ATTACHMENTS: storage, JWT_SECRET: secret, PII_ENCRYPTION_KEY: '00'.repeat(32), TELEMETRY_ENABLED: 'false' }, { ...tokens });
              phase = 'operation';
              const start = performance.now();
              if (historical) await applyMigrations(profiler.db, later);
              else if (item.group === 'workload') await workload[item.id](client, profiler, storage);
              else await sql[item.id](client, userRepository(profiler.db));
              const wallMs = performance.now() - start;
              phase = 'metadata';
              result.runs.push({ ...profiler.snapshot(), ...client.counts(), wallMs });
              if (i === 0) result.queries = await profiler.diagnostics();
              if (shares && result.runs[i].rowsWritten !== 0) {
                // Restore before collecting any other case. Retain the offending
                // sample and measure the remaining rounds against clean copies.
                await readonly?.dispose();
                readonly = undefined;
              }
            } catch (error) {
              console.error(`${item.id} (${size}):`, error instanceof Error ? error.message : 'benchmark failed');
              result.issue = phase;
              break;
            } finally {
              if (!shares) { await run.dispose(); await rm(path, { recursive: true, force: true }); }
              else if (result.issue && readonly) { await readonly.dispose(); readonly = undefined; }
            }
          }
        }
        await readonly?.dispose();
        readonly = undefined;
        if (size === 'S' || size === 'M') {
          const control = localD1(pristine);
          try {
            const native = await control.getD1Database('DB');
            const scan = sqlProfiler(native);
            await scan.db.prepare(`SELECT staff_accounts.account,
              (SELECT json_group_array(campus) FROM staff_access_campuses WHERE account=staff_accounts.account) AS campuses
              FROM staff_accounts WHERE account=?`).bind(member).first();
            const write = sqlProfiler(native);
            await write.db.prepare('UPDATE staff_accounts SET revision=revision+1').run();
            side.controls.push({ size, scan: scan.snapshot().rowsRead, write: write.snapshot().rowsWritten });
          } catch { side.issue = 'controls'; }
          finally { await control.dispose(); }
        }
      } finally {
        await readonly?.dispose();
        await Promise.all([template, pristine].map((path) => rm(path, { recursive: true, force: true })));
      }
    }
  } finally { mock.timers.reset(); await rm(temp, { recursive: true, force: true }); }
}
