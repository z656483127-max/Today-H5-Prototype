const { test, expect } = require('@playwright/test');

test('偏好与经典版同步，保留无关设置并处理冲突', async ({ page }) => {
  const { account, password } = require('../../../e2e/local.json');
  const text = '简报简洁：不超过 3 句';
  let items = [{ id: 'setting-theme', text: '主题：dark' }, { id: 'other', text: '其他偏好' }];
  const writes = [];
  await page.route('**/api/tomorrow/preferences**', route => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: { items } });
    if (req.method() === 'POST') {
      writes.push(req.postDataJSON());
      items.push({ id: 'pref-1', text });
      return route.fulfill({ json: { created: true } });
    }
    writes.push([req.method(), new URL(req.url()).pathname]);
    if (writes.length === 2) return route.fulfill({ status: 409, json: { code: 'conflict' } });
    items = items.filter(row => row.id !== 'pref-1');
    return route.fulfill({ json: { removed: true } });
  });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation', { name: '工作台' }).getByText('我的').click();
  const brief = page.getByRole('switch', { name: text });
  await expect(page.getByRole('switch')).toHaveCount(4);
  await expect(brief).not.toBeChecked();
  await brief.press('Space');
  await expect(brief).toBeChecked();
  await brief.click();
  await expect(page.getByText(/偏好版本冲突/)).toBeVisible();
  await expect(brief).toBeChecked();
  await page.getByText('刷新偏好').click();
  await brief.click();
  await expect(brief).not.toBeChecked();
  const remove = ['DELETE', '/api/tomorrow/preferences/pref-1'];
  expect(writes).toEqual([{ text }, remove, remove]);
});
