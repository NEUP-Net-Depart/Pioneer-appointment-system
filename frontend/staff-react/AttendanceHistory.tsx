import {
  analyzeAttendance,
  teamLabels,
  type Team,
  filters,
  filterKeys,
  overviewFilters,
  metricKeys,
  type HistoryFilter,
  matches,
  columns
} from './attendance-analysis';
import { useMemo, useState } from 'react';
import { ArchiveDialog } from './ArchiveDialog';
import type {
  AttendancePeriod,
  AttendanceMatrix,
  AttendanceMatrixRow
} from '../../shared/attendance-types.ts';
import { useWorkspaceSearch, useWorkspaceState } from './workspace-session';
import { Select } from './SelectionControls';
import { DataValue } from './DataValue';
import './attendance-history.css';
import './analysis.css';

export interface AttendanceHistoryTarget {
  campusId: string;
  memberId: string;
  name: string;
  month: string;
  issue?: 'absent' | 'leave';
}

export type OpenAttendanceDay = (day: {
  campusId: string;
  businessDate: string;
  memberId: string;
}) => void;

export function AttendanceHistory({
  scope,
  campuses,
  campusId,
  report,
  overview,
  period,
  onOpenPerson,
  onExport,
  downloading
}: {
  scope: string;
  campuses: { id: string; name: string }[];
  campusId: string;
  report?: AttendanceMatrix;
  overview?: AttendancePeriod;
  period: string;
  onOpenPerson?(target: AttendanceHistoryTarget): void;
  onExport(rows: AttendanceMatrixRow[]): void;
  downloading: boolean;
}) {
  const [expanded, setExpanded] = useState('');
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useWorkspaceSearch('attendanceSearch', '', scope);
  const [team, setTeam] = useWorkspaceState<Team>(
    'attendanceTeam',
    (saved) =>
      typeof saved === 'string' && Object.hasOwn(teamLabels, saved) ? (saved as Team) : 'all',
    scope
  );
  const [filter, setFilter] = useWorkspaceState<HistoryFilter>(
    'attendanceFilter',
    (saved) =>
      [...filterKeys, ...metricKeys, 'repeated' as const].find((id) => id === saved) ?? 'all',
    scope
  );
  const term = search.trim().toLowerCase();
  const ready = !!(report || overview);
  const analysis = useMemo(
    () => analyzeAttendance(team, report, overview),
    [team, report, overview]
  );
  const { people, totals, expected, absent, repeated } = analysis;
  const visible = people.filter(
    (row) =>
      matches(row, filter, repeated) &&
      [row.name, row.studentId, row.department].join(' ').toLowerCase().includes(term)
  );
  const metrics = columns(!!overview, filter);
  const secondary =
    filter === 'support' || filter === 'leave' ? (overview ? 'worked' : 'total') : 'support';
  const selectedLabel =
    filter === 'repeated'
      ? '多次缺勤'
      : filter === 'worked' || filter === 'support' || filter === 'orders'
        ? overviewFilters[filter]
        : '';
  const toggle = (key: HistoryFilter) => {
    setFilter(filter === key ? 'all' : key);
    setExpanded('');
  };
  const issue =
    filter === 'absent' || filter === 'repeated'
      ? 'absent'
      : filter === 'leave'
        ? 'leave'
        : undefined;
  return (
    <div className="attendance-history-browser" aria-busy={!ready}>
      {ready && people.length > 0 && (
        <section className="attendance-analysis" aria-label="考勤概览">
          <div className="analysis-heading">
            <h2>
              出勤率{' '}
              <strong>
                {expected
                  ? ((totals.worked * 100) / expected).toFixed(1).replace(/\.0$/, '') + '%'
                  : '—'}
              </strong>
            </h2>
            <span>
              {expected ? '应到 ' + expected + ' 人次' : '暂无已结束的值班'}
              {absent > 0 && ' · ' + absent + ' 人缺勤'}
              {repeated.size > 0 && (
                <>
                  {' '}
                  ·{' '}
                  <button
                    type="button"
                    data-track="staff.history.repeated"
                    aria-pressed={filter === 'repeated'}
                    onClick={() => toggle('repeated')}
                  >
                    {repeated.size} 人多次缺勤
                  </button>
                </>
              )}
            </span>
          </div>
          <div className="analysis-totals">
            {metricKeys.map((key) => (
              <button
                type="button"
                key={key}
                data-track="staff.history.metric"
                aria-pressed={filter === key}
                onClick={() => toggle(key)}
              >
                <span>{overviewFilters[key]}</span>
                <strong>{totals[key]}</strong>
              </button>
            ))}
          </div>
        </section>
      )}
      <div className="history-tools">
        <Select
          aria-label="工作身份"
          data-track="staff.history.team"
          value={team}
          onChange={(event) => {
            setTeam(event.target.value as Team);
            setExpanded('');
          }}
        >
          {Object.entries(teamLabels).map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </Select>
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
          data-track="staff.history.archive"
          disabled={downloading || !ready}
          onClick={() => setOpen(true)}
        >
          {downloading ? '正在生成…' : '导出'}
        </button>
      </div>
      {open && (
        <ArchiveDialog
          campus={campusId}
          campuses={campuses}
          onClose={() => setOpen(false)}
          current={{
            period,
            month: report?.month || overview?.first.slice(0, 7) || '',
            count: report ? visible.length : 0,
            download: () => {
              const included = new Set(
                visible.map((person) => person.campusId + ':' + person.memberId)
              );
              onExport(
                report?.rows.filter((row) => included.has(row.campusId + ':' + row.memberId)) ?? []
              );
            }
          }}
        />
      )}
      <div className="history-filter-bar">
        <div
          className="history-filters workspace-filter-strip"
          role="group"
          aria-label="考勤人员筛选"
        >
          {filterKeys.map((key) => (
            <button
              type="button"
              data-track="staff.history.filter"
              key={key}
              aria-pressed={filter === key}
              onClick={() => toggle(key)}
            >
              {filters[key]}
            </button>
          ))}
        </div>
        <span className="history-result-count" role="status">
          {ready ? [selectedLabel, `${visible.length} 条记录`].filter(Boolean).join(' · ') : ''}
        </span>
      </div>
      <div className="history-columns" aria-hidden="true">
        <span>人员</span>
        {metrics.map(([label]) => (
          <span key={label}>{label}</span>
        ))}
      </div>
      {visible.map((row) => {
        const key = row.campusId + ':' + row.memberId;
        return (
          <article className="history-person" key={`${row.campusId}:${row.memberId}`}>
            <button
              data-track="staff.history.person"
              className="history-person-toggle"
              aria-label={`查看${row.name}的个人考勤`}
              aria-expanded={overview && row.months.length ? expanded === key : undefined}
              onClick={() => {
                if (overview && row.months.length) {
                  setExpanded(expanded === key ? '' : key);
                  return;
                }
                if (!row.campusId) return;
                if (overview) {
                  onOpenPerson?.({
                    campusId: row.campusId,
                    memberId: row.memberId,
                    name: row.name,
                    month: overview.first.slice(0, 7)
                  });
                  return;
                }
                if (!report) return;
                onOpenPerson?.({
                  campusId: row.campusId,
                  memberId: row.memberId,
                  name: row.name,
                  month: report.month,
                  issue
                });
              }}
            >
              <span className="history-identity">
                <strong>{row.name}</strong>
                <span>
                  {[
                    row.studentId,
                    row.campus,
                    row.department,
                    row.maintenance && '维修事务',
                    row.exchange && '交流维修'
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              {metrics.map(([label, read]) => (
                <span
                  className="history-number"
                  key={label}
                  data-secondary={secondary === read || undefined}
                >
                  <span>{label}</span>
                  <DataValue label={label}>{row[read] ?? '—'}</DataValue>
                </span>
              ))}
            </button>
            {overview && expanded === key && (
              <div className="analysis-months">
                {row.months.map((item) => (
                  <button
                    type="button"
                    aria-label={
                      item.month +
                      ' 签到 ' +
                      item.signed +
                      ' 缺勤 ' +
                      item.absent +
                      ' 支援 ' +
                      item.support +
                      ' 请假 ' +
                      item.leave +
                      ' 周 接单 ' +
                      item.orders
                    }
                    data-track="staff.history.month"
                    key={item.month}
                    onClick={() => {
                      if (row.campusId)
                        onOpenPerson?.({
                          campusId: row.campusId,
                          memberId: row.memberId,
                          name: row.name,
                          month: item.month,
                          issue
                        });
                    }}
                  >
                    <strong>{item.month}</strong>
                    {metrics.map(
                      ([, read]) =>
                        read !== 'total' && (
                          <span key={read} data-secondary={secondary === read || undefined}>
                            {item[read]}
                          </span>
                        )
                    )}
                  </button>
                ))}
              </div>
            )}
          </article>
        );
      })}
      {ready && !visible.length && (
        <div className="history-empty">
          {people.length ? '没有符合条件的人员' : '当前范围暂无人员'}
          {(search || team !== 'all' || filter !== 'all') && (
            <button
              data-track="staff.history.reset"
              onClick={() => {
                setTeam('all');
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
