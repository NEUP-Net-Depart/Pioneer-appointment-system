import type { AuditRecordInput, SqlGuard } from '../records.ts';
import type { MemberDto, Membership } from '../../../shared/staff-types.ts';

type MemberPatch = Partial<
  Pick<MemberDto, 'name' | 'studentId' | 'college' | 'major' | 'homeCampusId' | 'status'>
>;
type MembershipWrite = Pick<Membership, 'positionCode' | 'assignmentType' | 'isPrimary'> & {
  id?: string;
  departmentId: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
  replacesMembershipId?: string;
  replacesRevision?: number;
};

interface EducationWrite {
  memberId: string;
  studentId: string;
  college: string;
  major: string;
  revision: number;
}

import type {
  EffectivePeriod,
  GrantCondition,
  StaffAccountDto
} from '../../../shared/staff-types.ts';
import type { Database } from '../../platform/environment.ts';
import type { EffectiveGrantRow, MemberAccountRow, MemberRow } from '../records.ts';
import type { CommandRepository } from './commands.ts';
import type { DutyAssignmentRow, MembershipRow } from './shared.ts';

type MemberRepositoryDependencies = Pick<
  CommandRepository,
  'auditStatement' | 'commandAuthorization'
> & { db: Database };
interface MemberFilters {
  studentId?: string;
  q?: string;
  status?: string;
  businessDate?: string;
  homeCampusId?: string;
  homeCampusIds?: string[];
  after?: { name: string; memberId: string };
}
interface MemberListRow extends MemberRow {
  account: string | null;
  activation_status: string | null;
  role: StaffAccountDto['role'] | null;
  auth_version: number | null;
  primary_department: string | null;
  access_campuses: string | null;
}

import { parseJson, SCHEMA_VERSION } from '../../platform/contracts.ts';
import { dateKey, nowIso } from '../../platform/time.ts';
import { intersectScopes } from '../../modules/authorization/scopes.ts';
import { campusArraySql } from '../staff-access.ts';
import { memberColumns, rows, membership, assignment } from './shared.ts';

export function membersDomain({
  db,
  auditStatement,
  commandAuthorization
}: MemberRepositoryDependencies) {
  async function accountRow(account: string) {
    return db
      .prepare(
        `SELECT staff_accounts.*,m.id AS mapped_member_id,m.status AS member_status
      ,${campusArraySql('staff_accounts')} AS campuses
      FROM staff_accounts LEFT JOIN members m ON m.id=staff_accounts.member_id WHERE staff_accounts.account=?`
      )
      .bind(account)
      .first<MemberAccountRow>();
  }

  async function ensureMember(account: string) {
    const row = await accountRow(account);
    // Migrations and the insert trigger own identity creation. Reading a
    // session must never recreate revoked roles, work posts or memberships.
    return row?.mapped_member_id || null;
  }

  async function memberRow(memberId: string) {
    return db
      .prepare(`SELECT ${memberColumns} FROM members m WHERE m.id=?`)
      .bind(memberId)
      .first<MemberRow>();
  }

  async function accountForMember(memberId: string) {
    return db
      .prepare(
        `SELECT staff_accounts.*,m.id AS mapped_member_id,m.status AS member_status,
      ${campusArraySql('staff_accounts')} AS campuses
      FROM staff_accounts LEFT JOIN members m ON m.id=staff_accounts.member_id
      WHERE staff_accounts.member_id=?`
      )
      .bind(memberId)
      .first<MemberAccountRow>();
  }

  async function memberships(memberId: string, businessDate = dateKey()) {
    const result = await db
      .prepare(
        `SELECT mdm.*,d.name AS department_name,d.code AS department_code,d.kind AS organization_kind,d.enabled AS department_enabled FROM member_department_memberships mdm
      JOIN departments d ON d.id=mdm.department_id WHERE mdm.member_id=?
      AND mdm.effective_from<=? AND (mdm.effective_to IS NULL OR ?<mdm.effective_to)
      ORDER BY mdm.is_primary DESC,mdm.effective_from`
      )
      .bind(memberId, businessDate, businessDate)
      .all<MembershipRow>();
    return rows(result).map(membership);
  }

  async function membershipsForMembers(memberIds: readonly string[], businessDate = dateKey()) {
    if (!memberIds.length) return [];
    const statements = [];
    // Keep each statement below D1's 100 bound-parameter limit.
    for (let offset = 0; offset < memberIds.length; offset += 90) {
      const ids = memberIds.slice(offset, offset + 90);
      statements.push(
        db
          .prepare(
            `SELECT mdm.*,d.name AS department_name,d.code AS department_code,d.kind AS organization_kind,d.enabled AS department_enabled FROM member_department_memberships mdm
        JOIN departments d ON d.id=mdm.department_id WHERE mdm.member_id IN (${ids.map(() => '?').join(',')})
        AND mdm.effective_from<=? AND (mdm.effective_to IS NULL OR ?<mdm.effective_to)
        ORDER BY mdm.is_primary DESC,mdm.effective_from`
          )
          .bind(...ids, businessDate, businessDate)
      );
    }
    return (await db.batch<MembershipRow>(statements)).flatMap((result) =>
      rows(result).map((row) => ({ ...membership(row), memberId: row.member_id }))
    );
  }

  async function grants(memberId: string, businessDate = dateKey()) {
    const result = await db
      .prepare(
        `SELECT rg.*,mr.scope_bindings,mr.effective_from,mr.effective_to,'explicit' AS source,r.code AS role_code
      FROM member_roles mr JOIN roles r ON r.id=mr.role_id AND r.enabled=1
      JOIN role_grants rg ON rg.role_id=r.id
      WHERE mr.member_id=? AND mr.effective_from<=? AND (mr.effective_to IS NULL OR ?<mr.effective_to)
      ORDER BY rg.permission_code`
      )
      .bind(memberId, businessDate, businessDate)
      .all<EffectiveGrantRow>();
    return rows(result).map((row) => ({
      id: row.id,
      roleId: row.role_id,
      roleCode: row.role_code,
      permissionCode: row.permission_code,
      scope: intersectScopes(parseJson(row.scope_spec, {}), parseJson(row.scope_bindings, {})),
      conditions: parseJson<GrantCondition[]>(row.condition_spec, []),
      validity: parseJson<EffectivePeriod>(row.validity_spec, {}),
      source: row.source,
      binding: { effectiveFrom: row.effective_from, effectiveTo: row.effective_to }
    }));
  }

  async function todayDuties(memberId: string, businessDate = dateKey()) {
    const result = await db
      .prepare(
        `SELECT da.*,(SELECT paused FROM service_day_overrides s WHERE s.business_date=da.business_date AND s.campus_id=da.campus_id) AS service_paused,c.name AS campus_name FROM duty_assignments da
      
      JOIN campuses c ON c.id=da.campus_id
      WHERE da.active=1 AND da.member_id=? AND da.business_date=? ORDER BY da.start_at`
      )
      .bind(memberId, businessDate)
      .all<DutyAssignmentRow>();
    return rows(result).map(assignment);
  }

  async function authorizationContext(
    user: Pick<StaffAccountDto, 'account'> & Partial<Pick<StaffAccountDto, 'name'>>,
    businessDate = dateKey(),
    known?: { account: MemberAccountRow; member: MemberRow; memberships: Membership[]; on: string }
  ) {
    const account = known?.account ?? (await accountRow(user.account));
    const memberId = account?.mapped_member_id || null;
    const authorizationDate = dateKey();
    const knownMemberships = known?.on === authorizationDate ? known.memberships : undefined;
    const [grantResult, dutyResult, ...identityResults] = await db.batch([
      db
        .prepare(
          `SELECT rg.*,mr.scope_bindings,mr.effective_from,mr.effective_to,'explicit' AS source,r.code AS role_code FROM member_roles mr JOIN roles r ON r.id=mr.role_id AND r.enabled=1 JOIN role_grants rg ON rg.role_id=r.id WHERE mr.member_id=? AND mr.effective_from<=? AND (mr.effective_to IS NULL OR ?<mr.effective_to) ORDER BY rg.permission_code`
        )
        .bind(memberId, authorizationDate, authorizationDate),
      db
        .prepare(
          `SELECT da.*,(SELECT paused FROM service_day_overrides s WHERE s.business_date=da.business_date AND s.campus_id=da.campus_id) AS service_paused,c.name AS campus_name FROM duty_assignments da JOIN campuses c ON c.id=da.campus_id WHERE da.active=1 AND da.member_id=? AND da.business_date=? ORDER BY da.start_at`
        )
        .bind(memberId, businessDate),
      ...(!known
        ? [db.prepare(`SELECT ${memberColumns} FROM members m WHERE m.id=?`).bind(memberId)]
        : []),
      ...(!knownMemberships
        ? [
            db
              .prepare(
                `SELECT mdm.*,d.name AS department_name,d.code AS department_code,d.kind AS organization_kind,d.enabled AS department_enabled FROM member_department_memberships mdm JOIN departments d ON d.id=mdm.department_id WHERE mdm.member_id=? AND mdm.effective_from<=? AND (mdm.effective_to IS NULL OR ?<mdm.effective_to) ORDER BY mdm.is_primary DESC,mdm.effective_from`
              )
              .bind(memberId, authorizationDate, authorizationDate)
          ]
        : [])
    ]);
    const member = known?.member ?? (rows(identityResults[0]) as MemberRow[])[0] ?? null;
    const membershipItems =
      knownMemberships ?? (rows(identityResults.at(-1)) as MembershipRow[]).map(membership);
    const grantItems = (rows(grantResult) as EffectiveGrantRow[]).map((row) => ({
      id: row.id,
      roleId: row.role_id,
      roleCode: row.role_code,
      permissionCode: row.permission_code,
      scope: intersectScopes(parseJson(row.scope_spec, {}), parseJson(row.scope_bindings, {})),
      conditions: parseJson<GrantCondition[]>(row.condition_spec, []),
      validity: parseJson<EffectivePeriod>(row.validity_spec, {}),
      source: row.source,
      binding: { effectiveFrom: row.effective_from, effectiveTo: row.effective_to }
    }));
    const duties = (rows(dutyResult) as DutyAssignmentRow[]).map(assignment);
    const authVersion = account?.auth_version ?? 0;
    return {
      actor: {
        memberId,
        account: user.account,
        name: member?.name || user.name,
        status:
          account && member?.status === 'active' ? ('enabled' as const) : ('disabled' as const),
        memberStatus: member?.status || ('inactive' as const),
        role: account?.role,
        homeCampus: account?.home_campus,
        authorizedCampuses: parseJson<string[]>(account?.campuses, []),
        authVersion
      },
      member,
      specialIdentities: parseJson<string[]>(member?.special_identities, []),
      memberships: membershipItems,
      authorizationDate,
      grants: grantItems,
      todayDuties: duties,
      authVersion,
      schemaVersion: SCHEMA_VERSION
    };
  }

  async function listMembers(filters: MemberFilters = {}) {
    const conditions = [],
      args = [];
    if (filters.studentId) {
      conditions.push('m.student_id=?');
      args.push(filters.studentId);
    }
    if (filters.q) {
      conditions.push(
        `(m.name LIKE ? OR m.student_id LIKE ? OR EXISTS(SELECT 1 FROM staff_accounts searched WHERE searched.member_id=m.id AND searched.account LIKE ?)
          OR EXISTS(SELECT 1 FROM member_department_memberships mdm JOIN departments d ON d.id=mdm.department_id
            WHERE mdm.member_id=m.id AND d.name LIKE ? AND mdm.effective_from<=? AND (mdm.effective_to IS NULL OR ?<mdm.effective_to)))`
      );
      const q = `%${filters.q}%`;
      args.push(q, q, q, q, filters.businessDate || dateKey(), filters.businessDate || dateKey());
    }
    if (filters.status) {
      if (filters.status === 'pending' || filters.status === 'awaiting') {
        conditions.push(
          `m.status='active' AND sa.account IS NULL AND invitation.status='open' AND ${filters.status === 'awaiting' ? 'NOT ' : ''}EXISTS(SELECT 1 FROM activation_requests r WHERE r.student_id=invitation.student_id AND r.status='pending')`
        );
      } else if (filters.status === 'suspended' || filters.status === 'disabled') {
        conditions.push("m.status='inactive'");
      } else if (filters.status === 'enabled') {
        conditions.push("m.status='active' AND sa.account IS NOT NULL");
      } else if (filters.status === 'revoked' || filters.status === 'unset') {
        conditions.push(
          "m.status='active' AND sa.account IS NULL AND " +
            (filters.status === 'revoked'
              ? "invitation.status='revoked'"
              : "(invitation.status IS NULL OR invitation.status='activated')")
        );
      } else {
        conditions.push('m.status=?');
        args.push(filters.status);
      }
    }
    if (filters.homeCampusId) {
      conditions.push('m.home_campus_id=?');
      args.push(filters.homeCampusId);
    }
    if (filters.homeCampusIds?.length) {
      conditions.push(`m.home_campus_id IN (${filters.homeCampusIds.map(() => '?').join(',')})`);
      args.push(...filters.homeCampusIds);
    }
    if (filters.after) {
      conditions.push('(m.name>? OR (m.name=? AND m.id>?))');
      args.push(filters.after.name, filters.after.name, filters.after.memberId);
    }
    const query = `SELECT ${memberColumns},sa.account,sa.role,sa.auth_version,
      CASE WHEN invitation.status='open' THEN CASE WHEN EXISTS(SELECT 1 FROM activation_requests r WHERE r.student_id=invitation.student_id AND r.status='pending') THEN 'pending' ELSE 'awaiting' END ELSE invitation.status END AS activation_status,
      ${campusArraySql('sa', "CASE campus WHEN '南湖' THEN 'campus-nanhu' ELSE 'campus-hunnan' END")} AS access_campuses,
      (SELECT GROUP_CONCAT(d.name,'、') FROM member_department_memberships mdm JOIN departments d ON d.id=mdm.department_id
       WHERE mdm.member_id=m.id AND mdm.is_primary=1 AND mdm.effective_from<=?
         AND (mdm.effective_to IS NULL OR ?<mdm.effective_to)) AS primary_department
      FROM members m LEFT JOIN staff_accounts sa ON sa.account=(SELECT account FROM staff_accounts WHERE member_id=m.id ORDER BY account LIMIT 1)
      LEFT JOIN staff_whitelist invitation ON invitation.student_id=m.student_id
      ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY m.name,m.id LIMIT 101`;
    const businessDate = filters.businessDate || dateKey();
    const result = await db
      .prepare(query)
      .bind(businessDate, businessDate, ...args)
      .all<MemberListRow>();
    return rows(result).map((row) => ({
      memberId: row.id,
      name: row.name,
      studentId: row.student_id || '',
      college: row.college || '',
      major: row.major || '',
      homeCampusId: row.home_campus_id || '',
      status: row.status,
      account: row.account || '',
      activationStatus: row.activation_status || 'unset',
      role: row.role || ('' as const),
      authVersion: row.auth_version || 0,
      primaryDepartment: row.primary_department || '',
      revision: row.revision,
      accessCampusIds: parseJson<string[]>(row.access_campuses, []),
      memberships: [],
      specialIdentities: parseJson<string[]>(row.special_identities, [])
    }));
  }

  async function updateMember(
    memberId: string,
    patch: MemberPatch,
    revision: number,
    auditRecord: AuditRecordInput & {
      invitationGuard?: SqlGuard & { value: string };
      syncInvitationName?: boolean;
      moveInvitationFrom?: string;
    }
  ) {
    const fields = [],
      args = [];
    if (patch.name !== undefined) {
      fields.push('name=?');
      args.push(patch.name);
    }
    if (patch.studentId !== undefined) {
      fields.push('student_id=?');
      args.push(patch.studentId || null);
    }
    if (patch.college !== undefined) {
      fields.push('college=?');
      args.push(patch.college);
    }
    if (patch.major !== undefined) {
      fields.push('major=?');
      args.push(patch.major);
    }
    if (patch.homeCampusId !== undefined) {
      fields.push('home_campus_id=?');
      args.push(patch.homeCampusId);
    }
    if (patch.status !== undefined) {
      fields.push('status=?');
      args.push(patch.status);
    }
    if (!fields.length) return await memberRow(memberId);
    const at = nowIso();
    fields.push('revision=revision+1', 'updated_at=?');
    args.push(at, memberId, revision);
    const authorization = commandAuthorization(auditRecord);
    const account = await accountForMember(memberId);
    const invitationGuard = auditRecord?.invitationGuard;
    // All effects follow the successful CAS in the same transaction, including
    // the audit. A failed audit must not leave a changed member or session behind.
    const statements = [
      db
        .prepare(
          `UPDATE members SET ${fields.join(',')} WHERE id=? AND revision=? ${authorization.sql}
          ${invitationGuard ? `AND (${invitationGuard.sql})=?` : ''}`
        )
        .bind(
          ...args,
          ...authorization.args,
          ...(invitationGuard ? [...invitationGuard.args, invitationGuard.value] : [])
        )
    ];
    const auditId = crypto.randomUUID();
    if (auditRecord) statements.push(auditStatement({ ...auditRecord, id: auditId }, true));
    if (auditRecord.moveInvitationFrom && patch.studentId) {
      const source = auditRecord.moveInvitationFrom;
      const gate = 'EXISTS(SELECT 1 FROM audit_events WHERE id=?)';
      statements.push(
        db
          .prepare(
            `INSERT INTO staff_whitelist(student_id,expected_name,expected_role,created_by,created_at,status)
          SELECT ?, (SELECT name FROM members WHERE id=?),expected_role,created_by,created_at,status FROM staff_whitelist WHERE student_id=? AND ${gate}`
          )
          .bind(patch.studentId, memberId, source, auditId),
        db
          .prepare(
            `INSERT INTO whitelist_campus_grants(student_id,campus) SELECT ?,campus FROM whitelist_campus_grants WHERE student_id=? AND ${gate}`
          )
          .bind(patch.studentId, source, auditId),
        db
          .prepare(
            `UPDATE whitelist_campus_grants SET campus=(SELECT c.name FROM members m JOIN campuses c ON c.id=m.home_campus_id WHERE m.id=?)
          WHERE student_id=? AND campus=? AND (SELECT COUNT(*) FROM whitelist_campus_grants WHERE student_id=?)=1 AND ${gate}`
          )
          .bind(
            memberId,
            patch.studentId,
            (auditRecord.before as MemberRow).home_campus_id === 'campus-hunnan' ? '浑南' : '南湖',
            patch.studentId,
            auditId
          ),
        db
          .prepare(
            `UPDATE activation_member_bindings SET student_id=? WHERE student_id=? AND member_id=? AND ${gate}`
          )
          .bind(patch.studentId, source, memberId, auditId),
        db
          .prepare(
            `UPDATE activation_requests SET status='rejected',password_hash='',review_note='人员学号已更正，请重新提交激活申请',reviewed_by=?,reviewed_at=? WHERE student_id=? AND status='pending' AND ${gate}`
          )
          .bind(auditRecord.actorAccount, at, source, auditId),
        db
          .prepare(
            `UPDATE staff_whitelist SET status='revoked',revision=revision+1 WHERE student_id=? AND ${gate}`
          )
          .bind(source, auditId)
      );
    }
    if (auditRecord?.syncInvitationName) {
      statements.push(
        db
          .prepare(
            "UPDATE staff_whitelist SET expected_name=?,revision=revision+1 WHERE student_id=(SELECT student_id FROM members WHERE id=?) AND status IN ('open','revoked') AND changes()>0"
          )
          .bind(patch.name, memberId),
        db
          .prepare(
            "UPDATE activation_requests SET status='rejected',password_hash='',review_note='人员姓名已更新，请重新提交激活申请',reviewed_by=?,reviewed_at=? WHERE student_id=(SELECT student_id FROM members WHERE id=?) AND status='pending' AND name<>? AND changes()>0"
          )
          .bind(auditRecord.actorAccount, at, memberId, patch.name)
      );
    }
    if (
      account &&
      (patch.name !== undefined || patch.status !== undefined || patch.homeCampusId !== undefined)
    ) {
      const accountFields = [],
        accountArgs = [];
      if (patch.name !== undefined) {
        accountFields.push('name=?');
        accountArgs.push(patch.name);
      }
      if (patch.homeCampusId !== undefined) {
        accountFields.push('home_campus=?');
        accountArgs.push(
          patch.homeCampusId === 'campus-hunnan'
            ? '浑南'
            : patch.homeCampusId === 'campus-nanhu'
              ? '南湖'
              : patch.homeCampusId
        );
      }
      if (patch.status !== undefined || patch.homeCampusId !== undefined)
        accountFields.push('token_version=token_version+1', 'auth_version=auth_version+1');
      statements.push(
        db
          .prepare(
            `UPDATE staff_accounts SET ${accountFields.join(',')} WHERE member_id=? AND EXISTS(SELECT 1 FROM audit_events WHERE id=?)`
          )
          .bind(...accountArgs, memberId, auditId)
      );
    }
    const result = await db.batch(statements);
    if (!result[0]?.meta?.changes) return null;
    return memberRow(memberId);
  }

  async function setRetiredElder(
    memberId: string,
    period: { grantedAt: string; effectiveTo: string; endMembershipsOn?: string } | null,
    revision: number,
    auditRecord: AuditRecordInput
  ) {
    const authorization = commandAuthorization(auditRecord);
    const auditId = auditRecord.id || crypto.randomUUID();
    const endOn = period?.endMembershipsOn;
    const statements = [
      db
        .prepare(
          `UPDATE members SET revision=revision+1,updated_at=? WHERE id=? AND revision=? ${authorization.sql}
        AND EXISTS(SELECT 1 FROM staff_accounts WHERE account=? AND role='superadmin')`
        )
        .bind(nowIso(), memberId, revision, ...authorization.args, auditRecord.actorAccount),
      period
        ? db
            .prepare(
              `INSERT INTO member_special_identities(member_id,code,granted_at,effective_to)
               SELECT ?,'retired_elder',?,? WHERE changes()>0
               ON CONFLICT(member_id,code) DO UPDATE SET effective_to=excluded.effective_to,
               granted_at=excluded.granted_at`
            )
            .bind(memberId, period.grantedAt, period.effectiveTo)
        : db
            .prepare(
              "DELETE FROM member_special_identities WHERE member_id=? AND code='retired_elder' AND changes()>0"
            )
            .bind(memberId),
      auditStatement({ ...auditRecord, id: auditId }, true)
    ];
    if (endOn)
      statements.push(
        db
          .prepare(
            `UPDATE member_department_memberships
          SET effective_to=MAX(effective_from,?),revision=revision+1
          WHERE member_id=? AND (effective_to IS NULL OR (effective_to>? AND effective_to>effective_from))
          AND EXISTS(SELECT 1 FROM audit_events WHERE id=?)`
          )
          .bind(endOn, memberId, endOn, auditId)
      );
    const result = await db.batch(statements);
    return result[0]?.meta?.changes ? memberRow(memberId) : null;
  }

  async function listMemberships(memberId: string, includeHistory = true) {
    const result = await db
      .prepare(
        `SELECT mdm.*,d.name AS department_name,d.code AS department_code,d.kind AS organization_kind,d.enabled AS department_enabled FROM member_department_memberships mdm JOIN departments d ON d.id=mdm.department_id
      WHERE mdm.member_id=? ${includeHistory ? '' : 'AND mdm.effective_to IS NULL'} ORDER BY mdm.effective_from DESC`
      )
      .bind(memberId)
      .all<MembershipRow>();
    return rows(result).map(membership);
  }

  async function addMembership(
    memberId: string,
    values: MembershipWrite | MembershipWrite[],
    revision: number,
    auditRecord: AuditRecordInput
  ) {
    const combined = Array.isArray(values);
    const entries = (combined ? values : [values]).map((item) => ({
      ...item,
      id: item.id || crypto.randomUUID()
    }));
    const input = entries.find((item) => item.replacesMembershipId) || entries[0];
    const id = entries[0].id;
    const createdAt = nowIso();
    const authorization = commandAuthorization(auditRecord);
    const statements = [
      db
        .prepare(
          `UPDATE members SET revision=revision+1,updated_at=? WHERE id=? AND revision=? ${entries.map(() => 'AND EXISTS(SELECT 1 FROM departments WHERE id=? AND enabled=1)').join(' ')}
          ${input.replacesMembershipId ? 'AND EXISTS(SELECT 1 FROM member_department_memberships WHERE id=? AND member_id=members.id AND revision=?)' : ''} ${authorization.sql}`
        )
        .bind(
          createdAt,
          memberId,
          revision,
          ...entries.map((item) => item.departmentId),
          ...(input.replacesMembershipId
            ? [input.replacesMembershipId, input.replacesRevision]
            : []),
          ...authorization.args
        ),
      ...(input.replacesMembershipId
        ? [
            db
              .prepare(
                `UPDATE member_department_memberships SET effective_to=?,revision=revision+1 WHERE id=? AND member_id=? AND revision=? AND changes()>0`
              )
              .bind(
                input.effectiveFrom,
                input.replacesMembershipId,
                memberId,
                input.replacesRevision
              )
          ]
        : []),
      ...entries.map((entry) =>
        db
          .prepare(
            `INSERT INTO member_department_memberships(id,member_id,department_id,assignment_type,is_primary,effective_from,effective_to,created_at,position_code) SELECT ?,?,?,?,?,?,?,?,? WHERE changes()>0`
          )
          .bind(
            entry.id,
            memberId,
            entry.departmentId,
            entry.assignmentType || 'primary',
            (entry.assignmentType || 'primary') === 'primary' ? 1 : 0,
            entry.effectiveFrom,
            entry.effectiveTo || null,
            createdAt,
            entry.positionCode || 'member'
          )
      )
    ];
    if (auditRecord)
      statements.push(
        auditStatement(
          { ...auditRecord, sourceRef: { module: 'organization', type: 'membership', id } },
          true
        )
      );
    const result = await db.batch(statements);
    if (!result[0]?.meta?.changes && !result[0]?.results?.length) return null;
    const saved = (await listMemberships(memberId)).filter((item) =>
      entries.some((entry) => entry.id === item.id)
    );
    return combined ? { items: saved } : saved[0] || null;
  }

  async function endMembership(
    memberId: string,
    membershipId: string,
    effectiveTo: string,
    revision: number,
    auditRecord: AuditRecordInput,
    correction?: { effectiveFrom: string; memberRevision: number }
  ) {
    const authorization = commandAuthorization(auditRecord);
    const statements = [
      db
        .prepare(
          `UPDATE member_department_memberships SET effective_to=?,revision=revision+1${correction ? ',effective_from=?' : ''}
      WHERE id=? AND member_id=? AND revision=? ${correction ? 'AND EXISTS(SELECT 1 FROM members WHERE id=? AND revision=?)' : 'AND (effective_to IS NULL OR effective_to>?)'} ${authorization.sql}`
        )
        .bind(
          effectiveTo,
          ...(correction ? [correction.effectiveFrom] : []),
          membershipId,
          memberId,
          revision,
          ...(correction ? [memberId, correction.memberRevision] : [effectiveTo]),
          ...authorization.args
        )
    ];
    if (auditRecord) statements.push(auditStatement(auditRecord, true));
    statements.push(
      db
        .prepare('UPDATE members SET revision=revision+1,updated_at=? WHERE id=? AND changes()>0')
        .bind(nowIso(), memberId)
    );
    const result = await db.batch(statements);
    return result[0]?.meta?.changes
      ? (await listMemberships(memberId)).find((item) => item.id === membershipId)
      : null;
  }

  async function accountsForMember(memberId: string) {
    return rows(
      await db
        .prepare('SELECT account FROM staff_accounts WHERE member_id=? ORDER BY account')
        .bind(memberId)
        .all<{ account: string }>()
    ).map((row) => row.account);
  }

  async function importEducation(items: EducationWrite[], auditRecord: AuditRecordInput) {
    const authorization = commandAuthorization(auditRecord);
    const at = nowIso();
    const statements = items.map((item) =>
      db
        .prepare(
          `UPDATE members SET college=?,major=?,revision=revision+1,updated_at=?
       WHERE id=? AND student_id=? AND revision=? ${authorization.sql}`
        )
        .bind(
          item.college,
          item.major,
          at,
          item.memberId,
          item.studentId,
          item.revision,
          ...authorization.args
        )
    );
    for (const item of items)
      statements.push(
        db
          .prepare(
            `SELECT CASE WHEN EXISTS(SELECT 1 FROM members WHERE id=? AND revision=?)
       THEN 1 ELSE abs(-9223372036854775808) END AS current`
          )
          .bind(item.memberId, item.revision + 1)
      );
    statements.push(auditStatement(auditRecord));
    await db.batch(statements);
  }
  return {
    accountRow,
    ensureMember,
    memberRow,
    accountForMember,
    accountsForMember,
    memberships,
    membershipsForMembers,
    grants,
    todayDuties,
    authorizationContext,
    listMembers,
    updateMember,
    setRetiredElder,
    listMemberships,
    addMembership,
    endMembership,
    importEducation
  };
}
