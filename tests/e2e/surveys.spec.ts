import { readFile } from 'node:fs/promises';
import { test, expect } from './support/fixtures.ts';
import { loginStaff, navigationEntry, onsiteOrder, staffPage } from './support/staff.ts';
import { present } from '../helpers/present.ts';

test('configures a questionnaire, pauses and reopens its link, then receives and deletes a response @smoke @mobile-smoke', async ({
  page,
  context,
  baseURL,
  isMobile
}) => {
  test.setTimeout(120000);
  await loginStaff(page);
  await onsiteOrder(page);
  const sidebar = page.getByRole('navigation', { name: '岗位工作导航', includeHidden: true });
  await expect(
    sidebar.locator('.workspace-group-toggle').filter({ hasText: /^(人员权限|问卷调查|业务设置)/ })
  ).toHaveText([/^人员权限/, /^问卷调查/, /^业务设置/]);
  const surveyMenu = sidebar.locator('.workspace-nav-group').filter({
    has: page.locator('h2 .workspace-group-toggle').filter({ hasText: /^问卷调查/ })
  });
  await expect(surveyMenu.locator('.workspace-nav-items > button')).toHaveText([
    '问卷设置',
    '调查记录',
    '回收统计'
  ]);
  const records = await staffPage(page, '调查记录');
  await expect(
    records.getByRole('heading', { name: '调查记录', exact: true, level: 1 })
  ).toBeVisible();
  const workspace = await staffPage(page, '问卷设置');
  await expect(workspace.getByRole('heading', { name: '问卷设置', level: 1 })).toBeVisible();
  const surveyWorkspace = workspace.getByRole('region', { name: '问卷调查', exact: true });
  const expectNoPageOverflow = () =>
    expect
      .poll(() => surveyWorkspace.evaluate((node) => node.scrollWidth - node.clientWidth))
      .toBe(0);
  await expect(workspace.getByRole('navigation', { name: '问卷调查功能' })).toHaveCount(0);
  await expectNoPageOverflow();
  await workspace.getByRole('button', { name: '新建问卷' }).click();
  const create = page.getByRole('dialog', { name: '新建问卷' });
  await expect(create.locator('input,select')).toHaveCount(1);
  await create.getByLabel('问卷名称').fill('问卷 E2E');
  await create.getByRole('button', { name: '创建草稿' }).click();
  const draft = workspace.getByRole('region', { name: '发放与回收' });
  await expect(draft.getByText(/请先保存问卷内容/)).toBeVisible();
  await expect(draft.getByRole('button', { name: '选择工单并生成' })).toHaveCount(0);
  await expect(draft.getByRole('button', { name: '保存发放设置' })).toHaveCount(0);

  await workspace.getByRole('button', { name: '编辑问卷', exact: true }).click();
  await workspace.getByLabel('对外标题').fill('体验调查 E2E');
  const completionMessage = '感谢反馈，我们会根据您的建议改进维修服务。';
  await workspace.getByLabel('完成提示').fill(completionMessage);
  await workspace.getByRole('button', { name: '增加题目' }).click();
  await workspace.getByLabel('题目标题').fill('请评价服务');
  await (await navigationEntry(page, '回收统计')).click();
  const unsaved = page.getByRole('dialog', { name: '有未保存的调整' });
  await expect(unsaved).toBeVisible();
  await unsaved.getByRole('button', { name: '取消操作' }).click();
  await expect(workspace.getByLabel('题目标题')).toHaveValue('请评价服务');
  await workspace.getByRole('button', { name: '预览草稿' }).click();
  await expect(workspace.getByRole('region', { name: '问卷预览' })).toBeVisible();
  await expectNoPageOverflow();
  await workspace.getByRole('button', { name: '保存问卷' }).click();
  await expect(workspace.getByText('问卷已保存并生效')).toBeVisible();

  await workspace.getByRole('button', { name: '生成预览链接' }).click();
  const previewDialog = page.getByRole('dialog', { name: '问卷预览链接' });
  const previewUrl = await previewDialog.getByLabel('预览链接').inputValue();
  await expect(previewDialog.getByRole('link', { name: '打开预览' })).toHaveAttribute('href', previewUrl);
  await previewDialog.getByRole('button', { name: '关闭', exact: true }).click();
  const previewPage = await context.newPage();
  const previewRequests: string[] = [];
  previewPage.on('request', (request) => previewRequests.push(request.method()));
  expect((await previewPage.goto(previewUrl))?.status()).toBe(200);
  await expect(previewPage.getByRole('heading', { name: '体验调查 E2E' })).toBeVisible();
  await previewPage.getByRole('button', { name: '提交回答' }).click();
  await expect(previewPage.getByRole('alert')).toContainText('请回答此题');
  await previewPage.getByRole('radio', { name: '5 分' }).check();
  await previewPage.getByRole('button', { name: '提交回答' }).click();
  await previewPage.getByRole('button', { name: '确认提交' }).click();
  await expect(previewPage.getByRole('heading', { name: '回答已保存' })).toBeVisible();
  await expect(previewPage.getByText(completionMessage, { exact: true })).toBeVisible();
  await previewPage.reload();
  await expect(previewPage.getByRole('radio', { name: '5 分' })).not.toBeChecked();
  expect(previewRequests).not.toContain('POST');
  await previewPage.close();

  await expect(draft.getByLabel('永久有效')).toBeChecked();
  await expect(draft.getByText(/2099 年 1 月 1 日 00:00/)).toBeVisible();
  await draft.getByLabel('永久有效').uncheck();
  await expect(draft.getByLabel('有效至（北京时间）')).toBeVisible();
  await draft.getByLabel('有效至（北京时间）').fill('2100-02-01T12:00');
  await draft.getByRole('button', { name: '保存发放设置' }).click();
  await expect(workspace.getByText('问卷发放设置已保存')).toBeVisible();
  await workspace.getByRole('button', { name: '选择工单并生成' }).click();
  const picker = page.getByRole('dialog', { name: '批量生成 · 问卷 E2E' });
  await expect
    .poll(() => picker.locator('.survey-picker-results').evaluate((node) => node.clientHeight))
    .toBeGreaterThanOrEqual(180);
  await picker
    .getByRole('checkbox', { name: /^选择工单/ })
    .first()
    .check();
  await picker.getByRole('button', { name: '预览影响' }).click();
  await expect(picker.getByText(/将处理 1 个工单/)).toBeVisible();
  await picker.getByRole('button', { name: '确认生成' }).click();
  await expect(workspace.getByText(/已生成 1 条.*问卷已开放填写/)).toBeVisible();
  await expect(draft.getByRole('button', { name: '暂停填写', exact: true })).toBeVisible();
  await expect(draft.getByRole('button', { name: '编辑发放设置' })).toHaveCount(0);
  const changeStatus = async (action: '开放填写' | '暂停填写') => {
    await draft.getByRole('button', { name: action, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: action, exact: true });
    await dialog.getByRole('button', { name: '确认', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(workspace.getByText('问卷状态已更新')).toBeVisible();
  };
  await expect(workspace.getByRole('button', { name: /归档问卷|停止填写/ })).toHaveCount(0);
  await draft.getByRole('button', { name: '修改有效期' }).click();
  await draft.getByLabel('永久有效').check();
  await draft.getByRole('button', { name: '保存发放设置' }).click();
  await expect(draft.getByText(/有效期：永久有效/)).toBeVisible();

  await expect(workspace.getByRole('button', { name: '导出平台导入清单' })).toHaveCount(0);
  await workspace.getByRole('button', { name: '导出外发清单' }).click();
  const downloaded = page.waitForEvent('download');
  await page
    .getByRole('dialog', { name: '导出外发清单' })
    .getByRole('button', { name: '确认', exact: true })
    .click();
  const download = await downloaded;
  const csv = await readFile(present(await download.path()), 'utf8');
  const link = present(csv.match(/https?:[^"\s]+\/survey\/[0-9]{6}\?id=[0-9a-z]{6}(?=")/)?.[0]);
  const surveyCode = present(new URL(link).pathname.split('/').pop());
  await workspace.getByRole('button', { name: '查看调查记录', exact: true }).click();
  const actions = workspace.locator('.survey-row-actions');
  const viewAnswer = actions.getByRole('button', { name: '查看回答', exact: true });
  const details = actions.getByRole('button', { name: '访问详情', exact: true });
  const revokeLink = actions.getByRole('button', { name: '失效', exact: true });
  await expect(actions.getByRole('button')).toHaveCount(3);
  await expect(actions.locator('button > svg')).toHaveCount(3);
  await expect(actions.getByRole('button', { name: '重生成' })).toHaveCount(0);
  await expect(viewAnswer).toBeDisabled();
  await expect(viewAnswer).toHaveAttribute('data-icon', 'answer-unavailable');
  await expect(viewAnswer).toHaveCSS('color', 'rgb(116, 125, 137)');
  await expect(details).toHaveCSS('width', '44px');
  if (!isMobile) {
    await viewAnswer.hover();
    await expect(page.getByRole('tooltip')).toHaveText('查看回答');
    await details.hover();
    await expect(page.getByRole('tooltip')).toHaveText('访问详情');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
  }
  await details.click();
  const visitDetail = page.getByRole('dialog', { name: /^访问详情/ });
  await expect(visitDetail).toBeVisible();
  await visitDetail.getByRole('button', { name: '关闭', exact: true }).click();
  await revokeLink.click();
  const revokeDialog = page.getByRole('dialog', { name: '失效调查链接', exact: true });
  await expect(revokeDialog).toBeVisible();
  await revokeDialog.getByRole('button', { name: '关闭', exact: true }).click();
  await staffPage(page, '问卷设置');
  const recipient = await context.newPage();
  const validUrl = new URL(link);
  const assignmentId = present(validUrl.searchParams.get('id'));
  const wrongId = assignmentId === '000000' ? '111111' : '000000';
  const wrongCode = surveyCode === '000000' ? '111111' : '000000';
  for (const path of [
    '/survay',
    '/survey/',
    '/survey/invalid?id=' + assignmentId,
    '/survey/' + wrongCode + '?id=' + assignmentId,
    validUrl.pathname + '/unexpected?id=' + assignmentId,
    validUrl.pathname + '?id=' + wrongId,
    validUrl.pathname + '?id=INVALID',
    validUrl.pathname,
    validUrl.pathname + '?id=' + assignmentId + '&id=' + wrongId
  ]) {
    const missing = await recipient.goto(new URL(path, validUrl).href);
    expect(missing?.status(), path).toBe(404);
    await expect(recipient.getByRole('heading', { name: '页面不存在' })).toBeVisible();
  }
  const outgoing: string[] = [];
  recipient.on('request', (request) => outgoing.push(request.url()));
  const response = await recipient.goto(link);
  expect(response?.ok()).toBe(true);
  expect((await response?.allHeaders())?.['content-security-policy']).toContain(
    "default-src 'none'"
  );
  await expect(recipient.getByRole('heading', { name: '体验调查 E2E' })).toBeVisible();
  await expect(
    recipient.locator('link[rel="stylesheet"][href*="/app-assets/student-"]')
  ).toHaveCount(1);
  await expect
    .poll(() =>
      recipient.locator('.topbar img').evaluate((image: HTMLImageElement) => image.naturalWidth)
    )
    .toBeGreaterThan(0);
  for (let cycle = 0; cycle < 2; cycle++) {
    await changeStatus('暂停填写');
    await expect(
      workspace.getByRole('region', { name: '问卷内容' }).locator('.field-status')
    ).toHaveText('未开放');
    const paused = await recipient.reload({ waitUntil: 'domcontentloaded' });
    expect(paused?.status()).toBe(404);
    await expect(recipient.getByRole('heading', { name: '页面不存在' })).toBeVisible();
    await changeStatus('开放填写');
    const reopened = await recipient.reload({ waitUntil: 'domcontentloaded' });
    expect(reopened?.status()).toBe(200);
    await expect(recipient.getByRole('heading', { name: '体验调查 E2E' })).toBeVisible();
  }
  await workspace.getByRole('button', { name: '编辑问卷', exact: true }).click();
  await workspace.getByLabel('对外标题').fill('更新后的体验调查');
  await workspace.getByRole('button', { name: '保存问卷' }).click();
  await expect(workspace.getByText('问卷已保存并生效')).toBeVisible();
  await recipient.reload();
  await expect(recipient.getByRole('heading', { name: '更新后的体验调查' })).toBeVisible();
  await recipient.getByRole('button', { name: '提交回答' }).click();
  await expect(recipient.getByRole('alert')).toContainText('请回答此题');
  await recipient.getByRole('radio', { name: '5 分' }).check();
  await recipient.getByRole('button', { name: '提交回答' }).click();
  await recipient.getByRole('button', { name: '确认提交' }).click();
  const completion = recipient.getByText(completionMessage, { exact: true });
  await expect(recipient.getByRole('heading', { name: '回答已保存' })).toBeVisible();
  await expect(completion).toBeVisible();
  await expect(recipient.getByRole('button', { name: '修改回答' })).toHaveCount(0);
  await recipient.reload();
  await expect(recipient.getByRole('heading', { name: '您已经完成过问卷！' })).toBeVisible();
  await expect(completion).toBeVisible();
  await expect(recipient.getByRole('button', { name: '提交回答' })).toHaveCount(0);
  expect(
    outgoing.every(
      (url) =>
        new URL(url).origin === new URL(present(baseURL)).origin && !url.includes('/api/telemetry')
    )
  ).toBe(true);

  await workspace.getByRole('button', { name: '查看回收统计' }).click();
  await expect(workspace.getByRole('heading', { name: '回收统计', level: 1 })).toBeVisible();
  await expect(
    surveyMenu.getByRole('button', { name: '回收统计', includeHidden: true })
  ).toHaveAttribute('aria-current', 'page');
  await expect(workspace.getByRole('combobox', { name: '问卷', exact: true })).toHaveValue(
    surveyCode
  );
  await expect(workspace.getByRole('row', { name: /请评价服务/ })).toContainText('1');
  await expect(workspace.getByText('100.0%')).toBeVisible();
  await expectNoPageOverflow();
  await staffPage(page, '问卷设置');
  await workspace.getByRole('button', { name: '查看调查记录', exact: true }).click();
  await expect(
    surveyMenu.getByRole('button', { name: '调查记录', includeHidden: true })
  ).toHaveAttribute('aria-current', 'page');
  await expect(workspace.getByRole('combobox', { name: '问卷', exact: true })).toHaveValue(
    surveyCode
  );
  await expect(workspace.getByText(/批次/)).toHaveCount(0);
  await expect(workspace.getByRole('button', { name: '导出平台导入清单' })).toHaveCount(0);
  await expect(
    workspace.locator('form[data-track="staff.surveys.records.search"]').getByRole('button', {
      name: '导出外发清单'
    })
  ).toHaveAttribute('type', 'button');
  const recordStatus = workspace.getByRole('combobox', { name: '状态', exact: true });
  await expect(recordStatus.locator('option')).toHaveText([
    '全部状态',
    '未访问',
    '待提交',
    '已提交',
    '已失效',
    '未开放',
    '异常'
  ]);
  await recordStatus.selectOption({ label: '已提交' });
  await workspace.getByRole('button', { name: '查询记录' }).click();
  await expect(workspace.getByRole('cell', { name: '已提交', exact: true })).toBeVisible();
  await expectNoPageOverflow();
  await expect(viewAnswer).toBeEnabled();
  await expect(viewAnswer).toHaveAttribute('data-icon', 'answer');
  await expect(viewAnswer).toHaveCSS('color', 'rgb(36, 92, 186)');
  await viewAnswer.click();
  const answer = page.getByRole('dialog', { name: /^回答/ });
  await expect(answer).toContainText('请评价服务');
  await answer.getByRole('button', { name: '关闭', exact: true }).click();
  await staffPage(page, '问卷设置');
  await workspace.getByRole('button', { name: '删除问卷', exact: true }).click();
  const deletion = page.getByRole('dialog', { name: '删除问卷' });
  await expect(deletion).toContainText('所有调查记录和回答');
  await deletion.getByRole('button', { name: '取消', exact: true }).click();
  await expect(workspace.getByRole('heading', { name: /问卷 E2E/ })).toBeVisible();
  await workspace.getByRole('button', { name: '删除问卷', exact: true }).click();
  await deletion.getByRole('button', { name: '确认', exact: true }).click();
  await expect(workspace.getByText('问卷已删除', { exact: true })).toBeVisible();
  await expect(workspace.getByText('尚未创建问卷。')).toBeVisible();
  const deleted = await recipient.reload({ waitUntil: 'domcontentloaded' });
  expect(deleted?.status()).toBe(404);
  await expect(recipient.getByRole('heading', { name: '页面不存在' })).toBeVisible();
  expect((await recipient.goto(previewUrl))?.status()).toBe(404);
  await expect(recipient.getByRole('heading', { name: '页面不存在' })).toBeVisible();
});
