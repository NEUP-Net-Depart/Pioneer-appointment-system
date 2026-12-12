import type {
  SurveyAssignment,
  SurveyDetail,
  SurveyFilters,
  SurveyPage,
  SurveyTemplate
} from './survey-types.ts';
import type { AskSurvey, SurveyAction } from './survey-ui.tsx';
import { useState } from 'react';
import { Modal } from './field/ui.tsx';
import { request } from './request.ts';
import { SurveyRecordAction } from './SurveyRecordAction.tsx';
import { assignmentStatusLabels, emptySurveyFilters } from './survey-types.ts';
import {
  exportSurvey,
  SurveyFilterFields,
  SurveyPager,
  SurveyQueryState,
  SurveyTable,
  surveyDate,
  surveyExpiryLabel,
  surveyRecordLabel,
  surveyUrl,
  useSurveyQuery
} from './survey-ui.tsx';

export function SurveyAnswerDetail({ row, close }: { row: SurveyAssignment; close: () => void }) {
  const detail = useSurveyQuery<SurveyDetail>('/api/survey-responses/' + row.id);
  return (
    <Modal title={'回答 · ' + surveyRecordLabel(row.id)} onClose={close}>
      <div data-survey-private className="ph-no-capture">
        <SurveyQueryState pending={detail.isPending} error={detail.error} />
        {detail.data && (
          <>
            <h3>{detail.data.definition.title}</h3>
            <p>
              首次提交：{surveyDate(detail.data.first_submitted_at)} · 最后提交：
              {surveyDate(detail.data.last_submitted_at)} · 有效提交 {detail.data.submission_count}{' '}
              次
            </p>
            <dl className="survey-answer-list">
              {detail.data.definition.questions.map((question) => {
                const value = detail.data?.answers[question.id];
                const optionLabel = (id: string) =>
                  question.options.find((option) => option.id === id)?.label ?? id;
                return (
                  <div key={question.id}>
                    <dt>{question.title}</dt>
                    <dd>
                      {value === undefined
                        ? '未作答'
                        : Array.isArray(value)
                          ? value.map(optionLabel).join('、')
                          : question.type === 'single'
                            ? optionLabel(String(value))
                            : value}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </>
        )}
      </div>
    </Modal>
  );
}

export function SurveyAssignments({
  survey,
  templates,
  manages,
  canExport,
  responseCampuses,
  run,
  ask
}: {
  survey: string;
  templates: SurveyTemplate[];
  manages: string[];
  canExport: boolean;
  responseCampuses: readonly string[];
  run: SurveyAction;
  ask: AskSurvey;
}) {
  const initial = { ...emptySurveyFilters, survey };
  const [values, setValues] = useState(initial);
  const [filters, setFilters] = useState<SurveyFilters>(initial);
  const [offset, setOffset] = useState(0);
  const [checked, setChecked] = useState<string[]>([]);
  const [view, setView] = useState<SurveyAssignment | null>(null);
  const [answer, setAnswer] = useState<SurveyAssignment | null>(null);
  const [revoke, setRevoke] = useState<SurveyAssignment | null>(null);
  const [reason, setReason] = useState('');
  const [modalError, setModalError] = useState('');
  const [modalBusy, setModalBusy] = useState(false);
  const result = useSurveyQuery<SurveyPage<SurveyAssignment>>(
    surveyUrl('/api/survey-assignments', { ...filters, offset })
  );
  const rows = result.data?.items ?? [];
  const canManage = (row: SurveyAssignment) =>
    manages.includes(row.campus) && row.collection_status !== 'archived';
  const status = (row: SurveyAssignment) => assignmentStatusLabels[row.status];
  function apply(next: SurveyFilters) {
    setChecked([]);
    setFilters(next);
    setOffset(0);
    if (!offset && JSON.stringify(filters) === JSON.stringify(next)) void result.refetch();
  }
  async function revokeLink(row: SurveyAssignment) {
    setModalBusy(true);
    setModalError('');
    try {
      const success = await run(
        () =>
          request('/api/survey-assignments/' + row.id + '/revoke', {
            method: 'POST',
            body: {
              confirmed: true,
              reason,
              revision: row.revision
            }
          }),
        '链接已失效'
      );
      if (success) setRevoke(null);
      else setModalError('无法将链接设为失效，请刷新记录后重试。');
    } finally {
      setModalBusy(false);
    }
  }
  return (
    <section className="survey-stack" aria-label="调查记录">
      <form
        className="field-card survey-stack"
        data-track="staff.surveys.records.search"
        onSubmit={(event) => {
          event.preventDefault();
          apply(values);
        }}
      >
        <SurveyFilterFields value={values} change={setValues} templates={templates} assignment />
        <div className="field-actions">
          <button data-track="staff.surveys.records.apply" className="field-primary" type="submit">
            查询记录
          </button>
          <button
            data-track="staff.surveys.records.reset"
            type="button"
            onClick={() => {
              setValues(emptySurveyFilters);
              apply(emptySurveyFilters);
            }}
          >
            清空筛选
          </button>
          {canExport && (
            <button
              data-track="staff.surveys.records.export"
              type="button"
              onClick={() =>
                ask(
                  '导出外发清单',
                  'CSV 含姓名、预约编号、已填写的联系方式和调查链接。请限制文件访问并自行发送。',
                  () => exportSurvey('mailing', filters, checked.length ? checked : undefined),
                  '已导出 CSV',
                  false
                )
              }
            >
              导出外发清单
            </button>
          )}
        </div>
      </form>
      <div className="field-actions survey-selection" hidden={!checked.length}>
        {!!checked.length && !!manages.length && (
          <button
            data-track="staff.surveys.records.revoke-selected"
            type="button"
            onClick={() =>
              ask(
                '批量失效链接',
                '只会影响所选记录中未提交的链接。',
                async () => {
                  const selected = rows
                    .filter((row) => checked.includes(row.id) && canManage(row))
                    .map((row) => row.id);
                  if (!selected.length) throw new Error('选择范围内没有可操作的记录');
                  await request('/api/survey-assignments/revoke', {
                    method: 'POST',
                    body: { ids: selected, confirmed: true }
                  });
                  setChecked([]);
                },
                '已处理所选未提交链接'
              )
            }
          >
            批量失效所选（未提交）
          </button>
        )}
        {!!checked.length && <span className="field-muted">已选 {checked.length} 条</span>}
      </div>
      <SurveyQueryState pending={result.isPending} error={result.error} empty={!rows.length} />
      {!!rows.length && (
        <SurveyTable columns={['选择', '调查 / 工单', '问卷', '状态', '截止（北京时间）', '操作']}>
          {rows.map((row) => {
            const canView = !!row.submitted_at && responseCampuses.includes(row.campus);
            return (
              <tr key={row.id}>
                <td>
                  {canManage(row) && (
                    <input
                      data-track="staff.surveys.records.row"
                      type="checkbox"
                      aria-label={'选择调查 ' + surveyRecordLabel(row.id)}
                      checked={checked.includes(row.id)}
                      onChange={(event) =>
                        setChecked((current) =>
                          event.target.checked
                            ? [...current, row.id]
                            : current.filter((id) => id !== row.id)
                        )
                      }
                    />
                  )}
                </td>
                <th scope="row">
                  <span title={row.id}>{surveyRecordLabel(row.id)}</span>
                  <span className="survey-record-context field-muted">
                    {row.repair_number ?? row.appointment_id} · {row.campus}
                  </span>
                </th>
                <td>{row.survey_name}</td>
                <td>
                  <span className="field-status">{status(row)}</span>
                </td>
                <td>{surveyExpiryLabel(row.expires_at)}</td>
                <td>
                  <div className="survey-row-actions">
                    <SurveyRecordAction
                      data-track="staff.surveys.records.detail"
                      icon="detail"
                      label="访问详情"
                      onClick={() => setView(row)}
                    />
                    <SurveyRecordAction
                      data-track="staff.surveys.records.answer"
                      icon={canView ? 'answer' : 'answer-unavailable'}
                      label="查看回答"
                      onClick={canView ? () => setAnswer(row) : undefined}
                    />
                    {canManage(row) && !row.revoked_at && (
                      <SurveyRecordAction
                        data-track="staff.surveys.records.revoke"
                        icon="revoke"
                        label="失效"
                        onClick={() => {
                          setReason('');
                          setModalError('');
                          setRevoke(row);
                        }}
                      />
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </SurveyTable>
      )}
      <SurveyPager
        offset={offset}
        next={result.data?.next}
        onChange={(value) => {
          setOffset(value);
          setChecked([]);
        }}
      />
      {view && (
        <Modal title={'访问详情 · ' + surveyRecordLabel(view.id)} onClose={() => setView(null)}>
          <dl className="survey-answer-list">
            {Object.entries({
              状态: status(view),
              生成: surveyDate(view.created_at),
              首次访问: surveyDate(view.first_opened_at),
              最近访问: surveyDate(view.last_opened_at),
              成功访问次数: view.opened_count,
              最近提交: surveyDate(view.submitted_at),
              截止: surveyExpiryLabel(view.expires_at),
              失效时间: surveyDate(view.revoked_at),
              失效原因:
                (
                  {
                    manual: '手动失效',
                    replaced: '重复下发时替换',
                    campaign_closed: '问卷停止填写'
                  } as Record<string, string>
                )[view.revoke_reason ?? ''] ||
                view.revoke_reason ||
                '—'
            }).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </Modal>
      )}
      {answer && <SurveyAnswerDetail row={answer} close={() => setAnswer(null)} />}
      {revoke && (
        <Modal
          title="失效调查链接"
          dismissible={!modalBusy}
          onClose={() => setRevoke(null)}
          compact
        >
          <p>失效后原链接无法访问，已经提交的回答仍会保留。</p>
          <label className="survey-field">
            原因（可选）{' '}
            <input
              data-track="staff.surveys.records.revoke-reason"
              maxLength={200}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          {modalError && (
            <p className="react-error" role="alert">
              {modalError}
            </p>
          )}
          <button
            data-track="staff.surveys.records.confirm-revoke"
            className="survey-danger"
            type="button"
            disabled={modalBusy}
            onClick={() => void revokeLink(revoke)}
          >
            确认失效
          </button>
        </Modal>
      )}
    </section>
  );
}
