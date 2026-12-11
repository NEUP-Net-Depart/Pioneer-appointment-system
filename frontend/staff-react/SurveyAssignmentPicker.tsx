import type {
  SurveyTemplate,
  SurveyAppointment,
  SurveyPage,
  AssignmentPreview
} from './survey-types.ts';
import type { SurveyAction } from './survey-ui.tsx';
import { useState } from 'react';
import { statusLabels } from '../../shared/constants.ts';
import { request } from './request.ts';
import { Modal } from './field/ui.tsx';
import {
  SurveyPager,
  SurveyQueryState,
  SurveyTable,
  surveyUrl,
  useSurveyQuery
} from './survey-ui.tsx';

export function SurveyAssignmentPicker({
  survey,
  run,
  close,
  generated
}: {
  survey: SurveyTemplate;
  run: SurveyAction;
  close: () => void;
  generated: (summary: string) => void;
}) {
  const [offset, setOffset] = useState(0);
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [ids, setIds] = useState<Set<string>>(() => new Set());
  const [strategy, setStrategy] = useState('reuse');
  const [preview, setPreview] = useState<AssignmentPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const choices = useSurveyQuery<SurveyPage<SurveyAppointment>>(
    surveyUrl('/api/survey-appointments', { status, search, offset, survey: survey.code })
  );
  const body = () => ({
    appointmentIds: [...ids],
    survey: survey.code,
    strategy
  });
  async function check() {
    setBusy(true);
    setFeedback('');
    setPreview(null);
    try {
      setPreview(
        await request<AssignmentPreview>('/api/survey-assignments/preview', {
          method: 'POST',
          body: body()
        })
      );
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : '无法预览，请重试。');
    } finally {
      setBusy(false);
    }
  }
  async function create() {
    setBusy(true);
    setFeedback('');
    try {
      let summary = '';
      const saved = await run(async () => {
        const result = await request<{
          created: unknown[];
          skipped: number;
        }>('/api/survey-assignments', { method: 'POST', body: { ...body(), confirmed: true } });
        summary =
          '已生成 ' +
          result.created.length +
          ' 条，复用或跳过 ' +
          result.skipped +
          ' 个工单。问卷已开放填写。';
      });
      if (saved) generated(summary);
      else setFeedback('无法生成，可能是问卷或工单状态已变更。请返回并重新预览。');
    } finally {
      setBusy(false);
    }
  }
  const visible = choices.data?.items ?? [];
  const error = feedback && (
    <p role="alert" className="react-error">
      {feedback}
    </p>
  );
  return (
    <Modal
      title={'批量生成 · ' + survey.name}
      className={preview ? 'survey-picker-dialog' : 'survey-picker-dialog is-selecting'}
      onClose={close}
      dismissible={!busy}
    >
      {preview ? (
        <>
          {error}
          <p>
            将处理 {preview.count} 个工单。当前问卷已有{' '}
            {new Set(preview.duplicates.map((row) => row.appointment_id)).size} 个工单的调查记录。
          </p>
          <ul>
            {preview.sample.map((item) => (
              <li key={item.id}>
                {item.campus} · {item.id}
              </li>
            ))}
          </ul>
          <p>已生成的记录不会重复创建。可在此问卷的调查记录中查看复用的链接。</p>
          <p className="field-notice">确认后问卷将开放填写。调查链接仍需自行导出发送。</p>
          {strategy === 'replace' && <p>需要另建链接时会作废对应的旧链接，原回答仍保留。</p>}
          {strategy === 'new' && <p>同一工单可能同时保留历史链接，会分别计入回收统计。</p>}
          <div className="field-actions">
            <button
              data-track="staff.surveys.picker.back"
              type="button"
              disabled={busy}
              onClick={() => {
                setPreview(null);
                setFeedback('');
              }}
            >
              返回选择
            </button>
            <button
              data-track="staff.surveys.picker.confirm"
              type="button"
              className="field-primary"
              disabled={busy}
              onClick={() => void create()}
            >
              确认生成
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="survey-stack">
            {error}
            <div className="survey-field-grid">
              <label>
                工单状态{' '}
                <select
                  data-track="staff.surveys.picker.status"
                  value={status}
                  onChange={(event) => {
                    setStatus(event.target.value);
                    setOffset(0);
                  }}
                >
                  <option value="">全部（已完成优先）</option>
                  {Object.entries(statusLabels).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                工单号或工单 ID{' '}
                <input
                  data-track="staff.surveys.picker.search"
                  value={search}
                  maxLength={128}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setOffset(0);
                  }}
                />
              </label>
            </div>
          </div>
          <div className="survey-picker-results">
            <SurveyQueryState
              pending={choices.isPending}
              error={choices.error}
              empty={!visible.length}
            />
            {!!visible.length && (
              <SurveyTable columns={['选择', '工单编号', '校区', '日期', '状态']}>
                {visible.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <input
                        data-track="staff.surveys.picker.row"
                        type="checkbox"
                        aria-label={'选择工单 ' + (item.repair_number ?? item.id)}
                        checked={ids.has(item.id)}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setIds((current) => {
                            const next = new Set(current);
                            if (checked) next.add(item.id);
                            else next.delete(item.id);
                            return next;
                          });
                        }}
                      />
                    </td>
                    <td>{item.repair_number ?? item.id}</td>
                    <td>{item.campus}</td>
                    <td>{item.date}</td>
                    <td>
                      <span className="field-status">{statusLabels[item.status]}</span>
                    </td>
                  </tr>
                ))}
              </SurveyTable>
            )}
          </div>
          <div className="survey-picker-controls">
            <SurveyPager offset={offset} next={choices.data?.next} onChange={setOffset} />
            <div className="survey-picker-actions">
              <label className="survey-field">
                重复下发策略{' '}
                <select
                  data-track="staff.surveys.picker.strategy"
                  value={strategy}
                  onChange={(event) => setStrategy(event.target.value)}
                >
                  <option value="reuse">复用已有有效链接</option>
                  <option value="replace">作废已有有效链接后新建</option>
                  <option value="new">保留旧链接并另建</option>
                </select>
              </label>
              <div className="field-actions">
                <span className="field-muted" role="status">
                  已选 {ids.size} 个工单
                </span>
                <button
                  data-track="staff.surveys.picker.select-page"
                  type="button"
                  disabled={!visible.length || visible.every((row) => ids.has(row.id))}
                  onClick={() =>
                    setIds((current) => new Set([...current, ...visible.map((row) => row.id)]))
                  }
                >
                  选择本页
                </button>
                <button
                  data-track="staff.surveys.picker.clear"
                  type="button"
                  disabled={!ids.size}
                  onClick={() => setIds(new Set())}
                >
                  清空选择
                </button>
                <button
                  data-track="staff.surveys.picker.preview"
                  type="button"
                  className="field-primary"
                  disabled={busy || !ids.size}
                  onClick={() => void check()}
                >
                  预览影响
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}
