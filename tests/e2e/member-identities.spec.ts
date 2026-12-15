import type { StaffResult } from './support/staff.ts';
import { test, expect } from './support/fixtures.ts';
import { chooseOption, loginStaff, staffPage, staffApi, dutyPage } from './support/staff.ts';

import { dateKey } from '../../shared/time.ts';
import { WORKFLOW_TIME } from '../fixtures/workflow-seed.ts';
import { NEU_COLLEGES } from '../../shared/neu-colleges.ts';

test('member editor shows the legacy college but requires a listed replacement', async ({ page }) => {
  const legacy = '继续教育学院';
  const path = '/api/members/member-20261003';
  let saves = 0;
  await page.route('**' + path, async route => {
    if (route.request().method() !== 'GET') {
      saves++;
      return route.continue();
    }
    const response = await route.fetch();
    const data = await response.json();
    data.member.college = legacy;
    return route.fulfill({ response, json: data });
  });
  await loginStaff(page, '20261001');
  const people = await staffPage(page, '人员管理');
  await people.locator('.react-row').filter({ hasText: '周宁' }).getByRole('button', { name: '人员详情' }).click();
  const editor = page.getByRole('dialog');
  const college = editor.getByRole('combobox', { name: '学院', exact: true });
  const save = editor.getByRole('button', { name: '保存资料' });
  await expect(editor.getByText(legacy, { exact: false })).toBeVisible();
  await editor.getByLabel('专业', { exact: true }).fill('数学');
  await save.click();
  await expect(college).toHaveAttribute('aria-invalid', 'true');
  expect(saves).toBe(0);
  await college.click();
  const options = editor.getByRole('listbox').getByRole('option');
  expect(await options.evaluateAll(items => items.map(item => item.dataset.value))).toEqual(NEU_COLLEGES);
  await editor.getByRole('option', { name: '教职工', exact: true }).click();
  await expect(college).toHaveText('教职工');
  await save.click();
  await expect(editor.getByText('成员资料已保存')).toBeVisible();
  expect(saves).toBe(1);
  const saved = await staffApi<StaffResult<'memberDetail'>>(page, path, null, 'GET');
  expect(saved.member.college).toBe('教职工');
  expect(saved.member.major).toBe('数学');
});

test('member editing only offers manageable campuses and appointments @smoke', async ({ page, context }) => {
  async function openEditor(actorPage: import('@playwright/test').Page, account: string|undefined) {
    await loginStaff(actorPage, account);
    const people = await staffPage(actorPage, '人员管理');
    await people.locator('.react-row').filter({ hasText: '周宁' }).getByRole('button', { name: '人员详情', exact: true }).click();
    return actorPage.getByRole('dialog');
  }

  const member = await openEditor(page, '20261001');
  const campus = member.getByRole('combobox', { name: '所属校区', exact: true });
  await expect(campus).toHaveText('南湖');
  await expect(campus).toBeDisabled();
  await member.getByRole('button', { name: '任职与身份', exact: true }).click();
  await member.getByRole('button', { name: '新增任职', exact: true }).click();
  const organization = member.getByRole('combobox', { name: '正式部门 / 组织', exact: true });
  await organization.click();
  await expect(page.getByRole('option', { name: '硬件部', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: '设备服务站', exact: true })).toHaveCount(0);

  const admin = await context.newPage();
  const adminEditor = await openEditor(admin, 'root001');
  const adminCampus = adminEditor.getByRole('combobox', { name: '所属校区', exact: true });
  await chooseOption(admin, adminCampus, 'campus-hunnan');
  await expect(adminCampus).toHaveText('浑南');
  await chooseOption(admin, adminCampus, 'campus-nanhu');
  await adminEditor.getByRole('button', { name: '任职与身份', exact: true }).click();
  await adminEditor.getByRole('button', { name: '新增任职', exact: true }).click();
  await chooseOption(admin, adminEditor.getByRole('combobox', { name: '正式部门 / 组织', exact: true }), 'unit-device');
  await adminEditor.getByRole('combobox', { name: '职位', exact: true }).click();
  await expect(admin.getByRole('option', { name: '站长', exact: true })).toBeVisible();
});

test('superadmins can retire a member with existing appointments and revoke the retired badge', async ({
  page,
  context
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await loginStaff(page);
  const memberId = 'member-20261004';
  const detail = await staffApi<StaffResult<'memberDetail'>>(page, `/api/members/${memberId}`, null, 'GET');
  const people = await staffPage(page, '人员管理');
  await chooseOption(page, people.getByLabel('筛选成员校区'), detail.member.homeCampusId);
  await people.getByLabel('搜索成员', { exact: true }).fill('20261004');
  const row = people.locator('.react-row').filter({ hasText: '许晨' });
  await row.getByRole('button', { name: '人员详情', exact: true }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('button', { name: '任职与身份', exact: true }).click();
  const badge = editor.locator('[data-identity="retired_elder"]');
  await expect(badge).toHaveCount(0);
  await editor.getByRole('button', { name: '退休返聘', exact: true }).click();
  await editor.getByRole('button', { name: '确认返聘', exact: true }).click();
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText('退休老登');
  const isAnimating = () =>
    badge.evaluate((node) =>
      node
        .getAnimations()
        .some(
          (animation) =>
            animation.playState === 'running' &&
            animation.effect?.getTiming().iterations === Infinity
        )
    );
  await expect.poll(isAnimating).toBe(true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(isAnimating).toBe(false);
  await editor.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(row.locator('[data-identity="retired_elder"]')).toBeVisible();

  const retired = await context.newPage();
  await loginStaff(retired, '20261004');
  const personal = await staffPage(retired, '个人中心');
  await expect(personal.locator('.personal-profile [data-identity="retired_elder"]')).toBeVisible();
  const duties = await dutyPage(retired, '我的值班');
  await expect(duties.getByRole('button', { name: '到岗签到', exact: true })).toBeVisible();
  await expect(duties.getByRole('heading', { name: '填写空闲', exact: true })).toHaveCount(0);
  await expect(duties.getByRole('button', { name: '同意', exact: true })).toHaveCount(0);
  const hours = duties.getByRole('region', { name: '我的志愿时长', exact: true });
  await expect(hours).toContainText('退休老登仅按有效签到计入，未签到不计时长');
  await expect(hours).not.toContainText('负责人每周自动计入一次');
  const managed = await staffPage(retired, '人员管理');
  await chooseOption(retired, managed.getByLabel('筛选成员校区'), 'campus-nanhu');
  await managed.getByLabel('搜索成员', { exact: true }).fill('20261003');
  await managed
    .locator('.react-row')
    .filter({ hasText: '周宁' })
    .getByRole('button', { name: '人员详情', exact: true })
    .click();
  await retired
    .getByRole('dialog')
    .getByRole('button', { name: '任职与身份', exact: true })
    .click();
  await expect(retired.getByRole('button', { name: '退休返聘', exact: true })).toHaveCount(
    0
  );
  await retired.close();

  await row.getByRole('button', { name: '人员详情', exact: true }).click();
  await editor.getByRole('button', { name: '任职与身份', exact: true }).click();
  await editor.getByRole('button', { name: '撤销返聘', exact: true }).click();
  await page.getByRole('dialog', { name: '撤销返聘' }).getByRole('button', { name: '确认撤销' }).click();
  await expect(badge).toHaveCount(0);
});

test('an appointment created today can end today and be added again', async ({ page }) => {
  await loginStaff(page, '20261001');
  const people = await staffPage(page, '人员管理');
  await people.getByRole('button', { name: '新增人员', exact: true }).click();
  const create = page.getByRole('dialog', { name: '新增人员', exact: true });
  await create.getByLabel('学号', { exact: true }).fill('20269908');
  await create.getByLabel('姓名', { exact: true }).fill('当天结束测试');
  await create.getByRole('checkbox', { name: '交流维修', exact: true }).check();
  await create.getByRole('button', { name: '新增人员', exact: true }).click();
  await expect(create).toBeHidden();
  await people
    .locator('.react-row')
    .filter({ hasText: '当天结束测试' })
    .getByRole('button')
    .click();
  await page.getByRole('dialog').getByRole('button', { name: '任职与身份', exact: true }).click();
  const membership = page.getByRole('dialog').locator('.member-memberships');
  const history = membership.getByRole('region', { name: '任职与独立身份记录' });
  await history.getByRole('button', { name: '结束任职', exact: true }).click();
  const today = dateKey(new Date(WORKFLOW_TIME));
  const endDate = membership.getByLabel('停止生效日', { exact: true });
  await expect(endDate).toHaveValue(today);
  await expect(endDate).toHaveAttribute('min', today);
  await membership.getByRole('button', { name: '确认结束任职', exact: true }).click();
  await expect(history.getByRole('button', { name: '结束任职', exact: true })).toHaveCount(0);
  await expect(history).toContainText(`${today} 至 ${today}`);
  await membership.getByRole('button', { name: '新增任职', exact: true }).click();
  await expect(
    membership.getByRole('combobox', { name: '正式部门 / 组织', exact: true })
  ).toHaveText('不添加部门');
  await membership.getByRole('checkbox', { name: '交流维修', exact: true }).check();
  await membership.getByRole('button', { name: '保存任职', exact: true }).click();
  await expect(history.getByRole('button', { name: '结束任职', exact: true })).toHaveCount(1);
  await expect(history.getByText('交流维修', { exact: true })).toHaveCount(2);
});

test('existing members can add a department and both independent identities together', async ({ page }) => {
  await loginStaff(page, '20261001');
  const people = await staffPage(page, '人员管理');
  await people.getByRole('button', { name: '新增人员', exact: true }).click();
  const create = page.getByRole('dialog', { name: '新增人员', exact: true });
  await create.getByLabel('学号', { exact: true }).fill('20269909');
  await create.getByLabel('姓名', { exact: true }).fill('组合任职测试');
  await create.getByRole('button', { name: '新增人员', exact: true }).click();
  await expect(create).toBeHidden();
  await people
    .locator('.react-row')
    .filter({ hasText: '组合任职测试' })
    .getByRole('button')
    .click();
  await expect(
    page.getByRole('dialog').getByRole('button', { name: '新增任职', exact: true })
  ).toHaveCount(0);
  await page.getByRole('dialog').getByRole('button', { name: '任职与身份', exact: true }).click();
  const membership = page.getByRole('dialog').locator('.member-memberships');
  await membership.getByRole('button', { name: '新增任职', exact: true }).click();
  const department = membership.getByRole('combobox', { name: '正式部门 / 组织', exact: true });
  await expect(department).toHaveText('不添加部门');
  await membership.getByRole('button', { name: '保存任职', exact: true }).click();
  await expect(membership.getByRole('status')).toContainText('请选择正式部门或至少一种独立身份');
  await chooseOption(page, department, 'dept-network');
  await membership.getByRole('checkbox', { name: '交流维修', exact: true }).check();
  await membership.getByRole('checkbox', { name: '维修事务', exact: true }).check();
  await membership.getByRole('button', { name: '保存任职', exact: true }).click();
  const history = membership.getByRole('region', { name: '任职与独立身份记录' });
  await expect(history.getByRole('button', { name: '结束任职', exact: true })).toHaveCount(3);
  await expect(history).toContainText('网络部');
  await expect(history).toContainText('交流维修');
  await expect(history).toContainText('维修事务');
  await expect(membership.locator('form')).toHaveCount(0);
  await membership.getByRole('button', { name: '新增任职', exact: true }).click();
  await expect(department).toHaveText('不添加部门');
  await expect(
    membership.getByRole('checkbox', { name: '交流维修', exact: true })
  ).not.toBeChecked();
});

test('a new ordinary member applies without qualification configuration and a department head approves', async ({
  page,
  context
}) => {
  await loginStaff(page, '20261001');
  const people = await staffPage(page, '人员管理');
  await people.getByRole('button', { name: '新增人员', exact: true }).click();
  const create = page.getByRole('dialog', { name: '新增人员', exact: true });
  await create.getByLabel('学号', { exact: true }).fill('20269907');
  await create.getByLabel('姓名', { exact: true }).fill('默认激活测试');
  await create.getByRole('button', { name: '新增人员', exact: true }).click();
  await expect(create).toBeHidden();
  const applicant = await context.newPage();
  await applicant.goto('/staff/?activate=1');
  await applicant.locator('#activation-student-id').fill('20269907');
  await applicant.locator('#activation-name').fill('默认激活测试');
  await chooseOption(applicant, applicant.locator('#activation-campus'), '南湖');
  await applicant.locator('#activation-password').fill('MemberTest!2026');
  await applicant.locator('#activation-confirm').fill('MemberTest!2026');
  await applicant.getByRole('button', { name: '提交激活申请', exact: true }).click();
  await expect(applicant.locator('#activation-status')).toContainText('申请已提交');
  await people.getByRole('button', { name: '激活审核', exact: true }).click();
  await people.getByRole('checkbox', { name: '选择 20269907', exact: true }).check();
  await people.getByRole('button', { name: '审核所选', exact: true }).click();
  const approval = page.getByRole('dialog', { name: '审核 1 条申请' });
  await approval
    .getByRole('checkbox', { name: '我已逐一核实选中申请的本人身份', exact: true })
    .check();
  await approval.getByRole('button', { name: '批准申请', exact: true }).click();
  await expect(people.getByText(/已处理 1 条申请/)).toBeVisible();
  await applicant.getByRole('button', { name: '刷新审核结果', exact: true }).click();
  await expect(applicant.locator('#activation-status')).toContainText('审核已通过');
  await loginStaff(applicant, '20269907', 'MemberTest!2026');

  await people.getByRole('button', { name: '人员列表', exact: true }).click();
  const account = people
    .locator('.members-results .react-row')
    .filter({ hasText: '20269907' });
  await expect(account).toContainText('正常');
});

test('mobile activation review keeps selections across batches and clears them on refresh @smoke', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const firstId = '20269950';
  const laterId = '20269951';
  const seen: string[] = [];
  await page.route(/\/api\/activation-requests\?/, async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const cursor = query.get('cursor') || '';
    const search = query.get('q') || '';
    seen.push(cursor || search || (query.get('view') ?? ''));
    const studentId = cursor || search ? laterId : firstId;
    await route.fulfill({ json: {
      items: [studentId, ...(!cursor && !search && query.get('view') === 'pending'
        ? Array.from({ length: 10 }, (_, index) => String(20262800 + index)) : [])].map((id) => ({
        id: `request-${id}`, studentId: id, name: `申请${id}`, status: query.get('view') === 'history' ? 'rejected' : 'pending', homeCampus: '南湖', authorizedCampuses: ['南湖']
      })),
      nextCursor: cursor || search || query.get('view') === 'history' ? null : 'more'
    } });
  });
  await loginStaff(page, '20261001');
  const people = await staffPage(page, '人员管理');
  await people.getByRole('button', { name: '激活审核', exact: true }).click();
  const first = people.getByRole('checkbox', { name: `选择 ${firstId}`, exact: true });
  const later = people.getByRole('checkbox', { name: `选择 ${laterId}`, exact: true });
  await first.check();
  await people.getByRole('button', { name: '加载更多', exact: true }).click();
  await later.check();
  await expect(first).toBeChecked();
  await expect(people.getByText('已选 2 人')).toBeVisible();
  const review = people.getByRole('button', { name: '审核所选', exact: true });
  await expect(review).toBeInViewport();
  await review.click();
  const approval = page.getByRole('dialog', { name: '审核 2 条申请' });
  await expect(approval.getByRole('button', { name: '批准申请', exact: true })).toBeDisabled();
  await approval.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(approval).toBeHidden();
  await people.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(later).toHaveCount(0);
  await expect(first).not.toBeChecked();
  await people.getByRole('searchbox', { name: '查找申请' }).fill(laterId);
  await expect(later).toBeVisible();
  await expect(first).toHaveCount(0);
  await people.getByRole('searchbox', { name: '查找申请' }).clear();
  await expect(first).toBeVisible();
  await people.getByRole('button', { name: '已处理', exact: true }).click();
  await expect(people.locator('.activation-review-list').getByText('已拒绝')).toBeVisible();
  expect(seen).toEqual(expect.arrayContaining(['pending', 'more', laterId, 'history']));

  await page.setViewportSize({ width: 320, height: 720 });
  await people.getByRole('button', { name: '人员列表', exact: true }).click();
  await people.locator('.react-row').filter({ hasText: '周宁' })
    .getByRole('button', { name: '人员详情', exact: true }).click();
  const member = page.getByRole('dialog', { name: '周宁' });
  await member.getByRole('button', { name: '任职与身份', exact: true }).click();
  const actions = member.getByRole('region', { name: '任职与独立身份记录' }).getByRole('button');
  await expect(actions).toHaveCount(3);
  const positions = await actions.evaluateAll((buttons) =>
    buttons.map((button) => Math.round(button.getBoundingClientRect().top))
  );
  expect(new Set(positions).size).toBe(1);
});
