import { createContext, useContext, useEffect, useState } from 'react';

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

export function useWorkspaceValue(
  key: string,
  fallback: string,
  allowed: (value: string) => boolean
) {
  const account = useContext(WorkspaceAccount);
  const state = useState(() => {
    const value = readWorkspace(account)[key];
    return typeof value === 'string' && allowed(value) ? value : fallback;
  });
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
