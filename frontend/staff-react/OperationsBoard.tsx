import type { Summary } from './Statistics';
import { ServiceTrend, serviceSeries } from './ServiceTrend';
import { BoardSummary } from './BoardSummary';
import { dutyCampusName } from '../../shared/duty.ts';
import { useMemo, useState } from 'react';

export type BoardLinks = {
  onRecords?: (date: string, campus: string) => void;
  onDuty?: (date: string, campusId: string) => void;
};

type DutyDay = NonNullable<Summary['duty']>[number];
const percent = (part: number, base: number) =>
  base ? Math.round((part * 100) / base) + '%' : '—';
const elapsed = (minutes?: number | null) =>
  minutes == null ? '—' : minutes >= 60 ? (minutes / 60).toFixed(1) + ' 小时' : minutes + ' 分钟';

function staffing(days: DutyDay[]) {
  const counts = { signed: 0, present: 0, support: 0, absent: 0, upcoming: 0 };
  for (const item of days) {
    counts.present += item.present;
    counts.signed += item.signed;
    counts.support += item.support;
    counts.absent += item.absent;
    counts.upcoming += item.upcoming;
  }
  return { ...counts, expected: counts.present + counts.absent };
}

function Staffing({
  days,
  counts,
  onDuty
}: {
  days: DutyDay[];
  counts: ReturnType<typeof staffing>;
  onDuty: BoardLinks['onDuty'];
}) {
  const [onlyAbsent, setAbsences] = useState(false);
  const [limit, setLimit] = useState(3);
  const absences = onlyAbsent && counts.absent > 0;
  const filtered = absences ? days.filter((item) => item.absent) : days;
  return (
    <section className="field-card board-duty">
      <div className="analysis-heading">
        <h2>值班与支援</h2>
        {counts.absent > 0 && (
          <button
            type="button"
            data-track="staff.stats.absences"
            aria-pressed={absences}
            onClick={() => {
              setAbsences(!absences);
              setLimit(3);
            }}
          >
            {absences ? '全部值班' : '仅看缺勤'}
          </button>
        )}
      </div>
      <dl className="board-numbers" aria-label="已结束排班与临时支援">
        {[
          ['应到人次', counts.expected],
          ['按班出勤', counts.present],
          ['缺勤', counts.absent],
          ['临时支援', counts.support]
        ].map(([label, count]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{count}</dd>
          </div>
        ))}
      </dl>
      {filtered.length > 0 ? (
        <div className="board-duty-list">
          {filtered.slice(0, limit).map((item) => {
            const body = (
              <>
                <span>
                  {item.date.slice(2).replaceAll('-', '/')} · {dutyCampusName(item.campusId)}
                </span>
                <span>{item.signed} 签到</span>
                <span data-attention={!!item.absent || undefined}>
                  {item.absent
                    ? item.absent + ' 缺勤'
                    : item.upcoming
                      ? item.upcoming + ' 待到岗'
                      : item.support
                        ? item.support + ' 支援'
                        : '已到齐'}
                </span>
              </>
            );
            const key = item.date + item.campusId;
            return onDuty ? (
              <button
                key={key}
                type="button"
                data-track="staff.stats.duty-day"
                onClick={() => onDuty(item.date, item.campusId)}
              >
                {body}
              </button>
            ) : (
              <div key={key}>{body}</div>
            );
          })}
          {filtered.length > 3 && (
            <button
              className="board-more"
              data-track="staff.stats.more-days"
              type="button"
              onClick={() => setLimit(limit >= filtered.length ? 3 : limit + 7)}
            >
              {limit >= filtered.length ? '收起' : '更多日期'}
            </button>
          )}
        </div>
      ) : (
        <p className="field-muted">当前范围没有值班或签到记录</p>
      )}
    </section>
  );
}

type Measure = [string, number | string];
function Snapshot({ title, note, values }: { title: string; note: string; values: Measure[] }) {
  return (
    <section className="board-snapshot">
      <div className="analysis-heading">
        <h2>{title}</h2>
        <span>{note}</span>
      </div>
      <dl>
        {values.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd
              data-attention={(!!value && ['跨日', '缺勤', '未解决'].includes(label)) || undefined}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Overview({
  data,
  counts,
  onRecords
}: {
  data: Summary;
  counts: ReturnType<typeof staffing>;
  onRecords: BoardLinks['onRecords'];
}) {
  const open = data.received + data.repairing;
  const waiting = data.total - data.completed - data.cancelled - data.expired - open;
  const oldest = data.firstBacklog;
  const backlog = oldest && (
    <>
      <span>最早跨日工单</span>
      <strong>
        {oldest.campus} · {oldest.date} · {oldest.count} 单
      </strong>
    </>
  );
  const single = !!data.first && data.first === data.last;
  const peak = useMemo(() => {
    const periods = single
      ? (data.demand?.filter((row) => row.label !== '现场登记') ?? [])
      : Object.entries(data.daily).map(([label, row]) => ({ label, total: row.total }));
    return periods.reduce<(typeof periods)[number] | undefined>(
      (best, item) => (!best || item.total >= best.total ? item : best),
      undefined
    );
  }, [single, data.daily, data.demand]);
  const [fault] = Object.entries(data.faults).sort((a, b) => b[1] - a[1]);
  const staff = Object.values(data.technicians);
  const work = staff.reduce((sum, row) => sum + row.started, 0);
  return (
    <section aria-label="工作概览" className="field-card board-overview">
      <div className="board-snapshots">
        <Snapshot
          title="工单进度"
          note={open + ' 台在手'}
          values={[
            ['待接收', waiting],
            ['待开修', data.received],
            ['维修中', data.repairing],
            ['跨日', data.overnight ?? 0],
            ['已取消', data.cancelled],
            ['已逾期', data.expired]
          ]}
        />
        <Snapshot
          title="维修质量"
          note={staff.length + ' 人主修'}
          values={[
            ['已解决', data.repaired],
            ['部分解决', data.partial],
            ['未解决', data.unresolved],
            ['无需维修', data.classified - data.repaired - data.partial - data.unresolved],
            ['关联返修', data.linkedRepairs],
            ['人均开修', staff.length ? (work / staff.length).toFixed(1) : '—']
          ]}
        />
        {data.duty && (
          <Snapshot
            title="值班概况"
            note={counts.signed + ' 人次签到'}
            values={[
              ['排班', counts.signed - counts.support + counts.upcoming + counts.absent],
              ['已到岗', counts.signed - counts.support],
              ['待到岗', counts.upcoming],
              ['缺勤', counts.absent],
              ['临时支援', counts.support],
              ['值班日', new Set(data.duty.map((item) => item.date)).size]
            ]}
          />
        )}
      </div>
      {(peak || fault || oldest) && (
        <div className="board-highlights">
          {peak && (
            <div>
              <span>{single ? '热门时段' : '单日峰值'}</span>
              <strong>
                {peak.label} · {peak.total} 单
              </strong>
            </div>
          )}
          {fault && (
            <div>
              <span>高频故障</span>
              <strong>
                {fault[0]} · {fault[1]} 单
              </strong>
            </div>
          )}
          {oldest &&
            (onRecords ? (
              <button
                className="board-backlog"
                data-track="staff.stats.backlog"
                type="button"
                onClick={() => onRecords(oldest.date, oldest.campus)}
              >
                {backlog}
              </button>
            ) : (
              <div>{backlog}</div>
            ))}
        </div>
      )}
    </section>
  );
}

const minutesLabel = (value?: number | null) => (value == null ? '—' : value + ' 分');
function Campuses({ data, onCampus }: { data: Summary; onCampus: (campus: string) => void }) {
  return (
    <section className="field-card board-sites" aria-label="校区对照">
      <div className="board-site-row">
        <b>校区对照</b>
        <span>预约</span>
        <span className="site-fraction">占比</span>
        <span>在手</span>
        <span>逾期</span>
        <span>完结率</span>
        <span>修复率</span>
        <span className="site-duration">平均等待</span>
        <span className="site-duration">平均维修</span>
      </div>
      {data.availableCampuses.map((name) => {
        const site = data.sites?.find((item) => item.label === name);
        const share = data.total ? Number(((100 * (site?.total ?? 0)) / data.total).toFixed(1)) : 0;
        return (
          <button
            type="button"
            data-track="staff.stats.campus-detail"
            key={name}
            className="board-site-row"
            onClick={() => onCampus(name)}
          >
            <span>{name}</span>
            <b>{site?.total ?? 0}</b>
            <span className="site-fraction">
              <i aria-hidden="true">
                <i style={{ width: share + '%' }} />
              </i>
              {data.total ? share + '%' : '—'}
            </span>
            <span>{site?.open ?? 0}</span>
            <span>{site?.expired ?? 0}</span>
            <span>{site ? percent(site.completed, site.total) : '—'}</span>
            <span>{site?.success == null ? '—' : site.success + '%'}</span>
            <span className="site-duration">{minutesLabel(site?.averageWait)}</span>
            <span className="site-duration">{minutesLabel(site?.averageRepair)}</span>
          </button>
        );
      })}
    </section>
  );
}

function Efficiency({ data }: { data: Summary }) {
  const metrics = [
    {
      label: '接收到开修',
      limit: 30,
      samples: data.waitSamples,
      slow: data.longWait,
      average: data.averageWait
    },
    {
      label: '开修到完结',
      limit: 60,
      samples: data.repairSamples,
      slow: data.longRepair,
      average: data.averageRepair
    }
  ];
  return (
    <section className="field-card board-speed">
      <div className="analysis-heading">
        <h2>处理时效</h2>
        <span>按自然时间</span>
      </div>
      {metrics.map(({ label, limit, samples, slow, average }) => (
        <div className="speed-band" key={label}>
          <div>
            <strong>{label}</strong>
            <span>{samples ? samples + ' 单 · 平均 ' + elapsed(average) : null}</span>
          </div>
          {samples && slow != null ? (
            <>
              <div className="speed-bar" aria-hidden="true">
                <i style={{ width: ((samples - slow) * 100) / samples + '%' }} />
              </div>
              <div>
                <span>
                  {limit} 分钟内 {samples - slow} 单 · {percent(samples - slow, samples)}
                </span>
                <span>
                  超过 {limit} 分钟 {slow} 单
                </span>
              </div>
            </>
          ) : (
            <span>暂无完整计时</span>
          )}
        </div>
      ))}
    </section>
  );
}

function Demand({ data }: { data: Summary }) {
  const rows = data.demand ?? [];
  const single = !!data.first && data.first === data.last;
  const dailyMean = rows.some((row) => row.days > 1);
  const peak = Math.max(1, ...rows.map((row) => row.total / row.days));
  return (
    <section className="field-card board-demand">
      <div className="analysis-heading">
        <h2>{single ? '预约时段' : '周内工作分布'}</h2>
        <span>
          {single ? '现场登记单列' : dailyMean ? '日均按有预约的日期计算' : '等待和维修取平均值'}
        </span>
      </div>
      <div className="demand-rows" data-single={single || undefined}>
        <div>
          <span>{single ? '时段' : '星期'}</span>
          <span>预约</span>
          {!single && <span>{dailyMean ? '日均' : '逾期'}</span>}
          <span>完结率</span>
          <span>等待</span>
          <span>维修</span>
        </div>
        {rows.map((row) => (
          <div key={row.label}>
            <span>{row.label}</span>
            <b className="demand-volume">
              <i aria-hidden="true" style={{ width: (100 * row.total) / row.days / peak + '%' }} />
              {row.total}
            </b>
            {!single && <span>{dailyMean ? (row.total / row.days).toFixed(1) : row.expired}</span>}
            <span>{percent(row.completed, row.total)}</span>
            <span>{minutesLabel(row.averageWait)}</span>
            <span>{minutesLabel(row.averageRepair)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function OperationsBoard({
  data,
  pending,
  campus,
  onCampus,
  onDuty,
  onRecords
}: BoardLinks & {
  data?: Summary;
  pending: boolean;
  campus: string;
  onCampus: (campus: string) => void;
}) {
  const counts = useMemo(() => staffing(data?.duty ?? []), [data?.duty]);
  const compare = !campus && (data?.availableCampuses?.length ?? 0) > 1 && !!data?.sites;
  const series = useMemo(
    () => (data ? serviceSeries(data.daily, data.first, data.last) : []),
    [data]
  );
  return (
    <>
      <BoardSummary
        data={data}
        pending={pending}
        series={series}
        present={counts.present}
        expected={counts.expected}
      />
      {data && (
        <>
          {data.received != null && data.repairing != null && (
            <Overview data={data} counts={counts} onRecords={onRecords} />
          )}
          {compare && <Campuses data={data} onCampus={onCampus} />}
          {!data.total && <p className="field-muted report-wide">当前范围没有预约。</p>}
          {data.total > 0 || data.duty?.length ? (
            <>
              <div className="board-detail-title">
                <h2>详细分析</h2>
                <span>
                  {Object.keys(data.daily).filter((key) => data.daily[key].total > 0).length}{' '}
                  个有单日
                </span>
              </div>
              <div className="board-layout">
                {data.total > 0 && (
                  <>
                    <ServiceTrend
                      overview={series}
                      data={data}
                      onRecords={onRecords && ((date) => onRecords(date, campus))}
                    />
                    <Efficiency data={data} />
                    {!!data.demand?.length && <Demand data={data} />}
                  </>
                )}
                {data.duty && <Staffing days={data.duty} counts={counts} onDuty={onDuty} />}
              </div>
            </>
          ) : null}
        </>
      )}
    </>
  );
}
