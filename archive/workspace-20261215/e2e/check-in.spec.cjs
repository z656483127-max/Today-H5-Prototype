const { test, expect } = require('@playwright/test');
const { open, button } = require('./p0-open.cjs');

test('主对话问答回读、提示忽略与评估，不自动发送', async ({ page }) => {
  let answered = false, reads = 0, evaluated = 0;
  await page.route('**/proactive/inbox?peek=1', route => {
    reads++;
    return route.fulfill({ json: { items: ['读书提醒','整理提案'].map((text,i) => ({ id: String(i), text, createdAt: Date.now() })) } });
  });
  await page.route('**/proactive/ask', route => {
    evaluated++;
    expect(route.request().method()).toBe('POST');
    return route.fulfill({ json: { ok: true, items: [] } });
  });
  await page.route('**/asks?conversationId=main', route => route.fulfill({ json: { items: [{
    askId: 'a1', status: answered ? 'answered' : 'pending', ask: { questions: [{ type: 'text', title: '周末安排', qid: 'q1' }] },
  }] } }));
  await page.route('**/asks/a1/answer', route => {
    expect(route.request().postDataJSON().answers[0]).toMatchObject({ qid: 'q1', text: '散步' });
    answered = true;
    return route.fulfill({ json: { ok: true } });
  });
  await open(page);
  await page.getByLabel('你的回答').fill('散步');
  await button(page,'提交回答').click();
  await expect(page.getByText('已回答 · 周末安排')).toBeVisible();
  await button(page,'忽略').first().click();
  await expect(page.getByText('读书提醒')).toHaveCount(0);
  await button(page,'回应').click();
  await button(page,'填入主对话草稿').click();
  await expect(page.getByLabel('输入消息')).toHaveValue('展开说说：整理提案');
  expect([reads,evaluated]).toEqual([2,1]);
});

test('主动提示失败重试，空态释放页面空间', async ({ page }) => {
  let calls = 0;
  await page.route('**/proactive/inbox?peek=1', r => r.fulfill(++calls === 1
    ? { status: 503, json: { message: '队列不可用' } } : { json: { items: [] } }));
  await page.route('**/asks?conversationId=main', r => r.fulfill({ json: { items: [] } }));
  await open(page);
  const section = page.getByRole('region', { name: '该说的话' });
  await expect(section.getByRole('alert')).toHaveText('队列不可用');
  await button(section,'重试').click();
  await expect(section).toHaveCount(0);
  expect(calls).toBe(2);
});
