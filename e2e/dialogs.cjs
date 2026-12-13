const { expect } = require('@playwright/test');

async function answerDialog(page, answer) {
  const prompt = typeof answer === 'string';
  const dialog = page.getByRole('dialog', { name: prompt ? '改名旁聊' : '请确认操作' });
  await expect(dialog).toBeVisible();
  if (prompt) {
    const field = dialog.getByLabel('旁聊名称');
    await expect(field).toBeFocused();
    await field.fill(' ');
    await field.press('Enter');
    await expect(dialog.getByRole('alert')).toHaveText('请输入内容');
    await field.fill('长'.repeat(101));
    await expect(dialog.getByRole('alert')).toContainText('100');
    await field.fill(answer);
  } else {
    await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
    await expect(dialog).toHaveAccessibleDescription(/.+/);
  }
  await dialog.getByRole('button', { name: answer ? '确定' : '取消', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

module.exports = { answerDialog };
