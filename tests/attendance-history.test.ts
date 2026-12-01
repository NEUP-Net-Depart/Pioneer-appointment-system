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

test('department order puts hardware first, groups remaining departments and places unknown departments last', () => {
  const report = attendanceHistory({ assignments: ['office', 'hardware', 'unknown', 'office2'].map(id => assignment(id)), records: [], paused: [], now: '2026-11-14T08:00:00Z', departments: new Map([
    ['office', { departmentName: '办公室', departmentCode: 'office' }],
    ['office2', { departmentName: '办公室', departmentCode: 'office' }],
    ['hardware', { departmentName: '硬件部', departmentCode: 'hardware' }]
  ]) });
  assert.deepEqual(report.rows.map(row => row.memberId), ['hardware', 'office', 'office2', 'unknown']);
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
  repository.publishedRepairWeeks = async () => publishedWeeks.map((weekStart) => ({ campusId, weekStart }));
  repository.serviceDays = async () => [9, 10, 11, 12].map((day) => ({
    campusId, businessDate: `2020-03-${String(day).padStart(2, '0')}`, paused: 1,
    reason: '', revision: 0
  }));
  repository.rosterMemberFacts = async () => staffIds.map((memberId) => ({
    memberId, name: memberId, studentId: null, role: null, active: true, campuses: ['南湖'],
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
