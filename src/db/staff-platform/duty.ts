import type { DutyAssignmentRow } from './shared.ts';
import type { Database } from '../../platform/environment.ts';
import type { AttendanceMonthCounts } from '../../../shared/attendance-types.ts';
import { rows, assignment } from './shared.ts';

// A publication must use the same personnel, availability, pauses and existing
// assignments that were checked by the service, including other campuses.
const scheduleSnapshotSql = `WITH params AS (SELECT ? campus,? week), access_rows AS MATERIALIZED (
  SELECT account,campus FROM staff_access_campuses
), people AS (
  SELECT s.member_id FROM access_rows g JOIN staff_accounts s ON s.account=g.account
  WHERE g.campus=(SELECT name FROM campuses WHERE id=(SELECT campus FROM params))
), shifts AS (SELECT * FROM duty_assignments WHERE business_date BETWEEN (SELECT week FROM params) AND date((SELECT week FROM params),'+6 day') AND (campus_id=(SELECT campus FROM params) OR member_id IN people))
SELECT json_object(
 'weeks',(SELECT json_group_array(json_array(id,revision)) FROM (SELECT * FROM roster_weeks WHERE campus_id=(SELECT campus FROM params) AND week_start=(SELECT week FROM params) ORDER BY id)),
 'members',(SELECT json_group_array(json_array(m.id,m.revision,m.home_campus_id,m.status,s.account,s.auth_version)) FROM members m JOIN staff_accounts s ON s.member_id=m.id WHERE m.id IN people ORDER BY m.id),
 'posts',(SELECT json_group_array(json_array(id,revision)) FROM (SELECT * FROM member_department_memberships WHERE member_id IN people ORDER BY id)),
 'departments',(SELECT json_group_array(json_array(id,revision,enabled)) FROM (SELECT * FROM departments ORDER BY id)),
 'access',(SELECT json_group_array(json_array(account,campus)) FROM (SELECT account,campus FROM access_rows WHERE account IN (SELECT account FROM staff_accounts WHERE member_id IN people) ORDER BY account,campus)),
 'availability',(SELECT json_group_array(json_array(member_id,duty_type,week_start,revision)) FROM (SELECT * FROM member_availability WHERE member_id IN people AND week_start IN ('',(SELECT week FROM params)) ORDER BY member_id,duty_type,week_start)),
 'shifts',(SELECT json_group_array(json_array(id,revision,active)) FROM (SELECT * FROM shifts ORDER BY id)),
 'pauses',(SELECT json_group_array(json_array(campus_id,business_date,revision,paused)) FROM (SELECT * FROM service_day_overrides s WHERE business_date BETWEEN (SELECT week FROM params) AND date((SELECT week FROM params),'+6 day') AND (campus_id=(SELECT campus FROM params) OR EXISTS(SELECT 1 FROM shifts a WHERE a.active=1 AND a.campus_id=s.campus_id AND a.business_date=s.business_date)) ORDER BY campus_id,business_date))
) snapshot`;

export function dutyRepository({ db }: { db: Database }) {
  const scheduleSnapshot = async (campus: string, week: string) => {
    const snapshot = (
      await db.prepare(scheduleSnapshotSql).bind(campus, week).first<{ snapshot: string }>()
    )?.snapshot;
    if (snapshot == null) throw new Error('Missing schedule snapshot');
    return snapshot;
  };
  async function dutyDay(day: string, campus: string, end = day, memberId?: string) {
    const result = await db.batch<
      DutyAssignmentRow & { student_id: string | null; member_status: 'active' | 'inactive' }
    >([
      db
        .prepare(
          `SELECT da.*,m.name member_name,m.student_id,c.name campus_name,m.status member_status
        FROM duty_assignments da JOIN members m ON m.id=da.member_id JOIN campuses c ON c.id=da.campus_id
        WHERE da.active=1 AND da.business_date BETWEEN ? AND ? AND da.campus_id=?${memberId ? ' AND da.member_id=?' : ''} ORDER BY m.name,da.business_date,da.start_at,da.id`
        )
        .bind(day, end, campus, ...(memberId ? [memberId] : []))
    ]);
    return {
      assignments: rows(result[0]).map((row) => ({
        ...assignment(row),
        studentId: row.student_id || '',
        memberStatus: row.member_status
      }))
    };
  }
  async function publishedRepairWeeks(
    first: string,
    last: string,
    campuses: string[],
    unassignedMember?: string
  ) {
    return rows(
      await db
        .prepare(
          `SELECT w.campus_id AS campusId,w.week_start AS weekStart FROM roster_weeks w
      WHERE w.duty_type='repair' AND w.published_at IS NOT NULL AND w.week_start BETWEEN ? AND ?
        AND w.campus_id IN (SELECT value FROM json_each(?))
        AND (SELECT COUNT(*) FROM service_day_overrides s WHERE s.campus_id=w.campus_id
          AND s.business_date BETWEEN w.week_start AND date(w.week_start,'+3 days') AND s.paused=1)<4
        ${
          unassignedMember
            ? `AND w.campus_id=(SELECT home_campus_id FROM members WHERE id=?)
          AND NOT EXISTS (SELECT 1 FROM duty_assignments a WHERE a.member_id=? AND a.campus_id=w.campus_id
            AND a.active=1 AND a.business_date BETWEEN w.week_start AND date(w.week_start,'+6 days'))
          AND NOT EXISTS (SELECT 1 FROM attendance_records ar JOIN attendance_events e ON e.id=ar.event_id
            WHERE ar.member_id=? AND e.campus_id=w.campus_id AND e.type='duty'
            AND e.business_date BETWEEN w.week_start AND date(w.week_start,'+6 days')
            AND NOT EXISTS (SELECT 1 FROM service_day_overrides s WHERE s.campus_id=e.campus_id AND s.business_date=e.business_date AND s.paused=1))`
            : ''
        }`
        )
        .bind(
          first,
          last,
          JSON.stringify(campuses),
          ...(unassignedMember ? [unassignedMember, unassignedMember, unassignedMember] : [])
        )
        .all<{ campusId: string; weekStart: string }>()
    );
  }
  async function attendanceRecordDepartments(memberId: string, campusId: string, today: string) {
    return rows(
      await db
        .prepare(
          `SELECT DISTINCT ar.primary_department_id_snapshot AS departmentId
      FROM attendance_records ar JOIN attendance_events e ON e.id=ar.event_id
      WHERE ar.member_id=? AND e.campus_id=? AND e.type='duty' AND e.business_date<=?
      AND ar.primary_department_id_snapshot IS NOT NULL`
        )
        .bind(memberId, campusId, today)
        .all<{ departmentId: string }>()
    );
  }
  async function attendanceMonths(
    memberId: string,
    campusId: string,
    today: string,
    now: string,
    departments: string[]
  ) {
    return rows(
      await db
        .prepare(
          `WITH facts(day, shift_end, signed) AS (
      SELECT business_date,end_at,0 FROM duty_assignments
      WHERE member_id=? AND campus_id=? AND active=1 AND business_date<=?
      UNION ALL
      SELECT e.business_date,NULL,1 FROM attendance_records ar JOIN attendance_events e ON e.id=ar.event_id
      WHERE ar.member_id=? AND e.campus_id=? AND e.type='duty' AND e.business_date<=?
      AND (ar.primary_department_id_snapshot IS NULL OR ar.primary_department_id_snapshot IN (SELECT value FROM json_each(?)))
    ), days AS (SELECT day,MAX(shift_end) AS shift_end,MAX(signed) AS signed FROM facts GROUP BY day)
    SELECT substr(day,1,7) AS month,COUNT(shift_end) AS expected,SUM(signed) AS arrived,
      SUM(CASE WHEN signed=0 AND julianday(day||'T'||shift_end||':00+08:00')<=julianday(?) THEN 1 ELSE 0 END) AS absent,
      SUM(CASE WHEN signed=1 AND shift_end IS NULL THEN 1 ELSE 0 END) AS support
    FROM days WHERE NOT EXISTS (SELECT 1 FROM service_day_overrides s WHERE s.campus_id=? AND s.business_date=day AND s.paused=1)
    GROUP BY month ORDER BY month DESC`
        )
        .bind(
          memberId,
          campusId,
          today,
          memberId,
          campusId,
          today,
          JSON.stringify(departments),
          now,
          campusId
        )
        .all<AttendanceMonthCounts>()
    );
  }
  async function ownVolunteerStart(memberId: string) {
    return (
      (
        await db
          .prepare(
            `SELECT MIN(day) day FROM (
      SELECT e.business_date day FROM attendance_records ar JOIN attendance_events e ON e.id=ar.event_id WHERE ar.member_id=? AND e.type='duty'
      UNION ALL SELECT effective_from FROM member_department_memberships WHERE member_id=?)`
          )
          .bind(memberId, memberId)
          .first<{ day: string | null }>()
      )?.day ?? null
    );
  }
  return {
    scheduleSnapshot,
    dutyDay,
    publishedRepairWeeks,
    attendanceRecordDepartments,
    attendanceMonths,
    ownVolunteerStart,
    scheduleSnapshotGuard: (campus: string, week: string, snapshot: string) => ({
      sql: `(${scheduleSnapshotSql})=?`,
      args: [campus, week, snapshot]
    })
  };
}
