const { answerDialog } = require('./dialogs.cjs');
const { test, expect } = require('@playwright/test');

test.use({ timezoneId: 'Asia/Shanghai', viewport: { width: 320, height: 680 } });

test('任务改期校验版本，冲突刷新，延后任务可从看板清除时间', async ({ page }) => {
  const { account, password } = require('../../../e2e/local.json');
  const task = { id: 'test-1', title: '评审', salience: { phase:'today' }, version: 2, disposition: 'pending', dueAt: null };
  const writes = [];
  await page.route('**/api/tomorrow/tasks**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/board')) return route.fulfill({ json: {
      projects: [], columns: [{ key: 'todo', title: '待办', items: [task] }],
    } });
    if (request.method() === 'GET') return route.fulfill({ json: {
      items: [task, { ...task, id: 'done', title: '完成项', disposition: 'done' }],
    } });
    expect(path).toBe('/api/tomorrow/tasks/test-1');
    const body = request.postDataJSON();
    writes.push(body);
    task.version++;
    if (writes.length === 1) {
      task.dueAt = Date.parse('2030-03-04T02:00Z');
      return route.fulfill({ status: 409, json: { code: 'demo.version_conflict' } });
    }
    task.dueAt = body.dueAt;
    task.disposition = 'deferred';
    return route.fulfill({ json: { action: 'reschedule', task } });
  });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation', { name: '工作台' }).getByText('任务').click();
  const done = page.getByRole('article', { name:'完成项' });
  await expect(done).toBeVisible();
  await expect(done.getByRole('button', { name: '改时间' })).toHaveCount(0);
  const pending = page.getByRole('article', { name: '评审' });
  const open = () => pending.getByRole('button', { name: '改时间' }).click();
  const field = page.getByLabel(/截止时间（设备/);
  const save = page.getByRole('button', { name: '保存', exact: true });
  await open();
  await expect(save).toBeDisabled();
  await field.fill('2030-03-04T09:30');
  await save.click();
  await expect(page.getByText(/任务已变更/)).toBeVisible();
  await open();
  await expect(field).toHaveValue('2030-03-04T10:00');
  expect(writes).toHaveLength(1);
  await field.fill('2030-03-04T11:30');
  await save.click();
  await expect(page.getByText('已更新截止时间')).toBeVisible();
  await page.getByRole('tab', { name: '看板' }).click();
  await pending.getByText('操作', { exact:true }).click();
  await open();
  await expect(field).toHaveValue('2030-03-04T11:30');
  await page.getByRole('button', { name: '清除截止时间' }).click();
  await answerDialog(page, true);
  await expect(page.getByText('已清除截止时间')).toBeVisible();
  expect(writes).toEqual([
    { action: 'reschedule', expectedVersion: 2, dueAt: Date.parse('2030-03-04T01:30Z') },
    { action: 'reschedule', expectedVersion: 3, dueAt: Date.parse('2030-03-04T03:30Z') },
    { action: 'reschedule', expectedVersion: 4, dueAt: null },
  ]);
});
