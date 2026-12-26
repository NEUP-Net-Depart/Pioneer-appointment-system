import type {
  AttendanceMatrix,
  AttendancePeriod,
  PeriodCounts,
  PeriodPerson
} from '../../shared/attendance-types.ts';

export const overviewFilters = {
  worked: '值班实到',
  absent: '缺勤',
  support: '临时支援',
  orders: '接单量'
} as const;
export const teamLabels = {
  all: '全部人员',
  hardware: '硬件部',
  deviceStation: '设备服务站',
  maintenance: '维修事务',
  exchange: '交流维修'
} as const;
export type Team = keyof typeof teamLabels;
export const filters = {
  all: '全部',
  fullAttendance: '全勤',
  absent: '有缺勤',
  leave: '有请假'
} as const;
export type HistoryFilter = keyof typeof filters | keyof typeof overviewFilters | 'repeated';
export const filterKeys = Object.keys(filters) as (keyof typeof filters)[];
export const metricKeys = Object.keys(overviewFilters) as (keyof typeof overviewFilters)[];

function sum(months: Omit<PeriodCounts, 'month'>[]) {
  const counts = { worked: 0, signed: 0, absent: 0, support: 0, orders: 0, leave: 0 };
  for (const item of months) {
    counts.worked += item.worked;
    counts.signed += item.signed;
    counts.absent += item.absent;
    counts.support += item.support;
    counts.orders += item.orders;
    counts.leave += item.leave;
  }
  return counts;
}

type Person = PeriodPerson & ReturnType<typeof sum> & { total?: number };
export function analyzeAttendance(
  team: Team,
  report?: AttendanceMatrix,
  overview?: AttendancePeriod
) {
  const inTeam = (row: AttendanceMatrix['rows'][number] | PeriodPerson) =>
    team === 'all' || row[team];
  const people: Person[] = overview
    ? overview.people.filter(inTeam).map((row) => ({ ...row, ...sum(row.months) }))
    : (report?.rows || []).filter(inTeam).map((row) => ({
        memberId: row.memberId,
        campusId: row.campusId,
        campus: row.campus,
        name: row.name,
        studentId: row.studentId,
        department: row.department,
        hardware: row.hardware,
        exchange: row.exchange,
        fullAttendance: row.fullAttendance,
        months: [],
        worked: row.completedDays ?? row.workedDays,
        signed: row.summary.arrived,
        absent: row.summary.absent,
        support: row.summary.support,
        orders: row.workload?.monthly ?? 0,
        total: row.workload?.total,
        leave: row.leaveWeeks.length
      }));
  const totals = sum(people);
  const expected = totals.worked + totals.absent;
  const absent = new Map<string, number>();
  for (const person of people)
    if (person.absent)
      absent.set(person.memberId, (absent.get(person.memberId) ?? 0) + person.absent);
  const repeated = new Set([...absent].filter(([, count]) => count >= 2).map(([id]) => id));
  return { people, totals, expected, repeated, absent: absent.size };
}

export function matches(row: Person, filter: HistoryFilter, repeated: Set<string>) {
  if (filter === 'all') return true;
  if (filter === 'repeated') return row.absent > 0 && repeated.has(row.memberId);
  return Boolean(row[filter]);
}

export function columns(period: boolean, filter: HistoryFilter) {
  const result: [string, keyof ReturnType<typeof sum> | 'total'][] = [
    ['签到', 'signed'],
    ['缺勤', 'absent'],
    [filter === 'leave' ? '请假周数' : '临时支援', filter === 'leave' ? 'leave' : 'support']
  ];
  if (period) result.push(['值班实到', 'worked'], ['接单量', 'orders']);
  else result.push(['月接单', 'orders'], ['累计接单', 'total']);
  return result;
}
