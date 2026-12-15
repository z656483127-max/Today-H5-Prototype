const { answerDialog } = require('./dialogs.cjs');
const { test, expect } = require('@playwright/test');
const { account, password } = require('../../../e2e/local.json');

async function open(page) {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation', { name: '工作台' }).getByText('任务').click();
}
const tab = async page => {
  await button(page, '任务工具').click();
  await button(page, '后台任务').click();
};
const button = (page, name) => page.getByRole('button', { name, exact: true });
const task = { taskId: 'at-123456789abc', name: '整理调研', updatedAt: Date.now(),
  conversationId: 'main', status: 'running', steps: [{ text: '核对资料' }] };

test('后台任务按需读取，关闭派发仍可停止，冲突回读终态', async ({ page }) => {
  let reads = 0;
  let current = task;
  const writes = [];
  await page.route('**/api/tomorrow/agent-tasks', route => {
    if (route.request().method() === 'GET') {
      reads++;
      return route.fulfill({ json: { enabled: false, items: [current] } });
    }
    writes.push(route.request().postDataJSON());
    current = { ...task, status: 'succeeded', result: { report: '调研报告正文' } };
    return route.fulfill({ status: 409, json: { message: '已结束' } });
  });
  await open(page);
  expect(reads).toBe(0);
  await tab(page);
  await expect(page.getByText(/核对资料/).first()).toBeVisible();
  await expect(button(page, '新建后台任务')).toHaveCount(0);
  await button(page, '停止任务').click();
  await answerDialog(page, false);
  expect(writes).toEqual([]);
  await button(page, '停止任务').click();
  await answerDialog(page, true);
  await expect(page.getByText(/任务状态已变化/)).toBeVisible();
  await page.getByText('查看报告').click();
  await expect(page.getByText('调研报告正文')).toBeVisible();
  expect(writes).toEqual([{ action: 'stop', taskId: task.taskId }]);
  await expect(button(page, '停止任务')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('后台任务只经对话派发，回答前保护已有草稿', async ({ page }) => {
  const sent = [];
  let items = [];
  await page.route('**/api/tomorrow/agent-tasks', route =>
    route.fulfill({ json: { enabled: true, items } }));
  await page.route('**/api/chat', route => {
    const body = route.request().postDataJSON();
    sent.push(body);
    items = [{ ...task, status: 'pending_user_answer', question: { text: '调研范围？', options: ['国内', '海外'] } }];
    return route.fulfill({ contentType: 'text/event-stream', body:
      'event: message.delta\ndata: {"delta":"收到"}\n\nevent: turn.completed\ndata: ' +
      JSON.stringify({ turnId: body.turnId }) + '\n\n' });
  });
  await open(page);
  await tab(page);
  await expect(page.getByText('暂无后台任务。')).toBeVisible();
  await page.getByLabel('任务要求').fill('整理调研');
  await button(page, '新建后台任务').click();
  await button(page, '填入主对话草稿').click();
  expect(sent).toEqual([]);
  await button(page, '发送').click();
  await expect(page.getByText('收到', { exact: true })).toBeVisible();
  expect(sent).toMatchObject([{ conversationId: 'main', text: '请新建后台任务：整理调研', noTools: false }]);
  await page.getByLabel('输入消息').fill('保留我');
  await page.getByRole('navigation', { name: '工作台' }).getByText('任务').click();
  await tab(page);
  await expect(page.getByText('调研范围？')).toBeVisible();
  await button(page, '去原对话回答').click();
  await expect(button(page, '填入主对话草稿')).toBeDisabled();
  await expect(page.getByLabel('输入消息')).toHaveValue('保留我');
  await page.getByLabel('输入消息').fill('');
  await button(page, '填入主对话草稿').click();
  await expect(page.getByLabel('输入消息')).toHaveValue('回复后台任务「整理调研」的问题：');
});

test('后台任务从加载到失败，手动重试读回空列表', async ({ page }) => {
  let release;
  const paused = new Promise(resolve => { release = resolve; });
  let calls = 0;
  await page.route('**/api/tomorrow/agent-tasks', async route => {
    if (++calls === 1) {
      await paused;
      return route.fulfill({ status: 503, json: { message: '暂时无法读取任务' } });
    }
    return route.fulfill({ json: { enabled: true, items: [] } });
  });
  await open(page);
  await tab(page);
  try {
    await expect(page.getByRole('status').filter({ hasText: '正在读取任务' })).toBeVisible();
  } finally { release(); }
  await expect(page.getByRole('main').getByRole('alert')).toContainText('暂时无法读取任务');
  await button(page, '重试').click();
  await expect(page.getByRole('status').filter({ hasText: '暂无后台任务' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  expect(calls).toBe(2);
});
