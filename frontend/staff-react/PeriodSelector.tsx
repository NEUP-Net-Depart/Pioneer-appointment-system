import { useState } from 'react';
import type { PeriodSelection } from '../../shared/period-selection.ts';
import { periodBounds, periodLabel } from '../../shared/period-selection.ts';
import { dateKey } from '../../shared/time.ts';
import { semesters } from '../../shared/semesters.ts';
import { controlPart } from '../../shared/telemetry-controls.ts';
import { Modal } from './field/ui';
import { DatePicker } from './SelectionControls.tsx';
import './period-selector.css';

const choices = [
  ['today', '当日'],
  ['week', '当周'],
  ['month', '当月'],
  ['date', '指定某日'],
  ['specificMonth', '指定某月'],
  ['semester', '指定学期'],
  ['custom', '自定义日期段']
] as const;

interface PeriodSelectorProps {
  value: PeriodSelection;
  onChange(value: PeriodSelection): void;
  allowAll?: boolean;
  allowRecent?: boolean;
  label: string;
  'data-track': string;
}

export function PeriodSelector(props: PeriodSelectorProps) {
  const [open, setOpen] = useState(false);
  const trackId = props['data-track'];
  const caption = periodLabel(props.value);
  return (
    <>
      <button
        type="button"
        className="period-selector-trigger"
        data-track={trackId}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${props.label}，当前${caption}`}
        title={caption}
        onClick={() => setOpen(true)}
      >
        <span>{caption}</span>
      </button>
      {open && <PeriodPanel {...props} close={() => setOpen(false)} />}
    </>
  );
}

function PeriodPanel({
  value,
  onChange,
  allowAll,
  allowRecent,
  label,
  'data-track': trackId,
  close
}: PeriodSelectorProps & { close(): void }) {
  const [mode, setMode] = useState(value.type);
  const today = dateKey();
  const bounds = periodBounds(value, today);
  const [start, setStart] = useState(bounds?.start || today);
  const [end, setEnd] = useState(bounds?.end || today);
  const [month, setMonth] = useState(start.slice(0, 7));
  const reversed = mode === 'custom' && !!start && !!end && start > end;
  function choose(next: PeriodSelection) {
    onChange(next);
    close();
  }
  return (
    <Modal
      title={label}
      compact
      className="period-selector-panel"
      initialFocus="button[aria-pressed=true]"
      onClose={close}
    >
      <div className="period-selector-options" role="group" aria-label="时段类型">
        {choices.map(([type, text]) => (
          <button
            key={type}
            type="button"
            data-track={controlPart(trackId, 'mode')}
            aria-pressed={mode === type}
            onClick={() => {
              if (type === 'today' || type === 'week' || type === 'month') choose({ type });
              else setMode(type);
            }}
          >
            {text}
          </button>
        ))}
        {allowRecent &&
          ([7, 30] as const).map((days) => (
            <button
              key={days}
              type="button"
              data-track={controlPart(trackId, 'mode')}
              aria-pressed={mode === 'recent' && value.type === 'recent' && value.days === days}
              onClick={() => choose({ type: 'recent', days })}
            >
              最近 {days} 天
            </button>
          ))}
        {allowAll && (
          <button
            type="button"
            data-track={controlPart(trackId, 'mode')}
            aria-pressed={mode === 'all'}
            onClick={() => choose({ type: 'all' })}
          >
            不限日期
          </button>
        )}
      </div>
      {mode === 'semester' && (
        <div className="period-selector-semesters" role="group" aria-label="选择学期">
          {semesters.map((item) => (
            <button
              type="button"
              key={item.id}
              data-track={controlPart(trackId, 'semester')}
              aria-pressed={value.type === 'semester' && value.semesterId === item.id}
              onClick={() => choose({ type: 'semester', semesterId: item.id })}
            >
              <span className="period-selector-semester-heading">
                <span className="period-selector-semester-name">{item.label}</span>
                {item.start <= today && today <= item.end && (
                  <span className="period-selector-current-badge">当前</span>
                )}
              </span>
              <small>
                {item.start} 至 {item.end}
              </small>
            </button>
          ))}
        </div>
      )}
      {(mode === 'date' || mode === 'specificMonth' || mode === 'custom') && (
        <form
          key={mode}
          className="period-selector-fields"
          data-track={controlPart(trackId, 'form')}
          onSubmit={(event) => {
            event.preventDefault();
            if (mode === 'date' && start) choose({ type: 'date', date: start });
            if (mode === 'specificMonth' && month) choose({ type: 'specificMonth', month });
            if (mode === 'custom' && start && end && !reversed)
              choose({ type: 'custom', start, end });
          }}
        >
          {mode === 'specificMonth' ? (
            <label>
              指定月份
              <DatePicker
                required
                data-track={controlPart(trackId, 'month')}
                mode="month"
                value={month}
                aria-label="指定月份"
                onChange={(event) => setMonth(event.target.value)}
              />
            </label>
          ) : (
            <label>
              {mode === 'date' ? '指定日期' : '起始日期'}
              <DatePicker
                required
                data-track={controlPart(trackId, 'start')}
                value={start}
                aria-label={mode === 'date' ? '指定日期' : '起始日期'}
                onChange={(event) => setStart(event.target.value)}
              />
            </label>
          )}
          {mode === 'custom' && (
            <label>
              结束日期
              <DatePicker
                required
                data-track={controlPart(trackId, 'end')}
                value={end}
                aria-label="结束日期"
                onChange={(event) => setEnd(event.target.value)}
              />
            </label>
          )}
          {reversed && (
            <span role="alert" className="workspace-control-error">
              结束日期不能早于起始日期
            </span>
          )}
          <button
            type="submit"
            className="field-primary"
            data-track={controlPart(trackId, 'apply')}
            disabled={reversed}
          >
            应用时段
          </button>
        </form>
      )}
    </Modal>
  );
}
