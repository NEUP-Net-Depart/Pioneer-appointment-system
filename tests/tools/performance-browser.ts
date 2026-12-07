import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect, type BrowserContext, type Page, type Request } from '@playwright/test';
import { preparePreview, startPreview } from '../../scripts/e2e-preview.ts';
import { addDays, weekRange } from '../../shared/time.ts';
import { loginStaff, staffPage, dutyPage, publishDuty } from '../e2e/support/staff.ts';
import { browserClock, windowMs, matrix, type ApiCount, type Side, type Result } from './performance-spec.ts';

const today = browserClock.slice(0, 10);
const bookingRows = 42;
const seed = `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<${bookingRows})
  INSERT INTO appointments(id,student_id,name,campus,social,device_type,brand,device_model,warranty,fault_type,date,time_slot,
    status,outcome,source,expires_at,created_at,agreement_at,agreement_version,access_token_hash,credential_rotated_at)
  SELECT 'benchmark-'||x,printf('202690%02d',x),'预约测试','南湖','','笔记本','联想','','unknown','系统','${today}','19:00–19:30',
    'completed','unrepaired','onsite','${today}T13:15:00.000Z','${today}T01:00:00.000Z','${today}T01:00:00.000Z','fixture',printf('%064d',x),'${today}T01:00:00.000Z' FROM n;
  DELETE FROM appointment_contact_index_pending;`;
const sqlKeys = ['rowsRead', 'rowsWritten', 'statements', 'calls', 'sqlMs', 'd1Ms'] as const;
const apiFields = () => ({ requests: 0, repeats: 0, retries: 0, polls: 0, errors: 0, injected: 0, rowsRead: 0, rowsWritten: 0, statements: 0, calls: 0 });

function requests(context: BrowserContext, origin: string) {
  let metrics = { requests: 0, bytes: 0, rowsRead: 0, rowsWritten: 0, statements: 0, calls: 0, sqlMs: 0, d1Ms: 0 };
  let distribution: Record<string, ApiCount> = {};
  const seen = new Map<string, boolean>();
  const pending = new Map<Request, { route: ApiCount; key: string }>();
  const pages = new Map<Page, number>();
  let issue: Result['issue'];
  let changed = performance.now();
  function api(request: Request) {
    const url = new URL(request.url());
    return url.origin === origin && url.pathname.startsWith('/api/') ? url : null;
  }
  function pageNumber(request: Request) {
    const page = request.frame().page();
    if (!pages.has(page)) pages.set(page, pages.size);
    return pages.get(page);
  }
  context.on('request', (request) => {
    const url = api(request);
    if (!url) return;
    // Only route templates are retained. The per-tab exact query key lives in
    // memory long enough to recognize repeats and retries and is never exported.
    const pathname = url.pathname.replace(/(\/api\/(?:field\/appointments|appointments|members|users|attachments|rosters\/(?:covers|assignments))\/)([^/]+)/,
      (match: string, prefix: string, segment: string) => ['overview', 'counts', 'import', 'education-import'].includes(segment) ? match : `${prefix}:id`);
    const name = `${request.method()} ${pathname}`;
    const route = distribution[name] ??= apiFields();
    url.searchParams.sort();
    const key = `${pageNumber(request)} ${request.method()} ${url.pathname}${url.search}`;
    if (seen.has(key)) route.repeats++;
    if (seen.get(key)) route.retries++;
    if (request.headers()['x-telemetry-poll'] === '1') route.polls++;
    seen.set(key, false);
    route.requests++;
    metrics.requests++;
    changed = performance.now();
    pending.set(request, { route, key });
  });
  context.on('requestfinished', async (request) => {
    const entry = pending.get(request);
    if (!entry) return;
    const { route, key } = entry;
    try {
      const response = await request.response();
      assert.ok(response);
      if (response.status() >= 400) {
        route.errors++;
        seen.set(key, true);
      }
      if (response.headers()['x-pioneer-injected'] === 'retry-control') {
        route.injected++;
      } else {
        if (response.status() >= 400) issue = 'operation';
        const data = JSON.parse(response.headers()['x-pioneer-local-profile'] ?? 'null');
        if (!data || sqlKeys.some((key) => typeof data[key] !== 'number' || !Number.isFinite(data[key]) || data[key] < 0)) {
          issue = 'metadata';
          return;
        }
        for (const key of sqlKeys) metrics[key] += data[key];
        for (const key of ['rowsRead', 'rowsWritten', 'statements', 'calls'] as const) route[key] += data[key];
      }
      metrics.bytes += (await response.body()).length;
    } catch { issue = 'metadata'; }
    finally { pending.delete(request); changed = performance.now(); }
  });
  context.on('requestfailed', (request) => {
    const entry = pending.get(request);
    if (!entry) return;
    entry.route.errors++;
    // An aborted request still counts as a browser attempt, but cannot supply
    // D1 metadata. Deliberately drain between UI operations to avoid this case.
    issue = 'metadata';
    pending.delete(request);
    changed = performance.now();
  });
  async function drain(quiet = 30) {
    const deadline = performance.now() + 7000;
    while (pending.size || performance.now() - changed < quiet) {
      if (performance.now() > deadline) throw new Error('API requests did not settle');
      await delay(10);
    }
  }
  return {
    drain,
    reset() {
      assert.equal(pending.size, 0);
      if (issue) throw new Error('API setup failed');
      metrics = { requests: 0, bytes: 0, rowsRead: 0, rowsWritten: 0, statements: 0, calls: 0, sqlMs: 0, d1Ms: 0 };
      distribution = {};
      seen.clear();
    },
    finish(wallMs: number) { return { issue, sample: { ...metrics, wallMs, api: distribution } }; }
  };
}

async function hidden(page: Page, state: boolean) {
  // Chromium headless can keep every tab visible. Exercise the same visibility
  // event and state the application observes when an actual tab is hidden.
  await page.evaluate((hidden) => {
    Object.defineProperties(document, {
      hidden: { configurable: true, get: () => hidden },
      visibilityState: { configurable: true, get: () => hidden ? 'hidden' : 'visible' }
    });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  }, state);
}

async function measure(page: Page, id: string, rootPassword: string, meter: ReturnType<typeof requests>) {
  const context = page.context();
  const login = (target: Page) => loginStaff(target, 'root001', rootPassword);
  const wait = () => meter.drain();
  if (id === 'request.login') return login(page);
  if (id === 'request.student-calendar') {
    await page.goto('/');
    await page.locator('[data-campus="南湖"]').click();
    const date = page.locator(`#booking-days [data-date="${addDays(today, 1)}"]`);
    await expect(date).toBeEnabled();
    await wait();
    await date.click();
    await wait();
    await page.locator('[data-campus="浑南"]').click();
    await expect(page.locator('#booking-days button').first()).toBeEnabled();
    await wait();
    await page.locator(`#booking-days [data-date="${today}"]`).click();
    return;
  }
  await login(page);
  await wait();
  if (id === 'request.restore') {
    meter.reset();
    await page.reload();
    await expect(page.locator('.field-sidebar [aria-current="page"]')).toHaveCount(1);
    return;
  }
  if (id.endsWith('-10m')) {
    await staffPage(page, '今日工作');
    await wait();
    const second = id === 'request.tabs-10m' ? await context.newPage() : undefined;
    if (second) { await login(second); await staffPage(second, '今日工作'); await wait(); }
    await hidden(page, id === 'request.hidden-10m');
    if (second) await hidden(second, true);
    await wait();
    await context.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 500));
    await wait();
    meter.reset();
    for (let elapsed = 0; elapsed < windowMs; elapsed += 2500) {
      if (second && elapsed === windowMs / 2) { await hidden(page, true); await hidden(second, false); }
      await context.clock.runFor(2500);
      await meter.drain(0);
    }
    return;
  }
  meter.reset();
  if (id === 'request.staff-navigation') {
    await staffPage(page, '今日工作');
    await wait();
    await page.getByRole('button', { name: '切换校区，当前南湖', exact: true }).click();
    await expect(page.getByRole('button', { name: '切换校区，当前浑南', exact: true })).toBeVisible();
    await wait();
    await dutyPage(page, '今日值班');
    await wait();
    const people = await staffPage(page, '人员管理');
    await expect(people.getByRole('button', { name: '人员详情' }).first()).toBeEnabled();
    await wait();
    const records = await staffPage(page, '预约记录');
    const more = records.getByRole('button', { name: '加载更多预约' });
    await expect(more).toBeEnabled();
    await wait();
    const next = page.waitForResponse((response) => new URL(response.url()).searchParams.has('cursor'));
    await more.click();
    await next;
    await wait();
    await records.getByRole('button', { name: '维修中', exact: true }).click();
    await wait();
    const searched = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === '/api/appointments' && url.searchParams.get('q') === '20269001' && response.ok();
    });
    await records.getByRole('searchbox', { name: '查找预约' }).fill('20269001');
    assert.ok((await (await searched).json()).items.some(({ id }: { id: string }) => id === 'benchmark-1'));

  } else if (id === 'request.retry') {
    let injected = false;
    await page.route(/\/api\/members(?:\?|$)/, async (route) => {
      if (injected) return route.continue();
      injected = true;
      await route.fulfill({ status: 503, headers: { 'x-pioneer-injected': 'retry-control' }, json: { error: 'Transient local test response' } });
    });
    const people = await staffPage(page, '人员管理');
    await expect(people.getByRole('button', { name: '人员详情' }).first()).toBeEnabled();
    assert.equal(injected, true);
  } else if (id === 'request.attendance-refresh') {
    const weekStart = addDays(weekRange(today).start, -7);
    // Arrange a known staff member in history outside the measured UI session.
    await publishDuty(page, { weekStart });
    await wait();
    meter.reset();
    const history = await dutyPage(page, '统计与历史');
    await wait();
    await history.getByRole('button', { name: '考勤记录', exact: true }).click();
    await wait();
    await history.getByRole('button', { name: '查看周宁的个人考勤' }).click();
    const person = page.getByRole('dialog', { name: '周宁 · 个人考勤' });
    await expect(person).toBeVisible();
    await person.getByRole('textbox', { name: '个人考勤月份', exact: true }).fill(weekStart.slice(0, 7));
    await wait();
    await person.getByRole('button', { name: '补录', exact: true }).click();
    const calendar = person.getByRole('region', { name: '选择补录日期' });
    await calendar.getByRole('button', { name: `${weekStart.slice(0, 7)}-07`, exact: true }).click();
    await calendar.getByRole('button', { name: '补录 1 天' }).click();
    await expect(person.getByRole('status')).toHaveText('已补录 1 天');
  } else throw new Error('Unknown browser operation');
}

export async function collectBrowser(side: Side) {
  const template = await preparePreview({ profile: { time: browserClock, seed, profiler: fileURLToPath(new URL('../helpers/sql-profile.ts', import.meta.url)) } });
  try {
    const browser = await chromium.launch({ args: ['--disable-background-networking'] });
    try {
      side.versions.chromium = browser.version();
      side.datasets.browser = { counts: { accounts: 5, memberships: 8, appointments: bookingRows, attendance: 0, audits: 0 },
        hash: createHash('sha256').update(browserClock + seed).digest('hex') };
      for (const item of matrix(['request'], false)) {
        const result: Result = { id: item.id, size: 'browser', runs: [], queries: [] };
        side.results.push(result);
        for (let iteration = 0; iteration < item.repetitions; iteration++) {
          const preview = await startPreview(template.dir);
          try {
            const context = await browser.newContext({ baseURL: preview.baseURL, viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
            try {
              await context.route('**/*', (route) => new URL(route.request().url()).origin === preview.baseURL ? route.continue() : route.abort());
              await context.routeWebSocket('**/*', (socket) => socket.close());
              await context.clock.install({ time: new Date(browserClock) });
              const page = await context.newPage();
              page.setDefaultTimeout(7500);
              const meter = requests(context, preview.baseURL);
              const start = performance.now();
              await measure(page, item.id, template.rootPassword, meter);
              await meter.drain();
              const { issue, sample } = meter.finish(performance.now() - start);
              if (issue) { result.issue = issue; break; }
              result.runs.push(sample);
            } finally { await context.close(); }
          } catch (error) {
            // Playwright diagnostics can include input values; never export them.
            console.error(`${item.id}: ${error instanceof Error ? error.name : 'Error'}`);
            result.issue = error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'operation';
            break;
          } finally { await preview.close(); }
        }
      }
    } finally { await browser.close(); }
  } finally { await template.close(); }
}
