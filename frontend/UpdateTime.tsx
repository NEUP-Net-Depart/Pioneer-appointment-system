import { RefreshCw } from 'lucide-react';
import { dateKey, timeLabel } from '../shared/time.ts';
import './update-time.css';

export function UpdateTime({
  updatedAt,
  pending,
  disabled,
  failed,
  onUpdate
}: {
  updatedAt: number;
  pending?: boolean;
  disabled?: boolean;
  failed?: boolean;
  onUpdate: () => void;
}) {
  if (!updatedAt || !Number.isFinite(updatedAt)) return null;
  const instant = new Date(updatedAt);
  const day = dateKey(instant);
  const clock = timeLabel(instant);
  const label = day === dateKey() ? clock : day.slice(5) + ' ' + clock;
  return (
    <button
      type="button"
      className="update-time"
      data-track="workspace.update-time"
      title={'上次成功更新于 ' + day + ' ' + clock}
      aria-label={pending ? '正在更新' : '更新当前数据，上次成功更新于 ' + label}
      aria-busy={!!pending}
      disabled={disabled || pending}
      onClick={onUpdate}
    >
      <RefreshCw size={14} strokeWidth={1.8} aria-hidden="true" />
      <span>{pending ? '更新中' : failed ? '上次更新 ' : '更新于 '}</span>
      {!pending && <time dateTime={instant.toISOString()}>{label}</time>}
    </button>
  );
}
