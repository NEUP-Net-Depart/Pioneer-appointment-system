import { statsRepository } from '../src/db/stats.ts';
import type { DutyType } from '../shared/staff-types.ts';
import { database, seedStaff } from './helpers/database.ts';
import { staffActor, staffServices } from './fixtures/staff-services.ts';
import { staffPlatformRepository } from '../src/db/staff-platform.ts';
import { present } from './helpers/present.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { attendanceHistory } from '../src/modules/attendance/history.ts';
import { attendanceReportingDomain } from '../src/services/staff-platform/reporting.ts';

const assignment = (memberId: string, extra: { dutyType?: DutyType; businessDate?: string; campusId?: string; endAt?: string } = {}) => ({ memberId, memberName: memberId, campusId: 'campus-nanhu', businessDate: '2026-11-12', startAt: '19:00', endAt: '21:00', dutyType: 'repair' as DutyType, ...extra });
type HistoryInput = Parameters<typeof attendanceHistory>[0];
type Assignment = ReturnType<typeof assignment>;
const run = (assignments: Assignment[], records: Assignment[] = [], paused: HistoryInput['paused'] = []) => attendanceHistory({ assignments, records, paused, now: '2026-11-14T08:00:00Z' });

test('multiple shifts count once, real attendance supersedes absence, and support is separate', () => {
  const report = run([assignment('signed'), assignment('signed', { dutyType: 'office' })], [assignment('signed'), assignment('support')]);
  const signed = report.rows.find(row => row.memberId === 'signed');
  assert.equal(present(signed).summary.expected, 1);
  assert.equal(present(signed).summary.arrived, 1);
  assert.equal(present(signed).summary.absent, 0);
  assert.equal(present(signed).entries[0].assignments.length, 2);
  const support = report.rows.find(row => row.memberId === 'support');
  assert.equal(present(support).summary.expected, 0);
  assert.equal(present(support).summary.support, 1);
});

test('paused service retains history without counting attendance or expected shifts', () => {
  const report = run([assignment('paused')], [assignment('paused')], [{ campusId: 'campus-nanhu', businessDate: '2026-11-12', paused: true }]);
  assert.equal(report.rows[0].entries[0].status, 'paused');
  assert.equal(report.rows[0].summary.expected, 0);
  assert.equal(report.rows[0].summary.arrived, 0);
  assert.deepEqual(report.rows[0].days, []);
});

test('history separates past and upcoming shifts by campus and keeps private notes out of the report', () => {
  const past = { ...assignment('person'), review: { decision: 'absent', reason: 'private' } };
  const future = assignment('person', { campusId: 'campus-hunnan', businessDate: '2026-11-16' });
  const report = run([past, future]);
  const byCampus = Object.fromEntries(report.rows.map(row => [row.campusId, row.entries[0].status]));
  assert.deepEqual(byCampus, { 'campus-nanhu': 'absent', 'campus-hunnan': 'upcoming' });
  assert.equal(JSON.stringify(report).includes('private'), false);
});

test('report service filters members and campuses before aggregation and restricts check-in sources', async (t) => {
  const db = database();
  t.after(() => db.sqlite.close());
  seedStaff(db, '20261001');
  const actor = staffActor({ account: '20261001', memberId: 'member-20261001' });
  const staff = staffServices(db, '00'.repeat(32));
  const repository = staffPlatformRepository(db);
  type WeeklyData = Awaited<ReturnType<typeof repository.weeklyAttendanceData>>;
  const record: WeeklyData['records'][number] = {
    ...assignment('visible'), id: 'checkin', eventId: 'duty', dedupeKey: 'duty',
    type: 'duty', method: 'qr', sourceRef: {}, studentId: 'test', nonScheduled: false,
    revision: 0, identitySnapshot: {}, primaryDepartmentNameSnapshot: null,
    primaryDepartmentIdSnapshot: 'dept-hardware', occurredAt: '2026-11-12T11:00:00Z',
    recordedAt: '2026-11-12T11:00:00Z', checkinSource: { kind: 'qr', issuerName: 'issuer' }
  };
  repository.weeklyAttendanceData = async () => ({ members: [], records: [record, { ...record, memberId: 'hidden' }, { ...record, campusId: 'campus-hunnan' }] });
  repository.dutyDay = async () => ({ assignments: ['visible', 'hidden'].map(id => ({ ...assignment(id), id, campusId: 'campus-nanhu', weekId: 'week', active: true, revision: 0, studentId: '', memberStatus: 'active' })) });
  repository.serviceDays = async () => [];
  repository.membershipsForMembers = async () => [];
  let manage = false;
  const domain = attendanceReportingDomain({
    repository,
    contextFor: async () => {
      const context = await staff.contextFor(actor);
      return { ...context, permissions: { ...context.permissions, 'attendance.export': true } };
    },
    evaluate: (context, action, target) => ({ ...staff.evaluate(context, action, target), allowed: target.campusId === 'campus-nanhu' && target.memberId !== 'hidden' && (action !== 'attendance.correct' || manage) })
  });
  const report = await domain.attendanceMatrix(actor, { month: '2026-11' });
  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].canManage, false);
  assert.equal(present(report.rows[0].entries[0].record).checkinSource, undefined);
  manage = true;
  const managed = await domain.attendanceMatrix(actor, { month: '2026-11' });
  assert.equal(present(present(managed.rows[0].entries[0].record).checkinSource).issuerName, 'issuer');
});

test('absence follows the last shift end and disappears after correction without a review', () => {
  const assignments = [assignment('person'), assignment('person', { endAt: '22:00' })];
  const make = (now: string, records: Assignment[] = []) => attendanceHistory({ assignments, records, paused: [], now }).rows[0];
  assert.equal(make('2026-11-12T13:30:00Z').entries[0].status, 'upcoming');
  assert.equal(make('2026-11-12T14:00:00Z').summary.absent, 1);
  const corrected = make('2026-11-12T14:10:00Z', [assignment('person')]);
  assert.equal(corrected.summary.absent, 0);
  assert.equal(corrected.summary.arrived, 1);
});

test('lifetime months count distinct duty days within the readable campus and departments', async (t) => {
  const db = database();
  t.after(() => db.sqlite.close());
  seedStaff(db, '20262101');
  const memberId = 'member-20262101';
  const campus = 'campus-nanhu';
  const today = '2026-11-12';
  db.sqlite.exec(`INSERT INTO roster_weeks(id,week_start,campus_id,duty_type,updated_at) VALUES
    ('repair','2026-11-09','campus-nanhu','repair','2026-11-08'),('office','2026-11-09','campus-nanhu','office','2026-11-08');`);
  const shift = db.sqlite.prepare(`INSERT INTO duty_assignments(id,week_id,member_id,business_date,campus_id,duty_type,start_at,end_at,created_at,updated_at) VALUES(?,?,?,?,?,?,'18:00',?,?,?)`);
  for (const [day, type, end] of [['2026-11-10','repair','20:00'], ['2026-11-11','repair','20:00'], [today,'repair','20:00'], [today,'office','22:00']]) {
    shift.run(`${day}-${type}`, type, memberId, day, campus, type, end, day, day);
  }
  const checkin = (id: string, day: string, location: string, department: string) => {
    db.sqlite.prepare(`INSERT INTO attendance_events(id,type,policy_code,policy_version,campus_id,business_date,starts_at,ends_at,created_at) VALUES(?,'duty','duty','1',?,?,'18:00','22:00',?)`).run(id, location, day, day);
    db.sqlite.prepare(`INSERT INTO attendance_records(id,member_id,event_id,dedupe_key,occurred_at,recorded_at,method,primary_department_id_snapshot) VALUES(?,?,?,?,?,?,'qr',?)`).run(id, memberId, id, id, day, day, department);
  };
  checkin('support', '2026-10-28', campus, 'dept-hardware');
  checkin('duplicate', '2026-10-28', campus, 'dept-hardware');
  checkin('hidden-department', '2026-11-10', campus, 'dept-office');
  checkin('other-campus', '2026-10-29', 'campus-hunnan', 'dept-hardware');
  checkin('paused', '2026-11-11', campus, 'dept-hardware');
  db.sqlite.prepare(`INSERT INTO service_day_overrides(business_date,campus_id,paused,updated_at) VALUES('2026-11-11',?,1,?)`).run(campus, today);
  const dashboard = await statsRepository(db).aggregate({campuses:['南湖'],dutyCampuses:[campus],instant:today+'T13:00:00Z'});
  assert.deepEqual(dashboard.duty?.map(({date,present,absent,signed,support,upcoming})=>[date,present,absent,signed,support,upcoming]),[
    [today,0,0,0,0,1],['2026-11-10',1,0,1,0,0],['2026-10-28',0,0,1,1,0]
  ]);
  const ended = await statsRepository(db).aggregate({campuses:['南湖'],dutyCampuses:[campus],day:today,instant:today+'T14:00:00Z'});
  assert.equal(ended.duty?.length,1);
  assert.equal(ended.duty?.[0].absent,1);
  const months = await staffPlatformRepository(db).attendanceMonths(memberId, campus, today, `${today}T13:00:00Z`, ['dept-hardware']);
  assert.deepEqual(months.map(row => ({...row})), [
    { month: '2026-11', expected: 2, arrived: 0, absent: 1, support: 0 },
    { month: '2026-10', expected: 0, arrived: 1, absent: 0, support: 1 }
  ]);
});

test('department order puts hardware first, groups remaining departments and places unknown departments last', () => {
  const report = attendanceHistory({ assignments: ['office', 'hardware', 'unknown', 'office2'].map(id => assignment(id)), records: [], paused: [], now: '2026-11-14T08:00:00Z', departments: new Map([
    ['office', { departmentName: '办公室', departmentCode: 'office' }],
    ['office2', { departmentName: '办公室', departmentCode: 'office' }],
    ['hardware', { departmentName: '硬件部', departmentCode: 'hardware' }]
  ]) });
  assert.deepEqual(report.rows.map(row => row.memberId), ['hardware', 'office', 'office2', 'unknown']);
});

test('a leave-only month appears in lifetime history with the same weeks as the monthly report', async (t) => {
  const db = database();
  t.after(() => db.sqlite.close());
  seedStaff(db, '20262101');
  const memberId = 'member-20262101', campusId = 'campus-nanhu';
  const actor = staffActor({ account: '20262101', memberId });
  db.sqlite.prepare(`INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,effective_to,created_at)
    VALUES('post',?,'dept-hardware','member','primary',1,'2020-03-03','2020-04-06','2020-03-03')`).run(memberId);
  for (const week of ['2020-03-02','2020-03-09','2020-03-16','2020-03-23','2020-03-30','2020-04-06']) {
    db.sqlite.prepare(`INSERT INTO roster_weeks(id,week_start,campus_id,duty_type,published_at,updated_at) VALUES(?,?,?,'repair',?,?)`)
      .run(week,week,campusId,week === '2020-03-16' ? null : week,week);
  }
  for (const day of ['09','10','11','12']) db.sqlite.prepare(`INSERT INTO service_day_overrides(business_date,campus_id,paused,updated_at) VALUES(?,?,1,'2020-03-01')`).run(`2020-03-${day}`,campusId);
  const repository = staffPlatformRepository(db);
  const service = staffServices(db, '00'.repeat(32));
  const domain = attendanceReportingDomain({ repository, contextFor: service.contextFor, evaluate: (context, action, target) => ({...service.evaluate(context, action, target), allowed: target.campusId === campusId}) });
  const month = await domain.attendanceMatrix(actor, { campusId, memberId, month: '2020-03' });
  const lifetime = await domain.attendanceLifetime(actor, { campusId, memberId });
  assert.deepEqual(month.rows[0].leaveWeeks, ['2020-03-23','2020-03-30']);
  assert.deepEqual(lifetime.months, [{ month: '2020-03', expected: 0, arrived: 0, absent: 0, support: 0, leaveWeeks: 2 }]);
  db.sqlite.prepare("INSERT INTO attendance_events(id,type,policy_code,policy_version,campus_id,business_date,starts_at,ends_at,created_at) VALUES('april','duty','duty','1',?,'2020-04-02','18:00','22:00','2020-04-02')").run(campusId);
  db.sqlite.prepare("INSERT INTO attendance_records(id,member_id,event_id,dedupe_key,occurred_at,recorded_at,method) VALUES('support',?,'april','support','2020-04-02','2020-04-02','qr')").run(memberId);
  const updated = await domain.attendanceMatrix(actor,{ campusId,memberId,month:'2020-03' });
  assert.deepEqual(updated.rows[0].leaveWeeks,['2020-03-23']);
  assert.equal(updated.rows[0].summary.arrived,0);
  const corrected = await domain.attendanceLifetime(actor,{campusId,memberId});
  assert.equal(corrected.months.find(item=>item.month==='2020-03')?.leaveWeeks,1);
  assert.equal(corrected.months.find(item=>item.month==='2020-04')?.support,1);
  const context = await service.contextFor(actor);
  const exporter = attendanceReportingDomain({ repository,
    contextFor: async () => ({ ...context, permissions: { ...context.permissions, 'attendance.export': true } }),
    evaluate: (current, action, target) => ({...service.evaluate(current,action,target), allowed: target.campusId === campusId}) });
  const filters = {campusId,first:'2020-03-01',last:'2020-04-30',identities:['hardware']};
  const overview = await exporter.attendancePeriod(actor,{campusId,month:'2020-04',period:'term'});
  assert.equal(overview.first, '2020-03-01');
  assert.equal(overview.last, '2020-08-31');
  assert.deepEqual(overview.people[0].months.map(({month,leave,signed,support})=>[month,leave,signed,support]),[['2020-04',0,1,1],['2020-03',1,0,0]]);
  assert.ok(!JSON.stringify(overview).includes('occurredAt'));
  await assert.rejects(exporter.attendancePeriod(actor,{month:'2020-04',period:'all'}),{status:400});
  await assert.rejects(exporter.attendancePeriod(actor,{campusId:'campus-hunnan',month:'2020-04',period:'schoolYear'}),{status:403});
  const [total,monthly,details] = (await exporter.attendanceArchive(actor,filters)).sheets;
  assert.equal(total.rows.length,1);
  assert.equal(total.rows[0][total.headers.indexOf('请假周数')],1);
  assert.equal(total.rows[0][total.headers.indexOf('签到合计')],1);
  assert.equal(monthly.rows.length,2);
  assert.equal(details.rows.length,1);
  assert.equal((await exporter.attendanceArchive(actor,{...filters,identities:['exchange']})).sheets[0].rows.length,0);
  await assert.rejects(exporter.attendanceArchive(actor,{...filters,campusId:'campus-hunnan'}),{status:403});
  db.sqlite.prepare("INSERT INTO member_special_identities(member_id,code,granted_at,effective_to) VALUES(?,'retired_elder','2020-04-06','2021-04-06')").run(memberId);
  const [combined,byMonth] = (await exporter.attendanceArchive(actor,{...filters,identities:['retired']})).sheets;
  assert.equal(combined.rows[0][combined.headers.indexOf('请假周数')],1);
  assert.deepEqual(byMonth.rows.map(row=>row[byMonth.headers.indexOf('附加身份')]),['','退休老登']);
});

test('monthly attendance distinguishes completed duty, leave, absence and exchange membership', async (t) => {
  const db = database();
  t.after(() => db.sqlite.close());
  seedStaff(db, '20261001');
  const actor = staffActor({ account: '20261001', memberId: 'member-20261001' });
  const service = staffServices(db, '00'.repeat(32));
  const repository = staffPlatformRepository(db);
  const campusId = 'campus-nanhu';
  const staffIds = ['late-join', 'finished', 'leave', 'absent', 'exchange'];
  const publishedWeeks = ['2020-03-02', '2020-03-09', '2020-03-30'];
  const shift = (memberId: string, businessDate: string) => ({
    ...assignment(memberId, { businessDate }), id: `${memberId}-${businessDate}`,
    weekId: 'week', active: true, revision: 0, studentId: '', memberStatus: 'active' as const
  });
  const shifts = [
    shift('finished', '2020-03-02'), shift('finished', '2020-04-01'),
    shift('absent', '2020-03-03'), shift('absent', '2020-04-01'),
    shift('leave', '2020-03-09')
  ];
  type AttendanceData = Awaited<ReturnType<typeof repository.weeklyAttendanceData>>;
  const record: AttendanceData['records'][number] = {
    ...assignment('finished', { businessDate: '2020-03-02' }), id: 'checkin', eventId: 'duty',
    dedupeKey: 'duty', type: 'duty', method: 'qr', sourceRef: {}, studentId: '', nonScheduled: false,
    revision: 0, identitySnapshot: {}, primaryDepartmentNameSnapshot: null,
    primaryDepartmentIdSnapshot: 'dept-hardware', occurredAt: '2020-03-02T11:00:00Z',
    recordedAt: '2020-03-02T11:00:00Z', checkinSource: { kind: 'qr' }
  };
  repository.weeklyAttendanceData = async () => ({ records: [record], members: staffIds.map((memberId) => ({
    memberId, name: memberId, homeCampusId: campusId, studentId: null, major: null, college: null, campuses: []
  })) });
  repository.dutyDay = async (first, _, last = first) => ({
    assignments: shifts.filter((item) => item.businessDate >= first && item.businessDate <= last)
  });
  for (const week of publishedWeeks) db.sqlite.prepare(`INSERT INTO roster_weeks(id,week_start,campus_id,duty_type,published_at,updated_at) VALUES(?,?,?,'repair',?,?)`).run(week,week,campusId,week,week);
  for (const day of ['09','10','11','12']) db.sqlite.prepare(`INSERT INTO service_day_overrides(business_date,campus_id,paused,updated_at) VALUES(?,?,1,'2020-03-01')`).run(`2020-03-${day}`,campusId);
  repository.serviceDays = async () => [9, 10, 11, 12].map((day) => ({
    campusId, businessDate: `2020-03-${String(day).padStart(2, '0')}`, paused: 1,
    reason: '', revision: 0
  }));
  repository.rosterMemberFacts = async () => staffIds.map((memberId) => ({
    memberId, name: memberId, studentId: null, role: null, active: true, unactivatedHomeCampusId: null, campuses: ['南湖'],
    departmentNames: ['硬件部'], assignments: shifts.filter((item) => item.memberId === memberId),
    memberships: [{
      departmentId: 'dept-hardware', departmentCode: 'hardware', departmentName: '硬件部',
      positionCode: 'member', assignmentType: memberId === 'exchange' ? 'exchange' : 'primary',
      isPrimary: memberId !== 'exchange', enabled: true, effectiveFrom: memberId === 'late-join' ? '2020-03-31' : '2020-01-01',
      effectiveTo: null
    }] as Awaited<ReturnType<typeof repository.rosterMemberFacts>>[number]['memberships']
  }));
  repository.memberRepairWorkload = async (members, first, _, options) => {
    assert.equal(first, '2020-03-01T00:00:00+08:00');
    assert.deepEqual(options, { campus: '南湖', monthEnd: '2020-04-01T00:00:00+08:00' });
    return members.map((memberId) => ({ memberId, monthly: 0, total: 0 }));
  };
  const domain = attendanceReportingDomain({
    repository,
    contextFor: async () => {
      const context = await service.contextFor(actor);
      return { ...context, permissions: { ...context.permissions, 'attendance.export': true } };
    },
    evaluate: (context, action, target) => ({ ...service.evaluate(context, action, target), allowed: target.campusId === campusId })
  });
  const report = await domain.attendanceMatrix(actor, { month: '2020-03' });
  const byId = new Map(report.rows.map((row) => [row.memberId, row]));
  assert.equal(present(byId.get('finished')).fullAttendance, true);
  assert.equal(present(byId.get('finished')).workedDays, 1);
  assert.deepEqual(present(byId.get('leave')).leaveWeeks, ['2020-03-02', '2020-03-30']);
  assert.equal(present(byId.get('absent')).summary.absent, 1);
  assert.deepEqual(present(byId.get('absent')).leaveWeeks, []);
  assert.deepEqual(present(byId.get('late-join')).leaveWeeks, []);
  assert.equal(present(byId.get('late-join')).fullAttendance, false);
  assert.equal(present(byId.get('exchange')).exchange, true);
  assert.equal(present(byId.get('exchange')).hardware, false);
  assert.deepEqual(present(byId.get('exchange')).leaveWeeks, []);
  assert.deepEqual(present(byId.get('exchange')).workload, { monthly: 0, total: 0 });
});
