import type { AttendanceMatrixRow, PeriodCounts } from '../../../shared/attendance-types.ts';

type Entry = AttendanceMatrixRow['entries'][number];

export function completedShift(entry: Entry, now: number) {
  return (
    entry.status === 'arrived' &&
    entry.assignments.length > 0 &&
    entry.assignments.every(
      (shift) => Date.parse(entry.businessDate + 'T' + shift.endAt + ':00+08:00') <= now
    )
  );
}

export function monthCounts(entries: Entry[], leaveWeeks: Iterable<string>, now: string) {
  const months = new Map<string, PeriodCounts>();
  const instant = Date.parse(now);
  function get(month: string) {
    let counts = months.get(month);
    if (!counts) {
      counts = { month, signed: 0, worked: 0, support: 0, absent: 0, leave: 0, orders: 0 };
      months.set(month, counts);
    }
    return counts;
  }
  const signedDates = new Set<string>();
  for (const entry of entries) {
    if (entry.status !== 'arrived' && entry.status !== 'absent') continue;
    const counts = get(entry.businessDate.slice(0, 7));
    if (entry.status === 'absent') counts.absent++;
    else {
      if (!signedDates.has(entry.businessDate)) counts.signed++;
      signedDates.add(entry.businessDate);
      if (entry.support) counts.support++;
      if (completedShift(entry, instant)) counts.worked++;
    }
  }
  for (const week of leaveWeeks) get(week.slice(0, 7)).leave++;
  return { months, get };
}
