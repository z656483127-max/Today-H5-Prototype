const { answerDialog } = require('./dialogs.cjs');
const { test, expect } = require('@playwright/test');
const { account, password } = require('../../../e2e/local.json');

async function open(page) {
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation').getByText('明天').click();
  await page.getByText('更多：快捷入口、此刻情境、判断与回顾',{exact:true}).click();
  // Wait for the initial client-side resource before interacting with server-rendered tabs.
  await expect(page.getByRole("tabpanel", { name: "日程" }).getByRole("article").first()).toBeVisible();
}
const tab = (page, name) => page.getByRole('tab', { name, exact: true }).click();
const button = (page, name) => page.getByRole('button', { name, exact: true });

test('日程保留重复规则与提醒，目标只提交进度，项目归档和恢复', async ({ page }) => {
  const items = {
    events: { id: 'e', title: '晨会', start: '2026-12-01T01:00:22Z', recurring: true, reminders: [10] },
    goals: { id: 'g', name: '阅读', current: 1, target: 10, unit: '本' },
    projects: { id: 'p', name: '冬季计划', status: 'active', taskCount: 2 },
  };
  const patches = [];
  for (const [kind, item] of Object.entries(items)) {
    await page.route('**/api/tomorrow/' + kind, route => route.fulfill({ json: { items: [item] } }));
    await page.route('**/api/tomorrow/' + kind + '/' + item.id, route => {
      const req = route.request();
      patches.push([req.method(), req.postDataJSON()]);
      Object.assign(item, req.postDataJSON());
      return route.fulfill({ json: { ok: true, conflict: kind === 'events' } });
    });
  }
  await open(page);
  await button(page, '编辑日程').click();
  await page.getByLabel('地点').fill('会议室');
  await button(page, '保存').click();
  await answerDialog(page, true);
  await expect(page.getByText(/与其他日程时间冲突/)).toBeVisible();
  await expect(page.getByText(/会议室/)).toBeVisible();
  await tab(page, '目标');
  await button(page, '编辑目标').click();
  await page.getByLabel('已完成').fill('4');
  await button(page, '保存').click();
  await expect(page.getByText('4 / 10本')).toBeVisible();
  await tab(page, '项目');
  await button(page, '归档项目').click();
  await button(page, '恢复项目').click();
  await expect(button(page, '归档项目')).toBeVisible();
  expect(patches).toEqual([['PATCH', { location: '会议室' }], ['PATCH', { current: 4 }],
    ['PATCH', { status: 'archived' }], ['PATCH', { status: 'active' }]]);
});

test('习惯按服务端日期打卡与撤销，取消删除不写入', async ({ page }) => {
  const today = '2026-11-30';
  const writes = [];
  const habit = { name: '晨练', id: 'h', streak: 0, checkedToday: false };
  await page.route('**/api/tomorrow/habits', route => route.fulfill({ json: { today, items: [habit] } }));
  await page.route('**/api/tomorrow/habits/**', route => {
    const req = route.request();
    writes.push([req.method(), req.url().split('/habits/')[1], req.postDataJSON()]);
    habit.checkedToday = req.method() === 'POST';
    return route.fulfill({ json: { ok: true } });
  });
  await open(page);
  await tab(page, '习惯');
  await button(page, '今日打卡').click();
  await button(page, '撤销打卡').click();
  await button(page, '删除习惯').click();
  await answerDialog(page, false);
  await expect(button(page, '今日打卡')).toBeVisible();
  expect(writes).toEqual([['POST', 'h/checkin', { day: today }], ['DELETE', 'h/checkin?day=' + today, null]]);
});

test('周月统计切换不触发复盘，按需生成并提示保存失败', async ({ page }) => {
  const writes = [];
  await page.route('**/api/tomorrow/stats/*', route => route.fulfill({ json: {
    period: { label: '统计摘要' }, trend: [], heatmap: [],
    scorecard: { taskCompletion: { done: 1, total: 4, rate: 0.25 }, habitCheckin: { available: false },
      scheduleCount: { count: 1 }, memoryAdded: { count: 2 } },
    report: route.request().url().endsWith('monthly') ? { source: 'rule', text: '已有月报' } : null,
  } }));
  await page.route('**/api/tomorrow/review', route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { persisted: false, report: { source: 'model', text: '本周回顾' } } });
  });
  await open(page);
  await tab(page, '复盘统计');
  await expect(page.getByText(/任务完成 1\/4 · 25%/)).toBeVisible();
  await tab(page, '本月');
  await expect(page.getByText('已有月报')).toBeVisible();
  await expect(button(page, '生成复盘')).toHaveCount(0);
  await button(page, '重新生成复盘').click();
  await answerDialog(page, false);
  await tab(page, '本周');
  expect(writes).toEqual([]);
  await button(page, '生成复盘').click();
  await expect(page.getByText('本周回顾')).toBeVisible();
  await expect(page.getByText(/报告未保存/)).toBeVisible();
  expect(writes).toEqual([{ kind: 'week' }]);
  await button(page, '重新生成复盘').click();
  await answerDialog(page, true);
  await expect.poll(() => writes).toEqual([{ kind: 'week' }, { kind: 'week', force: true }]);
});
