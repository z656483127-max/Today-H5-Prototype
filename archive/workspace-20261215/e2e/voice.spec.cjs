const { test, expect } = require('@playwright/test');

test('朗读偏好、仅本地语音、切页停止与无语音回退', async ({ page }) => {
  const { account, password } = require('../../../e2e/local.json');
  await page.addInitScript(() => {
    window.spoken = [];
    window.stops = 0;
    window.localVoice = true;
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ lang: 'zh-CN', localService: false },
        ...(window.localVoice ? [{ lang: 'zh-CN', localService: true }] : [])],
      speak: msg => window.spoken.push([msg.text, msg.voice.localService]),
      cancel: () => window.stops++,
    } });
  });
  let settings = { theme: 'light', fontSize: 'medium', voice: { asr: true } };
  let posted;
  await page.route('**/api/tomorrow/settings', route => {
    if (route.request().method() === 'POST') {
      posted = route.request().postDataJSON();
      settings = { ...posted, voice: { ...settings.voice, ...posted.voice } };
    }
    return route.fulfill({ json: settings });
  });
  await page.route('**/api/chat', route => {
    const { turnId } = route.request().postDataJSON();
    return route.fulfill({ contentType: 'text/event-stream',
      body: 'event: message.delta\ndata: {"delta":"回复内容"}\n\nevent: turn.completed\ndata: ' + JSON.stringify({ turnId }) + '\n\n' });
  });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  const nav = page.getByRole('navigation', { name: '工作台' });
  await nav.getByText('我的').click();
  await page.getByLabel('语音合成').selectOption('on');
  await page.getByLabel('自动朗读').selectOption('on');
  await page.getByLabel('主题', { exact: true }).selectOption('dark');
  await page.getByText('保存设置').click();
  await expect(page.getByText('设置已保存')).toBeVisible();
  expect(posted.voice).toEqual({ tts: true, read: true });
  await expect(page.locator('.tm-workspace')).toHaveAttribute('data-theme', 'dark');
  await nav.getByText('对话').click();
  await page.getByLabel('输入消息').fill('你好');
  await page.getByRole('button', { name: '发送' }).click();
  await expect(page.getByText('停止朗读')).toBeVisible();
  expect(await page.evaluate(() => window.spoken)).toEqual([['回复内容', true]]);
  await nav.getByText('明天').click();
  await expect.poll(() => page.evaluate(() => window.stops)).toBe(1);
  await page.evaluate(() => { window.localVoice = false; });
  await nav.getByText('对话').click();
  await page.getByText('朗读回复').click();
  await expect(page.getByRole('status')).toContainText('未找到本地普通话语音');
  expect(await page.evaluate(() => window.spoken.length)).toBe(1);
});

test('听写须主动开启，追加草稿，切页取消并忽略迟到结果', async ({ page }) => {
  const { account, password } = require('../../../e2e/local.json');
  await page.addInitScript(() => {
    window.SpeechRecognition = class {
      start() { window.mic = this; }
      abort() { this.aborted = true; this.onend(); }
      finish(text) {
        const result = [{ transcript: text }];
        result.isFinal = true;
        this.onresult({ results: [result] });
      }
    };
  });
  let sent = 0;
  await page.route('**/api/chat', route => { sent++; return route.abort(); });
  let settings = { voice: { tts: false, read: false } };
  await page.route('**/api/tomorrow/settings', route => {
    if (route.request().method() === 'POST') settings = route.request().postDataJSON();
    return route.fulfill({ json: settings });
  });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  const nav = page.getByRole('navigation', { name: '工作台' });
  const start = page.getByRole('button', { name: '开始听写' });
  const draft = page.getByLabel('输入消息');
  await nav.getByText('对话').click();
  await draft.fill('安排：');
  await expect(start).toHaveCount(0);
  await nav.getByText('我的').click();
  await page.getByRole('combobox', { name: '语音输入' }).selectOption('on');
  await page.getByText('保存设置').click();
  await expect(page.getByText('设置已保存')).toBeVisible();
  await nav.getByText('对话').click();
  await start.click();
  await expect(page.getByRole('button', { name: '发送' })).toBeDisabled();
  await page.evaluate(() => window.mic.finish('明天开会'));
  await expect(draft).toHaveValue('安排：明天开会');
  await start.click();
  await nav.getByText('明天').click();
  await expect.poll(() => page.evaluate(() => window.mic.aborted)).toBe(true);
  await page.evaluate(() => window.mic.finish('迟到结果'));
  await nav.getByText('对话').click();
  await expect(draft).toHaveValue('安排：明天开会');
  await start.click();
  await page.evaluate(() => window.mic.onerror({ error: 'not-allowed' }));
  await expect(page.getByText(/未获麦克风/)).toBeVisible();
  await expect(draft).toBeEditable();
  expect(sent).toBe(0);
});
