import { useState } from 'react';
import { Button, Card, Input } from '@/components/tomorrow/design';
import { api, useResource } from './api';
import { Result, Empty } from './Shared';

export default function Memory() {
  const memory = useResource('memory?scope=global');
  const [text, edit] = useState('');
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  async function submit(e) {
    e.preventDefault();
    lock(true);
    fail('');
    try {
      await api('memory', 'POST', { scope: 'global', text: text.trim() });
      edit('');
      memory.reload();
    } catch (e) { fail(e.message); }
    finally { lock(false); }
  }
  return <>
    <form className="tm-stack" onSubmit={submit}>
      <Input label="添加全局记忆" maxLength={1000} value={text} disabled={busy} error={error} onChange={e => edit(e.target.value)}/>
      <Button type="submit" disabled={busy || !text.trim()}>记住</Button>
    </form>
    <Result resource={memory}>{({ items }) => items.length ? items.map(item =>
      <Card key={item.factId}><p className="subtle">{{ fact: '事实', taboo: '禁忌', goal: '目标' }[item.type] || '记忆'}</p>
        <p>{item.text}</p></Card>) : <Empty>还没有记忆。</Empty>}</Result>
    <a href="/tomorrow.html?tab=memory">管理与删除记忆 →</a>
  </>;
}
