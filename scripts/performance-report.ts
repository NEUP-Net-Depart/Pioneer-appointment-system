import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  counters, dailyQuota, groups, identity, matrix, maxReportBytes, measurements, scenarioId, scenarios, sizes, thresholds, version, windowMs,
  type Counter, type Dataset, type Group, type Metrics, type Query, type Report, type Result, type Side
} from '../tests/tools/performance-spec.ts';

// Only these test-side sources are shared. Revisions keep their own application,
// migrations, build scripts and lockfiles. The publisher loads no revision code.
export const contractFiles = [
  'scripts/e2e-preview.ts', 'scripts/performance-report.ts', 'scripts/test-performance.ts',
  'tests/tools/performance-spec.ts', 'tests/tools/performance-sql.ts', 'tests/tools/performance-browser.ts',
  'tests/helpers/sql-profile.ts', 'tests/helpers/present.ts', 'tests/helpers/model-report.ts',
  'tests/fixtures/sql-profile.ts', 'tests/fixtures/staff-cutover.ts', 'tests/fixtures/workflow-seed.ts',
  'tests/fixtures/signature.ts', 'tests/e2e/support/staff.ts'
];
export function fingerprint(root: string) {
  const hash = createHash('sha256');
  for (const file of contractFiles) hash.update(file + '\0').update(readFileSync(join(root, file))).update('\0');
  return hash.digest('hex');
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const known = (value: Record<string, unknown>, fields: readonly string[]) => Object.keys(value).every((key) => fields.includes(key));
const int = (value: unknown, min = 0, max = 10 ** 12): value is number => Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 10 ** 12;
const text = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && pattern.test(value);
const hash = /^[a-f0-9]{64}$/;
const diagnostic = (value: unknown, limit: number) => typeof value === 'string' && value.length <= limit &&
  ![...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
const versionKeys = ['node', 'miniflare', 'workerd', 'wrangler', 'previewMiniflare', 'previewWorkerd', 'playwright', 'chromium', 'reactQuery', 'compatibility'];
const issue = (value: unknown, values: string[]) => value === undefined || (typeof value === 'string' && values.includes(value));
function invariant(condition: unknown, field: string): asserts condition {
  if (!condition) throw new Error(`Invalid performance report (${field})`);
}

export function validateSide(value: unknown): Side {
  invariant(record(value) && known(value, ['versions', 'datasets', 'results', 'controls', 'issue']), 'side');
  invariant(issue(value.issue, ['setup', 'timeout', 'missing', 'controls']), 'side issue');
  invariant(record(value.versions) && known(value.versions, versionKeys) &&
    Object.values(value.versions).every((entry) => text(entry, /^[a-z0-9.+,:_-]{1,120}$/i)), 'engine versions');
  invariant(record(value.datasets) && known(value.datasets, [...Object.keys(sizes), 'browser', 'historical']), 'datasets');
  for (const [key, dataset] of Object.entries(value.datasets)) {
    invariant(record(dataset) && known(dataset, ['hash', 'counts', 'storageBytes']) && text(dataset.hash, hash) &&
      (dataset.storageBytes === undefined || int(dataset.storageBytes)), 'dataset metadata');
    invariant(record(dataset.counts) && known(dataset.counts, Object.keys(sizes.S)), 'dataset counts');
    const counts = dataset.counts;
    const expected = key === 'historical' ? sizes.S : key === 'browser' ? undefined : sizes[key as keyof typeof sizes];
    invariant(Object.keys(sizes.S).every((metric) => int(counts[metric], 0, 1_000_000) &&
      (!expected || counts[metric] === expected[metric as keyof typeof sizes.S])), 'dataset cardinality');
  }
  invariant(Array.isArray(value.results) && value.results.length <= 160, 'scenario list');
  const seen = new Set<string>();
  for (const result of value.results) {
    invariant(record(result) && known(result, ['id', 'size', 'runs', 'queries', 'issue']), 'scenario');
    invariant(text(result.id, scenarioId) && text(result.size, /^(S|M|L|history|campus|memberships|accounts|browser|historical)$/), 'scenario identity');
    invariant(!seen.has(`${result.id}/${result.size}`), 'duplicate scenario');
    seen.add(`${result.id}/${result.size}`);
    invariant(issue(result.issue, ['operation', 'metadata', 'fixture', 'timeout']), 'scenario issue');
    invariant(Array.isArray(result.runs) && result.runs.length <= 3, 'sample count');
    invariant(Array.isArray(result.queries) && result.queries.length <= 10, 'query list');
    for (const entry of result.queries) {
      invariant(record(entry) && known(entry, ['sql', 'rowsRead', 'rowsWritten', 'statements', 'plan']) &&
        diagnostic(entry.sql, 1000) && ['rowsRead', 'rowsWritten', 'statements'].every((key) => int(entry[key]) && Number(entry[key]) <= 10 ** 9) &&
        Array.isArray(entry.plan) && entry.plan.length <= 8 && entry.plan.every((line) => diagnostic(line, 240)), 'SQL diagnostic');
    }
    for (const run of result.runs) {
      invariant(record(run) && known(run, [...measurements, 'api']) && counters.every((key) => int(run[key])) &&
        measurements.every((key) => number(run[key]) && run[key] !== undefined) && Number(run.calls) <= Number(run.statements), 'sample metrics');
      if (result.size !== 'browser') { invariant(run.api === undefined, 'unexpected API distribution'); continue; }
      invariant(record(run.api) && Object.keys(run.api).length <= 100, 'API distribution');
      const summed = { requests: 0, rowsRead: 0, rowsWritten: 0, statements: 0, calls: 0 };
      for (const [route, summary] of Object.entries(run.api)) {
        invariant(/^(GET|HEAD|POST|PATCH|PUT|DELETE|OPTIONS) \/api\/[a-zA-Z0-9_/:.-]{1,120}$/.test(route) && record(summary), 'API route');
        const keys = [...Object.keys(summed), 'repeats', 'retries', 'polls', 'errors', 'injected'];
        invariant(known(summary, keys) && keys.every((key) => int(summary[key])) &&
          ['repeats', 'retries', 'polls', 'errors', 'injected'].every((key) => Number(summary[key]) <= Number(summary.requests)), 'API counters');
        for (const key of Object.keys(summed) as (keyof typeof summed)[]) summed[key] += Number(summary[key]);
      }
      invariant(Object.entries(summed).every(([key, total]) => total === run[key]), 'API totals');
    }
  }
  invariant(Array.isArray(value.controls) && value.controls.length <= 2, 'negative controls');
  for (const control of value.controls) {
    invariant(record(control) && known(control, ['size', 'scan', 'write']) &&
      (control.size === 'S' || control.size === 'M') && int(control.scan) && int(control.write), 'negative control');
  }
  return value as unknown as Side;
}

export function parseReport(raw: Buffer): Report {
  invariant(raw.byteLength <= maxReportBytes, 'file size');
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  invariant(record(value) && known(value, ['version', 'spec', 'run', 'groups', 'stress', 'bootstrap', 'proposed', 'base', 'candidate']) &&
    value.version === version && text(value.spec, hash), 'version and spec');
  invariant(record(value.run) && known(value.run, ['base', 'head', 'merge', 'repository', 'pr', 'id', 'attempt', 'trusted']), 'run');
  invariant(['base', 'head', 'merge', 'trusted'].every((key) => text((value.run as Record<string, unknown>)[key], identity)) &&
    text(value.run.repository, /^[a-z0-9_.-]{1,100}\/[a-z0-9_.-]{1,100}$/i) && int(value.run.pr, 0, 10 ** 8) &&
    int(value.run.id, 0, Number.MAX_SAFE_INTEGER) && int(value.run.attempt, 1, 1000), 'run identity');
  invariant(typeof value.stress === 'boolean' && typeof value.bootstrap === 'boolean' && Array.isArray(value.groups) &&
    value.groups.length <= groups.length && new Set(value.groups).size === value.groups.length &&
    value.groups.every((entry) => groups.includes(entry as Group)), 'scope');
  invariant(Array.isArray(value.proposed) && value.proposed.length <= 50 && value.proposed.every((id) => text(id, scenarioId)), 'proposed scenarios');
  if (value.base !== undefined) validateSide(value.base);
  if (value.candidate !== undefined) validateSide(value.candidate);
  return value as unknown as Report;
}

export type Summary = { median: Metrics; max: Metrics };
const median = (ordered: number[]) => (ordered[(ordered.length - 1) >> 1] + ordered[ordered.length >> 1]) / 2;
function summarize(runs: Metrics[]): Summary | undefined {
  if (runs.length === 0) return;
  const byMetric = measurements.map((key) => [key, runs.map((run) => run[key]).sort((a, b) => a - b)] as const);
  return {
    median: Object.fromEntries(byMetric.map(([key, values]) => [key, median(values)])) as Metrics,
    max: Object.fromEntries(byMetric.map(([key, values]) => [key, values.at(-1)])) as Metrics
  };
}

export type State = 'same' | 'improved' | 'existing' | 'regression' | 'critical' | 'incomplete' | 'failed';
const rank: Record<State, number> = { same: 0, improved: 1, existing: 2, incomplete: 3, failed: 4, regression: 5, critical: 6 };
const strongest = (a: State, b: State) => rank[a] > rank[b] ? a : b;
export type Change = { metric: Counter; base: number; candidate: number; delta: number; percent: number | null; state: State; reason?: string };
type Quota = { metric: 'rowsRead' | 'rowsWritten'; perOperation: number; perThousand: number; percentDaily: number; perSessionWindow?: { base: number; candidate: number } };
type Scale = { metric: Counter; smallBase: number | null; smallCandidate: number; largeBase: number | null; largeCandidate: number; limit: number; populationRatio?: number };
type Entry = {
  id: string; size: Dataset; role: string; group: Group; units: number; status: State;
  reason?: string; base?: Summary; candidate?: Summary; budget: Partial<Record<Counter, number>>;
  changes: Change[]; quota: Quota[]; scaling: Scale[]; baseUnit?: Pick<Metrics, 'rowsRead' | 'rowsWritten'>;
  candidateUnit?: Pick<Metrics, 'rowsRead' | 'rowsWritten'>;
};
export type Analysis = { status: State; counts: Record<State, number>; rows: Entry[]; issues: string[] };

function change(metric: Counter, base: number, candidate: number, compare = true): Change {
  const delta = candidate - base;
  const percent = base === 0 ? null : delta / base * 100;
  const [minor, critical] = thresholds[metric];
  let state: State = 'same';
  if (compare) {
    if (delta >= critical && (percent === null || percent >= 100)) state = 'critical';
    else if (delta >= minor && (percent === null || percent >= 20)) state = 'regression';
    else if (-delta >= minor && percent !== null && percent <= -20) state = 'improved';
    else if (delta > 0 && (metric === 'rowsRead' || metric === 'rowsWritten') && delta * 1000 >= dailyQuota[metric] * 0.10)
      return { metric, base, candidate, delta, percent, state: 'regression', reason: 'Quota impact ≥10% per 1,000 operations' };
  }
  return { metric, base, candidate, delta, percent, state };
}

function controlsOk(side: Side | undefined, requested: Group[]) {
  if (!side || side.issue) return false;
  const expected = requested.includes('scaling') ? ['S', 'M'] : requested.includes('sql') || requested.includes('workload') ? ['S'] : [];
  return expected.every((size) => side.controls.filter((item) => item.size === size &&
    item.scan > (scenarios['account.find'].budget.rowsRead ?? 0) &&
    item.write > (scenarios.logout.budget.rowsWritten ?? 0)).length === 1);
}

export function analyze(report: Report, trustedSpec = report.spec, runFailed = false): Analysis {
  const counts = { same: 0, improved: 0, existing: 0, regression: 0, critical: 0, incomplete: 0, failed: 0 };
  const output: Analysis = { status: 'same', counts, rows: [], issues: [] };
  if (runFailed) output.issues.push('GitHub Actions reported a failed or timed-out benchmark run');
  if (report.spec !== trustedSpec) {
    output.status = runFailed ? 'failed' : 'incomplete';
    output.issues.push(report.bootstrap ? 'Bootstrap run. The default branch did not yet contain a trusted benchmark contract.' :
      'Benchmark contract has changed on the default branch. Run again with the current contract.');
    return output;
  }
  if (report.bootstrap) output.issues.push('Single-revision measurements. A trusted A/B comparison is unavailable.');
  if (report.proposed.length) output.issues.push('New or edited benchmark definitions in this PR are outside the trusted comparison.');
  const { base, candidate } = report;
  const expected = matrix(report.groups, report.stress);
  if (expected.length > 0) {
    for (const [label, side] of [['Base', base], ['Candidate', candidate]] as const) {
      if (label === 'Base' && report.bootstrap) continue;
      if (!side || side.issue) output.issues.push(`${label} results unavailable (${side?.issue ?? 'missing'}).`);
      else if (!controlsOk(side, report.groups)) output.issues.push(`${label} did not detect both SQL negative controls.`);
    }
  }
  const byScenario = new Map<string, State>();
  const samples = (side: Side | undefined) => new Map(side?.results.map((result) => [`${result.id}/${result.size}`, result]));
  const bs = samples(base), cs = samples(candidate);
  const find = (which: Map<string, Result>, id: string, size: Dataset) => which.get(`${id}/${size}`);
  for (const { id, size, group, repetitions } of expected) {
    const scenario = scenarios[id];
    const a = find(bs, id, size), b = find(cs, id, size);
    const unit = scenario.units ?? 1;
    const budget = { ...scenario.budget };
    const limits = scenario.linear && size in sizes ? linearBudgets[id]?.(sizes[size as keyof typeof sizes]) : undefined;
    Object.assign(budget, limits);
    const row: Entry = { id, size, group, role: scenario.role, units: unit, base: summarize(a?.runs ?? []), candidate: summarize(b?.runs ?? []), budget, status: 'same', changes: [], quota: [], scaling: [] };
    output.rows.push(row);
    const engines = group === 'request' ? ['node', 'previewMiniflare', 'previewWorkerd', 'wrangler', 'playwright', 'chromium', 'compatibility'] :
      ['node', 'miniflare', 'workerd', 'compatibility'];
    const incomplete = (result: Result | undefined) => !result || result.runs.length !== repetitions;
    if (a?.issue || b?.issue) {
      row.status = a?.issue === 'fixture' || b?.issue === 'fixture' ? 'incomplete' : 'failed';
      row.reason = `Base ${a?.issue ?? (a ? 'sampled' : 'missing')}, candidate ${b?.issue ?? (b ? 'sampled' : 'missing')}`;
    } else if (incomplete(b) || (incomplete(a) && !report.bootstrap)) {
      row.status = 'incomplete';
      row.reason = `Expected ${repetitions} samples per revision`;
    } else if (report.bootstrap || !base || !candidate) {
      row.status = 'incomplete';
      row.reason = 'No trusted base run';
    } else if (!base.datasets[size]?.hash || base.datasets[size]?.hash !== candidate.datasets[size]?.hash) {
      row.status = 'incomplete';
      row.reason = 'Fixture mismatch or missing dataset';
    } else if (engines.some((key) => !base.versions[key] || base.versions[key] !== candidate.versions[key])) {
      row.status = 'incomplete';
      row.reason = 'Runtime version or compatibility settings differ';
    }
    const baseStats = row.base, candidateStats = row.candidate;
    if (baseStats) row.baseUnit = { rowsRead: baseStats.median.rowsRead / unit, rowsWritten: baseStats.median.rowsWritten / unit };
    if (candidateStats) row.candidateUnit = { rowsRead: candidateStats.median.rowsRead / unit, rowsWritten: candidateStats.median.rowsWritten / unit };
    if (row.status === 'same' && baseStats && candidateStats) {
      for (const metric of counters) {
        const quota = metric === 'rowsRead' || metric === 'rowsWritten';
        const delta = change(metric, baseStats.median[metric], candidateStats.median[metric], true);
        if (delta.reason && delta.delta / unit * 1000 < dailyQuota[metric as keyof typeof dailyQuota] * 0.10) {
          delta.state = 'same';
          delete delta.reason;
        }
        if (quota) {
          const perOperation = delta.delta / unit;
          row.quota.push({ metric, perOperation, perThousand: perOperation * 1000, percentDaily: perOperation * 1000 / dailyQuota[metric] * 100,
            ...(scenario.sessions ? { perSessionWindow: { base: baseStats.median[metric] / scenario.sessions, candidate: candidateStats.median[metric] / scenario.sessions } } : {}) });
        }
        row.changes.push(delta);
        row.status = strongest(row.status, delta.state);
        const limit = budget[metric];
        if (limit === undefined || candidateStats.max[metric] <= limit) continue;
        const peak = change(metric, baseStats.max[metric], candidateStats.max[metric], false);
        peak.state = baseStats.max[metric] > limit ? 'existing' : limit === 0 && metric === 'rowsWritten' ? 'critical' : 'regression';
        peak.reason = `${peak.state === 'existing' ? 'Existing' : 'New'} maximum budget overrun (limit ${limit})`;
        row.changes.push(peak);
        row.status = strongest(row.status, peak.state);
      }
      if (group === 'scaling') {
        const small = output.rows.find((entry) => entry.id === id && entry.size === 'S');
        const smallB = small?.candidate, smallA = small?.base;
        if (!smallB || !smallA || small?.status === 'failed' || small?.status === 'incomplete') {
          row.status = strongest(row.status, 'incomplete');
          row.reason = 'Small fixture results unavailable for scaling';
        } else {
          const ratio = scenario.linear ? populationRatio(size) : undefined;
          const growth: Partial<Record<Counter, [number, number]>> = scenario.linear ? {} : {
            rowsRead: [2, 32], rowsWritten: [2, 4], statements: [2, 4], calls: [2, 4], requests: [1, 0]
          };
          for (const metric of counters) {
            const envelope = growth[metric];
            const limit = envelope ? smallB.max[metric] * envelope[0] + envelope[1] : budget[metric];
            if (limit === undefined) continue;
            const baseLimit = envelope ? smallA.max[metric] * envelope[0] + envelope[1] : budget[metric] ?? limit;
            row.scaling.push({ metric, smallBase: smallA.median[metric], smallCandidate: smallB.median[metric], largeBase: baseStats.median[metric], largeCandidate: candidateStats.median[metric], limit, populationRatio: ratio });
            if (candidateStats.max[metric] <= limit || !envelope) continue;
            const delta = change(metric, baseStats.max[metric], candidateStats.max[metric], false);
            delta.state = baseStats.max[metric] > baseLimit ? 'existing' : 'regression';
            delta.reason = (delta.state === 'existing' ? 'Existing' : 'New') + ` scaling overrun (small × ${envelope[0]} + ${envelope[1]})`;
            row.changes.push(delta);
            row.status = strongest(row.status, delta.state);
          }
        }
      }
    }
    byScenario.set(id, strongest(byScenario.get(id) ?? 'same', row.status));
    output.status = strongest(output.status, row.status);
  }
  for (const state of byScenario.values()) counts[state]++;
  if (report.proposed.length) counts.incomplete += report.proposed.length;
  if (report.bootstrap || report.proposed.length) output.status = strongest(output.status, 'incomplete');
  if (output.issues.length && expected.length > 0) output.status = strongest(output.status, runFailed || (base?.issue && base.issue !== 'missing') || (candidate?.issue && candidate.issue !== 'missing') ? 'failed' : 'incomplete');
  if (runFailed) output.status = strongest(output.status, 'failed');
  return output;
}

const populationRatio = (size: Dataset) => {
  if (!(size in sizes)) return;
  const counts = sizes[size as keyof typeof sizes];
  return Math.max(...Object.entries(counts).map(([key, count]) => count / sizes.S[key as keyof typeof counts]));
};
const linearBudgets: Record<string, (size: typeof sizes.S) => Partial<Record<Counter, number>>> = {
  'appointments.overview': ({ appointments }) => ({ rowsRead: 1700 + 0.62 * appointments, statements: 16, calls: 8 }),
  'appointments.statistics': ({ appointments }) => ({ rowsRead: 600 + 8.5 * appointments, statements: 24, calls: 11 }),
  'members.list': ({ accounts, memberships }) => ({ rowsRead: 1200 + 10 * accounts + 4.8 * memberships, statements: 14, calls: 8 }),
  'accounts.list': ({ accounts, memberships }) => ({ rowsRead: 500 + 16 * accounts + 3.2 * memberships, statements: 17, calls: 9 }),
  'attendance.history': ({ attendance, memberships }) => ({ rowsRead: 4000 + 14 * attendance + 3 * memberships, statements: 32 + 2 * Math.ceil(attendance / 240), calls: 18 + Math.ceil(attendance / 450) }),
  'attendance.volunteer-export': ({ attendance }) => ({ rowsRead: 2200 + 10.5 * attendance, statements: 38 + 2 * Math.ceil(attendance / 240), calls: 19 + Math.ceil(attendance / 450) }),
  'roster.week': ({ accounts, memberships }) => ({ rowsRead: 66 * accounts + 44 * memberships, statements: 22 + Math.ceil(accounts / 32), calls: 14 + Math.ceil(accounts / 100) })
};

// Maintain the original five absolute budgets and fixed-target S→M guard in
// test:sql. Existing overages in new scenarios remain visible to reviewers.
export function sqlFailures(side: Side) {
  const errors = side.results.filter((entry) => entry.issue || entry.runs.length !== 3).map((entry) => `${entry.id}/${entry.size}: ${entry.issue ?? 'missing samples'}`);
  if (!controlsOk(side, ['sql', 'scaling'])) errors.push('SQL negative controls did not both exceed their budgets');
  for (const id of ['account.find', 'auth.member', 'auth.leader', 'availability', 'logout']) {
    const small = side.results.find((item) => item.id === id && item.size === 'S');
    for (const { size } of matrix(['sql', 'scaling'], false).filter((entry) => entry.id === id)) {
      const data = side.results.find((item) => item.id === id && item.size === size);
      if (!data || !small?.runs.length) { errors.push(`${id}/${size}: missing measurement`); continue; }
      for (const run of data.runs) {
        for (const key of ['rowsRead', 'rowsWritten', 'statements', 'calls'] as const) {
          const limit = scenarios[id].budget[key] ?? Infinity;
          if (run[key] > limit) errors.push(`${id}/${size}: ${key} ${run[key]} > ${limit}`);
        }
        if (run.rowsRead > small.runs[0].rowsRead * 2 + 32) errors.push(`${id}/${size}: read growth exceeds 2× + 32`);
      }
    }
  }
  return errors;
}

const labels: Record<State, string> = {
  same: '🟢 No regression', improved: '🟢 Improved', existing: '🟡 Existing budget or scaling overrun',
  regression: '🟡 Regression', critical: '🔴 Critical regression', incomplete: '⚪ Incomplete', failed: '❌ Benchmark failed'
};
export const marker = '<!-- pioneer:performance-report -->';
export const reportHeading = '## Database Performance Report';
const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
const signed = (n: number) => (n > 0 ? '+' : '') + fmt(n);
const percent = (n: number | null) => n === null ? '—' : `${signed(n)}%`;
const safe = (value: string) => value.replace(/[^\p{L}\p{N} .,:()=+\-?/]/gu, (char) => `&#${char.codePointAt(0)};`);
const queryRows = (queries: Query[], label: string) => queries.slice(0, 2).flatMap((q) => [
  `- ${label} · ${fmt(q.rowsRead)} reads · ${fmt(q.rowsWritten)} writes · ${fmt(q.statements)} statements`,
  `  <code>${safe(q.sql)}</code>`,
  ...q.plan.slice(0, 3).map((line) => `  <br><code>${safe(line)}</code>`)
]);

export function render(report: Report, analysis: Analysis, links: { runNumber: number; run: string; artifact?: string }) {
  const { run } = report;
  const lines = [marker, `<!-- pioneer-run:${run.id}:${links.runNumber}:${run.attempt}:${run.base}:${run.head}:${run.merge} -->`,
    reportHeading, '', `**${labels[analysis.status]}**`, '',
    `Base \`${run.base.slice(0, 10)}\` · Head \`${run.head.slice(0, 10)}\` · Merge \`${run.merge.slice(0, 10)}\``,
    `Scope: ${report.groups.join(', ') || 'no performance-related file changes'}${report.stress ? ' (includes L)' : ''}`];
  const { counts } = analysis;
  if (analysis.rows.length) lines.push('', `🔴 ${counts.critical} critical · 🟡 ${counts.regression} regressed · 🟢 ${counts.improved} improved · ${counts.same} stable · ${counts.existing} existing overrun · ⚪ ${counts.incomplete} incomplete · ❌ ${counts.failed} failed`);
  for (const message of analysis.issues) lines.push('', message);
  const flagged = analysis.rows.filter((row) => row.status !== 'same').sort((a, b) => rank[b.status] - rank[a.status]);
  const deltas = flagged.flatMap((row) => row.changes.filter(({ state }) => state !== 'same').map((delta) => ({ row, delta })))
    .sort((a, b) => rank[b.delta.state] - rank[a.delta.state]);
  if (deltas.length) {
    lines.push('', '### Benchmark breakdown', '', '| Scenario / size | Metric | Base | PR | Δ | Change |', '| --- | --- | ---: | ---: | ---: | ---: |');
    for (const { row, delta } of deltas.slice(0, 16)) lines.push(`| ${row.id} / ${row.size} | ${delta.metric}${delta.reason?.includes('maximum') ? ' max' : ''} | ${fmt(delta.base)} | ${fmt(delta.candidate)} | ${signed(delta.delta)} | ${percent(delta.percent)} |`);
    const hints = new Set(deltas.filter(({ delta }) => delta.delta > 0 && rank[delta.state] >= rank.regression).map(({ delta }) =>
      delta.metric === 'requests' ? 'more HTTP requests' : delta.metric === 'rowsWritten' ? 'more rows written' : delta.metric === 'rowsRead' ? 'more rows read' : 'more SQL statements or D1 calls'));
    if (hints.size) lines.push('', `Observed increases: ${[...hints].join(', ')}. Compare SQL plans and request counts in the artifact.`);
  }
  const quota = flagged.flatMap((row) => row.quota.filter((entry) => entry.perThousand > 0).map((entry) => ({ row, entry })))
    .sort((a, b) => b.entry.percentDaily - a.entry.percentDaily);
  if (quota.length) {
    lines.push('', '### Quota impact', '', '| Scenario / size | Meter | Extra per 1,000 operations | Daily free quota |', '| --- | --- | ---: | ---: |');
    for (const { row, entry } of quota.slice(0, 6)) lines.push(`| ${row.id} / ${row.size} | ${entry.metric} | ${signed(entry.perThousand)} | ${percent(entry.percentDaily)} |`);
    lines.push('', `Standardized to 1,000 operations. Reference limits: ${fmt(dailyQuota.rowsRead)} reads and ${fmt(dailyQuota.rowsWritten)} writes per day.`);
  }
  const sessions = analysis.rows.filter((row) => row.quota.some((entry) => entry.perSessionWindow && (entry.perThousand || row.id === 'request.active-10m')));
  for (const row of sessions) {
    const read = row.quota.find((entry) => entry.metric === 'rowsRead')?.perSessionWindow;
    const write = row.quota.find((entry) => entry.metric === 'rowsWritten')?.perSessionWindow;
    if (read && write) lines.push('', `- ${row.id}: ${fmt(read.base)} → ${fmt(read.candidate)} reads and ${fmt(write.base)} → ${fmt(write.candidate)} writes per session per ${windowMs / 60_000} minutes.`);
  }
  const scaling = flagged.flatMap((row) => row.scaling.filter(({ metric }) => row.changes.some((delta) => delta.metric === metric && delta.state !== 'same')).map((scale) => ({ row, scale })));
  if (scaling.length) {
    lines.push('', '### Scaling analysis', '', '| Scenario | Data | Metric | Base S → larger | PR S → larger | PR limit |', '| --- | --- | --- | ---: | ---: | ---: |');
    for (const { row, scale } of scaling.slice(0, 8)) lines.push(`| ${row.id} | ${row.size} | ${scale.metric} | ${fmt(scale.smallBase ?? 0)} → ${fmt(scale.largeBase ?? 0)} | ${fmt(scale.smallCandidate)} → ${fmt(scale.largeCandidate)} | ${fmt(scale.limit)} |`);
  }
  if (analysis.rows.length) {
    lines.push('', '<details><summary>All benchmarks and budgets</summary>', '', '| Scenario / size | Status | Median R/W/SQL/D1/HTTP (Base → PR) | Budget R/W/SQL/D1/HTTP |', '| --- | --- | --- | --- |');
    for (const row of analysis.rows) {
      const values = (summary?: Summary) => summary ? counters.map((key) => fmt(summary.median[key])).join('/') : '—';
      lines.push(`| ${row.id} / ${row.size} | ${row.reason || labels[row.status]} | ${values(row.base)} → ${values(row.candidate)} | ${counters.map((key) => row.budget[key] === undefined ? '—' : fmt(row.budget[key])).join('/')} |`);
    }
    for (const row of flagged.filter(({ changes }) => changes.some(({ state }) => state === 'critical' || state === 'regression' || state === 'existing')).slice(0, 4)) {
      const b = report.candidate?.results.find(({ id, size }) => id === row.id && size === row.size);
      if (b?.queries.length) lines.push('', `**${row.id} / ${row.size} · SQL templates and plans**`, '', ...queryRows(b.queries, 'PR'));
    }
    if (report.proposed.length) lines.push('', 'Proposed benchmark definitions: ' + report.proposed.map(safe).join(', '));
    lines.push('', '</details>');
  }
  lines.push('', `[Actions run](${links.run})${links.artifact ? ` · [Full artifact](${links.artifact})` : ''} · Advisory check`, '');
  return lines.join('\n');
}
