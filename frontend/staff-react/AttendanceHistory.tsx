import type { AttendanceMatrix, AttendanceMatrixRow } from '../../shared/attendance-types.ts';
import type { PeriodSelection } from '../../shared/period-selection.ts';
import { useState } from 'react';
import { DataValue } from './DataValue';
import './attendance-history.css';

export interface AttendanceHistoryTarget {
  campusId: string;
  memberId: string;
  name: string;
  month: string;
  period?: PeriodSelection;
  issue?: 'absent' | 'leave';
}

export type OpenAttendanceDay = (day: {
  campusId: string;
  businessDate: string;
  memberId: string;
}) => void;

const filters = [
  ['all', '全部'],
  ['hardware', '硬件部'],
  ['fullAttendance', '全勤'],
  ['absent', '有缺勤'],
  ['leave', '有请假'],
  ['exchange', '交流维修']
] as const;
type HistoryFilter = (typeof filters)[number][0];

const historyMetrics = [
  ['签到', (row: AttendanceMatrixRow) => row.summary.arrived],
  ['缺勤', (row: AttendanceMatrixRow) => row.summary.absent],
  ['临时支援', (row: AttendanceMatrixRow) => row.summary.support],
  ['时段接单', (row: AttendanceMatrixRow) => row.workload?.monthly],
  ['累计接单', (row: AttendanceMatrixRow) => row.workload?.total]
] as const;

function matches(row: AttendanceMatrixRow, filter: HistoryFilter) {
  if (filter === 'all') return true;
  if (filter === 'absent') return row.summary.absent > 0;
  if (filter === 'leave') return row.leaveWeeks.length > 0;
  return row[filter];
}

export function AttendanceHistory({
  report,
  period,
  onOpenPerson,
  onExport,
  downloading
}: {
  report?: AttendanceMatrix;
  period: PeriodSelection;
  onOpenPerson?(target: AttendanceHistoryTarget): void;
  onExport(rows: AttendanceMatrixRow[]): void;
  downloading: boolean;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const term = search.trim().toLowerCase();
  const visible = (report?.rows || []).filter(
    (row) =>
      matches(row, filter) &&
      `${row.name} ${row.studentId} ${row.department}`.toLowerCase().includes(term)
  );
  const ordersLabel =
    period.type === 'semester'
      ? '本学期接单'
      : period.type === 'specificMonth' || period.type === 'month'
        ? '月接单'
        : '时段接单';
  const columns = historyMetrics.map(([label, read]) =>
    label === '临时支援' && filter === 'leave'
      ? (['请假周数', (row: AttendanceMatrixRow) => row.leaveWeeks.length] as const)
      : ([label === '时段接单' ? ordersLabel : label, read] as const)
  );
  return (
    <div className="attendance-history-browser" aria-busy={!report}>
      <div className="history-tools">
        <div className="history-search">
          <input
            data-track="staff.history.search"
            type="search"
            aria-label="搜索考勤人员"
            placeholder="姓名 / 学号 / 部门"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <button
          data-track="staff.history.export"
          disabled={!visible.length || downloading}
          onClick={() => onExport(visible)}
        >
          {downloading ? '正在生成…' : '导出当前结果'}
        </button>
      </div>
      <div className="history-filter-bar">
        <div
          className="history-filters workspace-filter-strip"
          role="group"
          aria-label="考勤人员筛选"
        >
          {filters.map(([key, label]) => (
            <button
              type="button"
              data-track="staff.history.filter"
              key={key}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="history-result-count" role="status">
          {report ? `${visible.length} 条记录` : ''}
        </span>
      </div>
      <div className="history-columns" aria-hidden="true">
        <span>人员</span>
        {columns.map(([label]) => (
          <span key={label}>{label}</span>
        ))}
      </div>
      {visible.map((row) => (
        <article className="history-person" key={`${row.campusId}:${row.memberId}`}>
          <button
            data-track="staff.history.person"
            className="history-person-toggle"
            aria-label={`查看${row.name}的个人考勤`}
            onClick={() => {
              if (!report || !row.campusId) return;
              onOpenPerson?.({
                campusId: row.campusId,
                memberId: row.memberId,
                name: row.name,
                month: report.month,
                period,
                issue: filter === 'absent' || filter === 'leave' ? filter : undefined
              });
            }}
          >
            <span className="history-identity">
              <strong>{row.name}</strong>
              <span>
                {[row.studentId, row.campus, row.department, row.exchange && '交流维修']
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
            {columns.map(([label, read]) => (
              <span
                className="history-number"
                key={label}
                data-secondary={label === '临时支援' || label === '请假周数' || undefined}
              >
                <span>{label}</span>
                <DataValue label={label}>{read(row) ?? '—'}</DataValue>
              </span>
            ))}
          </button>
        </article>
      ))}
      {report && !visible.length && (
        <div className="history-empty">
          {report.rows.length ? '没有符合条件的人员' : '当前范围暂无人员'}
          {(search || filter !== 'all') && (
            <button
              data-track="staff.history.reset"
              onClick={() => {
                setSearch('');
                setFilter('all');
              }}
            >
              重置筛选
            </button>
          )}
        </div>
      )}
    </div>
  );
}
