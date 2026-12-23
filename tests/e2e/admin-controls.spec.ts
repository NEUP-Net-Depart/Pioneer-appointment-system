import type { RoleGrant } from '../../shared/staff-types.ts';
import { NEU_COLLEGES } from '../../shared/neu-colleges.ts';
import { present } from '../helpers/present.ts';
import { test, expect } from './support/fixtures.ts';
import { chooseOption, loginStaff, staffPage, dutyPage } from './support/staff.ts';

test('restored workspace only uses preferences for the signed-in account and permitted pages', async ({ page }) => {
  await loginStaff(page, '20261003');
  for (const view of ['duties', 'permissions']) {
    await page.evaluate(view => {
      const saved = JSON.parse(sessionStorage.getItem('staff-workspace')!);
      if (view === 'duties') saved.scope = 'other-account';
      sessionStorage.setItem('staff-workspace', JSON.stringify({ ...saved, page: view }));
    }, view);
    await page.reload();
    await expect(page.getByRole('main')).toHaveAttribute('data-route', 'workbench');
    await expect(page.locator('.today-work-window')).toBeVisible();
  }
});

test('a renewed authorization scope never replays the former member search', async ({ page }) => {
  await loginStaff(page);
  const people = await staffPage(page, '人员管理');
  const search = people.getByRole('searchbox', { name: '搜索成员' });
  const searched = page.waitForRequest(request => new URL(request.url()).searchParams.get('q') === '旧范围');
  await search.fill('旧范围');
  await searched;
  await page.route('**/api/auth/me', async route => {
    const response = await route.fetch();
    const profile = await response.json();
    await route.fulfill({ response, json: { ...profile, authVersion: profile.authVersion + 1 } });
  });
  const queries: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/members') queries.push(url.searchParams.get('q') || '');
  });
  await page.reload();
  await expect(page.getByRole('main')).toHaveAttribute('data-route', 'workbench');
  await staffPage(page, '人员管理');
  await expect(search).toHaveValue('');
  await expect.poll(() => queries).toEqual(['']);
});

test('reloading keeps member and activation searches separate and logout clears both', async ({ page }) => {
  await loginStaff(page);
  const people = await staffPage(page, '人员管理');
  const memberSearch = people.getByRole('searchbox', { name: '搜索成员' });
  const status = people.getByRole('combobox', { name: '筛选人员状态' });
  await chooseOption(page, status, 'enabled');
  await memberSearch.fill('硬件部');
  await people.getByRole('button', { name: '激活审核', exact: true }).click();
  await people.getByRole('button', { name: '已处理', exact: true }).click();
  const reviews = people.getByRole('searchbox', { name: '查找申请' });
  await reviews.fill('202610');
  await page.reload();
  await expect(reviews).toHaveValue('202610');
  await expect(people.getByRole('button', { name: '已处理', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await people.getByRole('button', { name: '人员列表', exact: true }).click();
  await expect(memberSearch).toHaveValue('硬件部');
  await expect(status).toHaveText('正常');
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await expect(page.locator('#login-id')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('staff-workspace'))).toBeNull();
});

test('filters retain focus and selection', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await loginStaff(page);
  const records = await staffPage(page, '预约记录');
  const trigger = records
    .locator('.records-filter-actions')
    .getByRole('button', { name: '筛选预约时段', exact: true });
  await trigger.click();
  const filter = page.getByRole('dialog', { name: '预约时段筛选', exact: true });
  const choice = filter.getByRole('button').nth(1);
  const timeSlot = await choice.textContent();
  await choice.click();
  await expect(filter).toBeHidden();
  await expect(trigger).toHaveText(present(timeSlot));
  await expect(trigger).toBeFocused();
});

test('daily attendance restores explicit selections only within the same Beijing day', async ({ page }) => {
  await loginStaff(page);
  const today = await dutyPage(page, '今日值班');
  const day = today.getByLabel('值班日期');
  await expect(day).toHaveValue('2026-10-15');
  await page.clock.setFixedTime(new Date('2026-10-15T16:01:00Z'));
  await page.reload();
  await expect(day).toHaveValue('2026-10-16');
  await day.fill('2026-10-12');
  await page.reload();
  await expect(day).toHaveValue('2026-10-12');
  await page.clock.setFixedTime(new Date('2026-10-16T16:01:00Z'));
  await page.reload();
  await expect(day).toHaveValue('2026-10-17');
  await today.getByRole('button', { name: '补录其他人员', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '补记漏签' })).toContainText('2026-10-17');
});

test('daily attendance follows midnight but never moves an open backfill to another day', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-15T15:59:58Z'));
  await loginStaff(page);
  const today = await dutyPage(page, '今日值班');
  const day = today.getByLabel('值班日期');
  await expect(day).toHaveValue('2026-10-15');
  await page.clock.setFixedTime(new Date('2026-10-15T16:00:01Z'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(day).toHaveValue('2026-10-16');
  await today.getByRole('button', { name: '补录其他人员', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '补记漏签' });
  await expect(dialog).toContainText('2026-10-16');
  await page.clock.setFixedTime(new Date('2026-10-16T16:00:01Z'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(dialog).toContainText('2026-10-16');
  await page.keyboard.press('Escape');
  await expect(day).toHaveValue('2026-10-17');
});

test('desktop refresh is visible without hover and browser reload keeps the statistics scope', async ({ page }) => {
  await loginStaff(page);
  const statistics = await staffPage(page, '统计分析');
  const entry = page.locator('.field-sidebar [aria-current="page"]');
  const campus = statistics.getByRole('combobox', { name: '服务校区', exact: true });
  await chooseOption(page, campus, '浑南');
  const day = statistics.getByRole('textbox', { name: '查看单日', exact: true });
  await day.fill('2026-10-12');
  await page.mouse.move(650, 400);
  await page.reload();
  await expect(day).toHaveValue('2026-10-12');
  await expect(campus).toHaveText('浑南');
  await expect(entry).not.toBeFocused();
  await expect(entry).not.toContainText('刷新');
  const timestamp = statistics.getByRole('button', { name: /^更新当前数据/ });
  await expect(timestamp).toHaveText('更新于 10:00');
  await page.context().setOffline(true);
  await timestamp.click();
  await expect(page.locator('#toast.show')).toContainText('当前离线');
  await page.context().setOffline(false);
  const query = page.waitForRequest(request => request.url().includes('/api/stats/summary?'));
  await timestamp.click();
  const params = new URL((await query).url()).searchParams;
  expect(params.get('campus')).toBe('浑南');
  expect(params.get('day')).toBe('2026-10-12');
  await expect(page.locator('#toast.show')).toHaveText('更新完成');
});

test('an old refresh cannot report success for a newly selected statistics scope', async ({
  page
}) => {
  let hold = false;
  const { promise: gate, resolve: release } = Promise.withResolvers<void>();
  let delayed = false;
  await page.route('**/api/stats/summary?*', async (route) => {
    const day = new URL(route.request().url()).searchParams.get('day');
    if (hold && !day) {
      delayed = true;
      await gate;
    }
    await route.fulfill({
      json: {
        total: day ? 2 : 1,
        completed: 0,
        cancelled: 0,
        expired: 0,
        repairSuccessRate: 0,
        linkedRepairs: 0,
        completionRate: 0,
        daily: {},
        faults: {},
        campuses: {},
        technicians: {}
      }
    });
  });
  await loginStaff(page);
  const statistics = await staffPage(page, '统计分析');
  const total = statistics.getByRole('article').filter({ hasText: '预约总数' }).locator('strong');
  await expect(total).toContainText('1');
  hold = true;
  await staffPage(page, '统计分析');
  try {
    await expect.poll(() => delayed).toBe(true);
    await expect(statistics.locator('.workspace-refresh-progress')).toBeVisible();
    await statistics.getByRole('textbox', { name: '查看单日', exact: true }).fill('2026-10-12');
    await expect(statistics.locator('.workspace-refresh-progress')).toHaveCount(0);
    await expect(total).toContainText('2');
  } finally {
    release();
  }
  await expect(statistics.locator('.workspace-refresh-progress')).toHaveCount(0);
  await expect(page.locator('#toast')).not.toHaveText('更新完成');
});

test('searchable choices stay usable inside member dialogs and return focus', async ({ page }) => {
  await loginStaff(page);
  const people = await staffPage(page, '人员管理');
  await people.getByRole('button', { name: '新增人员', exact: true }).click();
  const create = page.getByRole('dialog', { name: '新增人员', exact: true });
  const college = create.getByRole('combobox', { name: '学院', exact: true });
  await college.click();
  const search = page.getByRole('searchbox', { name: '搜索学院', exact: true });
  await expect(search).toBeFocused();
  const options = page.getByRole('listbox').getByRole('option');
  expect(await options.evaluateAll((items) => items.map((item) => item.dataset.value))).toEqual([
    '', ...NEU_COLLEGES
  ]);
  await search.fill('计算机');
  await page.getByRole('option', { name: /计算机科学与工程学院/ }).click();
  await expect(college).toHaveText('计算机科学与工程学院');
  await expect(college).toBeFocused();
  await college.click();
  await page.keyboard.press('Escape');
  await expect(create).toBeVisible();
  await expect(college).toBeFocused();
  await expect(page.getByRole('listbox')).toHaveCount(0);
});

test('campus belongs to each duty task and the weekly export inherits the report scope', async ({
  page
}) => {
  await loginStaff(page);
  const today = await dutyPage(page, '今日值班');
  await today
    .getByRole('group', { name: '考勤校区', exact: true })
    .getByRole('button', { name: '南湖', exact: true })
    .click();
  const planner = await dutyPage(page, '安排下周');
  await planner
    .getByRole('group', { name: '排班校区', exact: true })
    .getByRole('button', { name: '浑南', exact: true })
    .click();
  await dutyPage(page, '今日值班');
  await expect(
    today
      .getByRole('group', { name: '考勤校区', exact: true })
      .getByRole('button', { name: '南湖', exact: true })
  ).toHaveAttribute('aria-pressed', 'true');
  const reports = await dutyPage(page, '统计与历史');
  const scope = reports.getByRole('group', { name: '报表校区', exact: true });
  await expect(scope.getByRole('button', { name: '南湖', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await scope.getByRole('button', { name: '全部授权校区', exact: true }).click();
  await expect(scope.getByRole('button', { name: '全部授权校区', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await reports.getByRole('button', { name: '选择报表月份', exact: true }).click();
  await page
    .getByRole('dialog', { name: '选择报表月份', exact: true })
    .getByRole('button', { name: '10月', exact: true })
    .click();
  await expect(reports.getByRole('textbox', { name: '月份', exact: true })).toHaveValue('2026-10');
  await reports
    .getByRole('group', { name: '报表校区', exact: true })
    .getByRole('button', { name: '浑南', exact: true })
    .click();
  await page.reload();
  await expect(reports).toBeVisible();
  await expect(reports.getByRole('textbox', { name: '月份', exact: true })).toHaveValue('2026-10');
  await expect(scope.getByRole('button', { name: '浑南', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await reports.getByRole('button', { name: '按周核算与导出', exact: true }).click();
  const weekly = page.getByRole('dialog', { name: '按周核算并导出考勤', exact: true });
  await expect(weekly.getByText('浑南', { exact: true })).toBeVisible();
  await expect(weekly.getByRole('combobox')).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 812 });
  const start = weekly.getByRole('textbox', { name: '开始工作周', exact: true });
  await start.fill('2026-10-19');
  await weekly.getByRole('button', { name: '选择开始工作周', exact: true }).click();
  const calendar = weekly.getByRole('dialog', { name: '选择开始工作周', exact: true });
  await calendar.locator('[data-day="2026-10-21"]').click();
  await expect(start).toHaveValue('2026-10-19');
  await weekly.getByRole('button', { name: '选择结束工作周', exact: true }).click();
  const end = weekly.getByRole('dialog', { name: '选择结束工作周', exact: true });
  await expect(end.locator('[data-day="2026-10-12"]')).toBeDisabled();

});

test('configuration tasks retain their own campus when changing views', async ({ page }) => {
  await page.route('**/api/auth/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), homeCampus: '浑南' } });
  });
  await loginStaff(page);
  const configuration = await staffPage(page, '预约配置');
  const campus = configuration.getByRole('group', { name: '当前配置校区', exact: true });
  await expect(campus.getByRole('button', { name: '浑南校区', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await campus.getByRole('button', { name: '南湖校区', exact: true }).click();
  await configuration.getByRole('button', { name: '日期实际容量', exact: true }).click();
  await expect(campus.getByRole('button', { name: '浑南校区', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(configuration.getByRole('button', { name: /刷新/ })).toHaveCount(0);
  await configuration.getByRole('button', { name: '每周模板', exact: true }).click();
  await expect(campus.getByRole('button', { name: '南湖校区', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await configuration.getByRole('button', { name: '放号时间', exact: true }).click();
  await expect(campus.getByRole('button', { name: '浑南校区', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await campus.getByRole('button', { name: '南湖校区', exact: true }).click();
  await page.reload();
  const rules = configuration.getByRole('button', { name: '放号时间', exact: true });
  await expect(rules).toHaveAttribute('aria-pressed', 'true');
  await expect(campus.getByRole('button', { name: '南湖校区' })).toHaveAttribute('aria-pressed', 'true');
  const time = page.getByLabel('放号时间（北京时间）');
  await expect(time).toBeEnabled();
  await time.fill((await time.inputValue()) === '08:00' ? '09:00' : '08:00');
  await expect(rules).not.toHaveAttribute('title', '再次点击更新');
  const saved = page.waitForRequest(request => request.method() === 'PATCH' && request.url().endsWith('/api/booking-settings'));
  await configuration.getByRole('button', { name: '保存放号时间' }).click();
  expect((await saved).postDataJSON().campus).toBe('南湖');
  await expect(rules).toHaveAttribute('title', '再次点击更新');
  await configuration.getByRole('button', { name: '日期实际容量', exact: true }).click();
  await expect(campus.getByRole('button', { name: '浑南校区' })).toHaveAttribute('aria-pressed', 'true');
});

test('repeating the current section reports manual failure and successful retry', async ({ page }) => {
  await loginStaff(page);
  const configuration = await staffPage(page, '预约配置');
  const rules = configuration.getByRole('button', { name: '放号时间', exact: true });
  await rules.click();
  await expect(page.getByLabel('放号时间（北京时间）')).toBeEnabled();
  const timestamp = configuration.locator('.update-time time');
  await expect(timestamp).toBeVisible();
  const lastSuccess = await timestamp.getAttribute('datetime');
  const endpoint = '**/api/booking-settings/manage?*';
  await page.route(endpoint, route => route.fulfill({ status: 503, json: { error: '读取失败' } }));
  await rules.click();
  await expect(page.locator('#toast.show')).toHaveText('更新失败，请重试');
  await expect(timestamp).toHaveAttribute('datetime', present(lastSuccess));
  await page.unroute(endpoint);
  await configuration.getByRole('button', { name: '重试更新' }).click();
  await expect(page.locator('#toast.show')).toHaveText('更新完成');
  await expect(configuration.getByRole('button', { name: '重试更新' })).toHaveCount(0);
  await expect(timestamp).not.toHaveAttribute('datetime', present(lastSuccess));
});

test('Sunday ends the Monday-based duty week and calendar selections use its Monday identifier', async ({ page }) => {
  await loginStaff(page);
  const planner = await dutyPage(page, '安排下周');
  const week = planner.getByRole('textbox', { name: '所在周', exact: true });
  await week.fill('2026-11-15');
  await planner.getByRole('button', { name: '选择所在周', exact: true }).click();
  const calendar = page.getByRole('dialog', { name: '选择所在周', exact: true });
  await expect(calendar.locator('.workspace-calendar-weekdays > span').first()).toHaveText('一');
  await expect(calendar.locator('[data-day="2026-11-09"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(calendar.locator('[data-day="2026-11-15"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(calendar.locator('[data-day="2026-11-16"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(calendar.locator('[data-day="2026-11-22"]')).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  const response = page.waitForResponse(
    (response) =>
      response.url().includes('/api/rosters/campus-week') &&
      new URL(response.url()).searchParams.get('weekStart') === '2026-11-16'
  );
  await calendar.locator('[data-day="2026-11-22"]').click();
  expect((await response).ok()).toBe(true);
  await expect(week).toHaveValue('2026-11-16');
});

test('single-campus reports offer only their authorized campus', async ({ page }) => {
  await loginStaff(page, '20261001');
  const reports = await dutyPage(page, '统计与历史');
  await expect(reports.getByLabel('报表校区', { exact: true })).toHaveText('南湖');
  await expect(reports.getByRole('button', { name: '浑南', exact: true })).toHaveCount(0);
  await reports.getByRole('button', { name: '按周核算与导出', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('南湖', { exact: true })).toBeVisible();
});

test('permission condition choices distinguish unrestricted and independent membership', async ({
  page
}) => {
  const role = {
    id: 'role-ui-test',
    name: '界面测试角色',
    revision: 0,
    grants: [
      {
        permissionCode: 'statistics.read',
        effect: 'allow',
        conditions: [{ code: 'activeDepartmentMembership', parameters: { isPrimary: true } }]
      }
    ]
  };
  const writes: { grants: RoleGrant[] }[] = [];
  await page.route('**/api/permissions', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            code: 'statistics.read',
            name: '统计读取',
            description: '查看统计',
            delegable: true,
            conditionKinds: []
          }
        ],
        conditionProviders: [
          {
            code: 'activeDepartmentMembership',
            description: '有效任职',
            parameterSchema: { properties: { isPrimary: { type: 'boolean' } } }
          }
        ]
      }
    })
  );
  await page.route('**/api/roles', (route) => route.fulfill({ json: { items: [role] } }));
  await page.route('**/api/roles/role-ui-test', async (route) => {
    const body: (typeof writes)[number] = route.request().postDataJSON();
    writes.push(body);
    await route.fulfill({ json: { ...role, revision: writes.length, grants: body.grants } });
  });
  await loginStaff(page);
  const permissions = await staffPage(page, '系统权限');
  await permissions.getByText('范围、条件与有效期', { exact: true }).click();
  const scope = permissions.getByRole('combobox', { name: '任职范围', exact: true });
  await expect(scope).toHaveText('正式部门任职');
  await chooseOption(page, scope, '');
  await permissions.getByRole('button', { name: '保存权限', exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].grants[0].conditions[0].parameters).toEqual({});
  await chooseOption(page, scope, 'false');
  await permissions.getByRole('button', { name: '保存权限', exact: true }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1].grants[0].conditions[0].parameters).toEqual({ isPrimary: false });
});
