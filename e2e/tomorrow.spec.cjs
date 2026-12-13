const { test, expect } = require('@playwright/test');

const docs = '/api/tomorrow/documents/entity';
async function api(page, path, method = 'GET', data) {
  const response = await page.request.fetch(new URL(path, page.url()).href, {
    method, data, headers: { 'X-Requested-With': 'fetch', Origin: new URL(page.url()).origin },
  });
  expect(response.ok(), path + ' HTTP ' + response.status()).toBeTruthy();
  return response.json();
}

test.beforeEach(async ({ page }, testInfo) => {
  const local = require('./local.json');
  const generates = testInfo.tags.includes('@generation');
  const { account, password } = generates && local.generation ? local.generation : local;
  await page.goto('/tomorrow.html');
  await expect(page).toHaveURL(/\/(user-login\.html|login)(\?|$)/);
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await expect(page).toHaveURL(/\/tomorrow\.html([?#]|$)/);
  await expect(page.locator('#page-chat')).toBeVisible();
  await page.waitForLoadState('load');
  if (await page.locator('#obSkipAll').isVisible()) await page.click('#obSkipAll');
});

async function chat(page, text, side = false) {
  await page.fill('#composerInput', text);
  const pending = page.waitForResponse(r =>
    new URL(r.url()).pathname === '/api/chat' && r.request().method() === 'POST'
    && r.request().postDataJSON().text === text, { timeout: 90000 });
  await page.click('#sendBtn');
  const response = await pending;
  expect(response.status()).toBe(200);
  const { conversationId, turnId } = response.request().postDataJSON();
  expect(conversationId).toBeTruthy();
  expect(conversationId === 'main').toBe(!side);
  const stream = await response.text();
  for (const frame of stream.split(/\r?\n\r?\n/)) {
    if (!/^event: *tool\.result\s*$/m.test(frame)) continue;
    const result = JSON.parse(frame.match(/^data: *(.*)$/m)[1]);
    if (result.ok === false && /用到上限|配额耗尽/.test(result.preview)) {
      throw Error('生成工具已达当日配额，请检查独立验收账号 generation 的额度。');
    }
  }
  expect(stream).toMatch(/^event: *message\.delta\s*$/m);
  const completed = stream.split(/\r?\n\r?\n/).find(frame => /^event: *turn\.completed\s*$/m.test(frame));
  expect(completed).toBeTruthy();
  const event = JSON.parse(completed.match(/^data: *(.*)$/m)[1]);
  expect(event.turnId).toBe(turnId);
  // History can insert older bubbles between the user and assistant during hydration.
  const message = id => page.locator('#chatBody .msg[data-mid=' + JSON.stringify(id) + ']');
  const user = message('user-' + turnId);
  await expect(user).toBeVisible();
  await expect(user).toContainText(text);
  const reply = message(event.messageId || 'assistant-' + turnId);
  await expect(reply.locator('.bubble')).toBeVisible();
  return { reply, stream, conversationId };
}

test('登录后进入明天', async ({ page }) => {
  await page.click('button[data-tab="today"]');
  await expect(page.locator('#page-today')).toBeVisible();
});

test('拆解步骤，不创建任务', async ({ page }) => {
  const tasks = async () => (await api(page, '/api/tomorrow/tasks?limit=50')).items.map(t => t.id ?? t.taskId).sort();
  const before = await tasks();
  // chat 已验证 turn.completed 的轮次归属和助手气泡可见。
  await chat(page, "帮我把'准备下周产品评审'拆成待办步骤");
  expect(await tasks()).toEqual(before);
});

test('三页 PPT 生成下载卡', { tag: '@generation' }, async ({ page }) => {
  const { reply, stream } = await chat(page, '做一份三页产品评审 PPT');
  expect(stream).toMatch(/^event: *tool\.result\s*$/m);
  const link = reply.locator('a[href^="/api/generate/v1/artifacts/"]').first();
  await expect(link).toBeVisible();
  await expect(reply).toContainText(/\.pptx/i);
  const file = await page.request.get(new URL(await link.getAttribute('href'), page.url()).href);
  expect(file.status()).toBe(200);
  expect((await file.body()).subarray(0, 4).toString('hex')).toBe('504b0304');
});

test('聊天改正文在原文档追加 v2', { tag: '@generation' }, async ({ page }) => {
  const title = '评审草案' + Date.now();
  const { doc } = await api(page, docs, 'POST', { title, format: 'docx', markdown: '# 产品评审\n本周准备材料。' });
  expect(doc.docId).toBeTruthy();
  const path = docs + '/' + encodeURIComponent(doc.docId);
  try {
    expect(doc.currentVersion).toBe(1);
    await chat(page, '请给我生成文档《' + title + '》的修订版，改一下正文，把本周改为下周，沿用原文档 docId=' + doc.docId);
    await expect.poll(async () => (await api(page, path)).doc).toMatchObject({ docId: doc.docId, currentVersion: 2 });
  } finally {
    await api(page, path, 'DELETE');
  }
});

test('旁聊提案写入全局记忆后主聊完成新一轮', async ({ page }) => {
  await page.click('#drawerBtn');
  await page.click('#drNewSide');
  const { conversationId } = await chat(page, '客户提案三块：报价/案例/交付周期', true);
  await expect.poll(async () => {
    const { items } = await api(page, '/api/tomorrow/memory?scope=global');
    return items.some(row => row.source === 'side:' + conversationId &&
      ['报价', '案例', '交付周期'].every(part => row.text.split(' → ')[0].includes(part)));
  }, { message: '本次旁聊应在主聊请求前写入三项提案事实' }).toBe(true);
  await page.click('#drawerBtn');
  await page.click('#drConvMain .conv-item');
  await chat(page, '提案准备怎样');
});
