const { answerDialog } = require('./dialogs.cjs');
const { test, expect } = require('@playwright/test');

test('新版工作台 · 双轨导航与文档版本全流程', async ({ page }) => {
  const { account, password } = require('../../../e2e/local.json');
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation').getByText('明天').click();
  await expect(page.getByRole('heading', { name: '明天', exact: true })).toBeVisible();
  await expect(page.getByText('正在加载…')).toHaveCount(0);
  await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
  const nav = page.getByRole('navigation', { name: '工作台' });
  await nav.getByText('任务').click();
  await page.getByRole('tab', { name: '看板' }).click();
  await expect(page.getByRole('group',{name:'按项目筛选'}).getByText('全部项目')).toBeVisible();
  await page.getByRole('button',{name:'打开菜单'}).click();
  await page.getByRole('dialog').getByText('文档',{exact:true}).click();
  await page.getByText('新建文档').click();
  const title = '版本验收' + Date.now();
  const creation = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/documents/entity'));
  await page.getByLabel('标题').fill(title);
  await page.getByLabel('完整正文').fill('第一版');
  await page.getByRole('button', { name: '保存' }).click();
  const { doc } = await (await creation).json();
  expect(doc.docId).toBeTruthy();
  const card = page.getByRole('article').filter({ hasText: title });
  const manage = card.getByText('管理版本');
  try {
    await expect(card).toContainText('v1');
    await manage.click();
    await page.getByRole('button', { name: '新版本', exact: true }).click();
    await page.getByLabel('完整正文').fill('第二版');
    await page.getByRole('button', { name: '保存' }).click();
    await expect(card).toContainText('v2');
    await manage.click();
    await page.getByText('恢复为新版本').click();
    await answerDialog(page, true);
    await expect(card).toContainText('v3');
    await manage.click();
    const dialog = page.getByRole('dialog');
    const link = v => dialog.getByText('下载 v' + v).getAttribute('href');
    expect(await link(3)).toEqual(await link(1));
    await dialog.getByText('删除').click();
    await dialog.getByText('确认删除').click();
    await expect(dialog).toHaveCount(0);
    await expect(card).toHaveCount(0);
  } finally {
    const path = new URL(page.url()).origin + '/api/tomorrow/documents/entity/' + encodeURIComponent(doc.docId);
    const current = await page.request.get(path);
    if (current.ok() && (await current.json()).doc.status === 'active') {
      await page.request.delete(path, { headers: { 'X-Requested-With': 'fetch' } });
    }
  }
  await page.getByRole('button',{name:'打开菜单'}).click();
  await page.getByText('返回经典版', { exact: false }).click();
  await expect(page.locator('#page-chat')).toBeVisible();
});

test('账号模式登录后根路径进入工作台，经典版入口保留', async ({ page }) => {
  const { account, password } = require('../../../e2e/local.json');
  await page.goto('/');
  await expect(page).toHaveURL(/user-login\.html/);
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await expect(page.getByRole('navigation', { name: '工作台' })).toBeVisible();
  await expect(page).toHaveURL(/\/tomorrow\/workspace$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/tomorrow\/workspace$/);
  await page.getByRole('navigation').getByText('明天').click();
  await expect(page.getByRole('heading', { name: '明天', exact: true })).toBeVisible();
  await page.getByRole('button',{name:'打开菜单'}).click();
  await expect(page.getByRole('link', { name: /返回经典版/ })).toHaveAttribute('href', '/tomorrow.html?tab=today');
});
