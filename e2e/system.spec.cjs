const { test, expect } = require('@playwright/test');
const { buildSync } = require('esbuild');
const path = require('node:path');

test('设计系统 · 表单、对话框焦点、键盘切换与通知', async ({ page }) => {
  const root = path.resolve(__dirname, '../components/tomorrow/design');
  const bundle = buildSync({
    stdin: { resolveDir: root, loader: 'jsx', contents: `
      import React, {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {Button, Card, Input, Tabs, Toast, Modal} from './index.jsx';
      function Demo(){
        const [open, toggle] = useState(false);
        const [tab, change] = useState('a');
        const [message, set] = useState('');
        return <Card>
          <Button onClick={() => toggle(true)}>打开</Button>
          {open && <Modal title="新文档" onClose={() => toggle(false)}>
            <Input label="标题" error="不能为空"/>
          </Modal>}
          <Tabs label="视图" value={tab} onChange={change} items={[
            {key:'a',name:'今日',content:'今天'},
            {key:'b',name:'任务',content:<Button onClick={()=>set('已完成')}>完成</Button>}
          ]}/>
          <Toast message={message} onDismiss={set}/>
        </Card>
      }
      createRoot(document.querySelector('main')).render(<Demo/>);
    ` },
    bundle: true, write: false,
  });
  await page.setContent('<main class="tm"></main>');
  await page.addStyleTag({ path: path.join(root, 'system.css') });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const open = page.getByRole('button', { name: '打开' });
  await open.click();
  await expect(page.getByRole('dialog', { name: '新文档' })).toBeVisible();
  await expect(page.getByLabel('标题')).toHaveAccessibleDescription('不能为空');
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await page.getByRole('tab', { name: '今日' }).press('ArrowRight');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('任务');
  await page.getByRole('button', { name: '完成' }).click();
  await expect(page.getByRole('status')).toHaveText('已完成');
  await expect(page.getByRole('status')).toBeEmpty();
});
