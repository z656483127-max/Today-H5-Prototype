const { test, expect } = require('@playwright/test');

test('千条数据按批次渲染，先筛选再分页', async ({ page }) => {
  const { account, password } = require('../../../e2e/local.json');
  const items = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i), factId: String(i), text: '记忆' + i, title: '推荐' + i,
    decision: i === 999 ? 'give_now' : 'later',
  }));
  for (const url of ['feed?view=today', 'memory?scope=global']) {
    await page.route('**/api/tomorrow/' + url, route => route.fulfill({ json: { items } }));
  }
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation').getByText('明天').click();
  await page.getByText('更多：快捷入口、此刻情境、判断与回顾',{exact:true}).click();
  await expect(page.getByText('推荐19', { exact: true })).toBeVisible();
  await expect(page.getByText('推荐20', { exact: true })).toHaveCount(0);
  await page.getByText('只看当前推荐').click();
  await expect(page.getByText('推荐999')).toBeVisible();
  await page.getByRole('navigation').getByText('记忆').click();
  await expect(page.locator('main .pc-page article[aria-label]')).toHaveCount(20);
  await page.getByText(/加载更多/).click();
  await expect(page.locator('main .pc-page article[aria-label]')).toHaveCount(40);
});
