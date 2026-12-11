import type {
  SurveyComment,
  SurveyFilters,
  SurveyPage,
  SurveyStats,
  SurveyTemplate
} from './survey-types.ts';
import type { AskSurvey } from './survey-ui.tsx';
import { useState } from 'react';
import { emptySurveyFilters } from './survey-types.ts';
import {
  exportSurvey,
  SurveyFilterFields,
  SurveyPager,
  SurveyQueryState,
  SurveyTable,
  surveyDate,
  surveyRecordLabel,
  surveyUrl,
  useSurveyQuery
} from './survey-ui.tsx';

export function SurveyResponses({
  survey,
  templates,
  analytics,
  answers,
  canExport,
  ask
}: {
  survey: string;
  templates: SurveyTemplate[];
  analytics: boolean;
  answers: boolean;
  canExport: boolean;
  ask: AskSurvey;
}) {
  const initial = { ...emptySurveyFilters, survey };
  const [values, setValues] = useState(initial);
  const [filters, setFilters] = useState<SurveyFilters>(initial);
  const [text, setText] = useState(false);
  const [offset, setOffset] = useState(0);
  const summary = useSurveyQuery<SurveyStats>(surveyUrl('/api/survey-responses', filters));
  const scores = useSurveyQuery<SurveyStats>(
    surveyUrl('/api/survey-responses', { ...filters, analytics: '1' }),
    analytics
  );
  const comments = useSurveyQuery<SurveyPage<SurveyComment>>(
    surveyUrl('/api/survey-responses/comments', { ...filters, offset }),
    answers && text
  );
  const scoreGroups = new Map<string, { label: string; counts: number[] }>();
  for (const rating of scores.data?.ratings ?? []) {
    const key = JSON.stringify([rating.survey_code, rating.question_id, rating.title]);
    let group = scoreGroups.get(key);
    if (!group) {
      group = {
        label: rating.survey_code + ' · ' + rating.title,
        counts: [0, 0, 0, 0, 0]
      };
      scoreGroups.set(key, group);
    }
    group.counts[rating.score - 1] = rating.count;
  }
  return (
    <section className="survey-stack" aria-label="回收统计">
      <form
        className="field-card survey-stack"
        data-track="staff.surveys.responses.search"
        onSubmit={(event) => {
          event.preventDefault();
          setFilters(values);
          setOffset(0);
          setText(false);
          if (JSON.stringify(filters) === JSON.stringify(values)) {
            void summary.refetch();
            if (analytics) void scores.refetch();
          }
        }}
      >
        <SurveyFilterFields value={values} change={setValues} templates={templates} />
        <div className="field-actions">
          <button
            data-track="staff.surveys.responses.apply"
            className="field-primary"
            type="submit"
          >
            查询统计
          </button>
        </div>
      </form>
      <SurveyQueryState pending={summary.isPending} error={summary.error} />
      {summary.data && (
        <dl className="survey-metrics">
          <div className="field-card">
            <dt className="field-muted">发放数（已生成）</dt>
            <dd>{summary.data.issued}</dd>
          </div>
          <div className="field-card">
            <dt className="field-muted">访问数（独立记录）</dt>
            <dd>{summary.data.opened}</dd>
          </div>
          <div className="field-card">
            <dt className="field-muted">提交数（独立记录）</dt>
            <dd>{summary.data.submitted}</dd>
          </div>
          <div className="field-card">
            <dt className="field-muted">回收率</dt>
            <dd>
              {summary.data.issued
                ? ((100 * summary.data.submitted) / summary.data.issued).toFixed(1) + '%'
                : '—'}
            </dd>
          </div>
        </dl>
      )}
      <p className="field-muted">
        发放数表示生成的调查记录，并不表示已通过外部渠道发送。已失效记录及其既有回答保留在历史汇总中。评分按提交时的题目统计，重复提交只计当前答案。
      </p>
      {analytics && (
        <section className="field-card survey-stack">
          <h3>评分分布</h3>
          <p className="field-muted">仅包含评分统计权限覆盖的校区。</p>
          <SurveyQueryState
            pending={scores.isPending}
            error={scores.error}
            empty={!scoreGroups.size}
          />
          {!!scoreGroups.size && (
            <SurveyTable columns={['问卷与题目', '1 分', '2 分', '3 分', '4 分', '5 分']}>
              {[...scoreGroups].map(([key, group]) => (
                <tr key={key}>
                  <th scope="row">{group.label}</th>
                  {group.counts.map((count, i) => (
                    <td key={i}>{count}</td>
                  ))}
                </tr>
              ))}
            </SurveyTable>
          )}
        </section>
      )}
      {answers && (
        <section className="field-card survey-stack">
          <div className="survey-section-heading">
            <h3>文本意见</h3>
            <div className="field-actions">
              <button
                data-track="staff.surveys.responses.text"
                type="button"
                aria-pressed={text}
                onClick={() => {
                  setText(!text);
                  setOffset(0);
                }}
              >
                {text ? '收起文本意见' : '查看文本意见'}
              </button>
              {canExport && (
                <button
                  data-track="staff.surveys.responses.export"
                  type="button"
                  onClick={() =>
                    ask(
                      '导出当前回答',
                      'CSV 含调查记录号、题目和自由文本，不含姓名、联系字段或链接。请按权限保管。',
                      () => exportSurvey('responses', filters),
                      '已导出回答 CSV',
                      false
                    )
                  }
                >
                  导出回答 CSV
                </button>
              )}
            </div>
          </div>
          {text && (
            <div data-survey-private className="ph-no-capture survey-stack">
              <SurveyQueryState
                pending={comments.isPending}
                error={comments.error}
                empty={!comments.data?.items.length}
              />
              {!!comments.data?.items.length && (
                <SurveyTable
                  columns={['调查记录号', '问卷编号', '题目', '当前意见', '提交（北京时间）']}
                >
                  {comments.data.items.map((row) => (
                    <tr key={row.id + ':' + row.question_id}>
                      <th scope="row" title={row.id}>
                        {surveyRecordLabel(row.id)}
                      </th>
                      <td>{row.survey_code}</td>
                      <td>{row.title}</td>
                      <td className="survey-comment">{row.answer}</td>
                      <td>{surveyDate(row.submitted_at)}</td>
                    </tr>
                  ))}
                </SurveyTable>
              )}
              <SurveyPager offset={offset} next={comments.data?.next} onChange={setOffset} />
            </div>
          )}
        </section>
      )}
    </section>
  );
}
