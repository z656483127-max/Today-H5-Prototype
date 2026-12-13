const { account, password } = require('./local.json');
const { expect } = require('@playwright/test');

async function open(page, section = '今日') {
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await expect(page.getByRole('tabpanel', { name: '日程' }).getByRole('article').first()).toBeVisible();
  if (section !== '今日') await page.getByRole('navigation').getByText(section).click();
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
module.exports = { open, button };
