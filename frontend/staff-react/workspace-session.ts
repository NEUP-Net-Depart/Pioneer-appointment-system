import { createContext, useContext, useEffect, useState } from 'react';
import { isObject } from '../../shared/api-types.ts';

const sessionKey = 'staff-workspace';
export const WorkspaceAccount = createContext('');

function readWorkspace(account: string): Record<string, unknown> {
  try {
    const saved = JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
    if (account && saved?.account === account) return saved;
  } catch {
    return {};
  }
  return {};
}

export function clearWorkspace() {
  sessionStorage.removeItem(sessionKey);
}

export function useWorkspaceState<Value>(key: string, restore: (saved: unknown) => Value) {
  const account = useContext(WorkspaceAccount);
  const state = useState(() => restore(readWorkspace(account)[key]));
  const [value] = state;
  useEffect(() => {
    if (!account) return;
    try {
      sessionStorage.setItem(
        sessionKey,
        JSON.stringify({ ...readWorkspace(account), account, [key]: value })
      );
    } catch {
      return;
    }
  }, [account, key, value]);
  return state;
}

export function useWorkspaceValue(
  key: string,
  fallback: string,
  allowed: (value: string) => boolean
) {
  return useWorkspaceState(key, (value) =>
    typeof value === 'string' && allowed(value) ? value : fallback
  );
}

export function useWorkspacePeriod(
  key: string,
  fallback: string,
  valid: (value: string) => boolean
) {
  const [current] = useState(fallback);
  const [selection, setSelection] = useWorkspaceState(key, (saved) => {
    if (
      isObject(saved) &&
      saved.period === current &&
      typeof saved.value === 'string' &&
      valid(saved.value)
    )
      return { period: current, value: saved.value };
    return undefined;
  });
  function select(value: string) {
    setSelection(value === current ? undefined : { period: current, value });
  }
  return [selection?.value ?? current, select] as const;
}
