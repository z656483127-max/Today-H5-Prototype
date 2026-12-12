const { test, expect } = require('@playwright/test');

test('朗读偏好、仅本地语音、切页停止与无语音回退', async ({ page }) => {
  const { account, password } = require('./local.json');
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
  await nav.getByText('今日').click();
  await expect.poll(() => page.evaluate(() => window.stops)).toBe(1);
  await page.evaluate(() => { window.localVoice = false; });
  await nav.getByText('对话').click();
  await page.getByText('朗读回复').click();
  await expect(page.getByRole('status')).toContainText('未找到本地普通话语音');
  expect(await page.evaluate(() => window.spoken.length)).toBe(1);
});
