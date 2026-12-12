import type { SurveyCollectionSettings, SurveyStats, SurveyTemplate } from './survey-types.ts';
import type { AskSurvey, SurveyAction } from './survey-ui.tsx';
import { useState } from 'react';
import { surveyNextCollectionStatus, surveyPermanentExpiry } from '../../shared/surveys.ts';
import { request } from './request.ts';
import {
  expiryFieldValue,
  expiryInput,
  exportSurvey,
  surveyDate,
  SurveyExpiryFields,
  surveyExpiryLabel,
  SurveyQueryState,
  surveyUrl,
  useSurveyQuery
} from './survey-ui.tsx';

function SurveyDistributionForm({
  code,
  settings,
  manages,
  canEditCampuses,
  run,
  close
}: {
  code: string;
  settings: SurveyCollectionSettings;
  manages: string[];
  canEditCampuses: boolean;
  run: SurveyAction;
  close: () => void;
}) {
  const [campuses, setCampuses] = useState(settings.campuses);
  const [expires, setExpires] = useState(expiryFieldValue(settings.expires_at));
  const [permanent, setPermanent] = useState(
    !settings.expires_at || settings.expires_at === surveyPermanentExpiry
  );
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="survey-stack survey-fields"
      data-track="staff.surveys.collection.configuration"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        try {
          if (
            await run(
              () =>
                request('/api/surveys/' + code + '/settings', {
                  method: 'PATCH',
                  body: {
                    campuses,
                    permanent,
                    expiresAt: permanent ? undefined : expiryInput(expires),
                    revision: settings.revision
                  }
                }),
              '问卷发放设置已保存'
            )
          )
            close();
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset className="survey-fieldset" disabled={!canEditCampuses}>
        <legend>工单范围</legend>
        {manages.map((campus) => (
          <label key={campus} className="workspace-check">
            <input
              data-track="staff.surveys.collection.campus"
              type="checkbox"
              checked={campuses.includes(campus)}
              onChange={(event) =>
                setCampuses(
                  event.target.checked
                    ? [...campuses, campus]
                    : campuses.filter((value) => value !== campus)
                )
              }
            />{' '}
            {campus}
          </label>
        ))}
      </fieldset>
      <SurveyExpiryFields
        permanent={permanent}
        setPermanent={setPermanent}
        value={expires}
        setValue={setExpires}
      />
      {settings.configured && <p className="field-muted">修改有效期会同步到此问卷已生成的链接。</p>}
      <div className="field-actions">
        <button
          data-track="staff.surveys.collection.save"
          type="submit"
          className="field-primary"
          disabled={busy || !campuses.length || (!permanent && !expiryInput(expires))}
        >
          保存发放设置
        </button>
        {settings.configured && (
          <button
            data-track="staff.surveys.collection.cancel"
            type="button"
            disabled={busy}
            onClick={close}
          >
            取消
          </button>
        )}
      </div>
    </form>
  );
}

const actions = {
  active: ['开放填写', '仍然有效的原链接可以继续填写，无需重新发送。'],
  paused: ['暂停填写', '暂停期间无法填写。原链接和已提交的回答会保留，问卷可在有效期内重新开放。']
} as const;

export function SurveyCollection({
  survey,
  settings,
  manages,
  canExport,
  run,
  ask,
  onGenerate,
  navigate
}: {
  survey: SurveyTemplate;
  settings: SurveyCollectionSettings | null;
  manages: string[];
  canExport: boolean;
  run: SurveyAction;
  ask: AskSurvey;
  onGenerate: () => void;
  navigate: (tab: 'records' | 'responses', survey: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const query = { survey: survey.code };
  const stats = useSurveyQuery<SurveyStats>(surveyUrl('/api/survey-responses', query));
  const mutable = settings && ['draft', 'active', 'paused'].includes(settings.status);
  const available = survey.status === 'active';
  const canConfigure = available && settings?.canManage && mutable;
  const nextStatus = settings ? surveyNextCollectionStatus[settings.status] : null;
  const canEditCampuses =
    !!settings && settings.status === 'draft' && (!settings.configured || stats.data?.issued === 0);
  const showForm = settings && canConfigure && (!settings.configured || editing);
  return (
    <section className="field-card survey-stack" aria-label="发放与回收">
      <h3>发放与回收</h3>
      {!settings && <p>当前校区权限无法查看此问卷的发放设置。</p>}
      {settings && !settings.configured && survey.status === 'draft' && (
        <p>请先保存问卷内容，再设置发放范围和有效期。</p>
      )}
      {settings?.configured && (
        <>
          <p>
            工单范围：{settings.campuses.join('、')}；有效期：
            {surveyExpiryLabel(settings.expires_at)}
          </p>
          {settings.opened_at && <p>首次开放：{surveyDate(settings.opened_at)}（北京时间）</p>}
          {settings.closed_at && <p>历史停止时间：{surveyDate(settings.closed_at)}（北京时间）</p>}
        </>
      )}
      {showForm && (
        <SurveyDistributionForm
          key={settings.revision}
          code={survey.code}
          settings={settings}
          manages={manages}
          run={run}
          canEditCampuses={canEditCampuses}
          close={() => setEditing(false)}
        />
      )}
      <SurveyQueryState pending={stats.isPending} error={stats.error} />
      {stats.data && (
        <p>
          当前授权范围内：已生成 {stats.data.issued} · 已访问 {stats.data.opened} · 已提交{' '}
          {stats.data.submitted}
        </p>
      )}
      <div className="field-actions">
        {settings?.configured && canConfigure && !editing && (
          <button
            data-track="staff.surveys.collection.edit"
            type="button"
            onClick={() => setEditing(true)}
          >
            {canEditCampuses ? '编辑发放设置' : '修改有效期'}
          </button>
        )}
        {settings?.configured &&
          available &&
          mutable &&
          (settings.status === 'active' || settings.canManage) &&
          !editing &&
          settings.campuses.some((campus) => manages.includes(campus)) && (
            <button data-track="staff.surveys.collection.issue" type="button" onClick={onGenerate}>
              选择工单并生成
            </button>
          )}
        {settings?.configured && available && settings.canManage && !editing && nextStatus && (
          <button
            data-track="staff.surveys.collection.transition"
            type="button"
            onClick={() =>
              ask(
                actions[nextStatus][0],
                actions[nextStatus][1],
                () =>
                  request('/api/surveys/' + survey.code + '/status', {
                    method: 'PATCH',
                    body: { status: nextStatus, revision: settings.revision, confirmed: true }
                  }),
                '问卷状态已更新'
              )
            }
          >
            {actions[nextStatus][0]}
          </button>
        )}
        <button
          data-track="staff.surveys.collection.records"
          type="button"
          onClick={() => navigate('records', survey.code)}
        >
          查看调查记录
        </button>
        <button
          data-track="staff.surveys.collection.stats"
          type="button"
          onClick={() => navigate('responses', survey.code)}
        >
          查看回收统计
        </button>
        {settings?.canManage && mutable && !editing && !!stats.data?.issued && (
          <button
            data-track="staff.surveys.collection.revoke"
            type="button"
            onClick={() =>
              ask(
                '批量失效未提交记录',
                '此操作会作废此问卷所有未提交链接，不影响已提交记录。',
                () =>
                  request('/api/survey-assignments/revoke', {
                    method: 'POST',
                    body: { ...query, confirmed: true }
                  }),
                '未提交链接已失效'
              )
            }
          >
            批量失效未提交
          </button>
        )}
        {canExport &&
          !!stats.data?.issued &&
          settings?.status !== 'closed' &&
          settings?.status !== 'archived' && (
            <button
              data-track="staff.surveys.collection.export"
              type="button"
              onClick={() =>
                ask(
                  '导出外发清单',
                  'CSV 含姓名、预约编号、已填写的联系方式和调查链接。请限制文件访问并自行发送。',
                  () => exportSurvey('mailing', query),
                  '已导出 CSV',
                  false
                )
              }
            >
              导出外发清单
            </button>
          )}
      </div>
    </section>
  );
}
