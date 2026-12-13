import dynamic from 'next/dynamic';
import Incremental from './Incremental';
import { useState } from 'react';
import { Button, Card, Input, Modal, Toast } from '@/components/tomorrow/design';
import { api, useResource } from './api';
import { Result, Empty } from './Shared';

const MemoryControls = dynamic(() => import('./MemoryControls'));
export default function Memory() {
  const [manage, toggle] = useState(false);
  const memory = useResource('memory?scope=global');
  const [selection, select] = useState(null);
  const [notice, notify] = useState('');
  function finish(message) {
    select(null);
    memory.reload();
    notify(message);
  }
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
    <Button tone="quiet" aria-expanded={manage} onClick={() => toggle(!manage)}>记忆管理</Button>
    {manage && <MemoryControls reload={memory.reload}/>}
    <form className="tm-stack" onSubmit={submit}>
      <Input label="添加全局记忆" maxLength={1000} value={text} disabled={busy} error={error} onChange={e => edit(e.target.value)}/>
      <Button type="submit" disabled={busy || !text.trim()}>记住</Button>
    </form>
    <Result resource={memory}>{({ items }) => items.length ? <Incremental items={items}>{item =>
      <Card key={item.factId} aria-label={item.text.slice(0, 60)}><p className="subtle">{{ fact: '事实', taboo: '禁忌', goal: '目标' }[item.type] || '记忆'}</p>
        <p className="tm-pre">{item.text}</p>
        {item.factId && Number.isSafeInteger(item.version) && item.version > 0 &&
          <div className="tm-actions">
            <Button disabled={busy} tone="quiet" onClick={() => select({ item })}>编辑</Button>
            <Button disabled={busy} tone="danger" onClick={() => select({ item, removing: true })}>删除</Button>
          </div>}
      </Card>}</Incremental> : <Empty>还没有记忆。</Empty>}</Result>
    {selection && <MemoryDialog {...selection} close={() => select(null)} finish={finish}/>}
    <Toast message={notice} onDismiss={notify}/>
    <a href="/tomorrow.html?tab=memory">经典版记忆管理 →</a>
  </>;
}

function MemoryDialog({ item, removing, close, finish }) {
  const [draft, edit] = useState(item.text);
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const [stale, markStale] = useState(false);
  const text = draft.trim();
  const unchanged = !text || text === item.text.trim();
  function dismiss() {
    if (busy) return;
    if (stale) finish('正在刷新记忆，请核对后再操作。');
    else close();
  }
  async function submit(event) {
    event.preventDefault();
    if (busy || stale || (!removing && unchanged)) return;
    lock(true);
    fail('');
    try {
      const path = 'memory/' + encodeURIComponent(item.factId);
      const { version } = item;
      if (removing) await api(path, 'DELETE', { version });
      else await api(path, 'PATCH', { scope: 'global', text, version });
      finish(removing ? '已删除记忆' : '已更新记忆');
    } catch (err) {
      const conflict = err.status === 409 || err.status === 404;
      markStale(conflict);
      fail(conflict ? '这条记忆已变更或暂不可操作。请关闭窗口刷新后核对。' : err.message);
      lock(false);
    }
  }
  return <Modal title={removing ? '删除记忆' : '编辑记忆'} onClose={dismiss}>
    <form className="tm-stack" onSubmit={submit}>
      {removing ? <>
        <p className="tm-pre">{item.text}</p>
        <p>删除后无法恢复这条记忆。聊天记录仍会保留。</p>
      </> : <label className="tm-field">记忆内容
        <textarea rows={5} maxLength={1000} value={draft} readOnly={busy || stale}
          onChange={e => edit(e.target.value)}/>
      </label>}
      {error && <p role="alert">{error}</p>}
      {stale ? <Button onClick={dismiss}>关闭并刷新</Button> :
        <Button type="submit" tone={removing ? 'danger' : 'primary'}
          disabled={busy || (!removing && unchanged)}>
          {busy ? '处理中…' : removing ? '确认删除' : '保存修改'}
        </Button>}
    </form>
  </Modal>;
}
