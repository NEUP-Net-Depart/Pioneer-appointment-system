import { addDays, dateKey } from './time.ts';

export type ExportCell = string | number | null;
export type ExportSheet = { name: string; headers: string[]; rows: ExportCell[][] };
export type ExportPage = {
  sheets: ExportSheet[];
  cursor: [string, string] | null;
  asOf: string;
  scope: string;
};
export type ArchiveRange = { first: string; last: string };
export const archiveIdentities = {
  hardware: '硬件部部员',
  device_station: '设备服务站',
  maintenance_affairs: '维修事务',
  exchange: '交流维修',
  leader: '负责人',
  retired: '退休老登',
  member: '普通部员'
};
export const archiveSources = { booking: '网上预约', onsite: '现场登记' };
export const archiveStatuses = {
  booked: '已预约',
  received: '已接收',
  in_progress: '维修中',
  completed: '已完结',
  cancelled: '已取消',
  expired: '已逾期'
};
export function archivePeriod(period: string, today = dateKey()) {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const schoolYear = year - Number(month < 9);
  const spring = month >= 3 && month <= 8;
  const previous = period.startsWith('previous');
  if (period === 'all') return { first: '', last: '' };
  if (period === 'month')
    return {
      first: today.slice(0, 7) + '-01',
      last: addDays(
        month === 12
          ? year + 1 + '-01-01'
          : year + '-' + String(month + 1).padStart(2, '0') + '-01',
        -1
      )
    };
  if (period.endsWith('Year')) {
    const start = schoolYear - Number(previous);
    return { first: start + '-09-01', last: start + 1 + '-08-31' };
  }
  if (previous !== spring) {
    const start = schoolYear + Number(spring);
    return { first: start + '-03-01', last: start + '-08-31' };
  }
  return { first: schoolYear + '-09-01', last: addDays(schoolYear + 1 + '-03-01', -1) };
}

export function archiveTime(value?: string | null) {
  if (!value) return '';
  const time = Date.parse(value);
  return Number.isFinite(time)
    ? new Date(time + 28800000).toISOString().slice(0, 19).replace('T', ' ')
    : value;
}
