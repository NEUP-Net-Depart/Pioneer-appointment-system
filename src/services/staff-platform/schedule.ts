import type {
  AvailabilityWindow,
  DutyExchangeStatus,
  DutyType,
  DutyAssignmentSummary,
  Membership
} from '../../../shared/staff-types.ts';
import type { CommandRecord } from '../../db/records.ts';
import type { RosterWeekRecord, ScheduleItem } from '../../db/staff-platform/schedule.ts';
import type { StaffDutyAssignment } from '../../db/staff-platform/shared.ts';
import { isObject } from '../../../shared/api-types.ts';

interface WeekQuery {
  campusId?: unknown;
  weekStart?: unknown;
  dutyType?: unknown;
  upcoming?: unknown;
}
type ScheduleInput = Record<string, unknown>;
type SchedulePerson = {
  memberId: string;
  name: string;
  homeCampusId: string;
  memberships?: readonly Membership[];
};
type DraftAssignment = {
  id?: string;
  memberId: string;
  businessDate: string;
  startAt?: string;
  endAt?: string;
  source?: unknown;
  dutyType?: unknown;
};

import type { StaffAccountDto } from '../../../shared/staff-types.ts';
import type { StaffContext } from './context.ts';
import type { StaffDomainDependencies } from './context.ts';
import { fail } from '../../lib/http.ts';
import { addDays, dateKey, weekRange, dutyWeekKey, validDate } from '../../platform/time.ts';
import {
  DUTY_START,
  DUTY_END,
  DUTY_TYPES,
  DUTY_WEEKDAYS,
  DUTY_COVER_CUTOFF,
  dutyExchangeWindow,
  dutyTypeLabels,
  isDutyExempt,
  canAssignDuty,
  dutyEligibilityRequirements,
  dutyCandidateTypes,
  dutyAvailability,
  dutyAvailabilityLabel,
  dutyAvailabilityLabels,
  hasDutyAvailability,
  dutySelfChange,
  dutyWeekLoads,
  dutyPlanningReview
} from '../../../shared/duty.ts';
import { suggestDuties } from '../../modules/rosters/suggestions.ts';
import { campusId } from '../../modules/authorization/scopes.ts';
import { requestId, stableJson } from '../../platform/contracts.ts';
import { tokenDigest, inputString } from './shared.ts';
import { isRetiredElder } from '../../../shared/staff-identities.ts';

export function scheduleDomain({ repository, contextFor, evaluate }: StaffDomainDependencies) {
  const type = (value: unknown): DutyType => {
    if (value !== 'repair' && value !== 'office') fail(400, '请选择维修或办公班次');
    return value;
  };
  function week(value: unknown) {
    if (!validDate(value) || weekRange(value).start !== value) fail(400, '周开始日期必须为周一');
    return value;
  }
  function scoped(context: StaffContext, value: unknown, manage = false) {
    const campus = typeof value === 'string' ? campusId(value) : '';
    if (
      !['campus-nanhu', 'campus-hunnan'].includes(campus) ||
      !evaluate(context, manage ? 'roster.manage' : 'roster.read', { campusId: campus }).allowed
    )
      fail(403, '没有该校区的排班访问权限');
    return campus;
  }
  function windows(context: StaffContext, values: unknown): AvailabilityWindow[] {
    if (!Array.isArray(values) || values.length > 100) fail(400, '可用时间格式不正确');
    return (values as Partial<AvailabilityWindow>[]).map((row) => {
      if (
        typeof row.weekday !== 'number' ||
        !Number.isInteger(row.weekday) ||
        !DUTY_WEEKDAYS.includes(row.weekday) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(row.startAt ?? '') ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(row.endAt ?? '') ||
        !row.startAt ||
        !row.endAt ||
        row.startAt >= row.endAt
      )
        fail(400, '请检查可用日期和时间');
      return {
        weekday: row.weekday,
        campusId: scoped(context, row.campusId),
        startAt: row.startAt,
        endAt: row.endAt
      };
    });
  }
  async function command<T extends object>(
    context: StaffContext,
    action: string,
    input: ScheduleInput,
    id: string,
    before: unknown,
    after: unknown,
    result: T
  ) {
    const key = requestId(input.requestId);
    if (!key) fail(400, '缺少有效操作编号');
    const payloadHash = await tokenDigest(stableJson({ id, input }));
    const saved = await repository.receipt<T>(context.actor.memberId, action, key);
    if (saved) {
      if (saved.payloadHash !== payloadHash) fail(409, '操作编号已用于其他内容');
      return { replay: saved.result, record: null };
    }
    return {
      replay: null,
      record: {
        actorMemberId: context.actor.memberId,
        actorAccount: context.actor.account,
        authVersion: context.authVersion,
        action,
        requestId: key,
        payloadHash,
        sourceRef: { module: 'rosters', type: 'week', id },
        before,
        after,
        result,
        at: new Date().toISOString()
      }
    };
  }
  async function done<T extends object>(
    write: Promise<boolean>,
    record: CommandRecord & { result: T },
    onConflict?: () => Promise<void>
  ) {
    if (await write) return record.result;
    const saved = await repository.receipt<T>(
      record.actorMemberId,
      record.action,
      record.requestId
    );
    if (saved && saved.payloadHash === record.payloadHash) return saved.result;
    await onConflict?.();
    fail(409, '班表、可用时间或人员权限已变化，请刷新后重试');
  }
  async function availability(actor: StaffAccountDto, query: WeekQuery = {}) {
    const context = await contextFor(actor),
      weekStart = week(query.weekStart || dutyWeekKey());
    const rows = await repository.availabilityRows([context.actor.memberId], weekStart);
    const value = dutyAvailability(rows, weekStart);
    const participates =
      !isRetiredElder(context) &&
      dutyCandidateTypes(context.memberships, context.authorizationDate).length > 0;
    return {
      weekStart,
      ...value,
      participates,
      needsAvailability:
        participates &&
        !hasDutyAvailability(
          value.effectiveWindows,
          context.actor.authorizedCampuses.map((campus) => campusId(campus))
        )
    };
  }
  async function saveAvailability(actor: StaffAccountDto, input: ScheduleInput) {
    const context = await contextFor(actor),
      period = input.weekStart ? week(input.weekStart) : '';
    if (isRetiredElder(context)) fail(403, '退休老登不参与值班，无需填写空闲');
    if (isDutyExempt(context.memberships, context.authorizationDate))
      fail(403, '部长（含副）及以上不参与值班统计');
    if (!dutyCandidateTypes(context.memberships, context.authorizationDate).length)
      fail(403, '当前任职不参与值班统计');
    if (
      typeof input.revision !== 'number' ||
      !Number.isInteger(input.revision) ||
      input.revision < -1 ||
      (input.useUsual && !period)
    )
      fail(400, '可用时间版本或范围不正确');
    // JSON null restores usual availability while retaining the exception's revision.
    const normalized = {
      ...input,
      revision: input.revision,
      windows: input.useUsual ? null : windows(context, input.windows)
    };
    const current = dutyAvailability(
      await repository.availabilityRows([context.actor.memberId], period),
      period
    );
    if (
      !hasDutyAvailability(
        input.useUsual ? current.usual.windows : (normalized.windows ?? []),
        context.actor.authorizedCampuses.map((campus) => campusId(campus))
      )
    )
      fail(400, '请至少选择一天完整空闲时间');
    const before = period ? current.exception : current.usual;
    const storageType = before?.dutyType || 'repair';
    const cmd = await command(
      context,
      'rosters.availability.updated',
      input,
      `${context.actor.memberId}:availability:${period}`,
      before,
      normalized,
      {}
    );
    if (cmd.record)
      await done(
        repository.saveAvailability(
          context.actor.memberId,
          storageType,
          period,
          normalized,
          cmd.record
        ),
        cmd.record
      );
    return availability(actor, { weekStart: period || undefined });
  }
  async function rosterWeek(actor: StaffAccountDto, query: WeekQuery) {
    const context = await contextFor(actor),
      campus = scoped(context, query.campusId),
      dutyType = type(query.dutyType || 'repair'),
      weekStart = week(query.weekStart || dutyWeekKey());
    const canManage = evaluate(context, 'roster.manage', { campusId: campus }).allowed;
    const data = await repository.scheduleWeek(weekStart, campus, dutyType);
    if (!canManage)
      return {
        ...data,
        assignments: data.assignments.filter((item) => item.memberId === context.actor.memberId),
        canManage: false as const
      };
    const people = await repository.schedulePeople(campus),
      values = await repository.availabilityRows(
        people.map((row) => row.memberId),
        weekStart
      );
    return {
      ...data,
      canManage,
      people: people.map((person) => {
        const value = dutyAvailability(
          values.filter((row) => row.memberId === person.memberId),
          weekStart
        );
        return {
          ...person,
          windows: value.effectiveWindows.filter((row) => row.campusId === campus),
          availabilitySource: value.usual.revision < 0 && !value.exception ? 'unset' : value.source,
          availabilityUpdatedAt:
            (value.source === 'exception' ? value.exception : value.usual)?.updatedAt || null
        };
      }),
      history: await repository.scheduleHistory(data.id)
    };
  }
  async function saveRosterWeek(actor: StaffAccountDto, input: ScheduleInput) {
    const context = await contextFor(actor),
      campus = scoped(context, input.campusId, true),
      dutyType = type(input.dutyType),
      weekStart = week(input.weekStart);
    const before = await repository.scheduleWeek(weekStart, campus, dutyType);
    const cmd = await command(
      context,
      'rosters.week.published',
      input,
      before.id,
      before,
      null,
      {}
    );
    if (!cmd.record) return rosterWeek(actor, input);
    if (!Number.isInteger(input.revision) || input.revision !== before.revision)
      fail(409, '班表已变化，请刷新');
    const snapshot = await repository.scheduleSnapshot(campus, weekStart);
    const people = await repository.schedulePeople(campus);
    const facts = await repository.rosterMemberFacts(
      people.map((person) => person.memberId),
      weekStart
    );
    const memberships = new Map(facts.map((person) => [person.memberId, person.memberships]));
    const paused = (await repository.serviceDays(weekStart, addDays(weekStart, 6)))
      .filter((row) => row.campusId === campus && row.paused)
      .map((row) => row.businessDate);
    const items = normalizeWeek(
      before,
      input.assignments,
      people.map((person) => ({ ...person, memberships: memberships.get(person.memberId) })),
      paused
    );
    assertNoOverlap(items.filter((row) => !paused.includes(row.businessDate)));
    cmd.record.after = { ...before, assignments: items, revision: before.revision + 1 };
    await done(
      repository.saveSchedules(
        [{ before, items }],
        cmd.record,
        repository.scheduleSnapshotGuard(campus, weekStart, snapshot),
        paused
      ),
      cmd.record
    );
    return rosterWeek(actor, input);
  }
  async function rosterMine(actor: StaffAccountDto, query: WeekQuery = {}) {
    const context = await contextFor(actor),
      weekStart = week(query.weekStart || dutyWeekKey());
    const items =
      query.upcoming === '1'
        ? await repository.upcomingAssignments(context.actor.memberId, dateKey())
        : await repository.listAssignments(context.actor.memberId, weekStart);
    const { firstDate } = dutyExchangeWindow();
    return {
      weekStart,
      items: items
        .filter((row) => evaluate(context, 'roster.read', { campusId: row.campusId }).allowed)
        .map((row) => ({
          ...row,
          canRequestCover: row.canRequestCover && row.businessDate >= firstDate
        }))
    };
  }

  async function campusWeekData(actor: StaffAccountDto, query: WeekQuery) {
    const context = await contextFor(actor),
      campus = scoped(context, query.campusId, true),
      weekStart = week(query.weekStart || dutyWeekKey());
    const [snapshot, people] = await Promise.all([
      repository.scheduleSnapshot(campus, weekStart),
      repository.schedulePeople(campus)
    ]);
    const ids = people.map((person) => person.memberId);
    const [rosters, facts, availability, pauses] = await Promise.all([
      Promise.all(
        DUTY_TYPES.map((dutyType) => repository.scheduleWeek(weekStart, campus, dutyType))
      ),
      repository.rosterMemberFacts(ids, weekStart),
      repository.availabilityRows(ids, weekStart),
      repository.serviceDays(weekStart, addDays(weekStart, 6))
    ]);
    const selfChanges = await repository.acceptedDutyChanges(
      rosters.flatMap((roster) => roster.assignments)
    );
    if (snapshot !== (await repository.scheduleSnapshot(campus, weekStart)))
      fail(409, '人员或班表已变化，请刷新');
    const pausedDates = new Set(
      pauses.filter((row) => row.paused).map((row) => `${row.campusId}:${row.businessDate}`)
    );
    const factsByMember = new Map(facts.map((fact) => [fact.memberId, fact]));
    const availabilityByMember = new Map<string, typeof availability>();
    for (const row of availability) {
      const key = row.memberId;
      const memberRows = availabilityByMember.get(key);
      if (memberRows) memberRows.push(row);
      else availabilityByMember.set(key, [row]);
    }
    return {
      context,
      snapshot,
      weekStart,
      campusId: campus,
      rosters,
      selfChanges,
      availability,
      people: people.map((person) => {
        const fact = factsByMember.get(person.memberId);
        const { effectiveWindows } = dutyAvailability(
          availabilityByMember.get(person.memberId) ?? [],
          weekStart
        );
        return {
          ...person,
          ...fact,
          memberships: fact?.memberships ?? [],
          campuses: fact?.campuses ?? [],
          assignments: (fact?.assignments ?? []).filter(
            (row) => !pausedDates.has(`${row.campusId}:${row.businessDate}`)
          ),
          availability: { repair: effectiveWindows, office: effectiveWindows }
        };
      }),
      paused: pauses
        .filter((row) => row.campusId === campus && row.paused)
        .map((row) => row.businessDate)
    };
  }
  function publicCampusWeek(data: Awaited<ReturnType<typeof campusWeekData>>) {
    return {
      weekStart: data.weekStart,
      campusId: data.campusId,
      rosters: data.rosters,
      selfChanges: data.selfChanges,
      paused: data.paused,
      people: data.people.map(
        ({
          memberId,
          name,
          studentId,
          homeCampusId,
          campuses,
          memberships,
          availability,
          assignments
        }) => ({
          memberId,
          name,
          studentId,
          homeCampusId,
          campuses,
          memberships,
          availability,
          otherShifts: assignments
            .filter((row) => row.campusId !== data.campusId)
            .map((row) => ({
              businessDate: row.businessDate,
              startAt: row.startAt,
              endAt: row.endAt,
              ...(evaluate(data.context, 'roster.manage', { campusId: row.campusId }).allowed
                ? { campusId: row.campusId, dutyType: row.dutyType }
                : {})
            }))
        })
      )
    };
  }
  async function campusWeek(actor: StaffAccountDto, query: WeekQuery) {
    const data = await campusWeekData(actor, query);
    return { ...publicCampusWeek(data), sourceVersion: await tokenDigest(data.snapshot) };
  }
  function normalizeWeek(
    before: RosterWeekRecord,
    values: unknown,
    people: readonly SchedulePerson[],
    paused: readonly string[]
  ): ScheduleItem[] {
    if (!Array.isArray(values) || values.length > 300 || !values.every(isObject))
      fail(400, '班次格式不正确或过多');
    const originals = new Map(before.assignments.map((row) => [row.id, row]));
    const preserved = before.assignments.filter((row) => paused.includes(row.businessDate));
    const items = (values as DraftAssignment[]).flatMap((row): ScheduleItem | ScheduleItem[] => {
      if (!validDate(row.businessDate) || weekRange(row.businessDate).start !== before.weekStart)
        fail(400, '班次日期必须位于当前周');
      const startAt = row.startAt || DUTY_START,
        endAt = row.endAt || DUTY_END;
      const previous = row.id === undefined ? undefined : originals.get(row.id);
      const same =
        previous &&
        previous.memberId === row.memberId &&
        previous.businessDate === row.businessDate &&
        previous.startAt === startAt &&
        previous.endAt === endAt;
      if (
        paused.includes(row.businessDate) ||
        (previous && paused.includes(previous.businessDate))
      ) {
        if (!same) fail(409, '该日期已暂停维修，原班次不可调整');
        return [];
      }
      const person = people.find((item) => item.memberId === row.memberId);
      if (person?.homeCampusId !== before.campusId)
        fail(403, '只能安排所属校区的在岗成员，请核对人员');
      if (!same && (startAt !== DUTY_START || endAt !== DUTY_END))
        fail(400, '新班次统一为19:00–21:00');
      if (isDutyExempt(person.memberships || [], row.businessDate))
        fail(400, '部长（含副）及以上不参与值班统计，请移除对应安排');
      if (!canAssignDuty(person.memberships, row.businessDate, before.dutyType))
        fail(
          400,
          `${person.name}无${dutyTypeLabels[before.dutyType]}值班资格。${dutyEligibilityRequirements[before.dutyType]}`
        );
      return {
        id: same ? previous.id : crypto.randomUUID(),
        memberId: row.memberId,
        businessDate: row.businessDate,
        startAt,
        endAt,
        dutyType: before.dutyType,
        source: same ? previous.source : row.source === 'auto' ? 'auto' : 'manual'
      };
    });
    if (new Set(items.map((row) => row.id)).size !== items.length)
      fail(400, '不能重复提交同一班次');
    return [...items, ...preserved];
  }
  function assertNoOverlap(
    items: ReadonlyArray<Pick<ScheduleItem, 'memberId' | 'businessDate' | 'startAt' | 'endAt'>>
  ) {
    for (let i = 0; i < items.length; i++)
      for (let j = 0; j < i; j++) {
        const a = items[i],
          b = items[j];
        if (
          a.memberId === b.memberId &&
          a.businessDate === b.businessDate &&
          a.startAt < b.endAt &&
          b.startAt < a.endAt
        )
          fail(400, '同一成员的班次时间重叠');
      }
  }
  async function rosterSuggestions(actor: StaffAccountDto, input: ScheduleInput) {
    const data = await campusWeekData(actor, input);
    if (input.sourceVersion && input.sourceVersion !== (await tokenDigest(data.snapshot)))
      fail(409, '空闲、人员或班表已变化，请刷新后重新核对');
    const submitted = input.assignments;
    if (submitted !== undefined) {
      if (
        !Array.isArray(submitted) ||
        submitted.length > 600 ||
        submitted.some(
          (row) =>
            !isObject(row) ||
            typeof row.memberId !== 'string' ||
            (row.id !== undefined && typeof row.id !== 'string') ||
            (row.dutyType !== 'repair' && row.dutyType !== 'office') ||
            !validDate(row.businessDate)
        )
      )
        fail(400, '保留班次格式不正确');
      const ids = submitted.flatMap((row) => (row.id ? [row.id] : []));
      if (new Set(ids).size !== ids.length) fail(400, '不能重复提交同一班次');
    }
    const excluded = input.excluded ?? [];
    if (
      !Array.isArray(excluded) ||
      excluded.length > 300 ||
      (excluded as unknown[]).some(
        (row) =>
          !isObject(row) ||
          typeof row.memberId !== 'string' ||
          !validDate(row.businessDate) ||
          weekRange(row.businessDate).start !== data.weekStart ||
          (row.dutyType !== 'repair' && row.dutyType !== 'office')
      )
    )
      fail(400, '排除班次格式不正确');
    const published = data.rosters.flatMap((row) => row.assignments);
    const assignments = [...((submitted as DraftAssignment[] | undefined) ?? published)];
    for (const shift of published) {
      if (data.paused.includes(shift.businessDate) || !dutySelfChange(shift, data.selfChanges))
        continue;
      const explicitlyRemoved = (excluded as DutyAssignmentSummary[]).some(
        (item) =>
          item.memberId === shift.memberId &&
          item.businessDate === shift.businessDate &&
          item.dutyType === shift.dutyType
      );
      if (explicitlyRemoved) continue;
      const existing = assignments.findIndex(
        (item) =>
          item.memberId === shift.memberId &&
          item.businessDate === shift.businessDate &&
          item.dutyType === shift.dutyType &&
          (item.startAt || DUTY_START) === shift.startAt &&
          (item.endAt || DUTY_END) === shift.endAt
      );
      if (assignments.some((item, index) => item.id === shift.id && index !== existing))
        fail(409, '成员自行调班已生效，请刷新后核对调整');
      if (existing < 0) assignments.push(shift);
      else assignments[existing] = shift;
    }
    const kept = data.rosters.flatMap((before) => {
      const values = assignments.filter(
        (row) =>
          row.dutyType === before.dutyType &&
          !data.paused.includes(row.businessDate) &&
          (data.selfChanges.some((change) => change.assignmentId === row.id) ||
            canAssignDuty(
              data.people.find((person) => person.memberId === row.memberId)?.memberships || [],
              row.businessDate,
              before.dutyType
            ))
      );
      const normalized = normalizeWeek(before, values, data.people, data.paused);
      return normalized.map((row, i) => ({
        ...row,
        id: data.paused.includes(row.businessDate)
          ? row.id
          : values[i].id || `retained-${before.dutyType}-${i}-${row.memberId}-${row.businessDate}`,
        campusId: data.campusId
      }));
    });
    assertNoOverlap(kept.filter((row) => !data.paused.includes(row.businessDate)));
    const result = suggestDuties({ ...data, kept, excluded: excluded as DutyAssignmentSummary[] });
    if (!result.optimization.complete) fail(409, result.optimization.reason ?? '');
    return { ...result, sourceVersion: await tokenDigest(data.snapshot) };
  }
  async function publishCampusWeek(
    actor: StaffAccountDto,
    input: ScheduleInput
  ): Promise<Awaited<ReturnType<typeof campusWeek>> & { warnings?: string[] }> {
    const data = await campusWeekData(actor, input);
    const cmd = await command(
      data.context,
      'rosters.campus-week.published',
      input,
      `${data.weekStart}:${data.campusId}`,
      data.rosters,
      null,
      {}
    );
    if (!cmd.record) return campusWeek(actor, input);
    if (input.sourceVersion !== (await tokenDigest(data.snapshot)))
      fail(409, '空闲、人员或班表已变化，请刷新后重新核对');
    if (
      !Array.isArray(input.rosters) ||
      input.rosters.length !== 2 ||
      !input.rosters.every(isObject) ||
      new Set((input.rosters as { dutyType: unknown }[]).map((row) => row.dutyType)).size !== 2
    )
      fail(400, '请同时提交维修和办公班表');
    const weeks = data.rosters.map((before) => {
      const value = (
        input.rosters as { dutyType: unknown; revision: unknown; assignments: unknown }[]
      ).find((row) => row.dutyType === before.dutyType);
      if (!value || value.revision !== before.revision) fail(409, '班表已变化，请刷新');
      return { before, items: normalizeWeek(before, value.assignments, data.people, data.paused) };
    });
    const assignments = weeks.flatMap((row) => row.items);
    const retainedIds = new Set(assignments.map((row) => row.id));
    const replaced = data.selfChanges.filter((change) => !retainedIds.has(change.assignmentId));
    const hasSuggestions = weeks.some(({ before, items }) =>
      items.some(
        (item) => item.source === 'auto' && !before.assignments.some((row) => row.id === item.id)
      )
    );
    const confirmed = input.replacedAssignmentIds;
    if (
      (confirmed !== undefined || (hasSuggestions && replaced.length > 0)) &&
      (!Array.isArray(confirmed) ||
        confirmed.length !== replaced.length ||
        replaced.some((change) => !confirmed.includes(change.assignmentId)))
    )
      fail(409, '即将覆盖的自行调班与确认内容不一致，请刷新后核对班表');
    const activeAssignments = assignments.filter((row) => !data.paused.includes(row.businessDate));
    assertNoOverlap(activeAssignments);
    const loads = dutyWeekLoads(activeAssignments, data.selfChanges);
    const warnings = [];
    for (const person of data.people) {
      const mine = activeAssignments.filter((row) => row.memberId === person.memberId);
      if (
        DUTY_WEEKDAYS.some(
          (weekday) =>
            dutyCandidateTypes(person.memberships, addDays(data.weekStart, weekday - 1)).includes(
              'repair'
            ) && !data.paused.includes(addDays(data.weekStart, weekday - 1))
        ) &&
        (loads.get(person.memberId) ?? 0) > 1
      )
        warnings.push(`${person.name}本周有多次值班`);
      for (const row of mine) {
        if (dutySelfChange(row, data.selfChanges)) continue;
        const label = dutyAvailabilityLabel(person, row, data.campusId, data.weekStart);
        if (label === dutyAvailabilityLabels.conflict || label === dutyAvailabilityLabels.missing)
          warnings.push(`${person.name} · ${row.businessDate} · ${label}`);
      }
    }
    const review = dutyPlanningReview({ ...data, assignments });
    warnings.push(...review.gaps.map((row) => `${row.businessDate}${row.reason}`));
    warnings.push(
      ...review.unassigned.map(
        (row) => `${row.name} · ${dutyTypeLabels[row.dutyType]} · ${row.reason}`
      )
    );
    const days = DUTY_WEEKDAYS.map((weekday) => addDays(data.weekStart, weekday - 1)).filter(
      (day) => !data.paused.includes(day)
    );
    for (const dutyType of ['repair'] as const) {
      const counts = days.map(
        (day) =>
          assignments.filter(
            (row) => row.businessDate === day && (!dutyType || row.dutyType === dutyType)
          ).length
      );
      if (counts.length && Math.max(...counts) - Math.min(...counts) > 2)
        warnings.push(`${dutyTypeLabels[dutyType] || '合计'}每日人数相差超过2人`);
    }
    cmd.record.after = {
      rosters: weeks.map((row) => ({ ...row.before, assignments: row.items })),
      replacedAssignmentIds: replaced.map((change) => change.assignmentId),
      warnings
    };
    await done(
      repository.saveSchedules(
        weeks,
        cmd.record,
        repository.scheduleSnapshotGuard(data.campusId, data.weekStart, data.snapshot),
        data.paused
      ),
      cmd.record
    );
    return { ...(await campusWeek(actor, input)), warnings };
  }
  async function ownAssignment(actor: StaffAccountDto, id: string) {
    const context = await contextFor(actor),
      item = await repository.coverAssignmentById(id);
    if (!item || !item.active) fail(404, '当前班次不存在');
    if (item.memberId !== context.actor.memberId) fail(403, '只能操作本人班次');
    scoped(context, item.campusId);
    assertCoverOffer(item);
    return { context, item };
  }
  function assertCoverOffer(item: { canRequestCover: boolean }) {
    if (!item.canRequestCover) fail(403, '当前任职不符合该班次的调班资格');
  }
  async function assertCanSubmitCover(item: StaffDutyAssignment) {
    const reason = await repository.coverSubmissionBlocker(item);
    if (reason === 'incoming') fail(409, '请先处理收到的调班请求', 'DUTY_COVER_INCOMING');
    if (reason === 'outgoing') fail(409, '班次已有待确认的调班请求', 'DUTY_COVER_PENDING');
  }
  async function coverCandidates(actor: StaffAccountDto, id: string, includeExchanges = false) {
    const { item } = await ownAssignment(actor, id);
    const now = new Date();
    assertCoverDay(item, now);
    await assertCanSubmitCover(item);
    await assertCoverNotPaused(item);
    const { weekEnd } = dutyExchangeWindow(now);
    const [items, exchanges] = await Promise.all([
      repository.takeoverCandidates(item),
      includeExchanges && item.businessDate <= weekEnd
        ? repository.exchangeCandidates(item)
        : Promise.resolve([])
    ]);
    return { items, ...(includeExchanges ? { exchanges } : {}) };
  }
  async function requestCover(actor: StaffAccountDto, id: string, input: ScheduleInput) {
    const context = await contextFor(actor),
      item = await repository.coverAssignmentById(id);
    if (!item) fail(404, '当前班次不存在');
    const result = { id: crypto.randomUUID() },
      note = inputString(input, 'note', 500);
    const cmd = await command(
      context,
      'rosters.cover.requested',
      { ...input, assignmentId: id },
      item.weekId,
      item,
      { exchangeAssignmentId: input.exchangeAssignmentId, toMemberId: input.toMemberId, note },
      result
    );
    if (!cmd.record) return cmd.replay;
    if (!item.active) fail(404, '当前班次不存在');
    if (item.memberId !== context.actor.memberId) fail(403, '只能操作本人班次');
    scoped(context, item.campusId);
    assertCoverOffer(item);
    const now = new Date();
    const exchanging =
      input.exchangeAssignmentId !== undefined || input.exchangeRevision !== undefined;
    assertCoverDay(item, now, exchanging);
    if (input.revision !== item.revision) fail(409, '班次已变化');
    if (!exchanging) {
      const { toMemberId } = input;
      if (typeof toMemberId !== 'string' || !toMemberId || toMemberId === item.memberId)
        fail(400, '请选择顶岗成员');
      await assertCoverNotPaused(item);
      return done(repository.createCover(item, toMemberId, note, cmd.record), cmd.record, () =>
        assertCanSubmitCover(item)
      );
    }
    if (typeof input.exchangeAssignmentId !== 'string' || !Number.isInteger(input.exchangeRevision))
      fail(400, '请选择要调换的班次');
    const target = await repository.assignmentById(input.exchangeAssignmentId);
    if (!target || target.campusId !== item.campusId || target.memberId === item.memberId)
      fail(400, '请选择本校区其他成员的班次');
    if (input.toMemberId !== undefined && input.toMemberId !== target.memberId)
      fail(400, '调换成员与所选班次不一致');
    assertCoverDay(target, now, true);
    if (!target.active || input.exchangeRevision !== target.revision)
      fail(409, '对方班次已变化，请重新选择');
    return done(repository.createCover(item, target, note, cmd.record), cmd.record, () =>
      assertCanSubmitCover(item)
    );
  }
  function assertCoverDay(item: StaffDutyAssignment, now = new Date(), exchanging = false) {
    const { firstDate, weekEnd } = dutyExchangeWindow(now);
    if (item.businessDate < firstDate)
      fail(409, `已过调班期限，须在值班当天 ${DUTY_COVER_CUTOFF}（北京时间）前完成`);
    if (exchanging && item.businessDate > weekEnd) fail(409, '只能调换本周班次');
  }
  async function assertCoverNotPaused(item: StaffDutyAssignment) {
    const days = await repository.serviceDays(item.businessDate, item.businessDate);
    if (days.some((row) => row.campusId === item.campusId && row.paused))
      fail(409, '该日期已暂停维修，原班次不可调岗');
  }
  async function covers(actor: StaffAccountDto) {
    const context = await contextFor(actor),
      rows = await repository.covers(context.actor.memberId),
      { firstDate, weekEnd } = dutyExchangeWindow(),
      items = [];
    for (const row of rows) {
      const item = await repository.assignmentById(row.assignment_id);
      if (!item || !evaluate(context, 'roster.read', { campusId: item.campusId }).allowed) continue;
      const exchangeAssignment = row.exchange_assignment_id
        ? await repository.assignmentById(row.exchange_assignment_id)
        : null;
      if (
        exchangeAssignment &&
        !evaluate(context, 'roster.read', { campusId: exchangeAssignment.campusId }).allowed
      )
        continue;
      const isRecipient = row.to_member_id === context.actor.memberId;
      let status: DutyExchangeStatus = row.status;
      if (row.status === 'pending') {
        if (
          item.businessDate < firstDate ||
          (exchangeAssignment && exchangeAssignment.businessDate < firstDate)
        )
          status = 'expired';
        else if (
          !item.active ||
          item.revision !== row.assignment_revision ||
          item.memberId !== row.from_member_id ||
          (row.exchange_assignment_id &&
            (!exchangeAssignment?.active ||
              exchangeAssignment.revision !== row.exchange_revision ||
              exchangeAssignment.memberId !== row.to_member_id ||
              item.campusId !== exchangeAssignment.campusId ||
              item.businessDate > weekEnd ||
              exchangeAssignment.businessDate > weekEnd))
        )
          status = 'invalidated';
        else if (row.paused) status = 'paused';
        else if (!row.eligible) status = 'invalidated';
      }
      items.push({
        id: row.id,
        status,
        revision: row.revision,
        note: row.note,
        fromName: row.from_name,
        toName: row.to_name,
        toMemberId: row.to_member_id,
        assignment: item,
        exchangeAssignment,
        isRecipient,
        canRespond: isRecipient && status === 'pending',
        canCancel: !isRecipient && status === 'pending'
      });
    }
    return { items };
  }
  async function respondCover(actor: StaffAccountDto, id: string, input: ScheduleInput) {
    const context = await contextFor(actor),
      row = await repository.cover(id);
    if (!row) fail(404, '调换邀请不存在');
    if (
      input.decision !== 'accepted' &&
      input.decision !== 'declined' &&
      input.decision !== 'cancelled'
    )
      fail(400, '调换操作不正确');
    if (
      (input.decision === 'cancelled' ? row.from_member_id : row.to_member_id) !==
      context.actor.memberId
    )
      fail(403, '只有发起人可撤回，受邀人可确认或拒绝');
    const original = await repository.assignmentById(row.assignment_id);
    if (!original) fail(404, '原班次不存在');
    scoped(context, original.campusId);
    const cmd = await command(
      context,
      'rosters.cover.responded',
      { ...input, coverId: id },
      original.weekId,
      row,
      { id, status: input.decision },
      { status: input.decision }
    );
    if (!cmd.record) return cmd.replay;
    if (input.revision !== row.revision || row.status !== 'pending') fail(409, '邀请已变化');
    let accepted: [StaffDutyAssignment, StaffDutyAssignment?] | null = null;
    if (input.decision === 'accepted') {
      const now = new Date();
      if (
        !original.active ||
        original.revision !== row.assignment_revision ||
        original.memberId !== row.from_member_id
      )
        fail(409, '原班次已变化，请重新邀请');
      assertCoverDay(original, now, !!row.exchange_assignment_id);
      accepted = [original];
      if (row.exchange_assignment_id) {
        const other = await repository.assignmentById(row.exchange_assignment_id);
        if (
          !other?.active ||
          other.revision !== row.exchange_revision ||
          other.memberId !== row.to_member_id
        )
          fail(409, '对方班次已变化，请重新邀请');
        if (other.campusId !== original.campusId) fail(409, '只能调换同校区班次');
        assertCoverDay(other, now, true);
        accepted.push(other);
      } else {
        await assertCoverNotPaused(original);
      }
    }
    const changes = accepted ? [{ ...original, memberId: row.to_member_id }] : [];
    if (accepted?.[1]) changes.push({ ...accepted[1], memberId: row.from_member_id });
    cmd.record.after = { id, status: input.decision, changes };
    await done(
      repository.decideCover(row, input.decision, accepted, cmd.record),
      cmd.record,
      async () => {
        if (accepted && (await repository.coverAcceptanceBlocked(row)))
          fail(409, '请先撤回你已发出的冲突请求', 'DUTY_COVER_OUTGOING');
      }
    );
    return { status: input.decision };
  }
  return {
    availability,
    saveAvailability,
    rosterWeek,
    saveRosterWeek,
    rosterMine,
    campusWeek,
    rosterSuggestions,
    publishCampusWeek,
    coverCandidates,
    requestCover,
    covers,
    respondCover
  };
}
