import type { ReactNode } from 'react';
import { failureFrom, isObject } from '../../shared/api-types.ts';
import { track, reportClientError } from '../../shared/telemetry-client.ts';
import { showToast } from '../../shared/utils.ts';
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

type RefreshTask = () => Promise<'ok' | 'error' | undefined>;

async function refreshTasks(tasks: Iterable<RefreshTask>) {
  const results = await Promise.all(Array.from(tasks, (task) => task()));
  if (results.includes('error')) showToast('更新失败，请重试');
  else if (results.length && results.every((result) => result === 'ok')) showToast('更新完成');
}

export function usePageRefresh() {
  const [available, setAvailable] = useState(false);
  const [controller] = useState(() => {
    const tasks = new Set<RefreshTask>();
    return {
      refresh: () => refreshTasks(tasks),
      register(task: RefreshTask) {
        tasks.add(task);
        setAvailable(true);
        return () => {
          tasks.delete(task);
          setAvailable(tasks.size > 0);
        };
      }
    };
  });
  return { ...controller, available };
}

export const RefreshContext = createContext<ReturnType<typeof usePageRefresh> | null>(null);

export function useRefreshTab() {
  const controller = useContext(RefreshContext);
  return (selected: boolean, navigate: () => void) =>
    selected && controller?.available
      ? { title: '再次点击更新', onClick: controller.refresh }
      : { onClick: navigate };
}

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
  const register = useContext(RefreshContext)?.register;
  const lock = useRef(false);
  const scope = useRef(0);
  const [state, setState] = useState('idle');
  const refresh: RefreshTask = async () => {
    if (lock.current || disabled || !active) return;
    const current = scope.current;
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
      if (current === scope.current) return 'ok';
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
      if (current === scope.current) return 'error';
    } finally {
      lock.current = false;
    }
  };
  const latest = useRef(refresh);
  useLayoutEffect(() => {
    latest.current = refresh;
  });
  useLayoutEffect(() => {
    return () => {
      scope.current++;
    };
  }, [active]);
  useLayoutEffect(() => {
    if (active && !disabled && !isolated) return register?.(() => latest.current());
  }, [active, disabled, isolated, register]);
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
      onClick={() => refreshTasks([refresh])}
    >
      重试更新
    </button>
  );
}
