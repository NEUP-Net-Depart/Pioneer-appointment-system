import type { FormEvent, InputHTMLAttributes, SyntheticEvent } from 'react';
import { isObject } from '../../shared/api-types.ts';

interface ActivationReceipt {
  id: string;
  receipt: string;
}
interface ActivationStatus {
  status: 'pending' | 'approved' | 'rejected';
  reviewNote?: string;
}
import { failureFrom } from '../../shared/api-types.ts';
import { Select } from './SelectionControls.tsx';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useDataMotion } from './useDataMotion';
import { useState, useRef } from 'react';
import { request } from './request.ts';
import { showToast } from '../../shared/utils.ts';

function Brand() {
  return (
    <div className="login-brand">
      <img
        className="organization-logo"
        src="/assets/organization-logo.jpg"
        alt="先锋网络中心 Logo"
      />
      <div>
        <strong>先锋硬件部</strong>
      </div>
    </div>
  );
}
function LengthInput({ maxLength, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  const [invalid, setInvalid] = useState(false);
  const errorId = `length-error-${props.id}`;
  const message = `必须在 ${maxLength} 字以内`;
  const validate = (event: SyntheticEvent<HTMLInputElement>) => {
    if ('isComposing' in event.nativeEvent && event.nativeEvent.isComposing) return;
    const overflow = maxLength !== undefined && event.currentTarget.value.length > maxLength;
    event.currentTarget.setCustomValidity(overflow ? message : '');
    setInvalid(overflow);
  };
  // Preserve the former activation form's full pasted value and inline error.
  // React owns the feedback; native validity keeps focus on the first error.
  return (
    <>
      <input
        data-track="staff.staffaccess.input.1"
        {...props}
        data-max-length={maxLength}
        aria-describedby={errorId}
        aria-invalid={invalid || undefined}
        onInput={validate}
        onCompositionEnd={validate}
      />
      <span
        data-motion-value="text"
        className="input-length-error"
        id={errorId}
        role="alert"
        hidden={!invalid}
      >
        {invalid ? message : ''}
      </span>
    </>
  );
}
export function StaffLogin({
  pending,
  error,
  onLogin,
  onRetry
}: {
  pending: boolean;
  error: string;
  onLogin: (account: string, password: string) => unknown;
  onRetry: () => unknown;
}) {
  const motionRef = useRef<HTMLElement>(null);
  useDataMotion(motionRef, true);
  return (
    <section ref={motionRef} className="login-view" id="login-view">
      <div className="login-panel">
        <Brand />
        <h1>工作人员登录</h1>
        <form
          data-track="staff.staffaccess.form.2"
          className="login-form"
          id="login-form"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget,
              fields = new FormData(form);
            const account = fields.get('account'),
              password = fields.get('password');
            if (typeof account !== 'string' || typeof password !== 'string') return;
            await onLogin(account, password);
            const input = form.elements.namedItem('password');
            if (input instanceof HTMLInputElement) input.value = '';
          }}
        >
          <label>
            学号 <i>*</i>
            <input
              data-track="staff.staffaccess.input.3"
              aria-label="学号"
              id="login-id"
              name="account"
              required
              placeholder="请输入学号"
              autoComplete="username"
            />
          </label>
          <label>
            密码 <i>*</i>
            <input
              data-track="staff.staffaccess.input.4"
              aria-label="密码"
              id="login-password"
              name="password"
              type="password"
              required
              placeholder="请输入密码"
              autoComplete="current-password"
            />
          </label>
          <button
            data-track="staff.staffaccess.button.5"
            className="primary-btn"
            type="submit"
            disabled={pending}
          >
            进入系统 <span>→</span>
          </button>
        </form>
        <p
          data-motion-value="text"
          className="login-message"
          id="login-message"
          role="status"
          aria-live="polite"
          hidden={!error}
        >
          {error}
        </p>
        {error && sessionStorage.getItem('pioneerToken') && (
          <button
            data-track="staff.staffaccess.button.6"
            className="secondary-btn"
            onClick={onRetry}
          >
            重新加载工作区
          </button>
        )}
        <div className="login-links">
          <a data-track="staff.staffaccess.a.7" className="secondary-btn" href="/staff/?activate=1">
            部员首次激活
          </a>
          <a data-track="staff.staffaccess.a.8" className="text-btn register-cancel" href="/">
            返回用户预约
          </a>
        </div>
      </div>
    </section>
  );
}

const receiptKey = 'pioneerActivationReceipt';
export function StaffActivation() {
  const motionRef = useRef<HTMLElement>(null);
  useDataMotion(motionRef, true);
  const [receipt, setReceipt] = useState<ActivationReceipt | null>(() => {
    try {
      // The receipt is a credential, so keep it within this tab's session.
      localStorage.removeItem(receiptKey);
      const candidate: unknown = JSON.parse(sessionStorage.getItem(receiptKey) || 'null');
      return isObject(candidate) &&
        typeof candidate.id === 'string' &&
        typeof candidate.receipt === 'string'
        ? { id: candidate.id, receipt: candidate.receipt }
        : null;
    } catch {
      return null;
    }
  });
  const client = useQueryClient();
  const resultQuery = useQuery<ActivationStatus>({
    queryKey: ['/api/activation', receipt?.id, receipt?.receipt],
    queryFn: ({ signal }) => {
      if (!receipt) throw new Error('缺少申请回执');
      return request<ActivationStatus>(`/api/activation/${encodeURIComponent(receipt.id)}`, {
        headers: { 'X-Activation-Receipt': receipt.receipt },
        signal,
        timeoutMs: 15000
      });
    },
    enabled: !!receipt,
    refetchInterval: (query) =>
      query.state.data?.status === 'pending' && !query.state.error
        ? query.state.dataUpdateCount < 5
          ? 30000
          : 120000
        : false
  });
  const result = resultQuery.data;
  const [busy, setBusy] = useState(false);
  const labels = {
    pending: '申请已提交，等待身份审核',
    approved: '审核已通过，可以使用学号和自行设置的密码登录',
    rejected: '申请未通过，可核实资料后重新申请'
  };
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget,
      data = new FormData(form);
    if (data.get('password') !== data.get('confirm')) {
      showToast('两次密码不一致');
      return;
    }
    setBusy(true);
    try {
      const item = await request<ActivationStatus & ActivationReceipt>('/api/activation', {
        method: 'POST',
        body: {
          studentId: String(data.get('studentId') ?? '').trim(),
          name: String(data.get('name') ?? '').trim(),
          homeCampus: data.get('homeCampus'),
          password: data.get('password')
        }
      });
      const next = { id: item.id, receipt: item.receipt };
      setReceipt(next);
      client.setQueryData(['/api/activation', next.id, next.receipt], item);
      try {
        sessionStorage.setItem(receiptKey, JSON.stringify(next));
      } catch {
        showToast('申请已提交，浏览器无法保存回执，请联系站点查询审核进度');
      }
      form.reset();
    } catch (errorValue) {
      const error = failureFrom(errorValue);
      showToast(error.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section ref={motionRef} className="login-view" id="activation-view">
      <div className="login-panel">
        <Brand />
        <form
          data-track="staff.staffaccess.form.9"
          id="activation-form"
          className="login-form"
          onSubmit={submit}
          hidden={!!result && result.status !== 'rejected'}
        >
          <label>
            学号
            <LengthInput
              id="activation-student-id"
              name="studentId"
              inputMode="numeric"
              pattern="[0-9]{6,20}"
              maxLength={20}
              required
              autoComplete="username"
            />
          </label>
          <label>
            姓名
            <LengthInput
              id="activation-name"
              name="name"
              minLength={2}
              maxLength={80}
              required
              autoComplete="name"
            />
          </label>
          <label>
            所属校区
            <Select
              data-track="staff.staffaccess.select.10"
              id="activation-campus"
              name="homeCampus"
              required
            >
              <option value="">请选择所属校区</option>
              <option>南湖</option>
              <option>浑南</option>
            </Select>
          </label>
          <label>
            设置密码
            <LengthInput
              id="activation-password"
              name="password"
              type="password"
              minLength={8}
              maxLength={128}
              required
              autoComplete="new-password"
            />
          </label>
          <label>
            确认密码
            <LengthInput
              id="activation-confirm"
              name="confirm"
              type="password"
              minLength={8}
              maxLength={128}
              required
              autoComplete="new-password"
            />
          </label>
          <button
            data-track="staff.staffaccess.button.11"
            className="primary-btn"
            type="submit"
            disabled={busy}
          >
            提交激活申请
          </button>
        </form>
        {resultQuery.error && (
          <p role="alert">
            {resultQuery.error.message}{' '}
            <button
              type="button"
              className="secondary-btn"
              data-track="staff.staffaccess.button.12"
              disabled={resultQuery.isFetching}
              onClick={() => void resultQuery.refetch()}
            >
              重试
            </button>
          </p>
        )}
        {result && (
          <div id="activation-result">
            <h2 data-motion-value="text" id="activation-status" role="status">
              {labels[result.status]}
            </h2>
            <p data-motion-value="text" id="activation-note" hidden={!result.reviewNote}>
              {result.reviewNote}
            </p>
            <a
              data-track="staff.staffaccess.a.13"
              id="activation-login"
              className="primary-btn"
              href="/staff/"
              hidden={result.status !== 'approved'}
            >
              前往登录
            </a>
          </div>
        )}
        <a
          data-track="staff.staffaccess.a.14"
          className="secondary-btn activation-back"
          href="/staff/"
        >
          返回工作人员登录
        </a>
      </div>
    </section>
  );
}
