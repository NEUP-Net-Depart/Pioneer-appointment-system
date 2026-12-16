export type PlacementCandidate = Pick<
  DutyShift,
  'memberId' | 'businessDate' | 'dutyType' | 'startAt' | 'endAt'
> &
  Partial<Pick<DutyShift, 'id' | 'homeCampusId'>>;
import type {
  DutyAssignmentSummary,
  DutyPlannerPersonDto,
  DutySelfChange,
  DutyShift,
  DutyType
} from '../../shared/staff-types.ts';

type ShiftTime = Pick<DutyShift, 'businessDate' | 'startAt' | 'endAt'>;
type DraftShift = ShiftTime & DutyAssignmentSummary;

import {
  DUTY_START,
  DUTY_END,
  canAssignDuty,
  dutySelfChange,
  dutyTypeLabels,
  isDutyExempt
} from '../../shared/duty.ts';

export function dutyTargetKey(row: DutyAssignmentSummary) {
  return `${row.memberId}:${row.businessDate}:${row.dutyType}`;
}

export function updateDutyExclusions(
  excluded: readonly DutyAssignmentSummary[],
  removed: readonly DutyAssignmentSummary[],
  kept: readonly DutyAssignmentSummary[]
) {
  const targets = new Map(excluded.map((row) => [dutyTargetKey(row), row]));
  for (const { memberId, businessDate, dutyType } of removed) {
    const target = { memberId, businessDate, dutyType };
    targets.set(dutyTargetKey(target), target);
  }
  for (const row of kept) targets.delete(dutyTargetKey(row));
  return [...targets.values()];
}

function shiftKey(row: ShiftTime & DutyAssignmentSummary) {
  return `${dutyTargetKey(row)}:${row.startAt}:${row.endAt}`;
}

export function retainPublishedShifts(
  published: readonly DutyShift[],
  draft: readonly DutyShift[]
) {
  const originals = new Map(published.map((row) => [shiftKey(row), row]));
  return draft.map((row) => originals.get(shiftKey(row)) ?? row);
}

export function dutyChanges(published: readonly DutyShift[], draft: readonly DutyShift[]) {
  const before = new Set(published.map(shiftKey));
  const after = new Set(draft.map(shiftKey));
  const added = draft.filter((row) => !before.has(shiftKey(row)));
  const removed = published.filter((row) => !after.has(shiftKey(row)));
  const changes = { moved: 0, added: added.length, removed: removed.length };
  for (const row of added) {
    const from = removed.findIndex((old) => old.memberId === row.memberId);
    if (from < 0) continue;
    removed.splice(from, 1);
    changes.moved++;
    changes.added--;
    changes.removed--;
  }
  return changes;
}

function sameShifts(first: readonly DraftShift[], second: readonly DraftShift[]) {
  const keys = new Set(first.map(shiftKey));
  return first.length === second.length && second.every((row) => keys.has(shiftKey(row)));
}

function addedShifts<T extends DraftShift>(rows: readonly T[], before: readonly T[]) {
  const keys = new Set(before.map(shiftKey));
  return rows.filter((row) => !keys.has(shiftKey(row)));
}

export function mergeDutyDraft<T extends DraftShift>(
  previous: readonly T[],
  draft: readonly T[],
  latest: readonly T[],
  invalidateSuggestions = false
) {
  const retained = invalidateSuggestions
    ? draft.filter((row) => !('suggested' in row && row.suggested))
    : draft;
  const memberIds = new Set([...previous, ...retained, ...latest].map((row) => row.memberId));
  const rows = [];
  const conflicts = [];
  for (const memberId of memberIds) {
    const old = previous.filter((row) => row.memberId === memberId);
    const local = retained.filter((row) => row.memberId === memberId);
    const remote = latest.filter((row) => row.memberId === memberId);
    if (sameShifts(local, old) || sameShifts(local, remote)) {
      rows.push(...remote);
    } else if (sameShifts(remote, old)) {
      rows.push(
        ...local.map((row) => remote.find((item) => shiftKey(item) === shiftKey(row)) || row)
      );
    } else {
      const localRemoved = addedShifts(old, local);
      const remoteRemoved = addedShifts(old, remote);
      const localAdded = addedShifts(local, old);
      const remoteAdded = addedShifts(remote, old);
      const bothChangedOrigin = localRemoved.some((row) =>
        remoteRemoved.some((item) => shiftKey(item) === shiftKey(row))
      );
      const differentDestinations = !sameShifts(localAdded, remoteAdded);
      const overlappingAdditions = localAdded.some((row) =>
        remoteAdded.some((item) => shiftKey(item) !== shiftKey(row) && dutyOverlap(item, row))
      );
      if ((bothChangedOrigin && differentDestinations) || overlappingAdditions) {
        rows.push(...remote);
        conflicts.push({ memberId, local, remote });
      } else {
        const removed = new Set(localRemoved.map(shiftKey));
        rows.push(
          ...remote.filter((row) => !removed.has(shiftKey(row))),
          ...addedShifts(localAdded, remote)
        );
      }
    }
  }
  return { rows, conflicts };
}

export function dutyOverlap(row: ShiftTime, other: ShiftTime) {
  return (
    row.businessDate === other.businessDate &&
    row.startAt < other.endAt &&
    other.startAt < row.endAt
  );
}

export function dutyPlacementIssue({
  data,
  rows,
  person,
  row
}: {
  data: { campusId: string; paused: readonly string[] };
  rows: readonly DutyShift[];
  person?: Pick<DutyPlannerPersonDto, 'homeCampusId' | 'memberships'> & {
    otherShifts?: readonly ShiftTime[];
  };
  row: PlacementCandidate;
}) {
  if (
    (person?.homeCampusId || row.homeCampusId) &&
    (person?.homeCampusId || row.homeCampusId) !== data.campusId
  )
    return '非本校区成员';
  if (!person) return '人员已失效';
  if (isDutyExempt(person.memberships, row.businessDate)) return '不参与值班';
  if (!canAssignDuty(person.memberships, row.businessDate, row.dutyType))
    return `无${dutyTypeLabels[row.dutyType]}值班资格`;
  if (data.paused.includes(row.businessDate)) return '当天停服';
  if (
    person.otherShifts?.some((other) => dutyOverlap(row, other)) ||
    rows.some(
      (other) => other.id !== row.id && other.memberId === row.memberId && dutyOverlap(row, other)
    )
  ) {
    return '班次重叠';
  }
  return '';
}

export function dutyDraftShift(
  person: { memberId: string; name: string },
  target: { businessDate: string; dutyType: DutyType }
): DutyShift {
  return {
    id: crypto.randomUUID(),
    memberId: person.memberId,
    memberName: person.name,
    businessDate: target.businessDate,
    dutyType: target.dutyType,
    source: 'manual',
    startAt: DUTY_START,
    endAt: DUTY_END
  };
}

export function dutyRestorePlan(
  change: DutySelfChange,
  changes: readonly DutySelfChange[],
  draft: readonly DutyShift[],
  placementIssue: (row: PlacementCandidate, rows: DutyShift[]) => string
) {
  const affected = changes
    .filter((item) => item.coverId === change.coverId)
    .flatMap((item) => {
      const current = draft.find((row) => dutySelfChange(row, [item]));
      return current ? [{ current, memberId: item.previousMemberId, name: item.previousName }] : [];
    });
  let issue = '';
  if (affected.length !== (change.kind === 'exchange' ? 2 : 1)) {
    issue = '关联班次已变更或暂停，请手动核对班表';
  } else if (
    affected.some(({ current }) => current.startAt !== DUTY_START || current.endAt !== DUTY_END)
  ) {
    issue = '特殊时段班次请手动调整';
  } else {
    const remaining = draft.filter((row) => !affected.some(({ current }) => current.id === row.id));
    for (const { current, memberId, name } of affected) {
      const reason = placementIssue({ ...current, memberId }, remaining);
      if (reason) {
        issue = `${name} · ${reason}`;
        break;
      }
    }
  }
  return { affected, issue };
}
