import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type SetStateAction
} from 'react';
import { isObject } from '../../shared/api-types.ts';
import { dateKey } from '../../shared/time.ts';
import type { StaffProfileDto } from '../../shared/staff-types.ts';

const sessionKey = 'staff-workspace';
export const WorkspaceScope = createContext('');

export function workspaceScope(user: StaffProfileDto) {
  return JSON.stringify([
    user.account,
    user.memberId,
    user.authVersion,
    user.role,
    user.homeCampus,
    user.authorizedCampuses,
    Object.keys(user.permissions)
      .filter((code) => user.permissions[code])
      .sort()
  ]);
}

function readWorkspace(scope: string): Record<string, unknown> {
  try {
    const saved = JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
    if (scope && saved?.scope === scope) return saved;
  } catch {
    return {};
  }
  return {};
}

export function clearWorkspace() {
  sessionStorage.removeItem(sessionKey);
}

export function useWorkspaceState<Value>(
  key: string,
  restore: (saved: unknown) => Value,
  period?: string
) {
  const scope = useContext(WorkspaceScope);
  const [snapshot, setSnapshot] = useState(() => {
    const saved = readWorkspace(scope)[key];
    const value = !period
      ? saved
      : isObject(saved) && saved.period === period
        ? saved.value
        : undefined;
    return { period, value: restore(value) };
  });
  const setValue = useCallback(
    (change: SetStateAction<Value>) => {
      setSnapshot((previous) => {
        const value =
          typeof change === 'function'
            ? (change as (current: Value) => Value)(previous.value)
            : change;
        return Object.is(value, previous.value) ? previous : { period, value };
      });
    },
    [period]
  );
  useEffect(() => {
    if (!scope) return;
    try {
      const saved = snapshot.period && snapshot.value !== undefined ? snapshot : snapshot.value;
      sessionStorage.setItem(
        sessionKey,
        JSON.stringify({ ...readWorkspace(scope), scope, [key]: saved })
      );
    } catch {
      return;
    }
  }, [scope, key, snapshot]);
  return [snapshot.value, setValue] as const;
}

export function useWorkspaceSearch(key: string, initial = '', scope = '') {
  return useWorkspaceState(
    key,
    (saved) => initial || (typeof saved === 'string' && saved.length <= 120 ? saved : ''),
    dateKey() + ':' + scope
  );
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
  valid: (value: string) => boolean,
  { period = fallback, followDefault = false } = {}
) {
  const [initial] = useState(fallback);
  const current = followDefault ? fallback : initial;
  const [selection, setSelection] = useWorkspaceState(
    key,
    (saved) => (typeof saved === 'string' && valid(saved) ? saved : undefined),
    period
  );
  function select(value: string) {
    setSelection(value === current ? undefined : value);
  }
  return [selection ?? current, select] as const;
}
