import type { ReactNode } from 'react';
import { failureFrom, isObject } from '../../shared/api-types.ts';
import { track, reportClientError } from '../../shared/telemetry-client.ts';
import { isCancelledError } from '@tanstack/react-query';
import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { ActivityContext } from './field/ui';
import './workspace-controls.css';

export function WorkspaceToolbar({
  title,
  children,
  className = ''
}: {
  title?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`workspace-panel-toolbar ${className}`}>
      {title && <h2>{title}</h2>}
      <div className="workspace-panel-actions">{children}</div>
    </div>
  );
}

export type RefreshTask = () => Promise<void>;
export const RefreshContext = createContext<Set<RefreshTask> | null>(null);

export function RefreshTarget({
  onRefresh,
  disabled = false,
  failed = false,
  isolated = false,
  'data-track': trackId
}: {
  isolated?: boolean;
  onRefresh: () => unknown;
  disabled?: boolean;
  failed?: boolean;
  'data-track': string;
}) {
  const active = useContext(ActivityContext);
  const tasks = useContext(RefreshContext);
  const lock = useRef(false);
  const [state, setState] = useState('idle');
  async function refresh() {
    if (lock.current || disabled || !active) return;
    lock.current = true;
    setState('pending');
    try {
      const result = await onRefresh();
      const failure = (Array.isArray(result) ? result : [result]).find(
        (item) => isObject(item) && item.error
      );
      if (failure) throw failure.error;
      setState('idle');
      track('flow.result', { control: trackId, result: 'ok' });
    } catch (caught) {
      const error = failureFrom(caught);
      if (isCancelledError(caught) || error.name === 'AbortError') {
        setState('idle');
        return;
      }
      setState('error');
      if (error.status && error.status < 500)
        track('flow.result', { control: trackId, result: 'rejected', status: error.status });
      else reportClientError(error, 'REFRESH_ERROR', { control: trackId });
    } finally {
      lock.current = false;
    }
  }
  useLayoutEffect(() => {
    if (!active || !tasks || disabled || isolated) return;
    tasks.add(refresh);
    return () => {
      tasks.delete(refresh);
    };
  });
  if (!active) return null;
  if (state === 'pending')
    return <span className="workspace-refresh-progress" role="status" aria-label="正在更新" />;
  if (!failed && state !== 'error') return null;
  return (
    <button
      className="workspace-retry"
      data-track={trackId}
      type="button"
      disabled={disabled}
      onClick={refresh}
    >
      重试更新
    </button>
  );
}
