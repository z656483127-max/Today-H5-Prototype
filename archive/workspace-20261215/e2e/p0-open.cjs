const { account, password } = require('../../../e2e/local.json');
const { expect } = require('@playwright/test');

async function open(page, section = '今日') {
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation').getByText('明天').click();
  await page.getByText('更多：快捷入口、此刻情境、判断与回顾',{exact:true}).click();
  await expect(page.getByRole('tabpanel', { name: '日程' }).getByRole('article').first()).toBeVisible();
  if (section !== '今日') await page.getByRole('navigation').getByText(section).click();
  if (section === '记忆') await page.getByText('更多：自己加一条、按来源看、记忆偏好',{exact:true}).click();
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
module.exports = { open, button };
