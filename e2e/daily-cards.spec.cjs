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
