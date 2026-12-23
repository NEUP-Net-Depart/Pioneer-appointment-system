import type { ReactNode } from 'react';
import type { StaffProfileDto } from '../../shared/staff-types.ts';
import type { DutyFocus } from './management-types.ts';
import type { AttendanceHistoryTarget, OpenAttendanceDay } from './AttendanceHistory.tsx';

const campusIds: Partial<Record<string, string>> = { 南湖: 'campus-nanhu', 浑南: 'campus-hunnan' };
import { failureFrom } from '../../shared/api-types.ts';
import { useContext, useEffect, useRef, useState } from 'react';
import { WorkspaceHeader } from './WorkspaceHeader';
import { ActivityContext } from './field/ui';
import { Schedule } from './Schedule.tsx';
import { DutyPlanner } from './DutyPlanner.tsx';
import { AttendanceManagement } from './AttendanceManagement.tsx';
import { AttendanceReports } from './AttendanceReports.tsx';
import { AttendancePersonHistory } from './AttendancePersonHistory.tsx';
import { CampusScope } from './CampusScope.tsx';
import { WorkspaceSections } from './WorkspaceSections';
import { useWorkspaceValue } from './workspace-session';
import { UnsavedChangesDialog } from './UnsavedChangesDialog';
import { pendingEditors } from './useUnsavedChanges.ts';
import { staffPermission } from '../../shared/staff-access.ts';
import { dutyCampusName } from '../../shared/duty.ts';
import './schedule.css';

interface PersonView {
  target: AttendanceHistoryTarget;
  allTime: boolean;
  origin: { tab: 'today'; day: string } | { tab: 'history' };
}

export function DutyWorkspace({
  user,
  initialCampus,
  focus
}: {
  user: StaffProfileDto;
  initialCampus?: string;
  focus?: DutyFocus | null;
}) {
  const active = useContext(ActivityContext);
  const manage = staffPermission(user, 'attendance.correct'),
    plan = staffPermission(user, 'roster.manage'),
    canExport = staffPermission(user, 'attendance.export'),
    settings = staffPermission(user, 'settings.manage');
  const staffing = manage || staffPermission(user, 'attendance.token.issue');
  const requestsFocus = focus?.kind === 'requests' ? focus.id : undefined;
  const attendanceFocus = requestsFocus ? null : focus;
  const campuses = (user.authorizedCampuses || []).map((value) => campusIds[value] || value);
  const preferred =
    [initialCampus, campusIds[user.homeCampus], campuses[0]].find(
      (id): id is string => typeof id === 'string' && campuses.includes(id)
    ) ?? '';
  const [todayCampus, setTodayCampus] = useWorkspaceValue('todayCampus', preferred, (value) =>
    campuses.includes(value)
  );
  const [planCampus, setPlanCampus] = useWorkspaceValue('planCampus', preferred, (value) =>
    campuses.includes(value)
  );
  const scopes = { today: todayCampus, plan: planCampus };
  const [historyFocus, setHistoryFocus] = useState<DutyFocus | null>(null);
  const [person, setPerson] = useState<PersonView | null>(null);
  const [returnPerson, setReturnPerson] = useState<PersonView | null>(null);
  const originScroll = useRef(0);
  const openedRequests = useRef<string>(undefined);
  const campusFor = (task: keyof typeof scopes) =>
    campuses.includes(scopes[task]) ? scopes[task] : preferred;
  const tabs = [
    ...(staffing ? [['today', '今日值班']] : []),
    ...(plan ? [['plan', '安排下周']] : []),
    ['mine', '我的值班'],
    ...(canExport || settings ? [['history', '统计与历史']] : [])
  ];
  const [tab, setTab] = useWorkspaceValue(
      'duty',
      staffing ? 'today' : plan ? 'plan' : 'mine',
      (value) => tabs.some(([id]) => id === value)
    ),
    [, setMineDirty] = useState(false),
    [dayDirty, setDayDirty] = useState(false),
    [planDirty, setPlanDirty] = useState(false),
    [pendingNavigation, setPendingNavigation] = useState<{
      next: () => void;
      editor: ReturnType<typeof pendingEditors>[number];
    } | null>(null),
    [navigationBusy, setNavigationBusy] = useState(false),
    [navigationError, setNavigationError] = useState('');
  function navigateFromPlan(next: () => void) {
    if (pendingNavigation) return;
    if (tab !== 'plan' || !planDirty) {
      next();
      return;
    }
    const [editor] = pendingEditors();
    if (!editor) return;
    setNavigationError('');
    setPendingNavigation({ next, editor });
  }
  async function resolveNavigation(save: boolean) {
    if (navigationBusy || !pendingNavigation) return;
    const { editor, next } = pendingNavigation;
    setNavigationBusy(true);
    setNavigationError('');
    try {
      if (save) {
        if ((await editor.save()) !== true) throw new Error('班表尚未发布，请检查草稿。');
      } else editor.discard();
      setPendingNavigation(null);
      next();
    } catch (errorValue) {
      const error = failureFrom(errorValue);
      setNavigationError(error.message);
    } finally {
      setNavigationBusy(false);
    }
  }
  useEffect(() => {
    if (!active || !attendanceFocus || !staffing || !campuses.includes(attendanceFocus.campusId))
      return;
    setReturnPerson(null);
    setHistoryFocus(null);
    setTodayCampus(attendanceFocus.campusId);
    setTab('today');
  }, [active, attendanceFocus, staffing]);
  useEffect(() => {
    if (!active || !requestsFocus || openedRequests.current === requestsFocus) return;
    openedRequests.current = requestsFocus;
    setTab('mine');
  }, [active, requestsFocus]);
  function openPerson(target: AttendanceHistoryTarget, day?: string) {
    if (
      day &&
      returnPerson &&
      historyFocus?.businessDate === day &&
      target.campusId === returnPerson.target.campusId &&
      target.memberId === returnPerson.target.memberId
    ) {
      returnToPerson();
      return;
    }
    setReturnPerson(null);
    setPerson({ target, allTime: false, origin: day ? { tab: 'today', day } : { tab: 'history' } });
  }
  const openDay: OpenAttendanceDay = (target) => {
    if (!person || dayDirty || !campuses.includes(target.campusId)) return;
    originScroll.current = window.scrollY;
    setReturnPerson(person);
    setPerson(null);
    setTodayCampus(target.campusId);
    setHistoryFocus({ ...target, id: crypto.randomUUID(), kind: 'history' });
    setTab('today');
  };
  function returnToPerson() {
    if (!returnPerson || dayDirty) return;
    if (returnPerson.origin.tab === 'today') {
      setTodayCampus(returnPerson.target.campusId);
      setHistoryFocus({
        campusId: returnPerson.target.campusId,
        businessDate: returnPerson.origin.day,
        id: crypto.randomUUID(),
        kind: 'history-return'
      });
    }
    setTab(returnPerson.origin.tab);
    setPerson(returnPerson);
    setReturnPerson(null);
    requestAnimationFrame(() =>
      window.scrollTo({ top: originScroll.current, behavior: 'instant' })
    );
  }
  const scope = (task: keyof typeof scopes, disabled?: boolean) => (
    <CampusScope
      data-track="staff.dutyworkspace.select.1"
      label={task === 'today' ? '考勤校区' : '排班校区'}
      campuses={campuses.map((id: string) => ({ id, name: dutyCampusName(id) || id }))}
      value={campusFor(task)}
      disabled={disabled}
      onChange={(id) => {
        if (id === campusFor(task)) return;
        const apply = () => (task === 'plan' ? setPlanCampus : setTodayCampus)(id);
        if (task === 'plan') navigateFromPlan(apply);
        else apply();
      }}
    />
  );
  const panel = (id: string, child: ReactNode) => (
    <div role="region" aria-label={tabs.find(([key]) => key === id)?.[1]} hidden={tab !== id}>
      <ActivityContext.Provider value={active && tab === id}>{child}</ActivityContext.Provider>
    </div>
  );
  return (
    <section className="react-page schedule-page duty-workspace">
      <WorkspaceHeader group="排班考勤" title={staffing || plan ? '值班' : '我的值班'} />
      <WorkspaceSections
        refreshable
        label="值班任务"
        items={tabs.map(([id, label]) => ({ id, label }))}
        value={tab}
        onChange={(id) => {
          if (id !== tab)
            navigateFromPlan(() => {
              setReturnPerson(null);
              setTab(id);
            });
        }}
      />
      {staffing &&
        panel(
          'today',
          <AttendanceManagement
            focus={historyFocus || attendanceFocus}
            campusId={campusFor('today')}
            onDirtyChange={setDayDirty}
            campusControl={scope('today', dayDirty)}
            onOpenPerson={openPerson}
          />
        )}
      {plan &&
        panel(
          'plan',
          <>
            <DutyPlanner
              campusId={campusFor('plan')}
              onDirtyChange={setPlanDirty}
              onNavigate={navigateFromPlan}
              campusControl={scope('plan')}
            />
          </>
        )}
      {panel(
        'mine',
        <Schedule
          user={user}
          campusId={preferred}
          onDirtyChange={setMineDirty}
          requestsFocus={requestsFocus}
        />
      )}
      {(canExport || settings) &&
        panel(
          'history',
          <>
            <AttendanceReports
              user={user}
              canExport={canExport}
              onOpenPerson={openPerson}
              embedded
              campuses={campuses.map((id: string) => ({ id, name: dutyCampusName(id) || id }))}
            />
          </>
        )}
      {person && active && (
        <AttendancePersonHistory
          target={person.target}
          allTime={person.allTime}
          originDay={person.origin.tab === 'today' ? person.origin.day : undefined}
          onPeriodChange={(month, allTime) =>
            setPerson({ ...person, target: { ...person.target, month }, allTime })
          }
          onOpenDay={staffing && !dayDirty ? openDay : undefined}
          onClose={() => setPerson(null)}
        />
      )}
      {pendingNavigation && (
        <UnsavedChangesDialog
          busy={navigationBusy}
          error={navigationError}
          message={
            pendingNavigation.editor.canSave
              ? '继续前将发布当前排班调整。'
              : pendingNavigation.editor.leaveMessage
          }
          saveLabel={pendingNavigation.editor.saveLabel}
          onCancel={() => setPendingNavigation(null)}
          onDiscard={() => void resolveNavigation(false)}
          onSave={pendingNavigation.editor.canSave ? () => void resolveNavigation(true) : undefined}
        />
      )}
    </section>
  );
}
