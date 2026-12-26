import type {
  OrganizationUnitDto,
  PositionCode,
  StaffProfileDto
} from '../../shared/staff-types.ts';

export interface MemberSetupDraft {
  homeCampusId: string;
  departmentId: string;
  positionCode: PositionCode;
  effectiveFrom: string;
  effectiveTo: string;
  authorizedCampuses: string[];
  exchangeParticipation: boolean;
  maintenanceParticipation: boolean;
}
import { Select, DatePicker } from './SelectionControls.tsx';
import { academicYear, addDays, dateKey, nextYearDate, validDate } from '../../shared/time.ts';
import { globalLeadershipPositions } from '../../shared/staff-organization.ts';
import {
  DepartmentAppointmentFields,
  AdditionalMembershipFields
} from './MemberAppointmentFields.tsx';

export const newMemberSetup = (user: Pick<StaffProfileDto, 'homeCampus'>): MemberSetupDraft => ({
  homeCampusId: user.homeCampus === '浑南' ? 'campus-hunnan' : 'campus-nanhu',
  departmentId: '',
  positionCode: 'member',
  effectiveFrom: '',
  effectiveTo: '',
  authorizedCampuses: [],
  exchangeParticipation: false,
  maintenanceParticipation: false
});
export const memberDefaults = (setup: MemberSetupDraft) => ({ ...setup });
export function MemberSetup({
  value,
  onChange,
  departments,
  bulkImport = false,
  canAuthorize = false,
  disabled = false
}: {
  value: MemberSetupDraft;
  onChange: (value: MemberSetupDraft) => void;
  departments: readonly OrganizationUnitDto[];
  bulkImport?: boolean;
  canAuthorize?: boolean;
  disabled?: boolean;
}) {
  const change = (patch: Partial<MemberSetupDraft>) => onChange({ ...value, ...patch });
  const today = dateKey();
  const start =
    value.effectiveFrom || (value.departmentId ? academicYear(today).effectiveFrom : today);
  const end =
    value.effectiveTo ||
    (validDate(start)
      ? value.departmentId
        ? academicYear(start).effectiveTo
        : nextYearDate(start)
      : '');
  const bothCampuses =
    !!value.departmentId && globalLeadershipPositions.includes(value.positionCode);
  const showDates =
    !bulkImport &&
    (value.departmentId || value.exchangeParticipation || value.maintenanceParticipation);
  return (
    <fieldset className="workspace-form-fields" disabled={disabled}>
      <DepartmentAppointmentFields value={value} onChange={onChange} departments={departments} />
      {!bulkImport && <AdditionalMembershipFields value={value} onChange={onChange} />}
      <div className="react-form-grid">
        <label>
          所属校区
          <Select
            data-track="staff.membersetup.select.1"
            value={value.homeCampusId}
            onChange={(event) => change({ homeCampusId: event.target.value })}
          >
            <option value="campus-nanhu">南湖</option>
            <option value="campus-hunnan">浑南</option>
          </Select>
        </label>
      </div>
      {showDates && (
        <div className="react-form-grid">
          <label>
            生效日期
            <DatePicker
              data-track="staff.membersetup.input.2"
              required
              value={start}
              onChange={(event) => change({ effectiveFrom: event.target.value })}
            />
          </label>
          <label>
            最后有效日
            <DatePicker
              data-track="staff.membersetup.effective-to"
              min={validDate(start) ? start : undefined}
              value={validDate(end) ? addDays(end, -1) : ''}
              onChange={(event) =>
                change({
                  effectiveTo: validDate(event.target.value) ? addDays(event.target.value, 1) : ''
                })
              }
            />
          </label>
        </div>
      )}
      {canAuthorize && (
        <fieldset className="workspace-campus-options workspace-campus-readonly" disabled>
          <legend>{bothCampuses && start > today ? '任职生效后的授权校区' : '授权校区'}</legend>
          {[
            ['campus-nanhu', '南湖'],
            ['campus-hunnan', '浑南']
          ].map(([id, name]) => (
            <label className="workspace-check" key={id}>
              <input
                data-track="staff.membersetup.input.3"
                type="checkbox"
                checked={bothCampuses || value.homeCampusId === id}
                disabled
              />
              <span>{name}</span>
            </label>
          ))}
        </fieldset>
      )}
    </fieldset>
  );
}
