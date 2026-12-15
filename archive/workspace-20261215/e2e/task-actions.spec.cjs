const { answerDialog } = require('./dialogs.cjs');
const { test, expect } = require('@playwright/test');
const { account, password } = require('../../../e2e/local.json');
const click = (p, name) => p.getByRole('button', { name, exact: true }).click();

async function open(page) {
  const writes = [];
  let task = { id: 't1', title: '准备评审', salience: { phase: 'open' }, version: 2, disposition: 'pending',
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
  await click(page, '查看任务：准备材料');
  await expect(page.getByRole('dialog', { name:'任务详情' })).toBeVisible();
  return writes;
}

test('详情、组织差量、完成版本、删除确认', async ({ page }) => {
  const writes = await open(page);
  await expect(page.getByRole('dialog').getByRole('listitem').filter({ hasText: '准备材料' })).toBeVisible();
  await page.getByText('整理任务').click();
  await page.getByLabel('优先级').selectOption('high');
  await page.getByLabel('标签（逗号分隔）').fill('产品，会议');
  await click(page, '保存组织信息');
  async function reopen() {
    await click(page, '查看任务：准备材料');
    await expect(page.getByRole('dialog', { name:'任务详情' })).toBeVisible();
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
  await expect(page.getByText('现在没有待处理的任务。在对话里交代一件事，我会建成任务留在这里。')).toBeVisible();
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

test('经典版任务视图、项目筛选、快捷完成、定时任务回读及重复保护', async ({ page }) => {
  const writes = [];
  let reminders = [];
  let disposition = 'pending';
  await page.route('**/api/tomorrow/projects', route => route.fulfill({ json:{ items:[{id:'prj-a',name:'读书'}] } }));
  await page.route('**/api/tomorrow/tasks?limit=50', route => route.fulfill({ json:{ items:[
    { id:'a', title:'借书', projectId:'prj-a', disposition, version:1, salience:{phase:'today'} },
    { id:'b', title:'整理', version:4, salience:{phase:'dormant'} },
  ] } }));
  await page.route('**/api/tomorrow/tasks/a', route => {
    expect(route.request().postDataJSON()).toEqual({action:'complete',expectedVersion:1});
    disposition = 'done';
    return route.fulfill({ json:{ task:{id:'a',disposition} } });
  });
  await page.route('**/api/tomorrow/routines**', route => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json:{ items:reminders } });
    const body = req.postData() ? req.postDataJSON() : {};
    writes.push([req.method(),body]);
    if (req.method() === 'DELETE') reminders = [];
    else reminders = [{id:'rt',enabled:true,...reminders[0],...body}];
    return route.fulfill({ json:{ routine:reminders[0],removed:!reminders.length } });
  });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput',account);
  await page.fill('#passwordInput',password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation',{name:'工作台'}).getByText('任务',{exact:true}).click();
  await expect(page.getByRole('tab',{name:'列表'})).toHaveAttribute('aria-selected','true');
  await expect(page.getByText('整理',{exact:true})).toBeHidden();
  await page.getByText('已过期 / 较早 · 1 条').press('Enter');
  await expect(page.getByText('整理',{exact:true})).toBeVisible();
  await click(page,'读书');
  await expect(page.getByText('整理',{exact:true})).toHaveCount(0);
  await click(page,'完成');
  await expect(page.getByRole('button',{name:'恢复',exact:true})).toBeVisible();
  await page.locator('summary').filter({hasText:'定时任务'}).press('Enter');
  await page.getByLabel('提醒内容').fill('散步');
  await page.getByLabel('重复',{exact:true}).selectOption('work');
  await click(page,'添加');
  await expect(page.getByText('已添加，到点提醒你')).toBeVisible();
  await page.getByLabel('提醒内容').fill('散步');
  await page.getByLabel('重复',{exact:true}).selectOption('work');
  await click(page,'添加');
  await expect(page.getByText('已经有一个一样的了')).toBeVisible();
  await click(page,'暂停');
  await expect(page.getByRole('button',{name:'开启'})).toBeVisible();
  await page.locator('details').filter({hasText:'定时任务'}).getByRole('button',{name:'删除'}).click();
  await answerDialog(page,true);
  await expect(page.getByText('每天 / 每周固定提醒')).toBeVisible();
  expect(writes).toEqual([
    ['POST',{ title:'散步', schedule:{type:'weekly',at:'09:00',days:[1,2,3,4,5]} }],
    ['PATCH',{ enabled:false }], ['DELETE',{}],
  ]);
});
