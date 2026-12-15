const { answerDialog } = require('./dialogs.cjs');
const { test, expect } = require('@playwright/test');

test('人设起名需确认，个人资料只提交修改项', async ({ page }) => {
  const { account, password } = require('../../../e2e/local.json');
  let persona = null;
  const profile = { userName: '小雨', identity: '设计师', layers: [{ inferred: true }] };
  const writes = [];
  await page.route('**/api/tomorrow/persona', route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      writes.push(body);
      persona = { style: '默认', avatarState: '静默', ...persona, ...body };
    }
    return route.fulfill({ json: { persona } });
  });
  await page.route('**/api/tomorrow/profile', route => {
    if (route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON());
      Object.assign(profile, route.request().postDataJSON());
    }
    return route.fulfill({ json: profile });
  });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  const nav = page.getByRole('navigation', { name: '工作台' });
  await nav.getByText('我的').click();
  const button = name => page.getByRole('button', { name, exact: true });
  const save = button('保存修改');
  await button('编辑助手人设').click();
  await page.getByRole('combobox', { name: '交流风格' }).selectOption('直接');
  await expect(save).toBeDisabled();
  await page.getByLabel('助手名字').fill(' 小满 ');
  await save.click();
  await answerDialog(page, false);
  expect(writes).toHaveLength(0);
  await save.click();
  await answerDialog(page, true);
  await page.getByRole('button',{name:'打开菜单'}).click();
  await expect(page.locator('.tm-drawer header strong')).toHaveText('小满');
  await page.keyboard.press('Escape');
  await button('编辑助手人设').click();
  await page.getByRole('combobox', { name: '形象状态' }).selectOption('欣喜');
  await save.click();
  await expect(page.getByText('小满 · 直接 · 欣喜')).toBeVisible();
  await button('编辑个人资料').click();
  await expect(page.getByLabel('怎么称呼我')).toHaveValue('小雨');
  await page.getByLabel('身份').fill('');
  await page.getByLabel('优先关注').fill('产品评审');
  await save.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes).toEqual([{ name: '小满', style: '直接' }, { avatarState: '欣喜' },
    { identity: '', focus: '产品评审' }]);
  await nav.getByText('对话').click();
  await expect(page.getByLabel('输入消息')).toHaveAttribute('placeholder', '发消息给 小满');
});
