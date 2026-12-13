const { answerDialog } = require('./dialogs.cjs');
const { test, expect } = require('@playwright/test');
const { account, password } = require('./local.json');
const click = (p, name) => p.getByRole('button', { name, exact: true }).click();

async function open(page) {
  const writes = [];
  let task = { id: 't1', title: '准备评审', version: 2, disposition: 'pending',
    result: { items: [{ what: '准备材料' }] },
    card: { elements: { actions: [{ id: 'reply', label: '回应', enabled: true }] } } };
  await page.route('**/api/tomorrow/tasks**', route => route.fulfill({ json: { items: task ? [task] : [] } }));
  await page.route('**/api/tomorrow/tasks/t1', route => {
    const req = route.request();
    if (req.method() === 'DELETE') task = null;
    else if (req.method() !== 'GET') {
      const body = req.postDataJSON();
      writes.push(body);
      task = { ...task, ...body, version: task.version + 1 };
      if (body.action === 'complete') task.disposition = 'done';
    }
    return route.fulfill({ json: { task, removed: !task } });
  });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation').getByText('任务').click();
  await page.getByText('准备评审', { exact: true }).click();
  await click(page, '任务详情');
  return writes;
}

test('详情、组织差量、完成版本、删除确认', async ({ page }) => {
  const writes = await open(page);
  await expect(page.getByText('准备材料')).toBeVisible();
  await page.getByText('整理任务').click();
  await page.getByLabel('优先级').selectOption('high');
  await page.getByLabel('标签（逗号分隔）').fill('产品，会议');
  await click(page, '保存组织信息');
  async function reopen() {
    await page.getByText('准备评审', { exact: true }).click();
    await click(page, '任务详情');
  }
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await reopen();
  await click(page, '完成任务');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes).toEqual([{ priority: 'high', tags: ['产品','会议'] }, { action: 'complete', expectedVersion: 3 }]);
  await reopen();
  await expect(page.getByText('恢复待办')).toBeVisible();
  await click(page, '删除任务');
  await answerDialog(page, true);
  await expect(page.getByText('暂无任务。')).toBeVisible();
});

test('任务回应复用确认请求，实际填入才写回执', async ({ page }) => {
  const received = [];
  await open(page);
  await page.route('**/tasks/t1/actions', route => {
    const input = route.request().postDataJSON();
    received.push(input);
    return route.fulfill({ json: input.stage ? { receipt: { id: 'r', type: 'chat.composer.fill' } } : { confirmationRequired: true } });
  });
  await click(page, '回应');
  await click(page, '确认回应任务');
  await expect(page.getByText('回应任务', { exact: true })).toBeVisible();
  expect(received[1]).toMatchObject({ requestId: received[0].requestId, consent: true, taskVersion: 2 });
  expect(received).toHaveLength(2);
  await click(page, '填入主对话草稿');
  await expect.poll(() => received[2]).toMatchObject({ receiptId: 'r', stage: 'ack', outcome: 'filled' });
});
