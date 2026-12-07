import { spawn, spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { analyze, contractFiles, fingerprint, parseReport, validateSide } from './performance-report.ts';
import { groups, identity, maxReportBytes, scenarioId, scenarios, selection, standardGroups, version, type Group, type Report, type Side } from '../tests/tools/performance-spec.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const entry = 'scripts/test-performance.ts';
const relativeReport = 'output/performance/report.json';
// Same Playwright image as the browser CI, pinned to its multi-arch digest.
const dockerImage = 'mcr.microsoft.com/playwright:v1.64.0-noble@sha256:06a9939e57531807f8d5fd76ce44b53165ffb7d7501d87ab10e285c20b1e971f';
const imagePlaywrightVersion = '1.64.0';
const emptySide = (): Side => ({ versions: {}, datasets: {}, results: [], controls: [] });

// Always use the dev toolchain and fixture credentials. Start from an allowlist
// so local Cloudflare, PostHog, npm and GitHub credentials stay out of children.
const localEnv = Object.fromEntries(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TMPDIR', 'TMP', 'TEMP', 'CI', 'PLAYWRIGHT_BROWSERS_PATH']
  .filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
Object.assign(localEnv, { WRANGLER_SEND_METRICS: 'false', TELEMETRY_ENABLED: 'false', POSTHOG_ENABLED: 'false', TZ: 'UTC', GIT_TERMINAL_PROMPT: '0' });

async function json(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n');
}

function git(path: string, ...args: string[]) {
  const result = spawnSync('git', args, { cwd: path, encoding: 'utf8', env: localEnv, maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0) throw result.error ?? new Error('Git could not resolve the benchmark inputs');
  return result.stdout.trim();
}

function command(bin: string, args: string[], cwd: string, timeout: number) {
  return new Promise<'ok' | 'timeout' | 'failed'>((done) => {
    const child = spawn(bin, args, { cwd, env: localEnv, stdio: ['ignore', 'inherit', 'inherit'], detached: process.platform !== 'win32' });
    let timedOut = false;
    function kill(signal: NodeJS.Signals) {
      if (!child.pid || child.exitCode !== null) return;
      try {
        if (process.platform === 'win32') child.kill(signal);
        else process.kill(-child.pid, signal);
      } catch { /* The process group already exited. */ }
    }
    let force: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      kill('SIGTERM');
      force = setTimeout(() => kill('SIGKILL'), 2000).unref();
    }, timeout);
    function finish(outcome: 'ok' | 'failed') {
      clearTimeout(timer);
      clearTimeout(force);
      done(timedOut ? 'timeout' : outcome);
    }
    child.once('error', () => finish('failed'));
    child.once('close', (status) => finish(status === 0 ? 'ok' : 'failed'));
  });
}

async function setupVersions(side: Side) {
  const { packages } = JSON.parse(await readFile('package-lock.json', 'utf8'));
  const versionOf = (name: string, from?: string) => {
    const key = `node_modules/${name}`;
    return (from && packages[`node_modules/${from}/${key}`]?.version) || packages[key]?.version;
  };
  const cfg = JSON.parse(await readFile('wrangler.jsonc', 'utf8'));
  side.versions = Object.fromEntries(Object.entries({
    node: process.version,
    miniflare: versionOf('miniflare'), workerd: versionOf('workerd', 'miniflare'),
    previewMiniflare: versionOf('miniflare', 'wrangler'), previewWorkerd: versionOf('workerd', 'wrangler/node_modules/miniflare') ?? versionOf('workerd', 'wrangler'),
    wrangler: versionOf('wrangler'), playwright: versionOf('playwright'), reactQuery: versionOf('@tanstack/react-query'),
    compatibility: cfg.compatibility_date + ':' + [...cfg.compatibility_flags].sort().join(',')
  }).filter(([, value]) => typeof value === 'string'));
}

async function sample(selected: Group[], stress: boolean, output: string) {
  const side = emptySide();
  try {
    await setupVersions(side);
    if (selected.some((group) => group !== 'request')) {
      const { collectSql } = await import(new URL('../tests/tools/performance-sql.ts', import.meta.url).href) as {
        collectSql(side: Side, groups: Group[], stress: boolean): Promise<void>;
      };
      await collectSql(side, selected, stress);
      await json(output, side); // Preserve completed samples if the browser times out.
    }
    if (selected.includes('request')) {
      await import('./build.ts');
      const { collectBrowser } = await import(new URL('../tests/tools/performance-browser.ts', import.meta.url).href) as {
        collectBrowser(side: Side): Promise<void>;
      };
      await collectBrowser(side);
    }
  } catch (error) {
    side.issue = 'setup';
    console.error('Benchmark setup failed:', error instanceof Error ? error.message : 'unknown error');
  }
  await json(output, side);
  return side;
}

async function archive(source: string, sha: string, target: string) {
  await mkdir(target);
  const tarball = target + '.tar';
  if (await command('git', ['archive', '--format=tar', `--output=${tarball}`, sha], source, 60_000) !== 'ok' ||
    await command('tar', ['-xf', tarball, '-C', target], source, 60_000) !== 'ok') throw new Error('Could not export a pinned revision');
  await rm(tarball);
  // Overlay directories must have CWD-local parents. A revision can contain
  // symlinks elsewhere, but may not redirect a trusted file outside this tree.
  for (const file of contractFiles) {
    let at = dirname(file);
    while (at !== '.') {
      const info = await lstat(join(target, at)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (info && !info.isDirectory()) throw new Error(`Benchmark contract directory is not a directory: ${at}`);
      at = dirname(at);
    }
    const path = join(target, file);
    await mkdir(dirname(path), { recursive: true });
    await rm(path, { force: true });
    await copyFile(join(root, file), path, constants.COPYFILE_EXCL);
  }
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

async function runSide(source: string, sha: string, path: string, selected: Group[], stress: boolean, ci: boolean): Promise<Side> {
  const sampleFile = `${path}.json`;
  const installDir = `${path}-install`;
  const browserDir = `${path}-chromium`;
  let browserPath = '/ms-playwright';
  const dockerName = `pioneer-benchmark-${process.pid}-${path.endsWith('base') ? 'base' : 'candidate'}`;
  async function runDocker(args: string[], network: boolean, mounts: string[], cwd: string, timeout: number) {
    const user = `${process.getuid?.()}:${process.getgid?.()}`;
    const options = ['run', '--rm', '--name', dockerName, '--user', user, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--shm-size', '512m',
      '--env', 'HOME=/tmp', '--env', `PLAYWRIGHT_BROWSERS_PATH=${browserPath}`, '--env', 'CI=true', '--env', 'WRANGLER_SEND_METRICS=false',
      '--env', 'TELEMETRY_ENABLED=false', '--env', 'POSTHOG_ENABLED=false', '--env', 'TZ=UTC', '--workdir', cwd];
    if (!network) options.push('--network', 'none');
    for (const mount of mounts) options.push('--volume', mount);
    try { return await command('docker', [...options, dockerImage, ...args], root, timeout); }
    finally { spawnSync('docker', ['rm', '-f', dockerName], { stdio: 'ignore' }); }
  }
  const install = ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'];
  try {
    await archive(source, sha, path);
    await mkdir(installDir);
    // The dependency installer sees only the revision's manifests. Reject
    // filesystem or git dependencies before any network-enabled install.
    for (const file of ['package.json', 'package-lock.json']) {
      const manifest = join(path, file);
      if (!(await lstat(manifest)).isFile()) throw new Error('Expected regular npm manifests');
      await copyFile(manifest, join(installDir, file));
    }
    const lock = JSON.parse(await readFile(join(installDir, 'package-lock.json'), 'utf8'));
    for (const [name, pkg] of Object.entries(lock.packages) as [string, { resolved?: string; integrity?: string }][]) {
      if (name && (!pkg.integrity || !pkg.resolved || !/^https:\/\/(registry\.npmjs\.org|registry\.npmmirror\.com)\//.test(pkg.resolved)))
        throw new Error('Benchmark lockfile must resolve to registry tarballs with integrity');
    }
    let outcome = ci ? await runDocker(install, true, [`${installDir}:/install`], '/install', 150_000)
      : await command(npm, install.slice(1), installDir, 150_000);
    if (outcome !== 'ok') return { ...emptySide(), issue: outcome === 'timeout' ? 'timeout' : 'setup' };
    const nodeModules = join(path, 'node_modules');
    await rename(join(installDir, 'node_modules'), nodeModules);
    if (selected.includes('request')) {
      const playwrightVersion = lock.packages['node_modules/playwright']?.version;
      if (typeof playwrightVersion !== 'string' || !/^\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/.test(playwrightVersion))
        throw new Error('Expected a pinned Playwright version');
      if (ci && playwrightVersion !== imagePlaywrightVersion) {
        browserPath = '/chromium';
        await mkdir(browserDir);
        // Download Chromium with the official CLI, with no revision files mounted.
        outcome = await runDocker(['npm', 'exec', '--yes', '--ignore-scripts', `--package=playwright@${playwrightVersion}`, '--', 'playwright', 'install', 'chromium'],
          true, [`${browserDir}:/chromium`], '/tmp', 150_000);
      } else if (!ci) {
        outcome = await command(process.execPath, ['node_modules/playwright/cli.js', 'install', 'chromium'], path, 150_000);
      }
      if (outcome !== 'ok') return { ...emptySide(), issue: outcome === 'timeout' ? 'timeout' : 'setup' };
    }
    await writeFile(sampleFile, '');
    const args = [entry, '--sample', '--groups', selected.join(','), ...(stress ? ['--stress'] : []), '--output', ci ? '/tmp/pioneer-sample.json' : sampleFile];
    // Budget each side so a timed-out run still has time to upload its report.
    outcome = ci ? await runDocker(['node', ...args], false, [`${path}:/bench`, `${sampleFile}:/tmp/pioneer-sample.json`,
      ...(browserPath === '/chromium' ? [`${browserDir}:/chromium:ro`] : []),
      ...contractFiles.flatMap((file) => [`${join(root, file)}:/bench/${file}:ro`])], '/bench', 510_000)
      : await command(process.execPath, args, path, 510_000);
    if (await stat(sampleFile).then((info) => !info.isFile() || !info.size || info.size > maxReportBytes, () => true))
      return { ...emptySide(), issue: outcome === 'timeout' ? 'timeout' : 'missing' };
    const side = validateSide(JSON.parse(await readFile(sampleFile, 'utf8')));
    if (outcome === 'timeout') side.issue = 'timeout';
    else if (outcome !== 'ok' && !side.issue) side.issue = 'setup';
    return side;
  } catch (error) {
    console.error('Revision could not be measured:', error instanceof Error ? error.message : 'unknown error');
    return { ...emptySide(), issue: 'setup' };
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    base: { type: 'string' }, candidate: { type: 'string' }, source: { type: 'string' }, output: { type: 'string' },
    stress: { type: 'boolean' }, groups: { type: 'string' }, sample: { type: 'boolean' },
    ci: { type: 'boolean' }
  } });
  const selected = values.groups?.split(',') as Group[] | undefined;
  if (selected && (selected.some((group) => !groups.includes(group)) || new Set(selected).size !== selected.length))
    throw new Error(`Choose distinct groups from ${groups.join(', ')}`);
  const requestedStress = values.stress ?? false;
  if (values.sample) {
    if (!values.output) throw new Error('Internal sampler requires an output path');
    const side = await sample(selected ?? standardGroups, requestedStress, values.output);
    process.exitCode = Number(!!side.issue);
    return;
  }
  const source = resolve(values.source ?? process.cwd());
  const ci = values.ci ?? false;
  const compared = !!(values.base && values.candidate);
  if (!!values.base !== !!values.candidate) throw new Error('Specify both --base and --candidate');
  const commit = (ref: string) => git(source, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`);
  const merge = compared ? commit(values.candidate!) : git(source, 'rev-parse', 'HEAD');
  const base = compared ? commit(values.base!) : merge;
  const head = ci ? (process.env.PERF_HEAD ?? '') : merge;
  if (![base, head, merge].every((sha) => identity.test(sha))) throw new Error('Invalid benchmark commit');
  if (ci && (git(source, 'show', '-s', '--format=%P', merge) !== `${base} ${head}` || merge !== process.env.PERF_MERGE))
    throw new Error('Synthetic merge no longer matches pinned Base and Head');
  const files = compared ? git(source, 'diff', '--name-only', '--no-renames', '-z', base, merge).split('\0').filter(Boolean) : [];
  const contractChanged = files.some((path) => contractFiles.includes(path));
  const specified = contractChanged ? spawnSync('git', ['show', `${merge}:tests/tools/performance-spec.ts`], { cwd: source, encoding: 'utf8', maxBuffer: 128_000 }) : undefined;
  const scenarioBlock = specified?.status === 0 ? specified.stdout.match(/^export const scenarios\b[^\r\n]*\{\r?\n([\s\S]*?)^\};/m)?.[1] : undefined;
  const additions = [...(scenarioBlock ?? '').matchAll(/^ {2}['"]?([a-z][a-z0-9.-]{0,63})['"]?: /gm)]
    .map(([, id]) => id).filter((id) => !Object.hasOwn(scenarios, id) && scenarioId.test(id));
  const scope = ci ? selection(files, requestedStress, process.env.PERF_MANUAL === 'true') : {
    groups: requestedStress ? [...standardGroups, 'migration'] as Group[] : standardGroups,
    stress: requestedStress
  };
  const relevant = selected ?? scope.groups;
  const { stress } = scope;
  const repo = ci ? process.env.GITHUB_REPOSITORY ?? '' : 'local/pioneer';
  const report: Report = {
    version, spec: fingerprint(root), run: { base, head, merge, repository: repo,
      pr: ci ? Number(process.env.PERF_PR) : 0, id: ci ? Number(process.env.GITHUB_RUN_ID) : 0, attempt: ci ? Number(process.env.GITHUB_RUN_ATTEMPT) : 1,
      trusted: ci ? process.env.PERF_TRUSTED ?? '' : merge },
    groups: relevant, stress, bootstrap: !compared,
    proposed: contractChanged ? [...new Set(['benchmark-contract', ...additions])].slice(0, 50) : []
  };
  const output = resolve(values.output ?? relativeReport);
  async function save() {
    const raw = Buffer.from(JSON.stringify(report) + '\n');
    parseReport(raw);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, raw);
    const analysis = analyze(report);
    await json(join(dirname(output), 'comparison.json'), analysis);
    console.log(`Pioneer performance: ${analysis.status} (${analysis.rows.length} scenario/size pairs). ${output}`);
    return analysis;
  }
  if (ci) await save(); // Preserve the pinned tuple even if installation never finishes.
  if (ci && relevant.length > 0) {
    // Pull once before either revision so a cold runner's image download
    // doesn't consume the dependency installation budget for Base alone.
    const imageIsLocal = spawnSync('docker', ['image', 'inspect', dockerImage], { stdio: 'ignore' }).status === 0;
    const outcome = imageIsLocal ? 'ok' : await command('docker', ['pull', dockerImage], root, 300_000);
    if (outcome !== 'ok') {
      report.base = { ...emptySide(), issue: outcome === 'timeout' ? 'timeout' : 'setup' };
      await save();
      process.exitCode = 1;
      return;
    }
  }
  if (relevant.length > 0) {
    if (!compared) {
      const temp = await mkdtemp(join(tmpdir(), 'pioneer-sample-'));
      try {
        const sampleFile = join(temp, 'sample.json');
        const result = await command(process.execPath, [entry, '--sample', '--groups', relevant.join(','), '--output', sampleFile, ...(stress ? ['--stress'] : [])], root, 510_000);
        report.candidate = validateSide(JSON.parse(await readFile(sampleFile, 'utf8').catch(() => JSON.stringify(emptySide()))));
        if (result !== 'ok') report.candidate.issue = result === 'timeout' ? 'timeout' : 'setup';
      } finally { await rm(temp, { recursive: true, force: true }); }
    } else {
      const tmp = await mkdtemp(join(tmpdir(), 'pioneer-ab-'));
      try {
        report.base = await runSide(source, base, join(tmp, 'base'), relevant, stress, ci);
        await save();
        report.candidate = await runSide(source, merge, join(tmp, 'candidate'), relevant, stress, ci);
      } finally { await rm(tmp, { recursive: true, force: true }); }
    }
  }

  const analysis = await save();
  if (analysis.counts.failed || report.base?.issue || report.candidate?.issue || analysis.issues.some((issue) => issue.includes('negative controls'))) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
