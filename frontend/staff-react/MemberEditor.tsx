import type { ItemsResponse } from '../../shared/api-types.ts';
import { failureFrom } from '../../shared/api-types.ts';
import type { MemberDto, OrganizationUnitDto, StaffProfileDto } from '../../shared/staff-types.ts';
import type { MemberDetailDto } from './management-types.ts';
import { Select } from './SelectionControls.tsx';
import { RefreshButton } from './WorkspaceToolbar.tsx';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useContext, useEffect, useRef, useState } from 'react';
import { request } from './request.ts';
import { ActivityContext, Modal } from './field/ui';
import { WorkspaceSections } from './WorkspaceSections';
import { StaffIdentity } from './StaffIdentity';
import { pendingEditors, useUnsavedChanges } from './useUnsavedChanges.ts';
import { UnsavedChangesDialog } from './UnsavedChangesDialog.tsx';
import { NEU_COLLEGES } from '../../shared/neu-colleges.ts';
import { MemberMemberships } from './MemberMemberships.tsx';
import { MemberAccount } from './MemberAccount.tsx';
import { MemberHistory } from './MemberHistory.tsx';
import { staffPermission } from '../../shared/staff-access.ts';

const campuses = [
  { id: 'campus-nanhu', name: '南湖' },
  { id: 'campus-hunnan', name: '浑南' }
];

export function MemberEditor({
  user,
  member,
  onClose,
  onSaved
}: {
  user: StaffProfileDto;
  member: Pick<MemberDto, 'memberId' | 'name'> &
    Partial<Pick<MemberDto, 'college' | 'major' | 'homeCampusId' | 'status' | 'studentId'>>;
  onClose: () => void;
  onSaved: () => unknown;
}) {
  const active = useContext(ActivityContext),
    lock = useRef(false);
  const client = useQueryClient();
  const queryKey = [`/api/members/${encodeURIComponent(member.memberId)}`];
  const result = useQuery<MemberDetailDto>({
    queryKey,
    enabled: active,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  });
  const detail = result.data;
  const initialized = useRef(false);
  const profileRevision = useRef<number | null>(null);
  const [profile, setProfile] = useState({
    name: member.name,
    college: member.college || '',
    major: member.major || '',
    homeCampusId: member.homeCampusId || '',
    status: member.status || ''
  });
  const [studentId, setStudentId] = useState(member.studentId || '');
  const profileCampuses = campuses.filter(
    (campus) =>
      campus.id === detail?.member.homeCampusId ||
      detail?.actions?.editableHomeCampuses?.includes(campus.id)
  );
  const departmentsQuery = useQuery<ItemsResponse<OrganizationUnitDto>>({
    queryKey: ['/api/organization/departments'],
    enabled: active,
    staleTime: 5 * 60000,
    refetchInterval: false
  });
  const departments = departmentsQuery.data?.items || [];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [section, setSection] = useState('profile'),
    [nextAction, setNextAction] = useState<{ run: () => void } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState('');
  const [membershipDirty, setMembershipDirty] = useState(false);
  const [accountDirty, setAccountDirty] = useState(false);
  const profileDirty =
    detail &&
    (studentId !== (detail.member.studentId || '') ||
      profile.status !== detail.member.status ||
      (['name', 'college', 'major', 'homeCampusId'] as const).some(
        (key) => profile[key] !== detail.member[key]
      ));
  const dirty = profileDirty || membershipDirty || accountDirty;
  const profileForm = useUnsavedChanges({
    dirty: !!profileDirty,
    active,
    busy,
    save: saveProfile,
    discard: () => {
      if (!detail) return;
      setStudentId(detail.member.studentId || '');
      setProfile({
        name: detail.member.name,
        college: detail.member.college,
        major: detail.member.major,
        homeCampusId: detail.member.homeCampusId,
        status: detail.member.status
      });
    }
  });
  useEffect(() => {
    if (!detail || initialized.current) return;
    initialized.current = true;
    setStudentId(detail.member.studentId || '');
    profileRevision.current = detail.member.revision;
    setProfile({
      name: detail.member.name,
      college: detail.member.college,
      major: detail.member.major,
      homeCampusId: detail.member.homeCampusId,
      status: detail.member.status
    });
  }, [detail]);
  async function saveProfile(event: { preventDefault(): void }) {
    event.preventDefault();
    if (lock.current || !detail) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { status, ...fields } = profile;
      const data = await request<{ member: MemberDto }>(
        `/api/members/${encodeURIComponent(member.memberId)}`,
        {
          method: 'PATCH',
          body: {
            ...fields,
            ...(status !== detail.member.status ? { status } : {}),
            ...(studentId !== (detail.member.studentId || '') ? { studentId } : {}),
            revision: profileRevision.current
          }
        }
      );
      await client.cancelQueries({ queryKey: queryKey });
      client.setQueryData<MemberDetailDto>(
        queryKey,
        (current) =>
          current && {
            ...current,
            member: {
              ...current.member,
              ...data.member,
              memberships: current.member.memberships
            }
          }
      );
      profileRevision.current = data.member.revision;
      setMessage('成员资料已保存');
      onSaved();
      return true;
    } catch (err) {
      setError(failureFrom(err).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function navigate(run: () => void) {
    if (busy || leaving) return;
    if (dirty) {
      setLeaveError('');
      setNextAction({ run });
    } else run();
  }
  async function finishNavigation(save: boolean) {
    if (!nextAction || leaving) return;
    setLeaving(true);
    setLeaveError('');
    try {
      for (const editor of pendingEditors()) {
        if (save && (await editor.save()) !== true)
          throw new Error('保存失败，请检查当前填写内容。');
        if (!save) editor.discard();
      }
      setNextAction(null);
      nextAction.run();
    } catch (failure) {
      setLeaveError(failureFrom(failure).message);
    } finally {
      setLeaving(false);
    }
  }
  async function reload() {
    await client.invalidateQueries({ queryKey, refetchType: 'none' });
    const { data } = await result.refetch({ throwOnError: true });
    if (!data) throw new Error('人员资料读取失败');
    if (!profileDirty) {
      setStudentId(data.member.studentId || '');
      profileRevision.current = data.member.revision;
      setProfile({
        name: data.member.name,
        college: data.member.college,
        major: data.member.major,
        homeCampusId: data.member.homeCampusId,
        status: data.member.status
      });
    }
    void client.invalidateQueries({ queryKey: [`${queryKey[0]}/audit`] });
    onSaved();
  }
  return (
    <Modal
      title={detail?.member.name || member.name}
      className="member-detail-dialog"
      sidePanel
      dismissible={!busy}
      onClose={() => navigate(onClose)}
    >
      <div className="member-detail-editor">
        {nextAction && (
          <UnsavedChangesDialog
            busy={leaving}
            error={leaveError}
            onCancel={() => setNextAction(null)}
            onDiscard={() => void finishNavigation(false)}
            onSave={() => void finishNavigation(true)}
          />
        )}
        <div>
          <div className="member-detail-summary">
            {detail && <StaffIdentity identities={detail.member.identities} />}
            <RefreshButton
              data-track="staff.membereditor.refreshbutton.20"
              disabled={busy || !!dirty}
              label="刷新人员详情"
              onRefresh={() => reload()}
            />
          </div>
          <WorkspaceSections
            label="成员详情"
            value={section}
            onChange={(next) => {
              if (next !== section) navigate(() => setSection(next));
            }}
            items={[
              { id: 'profile', label: '基本资料' },
              { id: 'memberships', label: '任职与身份' },
              ...(staffPermission(user, 'accounts.manage')
                ? [{ id: 'participation', label: '账号管理' }]
                : []),
              ...(detail?.actions?.readAudit === false
                ? []
                : [{ id: 'history', label: '操作记录' }])
            ]}
          />
          {(error || result.error || departmentsQuery.error) && (
            <p data-motion-value="text" className="react-error" role="alert">
              {error || result.error?.message || departmentsQuery.error?.message}
            </p>
          )}
          {message && (
            <p data-motion-value="text" role="status">
              {message}
            </p>
          )}
          <form
            data-track="staff.membereditor.form.3"
            ref={profileForm}
            hidden={section !== 'profile'}
            onSubmit={saveProfile}
          >
            <fieldset
              className="workspace-form-fields"
              aria-busy={!detail && !error}
              disabled={busy || !detail || detail.actions?.edit === false}
            >
              <legend>成员资料{profileDirty ? ' · 未保存' : ''}</legend>
              <label>
                姓名
                <input
                  data-track="staff.membereditor.input.4"
                  required
                  data-motion-value="field"
                  value={profile.name}
                  onChange={(event) => setProfile({ ...profile, name: event.target.value })}
                />
              </label>
              <label>
                学号
                <input
                  data-track="staff.membereditor.student-id"
                  value={studentId}
                  readOnly={!!detail?.account}
                  inputMode="numeric"
                  pattern={detail?.account ? undefined : '[0-9]{6,20}'}
                  onChange={(event) => setStudentId(event.target.value)}
                />
              </label>
              <label>
                所属校区
                <span className="workspace-native-select">
                  <Select
                    data-track="staff.membereditor.select.5"
                    data-motion-value="field"
                    value={profile.homeCampusId}
                    disabled={profileCampuses.length < 2}
                    onChange={(event) =>
                      setProfile({ ...profile, homeCampusId: event.target.value })
                    }
                  >
                    {profileCampuses.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </Select>
                  <span className="workspace-chevron" aria-hidden="true" />
                </span>
              </label>
              <label>
                学院
                <span className="workspace-native-select">
                  <Select
                    data-track="staff.membereditor.select.6"
                    data-motion-value="field"
                    value={profile.college}
                    onChange={(event) => setProfile({ ...profile, college: event.target.value })}
                  >
                    <option value="">待补充</option>
                    {profile.college && !NEU_COLLEGES.includes(profile.college) && (
                      <option value={profile.college}>{profile.college}</option>
                    )}
                    {NEU_COLLEGES.map((college) => (
                      <option key={college} value={college}>
                        {college}
                      </option>
                    ))}
                  </Select>
                  <span className="workspace-chevron" aria-hidden="true" />
                </span>
              </label>
              <label>
                人员状态
                <span className="workspace-native-select">
                  <Select
                    data-track="staff.membereditor.select.7"
                    data-motion-value="field"
                    value={profile.status}
                    onChange={(event) =>
                      setProfile({ ...profile, status: event.target.value as MemberDto['status'] })
                    }
                  >
                    <option value="active">启用</option>
                    <option value="inactive">停用</option>
                  </Select>
                  <span className="workspace-chevron" aria-hidden="true" />
                </span>
                <small>停用后，此人无法登录和参与业务，原有记录保留。</small>
              </label>
              <label>
                专业
                <input
                  data-track="staff.membereditor.input.8"
                  maxLength={100}
                  value={profile.major}
                  onChange={(event) => setProfile({ ...profile, major: event.target.value })}
                />
              </label>
              <button data-track="staff.membereditor.button.9" className="react-primary">
                保存资料
              </button>
            </fieldset>
          </form>

          {!detail ? (
            error || result.error ? (
              <button
                data-track="staff.membereditor.button.10"
                onClick={() => {
                  setError('');
                  result.refetch();
                }}
              >
                重新读取成员资料
              </button>
            ) : null
          ) : (
            <>
              {(section === 'memberships' || membershipDirty) && (
                <div hidden={section !== 'memberships'}>
                  <MemberMemberships
                    detail={detail}
                    departments={departments}
                    onSaved={reload}
                    onDirty={setMembershipDirty}
                    onBusy={setBusy}
                  />
                </div>
              )}
              {(section === 'participation' || accountDirty) &&
                staffPermission(user, 'accounts.manage') && (
                  <div hidden={section !== 'participation'}>
                    <MemberAccount
                      user={user}
                      detail={detail}
                      onDirty={setAccountDirty}
                      onBusy={setBusy}
                      onSaved={async () => {
                        await client.cancelQueries({ queryKey });
                        const { data } = await result.refetch({ throwOnError: true });
                        if (!data) throw new Error('人员资料读取失败');
                        profileRevision.current = data.member.revision;
                        if (!profileDirty)
                          setProfile({
                            name: data.member.name,
                            college: data.member.college,
                            major: data.member.major,
                            homeCampusId: data.member.homeCampusId,
                            status: data.member.status
                          });
                        onSaved();
                      }}
                    />
                  </div>
                )}
              {section === 'history' && <MemberHistory memberId={member.memberId} />}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
