import type { SurveyTemplate } from './survey-types.ts';
import type { AskSurvey, SurveyAction } from './survey-ui.tsx';
import { useRef, useState } from 'react';
import { Modal } from './field/ui.tsx';
import { request } from './request.ts';
import { surveyStatusLabel } from './survey-types.ts';
import { SurveyTable, surveyExpiryLabel } from './survey-ui.tsx';
import { SurveyTemplateEditor } from './SurveyTemplateEditor.tsx';
import { SurveyCollection } from './SurveyCollection.tsx';
import { SurveyAssignmentPicker } from './SurveyAssignmentPicker.tsx';

export function SurveySettings({
  templates,
  manages,
  canExport,
  writable,
  run,
  ask,
  navigate,
  notify
}: {
  templates: SurveyTemplate[];
  manages: string[];
  canExport: boolean;
  writable: boolean;
  run: SurveyAction;
  ask: AskSurvey;
  navigate: (tab: 'records' | 'responses', survey: string) => void;
  notify: (message: string) => void;
}) {
  const [selected, setSelected] = useState('');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [createFailed, setCreateFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [picker, setPicker] = useState(false);
  const [previewLink, setPreviewLink] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const previewInput = useRef<HTMLInputElement>(null);
  const item = templates.find((row) => row.id === selected);

  if (item && editing)
    return (
      <section className="field-card survey-stack" aria-label="编辑问卷">
        <header className="survey-stack">
          <h2>编辑问卷</h2>
          <p className="field-muted">保存后立即生效，已有调查链接无需重新发送。</p>
        </header>
        <SurveyTemplateEditor
          key={item.id}
          template={item}
          close={() => setEditing(false)}
          run={run}
        />
      </section>
    );

  return (
    <>
      <div className="survey-section-heading">
        {item ? (
          <button
            data-track="staff.surveys.settings.back"
            type="button"
            onClick={() => setSelected('')}
          >
            返回问卷列表
          </button>
        ) : (
          writable && (
            <button
              data-track="staff.surveys.template.new"
              type="button"
              className="field-primary"
              onClick={() => {
                setName('');
                setCreateFailed(false);
                setCreating(true);
              }}
            >
              新建问卷
            </button>
          )
        )}
      </div>

      {item ? (
        <>
          <section aria-label="问卷内容" className="field-card survey-stack">
            <h3>
              {item.name} · {item.code}
            </h3>
            <p>
              <span className="field-status">{surveyStatusLabel(item)}</span> ·{' '}
              {item.definition.questions.length} 道题
            </p>
            {!writable && <p className="field-muted">编辑或删除问卷需要所有校区的调查管理权限。</p>}
            {writable && item.pendingDefinition && (
              <p className="field-muted">有旧流程留下的草稿，编辑后保存即可生效。</p>
            )}
            {!!item.definition.questions.length && (
              <details className="field-details" data-track="staff.surveys.template.preview">
                <summary data-track="staff.surveys.template.preview-open">查看问卷内容</summary>
                <h4>{item.definition.title}</h4>
                <p>{item.definition.description}</p>
                <ol>
                  {item.definition.questions.map((q) => (
                    <li key={q.id}>
                      {q.title}
                      {q.required ? '（必填）' : ''}
                      {q.options.length
                        ? '：' + q.options.map((option) => option.label).join(' / ')
                        : ''}
                    </li>
                  ))}
                </ol>
              </details>
            )}
            <div className="field-actions">
              {item.status !== 'draft' && !!item.definition.questions.length && (
                <button
                  data-track="staff.surveys.template.preview-link"
                  type="button"
                  onClick={() =>
                    void run(
                      async () => {
                        const { path } = await request<{ path: string }>(
                          '/api/surveys/' + item.code + '/preview-link'
                        );
                        setCopyStatus('');
                        setPreviewLink(new URL(path, location.origin).href);
                      },
                      undefined,
                      false
                    )
                  }
                >
                  生成预览链接
                </button>
              )}
              {writable && item.status !== 'archived' && item.collection?.status !== 'archived' && (
                <button
                  data-track="staff.surveys.template.edit"
                  type="button"
                  onClick={() => setEditing(true)}
                >
                  编辑问卷
                </button>
              )}
              {writable && (
                <button
                  className="survey-danger"
                  data-track="staff.surveys.template.delete"
                  type="button"
                  onClick={() =>
                    ask(
                      '删除问卷',
                      '将永久删除「' +
                        item.name +
                        '」及其所有调查记录和回答。已发出的链接会失效，原工单不受影响。此操作无法撤销。',
                      async () => {
                        await request('/api/surveys/' + item.code, {
                          method: 'DELETE',
                          body: { id: item.id, revision: item.revision, confirmed: true }
                        });
                        setSelected('');
                      },
                      '问卷已删除'
                    )
                  }
                >
                  删除问卷
                </button>
              )}
            </div>
          </section>
          <SurveyCollection
            key={item.id}
            settings={item.collection}
            survey={item}
            manages={manages}
            canExport={canExport}
            run={run}
            ask={ask}
            onGenerate={() => setPicker(true)}
            navigate={navigate}
          />
          {picker && (
            <SurveyAssignmentPicker
              survey={item}
              run={run}
              close={() => setPicker(false)}
              generated={(message) => {
                notify(message);
                setPicker(false);
              }}
            />
          )}
        </>
      ) : templates.length ? (
        <SurveyTable columns={['问卷', '状态', '有效期（北京时间）']}>
          {templates.map((row) => (
            <tr key={row.id}>
              <th scope="row">
                <button
                  data-track="staff.surveys.settings.select"
                  type="button"
                  onClick={() => setSelected(row.id)}
                >
                  {row.name} · {row.code}
                </button>
              </th>
              <td>
                <span className="field-status">{surveyStatusLabel(row)}</span>
              </td>
              <td>{surveyExpiryLabel(row.collection?.expires_at ?? null)}</td>
            </tr>
          ))}
        </SurveyTable>
      ) : (
        <p className="field-card field-empty">尚未创建问卷。</p>
      )}

      {previewLink && (
        <Modal title="问卷预览链接" onClose={() => setPreviewLink('')}>
          <div data-survey-private className="ph-no-capture survey-stack survey-fields">
            <p>
              预览与正式填写页面相同，但试填不保存回答、不计访问次数。请勿将此链接用于正式回收。
            </p>
            <label>
              预览链接
              <input
                data-track="staff.surveys.template.preview-link-value"
                ref={previewInput}
                readOnly
                value={previewLink}
              />
            </label>
            <div className="field-actions">
              <a
                data-track="staff.surveys.template.preview-link-open"
                href={previewLink}
                target="_blank"
                rel="noopener noreferrer"
              >
                打开预览
              </a>
              <button
                data-track="staff.surveys.template.preview-link-copy"
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(previewLink);
                    setCopyStatus('预览链接已复制。');
                  } catch {
                    previewInput.current?.focus();
                    previewInput.current?.select();
                    setCopyStatus('请手动复制选中的链接。');
                  }
                }}
              >
                复制链接
              </button>
            </div>
            {copyStatus && <p role="status">{copyStatus}</p>}
          </div>
        </Modal>
      )}

      {creating && (
        <Modal title="新建问卷" dismissible={!busy} onClose={() => setCreating(false)}>
          <form
            className="survey-stack survey-fields"
            data-track="staff.surveys.template.create-form"
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              setCreateFailed(false);
              try {
                let id = '';
                const saved = await run(async () => {
                  id = (
                    await request<SurveyTemplate>('/api/surveys', {
                      method: 'POST',
                      body: { name: name.trim() }
                    })
                  ).id;
                }, '问卷草稿已创建');
                if (saved) {
                  setSelected(id);
                  setCreating(false);
                } else setCreateFailed(true);
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              问卷名称
              <input
                data-track="staff.surveys.template.name"
                required
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            {createFailed && (
              <p className="react-error" role="alert">
                无法创建草稿，请检查名称后重试。
              </p>
            )}
            <div className="field-actions">
              <button
                data-track="staff.surveys.template.create"
                className="field-primary"
                type="submit"
                disabled={busy || !name.trim()}
              >
                创建草稿
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
