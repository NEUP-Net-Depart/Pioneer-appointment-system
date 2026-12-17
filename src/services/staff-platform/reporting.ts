import type {
  AttendanceMatrix,
  AttendanceMatrixRow,
  AttendanceLifetime,
  VolunteerReport
} from '../../../shared/attendance-types.ts';
import type { StaffContext } from './context.ts';
import { dutyCampusNames as campusNames, dutyCampusName } from '../../../shared/duty.ts';

interface ReportQuery {
  month?: string;
  semesterId?: string;
  dateFrom?: string;
  dateTo?: string;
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
import { addDays, dateKey, nowIso, validDate, weekRange } from '../../platform/time.ts';
import { calculateVolunteerReport } from '../../modules/attendance/volunteer-report.ts';
import { attendanceHistory } from '../../modules/attendance/history.ts';
import { compareAttendanceDepartments } from '../../../shared/attendance-status.ts';
import { dutyCandidateTypes } from '../../../shared/duty.ts';
import { semesterById } from '../../../shared/semesters.ts';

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

  async function attendanceMatrix(
    actor: StaffAccountDto,
    query: ReportQuery
  ): Promise<AttendanceMatrix> {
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
    let month: string;
    let first: string;
    let last: string;
    let semester: ReturnType<typeof semesterById> = null;
    if (query.semesterId) {
      if (query.month || query.dateFrom || query.dateTo) fail(400, '不能同时指定学期和日期范围');
      semester = semesterById(query.semesterId);
      if (!semester) fail(400, '学期不正确');
      ({ start: first, end: last } = semester);
      month = first.slice(0, 7);
    } else if (query.dateFrom || query.dateTo) {
      if (
        !query.dateFrom ||
        !query.dateTo ||
        !validDate(query.dateFrom) ||
        !validDate(query.dateTo) ||
        query.dateFrom > query.dateTo ||
        query.month
      )
        fail(400, '日期范围不正确');
      first = query.dateFrom;
      last = query.dateTo;
      month = first.slice(0, 7);
    } else {
      ({ month, first, last } = monthScope(query.month));
    }
    const campuses = Object.keys(campusNames).filter((id) => canRead(id, memberId));
    const firstWeek = semester || query.dateFrom ? weekRange(first).start : first;
    const lastFinishedWeek = addDays(today, -7);
    const rangeEnd = addDays(weekRange(last).start, 6);
    const [data, schedules, paused, publishedWeeks] = await Promise.all([
      repository.weeklyAttendanceData(first, last, memberId, campusId, campuses),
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
    const visibleRecords = data.records.filter(allowed);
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
    const rows = [...rowsByKey.values()]
      .map((row) => {
        const facts = byMember.get(row.memberId);
        const posts = postsInRange(row.memberId);
        const leaveWeeks =
          row.campusId && row.campusId === scopeMembers.get(row.memberId) && facts
            ? (starts.get(row.campusId) || []).filter(
                (week) =>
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
        const completedDuty = row.entries.some(
          (entry) =>
            entry.status === 'arrived' &&
            entry.assignments.length &&
            entry.assignments.every(
              (shift) =>
                Date.parse(`${entry.businessDate}T${shift.endAt}:00+08:00`) <= Date.parse(now)
            )
        );
        return {
          ...row,
          campus: dutyCampusName(row.campusId),
          activeMember: facts?.active === true,
          canManage: canManage({
            ...row,
            primaryDepartmentIdSnapshot: departments.get(row.memberId)?.departmentId
          }),
          hardware: posts.some((post) => post.isPrimary && post.departmentCode === 'hardware'),
          exchange: posts.some((post) => post.assignmentType === 'exchange'),
          workedDays,
          leaveWeeks: leaveWeeks.sort(),
          fullAttendance: completedDuty && !row.summary.absent && !leaveWeeks.length
        };
      })
      .sort(
        (left, right) =>
          compareAttendanceDepartments(left, right) ||
          left.name.localeCompare(right.name, 'zh-CN') ||
          (left.campusId ?? '').localeCompare(right.campusId ?? '')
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
      periodStart: first,
      periodEnd: last,
      ...(semester
        ? {
            semesterId: semester.id,
            periodLabel: semester.label,
            periodStart: semester.start,
            periodEnd: semester.end
          }
        : {}),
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
    reportSettings,
    saveReportSettings,
    volunteerReport,
    volunteerSummary,
    attendanceMatrix,
    attendanceLifetime
  };
}
