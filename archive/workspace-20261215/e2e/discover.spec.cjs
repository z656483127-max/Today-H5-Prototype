const { test, expect } = require('@playwright/test');
const { open, button } = require('./p0-open.cjs');
const { answerDialog } = require('./dialogs.cjs');

test('洞察候选决策、回读、毕业与热度建议', async ({ page }) => {
  const item = { candidateId: 'cand-test', text: '最近常在读书' };
  const actions = [];
  let reads = 0;
  await page.route('**/insight/candidates', route => {
    if (route.request().method() === 'GET') {
      reads++;
      return route.fulfill({ json: { items: actions.length ? [] : [item] } });
    }
    const { candidateId, decision } = route.request().postDataJSON();
    expect(candidateId).toBe(item.candidateId);
    actions.push(decision);
    return route.fulfill({ json: { ok: true, candidateId, status: decision, graduated: decision === 'graduate', memoryCorrected: true } });
  });
  await page.route('**/insight/hot', r => r.fulfill({ json: { items: [{ key: 'reading', text: '读书最近出现三次' }] } }));
  await page.route('**/insight/bundles', r => r.fulfill({ json: { suggestions: ['两件读书计划可以合并'] } }));
  await open(page);
  expect(reads).toBe(0);
  await page.getByRole('tab', { name: '洞察板' }).click();
  await expect(page.getByText(/读书最近出现三次/)).toBeVisible();
  await expect(page.getByText('两件读书计划可以合并')).toBeVisible();
  await button(page,'认').click();
  await expect(page.getByText('已认同 · 最近常在读书')).toBeVisible();
  await button(page,'毕业').click();
  await answerDialog(page,true);
  await expect(page.getByText('已毕业 · 最近常在读书')).toBeVisible();
  expect(actions).toEqual(['ack','graduate']);
  expect(reads).toBe(3);
});
