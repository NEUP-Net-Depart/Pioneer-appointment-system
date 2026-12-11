import type { SurveyAnswers, SurveyQuestion } from '../../shared/surveys.ts';
import type { SurveyTemplate } from './survey-types.ts';
import type { SurveyAction } from './survey-ui.tsx';
import { useState } from 'react';
import { surveyPrivacy, surveyQuestionLabels, surveyQuestionTypes } from '../../shared/surveys.ts';
import { SurveyQuestions } from '../survey/SurveyQuestions.tsx';
import { request } from './request.ts';
import { useUnsavedChanges } from './useUnsavedChanges.ts';

export function SurveyTemplateEditor({
  template,
  close,
  run
}: {
  template: SurveyTemplate;
  close: () => void;
  run: SurveyAction;
}) {
  const initial = template.pendingDefinition ?? template.definition;
  const [name, setName] = useState(template.name);
  const [definition, setDefinition] = useState(initial);
  const [preview, setPreview] = useState(false);
  const [answers, setAnswers] = useState<SurveyAnswers>({});
  const [busy, setBusy] = useState(false);
  const dirty = name !== template.name || definition !== initial;
  const form = useUnsavedChanges({
    dirty,
    busy,
    discard: close,
    save: async (event) => {
      event.preventDefault();
      if (!(await save())) throw new Error('保存问卷失败');
    }
  });

  async function save() {
    setBusy(true);
    try {
      const saved = await run(
        () =>
          request('/api/surveys/' + template.code, {
            method: 'PATCH',
            body: { name, definition, revision: template.revision }
          }),
        '问卷已保存并生效'
      );
      if (saved) close();
      return saved;
    } finally {
      setBusy(false);
    }
  }
  const update = (index: number, patch: Partial<SurveyQuestion>) =>
    setDefinition((current) => ({
      ...current,
      questions: current.questions.map((q, i) => (i === index ? { ...q, ...patch } : q))
    }));
  function move(index: number, offset: number) {
    setDefinition((current) => {
      const questions = [...current.questions];
      const [item] = questions.splice(index, 1);
      questions.splice(index + offset, 0, item);
      return { ...current, questions };
    });
  }
  return (
    <form
      data-track="staff.surveys.editor.form"
      ref={form}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      className="survey-stack survey-fields"
    >
      <div className="survey-field-grid">
        <label>
          内部名称{' '}
          <input
            data-track="staff.surveys.editor.name"
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          对外标题{' '}
          <input
            data-track="staff.surveys.editor.title"
            maxLength={120}
            value={definition.title}
            onChange={(event) => setDefinition({ ...definition, title: event.target.value })}
          />
        </label>
        <label>
          提交规则{' '}
          <select
            data-track="staff.surveys.editor.policy"
            value={definition.policy}
            onChange={(event) =>
              setDefinition({
                ...definition,
                policy: event.target.value === 'replace_latest' ? 'replace_latest' : 'submit_once'
              })
            }
          >
            <option value="submit_once">仅允许提交一次</option>
            <option value="replace_latest">保留最后一次提交</option>
          </select>
        </label>
      </div>
      <label>
        对外说明{' '}
        <textarea
          data-track="staff.surveys.editor.description"
          maxLength={3000}
          rows={3}
          value={definition.description}
          onChange={(event) => setDefinition({ ...definition, description: event.target.value })}
        />
      </label>
      <label>
        完成提示{' '}
        <input
          data-track="staff.surveys.editor.completion"
          maxLength={500}
          value={definition.completionMessage}
          onChange={(event) =>
            setDefinition({ ...definition, completionMessage: event.target.value })
          }
        />
      </label>
      {definition.questions.map((question, index) => (
        <fieldset className="survey-fieldset survey-stack" key={question.id}>
          <legend>第 {index + 1} 题</legend>
          <div className="survey-field-grid">
            <label>
              题目标题{' '}
              <input
                data-track="staff.surveys.editor.question-title"
                maxLength={200}
                value={question.title}
                onChange={(event) => update(index, { title: event.target.value })}
              />
            </label>
            <label>
              题型{' '}
              <select
                data-track="staff.surveys.editor.type"
                value={question.type}
                onChange={(event) => {
                  const type = event.target.value as SurveyQuestion['type'];
                  update(index, {
                    type,
                    options:
                      (type === 'single' || type === 'multiple') && !question.options.length
                        ? Array.from({ length: 2 }, () => ({ id: crypto.randomUUID(), label: '' }))
                        : question.options
                  });
                }}
              >
                {surveyQuestionTypes.map((type) => (
                  <option key={type} value={type}>
                    {surveyQuestionLabels[type]}
                  </option>
                ))}
              </select>
            </label>
            <label className="workspace-check">
              <input
                data-track="staff.surveys.editor.required"
                type="checkbox"
                checked={question.required}
                onChange={(event) => update(index, { required: event.target.checked })}
              />{' '}
              必填
            </label>
          </div>
          <label>
            帮助文本{' '}
            <input
              data-track="staff.surveys.editor.help"
              maxLength={500}
              value={question.help}
              onChange={(event) => update(index, { help: event.target.value })}
            />
          </label>
          {(question.type === 'single' || question.type === 'multiple') && (
            <div className="survey-stack">
              {question.options.map((option, i) => (
                <div key={option.id} className="survey-option-editor">
                  <label>
                    选项 {i + 1}{' '}
                    <input
                      data-track="staff.surveys.editor.option"
                      maxLength={120}
                      value={option.label}
                      onChange={(event) =>
                        update(index, {
                          options: question.options.map((item, j) =>
                            j === i ? { ...item, label: event.target.value } : item
                          )
                        })
                      }
                    />
                  </label>
                  <button
                    data-track="staff.surveys.editor.remove-option"
                    type="button"
                    onClick={() =>
                      update(index, { options: question.options.filter((_, j) => i !== j) })
                    }
                  >
                    移除选项
                  </button>
                </div>
              ))}
              <button
                className="survey-add-option"
                data-track="staff.surveys.editor.add-option"
                type="button"
                disabled={question.options.length >= 15}
                onClick={() =>
                  update(index, {
                    options: [...question.options, { id: crypto.randomUUID(), label: '' }]
                  })
                }
              >
                增加选项
              </button>
            </div>
          )}
          <div className="field-actions">
            <button
              data-track="staff.surveys.editor.up"
              type="button"
              disabled={!index}
              onClick={() => move(index, -1)}
            >
              上移
            </button>
            <button
              data-track="staff.surveys.editor.down"
              type="button"
              disabled={index === definition.questions.length - 1}
              onClick={() => move(index, 1)}
            >
              下移
            </button>
            <button
              data-track="staff.surveys.editor.remove-question"
              type="button"
              onClick={() =>
                setDefinition({
                  ...definition,
                  questions: definition.questions.filter((_, i) => i !== index)
                })
              }
            >
              删除题目
            </button>
          </div>
        </fieldset>
      ))}
      <div className="field-actions">
        <button
          data-track="staff.surveys.editor.add-question"
          type="button"
          disabled={definition.questions.length >= 30}
          onClick={() =>
            setDefinition({
              ...definition,
              questions: [
                ...definition.questions,
                {
                  id: crypto.randomUUID(),
                  title: '',
                  help: '',
                  options: [],
                  required: true,
                  type: 'rating'
                }
              ]
            })
          }
        >
          增加题目
        </button>
        <button
          data-track="staff.surveys.editor.preview"
          type="button"
          aria-pressed={preview}
          onClick={() => setPreview(!preview)}
        >
          {preview ? '收起预览' : '预览草稿'}
        </button>
        <button
          data-track="staff.surveys.editor.save"
          className="field-primary"
          type="submit"
          disabled={busy}
        >
          保存问卷
        </button>
        <button
          data-track="staff.surveys.editor.cancel"
          type="button"
          disabled={busy}
          onClick={() => {
            if (!dirty || window.confirm('丢弃未保存的问卷修改？')) close();
          }}
        >
          取消
        </button>
      </div>
      {preview && (
        <section className="survey-preview survey-stack" aria-label="问卷预览">
          <h3>{definition.title || '未命名问卷'}</h3>
          <p>{definition.description}</p>
          <p>{surveyPrivacy}</p>
          <SurveyQuestions
            questions={definition.questions}
            answers={answers}
            change={(id, value) => setAnswers((current) => ({ ...current, [id]: value }))}
          />
        </section>
      )}
    </form>
  );
}
