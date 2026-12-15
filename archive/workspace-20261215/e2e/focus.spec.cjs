const { answerDialog } = require('./dialogs.cjs');
const { test, expect } = require('@playwright/test');
const { account, password } = require('../../../e2e/local.json');

async function open(page) {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation').getByText('明天').click();
  await page.getByText('更多：快捷入口、此刻情境、判断与回顾',{exact:true}).click();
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
  await page.route(/\/api\/tomorrow\/feedback(?:\/f1)?$/, route => {
    const req = route.request();
    writes.push([req.method(), req.method() === 'DELETE' ? new URL(req.url()).pathname : req.postDataJSON()]);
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
  await click(page.getByRole('tabpanel', { name: '信息流' }), '有用');
  await expect(page.getByRole('button', { name: '撤回评价' })).toBeVisible();
  expect(writes).toEqual([
    ['POST', { taskId: 'a', kind: 'not_interested', reasonCode: 'irrelevant' }],
    ['DELETE', '/api/tomorrow/feedback/f1'], ['DELETE', '/api/tomorrow/feedback/f1'],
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
  await click(page, '不是');
  await answerDialog(page, false);
  expect(writes).toHaveLength(1);
  await click(page, '不是');
  await answerDialog(page, true);
  await expect(page.getByText('暂无洞察记录。')).toBeVisible();
  await expect(page.getByText('周末准备阅读')).toHaveCount(0);
  expect(writes).toEqual([{ recordId: 'r1', outcome: '先放着' }, { recordId: 'r1', outcome: '不是' }]);
});

test('踩评与时机分开提交，时机失败可重试，同卡可更改', async ({ page }) => {
  const writes = [];
  let rows = [];
  await page.route('**/api/tomorrow/feed?view=today', route => route.fulfill({ json: {
    items: [{ id: 'a', title: '阅读', decision: 'give_brief', feedbackItems: rows },
      { id: 'b', title: '不推送', decision: 'give_now', suppressed: true }],
  } }));
  await page.route('**/api/tomorrow/feedback', route => {
    writes.push(route.request().postDataJSON());
    rows = [{ id: 'vote', kind: 'rating', helpfulness: 'no' }];
    return route.fulfill({ json: { feedback: { feedbackId: 'vote' } } });
  });
  await page.route('**/api/tomorrow/timing/feedback', route => {
    const item = route.request().postDataJSON();
    writes.push(item);
    if (writes.length === 2) return route.fulfill({ status: 503, json: { message: '暂时无法记录时机' } });
    return route.fulfill({ json: { ok: true, item } });
  });
  await open(page);
  const panels = page.getByText('反馈与撤回', { exact: true });
  await panels.nth(1).click();
  await expect(page.getByRole('button', { name: '太早了' })).toHaveCount(0);
  await panels.nth(1).click();
  await panels.first().click();
  await click(page, '没帮助');
  await expect(page.getByText('已记录反馈')).toBeVisible();
  await click(page, '刷新信息流');
  await panels.first().click();
  await expect(page.getByText('没帮助', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: '撤回评价' })).toBeVisible();
  await click(page, '太早了');
  await expect(page.getByText('暂时无法记录时机')).toBeVisible();
  await click(page, '太早了');
  await expect(page.getByRole('button', { name: '太早了' })).toBeDisabled();
  await click(page, '太晚了');
  await expect(page.getByText('已记录时机反馈 · 太晚了')).toBeVisible();
  await click(page, '现在不方便');
  await expect(page.getByText('已记录时机反馈 · 现在不方便')).toBeVisible();
  await click(page, '合适');
  await expect(page.getByText('已记录时机反馈 · 合适')).toBeVisible();
  const early = { targetKind: 'card', targetId: 'a', verdict: 'poor', reason: 'too_early' };
  expect(writes).toEqual([{ taskId: 'a', kind: 'rating', rating: 'down', helpfulness: 'no' },
    early, early, { ...early, reason: 'too_late' }, { ...early, reason: 'bad_moment' },
    { targetKind: 'card', targetId: 'a', verdict: 'well' }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('助手能力展开才读取，检查失败可重试，未启用优先于探测结果', async ({ page }) => {
  let reads = 0;
  await page.route('**/api/tomorrow/capabilities', route => {
    if (++reads === 1) return route.fulfill({ status: 503, json: { message: '能力列表暂不可读' } });
    return route.fulfill({ json: { items: [
      { id: 'a', label: '搜索', enabled: true, probe: { ok: true } },
      { id: 'b', label: '付费查询', cost: 'per-call', enabled: false, probe: { ok: true } },
      { id: 'c', label: '文本检索', enabled: true, probe: { ok: false, detail: '内部配置说明' } },
    ] } });
  });
  await open(page);
  await page.getByRole('navigation').getByText('我的').click();
  const summary = page.getByText('助手能力', { exact: true });
  await expect(summary).toBeVisible();
  expect(reads).toBe(0);
  await summary.click();
  await expect(page.getByText('能力列表暂不可读')).toBeVisible();
  await click(page, '重试');
  const panel = page.locator('details').filter({ has: summary });
  for (const text of ['可用', '未启用', '检查未通过', '付费查询 · 按次计费']) {
    await expect(panel.getByText(text, { exact: true })).toBeVisible();
  }
  await expect(panel.getByText('内部配置说明')).toHaveCount(0);
  await click(page, '重新检查');
  await expect.poll(() => reads).toBe(3);
  await expect(panel.getByText('检查未通过')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('撤回返回 404 时保留反馈并引导手动刷新核对', async ({ page }) => {
  let current = true;
  await page.route('**/api/tomorrow/feed?view=today', route => route.fulfill({ json: {
    items: [{ id: 'a', title: '阅读', feedbackItems: current ? [{ id: 'old/1', kind: 'dismiss' }] : [] }],
  } }));
  await page.route('**/api/tomorrow/feedback', route => {
    expect(route.request().method()).toBe('DELETE');
    expect(route.request().postDataJSON()).toEqual({ id: 'old/1' });
    current = false;
    return route.fulfill({ status: 404, json: { message: '记录不存在' } });
  });
  await open(page);
  await page.getByText('反馈与撤回').click();
  await click(page, '撤回忽略');
  await expect(page.getByText('找不到这条反馈，请刷新信息流核对。')).toBeVisible();
  await expect(page.getByRole('button', { name: '撤回忽略' })).toBeVisible();
  await click(page, '刷新信息流');
  await page.getByText('反馈与撤回').click();
  await expect(page.getByRole('button', { name: '忽略', exact: true })).toBeVisible();
});
