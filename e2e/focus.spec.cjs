const { test, expect } = require('@playwright/test');
const { account, password } = require('./local.json');

async function open(page) {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await expect(page.getByRole('tab', { name: '信息流' })).toBeVisible();
}
const click = (page, name) => page.getByRole('button', { name, exact: true }).click();

test('信息流筛选、依据、反馈原因与失败后撤回', async ({ page }) => {
  const writes = [];
  await page.route('**/api/tomorrow/feed?view=today', route => route.fulfill({ json: {
    cardFeedbackReasons: { irrelevant: '与我无关' },
    items: [
      { id: 'a', title: '评审', decision: 'give_now', brief: { evidence: ['评审原话'], source: { url: 'https://example.org/' } } },
      { id: 'b', title: '稍后计划', decision: 'later' },
      { id: 'c', title: '减少提醒', decision: 'give_brief', suppressed: true },
    ],
  } }));
  await page.route('**/api/tomorrow/feedback', route => {
    const req = route.request();
    writes.push([req.method(), req.postDataJSON()]);
    if (writes.length === 2) return route.fulfill({ status: 503, json: { message: '暂时无法撤回' } });
    return route.fulfill({ json: req.method() === 'POST' ? { feedback: { feedbackId: 'f1' } } : { removed: true } });
  });
  await open(page);
  await expect(page.getByText('稍后计划')).toBeVisible();
  await click(page, '只看当前推荐');
  await expect(page.getByText('稍后计划')).toBeHidden();
  await expect(page.getByText('减少提醒')).toBeHidden();
  await page.getByText('查看依据').click();
  await expect(page.getByText('评审原话')).toBeVisible();
  await expect(page.getByRole('link', { name: /阅读原文/ })).toHaveAttribute('href', 'https://example.org/');
  await page.locator('summary:visible').filter({ hasText: '反馈与撤回' }).click();
  await page.getByRole('combobox', { name: /忽略或不感兴趣/ }).selectOption('irrelevant');
  await click(page, '不感兴趣');
  await click(page, '撤回不感兴趣');
  await expect(page.getByText('暂时无法撤回')).toBeVisible();
  await click(page, '撤回不感兴趣');
  await expect(page.getByText('已撤回反馈')).toBeVisible();
  await click(page, '有用');
  await expect(page.getByRole('button', { name: '撤回评价' })).toBeVisible();
  expect(writes).toEqual([
    ['POST', { taskId: 'a', kind: 'not_interested', reasonCode: 'irrelevant' }],
    ['DELETE', { id: 'f1' }], ['DELETE', { id: 'f1' }],
    ['POST', { taskId: 'a', kind: 'rating', rating: 'up' }],
  ]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('洞察按需加载，回应回读，否认需确认且归档不再展示', async ({ page }) => {
  const writes = [];
  let reads = 0;
  const row = { id: 'r1', type: '苗头', layer: '规划层', content: '周末准备阅读', sourceQuote: '周六读书' };
  await page.route('**/api/tomorrow/insight-board', route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      writes.push(body);
      row.outcome = body.outcome;
      return route.fulfill({ json: { record: row } });
    }
    reads++;
    return route.fulfill({ json: { outcomes: ['对', '不是', '先放着', '没反应'], grid: [{ records: [row] }] } });
  });
  await open(page);
  expect(reads).toBe(0);
  await page.getByRole('tab', { name: '洞察板' }).click();
  await page.getByText('查看原话').click();
  await expect(page.getByText('周六读书')).toBeVisible();
  await click(page, '先放着');
  await expect(page.getByText('已回应 · 先放着')).toBeVisible();
  page.once('dialog', d => d.dismiss());
  await click(page, '不是');
  expect(writes).toHaveLength(1);
  page.once('dialog', d => d.accept());
  await click(page, '不是');
  await expect(page.getByText('暂无洞察记录。')).toBeVisible();
  await expect(page.getByText('周末准备阅读')).toHaveCount(0);
  expect(writes).toEqual([{ recordId: 'r1', outcome: '先放着' }, { recordId: 'r1', outcome: '不是' }]);
});
