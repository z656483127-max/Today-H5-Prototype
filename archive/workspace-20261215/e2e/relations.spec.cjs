const { answerDialog } = require('./dialogs.cjs');
const { test, expect } = require('@playwright/test');
const { account, password } = require('../../../e2e/local.json');

test('关系按需读取、添加、别名、修改叫法和确认删除', async ({ page }) => {
  let row;
  let reads = 0;
  await page.route('**/api/tomorrow/relations', route => {
    const req = route.request();
    if (req.method() === 'GET') {
      reads++;
      return route.fulfill({ json: { groups: { core: row ? [row] : [] },
        muse: [{ id: 'r', aliases: ['阿明'], source: 'manual' }] } });
    }
    row = req.method() === 'POST' ? { ...req.postDataJSON(), id: 'r', strength: 1 } : null;
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation').getByText('我的').click();
  expect(reads).toBe(0);
  const click = name => page.getByRole('button', { name }).click();
  await click('关系图谱');
  await page.getByLabel('对方姓名').fill('小明');
  await click('添加关系');
  await expect(page.getByText('别名 · 阿明')).toBeVisible();
  await page.getByLabel('修改叫法').fill('同学');
  await click('保存叫法');
  await expect(page.getByText('小明 同学')).toBeVisible();
  expect(row).toMatchObject({ from: '我', kind: 'fact', depth: 'core' });
  await click('删除关系');
  const cancel = page.getByRole('button', { name: '取消', exact: true });
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: '确定', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await answerDialog(page, false);
  await expect(page.getByRole('button', { name: '删除关系' })).toBeFocused();
  expect(row).toBeTruthy();
  await click('删除关系');
  await answerDialog(page, true);
  await expect(page.getByText('暂无关系。')).toBeVisible();
});
