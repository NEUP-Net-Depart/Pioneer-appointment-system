import { test, expect } from './support/fixtures.ts';
import { chooseTime, fillDevice, goReview, sign } from './support/student.ts';

test.use({ hasTouch: true });

test('reloading after a disconnected submission recovers the original appointment', async ({
  page,
  context
}) => {
  await page.goto('/');
  await chooseTime(page);
  await fillDevice(page);
  await goReview(page);
  const createdIds = new Set<string>();
  await page.route('**/api/appointments', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const response = await route.fetch();
    expect(response.ok()).toBeTruthy();
    const first = createdIds.size === 0;
    const { id } = await response.json();
    createdIds.add(id);
    if (first) {
      await context.setOffline(true);
      await route.abort('failed');
    } else await route.fulfill({ response });
  });
  try {
    await page.getByRole('checkbox', { name: /我已阅读并同意/ }).check();
    await sign(page);
    await page.getByRole('button', { name: '确认并提交预约' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: '暂时无法确认预约是否创建' })
    ).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
  const [originalId] = createdIds;
  expect(originalId).toBeTruthy();
  await page.reload();
  const success = page.getByRole('region', { name: '预约成功' });
  await expect(success.getByText(originalId, { exact: true })).toBeVisible();
  await success.getByRole('button', { name: '我的预约', exact: true }).click();
  const appointment = page.getByRole('button', { name: /笔记本 · 联想/ });
  await expect(appointment).toHaveCount(1);
  const updated = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/appointments/' + originalId && response.ok()
  );
  await page.getByRole('button', { name: '我的预约', exact: true }).click();
  await updated;
  await expect(page.locator('#toast.show')).toHaveText('更新完成');
  if (await page.locator('html.pull-enabled').count()) {
    const pulled = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/appointments/' + originalId && response.ok()
    );
    const handled = await page.locator('#lookup-list h1').evaluate(heading => {
      window.scrollTo(0, 0);
      const backdrop = document.querySelector<HTMLElement>('.modal-backdrop[hidden]:has([aria-modal=true])');
      if (!backdrop) throw new Error('Expected a mounted hidden dialog');
      function pull() {
        return ['touchstart', 'touchmove', 'touchend'].map(type => {
          const event = new Event(type, { bubbles: true, cancelable: true });
          Object.defineProperty(event, 'touches', { value: [{ identifier: 1, clientX: 0, clientY: type === 'touchstart' ? 0 : 100 }] });
          return !heading.dispatchEvent(event);
        })[1];
      }
      backdrop.hidden = false;
      const blocked = pull();
      backdrop.hidden = true;
      return [blocked, pull()];
    });
    expect(handled).toEqual([false, true]);
    await pulled;
  }
  await expect(appointment).toHaveCount(1);
  await appointment.click();
  const updateTime = page.locator('#lookup-detail .update-time');
  await expect(updateTime).toContainText('更新于');
  const detailUpdate = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/appointments/' + originalId && response.ok()
  );
  await updateTime.click();
  await detailUpdate;
  await expect(updateTime).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByText(originalId, { exact: true }).filter({ visible: true })).toHaveCount(
    1
  );
  expect([...createdIds]).toEqual([originalId]);
  let attempts = 0;
  await page.route('**/api/appointments/' + originalId, async route => {
    attempts++;
    await route.fulfill({ status: attempts === 1 ? 503 : 404, json: { error: '读取失败' } });
  });
  await updateTime.click();
  await expect(page.locator('#detail-notice')).toContainText('暂时无法更新');
  await expect(page.locator('#appointment-detail')).toContainText(originalId);
  await updateTime.click();
  await expect(page.locator('#appointment-detail')).toContainText('此浏览器无法访问该预约');
  await expect(page.locator('#appointment-detail')).not.toContainText(originalId);
  await page.clock.fastForward(65000);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByRole('button', { name: '我的预约', exact: true }).click();
  await expect(appointment).toHaveCount(0);
  expect(attempts).toBe(2);
});
