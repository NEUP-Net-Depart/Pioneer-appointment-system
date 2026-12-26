import type { AppointmentRecord } from '../db/records.ts';
import type { appointmentRepository } from '../db/appointments.ts';
import type { ExportPage, ExportSheet } from '../../shared/archive.ts';
import { archiveTime, archiveStatuses, archiveSources } from '../../shared/archive.ts';
import { isObject } from '../../shared/api-types.ts';
import { outcomeLabels } from '../../shared/constants.ts';
import { repairLinkLabels } from '../../shared/repair-links.ts';
import { fail } from '../lib/http.ts';
import { readStoredContact } from '../lib/privacy.ts';
import { archiveRange, archiveOptions } from './archive-input.ts';

type Repository = ReturnType<typeof appointmentRepository>;
type Event = Awaited<ReturnType<Repository['repairEvents']>>[number];
const registration = {
  name: '姓名',
  college: '学院',
  deviceType: '设备类型',
  brand: '品牌',
  series: '产品系列',
  deviceModel: '型号',
  serial: '序列号',
  warranty: '保修',
  liquidMetal: '液金',
  dellG15: 'Dell G15/G16',
  liquidDrop: '进水情况',
  faultType: '故障类型',
  issue: '故障描述',
  note: '登记备注'
};
const contacts = {
  contactType: '联系方式类型',
  contactValue: '联系方式',
  phone: '手机',
  social: '社交账号',
  email: '邮箱'
};
const labels = { ...registration, ...contacts, repairNote: '维修说明', outcome: '维修结果' };
const unknownText = '原文不可核实';
const editAction = 'repairs.information.updated';
const keys = <T extends object>(fields: T) => Object.keys(fields) as (keyof T)[];
const valueOf = (record: unknown, key: string) =>
  isObject(record) && Object.hasOwn(record, key) ? String(record[key] ?? '') : unknownText;

export function originalRegistration(item: AppointmentRecord, events: Event[]) {
  const first = events.find(
    (event) => event.appointmentId === item.id && event.action === editAction
  );
  return Object.fromEntries(
    keys(registration).map((key) => [key, valueOf(first ? first.before : item, key)])
  ) as Record<keyof typeof registration, string>;
}

async function contact(record: unknown, key: keyof typeof contacts, secret: string) {
  const value = valueOf(record, key);
  if (key === 'contactType') return value;
  try {
    return await readStoredContact(value, secret);
  } catch {
    return unknownText;
  }
}

function sheet(name: string, headers: string[]): ExportSheet {
  return { name, headers, rows: [] };
}

export async function appointmentArchive(
  repository: Repository,
  input: Record<string, unknown>,
  campuses: string[],
  scope: string,
  canRead: (item: AppointmentRecord) => boolean,
  secret?: string
): Promise<ExportPage> {
  const range = archiveRange(input, true);
  const cursor = input.cursor === undefined ? [] : input.cursor;
  if (
    !Array.isArray(cursor) ||
    (input.cursor !== undefined &&
      (cursor.length !== 2 ||
        cursor.some((value) => typeof value !== 'string' || !value || value.length > 256) ||
        !Number.isFinite(Date.parse(cursor[0]))))
  )
    fail(400, '导出游标不正确');
  const now = new Date().toISOString();
  const asOf = cursor.length ? input.asOf : now;
  if (
    typeof asOf !== 'string' ||
    asOf > now ||
    !Number.isFinite(Date.parse(asOf)) ||
    new Date(asOf).toISOString() !== asOf
  )
    fail(400, '导出游标不正确');
  if (cursor.length && input.scope !== scope) fail(409, '权限已更新，请重新导出');
  const limit = 200;
  const rows = await repository.archiveItems({
    ...range,
    asOf,
    campuses,
    cursor,
    limit: limit + 1,
    search: typeof input.search === 'string' ? input.search.trim().slice(0, 120) : '',
    statuses: archiveOptions(input.statuses, archiveStatuses),
    sources: archiveOptions(input.sources, archiveSources),
    faults: archiveOptions(input.faults),
    outcomes: archiveOptions(input.outcomes, outcomeLabels)
  });
  const hasMore = rows.length > limit;
  if (hasMore) rows.pop();
  const items = rows.filter(canRead);
  const parentIds = [...new Set(items.map((item) => item.parentAppointmentId).filter(Boolean))];
  const [events, parents] = await Promise.all([
    repository.repairEvents(items.map((item) => item.id)),
    repository.archiveParents(parentIds)
  ]);
  const knownParents = new Set(parents.filter(canRead).map((parent) => parent.id));
  const history = new Map<string, Event[]>();
  for (const event of events) {
    const group = history.get(event.appointmentId) ?? [];
    group.push(event);
    history.set(event.appointmentId, group);
  }
  const common = [
    '预约编号',
    '学号',
    ...Object.values(registration),
    ...(secret ? Object.values(contacts) : [])
  ];
  const main = sheet('预约工单', [
    ...common.map((label) => (label === '故障描述' ? '当前故障描述' : label)),
    '首次登记故障描述',
    '来源',
    '登记人',
    '登记时间',
    '校区',
    '预约日期',
    '时段',
    '地点',
    '状态',
    '接收人',
    '接收时间',
    '主修人',
    '开始时间',
    '结束时间',
    '维修说明',
    '维修结果',
    '历史维修编号',
    '关联编号',
    '关联类型',
    '关联人',
    '关联时间'
  ]);
  const original = sheet('原始登记', [...common, '协议确认时间', '协议版本']);
  const transfers = sheet('维修交接记录', [
    '预约编号',
    '交接时间',
    '交出账号',
    '接手账号',
    '经办人',
    '交接原因'
  ]);
  const changes = sheet('信息修改记录', [
    '预约编号',
    '修订号',
    '修改时间',
    '经办人',
    '操作',
    '字段',
    '修改前',
    '修改后',
    '原因'
  ]);
  for (const item of items) {
    const logs = history.get(item.id) ?? [];
    const initial = originalRegistration(item, logs);
    const currentValues = [item.id, item.studentId, ...keys(registration).map((key) => item[key])];
    const originalValues = [
      item.id,
      item.studentId,
      ...keys(registration).map((key) => initial[key])
    ];
    if (secret)
      for (const key of keys(contacts)) {
        const first = logs.find(
          (event) =>
            event.action === editAction &&
            (!isObject(event.before) ||
              Object.hasOwn(event.before, key) ||
              (isObject(event.after) && Object.hasOwn(event.after, key)))
        );
        const current = await contact(item, key, secret);
        currentValues.push(current);
        originalValues.push(first ? await contact(first.before, key, secret) : current);
      }
    const linked = knownParents.has(item.parentAppointmentId);
    const status =
      item.status === 'booked' && item.receivedAt
        ? 'received'
        : item.status === 'booked' && !item.startedAt && item.expiresAt && item.expiresAt <= asOf
          ? 'expired'
          : item.status;
    main.rows.push([
      ...currentValues,
      initial.issue,
      archiveSources[item.source],
      item.registeredBy,
      archiveTime(item.createdAt),
      item.campus,
      item.date,
      item.timeSlot,
      item.locationSnapshot,
      archiveStatuses[status],
      item.receivedByName || item.receivedBy,
      archiveTime(item.receivedAt),
      item.assignedToName || item.assignedTo,
      archiveTime(item.startedAt),
      archiveTime(item.completedAt),
      item.repairNote,
      item.outcome ? outcomeLabels[item.outcome] : '',
      item.repairNumber,
      linked ? item.parentAppointmentId : '',
      linked && item.linkKind ? repairLinkLabels[item.linkKind] : '',
      linked ? item.linkedBy : '',
      linked ? archiveTime(item.linkedAt) : ''
    ]);
    original.rows.push([...originalValues, archiveTime(item.agreementAt), item.agreementVersion]);
    for (const event of logs) {
      const { before, after, action, actorName, reason } = event;
      const date = archiveTime(event.occurredAt);
      const revision =
        isObject(after) && typeof after.revision === 'number' ? after.revision : null;
      if (event.occurredAt > asOf || (revision !== null && revision > item.revision))
        fail(409, '工单已更新，请重新导出');
      if (action === 'repairs.transferred')
        transfers.rows.push([
          item.id,
          date,
          valueOf(before, 'assignedTo'),
          valueOf(after, 'assignedTo'),
          actorName,
          reason
        ]);
      if (action !== editAction && action !== 'repairs.corrected') continue;
      for (const key of keys(labels)) {
        const sensitive = Object.hasOwn(contacts, key);
        if (sensitive && !secret) continue;
        if (
          isObject(before) &&
          isObject(after) &&
          !Object.hasOwn(before, key) &&
          !Object.hasOwn(after, key)
        )
          continue;
        const read = (record: unknown) =>
          sensitive && secret
            ? contact(record, key as keyof typeof contacts, secret)
            : valueOf(record, key);
        const previous = await read(before),
          current = await read(after);
        if (previous !== current || previous === unknownText)
          changes.rows.push([
            item.id,
            revision,
            date,
            actorName,
            action === editAction ? '资料校对' : '更正结果',
            labels[key],
            previous,
            current,
            reason
          ]);
      }
    }
  }
  const tail = rows.at(-1);
  return {
    sheets: [main, original, transfers, changes],
    asOf,
    scope,
    cursor: tail && hasMore ? [tail.createdAt, tail.id] : null
  };
}
