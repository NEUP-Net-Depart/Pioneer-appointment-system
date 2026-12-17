import type { D1Result } from '@cloudflare/workers-types';
import type {
  AvailabilityWindow,
  DutyExchangeCandidate,
  DutySelfChange,
  DutyType,
  StaffRole
} from '../../../shared/staff-types.ts';
import type { CommandRecord, SqlGuard, MemberRow } from '../records.ts';
import type { DutyAssignmentRow, MembershipRow, StaffDutyAssignment } from './shared.ts';
import type { CommandRepository } from './commands.ts';
import type { Database } from '../../platform/environment.ts';
import { addDays, dateKey } from '../../platform/time.ts';
import { dutyWindow, dutyExchangeWindow } from '../../../shared/duty.ts';
import { leadershipPositions } from '../../../shared/staff-organization.ts';
import { rows, assignment, membership } from './shared.ts';
import { parseJson } from '../../platform/contracts.ts';
import { activeRetiredElderSql, campusArraySql } from '../staff-access.ts';

interface RosterWeekRow {
  id: string;
  revision: number;
  published_at: string | null;
}

export interface RosterWeekRecord {
  id: string;
  weekStart: string;
  campusId: string;
  dutyType: DutyType;
  revision: number;
  publishedAt: string | null;
  assignments: StaffDutyAssignment[];
}

export type ScheduleItem = Pick<
  StaffDutyAssignment,
  'id' | 'memberId' | 'dutyType' | 'businessDate' | 'startAt' | 'endAt' | 'source'
>;

interface ScheduleChange {
  before: RosterWeekRecord;
  items: ScheduleItem[];
}

interface SchedulePerson {
  memberId: string;
  name: string;
  studentId: string | null;
  homeCampusId: string;
  account: string;
  authVersion: number;
}

interface AvailabilityRow {
  member_id: string;
  duty_type: DutyType;
  week_start: string;
  windows: string;
  revision: number;
  updated_at: string;
}

interface ScheduleHistoryRow {
  action: string;
  actor_account: string | null;
  occurred_at: string;
  before_json: string | null;
  after_json: string | null;
}

type CoverDecision = 'accepted' | 'declined' | 'cancelled';

interface CoverRow {
  id: string;
  assignment_id: string;
  exchange_assignment_id: string | null;
  from_member_id: string;
  to_member_id: string;
  assignment_revision: number;
  exchange_revision: number | null;
  status: 'pending' | CoverDecision;
  note: string;
  revision: number;
}

interface CoverInvitationRow extends CoverRow {
  from_name: string;
  to_name: string;
  paused: number;
  eligible: number;
}

interface RosterMemberRow
  extends Pick<MemberRow, 'id' | 'name' | 'student_id' | 'status' | 'home_campus_id'> {
  enabled: number | null;
  role: StaffRole | null;
  campuses: string;
}

interface RosterMemberFact {
  memberId: string;
  name: string;
  studentId: string | null;
  role: StaffRole | null;
  active: boolean;
  unactivatedHomeCampusId: string | null;
  campuses: string[];
  assignments: StaffDutyAssignment[];
  departmentNames: string[];
  memberships: ReturnType<typeof membership>[];
}

const pausedShift = (alias: string) =>
  `EXISTS(SELECT 1 FROM service_day_overrides s WHERE s.campus_id=${alias}.campus_id AND s.business_date=${alias}.business_date AND s.paused=1)`;

function coverMemberGuard(shift: string, member = `${shift}.member_id`) {
  const campus = `${shift}.campus_id`,
    day = `${shift}.business_date`,
    type = `${shift}.duty_type`;
  const posts = `SELECT 1 FROM member_department_memberships mm JOIN departments d ON d.id=mm.department_id
    WHERE mm.member_id=m.id AND d.enabled=1`;
  const effective = (date: string) =>
    `(mm.effective_from<=${date} AND (mm.effective_to IS NULL OR mm.effective_to>${date}))`;
  return `EXISTS(SELECT 1 FROM members m JOIN staff_accounts s ON s.member_id=m.id
    WHERE m.id=${member} AND m.home_campus_id=${campus} AND m.status='active' AND s.role<>'superadmin'
      AND NOT ${activeRetiredElderSql('m.id')}
      AND (SELECT name FROM campuses WHERE id=m.home_campus_id) IN (SELECT value FROM json_each(${campusArraySql('s')}))
      AND NOT EXISTS(${posts} AND (${effective(day)} OR ${effective('bounds.today')}) AND mm.position_code IN (SELECT value FROM json_each(bounds.leaders)))
      AND EXISTS(${posts} AND ${effective(day)} AND mm.position_code='member' AND (
        (${type}='repair' AND d.code='hardware' AND (mm.assignment_type='exchange' OR (mm.assignment_type='primary' AND mm.is_primary=1)))
        OR (${type}='office' AND mm.assignment_type='maintenance_affairs')
      )))`;
}

const currentShift = (alias: string) =>
  `${alias}.active=1 AND ${alias}.business_date BETWEEN bounds.first_day AND bounds.week_end`;
const swappableShift = (alias: string) => `${currentShift(alias)} AND NOT ${pausedShift(alias)}`;

const pendingPair = (join = '') => `FROM roster_covers r
  JOIN duty_assignments offered ON offered.id=r.assignment_id AND offered.member_id=r.from_member_id AND offered.revision=r.assignment_revision
  JOIN duty_assignments requested ON requested.id=r.exchange_assignment_id AND requested.member_id=r.to_member_id AND requested.revision=r.exchange_revision
  ${join}
  WHERE r.status='pending' AND offered.campus_id=requested.campus_id
  AND ${currentShift('offered')} AND ${currentShift('requested')}`;
const pausedPair = `(${pausedShift('offered')} OR ${pausedShift('requested')})`;

const shiftTimeOverlap = (first: string, second: string) =>
  `${first}.business_date=${second}.business_date AND ${first}.start_at<${second}.end_at AND ${second}.start_at<${first}.end_at`;

const noCoverConflict = (shift: string, receiverId: string, receiverShiftId?: string) =>
  `NOT EXISTS(SELECT 1 FROM duty_assignments occupied
    WHERE occupied.member_id=${receiverId} AND ${shiftTimeOverlap('occupied', shift)}
    AND occupied.active=1 AND occupied.id NOT IN (${shift}.id${receiverShiftId ? `,${receiverShiftId}` : ''}) AND NOT ${pausedShift('occupied')})`;

const eligiblePair = (original: string, target: string) => `
  ${coverMemberGuard(original)}
  AND ${coverMemberGuard(original, `${target}.member_id`)}
  AND ${coverMemberGuard(target, `${original}.member_id`)}
  AND ${noCoverConflict(original, `${target}.member_id`, `${target}.id`)} AND ${noCoverConflict(target, `${original}.member_id`, `${original}.id`)}`;

const eligiblePendingPair = `NOT ${pausedPair} AND ${eligiblePair('offered', 'requested')}`;
const pendingExchange = (join?: string) => `${pendingPair(join)} AND ${eligiblePendingPair}`;
const boundsSql = 'SELECT ? first_day,? week_end,? week_start,? leaders,? today';
const pendingTakeoverRow = (join = '') => `FROM roster_covers r
  JOIN duty_assignments offered ON offered.id=r.assignment_id AND offered.member_id=r.from_member_id AND offered.revision=r.assignment_revision
  ${join}
  WHERE r.status='pending' AND r.exchange_assignment_id IS NULL
  AND offered.active=1 AND offered.business_date>=bounds.first_day`;

const eligibleTakeover = (receiverId: string) => `NOT ${pausedShift('offered')}
  AND ${coverMemberGuard('offered')}
  AND ${coverMemberGuard('offered', receiverId)}
  AND ${noCoverConflict('offered', receiverId)}`;
const eligiblePendingTakeover = eligibleTakeover('r.to_member_id');
const pendingTakeover = (join?: string) =>
  `${pendingTakeoverRow(join)} AND ${eligiblePendingTakeover}`;
const takeoverShift = (receiver: string) => `FROM duty_assignments offered
  JOIN roster_weeks week ON week.id=offered.week_id AND week.published_at IS NOT NULL
  CROSS JOIN (${boundsSql}) bounds ${receiver}
  WHERE offered.id=? AND offered.revision=? AND offered.member_id=?
  AND offered.active=1 AND offered.business_date>=bounds.first_day
  AND receiver.id<>offered.member_id AND ${eligibleTakeover('receiver.id')}`;
const takeoverWriteShift = takeoverShift('CROSS JOIN (SELECT ? AS id) receiver');

const exchangePair = `FROM duty_assignments original
  JOIN roster_weeks original_week ON original_week.id=original.week_id AND original_week.published_at IS NOT NULL
  JOIN roster_weeks target_week ON target_week.campus_id=original.campus_id AND target_week.week_start=original_week.week_start AND target_week.published_at IS NOT NULL
  JOIN duty_assignments target ON target.week_id=target_week.id AND target.campus_id=original.campus_id
  CROSS JOIN (${boundsSql}) bounds
  WHERE original.id=? AND original.revision=? AND original.member_id=?
  AND original_week.week_start=bounds.week_start AND original.member_id<>target.member_id
  AND ${swappableShift('original')} AND ${swappableShift('target')}
  AND ${eligiblePair('original', 'target')}`;

const coverActorJoin = 'CROSS JOIN bounds CROSS JOIN actor';
const hasPendingCover = (filter: string, actor?: string) => `EXISTS(
  ${actor ? `WITH bounds AS (${boundsSql}), actor AS (${actor})` : ''}
  SELECT 1 ${pendingExchange(coverActorJoin)} AND (${filter})
  UNION ALL SELECT 1 ${pendingTakeover(coverActorJoin)} AND (${filter}))`;
const coverSubmissionActor = 'SELECT ? member_id, ? shift_id';
const ownIncoming = 'r.to_member_id=actor.member_id';
const sameOutgoing = 'r.from_member_id=actor.member_id AND r.assignment_id=actor.shift_id';
const conflictingOutgoing = hasPendingCover(
  `r.from_member_id=actor.member_id AND (
    r.assignment_id IN (actor.original_id,actor.target_id) OR
    r.exchange_assignment_id IN (actor.original_id,actor.target_id) OR
    EXISTS(SELECT 1 FROM duty_assignments current JOIN duty_assignments incoming
      ON incoming.id=actor.original_id AND current.id=r.exchange_assignment_id
      WHERE ${shiftTimeOverlap('current', 'incoming')}) OR
    EXISTS(SELECT 1 FROM duty_assignments incoming JOIN duty_assignments returned
      ON incoming.id=actor.original_id AND returned.id=actor.target_id
      WHERE incoming.member_id=r.to_member_id AND ${shiftTimeOverlap('offered', 'returned')}))`,
  'SELECT ? member_id, ? original_id, ? target_id'
);

function exchangeBounds() {
  const now = new Date();
  const { firstDate, weekEnd, weekStart } = dutyExchangeWindow(now);
  return [firstDate, weekEnd, weekStart, JSON.stringify(leadershipPositions), dateKey(now)];
}

function exchangeArgs(original: StaffDutyAssignment) {
  return [...exchangeBounds(), original.id, original.revision, original.memberId];
}

export function scheduleRepository({
  db,
  writeCommand: write
}: { db: Database } & Pick<CommandRepository, 'writeCommand'>) {
  const list = async <T>(sql: string, ...args: (string | number | null)[]) =>
    rows(
      await db
        .prepare(sql)
        .bind(...args)
        .all<T>()
    );
  const shifts = `SELECT da.*,m.name AS member_name,m.home_campus_id,c.name AS campus_name FROM duty_assignments da JOIN members m ON m.id=da.member_id JOIN campuses c ON c.id=da.campus_id`;
  const coverShifts = `SELECT da.*, ${coverMemberGuard('da')} AS can_request_cover
    FROM (${shifts}) da CROSS JOIN (${boundsSql}) bounds`;
  type CoverShiftRow = DutyAssignmentRow & { can_request_cover: number };
  const coverAssignment = (row: CoverShiftRow) => ({
    ...assignment(row),
    canRequestCover: Boolean(row.can_request_cover)
  });
  async function scheduleWeek(
    week: string,
    campus: string,
    type: DutyType
  ): Promise<RosterWeekRecord> {
    const row = await db
      .prepare('SELECT * FROM roster_weeks WHERE week_start=? AND campus_id=? AND duty_type=?')
      .bind(week, campus, type)
      .first<RosterWeekRow>();
    return {
      id: row?.id || `week-${week}-${campus}-${type}`,
      weekStart: week,
      campusId: campus,
      dutyType: type,
      revision: row?.revision ?? -1,
      publishedAt: row?.published_at || null,
      assignments: row
        ? (
            await list<DutyAssignmentRow>(
              `${shifts} WHERE da.week_id=? AND da.active=1 ORDER BY da.business_date,da.start_at,m.name,da.id`,
              row.id
            )
          ).map(assignment)
        : []
    };
  }
  async function acceptedDutyChanges(
    assignments: StaffDutyAssignment[]
  ): Promise<DutySelfChange[]> {
    if (!assignments.length) return [];
    const history = await list<{
      coverId: string;
      assignmentId: string;
      kind: DutySelfChange['kind'];
      previousMemberId: string;
      previousName: string;
      memberId: string;
      revision: number;
      partnerId: string | null;
      partnerRevision: number | null;
      decidedAt: string;
    }>(
      `WITH ids AS (
         SELECT a.id FROM duty_assignments a JOIN roster_weeks w ON w.id=a.week_id
         WHERE (w.campus_id,w.week_start) IN (SELECT campus_id,week_start FROM roster_weeks WHERE id=?)
       ), changes AS (
         SELECT id AS coverId, assignment_id AS assignmentId, assignment_revision AS revision,
           CASE WHEN exchange_assignment_id IS NULL THEN 'cover' ELSE 'exchange' END AS kind,
           from_member_id AS previousMemberId, to_member_id AS memberId, decided_at AS decidedAt,
           exchange_assignment_id AS partnerId, exchange_revision AS partnerRevision
         FROM roster_covers WHERE status='accepted' AND assignment_id IN ids
         UNION ALL
         SELECT id,exchange_assignment_id,exchange_revision,'exchange',to_member_id,from_member_id,decided_at,
           assignment_id,assignment_revision
         FROM roster_covers WHERE status='accepted' AND exchange_assignment_id IN ids
       ) SELECT changes.*, m.name AS previousName FROM changes JOIN members m ON m.id=previousMemberId`,
      assignments[0].weekId
    );
    const byVersion = new Map(
      history.map((entry) => [`${entry.assignmentId}:${entry.revision + 1}`, entry])
    );
    const changes: DutySelfChange[] = [];
    for (const shift of assignments) {
      const latest = byVersion.get(`${shift.id}:${shift.revision}`);
      if (!latest || latest.memberId !== shift.memberId) continue;
      let planningMemberId = shift.memberId;
      let planningName = shift.memberName;
      let step: typeof latest | undefined = latest;
      const visited = new Set<string>();
      while (step && step.memberId === planningMemberId && !visited.has(step.coverId)) {
        visited.add(step.coverId);
        if (step.kind === 'cover') {
          planningMemberId = step.previousMemberId;
          planningName = step.previousName;
          step = byVersion.get(`${step.assignmentId}:${step.revision}`);
        } else {
          step = byVersion.get(`${step.partnerId}:${step.partnerRevision}`);
        }
      }
      changes.push({
        coverId: latest.coverId,
        assignmentId: shift.id,
        memberId: shift.memberId,
        kind: latest.kind,
        previousMemberId: latest.previousMemberId,
        previousName: latest.previousName,
        decidedAt: latest.decidedAt,
        businessDate: shift.businessDate,
        dutyType: shift.dutyType,
        planningMemberId,
        planningName,
        hasPriorChanges: latest.revision > 0
      });
    }
    return changes;
  }
  async function assignmentById(id: string) {
    const row = await db.prepare(`${shifts} WHERE da.id=?`).bind(id).first<DutyAssignmentRow>();
    return row ? assignment(row) : null;
  }
  async function coverAssignmentById(id: string) {
    const row = await db
      .prepare(`${coverShifts} WHERE da.id=?`)
      .bind(...exchangeBounds(), id)
      .first<CoverShiftRow>();
    return row ? coverAssignment(row) : null;
  }
  async function listAssignments(memberId: string, week: string) {
    return (
      await list<CoverShiftRow>(
        `${coverShifts} WHERE da.active=1 AND da.member_id=? AND NOT ${pausedShift('da')} AND da.business_date BETWEEN ? AND date(?,'+6 day') ORDER BY da.business_date,da.start_at,da.id`,
        ...exchangeBounds(),
        memberId,
        week,
        week
      )
    ).map(coverAssignment);
  }
  async function upcomingAssignments(memberId: string, day: string) {
    return (
      await list<CoverShiftRow>(
        `${coverShifts} WHERE da.active=1 AND da.member_id=? AND da.business_date>=?
      AND NOT ${pausedShift('da')}
      ORDER BY da.business_date,da.start_at,da.id LIMIT 30`,
        ...exchangeBounds(),
        memberId,
        day
      )
    ).map(coverAssignment);
  }
  async function schedulePeople(campus: string | null) {
    return list<SchedulePerson>(
      `SELECT m.id AS memberId,m.name,m.student_id AS studentId,m.home_campus_id AS homeCampusId,s.account,s.auth_version AS authVersion FROM members m JOIN staff_accounts s ON s.member_id=m.id
      WHERE m.status='active' AND NOT ${activeRetiredElderSql('m.id')}
      AND m.home_campus_id=? AND EXISTS(SELECT 1 FROM staff_access_campuses g JOIN campuses c ON c.name=g.campus WHERE g.account=s.account AND c.id=m.home_campus_id) ORDER BY m.name,m.id`,
      campus
    );
  }
  async function availabilityRows(memberIds: readonly string[], week: string) {
    return (
      await list<AvailabilityRow>(
        `SELECT * FROM member_availability WHERE member_id IN (SELECT value FROM json_each(?)) AND week_start IN ('',?)`,
        JSON.stringify(memberIds),
        week
      )
    ).map((row) => ({
      memberId: row.member_id,
      dutyType: row.duty_type,
      weekStart: row.week_start,
      windows: parseJson<AvailabilityWindow[] | null>(row.windows, []),
      revision: row.revision,
      updatedAt: row.updated_at
    }));
  }
  async function scheduleHistory(id: string) {
    return (
      await list<ScheduleHistoryRow>(
        "SELECT action,actor_account,occurred_at,before_json,after_json FROM audit_events WHERE json_extract(source_ref,'$.module')='rosters' AND (json_extract(source_ref,'$.id')=? OR (action='rosters.model.migrated' AND json_extract(source_ref,'$.type')='duty_assignments' AND json_extract(before_json,'$.id') IN (SELECT id FROM duty_assignments WHERE week_id=?)) OR (action='rosters.campus-week.published' AND EXISTS(SELECT 1 FROM json_each(after_json,'$.rosters') r WHERE json_extract(r.value,'$.id')=?))) ORDER BY occurred_at DESC,rowid DESC",
        id,
        id,
        id
      )
    ).map((row) => ({
      action: row.action,
      actorAccount: row.actor_account,
      occurredAt: row.occurred_at,
      before: parseJson(row.before_json, null),
      after: parseJson(row.after_json, null)
    }));
  }
  function scheduleStatements(
    before: RosterWeekRecord,
    items: ScheduleItem[],
    record: CommandRecord,
    gate: string,
    marker: string
  ) {
    const ids = JSON.stringify(items.map((row) => row.id));
    return [
      db
        .prepare(
          `INSERT INTO roster_weeks(id,week_start,campus_id,duty_type,revision,published_at,updated_at,updated_by) SELECT ?,?,?,?,?,?,?,? WHERE ${gate}
        ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,published_at=excluded.published_at,updated_at=excluded.updated_at,updated_by=excluded.updated_by`
        )
        .bind(
          before.id,
          before.weekStart,
          before.campusId,
          before.dutyType,
          before.revision + 1,
          record.at,
          record.at,
          record.actorAccount,
          marker
        ),
      db
        .prepare(
          `UPDATE duty_assignments SET active=0,revision=revision+1,updated_at=? WHERE week_id=? AND active=1 AND id NOT IN (SELECT value FROM json_each(?)) AND ${gate}`
        )
        .bind(record.at, before.id, ids, marker),
      ...items
        .filter((item) => !before.assignments.some((old) => old.id === item.id))
        .map((item) =>
          db
            .prepare(
              `INSERT INTO duty_assignments(id,week_id,member_id,business_date,campus_id,duty_type,start_at,end_at,created_at,updated_at,assignment_source)
        SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${gate}`
            )
            .bind(
              item.id,
              before.id,
              item.memberId,
              item.businessDate,
              before.campusId,
              before.dutyType,
              item.startAt,
              item.endAt,
              record.at,
              record.at,
              item.source,
              marker
            )
        ),
      db
        .prepare(
          `UPDATE roster_covers SET status='cancelled',decided_at=?,revision=revision+1 WHERE status='pending' AND exchange_assignment_id IS NOT NULL AND (assignment_id IN (SELECT id FROM duty_assignments WHERE week_id=? AND active=0) OR exchange_assignment_id IN (SELECT id FROM duty_assignments WHERE week_id=? AND active=0)) AND ${gate}`
        )
        .bind(record.at, before.id, before.id, marker)
    ];
  }
  async function saveSchedules(
    weeks: ScheduleChange[],
    record: CommandRecord,
    snapshotGuard?: SqlGuard,
    paused: string[] = []
  ) {
    const items = weeks.flatMap(({ before, items }) =>
      items.map((row) => ({ ...row, campusId: before.campusId }))
    );
    const activeItems = items.filter((row) => !paused.includes(row.businessDate));
    const values = JSON.stringify(activeItems),
      weekIds = JSON.stringify(weeks.map((row) => row.before.id));
    const guard = `NOT EXISTS(SELECT 1 FROM json_each(?) n WHERE COALESCE((SELECT revision FROM roster_weeks WHERE id=json_extract(n.value,'$.id')),-1)<>json_extract(n.value,'$.revision'))
      AND NOT EXISTS(SELECT 1 FROM json_each(?) n WHERE NOT EXISTS(SELECT 1 FROM members m JOIN staff_accounts s ON s.member_id=m.id JOIN staff_access_campuses g ON g.account=s.account
        WHERE m.id=json_extract(n.value,'$.memberId') AND m.home_campus_id=json_extract(n.value,'$.campusId') AND m.status='active' AND NOT ${activeRetiredElderSql('m.id')} AND g.campus=(SELECT name FROM campuses WHERE id=m.home_campus_id)))
      AND NOT EXISTS(SELECT 1 FROM json_each(?) n JOIN duty_assignments a ON a.member_id=json_extract(n.value,'$.memberId') AND a.active=1 AND NOT ${pausedShift('a')} AND a.week_id NOT IN (SELECT value FROM json_each(?))
        AND a.business_date=json_extract(n.value,'$.businessDate') AND a.start_at<json_extract(n.value,'$.endAt') AND json_extract(n.value,'$.startAt')<a.end_at)
      ${snapshotGuard ? `AND (${snapshotGuard.sql})` : ''}`;
    return write(
      record,
      guard,
      [
        JSON.stringify(weeks.map((row) => ({ id: row.before.id, revision: row.before.revision }))),
        values,
        values,
        weekIds,
        ...(snapshotGuard?.args || [])
      ],
      (gate, marker) => [
        ...weeks.flatMap(({ before, items }) =>
          scheduleStatements(before, items, record, gate, marker)
        ),
        ...[...new Set(activeItems.map((row) => row.businessDate))].map((day) =>
          db
            .prepare(
              `INSERT INTO attendance_events(id,type,policy_code,policy_version,rule_snapshot,campus_id,business_date,starts_at,ends_at,source_ref,created_by_member_id,created_at)
        SELECT ?,'duty','duty.v1','1.0.0','{"timezone":"Asia/Shanghai"}',?,?,?,?,?,?,? WHERE ${gate}
        AND NOT EXISTS(SELECT 1 FROM attendance_events WHERE type='duty' AND campus_id=? AND business_date=?)`
            )
            .bind(
              crypto.randomUUID(),
              weeks[0].before.campusId,
              day,
              ...Object.values(dutyWindow(day)),
              JSON.stringify({
                module: 'rosters',
                type: 'day',
                id: `${weeks[0].before.campusId}:${day}`
              }),
              record.actorMemberId,
              record.at,
              marker,
              weeks[0].before.campusId,
              day
            )
        )
      ]
    );
  }
  async function saveAvailability(
    memberId: string,
    type: DutyType,
    week: string,
    input: { revision: number; windows: AvailabilityWindow[] | null },
    record: CommandRecord
  ) {
    return write(
      record,
      `COALESCE((SELECT revision FROM member_availability WHERE member_id=? AND week_start=? ORDER BY updated_at DESC,duty_type DESC LIMIT 1),-1)=?
      AND COALESCE((SELECT duty_type FROM member_availability WHERE member_id=? AND week_start=? ORDER BY updated_at DESC,duty_type DESC LIMIT 1),'repair')=?`,
      [memberId, week, input.revision, memberId, week, type],
      (gate, marker) => [
        db
          .prepare(
            `INSERT INTO member_availability(member_id,duty_type,week_start,windows,revision,updated_at) SELECT ?,?,?,?,?,? WHERE ${gate}
        ON CONFLICT(member_id,duty_type,week_start) DO UPDATE SET windows=excluded.windows,revision=excluded.revision,updated_at=excluded.updated_at`
          )
          .bind(
            memberId,
            type,
            week,
            JSON.stringify(input.windows),
            input.revision + 1,
            record.at,
            marker
          )
      ]
    );
  }
  async function covers(memberId: string) {
    return list<CoverInvitationRow>(
      `WITH bounds AS (${boundsSql})
      SELECT invitation.*,f.name AS from_name,t.name AS to_name,
      EXISTS(SELECT 1 FROM duty_assignments a WHERE a.id IN (invitation.assignment_id,invitation.exchange_assignment_id) AND ${pausedShift('a')}) AS paused,
      CASE WHEN invitation.status<>'pending' THEN 0
        WHEN invitation.exchange_assignment_id IS NULL THEN EXISTS(SELECT 1 ${pendingTakeover('CROSS JOIN bounds')} AND r.id=invitation.id)
        ELSE EXISTS(SELECT 1 ${pendingExchange('CROSS JOIN bounds')} AND r.id=invitation.id) END AS eligible
      FROM roster_covers invitation JOIN members f ON f.id=invitation.from_member_id JOIN members t ON t.id=invitation.to_member_id
      WHERE invitation.from_member_id=? OR invitation.to_member_id=? ORDER BY invitation.created_at DESC,invitation.rowid DESC`,
      ...exchangeBounds(),
      memberId,
      memberId
    );
  }
  async function cover(id: string) {
    return db.prepare('SELECT * FROM roster_covers WHERE id=?').bind(id).first<CoverRow>();
  }
  async function coverSubmissionBlocker(item: StaffDutyAssignment) {
    const result = await db
      .prepare(
        `WITH bounds AS (${boundsSql}), actor AS (${coverSubmissionActor})
        SELECT CASE
          WHEN ${hasPendingCover(ownIncoming)} THEN 'incoming'
          WHEN ${hasPendingCover(sameOutgoing)} THEN 'outgoing'
        END AS reason`
      )
      .bind(...exchangeBounds(), item.memberId, item.id)
      .first<{ reason: 'incoming' | 'outgoing' | null }>();
    return result?.reason;
  }
  function coverAcceptanceArgs(cover: CoverRow) {
    return [
      ...exchangeBounds(),
      cover.to_member_id,
      cover.assignment_id,
      cover.exchange_assignment_id
    ];
  }
  async function coverAcceptanceBlocked(cover: CoverRow) {
    const result = await db
      .prepare(`SELECT ${conflictingOutgoing} AS blocked`)
      .bind(...coverAcceptanceArgs(cover))
      .first<{ blocked: number }>();
    return Boolean(result?.blocked);
  }
  async function takeoverCandidates(original: StaffDutyAssignment) {
    return list<{ memberId: string; name: string; studentId: string | null }>(
      `SELECT receiver.id AS memberId,receiver.name,receiver.student_id AS studentId
        ${takeoverShift('JOIN members receiver ON receiver.home_campus_id=offered.campus_id')}
        ORDER BY receiver.name,receiver.id`,
      ...exchangeArgs(original)
    );
  }
  async function exchangeCandidates(original: StaffDutyAssignment) {
    return list<DutyExchangeCandidate>(
      `SELECT target.id,(SELECT name FROM members WHERE id=target.member_id) AS memberName,
        target.business_date AS businessDate,target.duty_type AS dutyType,
        target.start_at AS startAt,target.end_at AS endAt,target.revision
        ${exchangePair} ORDER BY target.business_date,target.start_at,memberName,target.id`,
      ...exchangeArgs(original)
    );
  }
  async function createCover(
    item: StaffDutyAssignment,
    recipient: string | StaffDutyAssignment,
    note: string,
    record: CommandRecord & { result: { id: string } }
  ) {
    const bounds = exchangeBounds();
    const target = typeof recipient === 'string' ? null : recipient;
    const toMemberId = typeof recipient === 'string' ? recipient : recipient.memberId;
    const shiftGuard = target
      ? `${exchangePair} AND target.id=? AND target.revision=? AND target.member_id=?`
      : takeoverWriteShift;
    const shiftArgs = target
      ? [...exchangeArgs(item), target.id, target.revision, target.memberId]
      : [...bounds, toMemberId, item.id, item.revision, item.memberId];
    const actorArgs = [...bounds, item.memberId, item.id];
    return write(
      record,
      `EXISTS(SELECT 1 ${shiftGuard})
       AND NOT ${hasPendingCover(`${ownIncoming} OR (${sameOutgoing})`, coverSubmissionActor)}`,
      [...shiftArgs, ...actorArgs],
      (gate, marker) => [
        db
          .prepare(
            `WITH bounds AS (${boundsSql})
             UPDATE roster_covers SET status='cancelled',revision=revision+1,decided_at=?
             WHERE id IN (SELECT r.id ${pendingPair('CROSS JOIN bounds')} AND NOT (${eligiblePendingPair})
             AND r.assignment_id=? AND r.from_member_id=?
             UNION ALL SELECT r.id ${pendingTakeoverRow('CROSS JOIN bounds')} AND NOT (${eligiblePendingTakeover})
             AND r.assignment_id=? AND r.from_member_id=?) AND ${gate}`
          )
          .bind(...bounds, record.at, item.id, item.memberId, item.id, item.memberId, marker),
        db
          .prepare(
            `INSERT INTO roster_covers(id,assignment_id,exchange_assignment_id,from_member_id,to_member_id,assignment_revision,exchange_revision,status,note,created_at)
             SELECT ?,?,?,?,?,?,?,'pending',?,? WHERE ${gate}`
          )
          .bind(
            record.result.id,
            item.id,
            target?.id ?? null,
            item.memberId,
            toMemberId,
            item.revision,
            target?.revision ?? null,
            note,
            record.at,
            marker
          )
      ]
    );
  }
  async function decideCover(
    cover: CoverRow,
    decision: CoverDecision,
    accepted: [StaffDutyAssignment, StaffDutyAssignment?] | null,
    record: CommandRecord
  ) {
    const [original, target] = accepted ?? [];
    const changes = original ? [{ ...original, memberId: cover.to_member_id }] : [];
    if (target) changes.push({ ...target, memberId: cover.from_member_id });
    const guard = `EXISTS(SELECT 1 FROM roster_covers WHERE id=? AND revision=? AND status='pending'
      AND assignment_id=? AND exchange_assignment_id IS ? AND from_member_id=? AND to_member_id=?
      AND assignment_revision=? AND exchange_revision IS ?)`;
    const assignmentGuard = original
      ? target
        ? ` AND EXISTS(SELECT 1 ${exchangePair} AND target.id=? AND target.revision=? AND target.member_id=?)`
        : ` AND EXISTS(SELECT 1 ${takeoverWriteShift})`
      : '';
    const assignmentArgs = original
      ? target
        ? [...exchangeArgs(original), target.id, target.revision, target.memberId]
        : [
            ...exchangeBounds(),
            cover.to_member_id,
            original.id,
            original.revision,
            original.memberId
          ]
      : [];
    return write(
      record,
      `${guard}${assignmentGuard}${original ? ` AND NOT ${conflictingOutgoing}` : ''}`,
      [
        cover.id,
        cover.revision,
        cover.assignment_id,
        cover.exchange_assignment_id,
        cover.from_member_id,
        cover.to_member_id,
        cover.assignment_revision,
        cover.exchange_revision,
        ...assignmentArgs,
        ...(original ? coverAcceptanceArgs(cover) : [])
      ],
      (gate, marker) => [
        ...changes.map((item) =>
          db
            .prepare(
              `UPDATE duty_assignments SET member_id=?,assignment_source='manual',revision=revision+1,updated_at=? WHERE id=? AND ${gate}`
            )
            .bind(item.memberId, record.at, item.id, marker)
        ),
        ...[...new Set(changes.map((item) => item.weekId))].map((id) =>
          db
            .prepare(
              `UPDATE roster_weeks SET revision=revision+1,updated_at=? WHERE id=? AND ${gate}`
            )
            .bind(record.at, id, marker)
        ),
        db
          .prepare(
            `UPDATE roster_covers SET status=?,revision=revision+1,decided_at=? WHERE id=? AND ${gate}`
          )
          .bind(decision, record.at, cover.id, marker)
      ]
    );
  }
  async function pendingCoverDates(memberId: string) {
    const dates = await list<{ day: string }>(
      `WITH bounds AS (${boundsSql})
       SELECT min(offered.business_date,requested.business_date) AS day
       ${pendingExchange('CROSS JOIN bounds')} AND r.to_member_id=?
       UNION ALL SELECT offered.business_date AS day ${pendingTakeover('CROSS JOIN bounds')} AND r.to_member_id=?`,
      ...exchangeBounds(),
      memberId,
      memberId
    );
    return dates.map(({ day }) => day);
  }
  async function rosterMemberFacts(
    memberIds: readonly string[],
    weekStart: string,
    end = addDays(weekStart, 6),
    { includeCampuses = true }: { includeCampuses?: boolean } = {}
  ) {
    const facts = new Map<string, RosterMemberFact>();
    const campuses = includeCampuses
      ? `CASE WHEN m.status='active' AND sa.account IS NOT NULL THEN ${campusArraySql('sa')} ELSE '[]' END`
      : "'[]'";
    for (let offset = 0; offset < memberIds.length; offset += 80) {
      const ids = memberIds.slice(offset, offset + 80),
        placeholders = ids.map(() => '?').join(',');
      const [members, shifts, posts] = await db.batch([
        db
          .prepare(
            `SELECT m.id,m.name,m.student_id,m.status,m.home_campus_id,
          CASE WHEN sa.account IS NOT NULL THEN m.status='active' END AS enabled,
          sa.role,${campuses} AS campuses
          FROM members m LEFT JOIN staff_accounts sa ON sa.member_id=m.id WHERE m.id IN (${placeholders})`
          )
          .bind(...ids),
        db
          .prepare(
            `SELECT da.* FROM duty_assignments da WHERE da.active=1
          AND da.member_id IN (${placeholders}) AND da.business_date>=? AND da.business_date<=?`
          )
          .bind(...ids, weekStart, end),
        db
          .prepare(
            `SELECT mm.*,d.name AS department_name,d.code AS department_code,d.kind AS organization_kind,d.enabled AS department_enabled FROM member_department_memberships mm JOIN departments d ON d.id=mm.department_id
          WHERE mm.member_id IN (${placeholders}) AND mm.effective_from<=? AND (mm.effective_to IS NULL OR mm.effective_to>?) ORDER BY mm.is_primary DESC,d.name`
          )
          .bind(...ids, end, weekStart)
      ]);
      for (const row of rows(members as D1Result<RosterMemberRow>))
        facts.set(row.id, {
          memberId: row.id,
          name: row.name,
          studentId: row.student_id,
          role: row.role,
          active: row.status === 'active' && !!row.enabled,
          unactivatedHomeCampusId:
            row.status === 'active' && row.enabled === null ? row.home_campus_id : null,
          campuses: parseJson<string[]>(row.campuses, []),
          assignments: [],
          departmentNames: [],
          memberships: []
        });
      for (const row of rows(shifts as D1Result<DutyAssignmentRow>))
        facts.get(row.member_id)?.assignments.push(assignment(row));
      for (const row of rows(posts as D1Result<MembershipRow & { department_name: string }>)) {
        const fact = facts.get(row.member_id);
        if (fact) {
          fact.memberships.push(membership(row));
          if (!fact.departmentNames.includes(row.department_name))
            fact.departmentNames.push(row.department_name);
        }
      }
    }
    return [...facts.values()];
  }

  return {
    scheduleWeek,
    acceptedDutyChanges,
    assignmentById,
    coverAssignmentById,
    listAssignments,
    upcomingAssignments,
    schedulePeople,
    attendanceCorrectionPeople: (memberId?: string) =>
      list<{ memberId: string; name: string; studentId: string | null }>(
        `SELECT m.id AS memberId,m.name,m.student_id AS studentId FROM members m
         WHERE m.status='active' AND EXISTS (SELECT 1 FROM staff_accounts account WHERE account.member_id=m.id)
         ${memberId ? 'AND m.id=?' : 'ORDER BY m.name,m.id'}`,
        ...(memberId ? [memberId] : [])
      ),
    availabilityRows,
    scheduleHistory,
    saveSchedules,
    saveAvailability,
    covers,
    cover,
    coverSubmissionBlocker,
    coverAcceptanceBlocked,
    takeoverCandidates,
    exchangeCandidates,
    createCover,
    decideCover,
    pendingCoverDates,
    rosterMemberFacts
  };
}
