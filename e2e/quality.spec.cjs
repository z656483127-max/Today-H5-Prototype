const { test, expect } = require('@playwright/test');
const { buildSync } = require('esbuild');
const path = require('node:path');

test('SSE 流跨字节分包、中断与结束事件归属', async () => {
  const bundle = buildSync({
    entryPoints: [path.resolve(__dirname, '../app/tomorrow/workspace/stream.ts')],
    platform: 'node', format: 'esm', bundle: true, write: false,
  });
  const { consume } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
  const response = value => new Response(new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(value)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }));
  const frame = (name, data) => 'event: ' + name + '\r\ndata: ' + JSON.stringify(data) + '\r\n\r\n';
  const partial = frame('turn.started', {}) + frame('message.delta', { delta: '你好' })
    + frame('turn.completed', { turnId: 'other' }) + frame('message.delta', { delta: '！' });
  const chunks = [];
  await expect(consume(response(partial + frame('turn.completed', { turnId: 'a' })), 'a', value => chunks.push(value))).resolves.toBe('你好！');
  expect(chunks).toEqual(['你好', '你好！']);
  await expect(consume(response(partial), 'a', () => {})).rejects.toThrow('中断');
});

test('工作台 · 窄屏、记忆、外观、性能指标和对话回放', async ({ page }) => {
  const { account, password } = require('./local.json');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  const nav = page.getByRole('navigation', { name: '工作台' });
  await nav.getByText('记忆').click();
  await page.getByText('更多：自己加一条、按来源看、记忆偏好',{exact:true}).click();
  await expect(page.getByLabel('添加全局记忆')).toBeVisible();
  await expect(page.locator('main').getByRole('article').first()).toBeVisible();
  await expect(page.locator('main').getByRole('status').filter({ hasText: '正在加载' })).toHaveCount(0);
  await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
  await nav.getByText('我的').click();
  await expect(page.getByLabel('主题', { exact: true })).toBeVisible();
  await expect(page.getByText('守护状态')).toBeVisible();
  expect(await page.evaluate(() => Number(sessionStorage.getItem('tm.metric.load')))).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.route('**/api/chat', route => {
    const { turnId } = route.request().postDataJSON();
    return route.fulfill({ contentType: 'text/event-stream',
      body: 'event: message.delta\ndata: {"delta":"已收到"}\n\nevent: turn.completed\ndata: ' + JSON.stringify({ turnId }) + '\n\n' });
  });
  await nav.getByText('对话').click();
  await page.getByLabel('输入消息').fill('你好');
  await page.getByRole('button', { name: '发送' }).click();
  await expect(page.getByRole('log')).toContainText('已收到');
  await page.getByLabel('输入消息').fill('未发送的草稿');
  await nav.getByText('明天').click();
  await nav.getByText('对话').click();
  await expect(page.getByRole('log')).toContainText('已收到');
  await expect(page.getByLabel('输入消息')).toHaveValue('未发送的草稿');
});

test('经典版我的入口与记忆页往返', async ({ page }) => {
  const { account, password } = require('./local.json');
  await page.goto('/tomorrow.html?tab=mine');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.waitForURL(/\/tomorrow\.html/);
  if (await page.locator('#obSkipAll').isVisible()) await page.click('#obSkipAll');
  await page.getByRole('link', { name: /新版工作台/ }).click();
  await page.getByRole('navigation', { name: '工作台' }).getByText('记忆').click();
  await page.getByRole('button',{name:'打开菜单'}).click();
  await page.getByText('返回经典版', { exact: false }).click();
  await expect(page.locator('#page-memory')).toBeVisible();
});
