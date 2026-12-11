import type { ReactNode } from 'react';
import type { SurveyFilters, SurveyTemplate } from './survey-types.ts';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../../shared/api.ts';
import { surveyPermanentExpiry } from '../../shared/surveys.ts';
import { request } from './request.ts';
import { assignmentStatusLabels } from './survey-types.ts';

export const surveyQueryKey = 'survey-workspace';
export const surveyRecordLabel = (id: string) => id.slice(0, 8);
export const surveyDate = (value: string | null) =>
  value
    ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
    : '—';
export const surveyExpiryLabel = (value: string | null) =>
  value === surveyPermanentExpiry ? '永久有效' : surveyDate(value);
export const expiryInput = (value: string) => {
  const time = Date.parse(value + '+08:00');
  return Number.isFinite(time) ? new Date(time).toISOString() : '';
};
export const expiryFieldValue = (value: string | null) =>
  value && value !== surveyPermanentExpiry
    ? new Date(Date.parse(value) + 8 * 3600_000).toISOString().slice(0, 16)
    : '';

export function SurveyExpiryFields({
  permanent,
  setPermanent,
  value,
  setValue
}: {
  permanent: boolean;
  setPermanent: (value: boolean) => void;
  value: string;
  setValue: (value: string) => void;
}) {
  return (
    <>
      <label className="workspace-check">
        <input
          data-track="staff.surveys.expiry.permanent"
          type="checkbox"
          checked={permanent}
          onChange={(event) => setPermanent(event.target.checked)}
        />
        永久有效
      </label>
      {permanent ? (
        <p className="field-muted">有效至 2099 年 1 月 1 日 00:00（北京时间）</p>
      ) : (
        <label>
          有效至（北京时间）
          <input
            data-track="staff.surveys.expiry.date"
            type="datetime-local"
            required
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
      )}
    </>
  );
}
export function surveyUrl(path: string, values: Record<string, string | number>) {
  const search = new URLSearchParams(
    Object.entries(values)
      .filter(([, value]) => value !== '')
      .map(([key, value]) => [key, String(value)])
  );
  return path + (search.size ? '?' + search.toString() : '');
}
export function useSurveyQuery<T>(path: string, enabled = true) {
  return useQuery({
    queryKey: [surveyQueryKey, path],
    queryFn: ({ signal }) => request<T>(path, { signal, timeoutMs: 15000 }),
    enabled,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchInterval: false,
    ...(path.startsWith('/api/survey-responses/') ? { gcTime: 0 } : {}),
    retry: false
  });
}
export type SurveyAction = (
  operation: () => Promise<unknown>,
  message?: string,
  refresh?: boolean
) => Promise<boolean>;
export type AskSurvey = (
  title: string,
  description: string,
  operation: () => Promise<unknown>,
  message?: string,
  refresh?: boolean
) => void;

export async function exportSurvey(
  mode: 'mailing' | 'responses',
  filters: Partial<SurveyFilters> = {},
  ids?: string[]
) {
  const response = await apiFetch('/api/survey-assignments/export', {
    method: 'POST',
    json: { ...filters, ...(ids ? { ids } : {}), mode, confirmed: true }
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || 'CSV 导出失败');
  }
  const url = URL.createObjectURL(await response.blob());
  try {
    const link = document.createElement('a');
    link.setAttribute('data-track', 'staff.surveys.download');
    link.href = url;
    link.download = 'survey-' + mode + '.csv';
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function SurveyTable({ columns, children }: { columns: string[]; children: ReactNode }) {
  return (
    <div className="survey-table-scroll" tabIndex={0}>
      <table className="survey-table">
        <thead>
          <tr>
            {columns.map((label) => (
              <th scope="col" key={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function SurveyQueryState({
  pending,
  error,
  empty
}: {
  pending: boolean;
  error?: Error | null;
  empty?: boolean;
}) {
  if (pending)
    return (
      <p className="field-muted" role="status">
        正在加载…
      </p>
    );
  if (error)
    return (
      <p className="react-error" role="alert">
        {error.message}
      </p>
    );
  return empty ? <p className="field-empty">没有符合条件的记录。</p> : null;
}

export function SurveyPager({
  offset,
  next,
  onChange
}: {
  offset: number;
  next: number | null | undefined;
  onChange: (offset: number) => void;
}) {
  return (
    <div className="field-actions survey-pagination">
      <button
        data-track="staff.surveys.page.previous"
        type="button"
        disabled={!offset}
        onClick={() => onChange(Math.max(offset - 50, 0))}
      >
        上一页
      </button>
      <span className="field-muted">第 {1 + offset / 50} 页</span>
      <button
        data-track="staff.surveys.page.next"
        type="button"
        disabled={next == null}
        onClick={() => {
          if (next != null) onChange(next);
        }}
      >
        下一页
      </button>
    </div>
  );
}

export function SurveyFilterFields({
  value,
  change,
  templates,
  assignment = false
}: {
  value: SurveyFilters;
  change: (value: SurveyFilters) => void;
  templates: SurveyTemplate[];
  assignment?: boolean;
}) {
  return (
    <div className="survey-field-grid">
      <label>
        问卷{' '}
        <select
          data-track="staff.surveys.filter.survey"
          value={value.survey}
          onChange={(event) => change({ ...value, survey: event.target.value })}
        >
          <option value="">全部问卷</option>
          {templates.map((item) => (
            <option key={item.id} value={item.code}>
              {item.name} · {item.code}
            </option>
          ))}
        </select>
      </label>
      {assignment && (
        <>
          <label>
            工单编号{' '}
            <input
              data-track="staff.surveys.filter.appointment"
              value={value.appointment}
              maxLength={128}
              onChange={(event) => change({ ...value, appointment: event.target.value })}
            />
          </label>
          <label>
            状态{' '}
            <select
              data-track="staff.surveys.filter.status"
              value={value.status}
              onChange={(event) => change({ ...value, status: event.target.value })}
            >
              <option value="">全部状态</option>
              {Object.entries(assignmentStatusLabels).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <label>
        生成起始日{' '}
        <input
          data-track="staff.surveys.filter.from"
          type="date"
          value={value.from}
          onChange={(event) => change({ ...value, from: event.target.value })}
        />
      </label>
      <label>
        生成结束日{' '}
        <input
          data-track="staff.surveys.filter.to"
          type="date"
          value={value.to}
          onChange={(event) => change({ ...value, to: event.target.value })}
        />
      </label>
    </div>
  );
}
