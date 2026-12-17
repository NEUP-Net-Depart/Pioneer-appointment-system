import { addDays, calendarWeekRange, dateKey } from './time.ts';
import { semesterById } from './semesters.ts';

export type PeriodSelection =
  | { type: 'today' }
  | { type: 'week' }
  | { type: 'month' }
  | { type: 'all' }
  | { type: 'recent'; days: 7 | 30 }
  | { type: 'date'; date: string }
  | { type: 'specificMonth'; month: string }
  | { type: 'semester'; semesterId: string }
  | { type: 'custom'; start: string; end: string };

export function monthBounds(month: string) {
  const start = `${month}-01`;
  const last = new Date(`${start}T00:00:00Z`);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const end = last.toISOString().slice(0, 10);
  return { start, end };
}

export function periodBounds(period: PeriodSelection, today = dateKey()) {
  switch (period.type) {
    case 'today':
      return { start: today, end: today };
    case 'recent':
      return { start: addDays(today, 1 - period.days), end: today };
    case 'week':
      return calendarWeekRange(today);
    case 'month':
      return monthBounds(today.slice(0, 7));
    case 'date':
      return { start: period.date, end: period.date };
    case 'specificMonth':
      return monthBounds(period.month);
    case 'semester': {
      const semester = semesterById(period.semesterId);
      return semester ? { start: semester.start, end: semester.end } : { start: today, end: today };
    }
    case 'custom':
      return { start: period.start, end: period.end };
    case 'all':
      return null;
  }
}

export function periodQuery(period: PeriodSelection, today = dateKey()): Record<string, string> {
  if (period.type === 'all') return {};
  if (period.type === 'semester') return { semesterId: period.semesterId };
  if (period.type === 'today') return { date: today };
  if (period.type === 'date') return { date: period.date };
  const bounds = periodBounds(period, today);
  return bounds ? { dateFrom: bounds.start, dateTo: bounds.end } : {};
}

export function periodLabel(period: PeriodSelection, today = dateKey()) {
  const bounds = periodBounds(period, today);
  switch (period.type) {
    case 'today':
      return `当日 · ${today}`;
    case 'week':
      return `当周 · ${bounds?.start} 至 ${bounds?.end}`;
    case 'month':
      return `当月 · ${today.slice(0, 7)}`;
    case 'all':
      return '不限日期';
    case 'recent':
      return `最近 ${period.days} 天`;
    case 'date':
      return `指定日期 · ${period.date}`;
    case 'specificMonth':
      return `指定月份 · ${period.month}`;
    case 'semester':
      return semesterById(period.semesterId)?.label || '指定学期';
    case 'custom':
      return `${period.start} 至 ${period.end}`;
  }
}

// The matrix retains its monthly query and accepts single days as inclusive ranges.
export function matrixPeriodQuery(
  period: PeriodSelection,
  today = dateKey()
): Record<string, string> {
  if (period.type === 'month') return { month: today.slice(0, 7) };
  if (period.type === 'specificMonth') return { month: period.month };
  if (period.type === 'semester') return { semesterId: period.semesterId };
  const bounds = periodBounds(period, today);
  if (!bounds) throw new Error('请选择考勤时段');
  return { dateFrom: bounds.start, dateTo: bounds.end };
}
