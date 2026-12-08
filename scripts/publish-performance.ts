import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze, contractFiles, fingerprint, marker, parseReport, render, reportHeading } from './performance-report.ts';
import { identity, maxReportBytes, selection, version, type Report } from '../tests/tools/performance-spec.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const repository = process.env.GITHUB_REPOSITORY ?? '';
const token = process.env.GH_TOKEN;
const benchmarkPath = '.github/workflows/performance.yml';
const apiOrigin = 'https://api.github.com';
const repoPath = `/repos/${repository}`;
const github = `https://github.com/${repository}`;
const bot = { id: 41898282, login: 'github-actions[bot]', type: 'Bot' };
const maxZip = maxReportBytes * 2;

interface Ref { ref: string; sha: string; repo: { id: number; full_name?: string } | null }
interface Pull { number: number; state: string; base: Ref; head: Ref; merge_commit_sha: string | null }
interface Run {
  id: number; workflow_id: number; run_number: number; run_attempt: number; event: string; path: string;
  status: string; conclusion: string; display_title: string;
  head_sha: string; head_branch: string; repository: { id: number; full_name: string; default_branch: string };
  head_repository: { id: number } | null;
  pull_requests?: Pull[];
}
interface Artifact {
  id: number; name: string; expired: boolean; size_in_bytes: number; digest?: string | null;
  workflow_run?: { id: number; repository_id: number; head_repository_id?: number; head_branch?: string; head_sha?: string };
}
interface Comment { id: number; user: typeof bot | null; body?: string }
interface Evidence { base: string; head: string; merge: string; pr: number }
interface ComparedFiles {
  status: string;
  merge_base_commit: { sha: string };
  files?: { filename: string; previous_filename?: string }[];
}
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const runName = /^Pioneer performance · PR #([1-9][0-9]{0,7}) · (standard|stress) · ([a-f0-9]{40})$/;

async function api(path: string, method = 'GET', body?: object): Promise<Response> {
  const response = await fetch(apiOrigin + repoPath + path, { method, redirect: 'manual', signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
      ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  if (!response.ok && response.status !== 302) throw new Error(`GitHub returned ${response.status} for ${method} ${path.split('?')[0]}`);
  return response;
}
async function get<T>(path: string): Promise<T> { return (await api(path)).json() as Promise<T>; }

async function pages<T>(path: string, key?: string, maxPages = 15) {
  const result: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const data = await get<T[] | Record<string, T[]>>(path + (path.includes('?') ? '&' : '?') + `per_page=100&page=${page}`);
    const batch = key ? (data as Record<string, T[]>)[key] : data as T[];
    if (!Array.isArray(batch)) throw new Error('GitHub returned an unexpected list');
    result.push(...batch);
    if (batch.length < 100) return result;
  }
  throw new Error('GitHub evidence exceeded the pagination limit');
}

async function capped(response: Response, limit: number) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) throw new Error('Invalid artifact response');
  const reader = response.body.getReader();
  const parts: Buffer[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(parts, length);
      length += value.length;
      if (length > limit) throw new Error('Artifact exceeds the size limit');
      parts.push(Buffer.from(value));
    }
  } finally { await reader.cancel(); }
}

function unzip(zip: Buffer) {
  // Read only two exact, flat members. Bounds, duplicate names, encryption,
  // content size and CRC are checked without writing an archive to disk.
  const result = spawnSync('python3', ['-c', `
import io, sys, zipfile
limit = ${maxReportBytes}
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    entries = archive.infolist()
    names = [entry.filename for entry in entries]
    if (len(entries) > 2 or len(set(names)) != len(names) or 'report.json' not in names
        or any(name not in ('report.json', 'comparison.json') for name in names)
        or any(entry.file_size > limit or entry.flag_bits & 1
               or entry.compress_type not in (zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED) for entry in entries)):
        sys.exit(1)
    with archive.open('report.json') as member:
        data = member.read(limit + 1)
        if len(data) > limit:
            sys.exit(1)
        sys.stdout.buffer.write(data)
`], { input: zip, maxBuffer: maxReportBytes, timeout: 5000 });
  if (result.status !== 0 || !result.stdout.length) throw new Error('Rejected artifact archive');
  return result.stdout;
}

async function artifactReport(run: Run) {
  const artifacts = await get<{ artifacts: Artifact[]; total_count: number }>(`/actions/runs/${run.id}/artifacts?per_page=100`);
  if (artifacts.total_count > 100) throw new Error('Too many artifacts for the benchmark run');
  const matches = artifacts.artifacts.filter((item) => item.name === `pioneer-performance-${run.id}-${run.run_attempt}`);
  if (matches.length !== 1) return {};
  const [artifact] = matches;
  const origin = artifact.workflow_run;
  if (artifact.expired || !validId(artifact.id) || !validId(artifact.size_in_bytes) || artifact.size_in_bytes > maxZip || (origin && (
    origin.id !== run.id || origin.repository_id !== run.repository.id ||
    (origin.head_repository_id !== undefined && origin.head_repository_id !== run.head_repository?.id) ||
    (origin.head_branch !== undefined && origin.head_branch !== run.head_branch) ||
    (origin.head_sha !== undefined && origin.head_sha !== run.head_sha)))) throw new Error('Artifact identity or size mismatch');
  const download = await api(`/actions/artifacts/${artifact.id}/zip`);
  const url = new URL(download.headers.get('location') ?? '');
  if (download.status !== 302 || url.protocol !== 'https:' || url.username || url.password || url.port ||
    !/(?:^|\.)(?:blob\.core\.windows\.net|githubusercontent\.com|actions\.github\.com)$/.test(url.hostname)) throw new Error('Unrecognized artifact storage');
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'error' });
  const bytes = await capped(response, maxZip);
  if (artifact.digest != null && artifact.digest !== `sha256:${createHash('sha256').update(bytes).digest('hex')}`)
    throw new Error('Artifact digest mismatch');
  return { artifact, report: parseReport(unzip(bytes)) };
}

async function mergeParents(sha: string) {
  if (!identity.test(sha)) return [];
  return (await get<{ parents: { sha: string }[] }>(`/git/commits/${sha}`)).parents.map((parent) => parent.sha);
}

async function current(pr: Pull, evidence: Evidence, repoId: number) {
  if (pr.state !== 'open' || pr.number !== evidence.pr || pr.base.repo?.id !== repoId || pr.base.sha !== evidence.base ||
    pr.head.sha !== evidence.head || pr.merge_commit_sha !== evidence.merge) return false;
  const { object } = await get<{ object: { sha: string } }>(`/git/ref/pull/${pr.number}/merge`);
  if (object.sha !== evidence.merge) return false;
  return (await mergeParents(evidence.merge)).join(' ') === `${evidence.base} ${evidence.head}`;
}

// Fork runs can have no pull_requests snapshot. The workflow run name pins
// the PR and merge; GitHub's live refs and run metadata confirm both.
function associate(run: Run, pr: Pull, pin: string, stress: boolean, data?: Report): Evidence | undefined {
  if (!run.head_repository || !identity.test(run.head_sha)) return;
  if (run.event === 'workflow_dispatch') {
    if (!data || pin !== run.head_sha || data.run.trusted !== pin || run.head_repository.id !== run.repository.id ||
      run.head_branch !== run.repository.default_branch) return;
    return { pr: pr.number, base: data.run.base, head: data.run.head, merge: data.run.merge };
  }
  if (run.event !== 'pull_request' || stress || pr.head.repo?.id !== run.head_repository.id ||
    pr.head.ref !== run.head_branch || pr.head.sha !== run.head_sha) return;
  if (run.pull_requests?.length && !run.pull_requests.some((ref) => ref.number === pr.number &&
    ref.base.sha === pr.base.sha && ref.base.ref === pr.base.ref && ref.base.repo?.id === run.repository.id &&
    ref.head.sha === pr.head.sha && ref.head.repo?.id === run.head_repository?.id)) return;
  return { pr: pr.number, base: pr.base.sha, head: pr.head.sha, merge: pin };
}

async function trustedWorkflow(sha: string) {
  const yaml = readFileSync(resolve(root, benchmarkPath));
  const expectedBlob = createHash('sha1').update(`blob ${yaml.length}\0`).update(yaml).digest('hex');
  const file = await get<{ type: string; sha: string }>(`/contents/${benchmarkPath}?ref=${sha}`);
  return file.type === 'file' && file.sha === expectedBlob;
}

const stamp = /^<!-- pioneer-run:(\d{1,16}):(\d{1,16}):(\d{1,4}):([a-f0-9]{40}):([a-f0-9]{40}):([a-f0-9]{40}) -->$/m;
function reportStamp(comment: Comment) { return comment.body?.match(stamp); }
const ours = (comment: Comment) => comment.user?.id === bot.id && comment.user.login === bot.login &&
  comment.user.type === bot.type && comment.body?.startsWith(marker + '\n') && !!reportStamp(comment);
const comments = async (pr: number) => (await pages<Comment>(`/issues/${pr}/comments`)).filter(ours).sort((a, b) => a.id - b.id);
const validConclusion = ['success', 'failure', 'timed_out', 'action_required', 'startup_failure'];

async function publish(event: { workflow_run?: Run; repository: Run['repository'] }) {
  const requested = event.workflow_run;
  if (!requested || !validId(requested.id) || !validId(requested.run_attempt)) return;
  const workflow = await get<{ id: number; path: string }>('/actions/workflows/performance.yml');
  if (workflow.path !== benchmarkPath || requested.workflow_id !== workflow.id) return;
  const run = await get<Run>(`/actions/runs/${requested.id}`);
  if (run.id !== requested.id || run.workflow_id !== workflow.id || run.run_attempt !== requested.run_attempt ||
    run.repository.id !== event.repository.id || run.repository.full_name !== repository || run.path !== benchmarkPath ||
    !validId(run.run_number) || run.status !== 'completed' || !validConclusion.includes(run.conclusion)) return;
  const title = run.display_title?.match(runName);
  if (!title) return;
  const [, prNumber, mode, pin] = title;

  let data: Report | undefined, artifact: Artifact | undefined;
  let issue = '';
  const path = `/pulls/${prNumber}`;
  const pr = await get<Pull>(path);
  if (pr.number !== Number(prNumber)) return;
  try {
    if (await trustedWorkflow(pin)) ({ report: data, artifact } = await artifactReport(run));
    else issue = 'The benchmark workflow differs from the default branch. Dispatch a run from the default branch to review this PR.';
  } catch { issue = 'The workflow or artifact did not pass validation.'; }
  const evidence = associate(run, pr, pin, mode === 'stress', data);
  if (!evidence || ![evidence.base, evidence.head, evidence.merge].every((sha) => identity.test(sha))) return;
  if (!await current(pr, evidence, run.repository.id)) return;
  const spec = fingerprint(root);
  const diff = await get<ComparedFiles>(`/compare/${evidence.base}...${evidence.merge}?per_page=1`);
  if (diff.status !== 'ahead' || diff.merge_base_commit.sha !== evidence.base || !diff.files) throw new Error('Base-to-merge diff unavailable');
  const changed = diff.files.flatMap((file) => file.previous_filename ? [file.filename, file.previous_filename] : [file.filename]);
  const expected = selection(changed, mode === 'stress', run.event === 'workflow_dispatch');
  const supplied = data?.run;
  const exact = !!data && !!supplied && supplied.repository === repository && supplied.id === run.id && supplied.attempt === run.run_attempt &&
    supplied.pr === evidence.pr && supplied.base === evidence.base && supplied.head === evidence.head && supplied.merge === evidence.merge &&
    (data.bootstrap ? data.spec === '0'.repeat(64) && data.stress === (mode === 'stress') && !data.groups.length && !data.base && !data.candidate :
      data.stress === expected.stress && data.groups.join(',') === expected.groups.join(','));
  if (data && !exact) {
    data = undefined;
    artifact = undefined;
    issue = 'The artifact does not match the GitHub run or its expected scope.';
  }
  if (data && !data.bootstrap && data.spec === spec) {
    // The test workflow ran the default branch's harness. Compare its pin to
    // repository evidence instead of treating a PR's SHA claim as permission.
    const checkout = process.env.GITHUB_SHA ?? '';
    if (data.run.trusted !== checkout) {
      try {
        if (!identity.test(checkout)) throw new Error('Missing default branch commit');
        const comparison = await get<ComparedFiles>(`/compare/${data.run.trusted}...${checkout}?per_page=1`);
        if (!['ahead', 'identical'].includes(comparison.status) || !comparison.files || comparison.files.length >= 300 ||
          comparison.files.some(({ filename, previous_filename }) => contractFiles.includes(filename) || contractFiles.includes(previous_filename ?? '')))
          throw new Error('Unverified default branch contract');
      } catch {
        data = undefined;
        artifact = undefined;
        issue = 'Could not verify the benchmark contract against the default branch.';
      }
    }
  }
  const report: Report = data ?? { version, spec, ...expected, bootstrap: false, proposed: [],
    run: { repository, id: run.id, attempt: run.run_attempt, trusted: process.env.GITHUB_SHA ?? '', ...evidence } };
  const analysis = analyze(report, spec, run.conclusion !== 'success');
  if (!data) {
    analysis.issues.push(issue || 'No benchmark artifact was available for this run attempt.');
    if (run.conclusion === 'success') analysis.status = 'incomplete';
  }
  const body = render(report, analysis, { runNumber: run.run_number, run: `${github}/actions/runs/${run.id}`, artifact: artifact && `${github}/actions/runs/${run.id}/artifacts/${artifact.id}` });
  const existing = await comments(evidence.pr);
  if (existing.some((comment) => {
    const [, , number, attempt] = reportStamp(comment)!;
    return Number(number) > run.run_number || (Number(number) === run.run_number && Number(attempt) >= run.run_attempt);
  })) return;
  // Compare the tuple again immediately before the only mutation path. The
  // queue serializes all publishers so a stale run cannot overwrite a newer one.
  if (!await current(await get<Pull>(path), evidence, run.repository.id)) return;
  if (existing.length) {
    await api(`/issues/comments/${existing[0].id}`, 'PATCH', { body });
    for (const duplicate of existing.slice(1)) await api(`/issues/comments/${duplicate.id}`, 'DELETE');
  } else await api(`/issues/${evidence.pr}/comments`, 'POST', { body });
}

async function sweep(event: { repository: Run['repository'] }) {
  // No dispatch credentials. Retest a stale PR from the default branch via
  // workflow_dispatch, or refresh its commits to trigger synchronize.
  const pulls = await pages<Pull>('/pulls?state=open&sort=updated&direction=desc', undefined, 5);
  const stale = '<!-- pioneer:stale -->';
  for (const pr of pulls) {
    if (!validId(pr.number) || pr.base.repo?.id !== event.repository.id) continue;
    for (const existing of await comments(pr.number)) {
      const [, id, , , base, head, merge] = reportStamp(existing)!;
      if (existing.body?.includes(stale) || (base === pr.base.sha && head === pr.head.sha && merge === pr.merge_commit_sha)) continue;
      const body = [marker, reportStamp(existing)![0], stale, reportHeading, '',
        '**⚪ Incomplete · stale benchmark**', '',
        'The PR revision or its base branch has changed. Run **Pioneer performance benchmark** from the default branch with this PR number.', '',
        `[Previous Actions run](${github}/actions/runs/${id}) · Advisory check`].join('\n');
      await api(`/issues/comments/${existing.id}`, 'PATCH', { body });
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (!token || !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(repository) || !process.env.GITHUB_EVENT_PATH)
    throw new Error('The performance publisher requires GitHub Actions context');
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  if (event.repository?.full_name !== repository) throw new Error('Repository mismatch');
  if (process.env.GITHUB_EVENT_NAME === 'schedule') await sweep(event);
  else if (process.env.GITHUB_EVENT_NAME === 'workflow_run') await publish(event);
}
