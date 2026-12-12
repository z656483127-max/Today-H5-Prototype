import { useState } from 'react';
import { Button, Card } from '@/components/tomorrow/design';
import { api, useResource } from './api';
import { Result } from './Shared';

export default function Mine({ settings, apply }) {
  const session = useResource('authn/session');
  const guardian = useResource('guardian/status');
  const [status, update] = useState('');
  async function save(e) {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.target));
    update('保存中');
    try {
      apply(await api('settings', 'POST', fields));
      update('设置已保存');
    } catch (e) { update(e.message); }
  }
  return <>
    <Result resource={session}>{data => <Card><h2>{data.username || '我的账号'}</h2></Card>}</Result>
    <Card><h2>外观设置</h2>
      <Result resource={settings}>{data => <form className="tm-stack" onSubmit={save}>
        <select name="theme" aria-label="主题" defaultValue={data.theme || 'system'}>
          <option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option>
        </select>
        <select name="fontSize" aria-label="字号" defaultValue={data.fontSize || 'medium'}>
          <option value="small">小号</option><option value="medium">标准</option><option value="large">大号</option>
        </select>
        <Button type="submit" disabled={status === '保存中'}>保存设置</Button>
      </form>}</Result>
      <p role="status">{status}</p>
    </Card>
    <Result resource={guardian}>{data => <Card><h2>守护状态</h2>
      <p>{data.running ? '运行中' : '未运行'}</p><p>{data.scope.join('、')}</p></Card>}</Result>
    <div className="tm-actions"><a href="/tomorrow.html?tab=today">TCK 与夜间流程</a>
      <a href="/tomorrow.html?tab=mine">完整偏好</a><a href="/manage.html">管理台</a></div>
  </>;
}
