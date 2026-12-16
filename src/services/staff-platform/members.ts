import type { StaffAccountDto, PositionCode, AssignmentType } from '../../../shared/staff-types.ts';
import type { StaffRepository } from '../../db/staff-platform.ts';
import type { PolicyContext, PolicyResource } from '../../modules/authorization/types.ts';
import type { MemberReference } from './delegation.ts';

type MemberPost = Awaited<ReturnType<StaffRepository['memberships']>>[number];
type MemberListItem = Awaited<ReturnType<StaffRepository['listMembers']>>[number];
type VisibleMember = MemberListItem & {
  memberships: MemberPost[];
};
type MemberPatch = Parameters<StaffRepository['updateMember']>[1];
type MemberAuditInput = { requestId?: string; reason?: string; revision?: number };
type MemberInput = Record<string, unknown> & MemberAuditInput;
type MembershipInput = MemberInput & {
  replacesRevision?: number;
  departmentId?: string;
  effectiveFrom?: string;
  effectiveTo?: string | null;
  assignmentType?: AssignmentType;
  positionCode?: PositionCode;
  replacesMembershipId?: string;
};
import type { StaffContext } from './context.ts';
import type { StaffDomainDependencies } from './context.ts';
import { fail, HttpError } from '../../lib/http.ts';
import { dateKey, validDate } from '../../platform/time.ts';
import { academicYear, nextYearDate } from '../../../shared/time.ts';
import { publicResourceRef, SCHEMA_VERSION } from '../../platform/contracts.ts';
import { activeAt, memberPublic, periodsOverlap } from '../../modules/identity/public.ts';
import { workspacePermissions } from '../../modules/authorization/workspace.ts';
import { staffIdentities } from '../../../shared/staff-identities.ts';
import { inputString, csvRows, tokenDigest } from './shared.ts';
import { editableMember, editableMemberState, memberReference } from './delegation.ts';
import { canManageAccount } from '../permissions.ts';
import { memberImportDomain } from './member-import.ts';
import { positionsFor, globalLeadershipPositions } from '../../../shared/staff-organization.ts';
import { isNeuCollege } from '../../../shared/neu-colleges.ts';
import { dutyCampusNames } from '../../../shared/duty.ts';

export function membersDomain({
  repository,
  platform,
  contextFor,
  evaluate
}: StaffDomainDependencies) {
  const { importMembers, createMember } = memberImportDomain({ repository, contextFor, evaluate });
  function memberTarget(
    member: MemberReference,
    memberships: readonly MemberPost[],
    overrides: PolicyResource = {}
  ) {
    const { memberId, campusId } = memberReference(member);
    return {
      id: memberId,
      memberId,
      campusId,
      departmentIds: memberships.map((item) => item.departmentId),
      ...overrides
    };
  }

  async function requireMemberPermission(
    actor: StaffAccountDto,
    member: MemberReference,
    overrides: PolicyResource = {}
  ) {
    const context = await contextFor(actor);
    const memberships = await repository.memberships(
      memberReference(member).memberId,
      context.businessDate
    );
    const campuses = [memberReference(member).campusId];
    if (
      !campuses.some(
        (campusId) =>
          evaluate(
            context,
            'members.manage',
            memberTarget(member, memberships, { campusId, ...overrides })
          ).allowed
      )
    )
      fail(403, '缺少权限：members.manage');
    return { context, memberships };
  }

  function memberCursor(member: Pick<MemberListItem, 'name' | 'memberId'>) {
    return encodeURIComponent(JSON.stringify([member.name, member.memberId]));
  }

  function canManageGlobalAppointments(context: StaffContext) {
    return Object.keys(dutyCampusNames).every(
      (campusId) => evaluate(context, 'members.manage', { campusId }).allowed
    );
  }

  function canReadMemberAudit(
    context: StaffContext,
    member: MemberReference,
    memberships: readonly MemberPost[]
  ) {
    const globalContext = {
      ...context,
      grants: context.grants.filter(
        (grant) =>
          !grant.conditions?.length &&
          Object.keys(grant.scope || {}).every((key) =>
            ['all', 'campusIds', 'campuses'].includes(key)
          )
      )
    };
    return ['campus-nanhu', 'campus-hunnan'].every(
      (campusId) =>
        evaluate(globalContext, 'members.manage', memberTarget(member, memberships, { campusId }))
          .allowed
    );
  }

  function visibleIdentityContext(
    identity: PolicyContext | undefined,
    viewer: StaffContext,
    member: MemberReference,
    memberships: readonly MemberPost[]
  ): PolicyContext {
    if (!identity) return {};
    return {
      ...identity,
      actor: {
        ...identity.actor,
        authorizedCampuses: (identity.actor?.authorizedCampuses || []).filter(
          (campusId: string) =>
            evaluate(viewer, 'members.manage', memberTarget(member, memberships, { campusId }))
              .allowed
        )
      }
    };
  }

  function parseMemberCursor(value: unknown) {
    if (!value) return undefined;
    try {
      if (typeof value !== 'string' || value.length > 2048) throw new Error();
      const parts = JSON.parse(decodeURIComponent(value));
      if (
        !Array.isArray(parts) ||
        parts.length !== 2 ||
        parts.some((part) => typeof part !== 'string') ||
        parts[0].length > 80 ||
        !parts[1] ||
        parts[1].length > 128
      )
        throw new Error();
      return { name: parts[0] as string, memberId: parts[1] as string };
    } catch {
      fail(400, '成员分页游标不正确');
    }
  }

  async function memberList(
    actor: StaffAccountDto,
    filters: { status?: string; cursor?: string; q?: string; homeCampusId?: string } = {}
  ) {
    const context = await contextFor(actor);
    if (!context.permissions['members.manage']) fail(403, '缺少权限：members.manage');
    if (
      filters.status &&
      ![
        'active',
        'inactive',
        'pending',
        'awaiting',
        'enabled',
        'disabled',
        'suspended',
        'revoked',
        'unset'
      ].includes(filters.status)
    )
      fail(400, '成员状态不正确');
    const query = {
      q: inputString(filters, 'q', 120),
      status: filters.status,
      homeCampusId: inputString(filters, 'homeCampusId', 80),
      businessDate: context.businessDate
    };
    let after = parseMemberCursor(filters.cursor);
    const items: VisibleMember[] = [];
    const withIdentities = (items: VisibleMember[]) =>
      items.map((item) => ({
        ...item,
        identities: staffIdentities({
          actor: { role: item.role || undefined },
          specialIdentities: item.specialIdentities,
          memberships: item.memberships || []
        })
      }));
    // Scan in bounded database pages, but fill a page with authorized members.
    // The public cursor references only the last returned (visible) member.
    for (;;) {
      const candidates = await repository.listMembers({ ...query, after });
      const membershipItems = await repository.membershipsForMembers(
        candidates.map((item) => item.memberId),
        context.businessDate
      );
      const byMember = new Map<string, MemberPost[]>();
      for (const membership of membershipItems) {
        const posts = byMember.get(membership.memberId);
        if (posts) posts.push(membership);
        else byMember.set(membership.memberId, [membership]);
      }
      for (const item of candidates) {
        const memberships = byMember.get(item.memberId) || [];
        const access = [item.homeCampusId];
        if (
          !access.some(
            (campusId) =>
              evaluate(context, 'members.manage', memberTarget(item, memberships, { campusId }))
                .allowed
          )
        )
          continue;
        items.push({ ...item, memberships });
        if (items.length === 101)
          return {
            items: withIdentities(items.slice(0, 100)),
            nextCursor: memberCursor(items[99]),
            schemaVersion: SCHEMA_VERSION
          };
      }
      if (candidates.length < 101)
        return {
          items: withIdentities(items),
          nextCursor: null,
          schemaVersion: SCHEMA_VERSION
        };
      const last = candidates[candidates.length - 1];
      after = { name: last.name, memberId: last.memberId };
    }
  }

  async function memberDetail(actor: StaffAccountDto, memberId: string, businessDate = dateKey()) {
    const target = await repository.memberRow(memberId);
    if (!target) fail(404, '成员不存在');
    const { context, memberships } = await requireMemberPermission(actor, target);
    if (!validDate(businessDate)) fail(400, '业务日期不正确');
    const [memberMemberships, account] = await Promise.all([
      repository.listMemberships(memberId),
      repository.accountForMember(memberId)
    ]);
    let editable = true;
    try {
      editableMemberState(context, target, account, memberships, evaluate);
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 403) throw error;
      editable = false;
    }
    const accountCampuses = JSON.parse(account?.campuses || '[]') as string[];
    const canManageAccounts = context.permissions['accounts.manage'];
    const accountContext =
      canManageAccounts && account
        ? await repository.authorizationContext({ account: account.account }, businessDate, {
            account,
            member: target,
            memberships,
            on: context.businessDate
          })
        : undefined;
    const identityContext = accountContext ?? {
      actor: { role: account?.role },
      specialIdentities: JSON.parse(target.special_identities || '[]') as string[],
      memberships:
        !account && businessDate !== context.businessDate
          ? await repository.memberships(memberId, businessDate)
          : memberships
    };
    const permissionCodes =
      canManageAccounts && accountContext?.actor
        ? Object.entries(
            workspacePermissions(accountContext.actor, accountContext, platform.authorizer)
          )
            .filter(([, allowed]) => allowed)
            .map(([code]) => code)
        : [];
    return {
      actions: {
        edit: editable,
        editableHomeCampuses: editable
          ? Object.keys(dutyCampusNames).filter(
              (campusId) =>
                evaluate(context, 'members.manage', memberTarget(target, memberships, { campusId }))
                  .allowed
            )
          : [],
        assignGlobalLeadership: editable && canManageGlobalAppointments(context),
        editSpecialIdentities: editable && context.actor.role === 'superadmin',
        readAudit: canReadMemberAudit(context, target, memberships),
        resetPassword:
          !!account &&
          canManageAccounts &&
          canManageAccount(
            {
              ...actor,
              authorizedCampuses: (context.actor.authorizedCampuses || []).filter(
                (campusId) => evaluate(context, 'accounts.manage', { campusId }).allowed
              )
            },
            {
              account: account.account,
              memberId,
              protected: !!account.protected,
              role: account.role,
              authorizedCampuses: accountCampuses
            }
          )
      },
      member: {
        ...memberPublic(target, { memberships: memberMemberships }),
        identities: staffIdentities(
          visibleIdentityContext(identityContext, context, target, memberships)
        )
      },
      account: account
        ? {
            account: account.account,
            protected: !!account.protected,
            role: account.role,
            authorizedCampuses: accountCampuses,
            authVersion: account.auth_version || 0,
            ...(canManageAccounts ? { revision: account.revision } : {}),
            permissionCodes
          }
        : null
    };
  }

  async function updateMember(actor: StaffAccountDto, memberId: string, input: MemberInput) {
    const before = await repository.memberRow(memberId);
    if (!before) fail(404, '成员不存在');
    const { context } = await requireMemberPermission(actor, before);
    const targetState = await editableMember(repository, context, before, evaluate);
    if (input.homeCampusId)
      await requireMemberPermission(actor, before, { campusId: input.homeCampusId as string });
    if (
      typeof input?.revision !== 'number' ||
      !Number.isInteger(input.revision) ||
      input.revision < 0
    )
      fail(400, '成员版本不正确');
    const patch: MemberPatch = {};
    if (input.name !== undefined) patch.name = inputString(input, 'name', 80, true);
    if (input.studentId !== undefined)
      patch.studentId = input.studentId ? inputString(input, 'studentId', 40, true) : '';
    if (input.college !== undefined) patch.college = inputString(input, 'college', 100);
    if (input.major !== undefined) patch.major = inputString(input, 'major', 100);
    if (input.homeCampusId !== undefined) {
      patch.homeCampusId = inputString(input, 'homeCampusId', 80, true);
      if (!['campus-nanhu', 'campus-hunnan'].includes(patch.homeCampusId))
        fail(400, '所属校区不正确');
    }
    if (input.status !== undefined) {
      if (input.status !== 'active' && input.status !== 'inactive') fail(400, '成员状态不正确');
      patch.status = input.status;
    }
    const submittedCollege = patch.college ?? before.college ?? '';
    if (Object.keys(patch).length && submittedCollege && !isNeuCollege(submittedCollege))
      fail(400, '请选择列表中的学院');
    const previous = memberPublic(before);
    for (const key of Object.keys(patch) as (keyof MemberPatch)[])
      if (patch[key] === previous[key]) delete patch[key];
    if (!Object.keys(patch).length) {
      if (before.revision !== input.revision) fail(409, '成员已被其他操作修改，请刷新');
      return { member: previous, revision: before.revision };
    }
    if (
      patch.studentId !== undefined &&
      (targetState.account || !/^\d{6,20}$/.test(patch.studentId))
    )
      fail(400, '仅可为未激活人员更正为有效学号');
    let invitationGuard,
      syncInvitationName = false,
      moveInvitationFrom: string | undefined;
    if (
      !targetState.account &&
      (patch.studentId || (before.student_id && (patch.name || patch.homeCampusId)))
    ) {
      const studentIds = [before.student_id, patch.studentId].filter((id): id is string => !!id);
      const snapshot = await repository.memberImportSnapshot(studentIds);
      invitationGuard = snapshot.guard;
      if (
        patch.studentId &&
        (snapshot.data.members.some((item) => item.student_id === patch.studentId) ||
          snapshot.data.invitations.some((item) => item.student_id === patch.studentId) ||
          snapshot.data.accounts.some((item) => item.account === patch.studentId))
      )
        fail(409, '该学号已有人员、账号或激活资格');
      const invitation = snapshot.data.invitations.find(
        (item) => item.student_id === before.student_id
      );
      if (
        invitation &&
        (patch.studentId ||
          patch.homeCampusId ||
          (patch.name && invitation.expected_name !== patch.name))
      ) {
        if (invitation.status === 'activated' || invitation.expected_role === 'superadmin')
          fail(403, '不能修改该激活资格');
        const campuses = JSON.parse(invitation.campuses) as string[];
        if (
          !campuses.length ||
          campuses.some(
            (campus) => !evaluate(context, 'accounts.manage', { campusId: campus }).allowed
          )
        )
          fail(403, '同步待激活姓名需要激活资格所在校区的账号管理权限');
        if (patch.studentId) moveInvitationFrom = before.student_id || undefined;
        else syncInvitationName = !!patch.name && invitation.expected_name !== patch.name;
      }
    }
    const after = await repository.updateMember(memberId, patch, input.revision, {
      actorMemberId: context.actor.memberId,
      actorAccount: actor.account,
      authVersion: context.authVersion,
      action: 'identity.member.updated',
      targetAccountVersion: targetState.account,
      invitationGuard,
      syncInvitationName,
      moveInvitationFrom,
      sourceRef: publicResourceRef('identity', 'member', memberId),
      before,
      after: patch,
      requestId: input.requestId,
      reason: input.reason
    });
    if (!after) fail(409, '成员已被其他操作修改，请刷新');
    return {
      member: memberPublic(after),
      revision: after.revision,
      affectedResources: [{ module: 'identity', type: 'member', id: memberId }]
    };
  }

  async function setRetiredElder(actor: StaffAccountDto, memberId: string, input: MemberInput) {
    const before = await repository.memberRow(memberId);
    if (!before) fail(404, '成员不存在');
    const { context } = await requireMemberPermission(actor, before);
    if (context.actor.role !== 'superadmin') fail(403, '只有系统管理员可以管理退休老登身份');
    const targetState = await editableMember(repository, context, before, evaluate);
    if (typeof input?.enabled !== 'boolean') fail(400, '身份状态不正确');
    if (
      typeof input.revision !== 'number' ||
      !Number.isInteger(input.revision) ||
      input.revision < 0
    )
      fail(400, '成员版本不正确');
    if (before.revision !== input.revision) fail(409, '成员已被其他操作修改，请刷新');
    const today = context.businessDate;
    const previousStart = before.retired_effective_from;
    const previousEnd = before.retired_effective_to;
    const currentPeriod = !!previousStart && !!previousEnd && previousEnd > today;
    const transition = input.enabled && input.effectiveFrom !== undefined;
    if (transition && (!validDate(input.effectiveFrom) || input.effectiveFrom < today))
      fail(400, '生效日期不能早于今天');
    if (transition && currentPeriod) fail(409, '已有返聘安排，请先撤销或续期');
    if (
      (!input.enabled && !previousEnd) ||
      (input.enabled && currentPeriod && input.effectiveTo === undefined)
    )
      return { member: memberPublic(before) };
    const effectiveFrom =
      transition && validDate(input.effectiveFrom)
        ? input.effectiveFrom
        : currentPeriod
          ? previousStart
          : today;
    const effectiveTo = input.enabled
      ? transition
        ? nextYearDate(effectiveFrom)
        : (input.effectiveTo ?? nextYearDate(effectiveFrom))
      : null;
    if (effectiveTo !== null) {
      if (!validDate(effectiveTo) || effectiveTo <= today || effectiveTo <= effectiveFrom)
        fail(400, '结束日期必须晚于今天和生效日期');
      if (
        !transition &&
        (await repository.listMemberships(memberId)).some(
          (post) =>
            post.isPrimary &&
            periodsOverlap(effectiveFrom, effectiveTo, post.effectiveFrom, post.effectiveTo)
        )
      )
        fail(409, '有效期内已有正式任职，请先结束任职或调整日期');
    }
    const period = effectiveTo
      ? {
          grantedAt: `${effectiveFrom}T00:00:00+08:00`,
          effectiveTo,
          ...(transition ? { endMembershipsOn: effectiveFrom } : {})
        }
      : null;
    const after = await repository.setRetiredElder(memberId, period, input.revision, {
      actorMemberId: context.actor.memberId,
      actorAccount: context.actor.account,
      authVersion: context.authVersion,
      action: input.enabled ? 'identity.retired_elder.granted' : 'identity.retired_elder.revoked',
      targetAccountVersion: targetState.account,
      sourceRef: publicResourceRef('identity', 'member', memberId),
      before: {
        retiredElder: !!previousStart && activeAt(previousStart, previousEnd, today),
        effectiveFrom: previousStart,
        effectiveTo: previousEnd
      },
      after: {
        retiredElder: input.enabled,
        effectiveFrom: input.enabled ? effectiveFrom : null,
        effectiveTo
      },
      requestId: input.requestId
    });
    if (!after) fail(409, '成员资料或当前权限已变化，请刷新后重试');
    return { member: memberPublic(after), authVersionChanged: true };
  }

  async function ownProfile(actor: StaffAccountDto, input?: MemberInput) {
    const context = await contextFor(actor);
    const memberId = context.actor.memberId;
    const before = await repository.memberRow(memberId);
    if (!before) fail(404, '成员资料不存在');
    if (input === undefined) return { member: memberPublic(before) };
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      Object.keys(input).some((key) => !['name', 'college', 'revision', 'requestId'].includes(key))
    )
      fail(400, '仅可修改本人姓名和学院');
    if (
      typeof input.revision !== 'number' ||
      !Number.isInteger(input.revision) ||
      input.revision < 0
    )
      fail(400, '成员版本不正确');
    const patch: MemberPatch = {};
    if (input.name !== undefined) patch.name = inputString(input, 'name', 80, true);
    if (input.college !== undefined) patch.college = inputString(input, 'college', 100);
    if (!Object.keys(patch).length) fail(400, '请选择要修改的资料');
    if (!isNeuCollege(patch.college ?? before.college)) fail(400, '请选择列表中的学院');
    const after = await repository.updateMember(memberId, patch, input.revision, {
      actorMemberId: memberId,
      actorAccount: actor.account,
      authVersion: context.authVersion,
      action: 'identity.member.profile.updated',
      sourceRef: publicResourceRef('identity', 'member', memberId),
      before: { name: before.name, college: before.college },
      after: patch,
      requestId: input.requestId
    });
    if (!after) fail(409, '成员资料已变化，请刷新后重试');
    return { member: memberPublic(after) };
  }

  async function prepareMembership(
    actor: StaffAccountDto,
    memberId: string,
    input: MembershipInput
  ) {
    if (
      typeof input?.revision !== 'number' ||
      !Number.isInteger(input.revision) ||
      input.revision < 0
    )
      fail(400, '成员版本不正确');
    inputString(input, 'effectiveFrom', 80, true);
    if (!validDate(input.effectiveFrom) || (input.effectiveTo && !validDate(input.effectiveTo)))
      fail(400, '任职有效期不正确');
    if (!['primary', 'exchange', 'maintenance_affairs'].includes(input.assignmentType || 'primary'))
      fail(400, '任职类型不正确');
    if (input.effectiveTo && input.effectiveTo <= input.effectiveFrom)
      fail(400, '任职有效期不正确');
    const member = await repository.memberRow(memberId);
    if (!member) fail(404, '成员不存在');
    const { context } = await requireMemberPermission(actor, member);
    const targetState = await editableMember(repository, context, member, evaluate);
    const departments = await repository.listDepartments();
    const assignmentType = input.assignmentType || 'primary';
    const effectiveFrom = input.effectiveFrom;
    const effectiveTo =
      input.effectiveTo ||
      (assignmentType === 'primary'
        ? academicYear(effectiveFrom).effectiveTo
        : nextYearDate(effectiveFrom));
    if (assignmentType !== 'primary') {
      input = { ...input, departmentId: departments.find((item) => item.code === 'hardware')?.id };
    }
    inputString(input, 'departmentId', 80, true);
    await requireMemberPermission(actor, member, { departmentIds: [input.departmentId as string] });
    const unit = departments.find((item) => item.id === input.departmentId);
    if (!unit) fail(400, '请选择有效组织');
    if (input.assignmentType === 'exchange' && unit.code !== 'hardware')
      fail(400, '交流维修的组织关联不正确');
    if (
      input.assignmentType !== undefined &&
      input.assignmentType !== 'primary' &&
      (input.positionCode || 'member') !== 'member'
    )
      fail(400, '附加任职不能设置管理职务');
    if (
      (input.assignmentType || 'primary') === 'primary' &&
      !positionsFor(unit).includes(input.positionCode || 'member')
    )
      fail(400, '职位与组织不匹配');
    const membership = {
      ...input,
      departmentId: unit.id,
      effectiveFrom,
      effectiveTo,
      assignmentType,
      positionCode: input.positionCode || 'member',
      isPrimary: (input.assignmentType || 'primary') === 'primary'
    };
    if (
      globalLeadershipPositions.includes(membership.positionCode) &&
      !canManageGlobalAppointments(context)
    )
      fail(403, '设置跨校区管理任职需要两个校区的人员管理权限');
    const existing = await repository.listMemberships(memberId);
    if (
      membership.isPrimary &&
      member.retired_effective_from &&
      member.retired_effective_to &&
      periodsOverlap(
        effectiveFrom,
        effectiveTo,
        member.retired_effective_from,
        member.retired_effective_to
      )
    )
      fail(409, '有效期与退休老登身份重叠，请先撤销退休身份或调整日期');
    if (
      !membership.isPrimary &&
      existing.some(
        (item) =>
          item.assignmentType === input.assignmentType &&
          periodsOverlap(effectiveFrom, effectiveTo, item.effectiveFrom, item.effectiveTo)
      )
    ) {
      fail(409, '该独立身份已存在重叠有效期，请在现有记录中管理');
    }
    if (input.replacesMembershipId) {
      const previous = existing.find((item) => item.id === input.replacesMembershipId);
      if (
        !membership.isPrimary ||
        !previous?.isPrimary ||
        previous.effectiveFrom >= effectiveFrom ||
        (previous.effectiveTo && previous.effectiveTo < effectiveFrom)
      )
        fail(409, '接替任职或生效日期不正确');
      if (
        globalLeadershipPositions.includes(previous.positionCode) &&
        !canManageGlobalAppointments(context)
      )
        fail(403, '接替该任职需要两个校区的人员管理权限');
      membership.replacesRevision = previous.revision;
    }
    if (
      membership.isPrimary &&
      existing.some(
        (item) =>
          item.id !== input.replacesMembershipId &&
          item.isPrimary &&
          periodsOverlap(effectiveFrom, effectiveTo, item.effectiveFrom, item.effectiveTo)
      )
    )
      fail(409, '主部门任职重叠，请先结束原任职后再调岗');
    return { input: membership, context, targetState };
  }

  async function addMembership(actor: StaffAccountDto, memberId: string, input: MembershipInput) {
    const combined = input?.memberships !== undefined;
    const entries = (combined ? input.memberships : [input]) as MembershipInput[];
    if (
      !Array.isArray(entries) ||
      !entries.length ||
      entries.length > 3 ||
      entries.some((item) => !item || typeof item !== 'object')
    )
      fail(400, '请选择正式部门或至少一种独立身份');
    if (new Set(entries.map((item) => item.assignmentType || 'primary')).size !== entries.length)
      fail(400, '同一次新增不能重复选择任职类型');
    const prepared = [];
    for (const entry of entries) {
      prepared.push(
        await prepareMembership(
          actor,
          memberId,
          combined
            ? {
                ...entry,
                revision: input.revision,
                effectiveFrom: input.effectiveFrom,
                effectiveTo: input.effectiveTo,
                requestId: input.requestId
              }
            : (entry as MembershipInput)
        )
      );
    }
    const { context, targetState } = prepared[0];
    const revision = prepared[0].input.revision;
    if (typeof revision !== 'number') fail(400, '成员版本不正确');
    const memberships = prepared.map((item) => item.input);
    const result = await repository.addMembership(
      memberId,
      combined ? memberships : memberships[0],
      revision,
      {
        actorMemberId: context.actor.memberId,
        actorAccount: actor.account,
        authVersion: context.authVersion,
        action: 'organization.membership.updated',
        targetAccountVersion: targetState.account,
        after: combined ? { memberships } : memberships[0],
        requestId: input.requestId
      }
    );
    if (!result) fail(409, '成员版本或任职范围已变化，请刷新');
    return result;
  }

  async function memberAudit(actor: StaffAccountDto, memberId: string) {
    const member = await repository.memberRow(memberId);
    if (!member) fail(404, '成员不存在');
    const { context, memberships } = await requireMemberPermission(actor, member);
    if (!canReadMemberAudit(context, member, memberships))
      fail(403, '完整人员审计需要覆盖两个校区的管理权限');
    return { items: await repository.memberAudit(memberId) };
  }

  async function endMembership(
    actor: StaffAccountDto,
    memberId: string,
    membershipId: string,
    input: MemberInput
  ) {
    const effectiveTo = input.effectiveTo;
    if (
      typeof input?.revision !== 'number' ||
      !Number.isInteger(input.revision) ||
      input.revision < 0 ||
      !validDate(effectiveTo)
    )
      fail(400, '任职版本或结束日期不正确');
    const memberships = await repository.listMemberships(memberId);
    const existing = memberships.find((item) => item.id === membershipId);
    if (!existing) fail(404, '任职关系不存在');
    const member = await repository.memberRow(memberId);
    if (!member) fail(404, '成员不存在');
    const { context } = await requireMemberPermission(actor, member, {
      departmentIds: [existing.departmentId]
    });
    const targetState = await editableMember(repository, context, member, evaluate);
    if (
      globalLeadershipPositions.includes(existing.positionCode) &&
      !canManageGlobalAppointments(context)
    )
      fail(403, '管理该任职需要两个校区的人员管理权限');
    const correcting = input.effectiveFrom !== undefined;
    const effectiveFrom = correcting ? input.effectiveFrom : existing.effectiveFrom;
    if (
      !validDate(effectiveFrom) ||
      effectiveTo < effectiveFrom ||
      (correcting && effectiveTo === effectiveFrom)
    )
      fail(400, '任职有效期不正确');
    if (
      correcting &&
      (input.memberRevision !== member.revision || typeof input.memberRevision !== 'number')
    )
      fail(409, '成员资料已变化，请刷新后重试');
    if (
      correcting &&
      memberships.some(
        (post) =>
          post.id !== existing.id &&
          post.assignmentType === existing.assignmentType &&
          periodsOverlap(effectiveFrom, effectiveTo, post.effectiveFrom, post.effectiveTo)
      )
    )
      fail(409, '该时间段与另一条任职记录重叠');
    if (
      correcting &&
      existing.isPrimary &&
      member.retired_effective_from &&
      member.retired_effective_to &&
      periodsOverlap(
        effectiveFrom,
        effectiveTo,
        member.retired_effective_from,
        member.retired_effective_to
      )
    )
      fail(409, '有效期与退休老登身份重叠');
    const result = await repository.endMembership(
      memberId,
      membershipId,
      effectiveTo,
      input.revision,
      {
        actorMemberId: context.actor.memberId,
        actorAccount: actor.account,
        authVersion: context.authVersion,
        action: correcting ? 'organization.membership.corrected' : 'organization.membership.ended',
        targetAccountVersion: targetState.account,
        sourceRef: publicResourceRef('organization', 'membership', membershipId),
        before: existing,
        after: { ...existing, effectiveFrom, effectiveTo },
        requestId: input.requestId,
        reason: input.reason
      },
      correcting ? { effectiveFrom, memberRevision: member.revision } : undefined
    );
    if (!result) fail(409, '任职已被其他操作修改，请刷新');
    return result;
  }

  async function importEducation(
    actor: StaffAccountDto,
    input: MemberInput & {
      collegeByStudentId?: Record<string, unknown>;
      expectedRevisions?: Record<string, unknown>;
    }
  ) {
    const context = await contextFor(actor);
    if (!context.permissions['members.manage']) fail(403, '缺少权限：members.manage');
    if (typeof input.csv !== 'string' || input.csv.length > 120000) fail(400, '名单文件过大');
    const rows = csvRows(String(input.csv || '').replace(/^\uFEFF/, ''));
    if (rows.length < 2 || rows.length > 201) fail(400, '每次请导入 1 至 200 名成员');
    const headers = (rows.shift() ?? []).map((value) => value.trim());
    if (headers.join(',') !== 'studentId,college') fail(400, '请使用 studentId,college 两列表头');
    const seen = new Set();
    const items = [];
    for (const [index, cells] of rows.entries()) {
      if (cells.length !== headers.length) fail(400, `第 ${index + 2} 行列数不正确`);
      const [studentId, enteredCollege] = cells.map((value) => value.trim());
      if (!/^\d{6,20}$/.test(studentId) || enteredCollege.length > 100)
        fail(400, `第 ${index + 2} 行学号或学院不正确`);
      if (seen.has(studentId)) fail(400, `学号 ${studentId} 重复`);
      seen.add(studentId);
      const mappedCollege = input.collegeByStudentId?.[studentId];
      const college =
        (typeof mappedCollege === 'string' ? mappedCollege.trim() : '') || enteredCollege;
      if (college && !isNeuCollege(college)) fail(400, `第 ${index + 2} 行学院不在可选列表中`);
      if (input.confirm && !college) fail(400, `请补全学号 ${studentId} 的学院`);
      const member = (await repository.listMembers({ studentId }))[0];
      if (!member) fail(400, `第 ${index + 2} 行学号未匹配到成员`);
      await requireMemberPermission(actor, member);
      await editableMember(repository, context, member, evaluate);
      items.push({
        memberId: member.memberId,
        studentId,
        name: member.name,
        major: member.major,
        college,
        revision: member.revision,
        oldCollege: member.college,
        oldMajor: member.major
      });
    }
    const previewToken = await tokenDigest(
      JSON.stringify(
        items.map(({ memberId, studentId, major, college, revision }) => ({
          memberId,
          studentId,
          major,
          college,
          revision
        }))
      )
    );
    if (!input.confirm) return { mode: 'preview', items, previewToken };
    if (input.previewToken !== previewToken) fail(409, '导入内容已变化，请重新预览');
    if (
      !items.every(
        (item) =>
          Number.isInteger(input.expectedRevisions?.[item.studentId]) &&
          input.expectedRevisions?.[item.studentId] === item.revision
      )
    )
      fail(409, '成员资料已变化，请重新预览');
    try {
      await repository.importEducation(items, {
        actorMemberId: context.actor.memberId,
        actorAccount: actor.account,
        authVersion: context.authVersion,
        action: 'identity.education.imported',
        sourceRef: publicResourceRef(
          'identity',
          'education-import',
          input.requestId || crypto.randomUUID()
        ),
        after: { count: items.length },
        requestId: input.requestId
      });
    } catch (error) {
      if (/integer overflow/.test(String(error instanceof Error ? error.message : error)))
        fail(409, '成员或权限已变化，请重新预览');
      throw error;
    }
    return { mode: 'confirmed', count: items.length };
  }
  return {
    memberTarget,
    memberList,
    memberDetail,
    memberAudit,
    updateMember,
    setRetiredElder,
    ownProfile,
    addMembership,
    endMembership,
    importMembers,
    createMember,
    importEducation
  };
}
