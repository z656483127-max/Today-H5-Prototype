const { test, expect } = require('@playwright/test');

test('320px 双倍字号下键盘跳转、弹窗焦点循环、退出归位与六页宽度', async ({ page }) => {
  const { account, password } = require('../../../e2e/local.json');
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  const skip = page.getByText('跳到导航');
  await skip.waitFor({ state: 'attached' });
  await page.addStyleTag({ content: 'html { font-size: 200% !important }' });
  await skip.focus();
  await page.keyboard.press('Enter');
  const nav = page.getByRole('navigation', { name: '工作台' });
  await expect(nav.getByRole('button',{name:'对话'})).toBeFocused();
  const width = async label => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth), label).toBeLessThanOrEqual(320);
  };
  for (const [name, ready] of [['明天','刷新信息流'], ['任务','看板'], ['文档','新建文档'],
    ['对话','历史消息'], ['记忆','记下来'], ['我的','助手能力']]) {
    if (name === '文档') { await page.getByRole('button',{name:'打开菜单'}).click(); await page.getByRole('dialog').getByText('文档',{exact:true}).press('Enter'); } else await nav.getByRole('button',{name,exact:true}).press('Enter');
    await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeFocused();
    if(name==='明天') await page.getByText('更多：快捷入口、此刻情境、判断与回顾',{exact:true}).click();
    if(name==='记忆') await page.getByText('更多：自己加一条、按来源看、记忆偏好',{exact:true}).click();
    if(name==='对话') await page.getByRole('button',{name:'更多',exact:true}).click();
    await expect(page.getByText(ready, { exact: true }).first()).toBeVisible();
    await width(name);
    if (name === '明天') {
      const tab = page.getByRole('tab', { name: '日程' });
      await tab.press('ArrowRight');
      await expect(page.getByRole('tab', { name: '习惯' })).toBeFocused();
      const add = page.getByRole('button', { name: '添加习惯' });
      await add.press('Enter');
      const dialog = page.getByRole('dialog', { name: '添加习惯' });
      const close = dialog.getByText('关闭');
      await expect(close).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(dialog.getByText('保存')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(close).toBeFocused();
      expect(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true);
      await page.keyboard.press('Escape');
      await expect(add).toBeFocused();
    }
  }
  const buttons = await nav.getByRole('button').evaluateAll(nodes => nodes.map(n => [n.offsetWidth, n.offsetHeight]));
  expect(buttons.every(([w, h]) => w >= 44 && h >= 44)).toBe(true);
});
