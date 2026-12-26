import type {
  AttendancePeriod,
  AttendanceMatrix,
  VolunteerReport,
  VolunteerReportRow
} from '../../shared/attendance-types.ts';
import type { StaffProfileDto } from '../../shared/staff-types.ts';
import type { AttendanceHistoryTarget } from './AttendanceHistory.tsx';

interface ReportsProps {
  user: StaffProfileDto;
  canExport?: boolean;
  embedded?: boolean;
  campuses?: { id: string; name: string }[];
  onOpenPerson?: (target: AttendanceHistoryTarget) => void;
}
import { failureFrom } from '../../shared/api-types.ts';
import { track } from '../../shared/telemetry-client.ts';
import { useContext, useState } from 'react';
import { ActivityContext } from './field/ui';
import { useWorkspacePeriod, useWorkspaceValue } from './workspace-session';
import { WorkspaceHeader } from './WorkspaceHeader';
import { AttendanceReportSettings } from './AttendanceReportSettings.tsx';
import { CampusScope } from './CampusScope.tsx';
import { archivePeriod } from '../../shared/archive.ts';
import { DatePicker, Select } from './SelectionControls.tsx';
import { RefreshTarget, useRefreshTab } from './WorkspaceToolbar.tsx';
import { WeeklyAttendanceExport } from './WeeklyAttendanceExport.tsx';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { dateKey } from '../../shared/time.ts';
import { AttendanceHistory } from './AttendanceHistory.tsx';
import { MemberEditor } from './MemberEditor.tsx';
import { staffPermission } from '../../shared/staff-access.ts';
import { preferredCampus } from './campus-preference.ts';

const monthNow = () => dateKey().slice(0, 7);

function MonthPicker({ value, onChange }: { value: string; onChange(value: string): void }) {
  return (
    <label className="report-month-picker">
      月份
      <DatePicker
        data-track="staff.attendancereports.button.2"
        mode="month"
        value={value}
        min="2000-01"
        max="2100-12"
        required
        label="选择报表月份"
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function PeriodPicker({
  period,
  month,
  onChange
}: {
  period: string;
  month: string;
  onChange: (month: string) => void;
}) {
  if (period === 'month') return <MonthPicker value={month} onChange={onChange} />;
  const selected = archivePeriod(period, month + '-01').first.slice(0, 7);
  const today = archivePeriod(period).first.slice(0, 7);
  const latest = today > selected ? today : selected;
  const options = [];
  for (let value = latest; value >= '2000-01'; ) {
    const range = archivePeriod(period, value + '-01');
    options.push(
      <option key={value} value={value}>
        {value.replace('-', '.') + ' – ' + range.last.slice(0, 7).replace('-', '.')}
      </option>
    );
    value = archivePeriod(
      period === 'term' ? 'previousTerm' : 'previousYear',
      range.first
    ).first.slice(0, 7);
  }
  return (
    <label className="report-month-picker">
      时间范围
      <Select
        data-track="staff.history.period-range"
        value={selected}
        onChange={(event) => onChange(event.target.value)}
      >
        {options}
      </Select>
    </label>
  );
}

function download(bytes: Uint8Array, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }));
  const link = document.createElement('a');
  link.setAttribute('data-track', 'staff.attendancereports.dynamic.download');
  link.href = url;
  link.download = filename;
  link.click();
  track('flow.result', { control: 'staff.attendancereports.dynamic.download', result: 'ok' });
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AttendanceReports({
  user,
  canExport = true,
  embedded = false,
  campuses = [],
  onOpenPerson
}: ReportsProps) {
  const active = useContext(ActivityContext);
  const refreshTab = useRefreshTab();
  const [month, setMonth] = useWorkspacePeriod('reportMonth', monthNow(), (value) =>
    /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
  );
  const defaultCampus = preferredCampus(
    user,
    campuses.map((campus) => campus.id)
  );
  const [chosenCampus, setCampusId] = useWorkspaceValue(
    'reportCampus',
    defaultCampus,
    (value) => value === '' || campuses.some((campus) => campus.id === value)
  );
  const campusId =
    campuses.length === 1
      ? campuses[0].id
      : chosenCampus === '' || campuses.some((campus) => campus.id === chosenCampus)
        ? chosenCampus
        : defaultCampus;
  const [weekly, setWeekly] = useState(false);
  const [tab, setTab] = useWorkspaceValue(
    'reportTab',
    'volunteer',
    (value) => canExport && value === 'matrix'
  );
  const [historyPeriod, setPeriod] = useWorkspaceValue('attendancePeriod', 'month', (value) =>
    ['month', 'term', 'schoolYear'].includes(value)
  );
  const period = tab === 'matrix' ? historyPeriod : 'month';
  const queryMonth =
    period === 'month' ? month : archivePeriod(period, month + '-01').first.slice(0, 7);
  const client = useQueryClient();
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const [editingMember, setEditingMember] = useState<VolunteerReportRow | null>(null);
  const result = useQuery<AttendanceMatrix | AttendancePeriod | VolunteerReport>({
    queryKey: [
      tab === 'volunteer' ? '/api/attendance/volunteer-report' : '/api/attendance/matrix',
      {
        month: queryMonth,
        ...(period !== 'month' ? { period } : {}),
        ...(campusId ? { campusId } : {})
      }
    ],
    enabled: canExport && active,
    refetchInterval: false
  });
  const report = result.data;
  const volunteer = report && 'weeks' in report ? report : undefined;
  const overview = report && 'people' in report ? report : undefined;
  const matrix = report && 'rows' in report ? report : undefined;
  function openHistoryPerson(target: AttendanceHistoryTarget) {
    const { campusId, memberId, month } = target;
    const key = ['/api/attendance/matrix', { campusId, memberId, month }];
    const cached = client.getQueryState(key);
    if (
      !result.isStale &&
      !cached?.isInvalidated &&
      result.dataUpdatedAt > (cached?.dataUpdatedAt ?? 0)
    ) {
      const row = matrix?.rows.find(
        (item) => item.campusId === campusId && item.memberId === memberId
      );
      if (row && matrix?.month === month) {
        client.setQueryData<AttendanceMatrix>(
          key,
          {
            month,
            dates: row.entries.map((entry) => entry.businessDate).sort(),
            rows: [row]
          },
          { updatedAt: result.dataUpdatedAt }
        );
      }
    }
    onOpenPerson?.(target);
  }
  const busy = result.isPending;
  const missing =
    tab === 'volunteer'
      ? volunteer?.weeks.flatMap((week) =>
          week.campuses.flatMap((campus) =>
            campus.rows.filter((row) => !row.college || !row.studentId)
          )
        ) || []
      : [];
  const missingPeople = [...new Map(missing.map((row) => [row.memberId, row])).values()];
  async function refreshMemberReports() {
    await client.invalidateQueries({
      predicate: (query) =>
        String(query.queryKey[0]).startsWith('/api/members') ||
        [
          '/api/attendance/volunteer-report',
          '/api/attendance/weekly-summary',
          '/api/me/volunteer-summary'
        ].includes(query.queryKey[0] as string)
    });
  }
  const totalRows =
    tab === 'volunteer'
      ? volunteer?.weeks.reduce(
          (count: number, week) =>
            count + week.campuses.reduce((sum, campus) => sum + campus.rows.length, 0),
          0
        ) || 0
      : matrix?.rows.length || 0;
  async function exportFile(selectedReport = matrix) {
    if (!report || busy || downloading || missing.length) return;
    setDownloading(true);
    setError('');
    try {
      const builders = await import('./report-xlsx.ts');
      if (tab === 'volunteer' && volunteer) {
        const templateResponse = await fetch('/assets/volunteer-register-template.xlsx');
        if (!templateResponse.ok) throw new Error('志愿登记表模板加载失败，请重试');
        const template = new Uint8Array(await templateResponse.arrayBuffer());
        download(
          builders.volunteerZip(volunteer, template),
          `先锋志愿登记表-${month}.zip`,
          'application/zip'
        );
      } else if (selectedReport) {
        download(
          builders.attendanceMatrixWorkbook(selectedReport),
          `考勤记录-${month}.xlsx`,
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
      }
    } catch (failureValue) {
      const failure = failureFrom(failureValue);
      setError(failure.message);
    } finally {
      setDownloading(false);
    }
  }
  return (
    <section className="react-page attendance-reports" data-view={tab}>
      {!embedded && (
        <WorkspaceHeader group="排班考勤" title={canExport ? '报表导出' : '导出规则'} />
      )}
      {canExport && (
        <>
          <div className="report-type-switch" role="group" aria-label="报表类型">
            <button
              data-track="staff.attendancereports.button.8"
              type="button"
              aria-pressed={tab === 'volunteer'}
              {...refreshTab(tab === 'volunteer', () => setTab('volunteer'))}
            >
              志愿时长
            </button>
            <button
              data-track="staff.attendancereports.button.9"
              type="button"
              aria-pressed={tab === 'matrix'}
              {...refreshTab(tab === 'matrix', () => setTab('matrix'))}
            >
              考勤记录
            </button>
          </div>
          <div hidden={tab !== 'volunteer'}>
            <AttendanceReportSettings
              active={active && tab === 'volunteer'}
              onSaved={() => {
                Promise.all(
                  [
                    '/api/attendance/volunteer-report',
                    '/api/attendance/matrix',
                    '/api/me/volunteer-summary'
                  ].map((path) => client.invalidateQueries({ queryKey: [path] }))
                );
              }}
            />
          </div>
          <div className="report-controls">
            <div className="history-period-controls">
              {tab === 'matrix' && (
                <label className="report-month-picker">
                  统计范围
                  <Select
                    data-track="staff.history.period"
                    value={period}
                    onChange={(event) => setPeriod(event.target.value)}
                  >
                    <option value="month">按月</option>
                    <option value="term">按学期</option>
                    <option value="schoolYear">按学年</option>
                  </Select>
                </label>
              )}
              <PeriodPicker month={month} period={period} onChange={setMonth} />
            </div>
            <CampusScope
              data-track="staff.attendancereports.campusscope.12"
              label="报表校区"
              value={campusId}
              campuses={
                campuses.length > 1 ? [{ id: '', name: '全部授权校区' }, ...campuses] : campuses
              }
              onChange={(value) => {
                setCampusId(value);
              }}
            />
            <RefreshTarget
              updatedAt={result.dataUpdatedAt}
              failed={result.isError}
              data-track="staff.attendancereports.button.10"
              key={`${tab}:${period}:${queryMonth}:${campusId}`}
              onRefresh={() =>
                Promise.all([
                  result.refetch({ throwOnError: true, cancelRefetch: false }),
                  client.refetchQueries(
                    { queryKey: ['/api/attendance/report-settings'], type: 'active' },
                    { throwOnError: true, cancelRefetch: false }
                  )
                ])
              }
            />
            {tab === 'volunteer' && (
              <button
                data-track="staff.attendancereports.button.13"
                type="button"
                onClick={() => setWeekly(true)}
              >
                按周核算与导出
              </button>
            )}
          </div>
          {(error || result.error) && (
            <p className="react-error" role="alert">
              {error || result.error?.message}
            </p>
          )}
          <div className="report-results" aria-busy={busy}>
            {tab === 'volunteer' && (
              <div className="report-results-heading">
                <div>
                  <h2>{tab === 'volunteer' ? '逐周文件' : '考勤明细'}</h2>
                  <p aria-live="polite">
                    {!report
                      ? ''
                      : tab === 'volunteer'
                        ? `${volunteer?.weeks.length || 0} 周 · ${totalRows} 条登记`
                        : `${matrix?.dates.length || 0} 个有记录日期 · ${totalRows} 条人员记录`}
                  </p>
                </div>
                {tab === 'volunteer' && (
                  <button
                    data-track="staff.attendancereports.button.11"
                    type="button"
                    className="field-primary report-download"
                    disabled={busy || downloading || !report || !!missing.length}
                    onClick={() => exportFile()}
                  >
                    {downloading
                      ? '正在生成…'
                      : missing.length
                        ? '补全资料后下载'
                        : tab === 'volunteer'
                          ? '下载逐周文件'
                          : '下载考勤记录'}
                  </button>
                )}
              </div>
            )}
            {missing.length > 0 && (
              <div className="report-missing-people" role="status">
                <p className="report-missing-label">
                  待补全 <span>{missingPeople.length} 人</span>
                </p>
                <div className="report-missing-list">
                  {missingPeople.map((person) =>
                    person.canManageProfile && staffPermission(user, 'members.manage') ? (
                      <button
                        key={person.memberId}
                        type="button"
                        data-track="staff.attendancereports.complete-profile"
                        onClick={() => setEditingMember(person)}
                        aria-label={`补全${person.name}的人员资料`}
                      >
                        <strong>{person.name}</strong>
                        <span>
                          缺
                          {[!person.college && '学院', !person.studentId && '学号']
                            .filter(Boolean)
                            .join('、')}
                        </span>
                        <span className="report-missing-arrow" aria-hidden="true">
                          ↗
                        </span>
                      </button>
                    ) : (
                      <span key={person.memberId}>{person.name} · 请在人员管理补全资料</span>
                    )
                  )}
                </div>
              </div>
            )}
            {tab === 'volunteer' && volunteer && (
              <div className="report-week-list">
                {volunteer.weeks.map((week) => (
                  <div key={week.weekStart} className="report-week-row">
                    <strong>
                      {Number(month.slice(5))}月第{week.weekNumber}周
                    </strong>
                    <span>
                      {week.weekStart.slice(5)} 至 {week.weekEnd.slice(5)}
                    </span>
                    <span>
                      {week.campuses
                        .map((campus) => `${campus.campus} ${campus.rows.length} 人`)
                        .join(' · ')}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {tab === 'matrix' && (
              <AttendanceHistory
                campuses={campuses}
                campusId={campusId}
                key={`${period}:${queryMonth}:${campusId}`}
                scope={`${period}:${queryMonth}:${campusId}`}
                overview={overview}
                period={period}
                report={matrix}
                onOpenPerson={openHistoryPerson}
                downloading={downloading}
                onExport={(rows) => {
                  if (matrix) void exportFile({ ...matrix, rows });
                }}
              />
            )}
          </div>
        </>
      )}
      {!canExport && <AttendanceReportSettings active={active} />}
      {editingMember && active && (
        <MemberEditor
          user={user}
          member={editingMember}
          onClose={() => setEditingMember(null)}
          onSaved={refreshMemberReports}
        />
      )}
      {weekly && active && (
        <WeeklyAttendanceExport
          campuses={campuses}
          campusId={campusId}
          onClose={() => setWeekly(false)}
        />
      )}
    </section>
  );
}
