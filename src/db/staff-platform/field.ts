import type { Database } from '../../platform/environment.ts';
import type { AttendanceEventRow } from './attendance.ts';
import type { AttendanceEventRecord } from '../records.ts';
import type { PolicyContext } from '../../modules/authorization/types.ts';
import type { membersDomain } from './members.ts';

interface OrganizationRow {
  id: string;
  code: string;
  name: string;
  enabled: number;
  revision: number;
}

type MemberReader = Pick<
  ReturnType<typeof membersDomain>,
  'accountForMember' | 'authorizationContext' | 'memberRow' | 'memberships'
>;
import { dateKey } from '../../platform/time.ts';
import { parseJson } from '../../platform/contracts.ts';
import { rows } from './shared.ts';

export function fieldDomain({
  db,
  event,
  reader
}: {
  db: Database;
  event(row: AttendanceEventRow | null): AttendanceEventRecord | null;
  reader: MemberReader;
}) {
  async function busyRepairMembers() {
    return rows(
      await db
        .prepare(
          "SELECT DISTINCT s.member_id AS memberId FROM appointments a JOIN staff_accounts s ON s.account=a.assigned_to WHERE a.status='in_progress'"
        )
        .all<{ memberId: string }>()
    );
  }
  async function listCampuses(includeDisabled = false) {
    const result = await db
      .prepare(
        `SELECT * FROM campuses ${includeDisabled ? '' : 'WHERE enabled=1'} ORDER BY name,id`
      )
      .all<OrganizationRow>();
    return rows(result).map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      enabled: !!row.enabled,
      revision: row.revision
    }));
  }

  async function listDepartments(includeDisabled = false) {
    const result = await db
      .prepare(
        `SELECT * FROM departments ${includeDisabled ? '' : 'WHERE enabled=1'} ORDER BY name,id`
      )
      .all<OrganizationRow & { kind: string; station_code: string | null }>();
    return rows(result).map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      ...(row.kind ? { kind: row.kind, stationCode: row.station_code } : {}),
      enabled: !!row.enabled,
      revision: row.revision
    }));
  }

  async function listLocations(campusId = '', includeDisabled = false) {
    const conditions = [],
      args = [];
    if (campusId) {
      conditions.push('l.campus_id=?');
      args.push(campusId);
    }
    if (!includeDisabled) conditions.push('l.enabled=1');
    const result = await db
      .prepare(
        `SELECT l.*,c.name AS campus_name FROM locations l JOIN campuses c ON c.id=l.campus_id
      ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY c.name,l.name,l.id`
      )
      .bind(...args)
      .all<OrganizationRow & { campus_id: string; campus_name: string }>();
    return rows(result).map((row) => ({
      id: row.id,
      campusId: row.campus_id,
      campusName: row.campus_name,
      code: row.code,
      name: row.name,
      enabled: !!row.enabled,
      revision: row.revision
    }));
  }

  async function dutyEvent(businessDate: string, campusId: string | null) {
    return event(
      await db
        .prepare(
          "SELECT * FROM attendance_events WHERE type='duty' AND business_date=? AND campus_id=? ORDER BY created_at LIMIT 1"
        )
        .bind(businessDate, campusId)
        .first<AttendanceEventRow>()
    );
  }

  async function intakeAndPhotoCounts(id: string, now: string) {
    const row = await db
      .prepare(
        `SELECT (SELECT verification_json FROM repair_intake_records WHERE appointment_id=?
                  ORDER BY verified_at DESC,rowid DESC LIMIT 1) AS verification_json,
                COUNT(*) FILTER (WHERE purpose='general') AS supplemental,
                COUNT(*) FILTER (WHERE purpose='student_photo') AS student
         FROM appointment_attachments
         WHERE appointment_id=? AND expires_at>? AND mime_type LIKE 'image/%'`
      )
      .bind(id, id, now)
      .first<{ verification_json: string | null; supplemental: number; student: number }>();
    return {
      intake: parseJson(row?.verification_json, null),
      supplementalPhotoCount: row?.supplemental ?? 0,
      studentPhotoCount: row?.student ?? 0
    };
  }

  async function fieldContexts(memberIds: readonly string[], day: string | undefined) {
    const contexts = new Map<
      string,
      PolicyContext & { authorizationDate: string; businessDate?: string }
    >();
    for (const id of memberIds) {
      const account = await reader.accountForMember(id);
      if (account)
        contexts.set(id, await reader.authorizationContext({ account: account.account }, day));
      else {
        const member = await reader.memberRow(id);
        if (member)
          contexts.set(id, {
            actor: { memberId: id, status: 'disabled', authorizedCampuses: [] },
            specialIdentities: parseJson(member.special_identities, []),
            memberships: await reader.memberships(id, day),
            grants: [],
            todayDuties: [],
            businessDate: day,
            authorizationDate: dateKey()
          });
      }
    }
    return contexts;
  }
  return {
    listCampuses,
    listDepartments,
    listLocations,
    dutyEvent,
    intakeAndPhotoCounts,
    fieldContexts,
    busyRepairMembers
  };
}
