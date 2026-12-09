import type { FormEvent } from 'react';
import type { MemberDto, OrganizationUnitDto, StaffProfileDto } from '../../shared/staff-types.ts';
import type { FieldErrors, ItemsResponse } from '../../shared/api-types.ts';
import { failureFrom } from '../../shared/api-types.ts';
import { Select } from './SelectionControls.tsx';
import { useQuery } from '@tanstack/react-query';
import { useContext, useRef, useState } from 'react';
import { ActivityContext, Modal, Notice } from './field/ui';
import { request } from './request.ts';
import { staffPermission } from '../../shared/staff-access.ts';
import { NEU_COLLEGES, suggestedCollegeCampus } from '../../shared/neu-colleges.ts';
import { MemberSetup, newMemberSetup, memberDefaults } from './MemberSetup.tsx';

export function MemberCreate({
  user,
  onClose,
  onSaved,
  onExisting
}: {
  user: StaffProfileDto;
  onClose: () => void;
  onSaved: (member: MemberDto) => unknown;
  onExisting: (member: Pick<MemberDto, 'memberId' | 'name'>) => unknown;
}) {
  const [profile, setProfile] = useState({ studentId: '', name: '', college: '', major: '' });
  const [setup, setSetup] = useState(() => newMemberSetup(user));
  const [campusEdited, setCampusEdited] = useState(false);
  const canAuthorize = staffPermission(user, 'accounts.manage');
  const departmentsQuery = useQuery<ItemsResponse<OrganizationUnitDto>>({
    queryKey: ['/api/organization/departments'],
    enabled: useContext(ActivityContext),
    staleTime: 5 * 60000,
    refetchInterval: false
  });
  const departments = departmentsQuery.data?.items || [];
  const [error, setError] = useState(''),
    [existing, setExisting] = useState<FieldErrors | null | undefined>(null),
    [busy, setBusy] = useState(false);
  const lock = useRef(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setExisting(null);
    try {
      const data = await request<{ member: MemberDto }>('/api/members', {
        method: 'POST',
        body: {
          ...profile,
          ...memberDefaults(setup),
          requestId: crypto.randomUUID()
        }
      });
      onSaved(data.member);
      onClose();
    } catch (failureValue) {
      const failure = failureFrom(failureValue);
      setError(failure.message);
      if (failure.code === 'MEMBER_EXISTS') setExisting(failure.fields);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal title="新增人员" sidePanel dismissible={!busy} onClose={onClose}>
      <form data-track="staff.membercreate.form.1" className="workspace-form" onSubmit={save}>
        <fieldset className="workspace-form-fields" disabled={busy}>
          <div className="react-form-grid">
            <label>
              学号
              <input
                data-track="staff.membercreate.input.2"
                required
                inputMode="numeric"
                pattern="[0-9]{6,20}"
                maxLength={20}
                value={profile.studentId}
                onChange={(event) => setProfile({ ...profile, studentId: event.target.value })}
              />
            </label>
            <label>
              姓名
              <input
                data-track="staff.membercreate.input.3"
                required
                maxLength={80}
                value={profile.name}
                onChange={(event) => setProfile({ ...profile, name: event.target.value })}
              />
            </label>
            <label>
              学院
              <Select
                data-track="staff.membercreate.select.4"
                value={profile.college}
                onChange={(event) => {
                  const college = event.target.value;
                  setProfile({ ...profile, college });
                  const suggestion = suggestedCollegeCampus(college);
                  if (suggestion && !campusEdited) setSetup({ ...setup, homeCampusId: suggestion });
                }}
              >
                <option value="">待补充</option>
                {NEU_COLLEGES.map((college) => (
                  <option key={college}>{college}</option>
                ))}
              </Select>
            </label>
            <label>
              专业
              <input
                data-track="staff.membercreate.input.5"
                maxLength={100}
                value={profile.major}
                onChange={(event) => setProfile({ ...profile, major: event.target.value })}
              />
            </label>
          </div>
        </fieldset>
        <MemberSetup
          value={setup}
          onChange={(value) => {
            if (value.homeCampusId !== setup.homeCampusId) setCampusEdited(true);
            setSetup(value);
          }}
          departments={departments}
          disabled={busy}
          canAuthorize={canAuthorize}
        />
        <Notice>{error || departmentsQuery.error?.message}</Notice>
        {existing && (
          <button
            data-track="staff.membercreate.button.6"
            type="button"
            disabled={busy}
            onClick={() => {
              onClose();
              onExisting({ memberId: existing.memberId, name: existing.name });
            }}
          >
            打开现有人员
          </button>
        )}
        <div className="field-actions">
          <button
            data-track="staff.membercreate.button.7"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </button>
          <button
            data-track="staff.membercreate.button.8"
            className="react-primary"
            disabled={busy}
          >
            {busy ? '正在新增…' : '新增人员'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
