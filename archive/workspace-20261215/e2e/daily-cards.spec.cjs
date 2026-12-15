const { test, expect } = require('@playwright/test');
const { open, button } = require('./p0-open.cjs');

test('每日卡片生成锁、额度提示、反馈回读与往期', async ({ page }) => {
  const card = { hash: 'a'.repeat(64), title: '今天的阅读', meta: { why: '最近关注' } };
  let reads = 0, generated = 0, hidden = false;
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  await page.route('**/tck/today', r => {
    reads++;
    return r.fulfill({ json: { dayKey:'2026-12-13', items: generated && !hidden ? [card] : [],
      hidden: hidden ? [{ ...card, action: 'dismiss' }] : [] } });
  });
  await page.route('**/tck/generate', async r => {
    generated++;
    if (generated > 1) return r.fulfill({ status:429, json:{message:'今日卡片生成次数已达上限'} });
    await waiting;
    return r.fulfill({ json:{ items:[card], quota:{ used:1, limit:12 } } });
  });
  await page.route('**/tck/feedback', r => {
    expect(r.request().postDataJSON()).toEqual({ hash:card.hash, action:'dismiss' });
    hidden = true;
    return r.fulfill({ json:{ hash:card.hash, action:'dismiss' } });
  });
  await page.route('**/tck/batches?limit=5', r => r.fulfill({ json: { items: [{dayKey:'2026-12-12',count:1,cards:[card]}] } }));
  await open(page);
  const generate = button(page,'生成今日卡片');
  await generate.click();
  try {
    await expect(generate).toBeDisabled();
    await expect(page.getByText(/正在生成简报/)).toBeVisible();
  } finally { release(); }
  await expect(page.getByText('今天的阅读',{exact:true})).toBeVisible();
  expect(generated).toBe(1);
  await button(page,'不想看').click();
  await expect(page.getByText('已隐藏卡片。')).toBeVisible();
  expect(reads).toBe(3);
  await generate.click();
  await expect(page.getByText(/今日卡片生成次数已达上限/)).toBeVisible();
  await button(page,'往期简报').click();
  await expect(page.getByText(/2026-12-12/)).toBeVisible();
});

test('明天页按批次自动生成一次，每天的记录可展开、取消删除和删除后回读', async ({ page }) => {
  const { answerDialog } = require('./dialogs.cjs');
  const card = { hash: 'b'.repeat(64), title: '例会提纲' };
  const diary = { day: '2026-12-13', title: '12月13日记录', state: 'fresh', text: '本周完成了例会提纲。', events: ['已确认材料'] };
  let generated = 0;
  let deleted = 0;
  await page.route('**/tck/today', r => r.fulfill({ json: {
    items: generated ? [card] : [], dayKey: diary.day, currentSlot: 'evening', slot: generated ? 'evening' : null,
  } }));
  await page.route('**/tck/generate', r => {
    expect(r.request().postDataJSON()).toEqual({ auto: true });
    generated++;
    return r.fulfill({ json: { items: [card] } });
  });
  await page.route('**/diaries?limit=7', r => r.fulfill({ json: { items: deleted ? [] : [diary] } }));
  await page.route('**/diaries/' + diary.day, r => {
    expect(r.request().method()).toBe('DELETE');
    deleted++;
    return r.fulfill({ json: { ok: true, day: diary.day } });
  });
  await open(page);
  const cards = page.getByRole('region', { name: '每日卡片' });
  await button(cards, '更多操作').click();
  await expect(button(cards, '每天给我看这个')).toBeVisible();
  await button(cards, '刷新卡片').click();
  expect(generated).toBe(1);
  await page.locator('summary').filter({ hasText: '本周完成了例会提纲' }).press('Enter');
  await expect(page.getByText('已确认材料')).toBeVisible();
  await button(page, '删掉这一天的记录').click();
  await answerDialog(page, false);
  expect(deleted).toBe(0);
  await button(page, '删掉这一天的记录').click();
  await answerDialog(page, true);
  await expect(page.getByText('和我聊聊，日子会慢慢被记录下来。')).toBeVisible();
  expect(deleted).toBe(1);
  expect(generated).toBe(1);
});
