const { test, expect } = require('@playwright/test');
const { open, button } = require('./p0-open.cjs');
const { answerDialog } = require('./dialogs.cjs');

test('记忆抽取逐项核实，忽略不写记忆', async ({ page }) => {
  let pending = [{ id:'a', text:'偏爱散步', at:11 }, { id:'b', text:'错误候选', at:12 }];
  const facts = [];
  await page.route('**/memory?scope=global', r => r.fulfill({ json: { items: facts } }));
  await page.route('**/extract?limit=100', r => r.fulfill({ json: { items: pending } }));
  await page.route('**/extract', r => {
    const [{id, decision, at}] = r.request().postDataJSON().batch;
    const row = pending.find(i => i.id === id);
    expect(row.at).toBe(at);
    if (decision === 'ack') facts.push({ text: row.text, factId: id });
    pending = pending.filter(i => i.id !== id);
    return r.fulfill({ json: { results: [{ id, decision, ok: true, status: 'done' }] } });
  });
  await open(page,'记忆');
  await button(page,'记忆管理').click();
  await button(page,'确认进记忆').first().click();
  await answerDialog(page,true);
  await expect(page.getByText('已在记忆列表中核实。')).toBeVisible();
  await expect(page.getByRole('article',{ name:'偏爱散步' })).toBeVisible();
  await button(page,'忽略').click();
  await expect(page.getByText('已忽略，未写入记忆。')).toBeVisible();
  expect(facts).toHaveLength(1);
  await expect(page.getByText('错误候选')).toHaveCount(0);
});

test('禁忌和别再提添加、恢复，按服务端回读展示', async ({ page }) => {
  let list = [];
  for (const path of ['taboos','suppression']) {
    await page.route('**/api/tomorrow/' + path + '*', route => {
      const req = route.request();
      if (req.method() === 'POST') {
        const body = req.postDataJSON();
        list = [{ ...body, id:path, active:true }];
        return route.fulfill({ json: { item:list[0], rule:list[0] } });
      }
      if (req.method() === 'DELETE') {
        expect(new URL(req.url()).searchParams.get('id')).toBe(path);
        list[0].active = false;
        return route.fulfill({ json:{ id:path } });
      }
      return route.fulfill({ json:path === 'taboos' ? list.filter(x=>x.active) : { rules:list } });
    });
  }
  await open(page,'记忆');
  await button(page,'记忆管理').click();
  for (const name of ['禁忌','别再提']) {
    const panel = page.getByRole('region',{name,exact:true});
    await panel.getByLabel(name+'主题').fill('旧提醒');
    await button(panel,'添加'+name).click();
    await expect(panel.getByText('旧提醒',{exact:true})).toBeVisible();
    await button(panel,'恢复提醒').click();
    await answerDialog(page,true);
    await expect(panel.getByText('暂无'+name+'规则。')).toBeVisible();
  }
});
