import type { OrganizationUnitDto } from '../../shared/staff-types.ts';
import type { MemberDetailDto, MemberMembership } from './management-types.ts';

interface MembershipProps {
  detail: MemberDetailDto;
  departments: readonly OrganizationUnitDto[];
  onSaved(): unknown;
  onDirty(dirty: boolean): void;
  onBusy(busy: boolean): void;
}
import { failureFrom } from '../../shared/api-types.ts';
import { track } from '../../shared/telemetry-client.ts';
import { Select, DatePicker } from './SelectionControls.tsx';
import { useContext, useEffect, useRef, useState } from 'react';
import { ActivityContext, Modal, Notice } from './field/ui';
import { membershipLabel } from '../../shared/staff-organization.ts';
import {
  AdditionalMembershipFields,
  DepartmentAppointmentFields
} from './MemberAppointmentFields.tsx';
import { request } from './request.ts';
import { academicYear, dateKey, addDays, nextYearDate, validDate } from '../../shared/time.ts';
import { useUnsavedChanges } from './useUnsavedChanges.ts';

const empty = () => ({
  departmentId: '',
  exchangeParticipation: false,
  maintenanceParticipation: false,
  positionCode: 'member' as import('../../shared/staff-types.ts').PositionCode,
  replacesMembershipId: '',
  effectiveFrom: dateKey(),
  effectiveTo: ''
});
export function MemberMemberships({
  detail,
  departments,
  onSaved,
  onDirty,
  onBusy
}: MembershipProps) {
  const active = useContext(ActivityContext),
    lock = useRef(false);
  const [draft, setDraft] = useState(empty),
    [adding, setAdding] = useState(false),
    [ending, setEnding] = useState<MemberMembership | null>(null),
    [endDate, setEndDate] = useState(dateKey());
  const [correcting, setCorrecting] = useState<MemberMembership | null>(null);
  const [retirementStart, setRetirementStart] = useState<string | null>(null);
  const [confirmRevocation, setConfirmRevocation] = useState(false);
  const [correctFrom, setCorrectFrom] = useState('');
  const [correctUntil, setCorrectUntil] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const editable = detail.actions?.edit !== false;
  const dirty =
    !!ending ||
    !!correcting ||
    retirementStart !== null ||
    JSON.stringify(draft) !== JSON.stringify(empty());
  const start = draft.effectiveFrom;
  const end =
    draft.effectiveTo ||
    (validDate(start)
      ? draft.departmentId
        ? academicYear(start).effectiveTo
        : nextYearDate(start)
      : '');
  const target = correcting || ending;
  const today = dateKey();
  const retiredFrom = detail.member.retiredEffectiveFrom;
  const retiredTo = detail.member.retiredEffectiveTo;
  const retirementScheduled = !!retiredTo && retiredTo > today;
  const editing = adding || !!target || retirementStart !== null;
  const changedMonths =
    correcting && validDate(correctFrom) && validDate(correctUntil)
      ? [
          [correcting.effectiveFrom, correctFrom],
          [correcting.effectiveTo || today, addDays(correctUntil, 1)]
        ]
          .filter(([before, after]) => before !== after && (before <= today || after <= today))
          .map(([before, after]) => {
            const [first, last] = [before, after].sort();
            const startMonth = first.slice(0, 7);
            const endMonth = (today < last ? today : addDays(last, -1)).slice(0, 7);
            return startMonth === endMonth ? startMonth : `${startMonth} 至 ${endMonth}`;
          })
      : [];
  const periodOrder = (item: MemberMembership) =>
    item.effectiveFrom === item.effectiveTo || (item.effectiveTo && item.effectiveTo <= today)
      ? 2
      : item.effectiveFrom > today
        ? 1
        : 0;
  const ordered = [...detail.member.memberships].sort(
    (left, right) => periodOrder(left) - periodOrder(right)
  );
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  const form = useUnsavedChanges({
    dirty,
    active,
    busy,
    save,
    discard: () => {
      setDraft(empty());
      setEnding(null);
      setCorrecting(null);
      setAdding(false);
      setRetirementStart(null);
      setError('');
    }
  });
  useEffect(() => {
    if (editing) form.current?.scrollIntoView({ block: 'start' });
  }, [editing, form]);
  async function save(event: { preventDefault(): void }) {
    event.preventDefault();
    if (lock.current) return;
    if (retirementStart !== null) {
      if (!validDate(retirementStart) || retirementStart < today) return false;
      return changeRetirement({ enabled: true, effectiveFrom: retirementStart });
    }
    const memberships = [
      ...(draft.departmentId
        ? [
            {
              assignmentType: 'primary',
              departmentId: draft.departmentId,
              positionCode: draft.positionCode,
              replacesMembershipId: draft.replacesMembershipId
            }
          ]
        : []),
      ...(draft.exchangeParticipation ? [{ assignmentType: 'exchange' }] : []),
      ...(draft.maintenanceParticipation ? [{ assignmentType: 'maintenance_affairs' }] : [])
    ];
    if (!target && !memberships.length) {
      track('flow.result', { control: 'staff.membermemberships.form.2', result: 'rejected' });
      setError('请选择正式部门或至少一种独立身份');
      return;
    }
    lock.current = true;
    setBusy(true);
    onBusy(true);
    setError('');
    try {
      await request(
        `/api/members/${encodeURIComponent(detail.member.memberId)}/memberships${target ? `/${encodeURIComponent(target.id)}` : ''}`,
        {
          method: target ? 'PATCH' : 'POST',
          body: target
            ? {
                revision: target.revision,
                effectiveTo: correcting ? addDays(correctUntil, 1) : endDate,
                requestId: crypto.randomUUID(),
                ...(correcting
                  ? { effectiveFrom: correctFrom, memberRevision: detail.member.revision }
                  : {})
              }
            : {
                memberships,
                effectiveFrom: draft.effectiveFrom,
                effectiveTo: end || null,
                revision: detail.member.revision,
                requestId: crypto.randomUUID()
              }
        }
      );
      setDraft(empty());
      setEnding(null);
      setCorrecting(null);
      setAdding(false);
      try {
        await onSaved();
      } catch {
        setError('任职已保存，列表更新失败，请重新打开人员详情。');
      }
      return true;
    } catch (failureValue) {
      const failure = failureFrom(failureValue);
      setError(failure.message);
    } finally {
      lock.current = false;
      setBusy(false);
      onBusy(false);
    }
  }
  async function changeRetirement(change: {
    enabled: boolean;
    effectiveFrom?: string;
    effectiveTo?: string;
  }) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    onBusy(true);
    setError('');
    try {
      await request(`/api/members/${encodeURIComponent(detail.member.memberId)}/retired-elder`, {
        method: 'PUT',
        body: { ...change, revision: detail.member.revision, requestId: crypto.randomUUID() }
      });
      setRetirementStart(null);
      setConfirmRevocation(false);
      try {
        await onSaved();
      } catch {
        setError('返聘安排已保存，列表更新失败，请重新打开人员详情。');
      }
      return true;
    } catch (failure) {
      setError(failureFrom(failure).message);
    } finally {
      lock.current = false;
      setBusy(false);
      onBusy(false);
    }
  }
  return (
    <div className="member-memberships">
      <div className="member-memberships-heading">
        <h3>任职与身份</h3>
        {editable && !editing && (
          <div className="member-membership-actions" role="group" aria-label="任职管理操作">
            {detail.actions?.editSpecialIdentities && !retirementScheduled && (
              <button
                data-track="staff.membereditor.retired-elder"
                type="button"
                disabled={busy}
                onClick={() => {
                  setError('');
                  setRetirementStart(today);
                }}
              >
                退休返聘
              </button>
            )}
            <button
              data-track="staff.membermemberships.add"
              type="button"
              className="react-primary"
              disabled={busy}
              onClick={() => setAdding(true)}
            >
              新增任职
            </button>
          </div>
        )}
      </div>
      {!editing && !confirmRevocation && <Notice>{error}</Notice>}
      {confirmRevocation && (
        <Modal title="撤销返聘" dismissible={!busy} onClose={() => setConfirmRevocation(false)}>
          <p>撤销后，原任职日期不会恢复。</p>
          <Notice>{error}</Notice>
          <div className="field-actions">
            <button
              type="button"
              data-track="staff.membereditor.retired-elder"
              disabled={busy}
              onClick={() => setConfirmRevocation(false)}
            >
              取消
            </button>
            <button
              type="button"
              data-track="staff.membereditor.retired-elder"
              className="field-primary"
              disabled={busy}
              onClick={() => void changeRetirement({ enabled: false })}
            >
              确认撤销
            </button>
          </div>
        </Modal>
      )}
      <section className="member-membership-list" aria-label="任职与独立身份记录">
        {retiredTo && (
          <article className="member-membership-row">
            <div className="membership-row-content">
              <div className="membership-row-heading">
                <strong>退休老登</strong>
                <span>
                  {retiredTo <= today
                    ? '已到期'
                    : retiredFrom && retiredFrom > today
                      ? '待生效'
                      : '当前'}
                </span>
              </div>
              <p>
                {retiredFrom} 至 {addDays(retiredTo, -1)}
              </p>
            </div>
            {detail.actions?.editSpecialIdentities && retirementScheduled && (
              <div className="membership-row-actions" role="group" aria-label="退休老登的操作">
                <button
                  data-track="staff.membereditor.retired-elder"
                  type="button"
                  disabled={busy || editing}
                  onClick={() =>
                    void changeRetirement({ enabled: true, effectiveTo: nextYearDate(retiredTo) })
                  }
                >
                  续期一年
                </button>
                <button
                  data-track="staff.membereditor.retired-elder"
                  type="button"
                  disabled={busy || editing}
                  onClick={() => {
                    setError('');
                    setConfirmRevocation(true);
                  }}
                >
                  撤销返聘
                </button>
              </div>
            )}
          </article>
        )}
        {ordered.length ? (
          ordered.map((item) => (
            <article className="member-membership-row" key={item.id}>
              <div className="membership-row-content">
                <div className="membership-row-heading">
                  <strong>{membershipLabel(item)}</strong>
                  <span>
                    {item.effectiveFrom === item.effectiveTo
                      ? '已取消'
                      : item.effectiveTo && item.effectiveTo <= today
                        ? '已结束'
                        : item.effectiveFrom > today
                          ? '待生效'
                          : '当前'}
                  </span>
                </div>
                {item.effectiveFrom !== item.effectiveTo && (
                  <p>
                    {item.effectiveFrom} 至{' '}
                    {item.effectiveTo ? addDays(item.effectiveTo, -1) : '长期有效'}
                  </p>
                )}
              </div>
              {editable &&
                (!item.isPrimary ||
                  detail.actions?.assignGlobalLeadership ||
                  !['deputy_director', 'director', 'vice_president', 'president'].includes(
                    item.positionCode
                  )) && (
                  <div
                    className="membership-row-actions"
                    role="group"
                    aria-label={`${membershipLabel(item)}的操作`}
                  >
                    {item.effectiveFrom !== item.effectiveTo && (
                      <button
                        data-track="staff.membermemberships.correct"
                        type="button"
                        disabled={busy || editing}
                        onClick={() => {
                          setCorrecting(item);
                          setCorrectFrom(item.effectiveFrom);
                          setCorrectUntil(item.effectiveTo ? addDays(item.effectiveTo, -1) : '');
                        }}
                      >
                        修正日期
                      </button>
                    )}
                    {item.isPrimary && (!item.effectiveTo || item.effectiveTo > dateKey()) && (
                      <button
                        data-track="staff.membermemberships.replace"
                        type="button"
                        disabled={busy || editing}
                        onClick={() => {
                          const today = dateKey();
                          setDraft({
                            ...empty(),
                            departmentId: item.departmentId,
                            positionCode: item.positionCode,
                            replacesMembershipId: item.id,
                            effectiveFrom:
                              today > item.effectiveFrom ? today : addDays(item.effectiveFrom, 1)
                          });
                          setAdding(true);
                        }}
                      >
                        接替任职
                      </button>
                    )}
                    {(!item.effectiveTo || item.effectiveTo > dateKey()) && (
                      <button
                        data-track="staff.membermemberships.button.1"
                        disabled={busy || editing}
                        onClick={() => {
                          if (
                            !item.id ||
                            typeof item.effectiveFrom !== 'string' ||
                            !('revision' in item) ||
                            typeof item.revision !== 'number' ||
                            !item.departmentId
                          )
                            return;
                          setEnding({
                            ...item,
                            id: item.id,
                            departmentId: item.departmentId,
                            effectiveFrom: item.effectiveFrom,
                            revision: item.revision
                          });
                          setEndDate(
                            dateKey() >= item.effectiveFrom ? dateKey() : item.effectiveFrom
                          );
                        }}
                      >
                        结束任职
                      </button>
                    )}
                  </div>
                )}
            </article>
          ))
        ) : !retiredTo ? (
          <p>暂无任职或独立身份</p>
        ) : null}
      </section>
      {editable && editing && (
        <form
          data-track="staff.membermemberships.form.2"
          ref={form}
          className="workspace-form member-membership-editor"
          onSubmit={save}
        >
          <fieldset className="workspace-form-fields" disabled={busy}>
            <legend>
              {retirementStart !== null
                ? '退休返聘'
                : target
                  ? `${correcting ? '修正' : '结束'} ${membershipLabel(target)}`
                  : '新增任职与身份'}
            </legend>
            {retirementStart !== null ? (
              <>
                <p className="field-muted">
                  生效当天自动结束所有任职和独立身份，并授予「退休老登」称号，有效期一年。
                </p>
                <label>
                  生效日期
                  <DatePicker
                    data-track="staff.membereditor.retired-elder"
                    required
                    min={today}
                    value={retirementStart}
                    onChange={(event) => setRetirementStart(event.target.value)}
                  />
                </label>
              </>
            ) : correcting ? (
              <div className="react-form-grid">
                <label>
                  生效日期
                  <DatePicker
                    data-track="staff.membermemberships.correct-start"
                    required
                    value={correctFrom}
                    onChange={(event) => setCorrectFrom(event.target.value)}
                  />
                </label>
                <label>
                  最后有效日
                  <DatePicker
                    data-track="staff.membermemberships.correct-end"
                    required
                    min={correctFrom}
                    value={correctUntil}
                    onChange={(event) => setCorrectUntil(event.target.value)}
                  />
                </label>
                {correcting.isPrimary && changedMonths.length > 0 && (
                  <p>请核对 {[...new Set(changedMonths)].join('、')} 的志愿时长及已发布班次。</p>
                )}
              </div>
            ) : ending ? (
              <label>
                停止生效日
                <DatePicker
                  data-track="staff.membermemberships.input.3"
                  required
                  min={ending.effectiveFrom}
                  value={endDate}
                  onChange={(event) => setEndDate(event.target.value)}
                />
              </label>
            ) : (
              <>
                <DepartmentAppointmentFields
                  value={draft}
                  onChange={(next) =>
                    setDraft({
                      ...next,
                      effectiveFrom:
                        !draft.departmentId &&
                        next.departmentId &&
                        draft.effectiveFrom === dateKey()
                          ? academicYear(dateKey()).effectiveFrom
                          : next.effectiveFrom,
                      replacesMembershipId: next.departmentId ? next.replacesMembershipId : ''
                    })
                  }
                  departments={departments}
                  allowGlobalLeadership={detail.actions?.assignGlobalLeadership === true}
                  emptyLabel="不添加部门"
                />
                <AdditionalMembershipFields
                  value={draft}
                  onChange={(value: typeof draft) => setDraft(value)}
                />
                {!!draft.departmentId && (
                  <>
                    <label>
                      接替任职
                      <Select
                        data-track="staff.membermemberships.select.5"
                        value={draft.replacesMembershipId}
                        onChange={(event) =>
                          setDraft({ ...draft, replacesMembershipId: event.target.value })
                        }
                      >
                        <option value="">新增</option>
                        {(detail.member.memberships || [])
                          .filter(
                            (item) =>
                              item.isPrimary && (!item.effectiveTo || item.effectiveTo > dateKey())
                          )
                          .map((item) => (
                            <option key={item.id} value={item.id}>
                              {membershipLabel(item)}
                            </option>
                          ))}
                      </Select>
                    </label>
                  </>
                )}
                <div className="react-form-grid">
                  {draft.departmentId && !draft.replacesMembershipId && (
                    <div className="field-actions">
                      <button
                        data-track="staff.membermemberships.current-year"
                        type="button"
                        onClick={() => setDraft({ ...draft, ...academicYear(today) })}
                      >
                        本学年
                      </button>
                      <button
                        data-track="staff.membermemberships.next-year"
                        type="button"
                        onClick={() => setDraft({ ...draft, ...academicYear(today, 1) })}
                      >
                        下一学年
                      </button>
                    </div>
                  )}
                  <label>
                    生效日期
                    <DatePicker
                      data-track="staff.membermemberships.input.6"
                      required
                      value={draft.effectiveFrom}
                      onChange={(event) => {
                        const effectiveFrom = event.target.value;
                        setDraft({ ...draft, effectiveFrom });
                      }}
                    />
                  </label>
                  <label>
                    最后有效日
                    <DatePicker
                      data-track="staff.membermemberships.input.7"
                      required
                      min={start || undefined}
                      value={validDate(end) ? addDays(end, -1) : ''}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          effectiveTo: validDate(event.target.value)
                            ? addDays(event.target.value, 1)
                            : ''
                        })
                      }
                    />
                  </label>
                </div>
                {draft.replacesMembershipId && validDate(start) && (
                  <p>原任职最后一天为 {addDays(start, -1)}。</p>
                )}
              </>
            )}
            <Notice>{error}</Notice>
            <div className="field-actions">
              <button
                data-track="staff.membermemberships.button.8"
                type="button"
                onClick={() => {
                  setEnding(null);
                  setCorrecting(null);
                  setAdding(false);
                  setRetirementStart(null);
                  setDraft(empty());
                  setError('');
                }}
              >
                取消
              </button>
              <button data-track="staff.membermemberships.button.9" className="react-primary">
                {busy
                  ? '正在保存…'
                  : retirementStart !== null
                    ? '确认返聘'
                    : ending
                      ? '确认结束任职'
                      : correcting
                        ? '保存日期'
                        : '保存任职'}
              </button>
            </div>
          </fieldset>
        </form>
      )}
    </div>
  );
}
