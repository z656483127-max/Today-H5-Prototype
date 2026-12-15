const { test, expect } = require('@playwright/test');

test('历史消息按需读取、分页去重、旁聊隔离与重试', async ({ page }) => {
  const { account, password } = require('../../../e2e/local.json');
  await page.route('**/api/tomorrow/conversations', route => route.fulfill({
    json: { items: [{ id: 'side-1', title: '项目旁聊' }] },
  }));
  let requests = 0;
  let first = true;
  await page.route('**/api/tomorrow/messages?*', route => {
    requests++;
    const params = new URL(route.request().url()).searchParams;
    const message = (id, text) => ({ id, text, role: 'user' });
    if (params.get('conversationId') === 'side-1') {
      if (first) {
        first = false;
        return route.fulfill({ status: 503, json: { message: '暂时不可用' } });
      }
      return route.fulfill({ json: { items: [message('a', '旁聊记录')] } });
    }
    const latest = message('a', '主聊记录');
    return route.fulfill({ json: params.get('cursor') === '23:4'
      ? { items: [latest, message('b', '更早内容'), message('c', '最早内容')] }
      : { items: [latest], nextCursor: '23:4' } });
  });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation', { name: '工作台' }).getByText('对话').click();
  await page.getByRole('button',{name:'更多',exact:true}).click();
  const open = page.getByRole('button', { name: '历史消息' });
  const rows = page.getByRole('region', { name: '聊天记录' });
  await expect(open).toBeVisible();
  expect(requests).toBe(0);
  await open.click();
  await page.getByText('加载更早消息').click();
  await expect(rows.locator('p')).toHaveText(['最早内容', '更早内容', '主聊记录']);
  await page.keyboard.press('Escape');
  await page.getByLabel('会话', { exact: true }).selectOption('side-1');
  await open.click();
  await expect(page.getByText('暂时不可用')).toBeVisible();
  await page.getByRole('dialog').getByText('重试').click();
  await expect(rows.locator('p')).toHaveText(['旁聊记录']);
  await page.getByRole('dialog').getByText('关闭').click();
  await expect(page.getByLabel('输入消息')).toBeEditable();
});
