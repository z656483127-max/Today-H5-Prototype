const { test, expect } = require('@playwright/test');

test('全局记忆编辑、冲突保护、取消删除与版本校验', async ({ page }) => {
  const { account, password } = require('../../../e2e/local.json');
  let item = { factId: 'fact-1', type: 'goal', text: '学习法语', version: 1 };
  const writes = [];
  await page.route('**/api/tomorrow/memory**', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/tomorrow/memory/') && request.method() === 'GET') return route.continue();
    if (request.method() === 'GET') {
      expect(url.searchParams.get('scope')).toBe('global');
      return route.fulfill({ json: { items: item ? [item] : [] } });
    }
    expect(url.pathname).toBe('/api/tomorrow/memory/fact-1');
    const body = request.postDataJSON();
    writes.push([request.method(), body]);
    if (writes.length === 1) {
      item = { ...item, text: '学习英语', version: 2 };
      return route.fulfill({ status: 409, json: { code: 'conflict' } });
    }
    item = request.method() === 'DELETE' ? null : { ...item, text: body.text, version: 3 };
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation', { name: '工作台' }).getByText('记忆').click();
  const button = name => page.getByRole('button', { name, exact: true });
  const field = page.getByLabel('记忆内容');
  await page.locator('.pc-fact').click();
  await button('更正').click();
  await expect(button('保存修改')).toBeDisabled();
  await field.fill('学习日语');
  await button('保存修改').click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('已变更');
  await expect(field).toHaveValue('学习日语');
  await button('关闭并刷新').click();
  await expect(page.getByText('学习英语')).toBeVisible();
  await page.locator('.pc-fact').click();
  await button('更正').click();
  await field.fill(' 学习日语 ');
  await button('保存修改').click();
  await expect(page.getByRole('article')).toContainText('学习日语');
  await page.locator('.pc-fact').click();
  await button('删除').click();
  await expect(page.getByRole('dialog')).toContainText('聊天记录仍会保留');
  await page.keyboard.press('Escape');
  await button('删除').click();
  await button('确认删除').click();
  await expect(page.getByText(/还没有。平时随口/)).toBeVisible();
  expect(writes).toEqual([
    ['PATCH', { scope: 'global', text: '学习日语', version: 1 }],
    ['PATCH', { scope: 'global', text: '学习日语', version: 2 }],
    ['DELETE', { version: 3 }],
  ]);
});
