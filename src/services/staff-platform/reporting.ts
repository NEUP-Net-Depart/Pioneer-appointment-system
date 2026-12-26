import { archiveRange } from '../archive-input.ts';
import { attendanceSheets } from './attendance-archive.ts';
import { completedShift, monthCounts } from './attendance-counts.ts';
import { archivePeriod, type ArchiveRange } from '../../../shared/archive.ts';
import type {
  AttendancePeriod,
  AttendanceMatrix,
  AttendanceMatrixRow,
  AttendanceLifetime,
  VolunteerReport
} from '../../../shared/attendance-types.ts';
import type { StaffContext } from './context.ts';
import { dutyCampusNames as campusNames, dutyCampusName } from '../../../shared/duty.ts';

interface ReportQuery {
  month?: string;
  campusId?: string;
  memberId?: string;
}

interface ReportSubject {
  campusId: string | null;
  memberId: string;
  primaryDepartmentIdSnapshot?: string | null;
}
import type { Membership, StaffAccountDto } from '../../../shared/staff-types.ts';
import type { StaffDomainDependencies } from './context.ts';
import { fail } from '../../lib/http.ts';
import { addDays, dateKey, nowIso, weekRange } from '../../platform/time.ts';
import { calculateVolunteerReport } from '../../modules/attendance/volunteer-report.ts';
import { attendanceHistory } from '../../modules/attendance/history.ts';
import { compareAttendanceDepartments } from '../../../shared/attendance-status.ts';
import { dutyCandidateTypes } from '../../../shared/duty.ts';

function eligibleAllWeek(
  posts: readonly Membership[],
  week: string,
  readable: (departmentId?: string) => boolean
) {
  return Array.from({ length: 7 }, (_, offset) => addDays(week, offset)).every(
    (day) =>
      dutyCandidateTypes(posts, day).includes('repair') &&
      readable(
        posts.find(
          (post) =>
            post.isPrimary &&
            post.departmentCode === 'hardware' &&
            (!post.effectiveFrom || post.effectiveFrom <= day) &&
            (!post.effectiveTo || post.effectiveTo > day)
        )?.departmentId ?? undefined
      )
  );
}

function monthScope(month: string | undefined) {
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail(400, '月份不正确');
  const year = Number(month.slice(0, 4));
  if (year < 2000 || year > 2100) fail(400, '月份不正确');
  const first = `${month}-01`;
  const next = new Date(`${first}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const last = new Date(next.getTime() - 86400000).toISOString().slice(0, 10);
  const weeks = [];
  for (let week = weekRange(first).start; week <= last; week = addDays(week, 7)) {
    if (week >= first) weeks.push(week);
  }
  return { month, first, last, weeks };
}

function emptyHistoryRow(
  person: Pick<
    AttendanceMatrixRow,
    'memberId' | 'campusId' | 'name' | 'studentId' | 'department' | 'departmentCode'
  >
) {
  return {
    ...person,
    days: [],
    entries: [],
    summary: { expected: 0, arrived: 0, absent: 0, support: 0, upcoming: 0 }
  };
}

export function attendanceReportingDomain({
  repository,
  contextFor,
  evaluate
}: Pick<StaffDomainDependencies, 'repository' | 'contextFor' | 'evaluate'>) {
  const canExport = (
    context: StaffContext,
    campusId: string | null,
    memberId?: string,
    departmentId?: string | null,
    requestedCampus?: string
  ) =>
    !!dutyCampusName(campusId) &&
    (!requestedCampus || campusId === requestedCampus) &&
    evaluate(context, 'attendance.export', { campusId, memberId, departmentId }).allowed;

  async function reportSettings(actor: StaffAccountDto) {
    const context = await contextFor(actor);
    if (!context.permissions['attendance.export'] && !context.permissions['settings.manage'])
      fail(403, '没有查看考勤规则的权限');
    return {
      ...(await repository.attendanceReportSettings()),
      canEdit: Object.keys(campusNames).every(
        (campusId) => evaluate(context, 'settings.manage', { campusId }).allowed
      )
    };
  }

  async function saveReportSettings(actor: StaffAccountDto, input: Record<string, unknown>) {
    const context = await contextFor(actor);
    if (
      !Object.keys(campusNames).every(
        (campusId) => evaluate(context, 'settings.manage', { campusId }).allowed
      )
    )
      fail(403, '修改全局考勤规则需要两个校区的设置权限');
    if (
      (input.countMode !== 'weekly' && input.countMode !== 'actual') ||
      typeof input.hoursPerCount !== 'number' ||
      !Number.isFinite(input.hoursPerCount) ||
      input.hoursPerCount <= 0 ||
      input.hoursPerCount > 24 ||
      typeof input.revision !== 'number' ||
      !Number.isInteger(input.revision) ||
      input.revision < 0
    )
      fail(400, '考勤规则不正确');
    const saved = await repository.updateAttendanceReportSettings(
      {
        countMode: input.countMode,
        hoursPerCount: input.hoursPerCount,
        mergeLeaders: true,
        revision: input.revision
      },
      {
        actorMemberId: context.actor.memberId,
        actorAccount: actor.account,
        authVersion: context.authVersion,
        action: 'attendance.report.settings.updated',
        before: await repository.attendanceReportSettings(),
        after: input,
        requestId: typeof input.requestId === 'string' ? input.requestId : undefined
      }
    );
    if (!saved) fail(409, '考勤规则已变化，请刷新后重试');
    return saved;
  }

  async function volunteerReport(
    actor: StaffAccountDto,
    query: ReportQuery
  ): Promise<VolunteerReport> {
    const { month, weeks } = monthScope(query.month);
    if (query.campusId && !dutyCampusName(query.campusId)) fail(400, '校区不正确');
    const context = await contextFor(actor);
    if (!context.permissions['attendance.export']) fail(403, '没有导出考勤的权限');
    const settings = await repository.attendanceReportSettings();
    const today = dateKey();
    const start = weeks[0] || `${month}-01`;
    const end = weeks.length ? addDays(weeks[weeks.length - 1], 3) : start;
    const [data, paused] = await Promise.all([
      repository.weeklyAttendanceData(start, end),
      repository.serviceDays(start, end)
    ]);
    const facts = await repository.rosterMemberFacts(
      data.members.map((row) => row.memberId),
      start,
      end
    );
    const report = calculateVolunteerReport({
      month,
      weeks,
      settings,
      today,
      data,
      facts,
      paused,
      query,
      canRead: (campusId, memberId, departmentId) =>
        canExport(context, campusId, memberId, departmentId, query.campusId)
    });
    const missing = report.weeks.flatMap((week) =>
      week.campuses.flatMap((campus) => campus.rows.filter((row) => !row.college || !row.studentId))
    );
    const posts = missing.length
      ? await repository.membershipsForMembers(
          [...new Set(missing.map((row) => row.memberId))],
          today
        )
      : [];
    const members = new Map(data.members.map((member) => [member.memberId, member]));
    for (const row of missing) {
      const member = members.get(row.memberId);
      row.canManageProfile =
        !!member &&
        evaluate(context, 'members.manage', {
          id: row.memberId,
          memberId: row.memberId,
          campusId: member.homeCampusId,
          departmentIds: posts
            .filter((post) => post.memberId === row.memberId)
            .map((post) => post.departmentId)
        }).allowed;
    }
    return report;
  }

  async function volunteerSummary(actor: StaffAccountDto) {
    const context = await contextFor(actor),
      memberId = context.actor.memberId,
      today = dateKey();
    const settings = await repository.attendanceReportSettings();
    const first = (await repository.ownVolunteerStart(memberId)) || today;
    const start = weekRange(first).start,
      end = weekRange(today).end,
      weeks = [];
    for (let week = start; week <= today; week = addDays(week, 7)) weeks.push(week);
    const [data, facts, paused] = await Promise.all([
      repository.weeklyAttendanceData(start, end, memberId),
      repository.rosterMemberFacts([memberId], start, end),
      repository.serviceDays(start, end)
    ]);
    const result = calculateVolunteerReport({
      month: today.slice(0, 7),
      weeks,
      settings,
      today,
      data,
      facts,
      paused,
      canRead: (campusId, id) =>
        !!dutyCampusName(campusId) &&
        (!id || id === memberId) &&
        evaluate(context, 'roster.read', { campusId, memberId }).allowed
    });
    const values = result.weeks.map((week) => ({
      weekStart: week.weekStart,
      hours: week.campuses.flatMap((campus) => campus.rows).reduce((sum, row) => sum + row.hours, 0)
    }));
    return {
      month: today.slice(0, 7),
      asOf: today,
      settings,
      monthHours: values
        .filter((row) => row.weekStart.startsWith(today.slice(0, 7)))
        .reduce((sum, row) => sum + row.hours, 0),
      totalHours: values.reduce((sum, row) => sum + row.hours, 0)
    };
  }

  async function matrixFacts(actor: StaffAccountDto, query: ReportQuery, range?: ArchiveRange) {
    const memberId = query.memberId;
    const campusId = query.campusId;
    if ((campusId || memberId) && !dutyCampusName(campusId)) fail(400, '校区不正确');
    const context = await contextFor(actor);
    const today = dateKey();
    const canManage = (item: ReportSubject) =>
      evaluate(context, 'attendance.correct', {
        campusId: item.campusId,
        memberId: item.memberId,
        departmentId: item.primaryDepartmentIdSnapshot
      }).allowed;
    const canRead = (id: string | null, subject?: string, departmentId?: string | null) =>
      canExport(context, id, subject, departmentId, campusId) ||
      Boolean(
        memberId &&
          id === campusId &&
          canManage({
            campusId: id,
            memberId: subject ?? memberId,
            primaryDepartmentIdSnapshot: departmentId
          })
      );
    if (!context.permissions['attendance.export'] && !memberId) fail(403, '没有导出考勤的权限');
    if (memberId && !canRead(campusId ?? null, memberId)) fail(403, '没有查看该人员考勤的权限');
    const { month, first, last } = range
      ? { month: range.first.slice(0, 7), ...range }
      : monthScope(query.month);
    const campuses = Object.keys(campusNames).filter((id) => canRead(id, memberId));
    if (!campuses.length) fail(403, '没有该校区的考勤权限');
    const firstWeek = first;
    const lastFinishedWeek = addDays(today, -7);
    const rangeEnd = addDays(weekRange(last).start, 6);
    const [data, schedules, paused, publishedWeeks] = await Promise.all([
      repository.weeklyAttendanceData(
        first,
        rangeEnd,
        memberId,
        campuses.length === 1 ? campuses[0] : campusId,
        campuses
      ),
      Promise.all(campuses.map((id) => repository.dutyDay(first, id, last, memberId))),
      repository.serviceDays(first, rangeEnd),
      repository.publishedRepairWeeks(
        firstWeek,
        last < lastFinishedWeek ? last : lastFinishedWeek,
        campuses
      )
    ]);
    const allowed = (item: ReportSubject) =>
      (!memberId || item.memberId === memberId) &&
      canRead(item.campusId, item.memberId, item.primaryDepartmentIdSnapshot);
    const signedWeeks = new Set<string>();
    const visibleRecords = data.records.filter((record) => {
      if (!allowed(record)) return false;
      if (!record.servicePaused)
        signedWeeks.add(
          [record.campusId, record.memberId, weekRange(record.businessDate).start].join(':')
        );
      return record.businessDate <= last;
    });
    const visibleAssignments = schedules
      .flatMap((schedule) => schedule.assignments)
      .filter((item) => allowed(item) && item.businessDate <= last);
    const members = data.members.filter(
      (member) =>
        !!member.homeCampusId &&
        campuses.includes(member.homeCampusId) &&
        (!memberId || member.memberId === memberId)
    );
    const factIds = [
      ...new Set([
        ...members.map((member) => member.memberId),
        ...visibleRecords.map((record) => record.memberId),
        ...visibleAssignments.map((assignment) => assignment.memberId)
      ])
    ];
    const facts = await repository.rosterMemberFacts(factIds, firstWeek, rangeEnd, {
      includeCampuses: false
    });
    const byMember = new Map(facts.map((fact) => [fact.memberId, fact]));
    const postsInRange = (id: string) =>
      (byMember.get(id)?.memberships || []).filter(
        (post) =>
          post.enabled !== false &&
          (!post.effectiveFrom || post.effectiveFrom <= last) &&
          (!post.effectiveTo || post.effectiveTo > first)
      );
    const departments = new Map(
      factIds.flatMap((id) => {
        const primary = postsInRange(id).findLast((post) => post.isPrimary);
        return primary ? [[id, primary] as const] : [];
      })
    );
    const now = nowIso();
    const history = attendanceHistory({
      departments,
      records: visibleRecords.map((record) => ({
        memberId: record.memberId,
        campusId: record.campusId,
        businessDate: record.businessDate,
        memberName: record.memberName,
        studentId: record.studentId,
        identitySnapshot: {
          name: record.identitySnapshot?.name,
          studentId: record.identitySnapshot?.studentId
        },
        primaryDepartmentNameSnapshot: record.primaryDepartmentNameSnapshot,
        occurredAt: record.occurredAt,
        servicePaused: record.servicePaused,
        ...(canManage(record)
          ? { checkinSource: record.checkinSource, recordedAt: record.recordedAt }
          : {})
      })),
      assignments: visibleAssignments,
      paused,
      now
    });
    const rowsByKey = new Map(history.rows.map((row) => [`${row.campusId}:${row.memberId}`, row]));
    if (memberId && campusId && !rowsByKey.has(`${campusId}:${memberId}`)) {
      const selected = await repository.memberRow(memberId);
      if (selected) {
        rowsByKey.set(
          `${campusId}:${memberId}`,
          emptyHistoryRow({
            memberId,
            campusId,
            name: selected.name,
            studentId: selected.student_id || '',
            department: departments.get(memberId)?.departmentName || '',
            departmentCode: departments.get(memberId)?.departmentCode || ''
          })
        );
      }
    }
    for (const member of members) {
      const { memberId: id, homeCampusId } = member;
      const key = `${homeCampusId}:${id}`;
      if (rowsByKey.has(key) || !canRead(homeCampusId, id, departments.get(id)?.departmentId))
        continue;
      rowsByKey.set(
        key,
        emptyHistoryRow({
          memberId: id,
          name: member.name,
          campusId: homeCampusId,
          studentId: member.studentId || '',
          department: departments.get(id)?.departmentName || '',
          departmentCode: departments.get(id)?.departmentCode || ''
        })
      );
    }
    const starts = new Map<string, string[]>();
    for (const week of publishedWeeks) {
      const values = starts.get(week.campusId) || [];
      values.push(week.weekStart);
      starts.set(week.campusId, values);
    }
    const scopeMembers = new Map(members.map((member) => [member.memberId, member.homeCampusId]));
    const instant = Date.parse(now);
    const rows = [...rowsByKey.values()]
      .map((row) => {
        const facts = byMember.get(row.memberId);
        const posts = postsInRange(row.memberId);
        const leaveWeeks =
          row.campusId && row.campusId === scopeMembers.get(row.memberId) && facts
            ? (starts.get(row.campusId) || []).filter(
                (week) =>
                  !signedWeeks.has([row.campusId, row.memberId, week].join(':')) &&
                  !facts.assignments.some(
                    (shift) =>
                      shift.campusId === row.campusId &&
                      shift.businessDate >= week &&
                      shift.businessDate <= addDays(week, 6)
                  ) &&
                  eligibleAllWeek(facts.memberships, week, (departmentId) =>
                    canRead(row.campusId, row.memberId, departmentId)
                  )
              )
            : [];
        const workedDays = row.entries.filter(
          (entry) => entry.status === 'arrived' && entry.assignments.length
        ).length;
        const completedDays = row.entries.filter((entry) => completedShift(entry, instant)).length;
        return {
          ...row,
          campus: dutyCampusName(row.campusId),
          activeMember: facts?.active === true,
          canManage: canManage({
            ...row,
            primaryDepartmentIdSnapshot: departments.get(row.memberId)?.departmentId
          }),
          hardware: posts.some((post) => post.isPrimary && post.departmentCode === 'hardware'),
          ...(posts.some((post) => post.assignmentType === 'maintenance_affairs')
            ? { maintenance: true }
            : {}),
          ...(posts.some((post) => post.isPrimary && post.departmentCode === 'device_station')
            ? { deviceStation: true }
            : {}),
          exchange: posts.some((post) => post.assignmentType === 'exchange'),
          workedDays,
          leaveWeeks: leaveWeeks.sort(),
          ...(completedDays !== workedDays ? { completedDays } : {}),
          fullAttendance: completedDays > 0 && !row.summary.absent && !leaveWeeks.length
        };
      })
      .sort(
        (left, right) =>
          compareAttendanceDepartments(left, right) ||
          left.name.localeCompare(right.name, 'zh-CN') ||
          (left.campusId ?? '').localeCompare(right.campusId ?? '')
      );
    return {
      rows,
      history,
      month,
      first,
      last,
      campuses,
      now,
      paused,
      postsInRange,
      scopeMembers,
      canRead
    };
  }

  async function periodOrders(facts: Awaited<ReturnType<typeof matrixFacts>>) {
    const ids = [...new Set(facts.rows.map((row) => row.memberId))];
    const workloads = await Promise.all(
      facts.campuses.map(async (id) => {
        const rows = await repository.archiveWorkload(
          ids.filter((memberId) => facts.canRead(id, memberId)),
          facts.first + 'T00:00:00+08:00',
          addDays(facts.last, 1) + 'T00:00:00+08:00',
          facts.now,
          campusNames[id as keyof typeof campusNames]
        );
        return rows.map((row) => ({ ...row, campusId: id }));
      })
    );
    return workloads.flat();
  }

  async function attendancePeriod(
    actor: StaffAccountDto,
    query: ReportQuery & { period?: string }
  ): Promise<AttendancePeriod> {
    if (query.memberId || (query.period !== 'term' && query.period !== 'schoolYear'))
      fail(400, '考勤范围不正确');
    const range = archivePeriod(query.period, monthScope(query.month).first);
    const facts = await matrixFacts(actor, { campusId: query.campusId }, range);
    const orders = await periodOrders(facts);
    const byPerson = new Map<string, typeof orders>();
    for (const order of orders) {
      const key = order.campusId + ':' + order.memberId;
      const list = byPerson.get(key) ?? [];
      list.push(order);
      byPerson.set(key, list);
    }
    const people = facts.rows.map((row) => {
      const {
        memberId,
        campusId,
        campus,
        name,
        studentId,
        department,
        hardware,
        maintenance,
        deviceStation,
        exchange,
        fullAttendance
      } = row;
      const counts = monthCounts(row.entries, row.leaveWeeks, facts.now);
      for (const order of byPerson.get(campusId + ':' + memberId) || [])
        counts.get(order.month).orders = order.orders;
      const months = [...counts.months.values()].sort((left, right) =>
        right.month.localeCompare(left.month)
      );
      return {
        memberId,
        campusId,
        campus,
        name,
        studentId,
        department,
        hardware,
        maintenance,
        deviceStation,
        exchange,
        fullAttendance,
        months
      };
    });
    return { ...range, people };
  }

  async function attendanceArchive(actor: StaffAccountDto, input: Record<string, unknown>) {
    const range = archiveRange(input);
    if (input.campusId !== undefined && typeof input.campusId !== 'string') fail(400, '校区不正确');
    const campusId = typeof input.campusId === 'string' ? input.campusId : undefined;
    const facts = await matrixFacts(actor, { campusId }, range);
    const ids = [...new Set(facts.rows.map((row) => row.memberId))];
    const [retired, workloads] = await Promise.all([
      repository.archiveRetirements(ids, range.first, range.last),
      periodOrders(facts)
    ]);
    return attendanceSheets(
      input,
      facts,
      new Map(retired.map((item) => [item.memberId, item])),
      workloads
    );
  }

  async function attendanceMatrix(
    actor: StaffAccountDto,
    query: ReportQuery
  ): Promise<AttendanceMatrix> {
    const { memberId, campusId } = query;
    const { rows, history, month, first, last, campuses, now, paused } = await matrixFacts(
      actor,
      query
    );
    const workloads = new Map<string, { monthly: number; total: number }>();
    await Promise.all(
      campuses.map(async (id) => {
        const campus = dutyCampusName(id);
        const ids = rows.filter((row) => row.campusId === id).map((row) => row.memberId);
        if (!campus || !ids.length) return;
        const items = await repository.memberRepairWorkload(ids, `${first}T00:00:00+08:00`, now, {
          campus,
          monthEnd: `${addDays(last, 1)}T00:00:00+08:00`
        });
        for (const { memberId, monthly, total } of items)
          workloads.set(`${id}:${memberId}`, { monthly, total });
      })
    );
    return {
      month,
      dates: history.dates,
      ...(memberId && campusId
        ? {
            pausedDates: paused
              .filter(
                (item) => item.campusId === campusId && item.paused && item.businessDate <= last
              )
              .map((item) => item.businessDate)
          }
        : {}),
      rows: rows.map((row) => ({
        ...row,
        workload: workloads.get(`${row.campusId}:${row.memberId}`)
      }))
    };
  }
  async function attendanceLifetime(
    actor: StaffAccountDto,
    query: ReportQuery
  ): Promise<AttendanceLifetime> {
    const { campusId, memberId } = query;
    const campus = dutyCampusName(campusId);
    if (!memberId || !campusId || !campus) fail(400, '请选择人员和校区');
    const context = await contextFor(actor);
    const readable = (departmentId?: string) =>
      canExport(context, campusId, memberId, departmentId, campusId) ||
      evaluate(context, 'attendance.correct', { campusId, memberId, departmentId }).allowed;
    if (!readable()) fail(403, '没有查看该人员考勤的权限');
    const now = nowIso();
    const today = dateKey(new Date(now));
    const [attendance, orderMonths, leaveWeeks] = await Promise.all([
      repository
        .attendanceRecordDepartments(memberId, campusId, today)
        .then((departments) =>
          repository.attendanceMonths(
            memberId,
            campusId,
            today,
            now,
            departments.map(({ departmentId }) => departmentId).filter(readable)
          )
        ),
      repository.memberRepairMonths(memberId, now, campus),
      repository.listMemberships(memberId).then(async (posts) => {
        const hardware = posts.filter(
          (post) =>
            post.enabled &&
            post.isPrimary &&
            post.departmentCode === 'hardware' &&
            post.positionCode === 'member'
        );
        if (!hardware.length) return [];
        const first = hardware.map((post) => post.effectiveFrom).sort()[0];
        const weeks = await repository.publishedRepairWeeks(
          first,
          addDays(today, -7),
          [campusId],
          memberId
        );
        return weeks.filter(({ weekStart }) => eligibleAllWeek(posts, weekStart, readable));
      })
    ]);
    const months = new Map(attendance.map((item) => [item.month, { ...item, leaveWeeks: 0 }]));
    for (const { weekStart } of leaveWeeks) {
      const month = weekStart.slice(0, 7);
      const item = months.get(month) ?? {
        month,
        expected: 0,
        arrived: 0,
        absent: 0,
        support: 0,
        leaveWeeks: 0
      };
      item.leaveWeeks++;
      months.set(month, item);
    }
    return {
      months: [...months.values()].sort((left, right) => right.month.localeCompare(left.month)),
      orderMonths,
      totalOrders: orderMonths.reduce((total, item) => total + item.orders, 0)
    };
  }
  return {
    async archiveDepartments(actor: StaffAccountDto) {
      const context = await contextFor(actor);
      if (!context.permissions['attendance.export']) fail(403, '没有导出考勤的权限');
      return (await repository.listDepartments(true)).map(({ id, name }) => ({ id, name }));
    },
    reportSettings,
    saveReportSettings,
    volunteerReport,
    volunteerSummary,
    attendanceArchive,
    attendancePeriod,
    attendanceMatrix,
    attendanceLifetime
  };
}
