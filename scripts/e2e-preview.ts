import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, writeFile, readFile, rm, cp, appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { root, config } from './cli.ts';
import { hashPassword } from '../src/lib/passwords.ts';
import { dateKey } from '../shared/time.ts';
import { workflowSeed, WORKFLOW_TIME, STAFF_PASSWORD } from '../tests/fixtures/workflow-seed.ts';

const cli = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
const localEnv: NodeJS.ProcessEnv = { ...process.env, WRANGLER_SEND_METRICS: 'false', BROWSER: 'none' };
delete localEnv.CLOUDFLARE_API_TOKEN;
delete localEnv.CLOUDFLARE_ACCOUNT_ID;
const temporaryDirectory = () => resolve(root, '.wrangler', 'e2e-' + randomUUID());
const remove = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

// Prepare a closed database once. Tests copy this state before starting their own
// Worker, so cookies, rate limits, rosters and attachments never cross test cases.
export async function preparePreview({ serve = false, profile }: {
  serve?: boolean; profile?: { time: string; seed: string; profiler: string };
} = {}) {
  const dir = temporaryDirectory();
  const rootPassword = serve ? STAFF_PASSWORD : randomBytes(24).toString('base64url');
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(
      resolve(dir, 'package.json'),
      JSON.stringify({ private: true, type: 'module' })
    );
    for (const area of ['functions', 'src', 'shared', 'dist'])
      await cp(resolve(root, area), resolve(dir, area), {
        recursive: true,
        mode: constants.COPYFILE_FICLONE
      });
    if (!serve) {
      const clock = `const RealDate = Date; globalThis.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : [${Date.parse(profile?.time ?? WORKFLOW_TIME)}])); }
        static now() { return ${Date.parse(profile?.time ?? WORKFLOW_TIME)}; }
      };`;
      const entry = resolve(dir, 'functions/api/[[path]].ts');
      await writeFile(resolve(dir, 'functions/e2e-clock.js'), clock);
      let source = await readFile(entry, 'utf8');
      if (profile) {
        if (!source.includes('export const onRequest:')) throw new Error('Unsupported Pages API entry for profiling');
        await cp(profile.profiler, resolve(dir, 'functions/e2e-sql-profile.ts'));
        source = `import { sqlProfiler } from '../e2e-sql-profile.ts';
${source.replace('export const onRequest:', 'const application:')}
export const onRequest: typeof application = async (context) => {
  const profiler = sqlProfiler(context.env.DB);
  const response = await application({ ...context, env: { ...context.env, DB: profiler.db } });
  const headers = new Headers(response.headers);
  headers.delete('X-Pioneer-Local-Profile');
  try { headers.set('X-Pioneer-Local-Profile', JSON.stringify(profiler.snapshot())); }
  catch { /* Missing metadata must reach the benchmark as a failure. */ }
  return new Response(response.body, { status: response.status, headers });
};`;
      }
      await writeFile(entry, "import '../e2e-clock.js';\n" + source);
    }
    const cfg = await config();
    const bindings = {
      vars: profile ? { TELEMETRY_ENABLED: 'false' } : { ...cfg.env.preview.vars },
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'pioneer-local-e2e',
          database_id: '00000000-0000-4000-8000-000000000001',
          migrations_dir: resolve(root, 'migrations')
        }
      ],
      r2_buckets: [{ binding: 'ATTACHMENTS', bucket_name: 'pioneer-local-e2e' }]
    };
    await writeFile(
      resolve(dir, 'wrangler.jsonc'),
      JSON.stringify({
        name: cfg.name,
        pages_build_output_dir: resolve(dir, 'dist'),
        compatibility_date: cfg.compatibility_date,
        compatibility_flags: cfg.compatibility_flags,
        ...bindings,
        env: { preview: bindings }
      })
    );
    const vars = `JWT_SECRET=${randomBytes(48).toString('base64url')}\nPII_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}\nROOT001_PASSWORD=${rootPassword}\nWARRANTY_CAPTCHA_ORIGIN=${process.env.WARRANTY_CAPTCHA_ORIGIN}\n`;
    await writeFile(resolve(dir, '.dev.vars'), vars, { mode: 0o600 });
    await writeFile(resolve(dir, '.dev.vars.preview'), vars, { mode: 0o600 });
    const command = (args: string[]) => {
      const result = spawnSync(process.execPath, [cli, ...args, '--env', 'preview'], {
        cwd: dir,
        env: localEnv,
        // Wrangler prints the full migration table after every applied migration.
        maxBuffer: 8 * 1024 * 1024,
        encoding: 'utf8'
      });
      if (result.error || result.status !== 0)
        throw result.error || new Error(`Local Wrangler failed: ${result.stderr.slice(-1500)}`);
    };
    const state = resolve(dir, 'state'),
      sql = resolve(dir, 'seed.sql');
    const instant = serve ? new Date() : new Date(profile?.time ?? WORKFLOW_TIME);
    command(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state]);
    await writeFile(
      sql,
      `INSERT INTO staff_accounts(account,name,role,home_campus,protected,password_hash,created_at) VALUES ('root001','预览负责人','superadmin','南湖',1,'${hashPassword(rootPassword)}','${instant.toISOString()}'); INSERT INTO staff_campus_grants VALUES ('root001','南湖'),('root001','浑南'); INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,created_at) VALUES('test-root-hardware','member-root001','dept-hardware','member','primary',1,'2026-01-01','${instant.toISOString()}');\n` +
        workflowSeed(dateKey(instant)) + '\n' + (profile?.seed ?? ''),
      { mode: 0o600 }
    );
    command(['d1', 'execute', 'DB', '--local', '--persist-to', state, '--file', sql]);
    await rm(sql);
    return { dir, rootPassword, close: () => remove(dir) };
  } catch (error) {
    await remove(dir);
    throw error;
  }
}

export async function startPreview(template: string, { time = WORKFLOW_TIME } = {}) {
  const dir = temporaryDirectory();
  let server: ChildProcessByStdio<null, Readable, Readable> | undefined;
  const close = async () => {
    const child = server;
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill('SIGTERM');
      });
    }
    await remove(dir);
  };
  try {
    await cp(template, dir, { recursive: true, mode: constants.COPYFILE_FICLONE });
    if (time !== WORKFLOW_TIME) {
      const timestamp = Date.parse(time);
      if (!Number.isFinite(timestamp)) throw new Error('Invalid preview clock');
      await writeFile(resolve(dir, 'functions/e2e-clock.js'), `const RealDate = Date; globalThis.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : [${timestamp}])); }
        static now() { return ${timestamp}; }
      };`);
    }
    const cfg = JSON.parse(await readFile(resolve(dir, 'wrangler.jsonc'), 'utf8'));
    cfg.pages_build_output_dir = resolve(dir, 'dist');
    await writeFile(resolve(dir, 'wrangler.jsonc'), JSON.stringify(cfg));
    let port;
    for (let attempt = 0; attempt < 20 && !port; attempt++) {
      const probe = createServer((_, response) => {
        response.setHeader('Connection', 'close');
        response.end('ready');
      });
      await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
      const address = probe.address();
      if (!address || typeof address === 'string') throw new Error('Preview requires a TCP address');
      const candidate = address.port;
      try {
        const response = await fetch(`http://127.0.0.1:${candidate}`, { signal: AbortSignal.timeout(1000) });
        if (response.ok) port = candidate;
      } catch {
        port = undefined;
      } finally {
        await new Promise<void>((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
      }
    }
    if (!port) throw new Error('No browser-accessible local Preview port available');
    const baseURL = `http://127.0.0.1:${port}`;
    // Register only the concrete origins of running local previews. The shared
    // verifier reads this append-only file across parallel Playwright workers.
    if (process.env.E2E_VERIFIER_PARENTS)
      await appendFile(process.env.E2E_VERIFIER_PARENTS, baseURL + '\n');
    const vars = await readFile(resolve(dir, '.dev.vars'), 'utf8');
    const secrets = vars
      .trim()
      .split('\n')
      .map((line) => line.slice(line.indexOf('=') + 1));
    let diagnostics = '',
      startupError;
    const record = (chunk: Buffer) => {
      let value = chunk.toString();
      for (const secret of secrets) value = value.replaceAll(secret, '[redacted]');
      diagnostics = (diagnostics + value).slice(-4000);
    };
    server = spawn(
      process.execPath,
      [
        cli,
        'pages',
        'dev',
        resolve(dir, 'dist'),
        '--persist-to',
        resolve(dir, 'state'),
        '--ip',
        '127.0.0.1',
        '--port',
        String(port),
        '--inspector-port',
        '0'
      ],
      { cwd: dir, env: localEnv, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    server.stdout.on('data', record);
    server.stderr.on('data', record);
    server.on('error', (error) => {
      startupError = error;
    });
    for (let n = 0; n < 120; n++) {
      if (startupError) throw startupError;
      if (server.exitCode !== null)
        throw new Error('Local Preview exited before readiness:\n' + diagnostics);
      try {
        const response = await fetch(baseURL + '/api/health', {
          signal: AbortSignal.timeout(1000)
        });
        if (response.ok) return { dir, baseURL, close };
      } catch {
        /* starting */
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error('Local Preview did not become ready:\n' + diagnostics);
  } catch (error) {
    await close();
    throw error;
  }
}
