const { answerDialog } = require('./dialogs.cjs');
const { test, expect } = require('@playwright/test');
const { account, password } = require('../../../e2e/local.json');

test('计划预览、补充、版本冲突后回读确认、拒绝草稿', async ({ page }) => {
  let version = 1;
  const decisions = [];
  const draft = () => ({ runId: 'run-a', run: { status: 'awaiting_confirm' }, draftVersion: version, draft: {
    title: '周报', items: [{ what: '写周报', when: version === 1 ? null : '周五' }],
  } });
  await page.route('**/api/tomorrow/plan', route => route.fulfill({ json: draft() }));
  await page.route('**/api/tomorrow/runs/run-a', route => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toMatchObject({ draftVersion: 1, action: 'clarify', itemIndex: 0, when: '周五' });
      version++;
    }
    return route.fulfill({ json: draft() });
  });
  await page.route('**/api/tomorrow/plan/confirm', route => {
    const body = route.request().postDataJSON();
    decisions.push(body);
    if (decisions.length === 1) {
      version++;
      return route.fulfill({ status: 409, json: { message: '版本已变更' } });
    }
    return route.fulfill({ json: body.decision === 'approved' ? { taskId: 't1' } : { decision: 'rejected' } });
  });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation').getByText('任务').click();
  const button = name => page.getByRole('button', { name, exact: true });
  const generate = async () => {
    await page.getByLabel('计划原文').fill('写周报');
    await button('生成草稿').click();
  };
  await button('任务工具').click();
  await button('整理计划').click();
  await generate();
  await page.getByText(/写周报 · 时间待定/).click();
  await page.getByLabel('补充内容').fill('周五');
  await button('更新草稿').click();
  await expect(page.getByText('周报 · 版本 2')).toBeVisible();
  expect(decisions).toHaveLength(0);
  await button('确认创建任务').click();
  await expect(page.getByText('版本已变更')).toBeVisible();
  await expect(button('确认创建任务')).toBeDisabled();
  await button('重新读取草稿').click();
  await button('确认创建任务').click();
  await expect(page.getByText('已生成任务 · t1')).toBeVisible();
  expect(decisions[1]).toEqual({ runId: 'run-a', draftVersion: 3, decision: 'approved' });
  await generate();
  await expect(page.getByText('周报 · 版本 3')).toBeVisible();
  version++;
  await button('取消草稿').click();
  await answerDialog(page, true);
  await expect(page.getByText(/未提交取消/)).toBeVisible();
  expect(decisions).toHaveLength(2);
  await button('取消草稿').click();
  await answerDialog(page, true);
  await expect(page.getByText('草稿已取消。')).toBeVisible();
  expect(decisions[2].decision).toBe('rejected');
});
