const { test, expect } = require('@playwright/test');
const { readFile } = require('node:fs/promises');
const { open, button } = require('./p0-open.cjs');

test('导出失败可重试，真实下载含日期和当前账号导出标记', async ({ page }) => {
  await open(page, '我的');
  await page.route('**/api/tomorrow/export', r => r.fulfill({ status: 503, json: { message: '导出暂不可用' } }), { times: 1 });
  await button(page, '导出我的数据').click();
  await expect(page.getByText('导出暂不可用')).toBeVisible();
  const pending = page.waitForEvent('download');
  await button(page, '重试导出').press('Enter');
  const file = await pending;
  expect(file.suggestedFilename()).toMatch(/^tomorrow-my-data-\d{4}-\d{2}-\d{2}\.json$/);
  expect(JSON.parse(await readFile(await file.path(), 'utf8')).object).toBe('owner-data-export');
  await file.delete();
});
