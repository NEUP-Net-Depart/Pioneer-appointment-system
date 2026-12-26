import { validDate, addDays } from '../../shared/time.ts';
import { fail } from '../lib/http.ts';

export function archiveRange(input: Record<string, unknown>, all = false) {
  const { first, last } = input;
  if (all && first === '' && last === '') return { first: '2000-01-01', last: '2100-12-31' };
  if (
    !validDate(first) ||
    !validDate(last) ||
    first > last ||
    first < '2000-01-01' ||
    last > '2100-12-31'
  )
    fail(400, '导出日期不正确');
  if (!all && last > addDays(first, 365)) fail(400, '考勤一次最多导出 366 天');
  return { first, last };
}

export function archiveOptions(value: unknown, allowed?: object) {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    value.some(
      (entry) =>
        typeof entry !== 'string' ||
        !entry ||
        entry.length > 120 ||
        (allowed && !Object.hasOwn(allowed, entry))
    )
  )
    fail(400, '导出筛选条件不正确');
  return [...new Set<string>(value)];
}
