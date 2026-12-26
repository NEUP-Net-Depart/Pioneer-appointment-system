import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { MotionMeter } from './MotionMeter';
import { DataValue } from './DataValue';
import { useContext } from 'react';
import { ActivityContext, Notice } from './field/ui';
import { WorkspaceHeader } from './WorkspaceHeader';
import { calendarRanges, otherRanges, isStatsRange } from '../../shared/statistics.ts';
import { type ServiceDay } from './ServiceTrend';
import './analysis.css';
import { OperationsBoard, type BoardLinks } from './OperationsBoard';
import './operations-board.css';
import { Select, DatePicker } from './SelectionControls.tsx';
import { RefreshTarget } from './WorkspaceToolbar.tsx';
import { dateKey, validDate } from '../../shared/time.ts';
import { useWorkspacePeriod, useWorkspaceValue, useWorkspaceSearch } from './workspace-session';
import { positionLabels } from '../../shared/staff-organization.ts';
import { HelpHint } from './HelpHint';
import type { IdentityLabel } from '../../shared/staff-types.ts';
import { StaffIdentity } from './StaffIdentity';

type Indicators = {
  label: string;
  total: number;
  completed: number;
  open: number;
  expired: number;
  averageWait: number | null;
  averageRepair: number | null;
  success: number | null;
};

export type Summary = {
  longRepair?: number;
  longWait?: number;
  demand?: (Indicators & { days: number })[];
  averageRepair?: number | null;
  repairSamples?: number;
  averageWait?: number | null;
  waitSamples?: number;
  overnight?: number;
  firstBacklog?: { date: string; campus: string; count: number };
  sites?: Indicators[];
  duty?: {
    date: string;
    campusId: string;
    present: number;
    absent: number;
    signed: number;
    support: number;
    upcoming: number;
  }[];
  availableCampuses: string[];
  total: number;
  completed: number;
  cancelled: number;
  expired: number;
  first: string;
  last: string;
  received: number;
  repairing: number;
  onsite: number;
  repaired: number;
  classified: number;
  partial: number;
  unresolved: number;
  repairSuccessRate: number;
  linkedRepairs: number;
  completionRate: number;
  daily: Record<string, ServiceDay>;
  faults: Record<string, number>;
  faultResults: Record<string, { partial: number; unresolved: number }>;
  campuses: Record<string, number>;
  technicians: Record<
    string,
    {
      assignedToName?: string;
      studentId: string;
      identity: IdentityLabel | null;
      started: number;
      completed: number;
    }
  >;
};

const appointmentFilters = [
  { label: positionLabels.member, codes: ['member'] },
  { label: `${positionLabels.head}（含副职）`, codes: ['head', 'deputy_head'] },
  { label: `${positionLabels.director}（含副职）`, codes: ['director', 'deputy_director'] },
  { label: `${positionLabels.president}（含副职）`, codes: ['president', 'vice_president'] },
  { label: '退休老登', codes: ['retired_elder'] }
];

function RepairResults({ data }: { data: Summary }) {
  const rows = [
    { label: '已解决', count: data.repaired, color: 'var(--board-teal)' },
    { label: '部分解决', count: data.partial, color: 'var(--board-blue)' },
    { label: '未解决', count: data.unresolved, color: 'var(--board-amber)' },
    {
      label: '无需维修',
      count: data.classified - data.repaired - data.partial - data.unresolved,
      color: 'var(--board-light)'
    },
    { label: '历史未分类', count: data.completed - data.classified, color: '#73839a' }
  ].filter((row) => row.count > 0);
  const segments = rows.map((row, index) => {
    const offset = rows.slice(0, index).reduce((sum, item) => sum + item.count, 0);
    const length = (100 * row.count) / data.completed;
    return (
      <circle
        key={row.label}
        cx="50"
        cy="50"
        r="43"
        fill="none"
        pathLength="100"
        stroke={row.color}
        strokeWidth="11"
        strokeDasharray={length + ' 100'}
        strokeDashoffset={(-100 * offset) / data.completed}
      />
    );
  });
  return (
    <section className="field-card board-outcomes">
      <h2>维修结果</h2>
      <div className="result-composition">
        <div className="result-total">
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <g transform="rotate(-90 50 50)">{segments}</g>
          </svg>
          <strong>{data.completed}</strong>
          <span>已完结</span>
        </div>
        <dl>
          {rows.map((row) => (
            <div key={row.label}>
              <dt>
                <i style={{ background: row.color }} />
                {row.label}
              </dt>
              <dd>{row.count}</dd>
              <dd>{Math.round((100 * row.count) / data.completed)}%</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

function FaultDistribution({
  values,
  total,
  outcomes
}: {
  values: Record<string, number>;
  total: number;
  outcomes: Summary['faultResults'];
}) {
  const entries = Object.entries(values).sort((a, b) => b[1] - a[1]);
  const maximum = Math.max(1, total);
  return entries.length ? (
    <ul className="report-distribution">
      {entries.map(([label, count]) => (
        <li data-motion-item="" key={label}>
          <div>
            <span data-motion-value="text">{label}</span>
            <strong>
              <DataValue label={`${label}数量`}>{count}</DataValue>
              <small data-motion-value="number">
                {' '}
                ·{' '}
                <DataValue
                  label={`${label}占比`}
                >{`${total ? Math.round((count / total) * 100) : 0}%`}</DataValue>
              </small>
            </strong>
          </div>
          {outcomes?.[label] && outcomes[label].unresolved + outcomes[label].partial > 0 && (
            <p className="fault-outcomes">
              {[
                outcomes[label].partial ? '部分解决 ' + outcomes[label].partial : '',
                outcomes[label].unresolved ? '未解决 ' + outcomes[label].unresolved : ''
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
          <MotionMeter max={maximum} value={count} label={`${label} ${count} 条`} />
        </li>
      ))}
    </ul>
  ) : (
    <p className="field-muted">当前范围没有记录。</p>
  );
}

export function Statistics({
  campuses,
  onRecords,
  onDuty
}: { campuses: readonly string[] } & BoardLinks) {
  const active = useContext(ActivityContext);
  const [range, setRange] = useWorkspaceValue('statsRange', 'week', isStatsRange);
  const [day, setDay] = useWorkspacePeriod('statsDay', '', validDate, { period: dateKey() });
  const [campus, setCampus] = useWorkspaceValue('statsCampus', '', (value) =>
    campuses.includes(value)
  );
  const [search, setSearch] = useWorkspaceSearch('statsSearch');
  const [appointment, setAppointment] = useWorkspaceValue('statsAppointment', '', (value) =>
    appointmentFilters.some(({ codes }) => codes[0] === value)
  );
  function selectRange(next: string) {
    setDay('');
    setRange(next);
  }
  const result = useQuery<Summary>({
    queryKey: ['/api/stats/summary', { range, day, ...(campus ? { campus } : {}) }],
    refetchInterval: false,
    enabled: active,
    placeholderData: keepPreviousData
  });
  const data = result.isPlaceholderData ? undefined : result.data;
  const loading = result.isPending || result.isPlaceholderData;
  const error = result.error?.message;
  const availableCampuses = result.data?.availableCampuses ?? (campus ? [campus] : []);

  const technicians = Object.entries(data?.technicians || {});
  const keyword = search.trim().toLowerCase();
  const appointmentCodes = appointmentFilters.find(({ codes }) => codes[0] === appointment)?.codes;
  const visibleTechnicians = technicians
    .filter(([account, counts]) => {
      const matchesSearch = [counts.assignedToName, counts.studentId, account].some((value) =>
        value?.toLowerCase().includes(keyword)
      );
      return (
        matchesSearch &&
        (!appointmentCodes || (counts.identity && appointmentCodes.includes(counts.identity.code)))
      );
    })
    .sort((a, b) => b[1].completed - a[1].completed);
  return (
    <section className="report-workspace operations-board">
      <WorkspaceHeader group="现场工作" title="统计分析">
        <HelpHint data-track="staff.statistics.helphint.6" label="统计口径">
          按预约到场日统计，含现场登记。本周从周一开始，本年度从 1 月开始，本学年从 9
          月开始，均截至北京时间今天。修复成功率以明确分类的完结单为分母。平均等待从接收算至开始，平均维修从开始算至完结，均为自然时间，仅计时间完整且顺序正确的记录。跨日指接收或开修早于今天且仍未完结，不等于超时。出勤率只看已结束的有效排班，支援单列。人员工作量按当前主修人统计。
        </HelpHint>
        {data?.first && (
          <span className="stats-interval">
            {data.first}
            {data.first !== data.last && ' 至 ' + data.last}
          </span>
        )}
        <RefreshTarget
          updatedAt={result.dataUpdatedAt}
          failed={result.isError}
          data-track="staff.statistics.button.1"
          key={`${range}:${day}:${campus}`}
          onRefresh={() => result.refetch({ throwOnError: true, cancelRefetch: false })}
        />
      </WorkspaceHeader>
      <section className="board-filters" aria-label="统计范围">
        <div className="board-ranges" role="group" aria-label="常用周期">
          {Object.entries(calendarRanges).map(([key, label]) => (
            <button
              type="button"
              data-track="staff.statistics.period"
              key={key}
              aria-pressed={!day && range === key}
              onClick={() => selectRange(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <Select
          aria-label="统计范围"
          data-track="staff.statistics.select.2"
          placeholder="更多周期"
          value={!day && Object.hasOwn(otherRanges, range) ? range : ''}
          onChange={(event) => selectRange(event.target.value)}
        >
          {Object.entries(otherRanges).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </Select>
        {availableCampuses.length > 1 || campus ? (
          <Select
            aria-label="服务校区"
            data-track="staff.statistics.campus"
            value={campus}
            onChange={(event) => setCampus(event.target.value)}
          >
            <option value="">全部校区</option>
            {availableCampuses.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </Select>
        ) : (
          <span className="board-campus">{availableCampuses[0]}</span>
        )}
        <div className="board-day">
          <DatePicker
            aria-label="查看单日"
            placeholder="查看单日"
            data-track="staff.statistics.input.3"
            value={day}
            onChange={(event) => setDay(event.target.value)}
          />
          {day && (
            <button
              type="button"
              data-track="staff.statistics.button.4"
              aria-label="清除日期"
              onClick={() => setDay('')}
            >
              ×
            </button>
          )}
        </div>
      </section>
      <Notice>{error}</Notice>
      <div aria-busy={loading}>
        <OperationsBoard
          key={[range, day, campus].join(':')}
          data={data}
          pending={loading}
          campus={campus}
          onCampus={setCampus}
          onRecords={onRecords}
          onDuty={onDuty}
        />
        <div className="report-grid">
          {data && data.completed > 0 && <RepairResults data={data} />}
          {data && data.completed > 0 && (
            <section className="field-card">
              <h2>故障分类</h2>
              <FaultDistribution
                values={data.faults}
                total={data.completed}
                outcomes={data.faultResults}
              />
            </section>
          )}
          {data && technicians.length > 0 && (
            <section className="field-card report-wide">
              <div className="analysis-heading">
                <h2>维修人员工作量</h2>
                <span>
                  {technicians.length} 人主修 · 人均{' '}
                  {(
                    technicians.reduce((sum, [, row]) => sum + row.started, 0) / technicians.length
                  ).toFixed(1)}{' '}
                  单
                </span>
              </div>
              <div className="report-person-filters" role="group" aria-label="筛选维修人员">
                <input
                  data-track="staff.statistics.search"
                  type="search"
                  aria-label="搜索姓名或学号"
                  placeholder="搜索姓名或学号"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                <Select
                  data-track="staff.statistics.appointment"
                  aria-label="按当前任职筛选"
                  value={appointment}
                  onChange={(event) => setAppointment(event.target.value)}
                >
                  <option value="">全部任职</option>
                  {appointmentFilters.map(({ label, codes: [code] }) => (
                    <option value={code} key={code}>
                      {label}
                    </option>
                  ))}
                </Select>
                {data && <span role="status">{visibleTechnicians.length} 人</span>}
              </div>
              <div className="report-workload">
                {visibleTechnicians.map(([account, counts]) => (
                  <article data-motion-item={account} key={account}>
                    <div className="report-workload-person">
                      <div>
                        <strong data-motion-value="text">{counts.assignedToName || account}</strong>
                        {counts.assignedToName && (
                          <small data-motion-value="text">{counts.studentId || account}</small>
                        )}
                      </div>
                      <StaffIdentity identities={counts.identity ? [counts.identity] : []} />
                    </div>
                    <span>
                      开始 <b>{counts.started}</b>
                    </span>
                    <span>
                      完成 <b>{counts.completed}</b>
                    </span>
                    <span>
                      完成率{' '}
                      <b>
                        {counts.started ? Math.round((counts.completed / counts.started) * 100) : 0}
                        %
                      </b>
                    </span>
                  </article>
                ))}
              </div>
              {data && visibleTechnicians.length === 0 && (
                <p className="field-muted">
                  {technicians.length ? '没有符合条件的维修人员。' : '当前范围没有已分配维修。'}
                </p>
              )}
            </section>
          )}
        </div>
        {!data && !loading && error && (
          <button data-track="staff.statistics.button.5" onClick={() => result.refetch()}>
            重新读取统计
          </button>
        )}
      </div>
    </section>
  );
}
