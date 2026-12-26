import { archivePeriod } from './archive.ts';
import { addDays, weekRange } from './time.ts';

export const calendarRanges = {
  today: '今天',
  week: '本周',
  month: '本月',
  term: '本学期',
  year: '本年度'
};
export const otherRanges = {
  '7': '最近 7 天',
  '30': '最近 30 天',
  schoolYear: '本学年',
  all: '全部记录'
};
export const isStatsRange = (range: string) =>
  Object.hasOwn(calendarRanges, range) || Object.hasOwn(otherRanges, range);

export function statsStart(range: string, today: string) {
  switch (range) {
    case 'today':
      return today;
    case 'week':
      return weekRange(today).start;
    case 'month':
      return today.slice(0, 7) + '-01';
    case 'year':
      return today.slice(0, 4) + '-01-01';
    case 'term':
    case 'schoolYear':
      return archivePeriod(range, today).first;
    case 'all':
      return '';
    default:
      return addDays(today, range === '30' ? -29 : -6);
  }
}
