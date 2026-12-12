import type { FormEvent } from 'react';
import type { PublicSurvey, SurveyAnswers } from '../../shared/surveys.ts';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  surveyLinkMessage,
  surveyLinkShowsNotFound,
  validateSurveyAnswers
} from '../../shared/surveys.ts';
import { SurveyQuestions } from './SurveyQuestions.tsx';
import './survey.css';

const address = new URL(location.href);
const code = address.pathname.match(/^\/survey\/([0-9]{6})\/?$/)?.[1];
const assignment = address.searchParams.get('id');
const preview = address.searchParams.get('preview');
const endpoint = (suffix = '') =>
  '/api/surveys/' + code + '/public' + suffix + '?id=' + encodeURIComponent(assignment || '');
const loadEndpoint = preview
  ? '/api/surveys/' + code + '/public/preview?preview=' + encodeURIComponent(preview)
  : endpoint();
function SurveyPage() {
  const [data, setData] = useState<PublicSurvey | null>(null);
  const [answers, setAnswers] = useState<SurveyAnswers>({});
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [review, setReview] = useState(false);
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);
  const summary = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pending = useRef(false);
  const receipt = useRef<{ payload: string; key: string } | null>(null);

  useEffect(() => {
    if (!code || (!assignment && !preview)) {
      setData({ state: 'unavailable' });
      return;
    }
    const controller = new AbortController();
    setData(null);
    setError('');
    fetch(loadEndpoint, {
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    })
      .then(async (response) => {
        if (preview && response.status === 404 && !controller.signal.aborted) {
          location.reload();
          return;
        }
        if (!response.ok) throw new Error('load');
        const current = (await response.json()) as PublicSurvey;
        if (!controller.signal.aborted) {
          // A link may become unavailable after the document has already loaded.
          if (surveyLinkShowsNotFound(current.state)) {
            location.reload();
            return;
          }
          setData(current);
          if (current.state === 'fillable') setAnswers(current.answers);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('暂时无法加载问卷，请检查网络后重试。');
      });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (Object.keys(fields).length) summary.current?.focus();
  }, [fields]);
  const completed = submittedMessage !== null || data?.state === 'locked';
  useEffect(() => {
    if (completed) heading.current?.focus();
  }, [completed]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || data?.state !== 'fillable') return;
    const valid = validateSurveyAnswers(data.definition.questions, answers);
    setFields(valid.fields);
    if (Object.keys(valid.fields).length) {
      setReview(false);
      return;
    }
    if (!review) {
      setReview(true);
      setNotice('');
      return;
    }
    const complete = (locked: boolean, completionMessage: string) => {
      setData(
        locked
          ? { state: 'locked', completionMessage }
          : { ...data, submitted: true, answers: valid.answers }
      );
      setReview(false);
      setSubmittedMessage(completionMessage);
    };
    if (preview) {
      complete(data.definition.policy === 'submit_once', data.definition.completionMessage);
      return;
    }
    const payload = JSON.stringify({ contentId: data.contentId, answers: valid.answers });
    if (receipt.current?.payload !== payload)
      receipt.current = { payload, key: crypto.randomUUID() };
    pending.current = true;
    setBusy(true);
    setNotice('');
    try {
      const response = await fetch(endpoint('/responses'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': receipt.current.key
        },
        body: payload,
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(15000)
      });
      const result = await response.json();
      if (response.ok) {
        receipt.current = null;
        complete(result.locked, result.completionMessage);
      } else if (result.code === 'SURVEY_LOCKED') {
        setData({ state: 'locked', completionMessage: data.definition.completionMessage });
      } else if (result.code === 'SURVEY_UNAVAILABLE') {
        setReview(false);
        setAttempt((value) => value + 1);
      } else if (result.code === 'SURVEY_CHANGED') {
        setReview(false);
        setFields({});
        setNotice('问卷内容已更新，请检查最新题目后重新提交。');
        setAttempt((value) => value + 1);
      } else if (response.status === 400 && result.fields) {
        setFields(result.fields);
        setReview(false);
      } else
        setNotice(
          response.status === 429 ? '操作过于频繁，请稍后重试。' : '暂时无法提交，请稍后重试。'
        );
    } catch {
      setNotice('未收到提交结果，请检查网络并重试；重复请求不会产生额外回答。');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const retry = () => setAttempt((value) => value + 1);
  return (
    <main className="student-shell survey-page">
      {!data ? (
        <section className="student-form survey-state">
          <h1>问卷调查</h1>
          {error ? (
            <>
              <p className="notice is-error" role="alert">
                {error}
              </p>
              <button data-track="survey.public.retry-load" className="primary-btn" onClick={retry}>
                重试
              </button>
            </>
          ) : (
            <p role="status">正在加载问卷…</p>
          )}
        </section>
      ) : data.state === 'locked' || submittedMessage !== null ? (
        <section className="student-form survey-state">
          <h1 tabIndex={-1} ref={heading}>
            {submittedMessage === null ? '您已经完成过问卷！' : '回答已保存'}
          </h1>
          <p>{data.state === 'locked' ? data.completionMessage : submittedMessage}</p>
          {data.state === 'fillable' && (
            <button
              data-track="survey.public.edit"
              className="primary-btn"
              onClick={() => setSubmittedMessage(null)}
            >
              修改回答
            </button>
          )}
        </section>
      ) : data.state !== 'fillable' ? (
        <section className="student-form survey-state">
          <h1>暂无法填写</h1>
          <p>{data.state === 'closed' ? '此问卷未开放填写。' : surveyLinkMessage}</p>
        </section>
      ) : (
        <section>
          <header className="student-heading">
            <p className="survey-kicker">问卷调查</p>
            <h1>{data.definition.title}</h1>
            {data.definition.description && (
              <p className="survey-explanation">{data.definition.description}</p>
            )}
          </header>
          {data.submitted && (
            <p className="notice" role="status">
              以下是上次保存的回答，本次提交会更新生效答案。
            </p>
          )}
          <form
            className="student-form"
            data-track="survey.public.form"
            noValidate
            onSubmit={submit}
          >
            {Object.keys(fields).length > 0 && (
              <div ref={summary} tabIndex={-1} role="alert" className="notice is-error">
                <strong>请检查以下内容：</strong>
                <ul>
                  {Object.entries(fields).map(([id, message]) => (
                    <li key={id}>
                      {data.definition.questions.find((q) => q.id === id)?.title || '问卷'}：
                      {message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <fieldset className="survey-fields" disabled={busy || review}>
              <SurveyQuestions
                questions={data.definition.questions}
                answers={answers}
                errors={fields}
                change={(id, value) => setAnswers((current) => ({ ...current, [id]: value }))}
              />
            </fieldset>
            {review && (
              <p className="notice" role="status">
                {data.definition.policy === 'submit_once'
                  ? '提交后不能修改，请确认填写内容。'
                  : '确认保存这次回答？'}
              </p>
            )}
            {notice && (
              <p role="alert" className="notice is-error">
                {notice}
              </p>
            )}
            <div className="survey-actions">
              {review && (
                <button
                  data-track="survey.public.back"
                  type="button"
                  className="secondary-btn"
                  disabled={busy}
                  onClick={() => setReview(false)}
                >
                  返回检查
                </button>
              )}
              <button
                data-track="survey.public.submit"
                className="primary-btn"
                type="submit"
                disabled={busy}
              >
                {busy ? '正在提交…' : review ? '确认提交' : '提交回答'}
              </button>
            </div>
          </form>
        </section>
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<SurveyPage />);
