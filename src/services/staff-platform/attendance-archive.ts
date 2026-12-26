import { monthCounts } from './attendance-counts.ts';
import type { Membership } from '../../../shared/staff-types.ts';
import type { AttendanceMatrixRow } from '../../../shared/attendance-types.ts';
import {
  archiveIdentities,
  archiveTime,
  type ExportPage,
  type ExportSheet
} from '../../../shared/archive.ts';
import { dutyCampusName, dutyTypeLabels } from '../../../shared/duty.ts';
import {
  leadershipPositions,
  positionLabels,
  membershipLabel
} from '../../../shared/staff-organization.ts';
import { archiveOptions } from '../archive-input.ts';

type Facts = {
  rows: AttendanceMatrixRow[];
  first: string;
  last: string;
  now: string;
  scopeMembers: Map<string, string | null>;
  postsInRange: (id: string) => Membership[];
};
type Term = Pick<Membership, 'effectiveFrom' | 'effectiveTo'>;
function heldInMonth(post: Term, month: string) {
  return (
    (!post.effectiveFrom || post.effectiveFrom.slice(0, 7) <= month) &&
    (!post.effectiveTo || post.effectiveTo > month + '-01')
  );
}

type Orders = { memberId: string; month: string; orders: number };
const unique = (values: string[]) => [...new Set(values.filter(Boolean))].join('、');
const hardware = (post: Membership) =>
  post.isPrimary && post.departmentCode === 'hardware' && post.positionCode === 'member';
function priority(posts: Membership[]) {
  if (
    posts.some(
      (post) => post.isPrimary && ['hardware', 'device_station'].includes(post.departmentCode || '')
    )
  )
    return 0;
  if (posts.some((post) => post.assignmentType === 'maintenance_affairs')) return 1;
  if (posts.some((post) => post.assignmentType === 'exchange')) return 2;
  return posts.some(
    (post) =>
      leadershipPositions.includes(post.positionCode) &&
      !['president', 'vice_president'].includes(post.positionCode)
  )
    ? 3
    : 4;
}
function identities(posts: Membership[], retired: boolean) {
  const codes = new Set<string>(retired ? ['retired'] : []);
  for (const post of posts) {
    if (!post.isPrimary) codes.add(post.assignmentType);
    if (hardware(post)) codes.add('hardware');
    if (post.departmentCode === 'device_station') codes.add('device_station');
    if (post.isPrimary) codes.add(post.positionCode === 'member' ? 'member' : 'leader');
  }
  return codes;
}
function postFields(posts: Membership[], retired: boolean, fallback = '') {
  const primary = posts.filter((post) => post.isPrimary);
  return [
    unique(primary.map((post) => post.departmentName || '')) || fallback,
    unique(primary.map((post) => positionLabels[post.positionCode])),
    unique([
      ...posts.filter((post) => !post.isPrimary).map(membershipLabel),
      retired ? '退休老登' : ''
    ])
  ];
}
function months(first: string, last: string) {
  const values: string[] = [];
  const current = new Date(first.slice(0, 7) + '-01T00:00:00Z');
  while (current.toISOString().slice(0, 7) <= last.slice(0, 7)) {
    values.push(current.toISOString().slice(0, 7));
    current.setUTCMonth(current.getUTCMonth() + 1);
  }
  return values;
}
const statusNames = { arrived: '正常到岗', absent: '缺勤', upcoming: '待到岗', paused: '暂停维修' };
const checkins = { direct: '直接签到', qr: '扫码签到', correction: '补录签到' };

export function attendanceSheets(
  input: Record<string, unknown>,
  facts: Facts,
  retired: Map<string, Term>,
  orders: Orders[]
): ExportPage {
  const departments = archiveOptions(input.departments);
  const roles = archiveOptions(input.identities, archiveIdentities);
  const info = ['姓名', '学号', '所属校区', '部门', '职位', '附加身份'];
  const metrics = [
    '应到天数',
    '值班实到',
    '缺勤天数',
    '请假周数',
    '出勤率',
    '临时支援',
    '签到合计',
    '接单量'
  ];
  const total: ExportSheet = { name: '综合考核表', headers: [...info, ...metrics], rows: [] };
  const monthly: ExportSheet = {
    name: '月度统计表',
    headers: [...info, '月份', ...metrics],
    rows: []
  };
  const details: ExportSheet = {
    name: '考勤明细表',
    headers: [
      '姓名',
      '学号',
      '日期',
      '工作校区',
      '值班类型',
      '时段',
      '状态',
      '签到时间',
      '签到方式',
      '补录操作时间'
    ],
    rows: []
  };
  const currentMonth = archiveTime(facts.now).slice(0, 7);
  const periods = months(facts.first, facts.last).filter((month) => month <= currentMonth);
  const groups = new Map<string, AttendanceMatrixRow[]>();
  const counts = new Map<string, number>();
  for (const item of orders) {
    const key = item.memberId + ':' + item.month;
    counts.set(key, (counts.get(key) || 0) + item.orders);
  }
  for (const row of facts.rows) {
    const group = groups.get(row.memberId) ?? [];
    group.push(row);
    groups.set(row.memberId, group);
  }
  const people = [...groups]
    .map(([id, rows]) => {
      const posts = facts.postsInRange(id);
      const home = dutyCampusName(facts.scopeMembers.get(id)) || '';
      const person = rows[0];
      const identity = identities(posts, retired.has(id));
      const fields = [
        person.name,
        person.studentId,
        home,
        ...postFields(posts, retired.has(id), person.department)
      ];
      return { id, rows, posts, fields, identity, rank: priority(posts) };
    })
    .filter(
      ({ posts, identity }) =>
        (!departments.length ||
          posts.some((post) => post.isPrimary && departments.includes(post.departmentId || ''))) &&
        (!roles.length || roles.some((role) => identity.has(role)))
    )
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        [2, 3, 1, 0]
          .map((index) => left.fields[index].localeCompare(right.fields[index], 'zh-CN'))
          .find((diff) => diff !== 0) ||
        left.id.localeCompare(right.id)
    );
  for (const { id, rows, fields, posts } of people) {
    const entries = rows
      .flatMap((row) => row.entries.map((entry) => ({ ...entry, campus: row.campus || '' })))
      .sort((left, right) => left.businessDate.localeCompare(right.businessDate));
    const leave = new Set(rows.flatMap((row) => row.leaveWeeks));
    const breakdown = monthCounts(entries, leave, facts.now);
    const summary = { expected: 0, worked: 0, absent: 0, support: 0, signed: 0, orders: 0 };
    for (const month of periods) {
      const current = posts.filter((post) => heldInMonth(post, month));
      const retirement = retired.get(id);
      const { worked, absent, support, signed, leave: weeks } = breakdown.get(month);
      const expected = worked + absent;
      const orderCount = counts.get(id + ':' + month) || 0;
      if (priority(current) >= 3 && !signed && !absent && !weeks && !orderCount) continue;
      monthly.rows.push([
        ...fields.slice(0, 3),
        ...postFields(current, !!retirement && heldInMonth(retirement, month)),
        month,
        expected,
        worked,
        absent,
        current.some(hardware) ? weeks : '—',
        expected ? worked / expected : '—',
        support,
        signed,
        orderCount
      ]);
      summary.expected += expected;
      summary.worked += worked;
      summary.absent += absent;
      summary.support += support;
      summary.signed += signed;
      summary.orders += orderCount;
    }
    total.rows.push([
      ...fields,
      summary.expected,
      summary.worked,
      summary.absent,
      posts.some(hardware) ? leave.size : '—',
      summary.expected ? summary.worked / summary.expected : '—',
      summary.support,
      summary.signed,
      summary.orders
    ]);
    for (const entry of entries) {
      const kind = entry.record?.checkinSource?.kind;
      details.rows.push([
        fields[0],
        fields[1],
        entry.businessDate,
        entry.campus,
        unique(entry.assignments.map((shift) => dutyTypeLabels[shift.dutyType])),
        unique(entry.assignments.map((shift) => shift.startAt + '–' + shift.endAt)),
        entry.support ? '临时支援' : statusNames[entry.status],
        kind === 'correction' ? '' : archiveTime(entry.record?.occurredAt),
        kind ? checkins[kind] : '',
        kind === 'correction' ? archiveTime(entry.record?.recordedAt) : ''
      ]);
    }
  }
  return { sheets: [total, monthly, details], asOf: facts.now, scope: '', cursor: null };
}
