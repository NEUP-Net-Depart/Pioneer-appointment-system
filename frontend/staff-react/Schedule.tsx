import type { Query } from '@tanstack/react-query';
import type {
  AvailabilityWindow,
  DutyExchangeCandidate,
  DutyShift,
  StaffProfileDto
} from '../../shared/staff-types.ts';
import type { ItemsResponse } from '../../shared/api-types.ts';
import type { Home } from './field/types.ts';
import type {
  DirtyChange,
  DutyAvailabilityDto,
  DutyCoverDto,
  PublishedDutyShift,
  VolunteerSummaryDto
} from './management-types.ts';

const campusIds: Partial<Record<string, string>> = { 南湖: 'campus-nanhu', 浑南: 'campus-hunnan' };
import { failureFrom } from '../../shared/api-types.ts';
import { Select } from './SelectionControls.tsx';
import { WeekPicker } from './WeekPicker.tsx';
import { useContext, useEffect, useRef, useState } from 'react';
import { request } from './request.ts';
import { DataValue } from './DataValue';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AttendanceCheckInButton } from './field/AttendanceActions';
import { campusAttendance } from './field/attendance-state';
import { CheckInDialog } from './field/CheckInDialog';
import { ActivityContext, time } from './field/ui';
import { useUnsavedChanges } from './useUnsavedChanges.ts';
import { useDutyExchangeClock } from './useDutyExchangeClock.ts';
import { CampusScope } from './CampusScope.tsx';
import { RefreshTarget } from './WorkspaceToolbar.tsx';
import { Attendance } from './Attendance';
import { useWorkspacePeriod } from './workspace-session';
import { addDays, dateKey, dutyWeekKey, formatDate, validDate } from '../../shared/time.ts';
import { isRetiredElder } from '../../shared/staff-identities.ts';
import {
  DUTY_START,
  DUTY_END,
  DUTY_WEEKDAYS,
  DUTY_COVER_CUTOFF,
  dutyExchangeDeadline,
  dutyExchangeWindow,
  dutyTypeLabels,
  dutyCampusName,
  availableForDuty,
  hasDutyAvailability,
  dutyCandidateTypes,
  isDutyExempt
} from '../../shared/duty.ts';

const days = ['周一', '周二', '周三', '周四'];
type TakeoverCandidate = { memberId: string; name: string; studentId: string | null };

function shiftLabel(shift: Pick<DutyShift, 'businessDate' | 'startAt' | 'endAt' | 'dutyType'>) {
  return `${formatDate(shift.businessDate)} · ${dutyTypeLabels[shift.dutyType]} ${shift.startAt}–${shift.endAt}`;
}

function ExchangeShifts({
  original,
  target
}: {
  original: DutyShift;
  target: DutyExchangeCandidate | DutyShift;
}) {
  return (
    <dl className="duty-exchange-shifts">
      <div>
        <dt>原班次</dt>
        <dd>{shiftLabel(original)}</dd>
      </div>
      <div>
        <dt>调换后</dt>
        <dd>{shiftLabel(target)}</dd>
      </div>
    </dl>
  );
}

function ExchangeDeadline({ first, second }: { first: string; second: string }) {
  return (
    <p className="duty-exchange-deadline">
      {formatDate(first < second ? first : second)} {DUTY_COVER_CUTOFF} 前确认
    </p>
  );
}

const pendingCoverMessage = '已有调班请求待确认';
const incomingCoverMessage = '请先处理收到的调班请求';
const outgoingConflictMessage = '先撤回你已发出的冲突请求';

function submissionBlockMessage(code?: string) {
  if (code === 'DUTY_COVER_INCOMING') return incomingCoverMessage;
  if (code === 'DUTY_COVER_PENDING') return pendingCoverMessage;
  return '';
}

function coverDeadline(cover: DutyCoverDto) {
  return Date.parse(
    dutyExchangeDeadline(
      cover.assignment.businessDate,
      cover.exchangeAssignment?.businessDate ?? cover.assignment.businessDate
    )
  );
}

function shiftTimeOverlap(first: DutyShift, second: DutyShift) {
  return (
    first.businessDate === second.businessDate &&
    first.startAt < second.endAt &&
    second.startAt < first.endAt
  );
}

function conflictsWithOutgoing(incoming: DutyCoverDto, outgoing: DutyCoverDto) {
  const { assignment: received, exchangeAssignment: returned } = incoming;
  const { assignment: offered, exchangeAssignment: requested } = outgoing;
  const changedShiftIds = [received.id, returned?.id];
  return (
    changedShiftIds.includes(offered.id) ||
    (!!requested &&
      (changedShiftIds.includes(requested.id) || shiftTimeOverlap(received, requested))) ||
    (!!returned && received.memberId === outgoing.toMemberId && shiftTimeOverlap(returned, offered))
  );
}

export function Schedule({
  user,
  campusId: initialCampus,
  onDirtyChange,
  requestsFocus
}: {
  user: StaffProfileDto;
  campusId: string;
  onDirtyChange: DirtyChange;
  requestsFocus?: string;
}) {
  const [selectedCampus, setSelectedCampus] = useState(initialCampus);
  const campusId = (user.authorizedCampuses || [])
    .map((name) => campusIds[name] || name)
    .includes(selectedCampus)
    ? selectedCampus
    : initialCampus;
  const client = useQueryClient();
  const active = useContext(ActivityContext),
    lock = useRef(false);
  const [week, setWeek] = useWorkspacePeriod(
    'myWeek',
    dutyWeekKey(),
    (value) => validDate(value) && dutyWeekKey(value) === value
  );
  const now = useDutyExchangeClock(active);
  const today = dateKey(now);
  const { firstDate, weekEnd } = dutyExchangeWindow(now);
  const inExchangeWindow = (day: string) => day >= firstDate && day <= weekEnd;
  const retired = isRetiredElder(user);
  const exempt = retired || isDutyExempt(user.memberships || [], today);
  const participates = !exempt && dutyCandidateTypes(user.memberships || [], today).length > 0;
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false);
  const availability = useQuery<DutyAvailabilityDto>({
    queryKey: ['/api/me/availability', { weekStart: week }],
    enabled: active && participates
  });
  const mine = useQuery<ItemsResponse<PublishedDutyShift>>({
    queryKey: ['/api/me/roster', { weekStart: week }],
    enabled: active
  });
  const upcoming = useQuery<ItemsResponse<PublishedDutyShift>>({
    queryKey: ['/api/me/roster', { upcoming: '1' }],
    enabled: active
  });
  const covers = useQuery<ItemsResponse<DutyCoverDto>>({
    queryKey: ['/api/rosters/covers'],
    enabled: active
  });
  const requestsHeading = useRef<HTMLHeadingElement>(null);
  const focusedRequests = useRef<string>(undefined);
  useEffect(() => {
    const heading = requestsHeading.current;
    if (!active || !requestsFocus || !heading || focusedRequests.current === requestsFocus) return;
    focusedRequests.current = requestsFocus;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'start' });
  }, [active, requestsFocus, covers.data]);
  const home = useQuery<Home>({ queryKey: ['/api/field/home', { campusId }], enabled: active });
  const hours = useQuery<VolunteerSummaryDto>({
    queryKey: ['/api/me/volunteer-summary'],
    enabled: active
  });
  const shiftQueries = [availability, mine, upcoming, covers, home, hours].filter(
    (query) => query !== availability || participates
  );
  const data = {
    availability: availability.data,
    mine: mine.data?.items,
    upcoming: upcoming.data?.items,
    covers: covers.data?.items
  };
  const live = home.data;
  const summary = hours.data;
  const failure =
    error ||
    [availability, mine, upcoming, covers, home, hours].find((result) => result.error)?.error
      ?.message;
  const [editor, setEditor] = useState<'usual' | 'exception' | null>(null),
    [editorRevision, setEditorRevision] = useState<number | null>(null),
    [windows, setWindows] = useState<AvailabilityWindow[]>([]),
    [scan, setScan] = useState(false),
    [action, setAction] = useState<PublishedDutyShift | null>(null),
    [actionError, setActionError] = useState(''),
    [reason, setReason] = useState(''),
    [recipient, setRecipient] = useState('');
  const pendingCovers = (data.covers || []).filter(
    (cover) => cover.status === 'pending' && coverDeadline(cover) > now.getTime()
  );
  const hasIncomingCover = pendingCovers.some((cover) => cover.isRecipient);
  const outgoingCovers = pendingCovers.filter((cover) => !cover.isRecipient);
  const offeredShiftIds = new Set(outgoingCovers.map((cover) => cover.assignment.id));
  const actionBlock = hasIncomingCover
    ? incomingCoverMessage
    : action && offeredShiftIds.has(action.id)
      ? pendingCoverMessage
      : '';
  const actionOpen = !!action && action.businessDate >= firstDate && !actionBlock;
  const candidateQuery = useQuery<
    ItemsResponse<TakeoverCandidate> & { exchanges?: DutyExchangeCandidate[] }
  >({
    queryKey: [
      `/api/rosters/assignments/${action?.id}/cover-candidates`,
      { revision: action?.revision, includeExchanges: '1' }
    ],
    enabled: active && actionOpen,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  });
  const candidateFailure = candidateQuery.error && failureFrom(candidateQuery.error);
  const candidateBlock = submissionBlockMessage(candidateFailure?.code);
  const { refetch: refreshCovers } = covers;
  useEffect(() => {
    if (candidateBlock) void refreshCovers();
  }, [candidateBlock, refreshCovers]);
  const exchanges = (candidateQuery.data?.exchanges || []).filter(
    (candidate) =>
      action && inExchangeWindow(action.businessDate) && inExchangeWindow(candidate.businessDate)
  );
  const takeovers = candidateQuery.data?.items || [];
  const target = exchanges.find((candidate) => `shift:${candidate.id}` === recipient);
  const recipientMember = takeovers.find(
    (candidate) => `member:${candidate.memberId}` === recipient
  );
  const hasSelection = Boolean(target || recipientMember);
  const campuses = (user.authorizedCampuses || []).map((value) => campusIds[value] || value);
  useEffect(() => {
    onDirtyChange(!!editor || !!action || busy);
    return () => onDirtyChange(false);
  }, [editor, action, busy, onDirtyChange]);
  useEffect(() => {
    if (!active) setScan(false);
    setError('');
  }, [active, week, campusId]);
  async function mutate(
    path: string,
    body: Record<string, unknown>,
    method = 'POST',
    exchange = false
  ) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await request(path, { method, body: { ...body, requestId: crypto.randomUUID() } });
      setEditor(null);
      setAction(null);
      setNotice(
        body.decision === 'accepted'
          ? exchange
            ? '班次已调换'
            : '顶岗已生效'
          : path.endsWith('/cover')
            ? '邀请已发出'
            : '已保存'
      );
      const affectedQueries = {
        predicate: (query: Query) =>
          (path === '/api/me/availability'
            ? ['/api/me/availability', '/api/rosters/campus-week']
            : body.decision !== 'accepted'
              ? ['/api/rosters/covers', '/api/field/home']
              : [
                  '/api/me/roster',
                  '/api/rosters/covers',
                  '/api/rosters/campus-week',
                  '/api/attendance/day',
                  '/api/attendance/staffing',
                  '/api/slot-capacities/actual',
                  '/api/field/home',
                  '/api/field/board',
                  '/api/me/volunteer-summary',
                  '/api/attendance/volunteer-report',
                  '/api/stats/summary',
                  '/api/attendance/matrix',
                  '/api/attendance/weekly-summary'
                ]
          ).includes(query.queryKey[0] as string)
      };
      await client.cancelQueries(affectedQueries);
      await client.invalidateQueries(affectedQueries);
      return true;
    } catch (failureValue) {
      const failure = failureFrom(failureValue);
      const block = submissionBlockMessage(failure.code);
      if (path.endsWith('/cover') && block) {
        setActionError(block);
        setRecipient('');
        await refreshCovers();
      } else if (path.startsWith('/api/rosters/covers/') && failure.status === 409) {
        setError(failure.message);
        await refreshCovers();
      } else setError(failure.message);
      throw failure;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function saveAvailability(event: { preventDefault(): void }) {
    event.preventDefault();
    if (!hasDutyAvailability(windows, campuses)) {
      setError('请至少选择一天完整空闲时间');
      return false;
    }
    return mutate(
      '/api/me/availability',
      {
        weekStart: editor === 'usual' ? '' : week,
        revision: editorRevision,
        windows
      },
      'PUT'
    );
  }
  async function saveAction(event: { preventDefault(): void }) {
    event.preventDefault();
    if (!action || !actionOpen || candidateFailure) return false;
    const destination = target
      ? { exchangeAssignmentId: target.id, exchangeRevision: target.revision }
      : recipientMember && { toMemberId: recipientMember.memberId };
    if (!destination) return false;
    return mutate(`/api/rosters/assignments/${action.id}/cover`, {
      revision: action.revision,
      note: reason,
      ...destination
    });
  }
  const formRef = useUnsavedChanges({
    dirty: !!editor || !!action,
    active,
    busy,
    save: editor ? saveAvailability : saveAction,
    discard: () => {
      setEditor(null);
      setAction(null);
    }
  });
  function editAvailability(kind: 'usual' | 'exception') {
    const availability = data.availability;
    if (!availability) return;
    setEditorRevision(
      kind === 'usual' ? availability.usual.revision : (availability.exception?.revision ?? -1)
    );
    setWindows(
      (kind === 'usual' ? availability.usual.windows || [] : availability.effectiveWindows).filter(
        (row) => DUTY_WEEKDAYS.includes(row.weekday)
      )
    );
    setEditor(kind);
    setError('');
  }
  function toggle(weekday: number, campus: string) {
    const selected = availableForDuty(windows, weekday, campus);
    setWindows((current) => [
      ...current.filter((row) => !(row.weekday === weekday && row.campusId === campus)),
      ...(!selected ? [{ weekday, campusId: campus, startAt: DUTY_START, endAt: DUTY_END }] : [])
    ]);
  }
  function openAction(item: PublishedDutyShift) {
    if (hasIncomingCover || offeredShiftIds.has(item.id)) return;
    setReason('');
    setRecipient('');
    setError('');
    setActionError('');
    setAction(item);
  }
  const run = (...args: Parameters<typeof mutate>) => void mutate(...args).catch(() => {});
  const todayRecord = live?.campusId === campusId ? campusAttendance(live) : null,
    todayDuties = data?.upcoming?.filter((row) => row.businessDate === today) || [];
  const next = data?.upcoming?.find((row) => row.businessDate > today);
  return (
    <div className="duty-personal">
      {failure && !scan && (
        <p role="alert" className="react-error">
          {failure}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <>
        <section className="duty-today-card">
          <div>
            <span className="react-eyebrow">
              {today} · {dutyCampusName(campusId)}
            </span>
            <h2>今日安排</h2>
            {todayDuties.map((row) => (
              <p key={row.id}>
                {dutyCampusName(row.campusId)} · {dutyTypeLabels[row.dutyType]} {row.startAt}–
                {row.endAt}
              </p>
            ))}
            {!todayDuties.length && (
              <p
                className={!data?.upcoming ? 'data-pending-copy' : undefined}
                aria-hidden={!data?.upcoming || undefined}
              >
                今天没有安排值班
              </p>
            )}
            {next && (
              <p className="field-muted">
                下一次：{next.businessDate} · {dutyCampusName(next.campusId)} {next.startAt}–
                {next.endAt}
              </p>
            )}
          </div>
          <div className="duty-checkin-actions">
            <CampusScope
              data-track="staff.schedule.campusscope.22"
              label="签到校区"
              campuses={campuses.map((id: string) => ({ id, name: dutyCampusName(id) || id }))}
              value={campusId}
              disabled={busy || scan}
              onChange={setSelectedCampus}
            />
            {todayRecord ? (
              <strong>已签到 · {time(todayRecord.occurredAt)}</strong>
            ) : (
              live?.campusId === campusId && (
                <AttendanceCheckInButton data={live} busy={busy} onCheckIn={() => setScan(true)} />
              )
            )}
          </div>
        </section>
        <section className="duty-hours" aria-label="我的志愿时长">
          <div>
            <span>本月志愿时长</span>
            <strong>
              <DataValue label="本月志愿时长" preset="metric" digits={4}>
                {summary?.monthHours}
              </DataValue>
              <small>小时</small>
            </strong>
          </div>
          <div>
            <span>累计志愿时长</span>
            <strong>
              <DataValue label="累计志愿时长" preset="metric" digits={4}>
                {summary?.totalHours}
              </DataValue>
              <small>小时</small>
            </strong>
          </div>
          <p>
            按现行志愿登记规则核算，每次{' '}
            <DataValue label="每次时长">{summary?.settings.hoursPerCount}</DataValue> 小时；
            {summary?.settings.countMode === 'weekly' ? '每周最多计一次' : '按实际有效签到计入'}
            {retired
              ? '，退休老登仅按有效签到计入，未签到不计时长'
              : '，在职部长、站长、主席（含副职）每个值班周自动计入一次，无需签到'}
            。
          </p>
        </section>
        <div className="duty-toolbar personal-duty-toolbar">
          <WeekPicker
            data-track="staff.schedule.input.1"
            label="所在周"
            value={week}
            disabled={!!editor || !!action || busy}
            onChange={setWeek}
          />
          <button
            data-track="staff.schedule.button.2"
            disabled={!!editor || !!action || busy}
            onClick={() => setWeek(dutyWeekKey())}
          >
            本周
          </button>
          <button
            data-track="staff.schedule.button.3"
            disabled={!!editor || !!action || busy}
            onClick={() => setWeek(addDays(dutyWeekKey(), 7))}
          >
            下周
          </button>
          <RefreshTarget
            updatedAt={Math.min(...shiftQueries.map((query) => query.dataUpdatedAt))}
            failed={shiftQueries.some((query) => query.isError)}
            data-track="staff.schedule.refreshbutton.23"
            key={`${campusId}:${week}`}
            disabled={busy || !!editor || !!action}
            onRefresh={() =>
              Promise.all(
                shiftQueries.map((query) =>
                  query.refetch({ throwOnError: true, cancelRefetch: false })
                )
              )
            }
          />
        </div>
        <section
          className="schedule-card duty-availability-card"
          aria-labelledby="duty-availability-title"
        >
          <div className="duty-section-heading">
            <h2 id="duty-availability-title">{participates ? '空闲时间' : '值班统计'}</h2>
            {participates && <span className="duty-shift-time">19:00–21:00</span>}
          </div>
          {!participates ? (
            <p className="duty-statistics-exempt">不参与值班统计</p>
          ) : (
            <>
              {editor ? (
                <form
                  data-track="staff.schedule.form.5"
                  ref={formRef}
                  onSubmit={(event) => void saveAvailability(event).catch(() => {})}
                >
                  <fieldset disabled={busy}>
                    <legend>{editor === 'usual' ? '通常空闲' : '仅此周空闲'} · 至少选一天</legend>
                    <div className="duty-availability">
                      {campuses.map((campus) => (
                        <fieldset key={campus} className="duty-availability-campus">
                          <legend>{dutyCampusName(campus)}</legend>
                          <div className="duty-weekday-options">
                            {DUTY_WEEKDAYS.map((weekday) => (
                              <label key={weekday}>
                                <input
                                  data-track="staff.schedule.input.6"
                                  type="checkbox"
                                  checked={availableForDuty(windows, weekday, campus)}
                                  onChange={() => toggle(weekday, campus)}
                                />
                                {days[weekday - 1]}
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      ))}
                    </div>
                    {windows.some((row) => row.startAt > DUTY_START || row.endAt < DUTY_END) && (
                      <p className="field-muted">
                        部分旧时间未覆盖完整值班，需重新勾选整班；未调整的原填报会保留。
                      </p>
                    )}
                    <div className="schedule-actions">
                      <button
                        data-track="staff.schedule.button.7"
                        className="field-primary"
                        type="submit"
                        disabled={!hasDutyAvailability(windows, campuses)}
                      >
                        保存空闲
                      </button>
                      <button
                        data-track="staff.schedule.button.8"
                        type="button"
                        onClick={() => setEditor(null)}
                      >
                        取消
                      </button>
                    </div>
                  </fieldset>
                </form>
              ) : (
                <>
                  <p
                    className={!data?.availability ? 'data-pending-copy' : undefined}
                    aria-hidden={!data?.availability || undefined}
                  >
                    {data?.availability?.source === 'exception' ? '本周单独安排' : '沿用通常安排'}：
                    {(data?.availability?.effectiveWindows || [])
                      .filter(
                        (row) =>
                          DUTY_WEEKDAYS.includes(row.weekday) &&
                          row.startAt <= DUTY_START &&
                          row.endAt >= DUTY_END
                      )
                      .sort(
                        (first, second) =>
                          first.weekday - second.weekday ||
                          campuses.indexOf(first.campusId) - campuses.indexOf(second.campusId)
                      )
                      .map((row) => `${days[row.weekday - 1]} ${dutyCampusName(row.campusId)}`)
                      .join('、') || '暂无整班空闲'}
                  </p>
                  {data?.availability?.effectiveWindows.some(
                    (row) => row.startAt > DUTY_START || row.endAt < DUTY_END
                  ) && (
                    <p className="field-muted">部分旧时间未覆盖19:00–21:00，请重新勾选整班空闲。</p>
                  )}
                  <div className="schedule-actions">
                    <button
                      data-track="staff.schedule.button.9"
                      disabled={busy || !data?.availability || !!action}
                      onClick={() => editAvailability('usual')}
                    >
                      修改通常时间
                    </button>
                    <button
                      data-track="staff.schedule.button.10"
                      disabled={busy || !data?.availability || !!action}
                      onClick={() => editAvailability('exception')}
                    >
                      只修改本周
                    </button>
                    {data?.availability?.source === 'exception' && (
                      <button
                        data-track="staff.schedule.button.11"
                        disabled={
                          busy ||
                          !!action ||
                          !hasDutyAvailability(data.availability.usual.windows || [], campuses)
                        }
                        onClick={() =>
                          run(
                            '/api/me/availability',
                            {
                              weekStart: week,
                              revision: data.availability?.exception?.revision,
                              useUsual: true
                            },
                            'PUT'
                          )
                        }
                      >
                        本周恢复沿用
                      </button>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </section>
        <section className="schedule-card duty-card-list" aria-labelledby="my-duty-shifts-heading">
          <h2 id="my-duty-shifts-heading">我的本周班次</h2>
          {hasIncomingCover && !action && <p role="status">{incomingCoverMessage}</p>}
          {!data?.mine?.length && (
            <p
              className={!data?.mine ? 'data-pending-copy' : undefined}
              aria-hidden={!data?.mine || undefined}
            >
              本周暂无班次。
            </p>
          )}
          {(data?.mine || []).map((item) => (
            <article data-motion-item={item.id} key={item.id}>
              <div className="duty-shift-heading">
                <strong>
                  {item.businessDate} · {dutyCampusName(item.campusId)} ·{' '}
                  {dutyTypeLabels[item.dutyType]} {item.startAt}–{item.endAt}
                </strong>
                {action?.id !== item.id &&
                  (offeredShiftIds.has(item.id) ? (
                    <span className="duty-shift-pending" role="status">
                      {pendingCoverMessage}
                    </span>
                  ) : (
                    !hasIncomingCover &&
                    item.canRequestCover &&
                    item.businessDate >= firstDate && (
                      <button
                        type="button"
                        data-track="staff.schedule.button.19"
                        disabled={busy || !!editor || !!action || covers.isPending}
                        onClick={() => openAction(item)}
                      >
                        申请调班
                      </button>
                    )
                  ))}
              </div>
              {action?.id === item.id && (
                <form
                  data-track="staff.schedule.form.12"
                  ref={formRef}
                  onSubmit={(event) => void saveAction(event).catch(() => {})}
                >
                  <fieldset className="duty-exchange-form" disabled={busy}>
                    {actionBlock ? (
                      <p role="status">{actionBlock}</p>
                    ) : !actionOpen ? (
                      <p role="status">已过调班期限</p>
                    ) : candidateQuery.isPending ? (
                      <p role="status">正在查找可选对象…</p>
                    ) : candidateFailure ? (
                      <p role={candidateBlock ? 'status' : 'alert'}>
                        {candidateBlock || candidateFailure.message}
                      </p>
                    ) : !exchanges.length && !takeovers.length ? (
                      <p>暂无可选对象</p>
                    ) : (
                      <>
                        <label>
                          调班对象
                          <Select
                            data-track="staff.schedule.select.13"
                            required
                            value={hasSelection ? recipient : ''}
                            onChange={(event) => {
                              setRecipient(event.target.value);
                              setActionError('');
                            }}
                          >
                            {exchanges.length > 0 && (
                              <optgroup label="调换">
                                {exchanges.map((candidate) => (
                                  <option key={candidate.id} value={`shift:${candidate.id}`}>
                                    {candidate.memberName} · {shiftLabel(candidate)}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            {takeovers.length > 0 && (
                              <optgroup label="顶岗">
                                {takeovers.map((candidate) => (
                                  <option
                                    key={candidate.memberId}
                                    value={`member:${candidate.memberId}`}
                                  >
                                    {candidate.name}
                                    {candidate.studentId ? ` ${candidate.studentId}` : ''}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                          </Select>
                        </label>
                        {hasSelection && (
                          <>
                            {target && <ExchangeShifts original={item} target={target} />}
                            <ExchangeDeadline
                              first={item.businessDate}
                              second={target?.businessDate ?? item.businessDate}
                            />
                            <label>
                              说明（选填）
                              <input
                                data-track="staff.schedule.input.14"
                                maxLength={500}
                                value={reason}
                                onChange={(event) => setReason(event.target.value)}
                              />
                            </label>
                          </>
                        )}
                      </>
                    )}
                    {actionError && actionOpen && !candidateFailure && (
                      <p role="alert" className="react-error">
                        {actionError}
                      </p>
                    )}
                    <div className="schedule-actions">
                      {hasSelection && actionOpen && !candidateFailure && (
                        <button
                          data-track="staff.schedule.button.15"
                          className="field-primary"
                          type="submit"
                          disabled={!item.canRequestCover}
                        >
                          发送邀请
                        </button>
                      )}
                      <button
                        data-track="staff.schedule.button.16"
                        type="button"
                        onClick={() => setAction(null)}
                      >
                        取消
                      </button>
                    </div>
                  </fieldset>
                </form>
              )}
            </article>
          ))}
        </section>
        {!retired && !!data.covers?.length && (
          <section className="schedule-card duty-card-list" aria-labelledby="duty-requests-heading">
            <h2 id="duty-requests-heading" ref={requestsHeading} tabIndex={-1}>
              调班请求
            </h2>
            {data.covers?.map((item) => {
              const { assignment, exchangeAssignment } = item;
              const acceptanceBlocked =
                item.isRecipient &&
                outgoingCovers.some((outgoing) => conflictsWithOutgoing(item, outgoing));
              const status =
                (item.status === 'pending' || item.status === 'paused') &&
                coverDeadline(item) <= now.getTime()
                  ? 'expired'
                  : item.status;
              const labels = {
                pending: item.isRecipient ? '待你确认' : '待对方确认',
                accepted: exchangeAssignment ? '已调换' : '已顶岗',
                declined: '已拒绝',
                cancelled: '已取消',
                expired: '已过调换期限',
                paused: '暂停维修',
                invalidated: '已失效'
              };
              return (
                <article data-motion-item={item.id} key={item.id}>
                  <div className="duty-exchange-heading">
                    <strong>
                      {exchangeAssignment ? '调换' : '顶岗'} ·{' '}
                      {item.isRecipient ? `来自 ${item.fromName}` : `发给 ${item.toName}`}
                    </strong>
                    <span>{labels[status]}</span>
                  </div>
                  {exchangeAssignment ? (
                    <>
                      <ExchangeShifts
                        original={item.isRecipient ? exchangeAssignment : assignment}
                        target={item.isRecipient ? assignment : exchangeAssignment}
                      />
                    </>
                  ) : (
                    <p>{shiftLabel(assignment)}</p>
                  )}
                  {item.note && <p>{item.note}</p>}
                  {status === 'pending' && (
                    <footer
                      className={`duty-request-footer${item.isRecipient ? ' duty-request-footer--incoming' : ''}`}
                    >
                      <div>
                        <ExchangeDeadline
                          first={assignment.businessDate}
                          second={exchangeAssignment?.businessDate ?? assignment.businessDate}
                        />
                        {acceptanceBlocked && (
                          <p
                            className="duty-exchange-deadline"
                            role="status"
                            id={`duty-request-conflict-${item.id}`}
                          >
                            {outgoingConflictMessage}
                          </p>
                        )}
                      </div>
                      <div className="duty-request-actions">
                        {item.canRespond &&
                          ['declined', 'accepted'].map((decision) => (
                            <button
                              type="button"
                              data-track="staff.schedule.button.20"
                              key={decision}
                              className={decision === 'accepted' ? 'field-primary' : undefined}
                              disabled={busy || (decision === 'accepted' && acceptanceBlocked)}
                              aria-describedby={
                                decision === 'accepted' && acceptanceBlocked
                                  ? `duty-request-conflict-${item.id}`
                                  : undefined
                              }
                              onClick={() =>
                                run(
                                  `/api/rosters/covers/${item.id}/response`,
                                  { revision: item.revision, decision },
                                  'POST',
                                  Boolean(exchangeAssignment)
                                )
                              }
                            >
                              {decision === 'accepted' ? '同意' : '拒绝'}
                            </button>
                          ))}
                        {item.canCancel && (
                          <button
                            type="button"
                            data-track="staff.schedule.button.21"
                            disabled={busy}
                            onClick={() =>
                              run(`/api/rosters/covers/${item.id}/response`, {
                                revision: item.revision,
                                decision: 'cancelled'
                              })
                            }
                          >
                            撤回请求
                          </button>
                        )}
                      </div>
                    </footer>
                  )}
                </article>
              );
            })}
          </section>
        )}
      </>
      {scan && active && live && (
        <CheckInDialog
          home={live}
          scan={!live.directAttendance?.allowed}
          onClose={() => setScan(false)}
          onComplete={(record) => {
            setScan(false);
            setNotice(`${dutyCampusName(record.campusId)}签到成功 · ${time(record.occurredAt)}`);
          }}
        />
      )}
      <Attendance embedded />
    </div>
  );
}
