const { test, expect } = require('@playwright/test');
const { account, password } = require('./local.json');

test('旁聊改名、按会话不记忆、撤回附件、发送文件 ID、删除回读', async ({ page }) => {
  let items = [{ id: 'side', title: '讨论' }];
  let privacy = [];
  let sent, removed;
  await page.route(/\/api\/tomorrow\/conversations(?:[/?]|$)/, route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const body = route.request().postDataJSON();
    if (url.pathname.endsWith('/nomemory')) {
      if (method === 'POST') privacy = body.on ? [body.conversationId] : [];
      return route.fulfill({ json: { items: privacy } });
    }
    if (url.pathname.endsWith('/files')) return route.fulfill({ json: { file: { fileId: 'file-a' } } });
    if (url.pathname.endsWith('/files/file-a')) {
      removed = method;
      return route.fulfill({ json: { removed: true } });
    }
    if (method === 'DELETE' && url.searchParams.get('id') === 'side') items = [];
    if (method === 'POST') items = [body];
    return route.fulfill({ json: { items, item: items[0] } });
  });
  await page.route('**/api/chat', route => {
    sent = route.request().postDataJSON();
    return route.fulfill({ contentType: 'text/event-stream', body: 'event: message.delta\ndata: {"delta":"已阅读"}\n\nevent: turn.completed\ndata: ' + JSON.stringify({ turnId: sent.turnId }) + '\n\n' });
  });
  await page.goto('/tomorrow/workspace');
  await page.fill('#accountInput', account);
  await page.fill('#passwordInput', password);
  await page.click('#loginPwdBtn');
  await page.getByRole('navigation').getByText('对话').click();
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const select = page.getByRole('combobox', { name: '会话' });
  await select.selectOption('side');
  page.once('dialog', d => d.accept('讨论材料'));
  await click('改名旁聊');
  await expect(select).toContainText('讨论材料');
  await page.getByLabel('本会话不记忆').click();
  await expect(page.getByLabel('本会话不记忆')).toBeChecked();
  await page.getByText(/添加附件/).click();
  const upload = () => page.getByLabel('上传附件').setInputFiles({ name: '材料.txt', mimeType: 'text/plain', buffer: Buffer.from('测试') });
  await upload();
  await click('撤回附件');
  await expect.poll(() => removed).toBe('DELETE');
  await expect(page.getByLabel('上传附件')).toBeEnabled();
  await upload();
  await expect(page.getByText('撤回附件')).toBeVisible();
  await expect(select).toBeDisabled();
  await page.getByLabel('输入消息').fill('读一下');
  await click('发送');
  await expect(page.getByText('已阅读')).toBeVisible();
  expect(sent).toMatchObject({ conversationId: 'side', attachments: ['file-a'], noMemory: true });
  page.once('dialog', d => d.accept());
  await click('删除旁聊');
  await expect(select).toHaveValue('main');
  await expect(page.getByLabel('本会话不记忆')).not.toBeChecked();
  await expect(select).not.toContainText('讨论材料');
});
