import { test, expect } from './support/fixtures.ts';
import { loginStaff, staffPage } from './support/staff.ts';

test('overview and quick filters share date, campus, time and status on desktop and mobile', async ({
  page
}) => {
  await loginStaff(page);
  await staffPage(page, '预约记录');
  const top = page.locator('.records-overview-disclosure');
  const slot = top.locator('.records-campus').first().locator('.records-slot').first();
  const panel = page.getByRole('region', { name: '预约查询' });
  const quick = panel.getByRole('group', { name: '当前筛选条件' });
  const dates = page.getByRole('dialog', { name: '预约日期' });
  await expect(quick.getByRole('button')).toHaveCount(3);
  await expect(quick.getByRole('button', { name: '筛选', exact: true })).toHaveCount(0);
  await slot.getByRole('button', { name: /待接收/ }).click();
  await expect(panel.getByRole('button', { name: '待接单' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(quick.getByRole('button', { name: '筛选预约时段' })).toHaveText('19:00–19:30');
  await quick.getByRole('button', { name: /当期 ·/ }).click();
  await dates.getByRole('button', { name: '10/19 周一' }).click();
  await panel.getByRole('button', { name: '维修中' }).click();
  await expect(top.getByRole('button', { name: '10/19 周一' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(slot.getByRole('button', { name: /维修中/ })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await quick.getByRole('button', { name: '10/19 周一' }).click();
  await expect(dates.getByRole('button', { name: '10/19 周一' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await dates.getByRole('button', { name: '不限日期' }).click();
  await expect(top).toContainText('不限日期');
  await panel.getByRole('button', { name: '全部日期' }).click();
  await page.getByRole('dialog', { name: '预约日期' }).getByText('10/19 周一').click();
  await expect(top.getByRole('button', { name: '10/19 周一' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await quick.getByRole('button', { name: '10/19 周一' }).click();
  await dates.getByRole('textbox').fill('2026-09-10');
  await expect(top.getByRole('button', { name: '09/10 周四' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(slot.getByRole('button', { name: /维修中/ })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await panel.getByRole('button', { name: '重置' }).click();
  await expect(quick.getByRole('button', { name: /当期 ·/ })).toBeVisible();
});

test('record search restores browsing filters and exposes one date preset entry', async ({
  page
}) => {
  await page.route('**/api/auth/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), homeCampus: '浑南' } });
  });
  await loginStaff(page);
  await staffPage(page, '预约记录');
  const panel = page.getByRole('region', { name: '预约查询', exact: true });
  const campus = panel.getByRole('button', { name: '筛选校区' });
  await expect(campus).toContainText('浑南');
  await panel.getByRole('button', { name: /当期 ·/ }).click();
  await page.getByRole('button', { name: '不限日期', exact: true }).click();
  await expect(panel.getByRole('button', { name: '全部日期', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: '本周预约', exact: true })).toHaveCount(0);
  await panel.getByRole('button', { name: '维修中', exact: true }).click();
  const search = panel.getByRole('searchbox', { name: '查找预约' });
  await search.fill('202610');
  await expect(panel.getByRole('button', { name: '全部', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(search).toHaveValue('202610');
  await expect(campus).toHaveText('全部校区');
  await page.reload();
  await expect(search).toHaveValue('202610');
  await expect(campus).toHaveText('全部校区');
  await search.fill('');
  await expect(campus).toContainText('浑南');
  await expect(panel.getByRole('button', { name: '全部日期', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: '维修中', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  const more = panel.getByRole('button', { name: '更多预约状态', exact: true });
  if (await more.isVisible()) {
    await more.click();
    await page
      .getByRole('dialog', { name: '状态筛选' })
      .getByRole('button', { name: /已取消/ })
      .click();
    await expect(page.getByRole('dialog', { name: '状态筛选' })).toHaveCount(0);
    await expect(more).toHaveAttribute('aria-pressed', 'true');
  } else {
    await panel.getByRole('button', { name: '已取消', exact: true }).click();
    await expect(panel.getByRole('button', { name: '已取消', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  }
  await panel.getByRole('button', { name: '筛选预约时段' }).click();
  const slots = page.getByRole('dialog', { name: '预约时段筛选' });
  await slots.getByRole('button').nth(1).click();
  await expect(slots).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '筛选预约时段' })).toHaveText('19:00–19:30');
  await panel.getByRole('button', { name: '全部日期', exact: true }).click();
  await page.getByRole('button', { name: '本周预约', exact: true }).click();
  await expect(panel.getByRole('button', { name: '筛选预约时段' })).toHaveText('19:00–19:30');
  await panel.getByRole('button', { name: '筛选预约时段' }).click();
  await search.click();
  await expect(slots).toHaveCount(0);
  await panel.getByRole('button', { name: '重置', exact: true }).click();
  await expect(campus).toContainText('浑南');
  await expect(panel.getByRole('button', { name: /当期 ·/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: '全部', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
});

test('desktop sorting replaces the previous field and mobile has no sorting controls', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginStaff(page);
  await staffPage(page, '预约记录');
  const panel = page.getByRole('region', { name: '预约查询', exact: true });
  await panel.getByRole('button', { name: /预约时间，未排序/ }).click();
  await panel.getByRole('button', { name: /校区，未排序/ }).click();
  await expect(panel.locator('th[aria-sort="ascending"]')).toHaveCount(1);
  await expect(panel.getByRole('button', { name: /预约时间，未排序/ })).toBeVisible();
  await panel.getByRole('button', { name: /校区.*点击降序/ }).click();
  await expect(panel.locator('th[aria-sort="descending"]')).toHaveCount(1);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(panel.locator('.record-sort:visible')).toHaveCount(0);
  await expect(page.getByLabel('排序与优先级', { exact: true })).toHaveCount(0);
});

test('choosing an overview parent clears its child filters while retaining campus', async ({
  page
}) => {
  await loginStaff(page);
  await staffPage(page, '预约记录');
  const panel = page.getByRole('region', { name: '预约查询', exact: true });
  await panel.getByRole('button', { name: /当期 ·/ }).waitFor();
  const campus = page.locator('.records-campus').first();
  const slot = campus.locator('.records-slot').first();
  await slot.getByRole('button', { name: /待接收/ }).click();
  const time = panel.getByRole('button', { name: '筛选预约时段' });
  const location = panel.getByRole('button', { name: '筛选校区' });
  const all = panel.getByRole('button', { name: '全部', exact: true });
  const booked = panel.getByRole('button', { name: '待接单', exact: true });
  await expect(time).toHaveText('19:00–19:30');
  await expect(booked).toHaveAttribute('aria-pressed', 'true');
  await location.click();
  await page.getByRole('dialog', { name: '校区筛选' }).getByText('全部校区').click();
  await expect(location).toHaveText('全部校区');
  await expect(time).toHaveText('19:00–19:30');
  await expect(booked).toHaveAttribute('aria-pressed', 'true');
  await campus.locator('h3 button').click();
  const selectedCampus = await location.innerText();
  await expect(campus.locator('h3 button')).toHaveText(selectedCampus + '校区');
  await expect(time).toHaveText('全部时段');
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await slot.getByRole('button', { name: /待接收/ }).click();
  await slot.locator('.records-slot-main').click();
  await expect(time).toHaveText('19:00–19:30');
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.records-periods button').first().click();
  await expect(location).toHaveText(selectedCampus);
  await expect(time).toHaveText('全部时段');
});
