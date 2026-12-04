import type { AttendanceCheckinSource } from '../../../shared/attendance-types.ts';
import type {
  AttendanceMethod,
  AttendanceReportSettings,
  AttendanceType
} from '../../../shared/staff-types.ts';
import type {
  AttendanceEventRecord,
  AttendanceInsert,
  AttendanceRecord,
  MemberRow
} from '../records.ts';

export interface AttendanceEventRow {
  id: string;
  type: AttendanceType;
  policy_code: string;
  policy_version: string;
  rule_snapshot: string;
  campus_id: string | null;
  business_date: string;
  starts_at: string;
  ends_at: string;
  source_ref: string;
  revision: number;
  created_at: string;
}

interface AttendanceTokenRow {
  id: string;
  event_id: string;
  version: number;
  issued_at: string;
  expires_at: string;
}

interface EventWithTokenRow extends AttendanceEventRow {
  token_id: string;
  token_version: number;
  token_expires_at: string;
  issued_by_member_id: string | null;
  issued_by_name: string | null;
}

interface AttendanceRow {
  id: string;
  member_id: string;
  event_id: string;
  dedupe_key: string;
  occurred_at: string;
  recorded_at: string;
  method: AttendanceMethod;
  source_ref: string;
  business_date: string;
  type: AttendanceType;
  campus_id: string | null;
  primary_department_id_snapshot: string | null;
  primary_department_name_snapshot: string | null;
  identity_snapshot: string;
  non_scheduled: number;
  service_paused: number | null;
  revision: number;
  checkin_source: string | null;
}

interface NamedAttendanceRow extends AttendanceRow {
  member_name: string;
  student_id: string | null;
}

interface AttendanceMemberRow {
  memberId: string;
  name: string;
  studentId: string | null;
  homeCampusId: string | null;
  college: string | null;
  major: string | null;
  campuses: string;
}

interface AttendanceExportRow {
  campus_id: string | null;
  campus_name: string | null;
  member_id: string;
  member_name: string;
  student_id: string;
  attendance_count: number;
  primary_department_id_snapshot: string | null;
  primary_department_name_snapshot: string | null;
}

interface ReportSettingsRow {
  count_mode: AttendanceReportSettings['countMode'];
  hours_per_count: number;
  merge_leaders: number;
  revision: number;
}

interface AttendanceFilters {
  memberId?: string;
  businessDate?: string;
  type?: string;
  month?: string;
  departmentId?: string;
  campusId?: string;
  campusIds?: string[];
  after?: { occurredAt: string; id: string };
  includeSource?: boolean;
}

type CreateEventInput = Omit<
  AttendanceEventRecord,
  'id' | 'revision' | 'createdAt' | 'ruleSnapshot' | 'sourceRef'
> & {
  id?: string;
  ruleSnapshot: unknown;
  sourceRef: unknown;
};

interface LiveAttendanceInsert extends AttendanceInsert {
  type: AttendanceType;
  method: AttendanceMethod;
  checkinSource: AttendanceCheckinSource;
  businessDate: string;
  campusId: string | null;
  actorAccount: string;
  authVersion: number;
  tokenId?: string;
  direct: boolean;
  directWithoutRoster: boolean;
  checkInAudit: boolean;
  requestId: string;
  payloadHash: string;
}

import type { AuditRecordInput } from '../records.ts';
import type { CommandRepository } from './commands.ts';
import type { Database } from '../../platform/environment.ts';
import { parseJson } from '../../platform/contracts.ts';
import { nowIso } from '../../platform/time.ts';
import { attendanceCorrections } from '../attendance-corrections.ts';
import { rows, json } from './shared.ts';

export function attendanceDomain({
  db,
  auditStatement,
  commandAuthorization
}: { db: Database } & Pick<CommandRepository, 'auditStatement' | 'commandAuthorization'>) {
  async function createEvent(
    input: CreateEventInput,
    actorMemberId: string,
    auditRecord: AuditRecordInput
  ) {
    if (input.type === 'duty') {
      const existing = await db
        .prepare(
          `SELECT * FROM attendance_events WHERE type='duty' AND business_date=? AND COALESCE(campus_id,'')=COALESCE(?, '') ORDER BY created_at LIMIT 1`
        )
        .bind(input.businessDate, input.campusId || null)
        .first<AttendanceEventRow>();
      if (existing) return event(existing);
    }
    const id = input.id || crypto.randomUUID();
    const at = nowIso();
    const authorization = commandAuthorization(auditRecord);
    const statements = [
      db
        .prepare(
          `INSERT INTO attendance_events(id,type,policy_code,policy_version,rule_snapshot,campus_id,business_date,starts_at,ends_at,source_ref,created_by_member_id,created_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE (?<>'duty' OR NOT EXISTS(SELECT 1 FROM attendance_events WHERE type='duty' AND business_date=? AND COALESCE(campus_id,'')=COALESCE(?,''))) ${authorization.sql}`
        )
        .bind(
          id,
          input.type,
          input.policyCode,
          input.policyVersion,
          json(input.ruleSnapshot, {}),
          input.campusId || null,
          input.businessDate,
          input.startsAt,
          input.endsAt,
          json(input.sourceRef, {}),
          actorMemberId,
          at,
          input.type,
          input.businessDate,
          input.campusId || null,
          ...authorization.args
        )
    ];
    if (auditRecord)
      statements.push(
        auditStatement(
          { ...auditRecord, sourceRef: { module: 'attendance', type: 'event', id } },
          true
        )
      );
    await db.batch(statements);
    return event(
      await db
        .prepare(
          "SELECT * FROM attendance_events WHERE id=? OR (?='duty' AND type='duty' AND business_date=? AND COALESCE(campus_id,'')=COALESCE(?,'')) ORDER BY created_at,id LIMIT 1"
        )
        .bind(id, input.type, input.businessDate, input.campusId || null)
        .first<AttendanceEventRow>()
    );
  }

  async function issueToken(
    eventId: string,
    tokenHash: string,
    expiresAt: string,
    actorMemberId: string,
    revision: number
  ) {
    const at = nowIso();
    const statements = [
      db
        .prepare(
          'UPDATE attendance_tokens SET revoked_at=? WHERE event_id=? AND issued_by_member_id=? AND revoked_at IS NULL AND EXISTS(SELECT 1 FROM attendance_events WHERE id=? AND revision=?)'
        )
        .bind(at, eventId, actorMemberId, eventId, revision),
      db
        .prepare(
          'INSERT INTO attendance_tokens(id,event_id,token_hash,version,issued_at,expires_at,issued_by_member_id,issued_by_name) SELECT ?,?,?,COALESCE((SELECT MAX(version)+1 FROM attendance_tokens WHERE event_id=?),1),?,?,?,(SELECT name FROM members WHERE id=?) WHERE EXISTS(SELECT 1 FROM attendance_events WHERE id=? AND revision=?)'
        )
        .bind(
          crypto.randomUUID(),
          eventId,
          tokenHash,
          eventId,
          at,
          expiresAt,
          actorMemberId,
          actorMemberId,
          eventId,
          revision
        )
    ];
    const result = await db.batch(statements);
    if (!result.at(-1)?.meta?.changes) return null;
    return db
      .prepare(
        'SELECT id,event_id,version,issued_at,expires_at FROM attendance_tokens WHERE token_hash=?'
      )
      .bind(tokenHash)
      .first<AttendanceTokenRow>();
  }

  function event(row: AttendanceEventRow): AttendanceEventRecord;
  function event(row: AttendanceEventRow | null): AttendanceEventRecord | null;
  function event(row: AttendanceEventRow | null): AttendanceEventRecord | null {
    return row
      ? {
          id: row.id,
          type: row.type,
          policyCode: row.policy_code,
          policyVersion: row.policy_version,
          ruleSnapshot: parseJson(row.rule_snapshot, {}),
          campusId: row.campus_id,
          businessDate: row.business_date,
          startsAt: row.starts_at,
          endsAt: row.ends_at,
          sourceRef: parseJson(row.source_ref, {}),
          revision: row.revision,
          createdAt: row.created_at
        }
      : null;
  }

  async function findEventByToken(tokenHash: string) {
    const row = await db
      .prepare(
        `SELECT e.*,t.id AS token_id,t.version AS token_version,t.expires_at AS token_expires_at,t.issued_by_member_id,t.issued_by_name FROM attendance_tokens t JOIN attendance_events e ON e.id=t.event_id
      WHERE t.token_hash=? AND t.revoked_at IS NULL AND t.expires_at>?`
      )
      .bind(tokenHash, nowIso())
      .first<EventWithTokenRow>();
    return row
      ? {
          event: event(row),
          token: {
            id: row.token_id,
            version: row.token_version,
            expiresAt: row.token_expires_at,
            issuerMemberId: row.issued_by_member_id,
            issuerName: row.issued_by_name
          }
        }
      : null;
  }

  async function attendanceEvent(id: string) {
    return event(
      await db
        .prepare('SELECT * FROM attendance_events WHERE id=?')
        .bind(id)
        .first<AttendanceEventRow>()
    );
  }

  async function findAttendanceByDedupe(dedupeKey: string) {
    const row = await db
      .prepare(
        `SELECT ar.*,(SELECT paused FROM service_day_overrides WHERE business_date=e.business_date AND campus_id=e.campus_id) AS service_paused,e.type,e.business_date,e.campus_id FROM attendance_records ar JOIN attendance_events e ON e.id=ar.event_id WHERE ar.dedupe_key=?`
      )
      .bind(dedupeKey)
      .first<AttendanceRow>();
    return row ? attendanceRecord(row) : null;
  }

  function attendanceRecord(row: AttendanceRow): AttendanceRecord;
  function attendanceRecord(row: AttendanceRow | null): AttendanceRecord | null;
  function attendanceRecord(row: AttendanceRow | null): AttendanceRecord | null {
    return row
      ? {
          id: row.id,
          memberId: row.member_id,
          eventId: row.event_id,
          dedupeKey: row.dedupe_key,
          occurredAt: row.occurred_at,
          recordedAt: row.recorded_at,
          method: row.method,
          sourceRef: parseJson(row.source_ref, {}),
          businessDate: row.business_date,
          type: row.type,
          campusId: row.campus_id,
          primaryDepartmentIdSnapshot: row.primary_department_id_snapshot,
          primaryDepartmentNameSnapshot: row.primary_department_name_snapshot,
          identitySnapshot: parseJson(row.identity_snapshot, {}),
          nonScheduled: !!row.non_scheduled,
          servicePaused: !!row.service_paused,
          revision: row.revision
        }
      : null;
  }

  async function insertAttendance(record: LiveAttendanceInsert, presence: boolean) {
    const previousPresence = presence
      ? await db
          .prepare('SELECT state FROM staff_presence WHERE member_id=? AND business_date=?')
          .bind(record.memberId, record.businessDate)
          .first<{ state: string }>()
      : null;
    const authGuard =
      "EXISTS(SELECT 1 FROM staff_accounts sa JOIN members m ON m.id=sa.member_id WHERE sa.account=? AND sa.auth_version=? AND sa.status='enabled' AND m.status='active')";
    const guard = record.tokenId
      ? ` WHERE EXISTS(SELECT 1 FROM attendance_tokens t JOIN attendance_events e ON e.id=t.event_id WHERE t.id=? AND t.revoked_at IS NULL AND julianday(t.expires_at)>julianday(?) AND julianday(e.starts_at)<=julianday(?) AND julianday(e.ends_at)>=julianday(?)) AND ${authGuard}`
      : record.direct
        ? ` WHERE ${authGuard} AND EXISTS(SELECT 1 FROM attendance_events e WHERE e.id=? AND julianday(e.starts_at)<=julianday(?) AND julianday(e.ends_at)>=julianday(?)) AND (?=1 OR EXISTS(SELECT 1 FROM duty_assignments da WHERE da.active=1 AND da.member_id=? AND da.business_date=? AND da.campus_id=? AND da.duty_type='office'))`
        : '';
    const guardArgs = record.tokenId
      ? [
          record.tokenId,
          record.recordedAt,
          record.recordedAt,
          record.recordedAt,
          record.actorAccount,
          record.authVersion
        ]
      : record.direct
        ? [
            record.actorAccount,
            record.authVersion,
            record.eventId,
            record.recordedAt,
            record.recordedAt,
            record.directWithoutRoster ? 1 : 0,
            record.memberId,
            record.businessDate,
            record.campusId
          ]
        : [];
    const statements = [
      db
        .prepare(
          `INSERT INTO attendance_records(id,member_id,event_id,dedupe_key,occurred_at,recorded_at,method,source_ref,primary_department_id_snapshot,primary_department_name_snapshot,identity_snapshot,non_scheduled,checkin_source)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?${guard}`
        )
        .bind(
          record.id,
          record.memberId,
          record.eventId,
          record.dedupeKey,
          record.occurredAt,
          record.recordedAt,
          record.method,
          json(record.sourceRef, {}),
          record.departmentId || null,
          record.departmentName || null,
          json(record.identitySnapshot, {}),
          record.nonScheduled ? 1 : 0,
          json(record.checkinSource, {}),
          ...guardArgs
        )
    ];
    if (presence) {
      statements.push(
        db
          .prepare(
            `INSERT INTO staff_presence(member_id,business_date,campus_id,state,revision,updated_at) SELECT ?,?,?,?,0,? WHERE EXISTS(SELECT 1 FROM attendance_records WHERE id=?)
        ON CONFLICT(member_id,business_date) DO UPDATE SET campus_id=excluded.campus_id,state='available',revision=staff_presence.revision+1,updated_at=excluded.updated_at`
          )
          .bind(
            record.memberId,
            record.businessDate,
            record.campusId,
            'available',
            record.recordedAt,
            record.id
          )
      );
      statements.push(
        db
          .prepare(
            `INSERT INTO presence_events(id,member_id,business_date,from_state,to_state,occurred_at,actor_member_id,actor_account)
        SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM attendance_records WHERE id=?)`
          )
          .bind(
            crypto.randomUUID(),
            record.memberId,
            record.businessDate,
            previousPresence?.state || null,
            'available',
            record.recordedAt,
            record.memberId,
            record.actorAccount || null,
            record.id
          )
      );
    }
    if (record.checkInAudit) {
      statements.push(
        db
          .prepare(
            `INSERT INTO audit_events(id,actor_member_id,actor_account,action,source_ref,after_json,request_id,occurred_at)
        SELECT ?,?,?,'attendance.checked_in',?,?,?,? WHERE EXISTS(SELECT 1 FROM attendance_records WHERE id=?)`
          )
          .bind(
            crypto.randomUUID(),
            record.memberId,
            record.actorAccount,
            json({ module: 'attendance', type: 'record', id: record.id }, {}),
            json({ eventId: record.eventId, occurredAt: record.occurredAt }, {}),
            record.requestId || null,
            record.recordedAt,
            record.id
          )
      );
      if (record.requestId)
        statements.push(
          db
            .prepare(
              `UPDATE operation_receipts SET result_status='success',resource_ref=?,result_json=?
        WHERE actor_member_id=? AND action='attendance.checkin' AND request_id=? AND payload_hash=? AND EXISTS(SELECT 1 FROM attendance_records WHERE id=?)`
            )
            .bind(
              json({ module: 'attendance', type: 'record', id: record.id }, {}),
              json({ ...record, checkinSource: undefined }, {}),
              record.memberId,
              record.requestId,
              record.payloadHash,
              record.id
            )
        );
    }
    try {
      const result = await db.batch(statements);
      return result[0]?.meta?.changes
        ? attendanceRecord(
            await db
              .prepare(
                `SELECT ar.*,(SELECT paused FROM service_day_overrides s WHERE s.business_date=e.business_date AND s.campus_id=e.campus_id) AS service_paused,e.type,e.business_date,e.campus_id FROM attendance_records ar JOIN attendance_events e ON e.id=ar.event_id WHERE ar.id=?`
              )
              .bind(record.id)
              .first<AttendanceRow>()
          )
        : null;
    } catch (error) {
      if (error instanceof Error && error.message.includes('attendance_records.dedupe_key'))
        return null;
      throw error;
    }
  }

  async function listAttendance(filters: AttendanceFilters = {}) {
    const conditions = [],
      args = [];
    if (filters.memberId) {
      conditions.push('ar.member_id=?');
      args.push(filters.memberId);
    }
    if (filters.businessDate) {
      conditions.push('e.business_date=?');
      args.push(filters.businessDate);
    }
    if (filters.type) {
      conditions.push('e.type=?');
      args.push(filters.type);
    }
    if (filters.month) {
      conditions.push("e.business_date>=? AND e.business_date<date(?,'+1 month')");
      args.push(`${filters.month}-01`, `${filters.month}-01`);
    }
    if (filters.departmentId) {
      conditions.push('ar.primary_department_id_snapshot=?');
      args.push(filters.departmentId);
    }
    if (filters.campusId) {
      conditions.push('e.campus_id=?');
      args.push(filters.campusId);
    }
    if (filters.campusIds?.length) {
      conditions.push(`e.campus_id IN (${filters.campusIds.map(() => '?').join(',')})`);
      args.push(...filters.campusIds);
    }
    if (filters.after) {
      conditions.push('(ar.occurred_at<? OR (ar.occurred_at=? AND ar.id<?))');
      args.push(filters.after.occurredAt, filters.after.occurredAt, filters.after.id);
    }
    const result = await db
      .prepare(
        `SELECT ar.*,(SELECT paused FROM service_day_overrides s WHERE s.business_date=e.business_date AND s.campus_id=e.campus_id) AS service_paused,e.type,e.business_date,e.campus_id FROM attendance_records ar JOIN attendance_events e ON e.id=ar.event_id
      ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY ar.occurred_at DESC,ar.id DESC LIMIT 101`
      )
      .bind(...args)
      .all<AttendanceRow>();
    return rows(result).map((row) => ({
      ...attendanceRecord(row),
      ...(filters.includeSource
        ? { checkinSource: parseJson<AttendanceCheckinSource>(row.checkin_source, {}) }
        : {})
    }));
  }

  async function attendanceById(id: string) {
    return attendanceRecord(
      await db
        .prepare(
          'SELECT ar.*,(SELECT paused FROM service_day_overrides s WHERE s.business_date=e.business_date AND s.campus_id=e.campus_id) AS service_paused,e.type,e.business_date,e.campus_id FROM attendance_records ar JOIN attendance_events e ON e.id=ar.event_id WHERE ar.id=?'
        )
        .bind(id)
        .first<AttendanceRow>()
    );
  }

  async function attendanceOptions(filters: { businessDate: string; campusId: string; q: string }) {
    const result = await db.batch([
      db
        .prepare(
          'SELECT * FROM attendance_events WHERE business_date=? AND campus_id=? ORDER BY starts_at,id LIMIT 101'
        )
        .bind(filters.businessDate, filters.campusId),
      db
        .prepare(
          `SELECT m.*,mm.department_id,d.name AS department_name FROM members m LEFT JOIN member_department_memberships mm ON mm.member_id=m.id
        AND mm.is_primary=1 AND mm.effective_from<=? AND (mm.effective_to IS NULL OR mm.effective_to>?) LEFT JOIN departments d ON d.id=mm.department_id
        WHERE ?<>'' AND (instr(m.name,?)>0 OR instr(COALESCE(m.student_id,''),?)>0) ORDER BY m.name,m.id LIMIT 51`
        )
        .bind(filters.businessDate, filters.businessDate, filters.q, filters.q, filters.q)
    ]);
    return {
      events: (rows(result[0]) as AttendanceEventRow[]).map((row) => event(row)),
      members: (
        rows(result[1]) as (MemberRow & {
          department_id: string | null;
          department_name: string | null;
        })[]
      ).map((row) => ({
        memberId: row.id,
        name: row.name,
        studentId: row.student_id,
        departmentId: row.department_id,
        departmentName: row.department_name
      }))
    };
  }

  async function attendanceExport(
    filters: {
      month?: string;
      nextMonth?: string;
      campusIds?: string[];
      memberId?: string;
      departmentId?: string;
    } = {}
  ) {
    const conditions = [
      "e.type='duty'",
      'NOT EXISTS(SELECT 1 FROM service_day_overrides s WHERE s.business_date=e.business_date AND s.campus_id=e.campus_id AND s.paused=1)'
    ];
    const args = [];
    if (filters.month) {
      conditions.push('e.business_date>=? AND e.business_date<?');
      args.push(`${filters.month}-01`, filters.nextMonth);
    }
    if (filters.campusIds?.length) {
      conditions.push(`e.campus_id IN (${filters.campusIds.map(() => '?').join(',')})`);
      args.push(...filters.campusIds);
    }
    if (filters.memberId) {
      conditions.push('ar.member_id=?');
      args.push(filters.memberId);
    }
    if (filters.departmentId) {
      conditions.push('ar.primary_department_id_snapshot=?');
      args.push(filters.departmentId);
    }
    const result = await db
      .prepare(
        `SELECT e.campus_id,c.name AS campus_name,ar.member_id,
      COALESCE(json_extract(ar.identity_snapshot,'$.name'),m.name) AS member_name,
      COALESCE(json_extract(ar.identity_snapshot,'$.studentId'),m.student_id,'') AS student_id,
      ar.primary_department_id_snapshot,ar.primary_department_name_snapshot,
      COUNT(DISTINCT e.business_date) AS attendance_count
      FROM attendance_records ar JOIN attendance_events e ON e.id=ar.event_id
      JOIN members m ON m.id=ar.member_id LEFT JOIN campuses c ON c.id=e.campus_id
      WHERE ${conditions.join(' AND ')}
      GROUP BY e.campus_id,c.name,ar.member_id,member_name,student_id,ar.primary_department_id_snapshot,ar.primary_department_name_snapshot
      ORDER BY c.name,member_name,ar.member_id`
      )
      .bind(...args)
      .all<AttendanceExportRow>();
    return rows(result).map((row) => ({
      campusId: row.campus_id || '',
      campus: row.campus_name || row.campus_id || '',
      memberId: row.member_id,
      memberName: row.member_name || '',
      studentId: row.student_id || '',
      attendanceCount: Number(row.attendance_count || 0),
      departmentId: row.primary_department_id_snapshot || '',
      department: row.primary_department_name_snapshot || ''
    }));
  }

  async function weeklyAttendanceData(
    start: string,
    end: string,
    memberId?: string,
    campusId?: string,
    directoryCampuses?: string[]
  ) {
    const person = memberId ? [memberId] : [];
    const campus = campusId ? [campusId] : [];
    const result = await db.batch([
      db
        .prepare(
          `SELECT ar.*,(SELECT paused FROM service_day_overrides s WHERE s.business_date=e.business_date AND s.campus_id=e.campus_id) AS service_paused,e.type,e.business_date,e.campus_id,m.name AS member_name,m.student_id FROM attendance_records ar JOIN attendance_events e ON e.id=ar.event_id JOIN members m ON m.id=ar.member_id
        WHERE e.type='duty' AND e.business_date BETWEEN ? AND ?${memberId ? ' AND ar.member_id=?' : ''}${campusId ? ' AND e.campus_id=?' : ''} ORDER BY ar.occurred_at,ar.id`
        )
        .bind(start, end, ...person, ...campus),
      directoryCampuses
        ? db
            .prepare(
              `SELECT id AS memberId,name,student_id AS studentId,home_campus_id AS homeCampusId,college,major,'[]' AS campuses
         FROM members WHERE home_campus_id IN (SELECT value FROM json_each(?))${memberId ? ' AND id=?' : ''}`
            )
            .bind(JSON.stringify(directoryCampuses), ...person)
        : db
            .prepare(
              `SELECT m.id AS memberId,m.name,m.student_id AS studentId,m.home_campus_id AS homeCampusId,m.college,m.major,(SELECT json_group_array(DISTINCT g.campus) FROM staff_accounts a JOIN staff_campus_grants g ON g.account=a.account WHERE a.member_id=m.id) AS campuses FROM members m
        WHERE ${memberId ? 'm.id=? AND ' : ''}${campusId ? 'm.home_campus_id=? AND ' : ''}(EXISTS(SELECT 1 FROM member_department_memberships mm WHERE mm.member_id=m.id AND mm.effective_from<=? AND (mm.effective_to IS NULL OR mm.effective_to>?))
          OR EXISTS(SELECT 1 FROM member_roles mr WHERE mr.member_id=m.id AND mr.effective_from<=? AND (mr.effective_to IS NULL OR mr.effective_to>?))
          OR EXISTS(SELECT 1 FROM attendance_records ar JOIN attendance_events e ON e.id=ar.event_id
            WHERE ar.member_id=m.id AND e.type='duty' AND e.business_date BETWEEN ? AND ?))`
            )
            .bind(...person, ...campus, end, start, end, start, start, end)
    ]);
    return {
      records: (rows(result[0]) as NamedAttendanceRow[]).map((row) => ({
        ...attendanceRecord(row),
        checkinSource: parseJson<AttendanceCheckinSource>(row.checkin_source, {}),
        memberName: row.member_name,
        studentId: row.student_id
      })),
      members: (rows(result[1]) as AttendanceMemberRow[]).map((row) => ({
        ...row,
        campuses: parseJson<string[]>(row.campuses, [])
      }))
    };
  }

  async function dutyAttendanceDay(day: string, campusId: string) {
    const result = await db
      .prepare(
        `SELECT ar.*,(SELECT paused FROM service_day_overrides s WHERE s.business_date=e.business_date AND s.campus_id=e.campus_id) AS service_paused,e.type,e.business_date,e.campus_id,m.name AS member_name,m.student_id
        FROM attendance_records ar JOIN attendance_events e ON e.id=ar.event_id JOIN members m ON m.id=ar.member_id
        WHERE e.type='duty' AND e.business_date=? AND e.campus_id=? ORDER BY ar.occurred_at,ar.id`
      )
      .bind(day, campusId)
      .all<NamedAttendanceRow>();
    return {
      records: rows(result).map((row) => ({
        ...attendanceRecord(row),
        checkinSource: parseJson<AttendanceCheckinSource>(row.checkin_source, {}),
        memberName: row.member_name,
        studentId: row.student_id
      }))
    };
  }

  async function attendanceReportSettings() {
    const row = await db
      .prepare('SELECT * FROM attendance_report_settings WHERE id=1')
      .first<ReportSettingsRow>();
    if (!row) throw new Error('Missing attendance report settings');
    return {
      countMode: row.count_mode,
      hoursPerCount: row.hours_per_count,
      mergeLeaders: true,
      revision: row.revision
    };
  }

  async function updateAttendanceReportSettings(
    input: AttendanceReportSettings,
    auditRecord: AuditRecordInput
  ) {
    const authorization = commandAuthorization(auditRecord);
    const result = await db.batch([
      db
        .prepare(
          `UPDATE attendance_report_settings SET count_mode=?,hours_per_count=?,merge_leaders=?,
        revision=revision+1,updated_at=?,updated_by=? WHERE id=1 AND revision=? ${authorization.sql}`
        )
        .bind(
          input.countMode,
          input.hoursPerCount,
          Number(input.mergeLeaders),
          nowIso(),
          auditRecord.actorAccount,
          input.revision,
          ...authorization.args
        ),
      auditStatement(auditRecord, true)
    ]);
    return result[0]?.meta?.changes ? attendanceReportSettings() : null;
  }

  const { attendanceCorrectionFingerprint, correctAttendance } = attendanceCorrections(db, {
    auditStatement,
    commandAuthorization
  });
  return {
    createEvent,
    issueToken,
    event,
    findEventByToken,
    attendanceEvent,
    findAttendanceByDedupe,
    insertAttendance,
    listAttendance,
    attendanceById,
    attendanceOptions,
    attendanceExport,
    weeklyAttendanceData,
    dutyAttendanceDay,
    attendanceReportSettings,
    updateAttendanceReportSettings,
    attendanceCorrectionFingerprint,
    correctAttendance
  };
}
