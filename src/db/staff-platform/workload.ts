import type { Database } from '../../platform/environment.ts';
import type { MemberRepairDto } from '../../../shared/appointment-types.ts';
import { rows } from './shared.ts';

function firstHandledSql(campus?: string) {
  return `
        WITH requested AS (SELECT value AS member_id FROM json_each(?)),
        handled AS MATERIALIZED (
          SELECT actor_member_id AS member_id,
            json_extract(source_ref,'$.id') AS appointment_id, occurred_at AS handled_at
          FROM audit_events
          WHERE actor_member_id IS NOT NULL AND actor_member_id IN (SELECT member_id FROM requested)
            AND action IN ('repairs.started','repairs.transferred')
            AND json_extract(source_ref,'$.module')='repairs'
            AND json_extract(source_ref,'$.type')='appointment'
            AND json_extract(source_ref,'$.id') IS NOT NULL
            AND julianday(occurred_at)<=julianday(?)
            ${campus ? "AND EXISTS (SELECT 1 FROM appointments a WHERE a.id=json_extract(source_ref,'$.id') AND a.campus=?)" : ''}
        ), known AS (
          SELECT member_id,appointment_id,handled_at FROM handled
          UNION ALL
          SELECT s.member_id,a.id,a.started_at
          FROM staff_accounts s JOIN appointments a INDEXED BY idx_appointments_assigned ON a.assigned_to=s.account
          WHERE s.member_id IN (SELECT member_id FROM requested)
            AND a.started_at IS NOT NULL AND julianday(a.started_at)<=julianday(?)
            ${campus ? 'AND a.campus=?' : ''}
            AND NOT EXISTS (
              SELECT 1 FROM handled h WHERE h.member_id=s.member_id AND h.appointment_id=a.id
            )
        ), first_handled AS (
          SELECT member_id,appointment_id,MIN(julianday(handled_at)) AS handled_at
          FROM known GROUP BY member_id,appointment_id
        )`;
}

export function workloadRepository({ db }: { db: Database }) {
  function handlingArgs(memberIds: readonly string[], asOf: string, campus?: string) {
    const scope = campus ? [campus] : [];
    return [JSON.stringify(memberIds), asOf, ...scope, asOf, ...scope];
  }
  async function memberRepairMonths(memberId: string, asOf: string, campus: string) {
    return rows(
      await db
        .prepare(
          `${firstHandledSql(campus)}
      SELECT strftime('%Y-%m',handled_at,'+8 hours') AS month,COUNT(*) AS orders
      FROM first_handled GROUP BY month ORDER BY month DESC`
        )
        .bind(...handlingArgs([memberId], asOf, campus))
        .all<{ month: string; orders: number }>()
    );
  }
  async function memberRepairWorkload(
    memberIds: readonly string[],
    monthStart: string,
    asOf: string,
    { campus, monthEnd }: { campus?: string; monthEnd?: string } = {}
  ) {
    if (!memberIds.length) return [];
    return rows(
      await db
        .prepare(
          `${firstHandledSql(campus)}
        SELECT requested.member_id AS memberId,
          COUNT(first_handled.appointment_id) AS total,
          COALESCE(SUM(first_handled.handled_at>=julianday(?)${monthEnd ? ' AND first_handled.handled_at<julianday(?)' : ''}),0) AS monthly
        FROM requested LEFT JOIN first_handled USING(member_id)
        GROUP BY requested.member_id
      `
        )
        .bind(...handlingArgs(memberIds, asOf, campus), monthStart, ...(monthEnd ? [monthEnd] : []))
        .all<{ memberId: string; total: number; monthly: number }>()
    );
  }
  async function memberRepairs(
    memberId: string,
    asOf: string,
    campuses: string[],
    month: string,
    cursor: string
  ) {
    const limit = 20;
    const args = [...handlingArgs([memberId], asOf), ...campuses];
    const where = [`a.campus IN (${campuses.map(() => '?').join(',')})`];
    if (month) {
      where.push("strftime('%Y-%m',h.handled_at,'+8 hours')=?");
      args.push(month);
    }
    if (cursor) {
      where.push(`(h.handled_at,h.appointment_id) <
        (SELECT handled_at,appointment_id FROM first_handled WHERE appointment_id=?)`);
      args.push(cursor);
    }
    // Start with this member's deduplicated IDs, even on large campuses.
    const page = rows(
      await db
        .prepare(
          `${firstHandledSql()}
      SELECT a.id, strftime('%Y-%m-%dT%H:%M:%fZ',h.handled_at) AS handledAt,
        a.campus,a.brand,a.device_model AS deviceModel,a.device_type AS deviceType,
        a.fault_type AS faultType,a.status,a.outcome
      FROM first_handled h CROSS JOIN appointments a ON a.id=h.appointment_id
      WHERE ${where.join(' AND ')}
      ORDER BY h.handled_at DESC,h.appointment_id DESC LIMIT ?`
        )
        .bind(...args, limit + 1)
        .all<MemberRepairDto>()
    );
    return {
      items: page.slice(0, limit),
      nextCursor: page.length > limit ? page[limit - 1].id : null
    };
  }
  return { memberRepairWorkload, memberRepairMonths, memberRepairs };
}
