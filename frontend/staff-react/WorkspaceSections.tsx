import React from 'react';
import { CountBadge } from './DataValue';
import { useRefreshTab } from './WorkspaceToolbar';

// Secondary navigation uses ordinary buttons with a pressed state. Every
// section stays in the current workspace; no incomplete ARIA tab keyboard model.
export function WorkspaceSections({
  label,
  items,
  refreshable = false,
  value,
  onChange
}: {
  label: string;
  refreshable?: boolean;
  items: { id: string; label: string; count?: number }[];
  value: string;
  onChange: (id: string) => void;
}) {
  const tab = useRefreshTab();
  return (
    <nav
      className="workspace-section-nav"
      aria-label={label}
      style={
        {
          '--workspace-section-count': items.length,
          '--workspace-section-columns': items.length === 4 ? 2 : Math.min(items.length, 3),
          '--workspace-section-narrow': Math.min(items.length, 2)
        } as React.CSSProperties
      }
    >
      {items.map((item) => (
        <button
          data-track="staff.workspacesections.button.1"
          key={item.id}
          type="button"
          aria-pressed={value === item.id}
          {...tab(refreshable && value === item.id, () => onChange(item.id))}
        >
          {item.label}
          {Object.hasOwn(item, 'count') && (
            <CountBadge label={`${item.label}数量`} value={item.count} />
          )}
        </button>
      ))}
    </nav>
  );
}
