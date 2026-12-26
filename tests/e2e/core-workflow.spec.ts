import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import type { FieldOrder } from './support/staff.ts';
import type { AppointmentCredential } from '../../shared/appointment-types.ts';
import { NEU_COLLEGES } from '../../shared/neu-colleges.ts';
import { present } from '../helpers/present.ts';
import type { ManagedBookingDto } from '../../frontend/staff-react/management-types.ts';
import { runWorkflow } from '../fixtures/workflow-seed.ts';
import { test, expect } from './support/fixtures.ts';
import {
  loginStaff,
  chooseOption,
  staffPage,
  navigationEntry,
  dutyPage,
  onsiteOrder,
  publishDuty,
  staffApi
} from './support/staff.ts';
import { chooseTime, fillDevice, goReview, submitStudent, PHOTO } from './support/student.ts';
import { WORKFLOW_TIME } from '../fixtures/workflow-seed.ts';
import { dateKey, weekRange, addDays, formatDate } from '../../shared/time.ts';

const thisWeek = weekRange(dateKey(new Date(WORKFLOW_TIME))).start;
const nextWeek = addDays(thisWeek, 7);

test('archive dialogs download scoped appointment and attendance workbooks',async ({page},info)=>{
  await loginStaff(page);
  await onsiteOrder(page,{issue:'启动后黑屏'});
  await publishDuty(page,{weekStart:addDays(thisWeek,-7)});
  const records = await staffPage(page,'预约记录');
  await records.getByRole('button',{name:'导出',exact:true}).click();
  const dialog = page.locator('dialog.archive-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByText('预约来源',{exact:true}).click();
  await dialog.getByRole('button',{name:'现场登记'}).click();
  await expect(dialog.getByRole('button',{name:'现场登记'})).toHaveAttribute('aria-pressed','true');
  async function save(kind:string){
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button',{name:'导出 Excel'})).toBeInViewport();
    await page.screenshot({path:info.outputPath(kind+'.png'),animations:'disabled'});
    const pending = page.waitForEvent('download');
    await dialog.getByRole('button',{name:'导出 Excel'}).click();
    const download=await pending;
    await download.saveAs(info.outputPath(kind+'.xlsx'));
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
    const files=unzipSync(await readFile(info.outputPath(kind+'.xlsx')));
    const names=kind==='appointments'?['预约工单','原始登记','维修交接记录','信息修改记录']:['综合考核表','月度统计表','考勤明细表'];
    for (const [index,name] of names.entries()) {
      expect(strFromU8(files['xl/workbook.xml'])).toContain('name="'+name+'"');
      const sheet=strFromU8(files['xl/worksheets/sheet'+(index+1)+'.xml']);
      expect(sheet).toContain('<autoFilter');
      if (!index) expect(sheet).toContain(kind==='appointments'?'启动后黑屏':'接单量');
    }
    await expect(dialog).toBeHidden();
  }
  await save('appointments');
  const history=await dutyPage(page,'统计与历史');
  await history.getByRole('button',{name:'考勤记录',exact:true}).click();
  await history.getByRole('button',{name:'导出',exact:true}).click();
  await dialog.getByText('身份',{exact:true}).click();
  await dialog.getByRole('button',{name:'硬件部部员'}).click();
  await save('attendance');
});

test('analysis drills into dates and attendance periods without per-person requests', async ({page},info)=>{
  await loginStaff(page);
  await onsiteOrder(page);
  await publishDuty(page,{weekStart:addDays(thisWeek,-7)});
  await publishDuty(page,{weekStart:addDays(thisWeek,-14)});
  const queries:string[]=[];
  page.on('request',request=>{
    const {pathname,search}=new URL(request.url());
    if(['/api/stats/summary','/api/attendance/matrix'].includes(pathname)) queries.push(pathname+search);
  });
  const stats=await staffPage(page,'统计分析');
  const chart=stats.getByRole('region',{name:'服务趋势'});
  await expect(chart).toContainText('现场登记 1');
  await expect(page.locator('#toast.show')).not.toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await chart.getByRole('button',{name:/2026-10-12/}).click();
  await expect(chart.locator('.trend-readout')).toContainText('2026-10-12');
  expect(queries).toHaveLength(1);
  for(const [label,start] of [['今天','2026-10-15'],['本周','2026-10-12'],['本月','2026-10-01'],['本学期','2026-09-01'],['本年度','2026-01-01']]){
    await stats.getByRole('button',{name:label,exact:true}).click();
    await expect(stats.locator('.stats-interval')).toContainText(start);
    if(label==='今天') {
      await expect(stats.locator('.demand-rows')).toContainText('现场登记');
      await capture('day');
    }
  }
  await chooseOption(page,stats.getByRole('combobox',{name:'统计范围'}),'7');
  await expect(stats.locator('.stats-interval')).toContainText('2026-10-09');
  await stats.getByRole('button',{name:'本周',exact:true}).click();
  await expect(stats.locator('.stats-interval')).toContainText('2026-10-12');
  await page.route('**/api/stats/summary?*',async route=>{
    const daily=Object.fromEntries([12,8,9,11].map((total,index)=>[addDays('2026-10-12',index),{total,completed:[10,7,5,9][index],cancelled:index===0?2:0,expired:index===1||index===2?1:0}]));
    await route.fulfill({json:{total:40,completed:31,cancelled:2,expired:2,partial:4,unresolved:2,repaired:24,classified:31,repairSuccessRate:77,linkedRepairs:2,received:1,repairing:3,onsite:8,first:'2026-10-12',last:'2026-10-15',daily,longWait:4,longRepair:7,demand:[12,8,9,11].map((total,index)=>({label:["周一","周二","周三","周四"][index],days:1,total,expired:[0,1,1,0][index],completed:[10,7,5,9][index],averageWait:[20,10,9,15][index],averageRepair:[48,53,60,41][index]})),averageWait:14,waitSamples:34,averageRepair:49,repairSamples:31,overnight:2,firstBacklog:{campus:'南湖',date:'2026-10-14',count:2},
      duty:[{date:'2026-10-15',campusId:'campus-nanhu',present:6,absent:0,support:2,signed:8,upcoming:0},{date:'2026-10-14',campusId:'campus-hunnan',present:5,absent:2,support:1,signed:6,upcoming:0},{date:'2026-10-13',campusId:'campus-nanhu',present:7,absent:1,support:0,signed:7,upcoming:0}],
      availableCampuses:['南湖','浑南'],campuses:{南湖:25,浑南:15},sites:[{label:'南湖',total:25,open:3,expired:1,completed:19,averageWait:16,averageRepair:51,success:74},{label:'浑南',total:15,open:1,expired:1,completed:12,averageWait:11,averageRepair:46,success:83}],faults:{系统:16,硬件:10,其他:5},faultResults:{系统:{partial:2,unresolved:1},硬件:{partial:2,unresolved:1}},technicians:{'20261003':{assignedToName:'周宁',studentId:'20261003',identity:{code:'member',label:'硬件部部员'},started:34,completed:31}}}});
  },{times:1});
  await staffPage(page,'统计分析');
  await expect(chart).toContainText('预约高峰 · 2026-10-12');
  await expect(stats.getByText('部分解决 2 · 未解决 1').first()).toBeVisible();
  async function capture(name:string) {
    const viewport=page.viewportSize();
    if(viewport && viewport.width<700) await page.setViewportSize({...viewport,height:await page.evaluate(()=>document.documentElement.scrollHeight)});
    await page.screenshot({path:info.outputPath(name+'.png'),animations:'disabled',fullPage:true});
    if(viewport && viewport.width<700) await page.setViewportSize(viewport);
  }
  await expect(page.locator('#toast.show')).not.toBeVisible();
  const viewport=page.viewportSize();
  if(viewport){
    const widths=viewport.width<700 ? [320,375,viewport.width]:[1024,viewport.width];
    for (const width of widths){
      await page.setViewportSize({...viewport,width});
      const clipped=await stats.locator('.board-layout > .field-card,.board-summary,.board-kpis article,.flow-totals article,.result-composition,.board-snapshots,.board-overview,.board-site-row,.demand-rows,.board-filters,.board-ranges').evaluateAll(nodes=>nodes.filter(node=>node.scrollWidth>node.clientWidth+1).map(node=>node.className));
      expect(clipped,'宽度 '+width).toEqual([]);
      const attendanceRows=await stats.locator('.board-numbers dd').evaluateAll(nodes=>nodes.map(node=>Math.round(node.getBoundingClientRect().top)));
      expect(new Set(attendanceRows).size).toBe(1);
      if(width<700) expect(await stats.locator('.board-overview').evaluate(node=>node.clientWidth)).toBeGreaterThan(width*0.78);
    }
  }
  await expect(stats.locator('.flow-plot .flow-point')).toHaveCount(4);
  await expect(stats.locator('.result-total strong')).toHaveText('31');
  await expect(stats.locator('.board-speed')).toContainText('超过 30 分钟 4 单');
  await expect(stats.locator('.board-snapshot dd')).toHaveCount(18);
  await page.screenshot({path:info.outputPath('overview.png'),animations:'disabled'});
  await capture('trend');
  await stats.getByRole('button',{name:'仅看缺勤'}).click();
  await expect(stats.locator('.board-duty-list button')).toHaveCount(2);
  const history=await dutyPage(page,'统计与历史');
  await history.getByRole('button',{name:'考勤记录',exact:true}).click();
  const overview=history.getByRole('region',{name:'考勤概览'});
  await expect(overview).toContainText('1 人缺勤');
  await chooseOption(page,history.getByRole('combobox',{name:'统计范围'}),'term');
  await expect(overview).toContainText('1 人多次缺勤');
  const count=queries.length;
  const team=history.getByRole('combobox',{name:'工作身份'});
  await chooseOption(page,team,'maintenance');
  await expect(history.getByRole('button',{name:'查看周宁的个人考勤'})).toHaveCount(0);
  await chooseOption(page,team,'hardware');
  await overview.getByRole('button',{name:/多次缺勤/}).click();
  await history.getByRole('button',{name:'查看周宁的个人考勤'}).click();
  const months=history.locator('.analysis-months button');
  await expect(months).toHaveCount(2);
  expect(queries).toHaveLength(count);
  await capture('assessment');
  await months.filter({hasText:'2026-09'}).click();
  const person=page.getByRole('dialog',{name:'周宁 · 个人考勤'});
  await expect(person.getByRole('textbox',{name:'个人考勤月份'})).toHaveValue('2026-09');
});

test('dashboard opens the selected day in records and duty',async ({page})=>{
  await loginStaff(page);
  await onsiteOrder(page);
  await publishDuty(page,{weekStart:thisWeek});
  const stats=await staffPage(page,'统计分析');
  const request=page.waitForRequest(item=>item.url().includes('/api/appointments?'));
  await stats.getByRole('button',{name:'查看当日工单'}).click();
  expect(new URL((await request).url()).searchParams.get('date')).toBe('2026-10-15');
  await staffPage(page,'统计分析');
  await stats.locator('.board-duty-list button').first().click();
  await expect(page.getByLabel('值班日期').first()).toHaveValue(thisWeek);
});

test('attendance history connects the monthly list and the selected duty day', { tag: ['@smoke', '@mobile-smoke'] }, async ({ page }) => {
  await loginStaff(page);
  const previousWeek = addDays(thisWeek, -7);
  await publishDuty(page, { weekStart: previousWeek });
  const history = await dutyPage(page, '统计与历史');
  await history.getByRole('button', { name: '考勤记录', exact: true }).click();
  await history.getByRole('button', { name: '有缺勤', exact: true }).click();
  await history.getByRole('searchbox').fill('周宁');
  await history.getByRole('button', { name: '查看周宁的个人考勤' }).click();
  const person = page.getByRole('dialog', { name: '周宁 · 个人考勤' });
  await expect(person.getByText('本月接单', { exact: true })).toBeVisible();
  if ((page.viewportSize()?.width ?? 0) <= 700) {
    const bounds = await person.boundingBox();
    expect(bounds?.width).toBe(page.viewportSize()?.width);
  }
  await person.getByRole('button', { name: '查看当日考勤', exact: true }).click();
  const daily = page.getByRole('region', { name: '今日值班', exact: true });
  await expect(daily.getByLabel('值班日期')).toHaveValue(previousWeek);
  const personLink = daily.getByRole('button', { name: '查看周宁的个人考勤', exact: true });
  await expect(personLink).toBeFocused();
  await personLink.click();
  await person.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(history.getByRole('searchbox')).toHaveValue('周宁');
  await expect(history.getByRole('button', { name: '有缺勤', exact: true })).toHaveAttribute('aria-pressed', 'true');

  const reopenedDay = await dutyPage(page, '今日值班');
  await reopenedDay.getByRole('button', { name: '查看周宁的个人考勤' }).click();
  const range = person.getByRole('group', { name: '考勤统计范围' });
  const monthly = range.getByRole('button', { name: '按月查看', exact: true });
  const cumulative = range.getByRole('button', { name: '累计考勤', exact: true });
  const monthInput = person.getByRole('textbox', { name: '个人考勤月份', exact: true });
  const earlierMonth = addDays(`${previousWeek.slice(0, 7)}-01`, -1).slice(0, 7);
  await expect(monthly).toHaveAttribute('aria-pressed', 'true');
  await monthInput.fill(earlierMonth);
  await cumulative.click();
  await expect(cumulative).toHaveAttribute('aria-pressed', 'true');
  await expect(person.getByText('累计接单', { exact: true })).toBeVisible();
  await expect(monthInput).toBeHidden();
  await expect(person.getByRole('button', { name: `查看${previousWeek.slice(0, 7)}考勤` })).toBeVisible();
  await expect(person.getByRole('button', { name: '查看当日考勤' })).toHaveCount(0);
  await monthly.click();
  await expect(monthly).toHaveAttribute('aria-pressed', 'true');
  await expect(monthInput).toHaveValue(earlierMonth);
  await person.getByRole('button', {name:'补录',exact:true}).click();
  const calendar = person.getByRole('region', {name:'选择补录日期'});
  for (const day of ['07','08']) await calendar.getByRole('button', {name:`${earlierMonth}-${day}`,exact:true}).click();
  await calendar.getByRole('button', {name:'补录 2 天'}).click();
  await expect(person.getByRole('status')).toHaveText('已补录 2 天');
  await person.getByRole('button', {name:'补录',exact:true}).click();
  await expect(calendar.getByRole('button', {name:`${earlierMonth}-07 已签到`})).toBeDisabled();
});

test(
  'student books against the real capacity service, signs, and opens the private result',
  { tag: ['@smoke', '@mobile-smoke'] },
  async ({ page }) => {
    await runWorkflow(
      'ui-student-booking',
      'initial',
      [
        ['initial', 'BOOK', 'booked'],
        ['booked', 'PRIVATE_RESULT', 'privateResult']
      ],
      [
        {
          event: 'BOOK',

          run: async () => {
            await page.goto('/');
            await chooseTime(page);
            await fillDevice(page, { studentId: '20269991' });
            const college = page.locator('select[name=college]');
            await expect(college.locator('option')).toHaveText(['请选择学院', ...NEU_COLLEGES]);
            await college.selectOption('教职工');
            await goReview(page);
            await submitStudent(page);
            await expect(page.locator('#success-summary')).toContainText('南湖测试维修室');
          }
        },
        {
          event: 'PRIVATE_RESULT',

          run: async () => {
            await page.locator('#view-created-appointment').click();
            await expect(page.locator('#appointment-detail')).toBeVisible();
            await expect(page.locator('#appointment-detail')).toContainText('教职工');
            await expect(page.locator('#appointment-detail')).not.toContainText('操作历史');
          }
        }
      ]
    );
  }
);

test('working campus isolates data, survives navigation and reload, and resets between logins', async ({
  page
}) => {
  let orders: Record<string, FieldOrder>, work: import("@playwright/test").Locator, campus: import("@playwright/test").Locator;

  await runWorkflow(
    'ui-working-campus',
    'initial',
    [
      ['initial', 'LOGIN', 'nanhu'],
      ['nanhu', 'SWITCH', 'hunnan'],
      ['hunnan', 'NAVIGATE', 'hunnan'],
      ['hunnan', 'RELOAD', 'hunnan'],
      ['hunnan', 'LOGOUT', 'loggedOut'],
      ['loggedOut', 'MEMBER_LOGIN', 'singleCampus'],
      ['singleCampus', 'MEMBER_LOGOUT', 'loggedOut'],
      ['loggedOut', 'ROOT_LOGIN', 'nanhu']
    ],
    [
      {
        event: 'LOGIN',

        run: async () => {
          await loginStaff(page, 'root001', process.env.E2E_ROOT_PASSWORD);
          orders = {};
          for (const [index, campus] of ['南湖', '浑南'].entries())
            orders[campus] = await onsiteOrder(page, {
              campus,
              studentId: String(20271000 + index),
              name: '校区选择回归' + campus
            });
          await staffPage(page, '今日工作');
          work = page.locator('.field-content');
          campus = work.getByRole('group', { name: '接待校区', exact: true });
          await expect(
            campus.getByRole('button', { name: '切换校区，当前南湖', exact: true })
          ).toBeVisible();
          await staffPage(page, '今日工作');
          await expect(
            work.getByRole('button').filter({ hasText: present(orders['南湖']).id })
          ).toBeVisible();
        }
      },
      {
        event: 'SWITCH',

        run: async () => {
          const { promise: boardReady, resolve: releaseBoard } = Promise.withResolvers<void>();
          await page.route('**/api/field/board*', async (route) => {
            if (new URL(route.request().url()).searchParams.get('campusId') === 'campus-hunnan')
              await boardReady;
            await route.continue();
          });
          try {
            await campus.getByRole('button', { name: '切换校区，当前南湖', exact: true }).click();
            await expect(
              work.getByRole('button').filter({ hasText: orders['南湖'].id })
            ).not.toBeVisible();
            await expect(work).toHaveAttribute('aria-busy', 'true');
          } finally {
            releaseBoard();
          }
          await expect(
            work.getByRole('button').filter({ hasText: orders['浑南'].id })
          ).toBeVisible();
          await expect(
            work.getByRole('button').filter({ hasText: orders['南湖'].id })
          ).not.toBeVisible();
        }
      },
      {
        event: 'NAVIGATE',

        run: async () => {
          await staffPage(page, '个人中心');
          await expect(
            work
              .getByRole('group', { name: '签到校区', exact: true })
              .getByRole('button', { name: '南湖', exact: true })
          ).toHaveAttribute('aria-pressed', 'true');
          await staffPage(page, '今日工作');
          await staffPage(page, '今日工作');
          await expect(
            campus.getByRole('button', { name: '切换校区，当前浑南', exact: true })
          ).toBeVisible();
        }
      },
      {
        event: 'RELOAD',

        run: async () => {
          await page.reload();
          await staffPage(page, '今日工作');
          await expect(
            campus.getByRole('button', { name: '切换校区，当前浑南', exact: true })
          ).toBeVisible();
          await expect(
            work.getByRole('button').filter({ hasText: orders['浑南'].id })
          ).toBeVisible();
        }
      },
      {
        event: 'LOGOUT',

        run: async () => {
          await staffPage(page, '个人中心');
          await work.getByRole('button', { name: '退出登录', exact: true }).click();
          await expect(page.locator('#login-id')).toBeVisible();
        }
      },
      {
        event: 'MEMBER_LOGIN',

        run: async () => {
          await loginStaff(page, '20261003', 'StaffTest!2026');
          await staffPage(page, '今日工作');
          await expect(campus.getByText('南湖', { exact: true })).toBeVisible();
          await expect(campus.getByRole('button')).toHaveCount(0);
        }
      },
      {
        event: 'MEMBER_LOGOUT',

        run: async () => {
          await staffPage(page, '个人中心');
          await work.getByRole('button', { name: '退出登录', exact: true }).click();
          await expect(page.locator('#login-id')).toBeVisible();
        }
      },
      {
        event: 'ROOT_LOGIN',

        run: async () => {
          await loginStaff(page, 'root001', process.env.E2E_ROOT_PASSWORD);
          await staffPage(page, '今日工作');
          await expect(
            campus.getByRole('button', { name: '切换校区，当前南湖', exact: true })
          ).toBeVisible();
        }
      }
    ]
  );
});

test(
  'hardware staff receive photos, correct a repair and keep internal notes out of the student result',
  { tag: ['@smoke', '@mobile-smoke'] },
  async ({ page }) => {
    let created: AppointmentCredential, dialog: import("@playwright/test").Locator;

    await runWorkflow(
      'ui-repair',
      'initial',
      [
        ['initial', 'RECEIVE_AND_START', 'repairing'],
        ['repairing', 'FINISH', 'completed'],
        ['completed', 'CORRECT', 'corrected'],
        ['corrected', 'CUSTOMER_VIEW', 'privateResult']
      ],
      [
        {
          event: 'RECEIVE_AND_START',

          run: async () => {
            await page.goto('/');
            await chooseTime(page);
            await fillDevice(page, { studentId: '20269992' });
            await goReview(page);
            const bookingResponse = page.waitForResponse(response =>
              new URL(response.url()).pathname === '/api/appointments' &&
              response.request().method() === 'POST' && response.status() === 201
            );
            await submitStudent(page);
            created = await (await bookingResponse).json();
            await loginStaff(page, '20261003', 'StaffTest!2026');
            await staffPage(page, '今日工作');
            await staffPage(page, '今日工作');
            await page.getByRole('button').filter({ hasText: created.id }).click();
            dialog = page.getByRole('dialog', { name: '维修工单' });
            for (const side of ['正面', '背面'])
              await dialog
                .getByLabel(`设备${side}照片`, { exact: true })
                .setInputFiles({ name: side + '.png', mimeType: 'image/png', buffer: PHOTO });
            await dialog.getByRole('button', { name: '接收并开始维修', exact: true }).click();
            await expect(dialog.locator('.repair-summary-fields').getByText('周宁', { exact: true })).toBeVisible();
          }
        },
        {
          event: 'FINISH',

          run: async () => {
            await dialog.getByLabel('部分解决', { exact: true }).check();
            await dialog.getByLabel('简短处理说明').fill('系统恢复，键盘仍需更换（内部）');
            await dialog.getByRole('button', { name: '结束本次服务' }).click();
            await expect(dialog.getByRole('button', { name: '更正结果' })).toBeVisible();
          }
        },
        {
          event: 'CORRECT',

          run: async () => {
            await dialog.getByRole('button', { name: '更正结果' }).click();
            await dialog.getByLabel('已解决', { exact: true }).check();
            await dialog.getByLabel('简短处理说明').fill('键盘更换后通过复核（内部）');
            await dialog.getByRole('button', { name: '保存结果更正' }).click();
            await expect(dialog.getByText('键盘更换后通过复核（内部）', { exact: true })).toBeVisible();
            await expect(dialog.getByText('已解决', { exact: true })).toBeVisible();
          }
        },
        {
          event: 'CUSTOMER_VIEW',

          run: async () => {
            // The public HTTP projection must stay private even when the UI omits fields.
            const customer = await page.request.get(`/api/appointments/${created.id}`, {
              headers: { 'X-Appointment-Token': created.accessToken }
            });
            expect(customer.ok()).toBeTruthy();
            const visible = await customer.json();
            expect(visible.outcome).toBe('repaired');
            expect(JSON.stringify(visible)).not.toMatch(/内部|repairNote|actorAccount|before_json/);
            await page.goto('/#lookup');
            await page.getByRole('button', { name: /笔记本.*联想/ }).click();
            const liquidMetal = page
              .locator('#detail-information dl > div')
              .filter({ has: page.getByText('液金散热', { exact: true }) });
            await expect(liquidMetal.locator('dd')).toHaveText('不清楚');
          }
        }
      ]
    );
  }
);

test('office reception lets hardware take over and a manager finish with the original owner', async ({
  page,
  context
}) => {
  let created: FieldOrder, dialog: import("@playwright/test").Locator;

  await runWorkflow(
    'ui-office-reception',
    'initial',
    [
      ['initial', 'OFFICE_RECEIVE', 'received'],
      ['received', 'HARDWARE_START', 'repairing'],
      ['repairing', 'MANAGER_FINISH', 'completed']
    ],
    [
      {
        event: 'OFFICE_RECEIVE',

        run: async () => {
          await loginStaff(page, '20261001', 'StaffTest!2026');
          await staffPage(page, '今日工作');
          created = await onsiteOrder(page, { name: '共同值班同学' });
          await staffPage(page, '今日工作');
          await page.getByRole('button').filter({ hasText: created.id }).click();
          dialog = page.getByRole('dialog', { name: '维修工单' });
          await expect(
            dialog.getByRole('button', { name: '接收并开始维修', exact: true })
          ).toHaveCount(0);
          for (const side of ['正面', '背面'])
            await dialog
              .getByLabel(`设备${side}照片`, { exact: true })
              .setInputFiles({ name: side + '.png', mimeType: 'image/png', buffer: PHOTO });
          await dialog.getByRole('button', { name: '仅接收设备', exact: true }).click();
          await expect(dialog.getByRole('button', { name: '仅接收设备', exact: true })).toHaveCount(
            0
          );
        }
      },
      {
        event: 'HARDWARE_START',

        run: async () => {
          const worker = await context.newPage();
          await loginStaff(worker, '20261003', 'StaffTest!2026');
          await staffPage(worker, '今日工作');
          await worker.getByRole('button').filter({ hasText: created.id }).click();
          const workDialog = worker.getByRole('dialog', { name: '维修工单' });
          await expect(workDialog.getByLabel('设备正面照片', { exact: true })).toHaveCount(0);
          await workDialog.getByRole('button', { name: '开始维修', exact: true }).click();
          await expect(
            workDialog.getByRole('button', { name: '结束本次服务', exact: true })
          ).toBeVisible();
        }
      },
      {
        event: 'MANAGER_FINISH',

        run: async () => {
          await page.reload();
          await staffPage(page, '今日工作');
          await page.getByRole('button').filter({ hasText: created.id }).click();
          await dialog.getByLabel('部分解决', { exact: true }).check();
          await dialog.getByLabel('简短处理说明').fill('系统恢复，键盘仍需更换');
          await dialog.getByRole('button', { name: '结束本次服务', exact: true }).click();
          await expect(dialog.getByText('系统恢复，键盘仍需更换', { exact: true })).toBeVisible();
          await expect(dialog.getByText('部分解决', { exact: true })).toBeVisible();
          await expect(dialog.locator('.repair-summary-fields').getByText('周宁', { exact: true })).toBeVisible();
        }
      }
    ]
  );
});

test('member availability produces a published shift visible after reloading', { tag: '@smoke' }, async ({
  page,
  context
}) => {
  await loginStaff(page, '20261003');
  let personal = await dutyPage(page, '我的值班');
  await personal.getByRole('textbox', { name: '所在周', exact: true }).fill(nextWeek);
  await personal.getByRole('button', { name: '修改通常时间', exact: true }).click();
  await personal.getByRole('checkbox', { name: '周一', exact: true }).check();
  await personal.getByRole('button', { name: '保存空闲', exact: true }).click();
  await expect(personal.getByRole('button', { name: '修改通常时间', exact: true })).toBeVisible();
  const manager = await context.newPage();
  await loginStaff(manager, '20261001');
  const planner = await dutyPage(manager, '安排下周');
  await planner.getByRole('textbox', { name: '所在周', exact: true }).fill(nextWeek);
  await planner.getByRole('button', { name: '生成建议班表', exact: true }).click();
  await expect(planner.locator('.duty-assignee').getByRole('button', { name: '周宁', exact: true })).toBeVisible();
  await planner.getByRole('button', { name: '发布班表', exact: true }).click();
  await manager.getByRole('dialog', { name: '发布前确认', exact: true }).getByRole('button', { name: '确认发布', exact: true }).click();
  await expect(planner.getByText('班表已发布', { exact: true })).toBeVisible();
  await page.reload();
  personal = await dutyPage(page, '我的值班');
  await personal.getByRole('textbox', { name: '所在周', exact: true }).fill(nextWeek);
  await expect(personal.getByRole('article').filter({ hasText: nextWeek })).toContainText('维修');
});

test.describe('member duty exchanges', () => {
  test.use({ workflowTime: '2026-10-13T02:00:00Z' });

  test('shows both shifts, exchanges once, and removes expired controls on an open page', { tag: ['@smoke', '@mobile-smoke'] }, async ({ page: manager, browser, workflowTime }, info) => {
    const dutyDate = dateKey(new Date(workflowTime));
    const targetDate = addDays(dutyDate, 1);
    const otherDutyDate = addDays(dutyDate, 2);
    await loginStaff(manager);
    await publishDuty(manager, {
      weekStart: thisWeek, businessDate: dutyDate,
      additionalShifts: [
        { memberId: 'member-20261002', businessDate: targetDate },
        { memberId: 'member-20261003', businessDate: otherDutyDate }
      ]
    });
    const options = {
      ...info.project.use,
      baseURL: new URL(manager.url()).origin
    };
    const workerContext = await browser.newContext(options);
    const recipientContext = await browser.newContext(options);
    try {
      await workerContext.clock.install({ time: new Date(workflowTime) });
      await recipientContext.clock.install({ time: new Date(workflowTime) });
      const page = await workerContext.newPage();
      await loginStaff(page, '20261003');
      const personal = await dutyPage(page, '我的值班');
      const shifts = personal.getByRole('region', { name: '我的本周班次', exact: true });
      const otherShift = shifts.getByRole('article').filter({ hasText: otherDutyDate });
      const recipientPage = await recipientContext.newPage();
      const send = async (originalDate: string, newDate: string) => {
        const shift = shifts.getByRole('article').filter({ hasText: originalDate });
        await shift.getByRole('button', { name: '申请调班', exact: true }).click();
        await expect(otherShift.getByRole('combobox', { name: '调班对象' })).toHaveCount(0);
        await shift.getByRole('combobox', { name: '调班对象', exact: true }).click();
        const exchanges = page.getByRole('group', { name: '调换', exact: true });
        await expect(page.getByRole('group', { name: '顶岗', exact: true }).getByRole('option').first()).toBeVisible();
        await exchanges.getByRole('option', { name: new RegExp(`陈宇.*${formatDate(newDate)}.*维修.*19:00`) }).click();
        await expect(shift.locator('form dl > div').nth(0)).toContainText(`原班次${formatDate(originalDate)}`);
        await expect(shift.locator('form dl > div').nth(1)).toContainText(`调换后${formatDate(newDate)}`);
        await shift.getByRole('button', { name: '发送邀请', exact: true }).click();
        await expect(personal.getByText('待对方确认', { exact: true })).toBeVisible();
        await expect(shift.getByRole('status')).toHaveText('已有调班请求待确认');
        await expect(shift.getByRole('button', { name: '申请调班', exact: true })).toHaveCount(0);
      };
      await send(dutyDate, targetDate);
      const sent = personal.getByRole('article').filter({ hasText: '待对方确认' });
      const footer = present(await sent.locator('footer').boundingBox());
      const withdraw = present(await sent.getByRole('button', { name: '撤回请求' }).boundingBox());
      expect(Math.abs(footer.x + footer.width - withdraw.x - withdraw.width)).toBeLessThan(2);
      expect(withdraw.height).toBeGreaterThanOrEqual(44);
      await loginStaff(recipientPage, '20261002');
      const initialWorkbench = await staffPage(recipientPage, '今日工作');
      const requestsTodo = initialWorkbench.getByRole('region', { name: '待查看的调班请求' });
      await expect(requestsTodo).toContainText('一份值班调换请求待查看');
      await requestsTodo.getByRole('button', { name: '查看', exact: true }).click();
      const recipient = recipientPage.getByRole('region', { name: '调班请求', exact: true });
      await expect(recipient.getByRole('heading', { name: '调班请求' })).toBeFocused();
      const received = recipient.getByRole('article').filter({ hasText: '待你确认' });
      const recipientShifts = recipientPage.getByRole('region', { name: '我的本周班次', exact: true });
      await expect(recipientShifts.getByRole('status')).toHaveText('请先处理收到的调班请求');
      await expect(recipientShifts.getByRole('button', { name: '申请调班', exact: true })).toHaveCount(0);
      await expect(received.locator('dl > div').nth(0)).toContainText(`原班次${formatDate(targetDate)}`);
      await expect(received.locator('dl > div').nth(1)).toContainText(`调换后${formatDate(dutyDate)}`);
      await expect(received).toContainText(`${formatDate(dutyDate)} 18:30 前确认`);
      await received.getByRole('button', { name: '同意', exact: true }).click();
      await expect(recipient.getByText('已调换', { exact: true })).toBeVisible();
      await expect(recipientShifts.getByRole('article').filter({ hasText: dutyDate }).getByRole('button', { name: '申请调班' })).toBeVisible();
      await staffPage(page, /^(我的)?值班$/);
      await expect(shifts.getByRole('article').filter({ hasText: dutyDate })).toHaveCount(0);
      await expect(otherShift.getByRole('button', { name: '申请调班' })).toBeEnabled();
      await send(targetDate, dutyDate);
      await staffPage(recipientPage, /^(我的)?值班$/);
      await expect(received.getByRole('button', { name: '同意', exact: true })).toBeVisible();
      const workbenchPage = await recipientContext.newPage();
      const recipientToken = await recipientPage.evaluate(() => sessionStorage.getItem('pioneerToken'));
      await workbenchPage.addInitScript((token) => sessionStorage.setItem('pioneerToken', token), present(recipientToken));
      await workbenchPage.goto('/staff/');
      const workbench = await staffPage(workbenchPage, '今日工作');
      const pending = workbench.getByRole('region', { name: '待查看的调班请求' });
      await expect(pending).toBeVisible();
      const cutoff = new Date(`${dutyDate}T18:30:00+08:00`);
      await recipientContext.clock.fastForward(cutoff.getTime() - (await recipientPage.evaluate(() => Date.now())) + 1000);
      await expect(recipient.getByText('已过调换期限', { exact: true })).toBeVisible();
      await expect(recipient.getByRole('button', { name: '同意', exact: true })).toHaveCount(0);
      await expect(pending).toHaveCount(0);
    } finally {
      await workerContext.close();
      await recipientContext.close();
    }
  });
});

test('a member can invite someone without a shift to take over', { tag: ['@smoke', '@mobile-smoke'] }, async ({ page, context }) => {
  await loginStaff(page);
  const dutyDate = dateKey(new Date(WORKFLOW_TIME));
  await publishDuty(page, { weekStart: thisWeek, businessDate: dutyDate });
  const worker = await context.newPage();
  await loginStaff(worker, '20261003');
  const personal = await dutyPage(worker, '我的值班');
  const shift = personal.getByRole('article').filter({ hasText: dutyDate });
  await expect(shift.getByRole('button')).toHaveCount(1);
  await shift.getByRole('button', { name: '申请调班', exact: true }).click();
  const picker = shift.getByRole('combobox', { name: '调班对象', exact: true });
  await picker.click();
  const candidates = worker.getByRole('group', { name: '顶岗', exact: true });
  await expect(candidates.getByRole('option', { name: /预览负责人/ })).toHaveCount(0);
  await candidates.getByRole('option', { name: /陈宇/ }).click();
  await shift.getByRole('button', { name: '发送邀请', exact: true }).click();
  await expect(personal.getByText('邀请已发出', { exact: true })).toBeVisible();
  await expect(shift.getByRole('status')).toHaveText('已有调班请求待确认');
  const receiver = await context.newPage();
  await loginStaff(receiver, '20261002');
  const recipient = await dutyPage(receiver, '我的值班');
  const received = recipient.getByRole('article').filter({ hasText: '顶岗 · 来自 周宁' });
  await received.getByRole('button', { name: '同意', exact: true }).click();
  await expect(received.getByText('已顶岗', { exact: true })).toBeVisible();
  const planner = await dutyPage(page, '安排下周');
  await planner.getByRole('textbox', { name: '所在周', exact: true }).fill(thisWeek);
  const changed = planner.locator('.duty-assignee').filter({ hasText: '自行接替' });
  await changed.getByRole('button', { name: '陈宇', exact: true }).click();
  const details = page.getByRole('dialog', { name: '陈宇', exact: true });
  await expect(details).toContainText('由周宁改为陈宇');
  await details.getByRole('button', { name: '恢复原值班人到草稿' }).click();
  await expect(planner.getByText('未发布草稿', { exact: true })).toBeVisible();
  await planner.getByRole('button', { name: '发布班表', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '发布前确认' })).toContainText('发布后将覆盖以下成员自行确认的安排');
  await page.getByRole('button', { name: '确认发布', exact: true }).click();
  await expect(planner.getByText('班表已发布', { exact: true })).toBeVisible();
  await expect(changed).toHaveCount(0);
  await expect(planner.locator('.duty-assignee').getByRole('button', { name: '周宁', exact: true })).toBeVisible();
});

test('daytime supplementation explains its default time without changing attendance', async ({
  page
}) => {
  await loginStaff(page, '20261001');
  const daily = await dutyPage(page, '今日值班');
  await daily.getByRole('button', { name: '补录其他人员', exact: true }).click();
  const form = page.getByRole('dialog', { name: '补记漏签', exact: true });
  await chooseOption(
    page,
    form.getByRole('combobox', { name: '工作人员', exact: true }),
    'member-20261003'
  );
  await form.getByLabel('补录或修正原因').fill('白天已核实到岗，补录当天考勤');
  await form.getByRole('button', { name: '保存考勤', exact: true }).click();
  await expect(form.getByRole('alert')).toHaveText(
    '补录默认记为当天 19:00，目前尚未到该时间，请在 19:00 后补录'
  );
  await expect(form).toBeVisible();
});

test('automatic absence and historical arrival correction update the selected member', async ({
  page
}) => {
  await loginStaff(page, '20261001');
  await publishDuty(page, { weekStart: thisWeek });
  const daily = await dutyPage(page, '今日值班');
  await daily.getByLabel('值班日期').fill(thisWeek);
  const person = daily.getByRole('article').filter({ hasText: '周宁' });
  await expect(person.getByText('缺勤', { exact: true })).toBeVisible();
  await expect(person.getByRole('button', { name: /确认未到|撤销未到|确认到场/ })).toHaveCount(0);
  await person.getByRole('button', { name: '补记漏签', exact: true }).click();
  const correction = page.getByRole('dialog', { name: '补记漏签', exact: true });
  await expect(correction).toContainText('周宁');
  await expect(correction.getByRole('textbox', { name: '实际到场时间', exact: true })).toHaveCount(
    0
  );
  await correction.getByLabel('补录或修正原因').fill('现场已核实漏签');
  await correction.getByRole('button', { name: '保存考勤', exact: true }).click();
  await expect(person.getByText('已签到', { exact: true })).toBeVisible();
  await person.getByRole('button', { name: '修正时间', exact: true }).click();
  const adjustment = page.getByRole('dialog', { name: '修正签到时间', exact: true });
  await adjustment.getByRole('button', { name: '选择实际到场时间', exact: true }).click();
  await expect(adjustment.getByRole('spinbutton', { name: '小时十位', exact: true })).toBeVisible();
  const theme = await adjustment.locator('.workspace-time-popover').evaluate((panel) => {
    const properties = ['background-image', 'color', 'padding', 'border-radius'];
    const read = (node: Element) => {
      const button = node.querySelector('.time-picker-actions button');
      if (!button) throw new Error('Missing time picker action');
      const style = getComputedStyle(button);
      return properties.map((property) => style.getPropertyValue(property));
    };
    const nested = read(panel);
    const standalone = panel.cloneNode(true);
    if (!(standalone instanceof Element)) throw new Error('Expected a time picker element');
    document.body.append(standalone);
    const expected = read(standalone);
    standalone.remove();
    return { nested, expected };
  });
  expect(theme.nested).toEqual(theme.expected);
  await page.keyboard.press('Escape');
  await expect(adjustment).toBeVisible();
  await expect(adjustment.getByRole('textbox', { name: '实际到场时间', exact: true })).toHaveValue(
    '19:00'
  );
  await adjustment.getByRole('textbox', { name: '实际到场时间', exact: true }).fill('19:08');
  await adjustment.getByLabel('补录或修正原因').fill('现场核实实际到场时间');
  await adjustment.getByRole('button', { name: '保存考勤', exact: true }).click();
  await expect(person).toContainText('19:08');
  await person.getByRole('button', { name: '查看周宁的签到详情', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toContainText('按班次开始时间');
});

test('temporary attendance uses the selected historical date and campus without a time picker', async ({
  page
}) => {
  await loginStaff(page);
  const daily = await dutyPage(page, '今日值班');
  await daily
    .getByRole('group', { name: '考勤校区', exact: true })
    .getByRole('button', { name: '浑南', exact: true })
    .click();
  const day = addDays(thisWeek, -5);
  await daily.getByLabel('值班日期').fill(day);
  await staffPage(page, /^(我的)?值班$/);
  await daily.getByRole('button', { name: '补录其他人员', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '补记漏签', exact: true });
  await expect(dialog).toContainText(`${day} · 浑南`);
  await expect(dialog.locator('.workspace-date-field,.workspace-time-field')).toHaveCount(0);
  await chooseOption(
    page,
    dialog.getByRole('combobox', { name: '工作人员', exact: true }),
    'member-20261004'
  );
  await dialog.getByLabel('补录或修正原因').fill('已核实历史漏签');
  await dialog.getByRole('button', { name: '保存考勤', exact: true }).click();
  await expect(dialog).toBeHidden();
  const person = daily.getByRole('article').filter({ hasText: '许晨' });
  await expect(person).toContainText('临时支援');
  await expect(person).toContainText('19:00');
  await person.getByRole('button', { name: '查看许晨的签到详情', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('按班次开始时间');
  await page.keyboard.press('Escape');
  await page.reload();
  const reloaded = await dutyPage(page, '今日值班');
  await reloaded
    .getByRole('group', { name: '考勤校区', exact: true })
    .getByRole('button', { name: '浑南', exact: true })
    .click();
  await reloaded.getByLabel('值班日期').fill(day);
  await expect(reloaded.getByRole('article').filter({ hasText: '许晨' })).toContainText('19:00');
});

test('save-and-switch retains a failed draft and navigates only after a successful save', async ({
  page
}) => {
  let time: import("@playwright/test").Locator, next: "08:00" | "09:00", rejectSave: (route: import("@playwright/test").Route) => Promise<void>;

  await runWorkflow(
    'ui-save-draft',
    'initial',
    [
      ['initial', 'OPEN_EDITOR', 'editing'],
      ['editing', 'REJECT_SAVE', 'failed'],
      ['failed', 'RETRY_SAVE', 'saved']
    ],
    [
      {
        event: 'OPEN_EDITOR',

        run: async () => {
          await loginStaff(page, '20261001');
          await staffPage(page, '预约配置');
          await page.getByRole('button', { name: '放号时间', exact: true }).click();
          time = page.getByLabel('放号时间（北京时间）');
          await expect(time).toBeEnabled();
        }
      },
      {
        event: 'REJECT_SAVE',

        run: async () => {
          const original = await time.inputValue();
          next = original === '08:00' ? '09:00' : '08:00';
          await time.fill(next);
          rejectSave = (route: import('@playwright/test').Route) =>
            route.request().method() === 'PATCH'
              ? route.fulfill({ status: 503, json: { error: '测试保存失败' } })
              : route.continue();
          await page.route('**/api/booking-settings', rejectSave);
          await (await navigationEntry(page, '预约记录')).click();
          await page.getByRole('button', { name: '保存并继续', exact: true }).click();
          await expect(page.getByRole('dialog')).toContainText('测试保存失败');
          await expect(time).toHaveValue(next);
          const before = await staffApi<ManagedBookingDto>(
            page,
            '/api/booking-settings/manage?campus=' + encodeURIComponent('南湖'),
            null,
            'GET'
          );
          expect(before.settings.releaseTime).toBe(original);
        }
      },
      {
        event: 'RETRY_SAVE',

        run: async () => {
          await page.unroute('**/api/booking-settings', rejectSave);
          await page.getByRole('button', { name: '保存并继续', exact: true }).click();
          await expect(page.getByRole('heading', { name: '预约记录', exact: true })).toBeVisible();
          await expect(page.getByRole('dialog')).toHaveCount(0);
          const after = await staffApi<ManagedBookingDto>(
            page,
            '/api/booking-settings/manage?campus=' + encodeURIComponent('南湖'),
            null,
            'GET'
          );
          expect(after.settings.releaseTime).toBe(next);
        }
      }
    ]
  );
});
