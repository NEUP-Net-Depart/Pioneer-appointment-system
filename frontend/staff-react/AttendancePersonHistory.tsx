import type {
  AttendanceLifetime,
  AttendanceMatrix,
  AttendanceMatrixRow
} from '../../shared/attendance-types.ts';
import { useRef, useState } from 'react';
import type { AttendanceHistoryTarget, OpenAttendanceDay } from './AttendanceHistory.tsx';
import type { PeriodSelection } from '../../shared/period-selection.ts';
import {
  matrixPeriodQuery,
  monthBounds,
  periodBounds,
  periodLabel
} from '../../shared/period-selection.ts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DUTY_START, dutyCampusName, dutyTypeLabels } from '../../shared/duty.ts';
import { addDays, dateKey } from '../../shared/time.ts';
import { request } from './request.ts';
import { Modal, time } from './field/ui';
import { DatePicker } from './SelectionControls.tsx';
import './attendance-history.css';

const labels = { arrived: '已签到', absent: '缺勤', upcoming: '待签到', paused: '暂停服务' };

const metricLabels = {
  arrived: '签到天数',
  worked: '实际值班',
  absent: '缺勤天数',
  leaveWeeks: '请假周数',
  support: '临时支援',
  orders: '累计接单'
} as const;
type Metric = keyof typeof metricLabels;
type Filter = Metric | 'all';
type FilterProps = { filter: Filter; select(value: Filter): void };

function MetricFilters({
  counts,
  ordersLabel = metricLabels.orders,
  filter,
  select
}: FilterProps & {
  counts: Record<Metric, number | undefined>;
  ordersLabel?: string;
}) {
  return (
    <div className="person-history-totals" role="group" aria-label="筛选个人记录">
      {(Object.keys(metricLabels) as Metric[]).map((key) => (
        <button
          key={key}
          type="button"
          data-track="staff.history.metric"
          aria-pressed={filter === key}
          onClick={() => select(filter === key ? 'all' : key)}
        >
          <span>{key === 'orders' ? ordersLabel : metricLabels[key]}</span>
          <strong>{counts[key] ?? '—'}</strong>
        </button>
      ))}
    </div>
  );
}

function checkinSource(record: AttendanceMatrixRow['entries'][number]['record']) {
  const source = record?.checkinSource;
  if (source?.kind === 'qr') return `签到码：${source.issuerName || '未记录出码人'}`;
  if (source?.kind === 'direct') return '本人直接签到';
  if (source?.kind === 'correction') {
    const operator = source.operatorName || source.operatorAccount;
    return `补录${operator ? `：${operator}` : ''}${source.timeBasis === 'duty_start' ? ' · 按班次开始时间记账' : ''}`;
  }
  return record && source ? '历史记录未保存签到来源' : '';
}

function LifetimeHistory({
  target,
  filter,
  select,
  openMonth
}: FilterProps & {
  target: AttendanceHistoryTarget;
  openMonth(month: string): void;
}) {
  const { campusId, memberId } = target;
  const result = useQuery<AttendanceLifetime>({
    queryKey: ['/api/attendance/matrix', { campusId, memberId, month: 'all' }],
    refetchInterval: false
  });
  if (result.isPending) return <p role="status">正在读取考勤…</p>;
  if (result.error)
    return (
      <p role="alert" className="react-error">
        {result.error.message}
      </p>
    );
  const { months, totalOrders, orderMonths } = result.data;
  const sum = (key: 'arrived' | 'absent' | 'support' | 'leaveWeeks') =>
    months.reduce((total, item) => total + item[key], 0);
  const arrived = sum('arrived'),
    support = sum('support');
  const counts = {
    arrived,
    worked: arrived - support,
    absent: sum('absent'),
    leaveWeeks: sum('leaveWeeks'),
    support,
    orders: totalOrders
  };
  const matching =
    filter === 'orders'
      ? orderMonths.map((item) => ({ month: item.month, description: `接单 ${item.orders} 单` }))
      : months.flatMap((item) => {
          if (filter === 'all')
            return [
              {
                month: item.month,
                description: `签到 ${item.arrived} · 缺勤 ${item.absent} · 支援 ${item.support}${item.leaveWeeks ? ` · 请假 ${item.leaveWeeks} 周` : ''}`
              }
            ];
          const count = filter === 'worked' ? item.arrived - item.support : item[filter];
          return count
            ? [{ month: item.month, description: `${metricLabels[filter]} ${count}` }]
            : [];
        });
  return (
    <>
      <MetricFilters counts={counts} filter={filter} select={select} />
      <section aria-label="按月汇总">
        {matching.map((item) => (
          <button
            type="button"
            className="history-month-row"
            key={item.month}
            data-track="staff.history.open-month"
            aria-label={`查看${item.month}考勤`}
            onClick={() => openMonth(item.month)}
          >
            <strong>{item.month}</strong>
            <span>{item.description}</span>
          </button>
        ))}
        {!matching.length && (
          <p className="history-empty">
            {filter === 'all' ? '暂无考勤记录' : `暂无${metricLabels[filter]}记录`}
          </p>
        )}
      </section>
    </>
  );
}

export function AttendancePersonHistory({
  target,
  allTime,
  originDay,
  onPeriodChange,
  onOpenDay,
  onClose
}: {
  target: AttendanceHistoryTarget;
  allTime: boolean;
  originDay?: string;
  onPeriodChange(month: string, allTime: boolean): void;
  onOpenDay?: OpenAttendanceDay;
  onClose(): void;
}) {
  const { campusId, memberId, month } = target;
  const period: PeriodSelection = target.period ?? { type: 'specificMonth', month };
  const monthly = period.type === 'month' || period.type === 'specificMonth';
  const scope = monthly ? '本月' : period.type === 'semester' ? '本学期' : '该时段';
  const [filter, setFilter] = useState<Filter>(
    target.issue === 'leave' ? 'leaveWeeks' : (target.issue ?? 'all')
  );
  const content = useRef<HTMLDivElement>(null);
  const client = useQueryClient();
  const [selected, setSelected] = useState<Map<string, string> | null>(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  function select(value: Filter) {
    setFilter(value);
    requestAnimationFrame(() =>
      content.current?.querySelector('section')?.scrollIntoView({ block: 'nearest' })
    );
  }
  const result = useQuery<AttendanceMatrix>({
    queryKey: ['/api/attendance/matrix', { campusId, memberId, ...matrixPeriodQuery(period) }],
    enabled: !allTime,
    refetchInterval: false
  });
  const row = result.data?.rows[0];
  const counts = {
    arrived: row?.summary.arrived,
    worked: row?.workedDays,
    absent: row?.summary.absent,
    leaveWeeks: row?.leaveWeeks.length,
    support: row?.summary.support,
    orders: row?.workload?.monthly
  };
  const entries = row?.entries || [];
  const { start: startDate, end: endDate } = periodBounds(period) ?? monthBounds(month);
  const weekday = new Date(`${startDate}T00:00:00Z`).getUTCDay();
  const offset = monthly ? (weekday + 6) % 7 : weekday;
  const numDays =
    Math.round(
      (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86400000
    ) + 1;
  function changePeriod(month: string, lifetime: boolean) {
    setSelected(null);
    setNotice('');
    onPeriodChange(month, lifetime);
  }
  async function saveDates() {
    if (!selected?.size || saving.current) return;
    saving.current = true;
    setBusy(true);
    const remaining = new Map(selected);
    const failures: string[] = [];
    for (const [businessDate, requestId] of [...selected].sort()) {
      try {
        await request('/api/attendance/corrections', {
          method: 'POST',
          body: {
            campusId,
            memberId,
            businessDate,
            requestId,
            reason,
            timeMode: 'duty_start'
          }
        });
        remaining.delete(businessDate);
      } catch (error) {
        failures.push(
          `${businessDate.slice(5)} ${error instanceof Error ? error.message : '保存失败'}`
        );
      }
    }
    setSelected(remaining.size ? remaining : null);
    setNotice([`已补录 ${selected.size - remaining.size} 天`, ...failures].join('；'));
    try {
      await client.invalidateQueries({
        predicate: ({ queryKey }) => {
          const path = String(queryKey[0]);
          return (
            path.startsWith('/api/attendance/') ||
            [
              '/api/me/attendance',
              '/api/me/volunteer-summary',
              '/api/field/home',
              '/api/field/board'
            ].includes(path)
          );
        }
      });
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  const ordered = entries.filter((entry) => {
    if (filter === 'all') return true;
    if (filter === 'support') return entry.support;
    if (filter === 'worked') return entry.status === 'arrived' && !entry.support;
    return entry.status === filter;
  });
  const leave = (filter === 'leaveWeeks' || (filter === 'all' && !!row?.leaveWeeks.length)) && (
    <section className="person-history-leave">
      <h3>请假周</h3>
      {!row?.leaveWeeks.length && <p>{scope}没有请假周</p>}
      {row?.leaveWeeks.map((week) => (
        <p key={week}>
          {week} 至 {addDays(week, 6)} · 未排班
        </p>
      ))}
    </section>
  );
  return (
    <Modal
      title={`${target.name} · 个人考勤`}
      sidePanel
      className="person-history-panel"
      onClose={() => {
        if (!saving.current) onClose();
      }}
    >
      <div className="person-history-controls">
        <strong>{dutyCampusName(campusId)}</strong>
        <div className="person-history-period">
          <div className="workspace-segmented-control" role="group" aria-label="考勤统计范围">
            {!monthly ? (
              <>
                <strong>{periodLabel(period)}</strong>
                <button
                  type="button"
                  data-track="staff.history.person-range"
                  disabled={busy}
                  onClick={() => changePeriod(month, false)}
                >
                  切换到按月
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  data-track="staff.history.person-range"
                  aria-pressed={!allTime}
                  onClick={() => allTime && changePeriod(month, false)}
                >
                  按月查看
                </button>
                <button
                  type="button"
                  data-track="staff.history.person-range"
                  aria-pressed={allTime}
                  disabled={busy}
                  onClick={() => !allTime && changePeriod(month, true)}
                >
                  累计考勤
                </button>
              </>
            )}
          </div>
          {!allTime && (
            <div className="history-month-actions">
              {monthly && (
                <DatePicker
                  data-track="staff.history.person-month"
                  mode="month"
                  value={month}
                  min="2000-01"
                  max="2100-12"
                  aria-label="个人考勤月份"
                  label="选择个人考勤月份"
                  disabled={busy}
                  onChange={(event) =>
                    event.target.value && changePeriod(event.target.value, false)
                  }
                />
              )}
              {row?.canManage && row.activeMember && (
                <button
                  type="button"
                  data-track="staff.history.backfill"
                  disabled={busy}
                  aria-expanded={selected !== null}
                  onClick={() => {
                    setSelected(selected ? null : new Map());
                    setNotice('');
                    setReason('');
                  }}
                >
                  补录
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      <div ref={content}>
        {!allTime && selected && row?.canManage && row.activeMember && (
          <section className="history-backfill" aria-label="选择补录日期">
            <div className="history-backfill-calendar">
              {(!monthly
                ? ['日', '一', '二', '三', '四', '五', '六']
                : ['一', '二', '三', '四', '五', '六', '日']
              ).map((day) => (
                <span key={day}>{day}</span>
              ))}
              {Array.from({ length: numDays }, (_, index) => {
                const date = addDays(startDate, index);
                const entry = entries.find((item) => item.businessDate === date);
                const start = entry?.assignments[0]?.startAt || DUTY_START;
                const blocked = entry?.record
                  ? '已签到'
                  : result.data?.pausedDates?.includes(date)
                    ? '暂停服务'
                    : date > dateKey() || Date.parse(`${date}T${start}:00+08:00`) > Date.now()
                      ? '尚未到场次时间'
                      : '';
                return (
                  <button
                    type="button"
                    key={date}
                    data-track="staff.history.backfill-date"
                    style={index === 0 ? { gridColumnStart: offset + 1 } : undefined}
                    disabled={busy || !!blocked}
                    aria-pressed={selected.has(date)}
                    aria-label={`${date}${blocked && ` ${blocked}`}`}
                    title={blocked || date}
                    onClick={() => {
                      const next = new Map(selected);
                      if (next.has(date)) next.delete(date);
                      else next.set(date, crypto.randomUUID());
                      setSelected(next);
                    }}
                  >
                    {!monthly && (index === 0 || date.endsWith('-01'))
                      ? `${Number(date.slice(5, 7))}/${Number(date.slice(-2))}`
                      : Number(date.slice(-2))}
                  </button>
                );
              })}
            </div>
            <label>
              补录理由（选填）
              <input
                data-track="staff.history.backfill-reason"
                maxLength={500}
                disabled={busy}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                  setSelected(
                    new Map([...selected.keys()].map((date) => [date, crypto.randomUUID()]))
                  );
                }}
              />
            </label>
            <div className="schedule-actions">
              <button
                type="button"
                data-track="staff.history.backfill-cancel"
                disabled={busy}
                onClick={() => setSelected(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="field-primary"
                data-track="staff.history.backfill-save"
                disabled={busy || !selected.size}
                onClick={() => void saveDates()}
              >
                {busy ? '正在保存…' : `补录${selected.size ? ` ${selected.size} 天` : ''}`}
              </button>
            </div>
          </section>
        )}
        {notice && <p role="status">{notice}</p>}
        {allTime && (
          <LifetimeHistory
            target={target}
            filter={filter}
            select={select}
            openMonth={(value) => onPeriodChange(value, false)}
          />
        )}
        {!allTime && result.isPending && <p role="status">正在读取考勤…</p>}
        {!allTime && result.error && (
          <p role="alert" className="react-error">
            {result.error.message}
          </p>
        )}
        {!allTime && result.data && (
          <>
            <MetricFilters
              ordersLabel={`${scope}接单`}
              counts={counts}
              filter={filter}
              select={select}
            />
            {filter === 'orders' && (
              <section className="person-history-leave" aria-label="接单统计">
                <h3>{periodLabel(period)} 接单</h3>
                <p>首次接手工单 {counts.orders ?? '—'} 单</p>
              </section>
            )}
            {filter !== 'orders' && filter !== 'leaveWeeks' && (
              <section aria-label="逐日考勤">
                {ordered.map((entry) => (
                  <article className="history-entry" key={entry.businessDate}>
                    <div>
                      <strong>{entry.businessDate.slice(5)}</strong>
                      <span className="history-entry-status" data-status={entry.status}>
                        {entry.support ? '临时支援' : labels[entry.status]}
                      </span>
                    </div>
                    <div className="history-entry-facts">
                      {entry.assignments.length > 0 && (
                        <span>
                          {entry.assignments
                            .map(
                              (shift) =>
                                `${dutyTypeLabels[shift.dutyType]} ${shift.startAt}–${shift.endAt}`
                            )
                            .join('、')}
                        </span>
                      )}
                      {entry.record && (
                        <span>
                          {[`${time(entry.record.occurredAt)} 签到`, checkinSource(entry.record)]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </div>
                    {row?.canManage && onOpenDay && entry.businessDate !== originDay && (
                      <button
                        data-track="staff.history.open-day"
                        onClick={() =>
                          onOpenDay({ campusId, memberId, businessDate: entry.businessDate })
                        }
                      >
                        查看当日考勤
                      </button>
                    )}
                  </article>
                ))}
                {!ordered.length && (
                  <p className="history-empty">
                    {filter === 'all'
                      ? '暂无逐日考勤记录'
                      : `${scope}没有${metricLabels[filter]}记录`}
                  </p>
                )}
              </section>
            )}
            {leave}
          </>
        )}
      </div>
    </Modal>
  );
}
