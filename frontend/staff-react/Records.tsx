import type { AppointmentOverviewSlot } from '../../shared/appointment-types.ts';

type OverviewCell = Pick<AppointmentOverviewSlot, 'timeSlot'> & Partial<AppointmentOverviewSlot>;
import type { UseQueryResult } from '@tanstack/react-query';
import type { Home } from './field/types.ts';

interface RecordFilterProps {
  menu: string;
  filters: typeof cleanFilters;
  counts: Counts;
  slots: readonly string[];
  onChange: (patch: Partial<typeof cleanFilters>) => void;
  onClose: () => void;
  defaultDate: string | null;
  anchor: HTMLElement | null;
  statusOptions: StatusChoice[];
  campuses: string[];
  dates: string[];
}
import type { CSSProperties } from 'react';
import type { AppointmentOverviewDto } from '../../shared/appointment-types.ts';
import type { PageResponse } from '../../shared/api-types.ts';
import { failureFrom } from '../../shared/api-types.ts';
import type { StaffProfileDto } from '../../shared/staff-types.ts';
import type { Appointment } from './field/types.ts';

type RecordSort = { key: 'createdAt' | 'date' | 'status' | 'campus'; direction: 'asc' | 'desc' };
type StatusChoice = { id: string; label: string; count?: number };
type Counts = Partial<Record<string, number>>;
type AppointmentPage = PageResponse<Appointment> & {
  counts: Counts;
  filteredCounts: Counts;
  searchCapabilities?: Home['searchCapabilities'];
};

import { CalendarDays, Search } from 'lucide-react';
import { track } from '../../shared/telemetry-client.ts';
import { DatePicker } from './SelectionControls.tsx';
import { RefreshTarget } from './WorkspaceToolbar.tsx';
import { listRefreshPolicy } from './query-client';
import { DataValue } from './DataValue';
import { recordServiceDate } from '../../shared/record-filters.ts';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { apiFetch } from '../../shared/api.ts';
import { TIME_SLOTS, normalizeTimeSlot } from '../../shared/constants.ts';
import { isObject } from '../../shared/api-types.ts';
import { useWorkspaceState } from './workspace-session';
import {
  addDays,
  dateKey,
  serviceDay,
  validDate,
  calendarWeekRange as weekRange
} from '../../shared/time.ts';
import { ActivityContext, Modal, Notice, Status } from './field/ui';
import { Repair } from './field/Repair';
import { WorkspaceHeader } from './WorkspaceHeader';
import { staffPermission } from '../../shared/staff-access.ts';
import { preferredCampus } from './campus-preference.ts';
import './records-workspace.css';

import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';

const cleanFilters = {
  q: '',
  campus: 'all',
  date: '',
  timeSlot: '',
  status: 'all',
  dateFrom: '',
  dateTo: ''
};
const columns = { createdAt: '预约人', date: '预约时间', status: '状态', campus: '校区' };
const statusItems = [
  { id: 'all', label: '全部' },
  { id: 'booked', label: '待接单' },
  { id: 'in_progress', label: '维修中' },
  { id: 'completed', label: '已结束' },
  { id: 'cancelled', label: '已取消' },
  { id: 'expired', label: '已逾期' }
];

function restoreSorts(saved: unknown): RecordSort[] {
  if (!Array.isArray(saved)) return [];
  return saved
    .filter(
      (sort) =>
        isObject(sort) &&
        typeof sort.key === 'string' &&
        Object.hasOwn(columns, sort.key) &&
        (sort.direction === 'asc' || sort.direction === 'desc')
    )
    .slice(0, 1);
}
const dayLabel = (date: string) =>
  `${date.slice(5).replace('-', '/')} ${['周日', '周一', '周二', '周三', '周四', '周五', '周六'][new Date(`${date}T00:00:00Z`).getUTCDay()]}`;

export function Records({ user }: { user: StaffProfileDto }) {
  const active = useContext(ActivityContext);
  const client = useQueryClient();
  const today = dateKey(),
    week = weekRange(today);
  const [defaultDate, setDefaultDate] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const defaultCampus = preferredCampus(user) || 'all';
  function restoreFilters(saved: unknown): typeof cleanFilters | null {
    if (!isObject(saved)) return null;
    const currentWeek = saved.dateFrom === week.start && saved.dateTo === week.end;
    return {
      campus:
        typeof saved.campus === 'string' &&
        (saved.campus === 'all' || user.authorizedCampuses.includes(saved.campus))
          ? saved.campus
          : defaultCampus,
      q: typeof saved.q === 'string' && saved.q.length <= 120 ? saved.q : '',
      status: statusItems.find(({ id }) => id === saved.status)?.id ?? 'all',
      timeSlot: normalizeTimeSlot(saved.timeSlot),
      date: !currentWeek && validDate(saved.date) ? saved.date : '',
      dateFrom: currentWeek ? week.start : '',
      dateTo: currentWeek ? week.end : ''
    };
  }
  const [selection, setFilters] = useWorkspaceState('recordFilters', restoreFilters, today);
  const filters = selection ?? { ...cleanFilters, campus: defaultCampus };
  const [browseFilters, setBrowseFilters] = useWorkspaceState(
    'recordBrowse',
    restoreFilters,
    today
  );
  const [search, setSearch] = useState(filters.q),
    [sorts, setSorts] = useWorkspaceState('recordSorts', restoreSorts, today),
    [menu, setMenu] = useState(''),
    [selected, setSelected] = useState(''),
    [message, setMessage] = useState('');
  const loadMoreSentinel = useRef<HTMLDivElement>(null);
  const [filterSheet, setFilterSheet] = useState(false);
  const resultsPanel = useRef<HTMLElement>(null);
  const returnToResults = useRef(false);
  const table = useRef<HTMLDivElement>(null);
  const [longList, setLongList] = useState(false);
  useLayoutEffect(() => {
    const node = table.current;
    if (!node) return;
    const measure = () => setLongList(node.offsetHeight > window.innerHeight * 0.75);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const [overflowStatuses, setOverflowStatuses] = useState<StatusChoice[]>([]);
  function changeSearch(value: string) {
    if (value.trim() && !browseFilters) {
      setBrowseFilters(filters);
      setFilters({ ...cleanFilters, q: value });
    } else if (!value.trim() && browseFilters) {
      setFilters({ ...browseFilters, q: '' });
      setBrowseFilters(null);
    } else {
      setFilters({ ...filters, q: value });
    }
  }
  useEffect(() => {
    const timer = setTimeout(() => setSearch(filters.q.trim()), 200);
    return () => clearTimeout(timer);
  }, [filters.q]);
  const query = new URLSearchParams({
    ...filters,
    q: search.trim(),
    limit: '30',
    deferCounts: '1',
    sorts: sorts.map((item) => `${item.key}:${item.direction}`).join(',')
  });
  const ready = active && defaultDate !== null && filters.q.trim() === search.trim();
  const list = useInfiniteQuery<AppointmentPage>({
    queryKey: ['/api/appointments', Object.fromEntries(query)],
    enabled: ready,
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor || undefined,
    ...listRefreshPolicy,
    refetchInterval: (query) =>
      (query.state.data?.pages.length ?? 0) > 1 ||
      (filters.date && filters.date < today) ||
      (filters.dateTo && filters.dateTo < today)
        ? false
        : 30000
  });
  const items = [
    ...new Map(
      (list.data?.pages.flatMap((page) => page.items) || []).map((item) => [item.id, item])
    ).values()
  ];
  const countsQuery = new URLSearchParams({
    ...filters,
    q: search.trim(),
    limit: '1',
    sorts: sorts.map((item) => `${item.key}:${item.direction}`).join(',')
  });
  const countsResult = useQuery<Pick<AppointmentPage, 'counts' | 'filteredCounts'>>({
    queryKey: ['/api/appointments/counts', Object.fromEntries(countsQuery)],
    enabled: ready && !!list.data && menu === 'status',
    refetchInterval: false
  });
  const overview = useQuery<AppointmentOverviewDto>({
    queryKey: ['/api/appointments/overview'],
    enabled: active
  });
  useEffect(() => {
    if (!overview.data && (!overview.error || defaultDate !== null)) return;
    const date = recordServiceDate(overview.data, today) || today;
    if (defaultDate === date) return;
    setDefaultDate(date);
    setFilters((current) =>
      !current || (current.date === defaultDate && !current.dateFrom && !current.q)
        ? { ...cleanFilters, campus: defaultCampus, ...current, date, dateFrom: '', dateTo: '' }
        : current
    );
  }, [overview.data, overview.error, defaultDate, today, defaultCampus]);
  useLayoutEffect(() => {
    const node = loadMoreSentinel.current;
    if (!ready || !node || !list.hasNextPage || !list.data || list.error) return undefined;
    let observing = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          observing &&
          entries.some((entry) => entry.isIntersecting) &&
          node.getBoundingClientRect().top <= window.innerHeight * 2 &&
          !list.isFetching
        )
          list.fetchNextPage({ cancelRefetch: false });
      },
      { rootMargin: `${window.innerHeight}px 0px` }
    );
    observer.observe(node);
    return () => {
      observing = false;
      observer.disconnect();
    };
  }, [ready, list.hasNextPage, list.data, list.isFetching, list.error]);
  const refresh = (throwOnError = false) =>
    Promise.all(
      ['/api/appointments', '/api/appointments/counts', '/api/appointments/overview'].map((path) =>
        client.refetchQueries(
          { queryKey: [path], type: 'active' },
          { throwOnError, cancelRefetch: false }
        )
      )
    );
  useLayoutEffect(() => {
    if (!returnToResults.current || list.isPending) return;
    returnToResults.current = false;
    resultsPanel.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [filters, list.isPending]);
  const update = (patch: Partial<typeof cleanFilters>) => {
    returnToResults.current = (resultsPanel.current?.getBoundingClientRect().top ?? 0) < 0;
    setFilters({ ...filters, ...patch });
  };
  const updateOverview = (patch: Partial<typeof cleanFilters>) =>
    setFilters((current) => {
      const descendants =
        'date' in patch || 'dateFrom' in patch || 'campus' in patch
          ? { timeSlot: '', status: 'all' }
          : 'timeSlot' in patch
            ? { status: 'all' }
            : {};
      return { ...(current ?? filters), ...descendants, ...patch };
    });
  const reset = () => {
    setBrowseFilters(null);
    setSearch('');
    update({ ...cleanFilters, campus: defaultCampus, date: defaultDate || today });
    setSorts([]);
  };
  function cycle(key: keyof typeof columns) {
    setSorts((current) => {
      const index = current.findIndex((item) => item.key === key);
      return index < 0
        ? [{ key, direction: 'asc' }]
        : current[index].direction === 'asc'
          ? current.map((item) => (item.key === key ? { ...item, direction: 'desc' } : item))
          : current.filter((item) => item.key !== key);
    });
  }
  async function exportRecords() {
    if (exporting) return;
    setExporting(true);
    setMessage('');
    try {
      const response = await apiFetch('/api/export/appointments.csv');
      if (!response.ok) throw new Error((await response.json()).error || '导出失败');
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.setAttribute('data-track', 'staff.records.dynamic.download');
      link.href = url;
      link.download = '先锋维修预约记录.csv';
      link.click();
      track('flow.result', { control: 'staff.records.dynamic.download', result: 'ok' });
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (failureValue) {
      const failure = failureFrom(failureValue);
      setMessage(failure.message);
    } finally {
      setExporting(false);
    }
  }
  const data = list.data ? { ...list.data.pages.at(-1), ...list.data.pages[0], items } : undefined,
    counts = countsResult.data ? countsResult.data?.filteredCounts || {} : {};
  const searchCapabilities = data?.searchCapabilities;
  const searchPlaceholder = [
    '编号',
    '设备',
    searchCapabilities?.identity && '预约人、学号',
    searchCapabilities?.contact && '完整联系方式'
  ]
    .filter(Boolean)
    .join('、');
  const ownCustomerSearch =
    searchCapabilities?.identityScope === 'own' && searchCapabilities?.contactScope === 'own';
  const period = filters.dateFrom
    ? `本周 ${filters.dateFrom.slice(5)}–${filters.dateTo.slice(5)}`
    : filters.date
      ? dayLabel(filters.date)
      : '全部日期';
  const datePreset =
    filters.date === defaultDate && !filters.dateFrom
      ? 'today'
      : filters.dateFrom === week.start && filters.dateTo === week.end
        ? 'week'
        : !filters.date && !filters.dateFrom && !filters.dateTo
          ? 'all'
          : '';
  const slots = [
    ...new Set([...TIME_SLOTS, ...(overview.data?.items || []).map((item) => item.timeSlot)])
  ];
  const dates = overview.data?.dates || [defaultDate || today];
  const modified =
    !!search ||
    datePreset !== 'today' ||
    filters.campus !== defaultCampus ||
    filters.status !== 'all' ||
    !!filters.timeSlot ||
    !!sorts.length;
  function openMenu(name: string, button: HTMLButtonElement) {
    button.focus({ preventScroll: true });
    filterTrigger.current = button;
    setMenu(menu === name ? '' : name);
  }
  const sortHeader = (key: keyof typeof columns) => {
    const index = sorts.findIndex((item) => item.key === key),
      value = sorts[index];
    return (
      <th aria-sort={value ? (value.direction === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button
          data-track="staff.records.button.1"
          className="record-sort"
          aria-label={`${columns[key]}${value ? `，${value.direction === 'asc' ? '升序' : '降序'}` : '，未排序'}；点击${!value ? '升序' : value.direction === 'asc' ? '降序' : '清除排序'}`}
          onClick={() => cycle(key)}
        >
          <strong data-motion-value="text">
            {columns[key]}
            {value && (
              <small data-motion-value="text">{value.direction === 'asc' ? '↑' : '↓'}</small>
            )}
          </strong>
        </button>
      </th>
    );
  };
  return (
    <section className="records-workspace">
      <WorkspaceHeader group="现场工作" title="预约记录">
        <RefreshTarget
          updatedAt={Math.min(list.dataUpdatedAt, overview.dataUpdatedAt)}
          disabled={!ready || list.isFetchingNextPage}
          failed={overview.isError || (menu === 'status' && countsResult.isError)}
          data-track="staff.records.button.2"
          key={JSON.stringify([filters, sorts])}
          onRefresh={() => refresh(true)}
        />
        {staffPermission(user, 'statistics.read') && (
          <button data-track="staff.records.button.3" disabled={exporting} onClick={exportRecords}>
            {exporting ? '正在导出…' : '导出全部可见记录'}
          </button>
        )}
      </WorkspaceHeader>
      <Notice>{message}</Notice>
      <RecordOverview
        result={overview}
        filters={filters}
        campuses={user.authorizedCampuses}
        onFilter={(patch: Partial<typeof cleanFilters>) => {
          updateOverview(patch);
        }}
      />
      <section ref={resultsPanel} className="records-panel" aria-label="预约查询">
        <div className="records-query-context">
          <label className="records-search">
            <Search size={17} aria-hidden="true" />
            <input
              data-track="staff.records.input.4"
              type="search"
              aria-label="查找预约"
              title={searchCapabilities?.identity ? '查学号时请输入完整学号' : undefined}
              value={filters.q}
              onChange={(event) => changeSearch(event.target.value)}
              placeholder={searchPlaceholder}
            />
          </label>

          <div className="records-filter-actions" role="group" aria-label="当前筛选条件">
            <button
              type="button"
              data-track="staff.records.button.5"
              aria-label={datePreset === 'today' ? `当期 · ${period}` : period}
              aria-haspopup="dialog"
              aria-expanded={menu === 'date'}
              onClick={(event) => openMenu('date', event.currentTarget)}
            >
              <CalendarDays size={16} aria-hidden="true" />
              {filters.dateFrom ? '本周' : period}
            </button>
            {user.authorizedCampuses.length > 1 && (
              <button
                type="button"
                data-track="staff.records.campus"
                aria-label="筛选校区"
                aria-haspopup="dialog"
                aria-expanded={menu === 'campus'}
                onClick={(event) => openMenu('campus', event.currentTarget)}
              >
                {filters.campus === 'all' ? '全部校区' : filters.campus}
              </button>
            )}
            <button
              type="button"
              data-track="staff.records.filter.slot-open"
              aria-label="筛选预约时段"
              aria-haspopup="dialog"
              aria-expanded={menu === 'slots'}
              onClick={(event) => openMenu('slots', event.currentTarget)}
            >
              {filters.timeSlot || '全部时段'}
            </button>
          </div>
        </div>
        <div className="records-toolbar">
          <RecordStatusNavigation
            items={statusItems}
            value={filters.status}
            onChange={(status: string) => update({ status })}
            onOverflow={(items: StatusChoice[], anchor: HTMLButtonElement | null) => {
              setOverflowStatuses(items);
              filterTrigger.current = anchor;
              setMenu('status');
            }}
          />
          <div className="records-result-meta">
            {modified && (
              <button
                type="button"
                data-track="staff.records.button.8"
                className="records-reset"
                onClick={reset}
              >
                重置
              </button>
            )}
            <span role="status">
              {list.hasNextPage ? '已加载 ' : '共 '}
              <DataValue label="已加载记录数">{data ? items.length : undefined}</DataValue> 条
            </span>
          </div>
        </div>
        <div className="records-results" aria-busy={list.isPending}>
          <Notice>{list.error?.message}</Notice>
          {list.error && (
            <button data-track="staff.records.button.10" onClick={() => refresh()}>
              重试读取
            </button>
          )}
          <div
            ref={table}
            data-motion-list="reveal"
            className="records-table-wrap"
            aria-busy={list.isPending}
          >
            <table className="records-table">
              <thead>
                <tr>
                  {sortHeader('createdAt')}
                  <th>设备与处理说明</th>
                  {sortHeader('date')}
                  {sortHeader('campus')}
                  <th>主修</th>
                  {sortHeader('status')}
                </tr>
              </thead>
              <tbody>
                {(data?.items || []).map((item) => (
                  <tr data-motion-item={item.id} key={item.id}>
                    <td data-label="预约信息">
                      <button
                        className="records-open-order"
                        type="button"
                        data-track="staff.records.button.13"
                        aria-label={`查看详情，${item.name || item.id}`}
                        onClick={() => setSelected(item.id)}
                      />
                      <strong className="records-customer">{item.name || item.id}</strong>
                      {item.name && (
                        <span className="records-identity" data-motion-value="text">
                          {item.studentId}
                          <span
                            className={search.trim() ? 'records-matched-id' : 'records-order-id'}
                          >
                            {item.studentId && <span className="records-id-separator"> · </span>}
                            {item.id}
                          </span>
                        </span>
                      )}
                      {item.repairNumber && (
                        <span data-motion-value="text">历史维修编号：{item.repairNumber}</span>
                      )}
                    </td>
                    <td data-label="设备">
                      <strong data-motion-value="text">
                        {[item.brand, item.series, item.deviceModel || item.deviceType]
                          .filter(Boolean)
                          .join(' ')}
                      </strong>
                      <span data-motion-value="text">
                        {item.repairNote || item.faultType || '等待现场核验'}
                      </span>
                    </td>
                    <td data-label="预约时间">
                      <strong
                        className={filters.date === item.date ? 'records-same-day' : undefined}
                        data-motion-value="text"
                      >
                        {dayLabel(item.date)}
                      </strong>
                      <span data-motion-value="text">
                        {item.source === 'onsite' ? '现场登记' : item.timeSlot}
                      </span>
                    </td>
                    <td data-label="校区">{item.campus}</td>
                    <td data-label="主修">
                      {item.assignedToName || item.assignedTo ? (
                        <span className="records-owner">
                          <span className="records-owner-label">主修：</span>
                          {item.assignedToName || item.assignedTo}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td data-label="状态">
                      <Status value={item.status} outcome={item.outcome} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {list.hasNextPage && (
            <div className="field-actions">
              <button
                data-track="staff.records.button.14"
                onClick={() => list.fetchNextPage({ cancelRefetch: false })}
                disabled={list.isFetchingNextPage || list.isPending || !list.data}
              >
                加载更多预约
              </button>
            </div>
          )}
          <div ref={loadMoreSentinel} className="records-load-sentinel" aria-hidden="true" />
          {!data?.items?.length && defaultDate !== null && !list.isPending && !list.error && (
            <div className="field-empty">
              <strong>没有符合条件的预约</strong>
              <p>
                {filters.q
                  ? '核查输入是否正确，并检查日期、校区和状态筛选。'
                  : '调整日期、校区和状态筛选。'}
                {filters.q && ownCustomerSearch && '仅由你处理的工单可查姓名、学号和联系方式。'}
              </p>
            </div>
          )}
          {longList && data && !list.hasNextPage && !list.error && (
            <nav className="records-end" aria-label="继续浏览预约">
              {filters.date && <DayLink date={filters.date} step={-1} onChoose={update} />}
              <button
                type="button"
                data-track="staff.records.end-filters"
                aria-haspopup="dialog"
                onClick={() => setFilterSheet(true)}
              >
                筛选
              </button>
              {filters.date && <DayLink date={filters.date} step={1} onChoose={update} />}
            </nav>
          )}
        </div>
      </section>
      {filterSheet && (
        <RecordFilterSheet
          filters={filters}
          dates={dates}
          campuses={user.authorizedCampuses}
          slots={slots}
          statuses={statusItems}
          onClose={() => setFilterSheet(false)}
          onReset={() => {
            setFilterSheet(false);
            reset();
          }}
          onApply={(patch) => {
            setFilterSheet(false);
            update(patch);
          }}
        />
      )}
      {menu && (
        <RecordFilter
          menu={menu}
          anchor={filterTrigger.current}
          filters={filters}
          defaultDate={defaultDate || today}
          counts={counts}
          statusOptions={overflowStatuses}
          campuses={user.authorizedCampuses}
          dates={dates}
          slots={slots}
          onChange={(patch: Partial<typeof cleanFilters>) => {
            update(patch);
            setMenu('');
            filterTrigger.current?.focus({ preventScroll: true });
          }}
          onClose={() => setMenu('')}
        />
      )}
      {selected && (
        <Repair
          key={selected}
          id={selected}
          onClose={() => setSelected('')}
          sidePanel
          hideWarrantyLookup
        />
      )}
    </section>
  );
}

function DayLink({
  date,
  step,
  onChoose
}: {
  date: string;
  step: -1 | 1;
  onChoose: (patch: { date: string }) => void;
}) {
  let next = addDays(date, step);
  while (!serviceDay(next)) next = addDays(next, step);
  return (
    <button
      type="button"
      data-track="staff.records.adjacent-date"
      aria-label={(step < 0 ? '上一个服务日，' : '下一个服务日，') + dayLabel(next)}
      onClick={() => onChoose({ date: next })}
    >
      {step < 0 && <span aria-hidden="true">《</span>}
      {dayLabel(next)}
      {step > 0 && <span aria-hidden="true">》</span>}
    </button>
  );
}

function RecordFilterSheet({
  filters,
  campuses,
  statuses,
  slots,
  dates,
  onClose,
  onReset,
  onApply
}: {
  filters: typeof cleanFilters;
  campuses: string[];
  statuses: StatusChoice[];
  slots: string[];
  dates: string[];
  onClose: () => void;
  onReset: () => void;
  onApply: (patch: Partial<typeof cleanFilters>) => void;
}) {
  const [draft, setDraft] = useState(filters);
  const week = weekRange(dateKey());
  function chooseDate(date: string, weekly = false) {
    setDraft({
      ...draft,
      date,
      dateFrom: weekly ? week.start : '',
      dateTo: weekly ? week.end : ''
    });
  }
  function choices(label: string, field: 'campus' | 'timeSlot' | 'status', items: StatusChoice[]) {
    return (
      <fieldset data-filter={field}>
        <legend>{label}</legend>
        {field === 'timeSlot' && (
          <button
            type="button"
            data-track="staff.records.sheet-slot-all"
            className="records-sheet-any-slot"
            aria-pressed={!draft.timeSlot}
            onClick={() => setDraft({ ...draft, timeSlot: '' })}
          >
            全部时段
          </button>
        )}
        {items.map(({ id, label }) => (
          <button
            type="button"
            key={id}
            data-track="staff.records.sheet-option"
            aria-pressed={draft[field] === id}
            onClick={() => setDraft({ ...draft, [field]: id })}
          >
            {label}
          </button>
        ))}
      </fieldset>
    );
  }
  return (
    <Modal
      title="筛选预约"
      className="records-filter-sheet"
      onClose={onClose}
      footer={
        <div className="records-sheet-actions">
          <button type="button" data-track="staff.records.sheet-reset" onClick={onReset}>
            重置
          </button>
          <button
            type="button"
            className="field-primary"
            data-track="staff.records.sheet-apply"
            onClick={() =>
              onApply({
                date: draft.date,
                dateFrom: draft.dateFrom,
                dateTo: draft.dateTo,
                timeSlot: draft.timeSlot,
                campus: draft.campus,
                status: draft.status
              })
            }
          >
            查看预约
          </button>
        </div>
      }
    >
      <section className="records-sheet-period" aria-label="日期">
        <div className="records-sheet-heading">
          <h3>预约日期</h3>
          <DatePicker
            data-track="staff.records.sheet-date"
            label="指定日期"
            aria-label="指定日期"
            value={draft.date}
            onChange={(event) => chooseDate(event.target.value)}
          />
        </div>
        <div className="records-sheet-dates">
          <button
            type="button"
            data-track="staff.records.sheet-week"
            aria-pressed={!!draft.dateFrom}
            onClick={() => chooseDate('', true)}
          >
            本周
          </button>
          {dates.map((date) => {
            const [day, weekday] = dayLabel(date).split(' ');
            return (
              <button
                key={date}
                type="button"
                data-track="staff.records.sheet-day"
                aria-label={dayLabel(date)}
                aria-pressed={draft.date === date}
                onClick={() => chooseDate(date)}
              >
                <span>{weekday}</span>
                <strong>{day}</strong>
              </button>
            );
          })}
          <button
            type="button"
            data-track="staff.records.sheet-all"
            aria-pressed={!draft.date && !draft.dateFrom}
            onClick={() => chooseDate('')}
          >
            不限
          </button>
        </div>
      </section>
      {campuses.length > 1 &&
        choices('校区', 'campus', [
          { id: 'all', label: '全部' },
          ...campuses.map((id) => ({ id, label: id }))
        ])}
      {choices(
        '时段',
        'timeSlot',
        slots.map((id) => ({ id, label: id }))
      )}
      {choices('状态', 'status', statuses)}
    </Modal>
  );
}

function RecordStatusNavigation({
  items,
  value,
  onChange,
  onOverflow
}: {
  items: StatusChoice[];
  value: string;
  onChange: (status: string) => void;
  onOverflow: (items: StatusChoice[], anchor: HTMLButtonElement | null) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const [visibleCount, setVisibleCount] = useState(items.length);
  useLayoutEffect(() => {
    const calculate = () => {
      const element = container.current,
        measuring = measure.current;
      if (!element || !measuring) return;
      const sizes = [...measuring.children].map((node) => node.getBoundingClientRect().width);
      const style = getComputedStyle(element);
      const available =
        element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const gap = parseFloat(getComputedStyle(measuring).columnGap);
      const widths = sizes.slice(0, items.length);
      const fullWidth =
        widths.reduce((total, width) => total + width, 0) + gap * (widths.length - 1);
      if (fullWidth <= available) {
        setVisibleCount(items.length);
        return;
      }
      let used = sizes.at(-1) ?? 0;
      let count = 0;
      for (const width of widths) {
        if (used + gap + width > available) break;
        used += gap + width;
        count++;
      }
      setVisibleCount(count);
    };
    const observer = new ResizeObserver(calculate);
    if (container.current) observer.observe(container.current);
    if (measure.current) observer.observe(measure.current);
    calculate();
    return () => observer.disconnect();
  }, [value, items.length]);
  const overflow = items.slice(visibleCount);
  const selected = overflow.find((item) => item.id === value);
  const selectedLabel = items.find((item) => item.id === value)?.label;
  return (
    <div ref={container} className="records-status-navigation">
      <div
        ref={measure}
        className="workspace-filter-strip records-status-measure"
        aria-hidden="true"
      >
        {items.map((item) => (
          <span key={item.id}>{item.label}</span>
        ))}
        <span>{selectedLabel && selectedLabel.length > 2 ? selectedLabel : '其他'}</span>
      </div>
      <nav aria-label="预约处理状态" className="workspace-filter-strip">
        {items.slice(0, visibleCount).map((item) => (
          <button
            data-track="staff.records.status.select"
            key={item.id}
            aria-pressed={item.id === value}
            onClick={() => onChange(item.id)}
          >
            {item.label}
          </button>
        ))}
        {overflow.length > 0 && (
          <button
            data-track="staff.records.button.7"
            aria-label="更多预约状态"
            aria-haspopup="dialog"
            aria-pressed={!!selected}
            onClick={(event) => onOverflow(overflow, event.currentTarget)}
          >
            {selected?.label || '其他'}
          </button>
        )}
      </nav>
    </div>
  );
}

function RecordFilter({
  menu,
  filters,
  counts,
  slots,
  onChange,
  onClose,
  defaultDate,
  anchor,
  statusOptions,
  campuses,
  dates
}: RecordFilterProps) {
  const today = dateKey();
  const week = weekRange(today);
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    const place = () => {
      const bounds = anchor?.getBoundingClientRect();
      if (!bounds || !panel.current) return;
      const width = Math.min(menu === 'date' ? 320 : 176, window.innerWidth - 24);
      const height = panel.current.offsetHeight;
      setPosition({
        width,
        left: Math.max(12, Math.min(bounds.left, window.innerWidth - width - 12)),
        top: Math.max(
          12,
          bounds.bottom + height + 8 <= window.innerHeight
            ? bounds.bottom + 8
            : bounds.top - height - 8
        )
      });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    panel.current?.querySelector('button')?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchor, menu]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      if (
        !panel.current?.contains(event.target) &&
        !anchor?.contains(event.target) &&
        !event.target.closest('.workspace-control-popover')
      )
        onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('.workspace-control-popover')) {
        onClose();
        anchor?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [anchor, onClose]);
  return (
    <div
      data-track="staff.records.filter.panel"
      ref={panel}
      className="records-filter-popover"
      data-kind={menu}
      style={position}
      role="dialog"
      aria-label={
        menu === 'date'
          ? '预约日期'
          : menu === 'campus'
            ? '校区筛选'
            : menu === 'status'
              ? '状态筛选'
              : '预约时段筛选'
      }
    >
      <div className="record-filter-panel">
        {menu === 'status' && (
          <div className="record-options">
            {statusOptions.map(({ id: value, label }) => (
              <button
                data-track="staff.records.button.17"
                key={value}
                aria-pressed={filters.status === value}
                onClick={() => onChange({ status: filters.status === value ? 'all' : value })}
              >
                {label}：<DataValue label={`${label}数量`}>{counts[value]}</DataValue>
              </button>
            ))}
          </div>
        )}
        {menu === 'date' && (
          <>
            <div className="record-options" role="group" aria-label="快捷预约日期">
              {['当期预约', '本周预约', '不限日期'].map((label, index) => (
                <button
                  data-track="staff.records.button.9"
                  key={label}
                  aria-pressed={
                    index === 0
                      ? filters.date === defaultDate
                      : index === 1
                        ? filters.dateFrom === week.start
                        : !filters.date && !filters.dateFrom
                  }
                  onClick={() => {
                    onChange({
                      date: index === 0 ? (defaultDate ?? '') : '',
                      dateFrom: index === 1 ? week.start : '',
                      dateTo: index === 1 ? week.end : ''
                    });
                    onClose();
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="records-quick-days">
              {dates.map((date) => (
                <button
                  type="button"
                  key={date}
                  data-track="staff.records.quick-day"
                  aria-pressed={filters.date === date}
                  onClick={() => onChange({ date, dateFrom: '', dateTo: '' })}
                >
                  {dayLabel(date)}
                </button>
              ))}
            </div>
            <label>
              指定日期
              <DatePicker
                data-track="staff.records.input.20"
                value={filters.date}
                onChange={(event) =>
                  onChange({ date: event.target.value, dateFrom: '', dateTo: '' })
                }
              />
            </label>
          </>
        )}
        {menu === 'campus' && (
          <div className="record-options">
            {['all', ...campuses].map((campus) => (
              <button
                key={campus}
                type="button"
                data-track="staff.records.campus-option"
                aria-pressed={filters.campus === campus}
                onClick={() => onChange({ campus })}
              >
                {campus === 'all' ? '全部校区' : campus + '校区'}
              </button>
            ))}
          </div>
        )}
        {menu === 'slots' && (
          <div className="record-options">
            {['', ...slots].map((slot) => (
              <button
                data-track="staff.records.filter.slot-option"
                key={slot}
                aria-pressed={filters.timeSlot === slot}
                onClick={() => onChange({ timeSlot: slot })}
              >
                {slot || '全部时段'}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function RecordOverview({
  result,
  filters,
  campuses,
  onFilter
}: {
  result: UseQueryResult<AppointmentOverviewDto>;
  filters: typeof cleanFilters;
  campuses: string[];
  onFilter: (patch: Partial<typeof cleanFilters>) => void;
}) {
  const data = result.data;
  const date = filters.date;
  const weekly = !!filters.dateFrom;
  const [expanded, setExpanded] = useState(() => window.matchMedia('(min-width: 901px)').matches);
  const inWeek = data?.week.dates?.includes(date);
  const otherDate = !!date && !!data && !data.dates.includes(date) && !inWeek;
  const day = useQuery<Pick<AppointmentOverviewDto, 'items'>>({
    queryKey: ['/api/appointments/overview', { date }],
    enabled: useContext(ActivityContext) && expanded && otherDate,
    refetchInterval: false
  });
  const dates =
    data?.dates ||
    Array.from({ length: 7 }, (_, index) => addDays(dateKey(), index)).filter(serviceDay);
  const days = date && !dates.includes(date) ? [date, ...dates] : dates;
  const periods = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = periods.current;
    const current = list?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!expanded || !list || !current) return;
    const bounds = list.getBoundingClientRect();
    const selected = current.getBoundingClientRect();
    if (selected.left < bounds.left || selected.right > bounds.right - 16) {
      list.scrollLeft += selected.left - bounds.left - (bounds.width - selected.width) / 2;
    }
  }, [expanded, date, weekly, data?.dates]);
  const rows = weekly || inWeek ? data?.week.items : otherDate ? day.data?.items : data?.items;
  function select(patch: Partial<typeof cleanFilters> = {}) {
    onFilter(patch);
  }
  return (
    <section className="records-overview" aria-label="近期预约概览">
      <details
        data-track="staff.records.details.23"
        className="records-overview-disclosure"
        open={expanded}
        onToggle={(event) => setExpanded(event.currentTarget.open)}
      >
        <summary data-track="staff.records.summary.24">
          <div>
            <h2>{weekly ? '本周预约概览' : '预约概览'}</h2>
          </div>
          <span className="records-overview-toggle">
            <span className="when-closed">查看概览 ＋</span>
            <span className="when-open">收起概览 −</span>
          </span>
        </summary>
        <div className="records-overview-body">
          <Notice>{result.error?.message}</Notice>
          <div className="records-periods" ref={periods}>
            {['week', ...days].map((value) => (
              <button
                data-track="staff.records.button.25"
                key={value}
                disabled={!data}
                aria-pressed={
                  value === 'week'
                    ? filters.dateFrom === data?.week.start && !!filters.dateFrom
                    : filters.date === value
                }
                onClick={() => {
                  if (!data) return;
                  onFilter({
                    ...(value === 'week'
                      ? { date: '', dateFrom: data.week.start, dateTo: data.week.end }
                      : { date: value, dateFrom: '', dateTo: '' })
                  });
                }}
              >
                {value === 'week' ? '本周' : dayLabel(value)}
              </button>
            ))}
          </div>
          {!date && !weekly ? (
            <p className="field-muted">不限日期，选择上方日期查看时段余量。</p>
          ) : otherDate && day.error ? (
            <Notice>{day.error.message}</Notice>
          ) : !rows && data ? (
            <p role="status">正在加载时段…</p>
          ) : (
            <div className="records-campus-grid">
              {(data?.campuses || campuses).map((campus) => {
                let items: OverviewCell[] = (
                  rows ?? TIME_SLOTS.map((timeSlot) => ({ campus, date, timeSlot }))
                ).filter((item) => item.campus === campus && (weekly || item.date === date));
                if (weekly && data)
                  items = [...new Set(items.map((item) => item.timeSlot))].map((timeSlot) => {
                    const rows = items.filter((item) => item.timeSlot === timeSlot);
                    const sum = (key: 'capacity' | 'occupied' | 'booked' | 'inProgress') =>
                      rows.reduce((total, row) => total + (row[key] ?? 0), 0);
                    return {
                      timeSlot,
                      capacity: sum('capacity'),
                      occupied: sum('occupied'),
                      booked: sum('booked'),
                      inProgress: sum('inProgress'),
                      remaining: rows.reduce(
                        (total, row) => total + (row.ended ? 0 : (row.remaining ?? 0)),
                        0
                      ),
                      ended: rows.every((row) => row.ended)
                    };
                  });
                return (
                  <article className="field-card records-campus" key={campus} aria-busy={!data}>
                    <h3>
                      <button
                        data-track="staff.records.button.26"
                        aria-pressed={filters.campus === campus}
                        onClick={() => select({ campus })}
                      >
                        {campus}校区
                      </button>
                    </h3>
                    {items.map((item) => (
                      <div
                        className="records-slot"
                        key={item.timeSlot}
                        data-selected={
                          (filters.campus === 'all' || filters.campus === campus) &&
                          filters.timeSlot === item.timeSlot
                        }
                      >
                        <button
                          data-track="staff.records.button.27"
                          className="records-slot-main"
                          disabled={!data}
                          aria-pressed={
                            (filters.campus === 'all' || filters.campus === campus) &&
                            filters.timeSlot === item.timeSlot
                          }
                          onClick={() => select({ campus, timeSlot: item.timeSlot })}
                        >
                          <strong data-motion-value="text">{item.timeSlot}</strong>
                          <span data-motion-value="text">
                            {!data ? (
                              <DataValue label="剩余名额" />
                            ) : item.paused ? (
                              '暂停服务'
                            ) : item.ended ? (
                              '时段已结束'
                            ) : !item.capacity ? (
                              '暂停预约'
                            ) : (item.occupied ?? 0) > item.capacity ? (
                              '超出当前上限'
                            ) : !item.remaining ? (
                              '名额已满'
                            ) : (
                              <>
                                剩余 <DataValue label="剩余名额">{item.remaining}</DataValue> 名
                              </>
                            )}
                          </span>
                        </button>
                        <div className="records-slot-status">
                          <span data-motion-value="text">
                            已占 <DataValue label="已占名额">{item.occupied}</DataValue> /{' '}
                            <DataValue label="容量">{item.capacity}</DataValue>
                          </span>
                          <button
                            data-track="staff.records.button.28"
                            disabled={!data}
                            aria-pressed={
                              (filters.campus === 'all' || filters.campus === campus) &&
                              (!filters.timeSlot || filters.timeSlot === item.timeSlot) &&
                              filters.status === 'booked'
                            }
                            onClick={() =>
                              select({ campus, timeSlot: item.timeSlot, status: 'booked' })
                            }
                          >
                            待接收 <DataValue label="待接收">{item.booked}</DataValue>
                          </button>
                          <button
                            data-track="staff.records.button.29"
                            disabled={!data}
                            aria-pressed={
                              (filters.campus === 'all' || filters.campus === campus) &&
                              (!filters.timeSlot || filters.timeSlot === item.timeSlot) &&
                              filters.status === 'in_progress'
                            }
                            onClick={() =>
                              select({ campus, timeSlot: item.timeSlot, status: 'in_progress' })
                            }
                          >
                            维修中 <DataValue label="维修中">{item.inProgress}</DataValue>
                          </button>
                        </div>
                      </div>
                    ))}
                    {!items.length && <p className="field-muted">该日期没有预约时段。</p>}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </details>
    </section>
  );
}
