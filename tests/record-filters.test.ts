import { staffActor, staffServices } from './fixtures/staff-services.ts';
import { repairScenario } from './fixtures/repair-scenario.ts';
import { present } from './helpers/present.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { recordServiceDate } from '../shared/record-filters.ts';
import { database } from './helpers/database.ts';
import { appointmentRepository } from '../src/db/appointments.ts';
import { appointmentService } from '../src/services/appointments.ts';

test('member orders respect campus, first handoff month, stable pagination and management access', async t => {
  const { db, users, staff, service, order } = repairScenario(t);
  db.sqlite.exec("UPDATE member_department_memberships SET position_code='head' WHERE member_id='member-20260001'");
  db.sqlite.exec("UPDATE staff_accounts SET name='周小宁' WHERE account IN ('20260001','20260002')");
  const manager = present(await users.find('20260001'));
  const technician = present(await users.find('20260002'));
  const query = { memberId: technician.memberId, campusId: 'campus-nanhu' };
  const handled = { assigned_to: technician.account, started_at: '2026-10-31T16:00:00Z', status: 'completed', source: 'onsite' } as const;
  for (let i = 0; i < 21; i++) order('order-' + i, handled);
  order('other-campus', { ...handled, campus: '浑南' });
  order('same-name', { ...handled, assigned_to: manager.account });
  order('received-only', { received_by: technician.account, received_at: '2026-11-05T11:00:00Z' });
  order('transferred', { ...handled, assigned_to: manager.account });
  for (const [action, at] of [['repairs.started', '2026-10-31T15:59:59Z'], ['repairs.transferred', '2026-11-02T10:00:00Z']]) {
    db.sqlite.prepare(`INSERT INTO audit_events(id,action,actor_member_id,source_ref,occurred_at)
      VALUES(?,?,?,json_object('module','repairs','type','appointment','id','transferred'),?)`)
      .run(action, action, technician.memberId, at);
  }
  assert.equal((await service.list({ q: '周小宁' }, manager)).filteredCounts.all, 0);
  await assert.rejects(staff.field.memberRepairs(technician, query), { status: 403 });
  await assert.rejects(staff.field.memberRepairs(manager, { ...query, campusId: 'campus-hunnan' }), { status: 403 });
  await assert.rejects(staff.field.memberRepairs(manager, { ...query, month: '2026-13' }), { status: 400 });
  const october = await staff.field.memberRepairs(manager, { ...query, month: '2026-10' });
  assert.deepEqual(october.items.map(item => item.id), ['transferred']);
  const november = { ...query, month: '2026-11' };
  const first = await staff.field.memberRepairs(manager, november);
  const second = await staff.field.memberRepairs(manager, { ...november, cursor: present(first.nextCursor) });
  assert.equal(first.items.length, 20);
  assert.equal(second.nextCursor, null);
  const entries = [...first.items, ...second.items];
  assert.equal(new Set(entries.map(item => item.id)).size, 21);
  assert.ok(entries.every(item => item.id.startsWith('order-') && !Object.hasOwn(item, 'phone')));
});

test('repair detail counts available extra photos separately from intake photos and documents', async t => {
  const { db, users, staff, order } = repairScenario(t);
  const actor = present(await users.find('20260001'));
  order('photos');
  const insert = db.sqlite.prepare(`INSERT INTO appointment_attachments
    (id,appointment_id,filename,mime_type,size,object_key,created_at,expires_at,purpose)
    VALUES (?,'photos','file',?,16,?,'2026-10-01',?,?)`);
  for (const purpose of ['general', 'student_photo', 'intake_front', 'intake_back']) {
    insert.run(purpose, 'image/jpeg', purpose, '2027-01-01', purpose);
  }
  insert.run('expired', 'image/png', 'expired', '2026-11-01', 'general');
  insert.run('document', 'application/pdf', 'document', '2027-01-01', 'general');
  const detail = await staff.field.detail(actor, 'photos');
  assert.equal(detail.supplementalPhotoCount, 1);
  assert.equal(detail.studentPhotoCount, 1);
  assert.equal(detail.intake, null);
});

test('onsite repairs appear in day records but never in the placeholder booking slot', async t => {
  const { repo, users, service, order, calendar } = repairScenario(t, { time: '19:05' });
  const actor = present(await users.find('20260001'));
  const date = calendar.serviceDay;
  const timeSlot = '19:00–19:30';
  for (const source of ['booking', 'onsite']) {
    for (const status of ['booked', 'in_progress'] as const) {
      order(`${source}-${status}`, { source, status, time_slot: timeSlot });
    }
  }
  order('cancelled', { source: 'booking', status: 'cancelled', time_slot: timeSlot });
  order('elsewhere', { source: 'booking', campus: '浑南', time_slot: timeSlot });
  const { totals } = await repo.overview(date, date, ['南湖'], null);
  assert.equal(totals.length, 1);
  assert.equal(totals[0].occupied, 2);
  assert.equal(totals[0].booked, 1);
  assert.equal(totals[0].in_progress, 1);
  const slot = await service.list({ date, timeSlot, status: 'pending' }, actor);
  assert.deepEqual(slot.items.map(item => item.id).sort(), ['booking-booked', 'booking-in_progress']);
  assert.equal(slot.filteredCounts.booked, totals[0].booked);
  assert.equal(slot.filteredCounts.in_progress, totals[0].in_progress);
  const day = await service.list({ date, status: 'pending' }, actor);
  assert.equal(day.items.length, 4);
  assert.equal(day.items.filter(item => item.source === 'onsite').length, 2);
});

test('record defaults choose today when service is scheduled, including full and ended slots', () => {
  const items = [{ date: '2026-11-09', capacity: 3, remaining: 0, ended: true }, { date: '2026-11-10', capacity: 2 }];
  assert.equal(recordServiceDate({ items }, '2026-11-09'), '2026-11-09');
});

test('overview finds the next service beyond the display window, respecting campus scope and zero snapshots', async () => {
  const db = database();
  try {
    const repository = appointmentRepository(db);
    const campusId = present(db.sqlite.prepare("SELECT id FROM campuses WHERE name='南湖'").get()).id;
    for (const date of ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12']) {
      db.sqlite.prepare("INSERT INTO service_day_overrides(business_date,campus_id,paused,reason,revision,updated_at) VALUES(?,?,1,'停服',0,'2026-11-08')").run(date, campusId);
    }
    db.sqlite.prepare("INSERT INTO booking_day_slots(campus,date,time_slot,capacity) VALUES('南湖','2026-11-16','19:00–19:30',0)").run();
    const data = await repository.overview('2026-11-08', '2026-11-14', ['南湖']);
    assert.equal(data.nextServiceDate, '2026-11-17');
    assert.equal((await repository.overview('2026-11-08', '2026-11-14', ['浑南'])).nextServiceDate, '2026-11-09');
    assert.equal((await repository.overview('2026-11-08', '2026-11-14', [])).nextServiceDate, null);
    const service = appointmentService(repository, '', () => new Date('2026-11-08T04:00:00Z'), { ...staffServices(db, ''), scopedActor: async (actor) => actor });
    const overview = await service.overview(staffActor());
    assert.equal(recordServiceDate(overview, '2026-11-08'), '2026-11-17');
    assert.ok(overview.dates.includes('2026-11-17'));
    assert.ok(overview.items.some((row) => row.date === '2026-11-17' && row.capacity > 0));
    const selected = await service.overviewDay(staffActor(), '2026-11-17');
    assert.deepEqual(selected.items, overview.items.filter(row => row.date === '2026-11-17'));
    await assert.rejects(service.overviewDay(staffActor(), '2026-11-31'), { status: 400 });
    db.sqlite.exec('UPDATE weekday_slot_capacities SET capacity=0');
    assert.equal((await repository.overview('2026-11-08', '2026-11-14', ['南湖'])).nextServiceDate, null);
  } finally { db.sqlite.close(); }
});

test('record defaults skip suspended and zero-capacity days but keep another campus serving today', () => {
  const items = [{ date: '2026-11-08', capacity: 3 }, { date: '2026-11-09', capacity: 3, paused: true }, { date: '2026-11-10', capacity: 0 }, { date: '2026-11-12', capacity: 3 }, { date: '2026-11-11', capacity: 2 }];
  assert.equal(recordServiceDate({ items }, '2026-11-09'), '2026-11-11');
  assert.equal(recordServiceDate({ items: [...items, { date: '2026-11-09', capacity: 1 }] }, '2026-11-09'), '2026-11-09');
  assert.equal(recordServiceDate({ items: [] }, '2026-11-09'), null);
});
