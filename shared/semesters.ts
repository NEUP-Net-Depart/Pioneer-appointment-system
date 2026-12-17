import { addDays, validDate } from './time.ts';

export interface SemesterPeriod {
  id: string;
  label: string;
  start: string;
  end: string;
}

export const semesters: readonly SemesterPeriod[] = [
  {
    id: '2026-2027-1',
    label: '2026-2027 学年秋季学期',
    start: '2026-08-30',
    end: '2027-02-27'
  },
  {
    id: '2026-2027-2',
    label: '2026-2027 学年春季学期',
    start: '2027-02-28',
    end: '2027-08-28'
  },
  {
    id: '2027-2028-1',
    label: '2027-2028 学年秋季学期',
    start: '2027-08-29',
    end: '2028-02-26'
  },
  {
    id: '2027-2028-2',
    label: '2027-2028 学年春季学期',
    start: '2028-02-27',
    end: '2028-08-26'
  }
];

export function semesterById(id: string | undefined) {
  return semesters.find((semester) => semester.id === id) ?? null;
}

export function validateSemesterCalendar(items: readonly SemesterPeriod[] = semesters) {
  if (!items.length) throw new Error('学期映射不能为空');
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (
      !item.id ||
      !item.label ||
      !validDate(item.start) ||
      !validDate(item.end) ||
      new Date(`${item.start}T00:00:00Z`).getUTCDay() !== 0 ||
      new Date(`${item.end}T00:00:00Z`).getUTCDay() !== 6 ||
      item.start > item.end
    )
      throw new Error(`学期映射日期不正确: ${item.id}`);
    if (index && items[index - 1].end >= item.start)
      throw new Error(`学期间存在重叠或未排序: ${item.id}`);
    if (index && addDays(items[index - 1].end, 1) !== item.start)
      throw new Error(`学期间存在日期空档: ${item.id}`);
  }
  return true;
}

validateSemesterCalendar();
