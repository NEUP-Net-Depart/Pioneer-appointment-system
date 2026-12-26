import { useId } from 'react';
import type { Summary } from './Statistics';
import type { serviceSeries } from './ServiceTrend';
import { DataValue } from './DataValue';
import './board-summary.css';

type SummaryProps = {
  data?: Summary;
  series: ReturnType<typeof serviceSeries>;
  pending: boolean;
  present: number;
  expected: number;
};

const rate = (part: number, total: number) => (total ? Math.round((part * 100) / total) : null);

function Flow({ series, data }: Pick<SummaryProps, 'series' | 'data'>) {
  const id = useId();
  if (!data?.total) return <div className="flow-empty">{data ? '暂无预约' : null}</div>;
  if (series.length < 2) {
    const online = data.total - (data.onsite ?? 0);
    return (
      <div className="flow-source">
        <span>
          网上预约 <b>{online}</b>
        </span>
        <span>
          现场登记 <b>{data.onsite ?? 0}</b>
        </span>
        <div aria-hidden="true">
          <i style={{ width: (online * 100) / data.total + '%' }} />
        </div>
      </div>
    );
  }
  const maximum = Math.max(1, ...series.map(([, row]) => row.total));
  const xAt = (index: number) => (index * 100) / (series.length - 1);
  const yAt = (value: number) => 96 - (value * 87) / maximum;
  const keys = ['total', 'completed'] as const;
  const tickEvery = Math.ceil((series.length - 1) / 5);
  return (
    <div className="flow-chart">
      <div className="flow-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {keys.map((key) => {
            const line = series
              .map(([, row], index) => (index ? 'L' : 'M') + xAt(index) + ' ' + yAt(row[key]))
              .join(' ');
            const fill = id + key;
            return (
              <g key={key} className={'flow-' + key}>
                <defs>
                  <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="currentColor" stopOpacity="0.29" />
                    <stop offset="1" stopColor="currentColor" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path d={line + ' L100 100 H0 Z'} fill={'url(#' + fill + ')'} />
                <path
                  d={line}
                  stroke="currentColor"
                  fill="none"
                  strokeWidth="2.2"
                  vectorEffect="non-scaling-stroke"
                  strokeLinejoin="round"
                />
              </g>
            );
          })}
        </svg>
        {series.map(([date, row], index) => {
          const final = index === series.length - 1;
          const tick = final || (index % tickEvery === 0 && index + tickEvery <= series.length - 1);
          const label =
            date.length === 10
              ? date.slice(5).replace('-', '/')
              : date.length === 7
                ? Number(date.slice(5)) + '月'
                : date;
          return (
            <span
              className="flow-point"
              key={date}
              style={{ left: xAt(index) + '%', width: 100 / (series.length - 1) + '%' }}
            >
              {keys.map((key) => (
                <i
                  key={key}
                  className={'flow-' + key}
                  style={{ top: yAt(row[key]) + '%' }}
                  data-mark={series.length < 10 || final || undefined}
                />
              ))}
              {tick && <span>{label}</span>}
              <span
                className="flow-value"
                data-anchor={xAt(index) < 25 ? 'start' : xAt(index) > 75 ? 'end' : undefined}
              >
                {date} · 预约 {row.total} · 完结 {row.completed}
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

function RateMetric({
  label,
  value,
  note,
  pending
}: {
  label: string;
  value: number | null;
  note: string;
  pending: boolean;
}) {
  return (
    <article className="rate-metric">
      <div>
        <span>{label}</span>
        <strong>
          <DataValue pending={pending} label={label}>
            {pending ? undefined : value == null ? '—' : value + '%'}
          </DataValue>
        </strong>
        <small>{note}</small>
      </div>
      {value != null && (
        <svg viewBox="0 0 56 56" aria-hidden="true" fill="none" strokeWidth="6">
          <circle cx="28" cy="28" r="24" stroke="#eaf0f6" />
          <circle
            cx="28"
            cy="28"
            r="24"
            stroke="currentColor"
            strokeLinecap="round"
            pathLength="100"
            strokeDasharray={value + ' 100'}
            transform="rotate(-90 28 28)"
            opacity={value ? 1 : 0}
          />
        </svg>
      )}
    </article>
  );
}

function TimeMetric({
  label,
  minutes,
  samples,
  slow,
  limit,
  pending
}: {
  label: string;
  minutes?: number | null;
  samples?: number;
  slow?: number;
  limit: number;
  pending: boolean;
}) {
  const inTime = samples && slow != null ? rate(samples - slow, samples) : null;
  return (
    <article className="time-metric">
      <span>{label}</span>
      <strong>
        <DataValue label={label} pending={pending}>
          {pending
            ? undefined
            : minutes == null
              ? '—'
              : minutes >= 60
                ? (minutes / 60).toFixed(1)
                : minutes}
        </DataValue>
        {minutes != null && <span>{minutes >= 60 ? '小时' : '分钟'}</span>}
      </strong>
      <small>
        {inTime != null ? limit + ' 分钟内 ' + inTime + '%' : pending ? '' : '暂无计时记录'}
      </small>
      {inTime != null && (
        <div className="time-gauge" aria-hidden="true">
          <i style={{ width: inTime + '%' }} />
        </div>
      )}
    </article>
  );
}

export function BoardSummary({ data, series, pending, present, expected }: SummaryProps) {
  return (
    <div className="board-summary">
      <section className="board-flow" aria-label="预约与完结走势">
        <div className="flow-totals">
          <article>
            <span>预约总数</span>
            <strong>
              <DataValue label="预约总数" pending={pending}>
                {data?.total}
              </DataValue>
            </strong>
          </article>
          <article>
            <span>已完结</span>
            <strong>
              <DataValue label="已完结" pending={pending}>
                {data?.completed}
              </DataValue>
            </strong>
          </article>
          <article>
            <span>完结率</span>
            <strong>
              <DataValue label="完结率" pending={pending}>
                {data?.total ? rate(data.completed, data.total) + '%' : pending ? undefined : '—'}
              </DataValue>
            </strong>
          </article>
        </div>
        <Flow data={data} series={series} />
      </section>
      <section className="board-kpis" aria-label="质量与时效">
        <RateMetric
          label="修复成功率"
          value={data ? rate(data.repaired, data.classified) : null}
          note={
            data?.classified ? '已解决 ' + data.repaired + ' 单' : pending ? '' : '暂无分类结果'
          }
          pending={pending}
        />
        {data?.duty || pending ? (
          <RateMetric
            label="出勤率"
            value={rate(present, expected)}
            note={expected ? '出勤 ' + present + ' / ' + expected : pending ? '' : '暂无已结束排班'}
            pending={pending}
          />
        ) : (
          <article className="rate-metric">
            <div>
              <span>主修人数</span>
              <strong>{data ? Object.keys(data.technicians).length : '—'}</strong>
              <small>按当前主修人</small>
            </div>
          </article>
        )}
        <TimeMetric
          label="平均维修耗时"
          minutes={data?.averageRepair}
          samples={data?.repairSamples}
          slow={data?.longRepair}
          limit={60}
          pending={pending}
        />
        <TimeMetric
          label="平均等待开修"
          minutes={data?.averageWait}
          samples={data?.waitSamples}
          slow={data?.longWait}
          limit={30}
          pending={pending}
        />
      </section>
    </div>
  );
}
