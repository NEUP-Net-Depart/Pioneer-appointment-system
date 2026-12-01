import type { AttendanceMatrix, AttendanceMatrixRow } from '../../shared/attendance-types.ts';
import type { AttendanceHistoryTarget, OpenAttendanceDay } from './AttendanceHistory.tsx';
import { useQuery } from '@tanstack/react-query';
import { dutyCampusName, dutyTypeLabels } from '../../shared/duty.ts';
import { addDays } from '../../shared/time.ts';
import { Modal, time } from './field/ui';
import { DatePicker } from './SelectionControls.tsx';
import './attendance-history.css';

const labels = { arrived: '已签到', absent: '缺勤', upcoming: '待签到', paused: '暂停服务' };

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

export function AttendancePersonHistory({
  target,
  allTime,
  onPeriodChange,
  onOpenDay,
  onClose
}: {
  target: AttendanceHistoryTarget;
  allTime: boolean;
  onPeriodChange(month: string, allTime: boolean): void;
  onOpenDay?: OpenAttendanceDay;
  onClose(): void;
}) {
  const { campusId, memberId, month } = target;
  const result = useQuery<AttendanceMatrix>({
    queryKey: ['/api/attendance/matrix', { campusId, memberId, month: allTime ? 'all' : month }]
  });
  const row = result.data?.rows[0];
  const totals = [
    ['签到天数', row?.summary.arrived],
    ['排班天数', row?.summary.expected],
    ['实际值班', row?.workedDays],
    ['缺勤天数', row?.summary.absent],
    ['请假周数', row?.leaveWeeks.length],
    ['累计接单', row?.workload?.total]
  ] as const;
  const entries = row?.entries || [];
  const ordered =
    target.issue === 'absent'
      ? [
          ...entries.filter((entry) => entry.status === 'absent'),
          ...entries.filter((entry) => entry.status !== 'absent')
        ]
      : entries;
  const leave = !!row?.leaveWeeks.length && (
    <section className="person-history-leave">
      <h3>请假周</h3>
      {row.leaveWeeks.map((week) => (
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
      onClose={onClose}
    >
      <div className="person-history-controls">
        <strong>{dutyCampusName(campusId)}</strong>
        {!allTime && (
          <DatePicker
            data-track="staff.history.person-month"
            mode="month"
            value={month}
            min="2000-01"
            max="2100-12"
            label="选择个人考勤月份"
            onChange={(event) => event.target.value && onPeriodChange(event.target.value, false)}
          />
        )}
        <button
          data-track="staff.history.person-range"
          aria-pressed={allTime}
          onClick={() => onPeriodChange(month, !allTime)}
        >
          {allTime ? '按月查看' : '累计考勤'}
        </button>
      </div>
      {result.isPending && <p role="status">正在读取考勤…</p>}
      {result.error && (
        <p role="alert" className="react-error">
          {result.error.message}
        </p>
      )}
      {result.data && (
        <>
          <dl className="person-history-totals">
            {totals.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value ?? (label === '累计接单' ? '—' : 0)}</dd>
              </div>
            ))}
          </dl>
          {target.issue === 'leave' && leave}
          <section aria-label="逐日考勤">
            {ordered.map((entry) => (
              <article className="history-entry" key={entry.businessDate}>
                <div>
                  <strong>{allTime ? entry.businessDate : entry.businessDate.slice(5)}</strong>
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
                {row?.canManage && onOpenDay && (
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
            {!entries.length && <p className="history-empty">暂无逐日考勤记录</p>}
          </section>
          {target.issue !== 'leave' && leave}
        </>
      )}
    </Modal>
  );
}
