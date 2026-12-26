import { useMemo, useState, useRef, useLayoutEffect } from 'react';
import { compareDemand } from './service-comparison';
import { addDays } from '../../shared/time.ts';

export type ServiceDay = { total: number; completed: number; expired?: number; cancelled?: number };
type TrendData = {
  first: string;
  last: string;
  daily: Record<string, ServiceDay>;
  total: number;
  onsite: number;
};

export function serviceSeries(daily: TrendData['daily'], first: string, last: string) {
  const dates = Object.keys(daily).sort();
  const start = first || dates[0];
  const end = last || dates.at(-1);
  if (!start || !end) return [];
  const buckets = new Map<string, Required<ServiceDay>>();
  const monthly = addDays(start, 30) < end;
  const yearly = monthly && Number(end.slice(0, 4)) - Number(start.slice(0, 4)) > 2;
  for (const date of dates) {
    const key = date.slice(0, yearly ? 4 : monthly ? 7 : 10);
    const counts = buckets.get(key) ?? { total: 0, completed: 0, expired: 0, cancelled: 0 };
    const item = daily[date];
    counts.total += item.total;
    counts.completed += item.completed;
    counts.expired += item.expired ?? 0;
    counts.cancelled += item.cancelled ?? 0;
    buckets.set(key, counts);
  }
  const step = (date: string) => {
    if (!monthly) return addDays(date, 1);
    const next = new Date(date + 'T00:00:00Z');
    next.setUTCMonth(next.getUTCMonth() + (yearly ? 12 : 1), 1);
    return next.toISOString().slice(0, 10);
  };
  const initial = yearly ? start.slice(0, 4) + '-01-01' : start;
  for (let date = initial; date <= end; date = step(date)) {
    const key = date.slice(0, yearly ? 4 : monthly ? 7 : 10);
    if (!buckets.has(key)) buckets.set(key, { total: 0, completed: 0, expired: 0, cancelled: 0 });
  }
  return [...buckets].sort(([left], [right]) => left.localeCompare(right));
}

export function ServiceTrend({
  data,
  overview,
  onRecords
}: {
  data: TrendData;
  overview: ReturnType<typeof serviceSeries>;
  onRecords?: (date: string) => void;
}) {
  const [zoom, setZoom] = useState('');
  const [picked, setPicked] = useState('');
  const points = useMemo(() => {
    if (!zoom) return overview;
    const subset = Object.fromEntries(
      Object.entries(data.daily).filter(([date]) => date.startsWith(zoom))
    );
    if (!Object.keys(subset).length) return overview;
    const first = zoom.length === 4 ? zoom + '-01-01' : zoom + '-01';
    const end = new Date(first + 'T00:00:00Z');
    end.setUTCMonth(end.getUTCMonth() + (zoom.length === 4 ? 12 : 1));
    const last = addDays(end.toISOString().slice(0, 10), -1);
    return serviceSeries(
      subset,
      data.first && data.first > first ? data.first : first,
      data.last && data.last < last ? data.last : last
    );
  }, [data.daily, data.first, data.last, zoom, overview]);
  const track = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const chart = track.current;
    const selected = chart?.querySelector<HTMLButtonElement>('[aria-pressed=true]');
    if (!chart || !selected) return;
    const offset = selected.offsetLeft - chart.scrollLeft;
    if (offset < 0 || offset + selected.offsetWidth > chart.clientWidth)
      chart.scrollLeft = selected.offsetLeft - (chart.clientWidth - selected.offsetWidth) / 2;
  }, [picked, points]);
  if (!points.length) return null;
  const comparison = zoom ? null : compareDemand(data.daily, data.first, data.last);
  const peak = points.reduce((best, item) => (item[1].total >= best[1].total ? item : best));
  const hasPeak = points.some(([, item]) => item.total > 0 && item.total < peak[1].total);
  const current = points.find(([date]) => date === picked) || peak;
  const [date, counts] = current;
  const details = [
    ['已完结', counts.completed],
    ['未完结', counts.total - counts.completed - counts.cancelled - counts.expired],
    ['已取消', counts.cancelled],
    ['已逾期', counts.expired]
  ] as const;
  return (
    <section className="field-card service-trend" aria-label="服务趋势">
      <div className="analysis-heading">
        <h2>{points.length === 1 && points[0][0].length === 10 ? '当日服务' : '服务趋势'}</h2>
        <span>
          {zoom && (
            <button
              type="button"
              data-track="staff.stats.unzoom"
              onClick={() => {
                setZoom('');
                setPicked('');
              }}
            >
              返回总览
            </button>
          )}
          {!zoom && (
            <>
              网上预约 {data.total - data.onsite} · 现场登记 {data.onsite}
            </>
          )}
        </span>
      </div>
      {points.length > 1 && (
        <div className="board-legend">
          <span>已完结</span>
          <span>未完结</span>
          <span>已取消</span>
          <span>已逾期</span>
          {comparison && (
            <b>
              近 7 个完整日 {comparison.recent} 单，
              {comparison.delta === 0
                ? '与前 7 日持平'
                : '较前 7 日' +
                  (comparison.delta > 0 ? '多' : '少') +
                  Math.abs(comparison.delta) +
                  ' 单'}
            </b>
          )}
        </div>
      )}
      {points.length > 1 && (
        <div
          ref={track}
          className="trend-bars"
          data-week={(points.length <= 7 && points[0][0].length === 10) || undefined}
          role="group"
          aria-label="预约量走势"
        >
          {points.map(([key, item]) => (
            <button
              type="button"
              data-track="staff.statistics.bucket"
              key={key}
              aria-pressed={key === date}
              aria-label={key + ' 预约 ' + item.total + ' 条'}
              onClick={() => setPicked(key)}
            >
              <b>{item.total}</b>
              <span className="trend-track">
                <span style={{ height: (item.total / peak[1].total) * 100 + '%' }}>
                  {item.total > 0 &&
                    [
                      item.completed,
                      item.total - item.completed - item.cancelled - item.expired,
                      item.cancelled,
                      item.expired
                    ].map((value, index) => (
                      <i key={index} style={{ height: (value * 100) / item.total + '%' }} />
                    ))}
                </span>
              </span>
              <span>{key.length === 10 ? key.slice(5).replace('-', '/') : key}</span>
            </button>
          ))}
        </div>
      )}
      <div className="trend-readout" aria-live="polite">
        <strong>
          {hasPeak && date === peak[0] ? '预约高峰 · ' : ''}
          {date}
        </strong>
        <div>
          {details.map(([label, count]) => (
            <span key={label}>
              {label} <b>{count}</b>
            </span>
          ))}
        </div>
      </div>
      {counts.total > 0 && (date.length < 10 || onRecords) && (
        <button
          className="board-date-link"
          type="button"
          data-track="staff.stats.day-records"
          onClick={() => {
            if (date.length === 10) onRecords?.(date);
            else {
              setZoom(date);
              setPicked('');
            }
          }}
        >
          {date.length === 10 ? '查看当日工单' : date.length === 7 ? '按日展开' : '按月展开'}
        </button>
      )}
    </section>
  );
}
