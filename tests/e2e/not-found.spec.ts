import { test, expect } from './support/fixtures.ts';
import { present } from '../helpers/present.ts';

test('404 uses the booking theme and offers only a return to booking @smoke @mobile-smoke', async ({
  page,
  baseURL
}) => {
  const bookingStyles = page.locator('link[rel="stylesheet"][href^="/app-assets/student-"]');
  for (const path of ['/survay', '/missing-page']) {
    expect((await page.goto(path))?.status()).toBe(404);
    await expect(page).toHaveURL(new URL(path, present(baseURL)).href);
    await expect(page.getByRole('heading', { name: '好像走到了错误的地方哦' })).toBeVisible();
    const illustration = page.locator('.not-found-illustration');
    await expect(illustration).toBeVisible();
    await expect.poll(() => illustration.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1254);
    await expect(page.locator('a, button')).toHaveCount(1);
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(245, 248, 250)');
    await expect(bookingStyles).toHaveCount(1);
  }
  const stylesheet = present(await bookingStyles.getAttribute('href'));
  await page.getByRole('link', { name: '前往预约页', exact: true }).click();
  await expect(page).toHaveURL(new URL('/', present(baseURL)).href);
  await expect(bookingStyles).toHaveAttribute('href', stylesheet);
});
