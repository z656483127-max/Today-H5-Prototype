import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { Button, Input, Modal, Toast } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { api, useResource } from './api';
import { Result } from './Shared';
import MenuButton from './MenuButton';
import Incremental from './Incremental';
import Preferences from './Preferences';
import MemoryFiles from './MemoryFiles';
import './personal-classic.css';

const MemoryControls = dynamic(() => import('./MemoryControls'));
const VoiceNotes = dynamic(() => import('./VoiceNotes'));
const Relations = dynamic(() => import('./Relations'));
const sources = ['全部','对话','语音','文档','关于我'];
const logLabels = {
  create:'记下', update:'改成', nightly:'夜间整理', superseded:'过时', merged:'合并',
  task_done:'任务带走', restored:'恢复', topic:'归类', deleted:'删了一条',
};
const sourceOf = row => /语音/.test(row.source) ? '语音' : /文档|文件/.test(row.source) ? '文档' : '对话';
const display = text => text.replace(/用户的/g, '你的').replace(/用户/g, '你');

function ChangeLog() {
  const resource = useResource('memory/changelog?limit=60');
  return <Result resource={resource}>{({ items }) => items.length ?
    <ol>{items.map((row, i) => <li key={i}>
      {String(row.at || '').slice(5,16).replace('T',' ')} <b>{logLabels[row.kind] || row.kind}</b>{' '}
      {row.kind === 'deleted' ? '（内容已删除，不保留）' :
        display((row.text || '').slice(0,60)) + (row.why ? '（' + row.why.slice(0,60) + '）' : '')}
    </li>)}</ol> : <p>还没有变更</p>}</Result>;
}

function Fact({ item, busy, select, move }) {
  const [open, toggle] = useState(false);
  const text = display(item.text);
  return <article aria-label={text.slice(0,60)}>
    <button className="pc-fact" aria-expanded={open} onClick={() => toggle(!open)}>
      <span>{text}{item.provenance === 'user_statement' && <small>用户声明 · 未核实</small>}</span>
      <span aria-hidden="true">›</span>
    </button>
    {open && <>
      <p className="subtle">来源：{item.source || '你说的'}</p>
      <p className="subtle">版本 v{item.version || 1}{item.version > 1 && item.updatedAt ? ' · 上次更正 ' + new Date(item.updatedAt).toLocaleDateString('zh-CN') : ' · 尚未更正过'}</p>
      {item.factId && Number.isSafeInteger(item.version) && item.version > 0 &&
        <div className="tm-actions">
          <button className="pc-btn" disabled={busy} onClick={() => select({ item })}>更正</button>
          <button className="pc-btn" disabled={busy} onClick={() => move(item)}>移入禁忌</button>
          <Button disabled={busy} tone="danger" onClick={() => select({ item, removing: true })}>删除</Button>
        </div>}
    </>}
  </article>;
}

function changeType(row, type) {
  return api('memory/' + encodeURIComponent(row.factId), 'PATCH', {
    text: row.text, type, scope: 'global', version: row.version, source: row.source || null,
  });
}

export default function Memory({ openMenu, go }) {
  const [manage, toggle] = useState(false);
  const [history, expand] = useState(false);
  const [relations, show] = useState(false);
  const [source, filter] = useState('全部');
  const [compact, shrink] = useState(false);
  const [prefCount, count] = useState(0);
  const [revision, refresh] = useState(0);
  const ask = useDialog();
  const memory = useResource('memory?scope=global');
  const taboos = useResource('taboos');
  const [selection, select] = useState(null);
  const [notice, notify] = useState('');
  const [text, edit] = useState('');
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const [warning, warn] = useState('');
  const facts = memory.data?.items.filter(item => item.type !== 'taboo') || [];
  useEffect(() => {
    function update() { shrink(window.scrollY > 40); }
    window.addEventListener('scroll', update, { passive:true });
    return () => window.removeEventListener('scroll', update);
  }, []);

  function reload() {
    memory.reload();
    taboos.reload();
  }
  function finish(message) {
    select(null);
    memory.reload();
    notify(message);
  }

  // The API has two independent writes. Never report both as successful if one failed.
  async function move(item) {
    if (busy || !await ask('将这条记忆移入禁忌？以后不再主动提起。')) return;
    lock(true);
    warn('');
    let changed = false;
    try {
      await changeType(item, 'taboo');
      changed = true;
      await api('taboos', 'POST', { text:item.text, source:'你从事实记忆移入' });
      notify('已移入禁忌，不再提醒。');
    } catch (e) { warn((changed ? '记忆已变更，提醒屏蔽未确认。' : '') + e.message); }
    finally { reload(); refresh(i => i + 1); lock(false); }
  }

  async function restore(row) {
    if (busy || !await ask('撤回这条屏蔽并恢复相关记忆？')) return;
    const item = memory.data?.items.find(f => f.type === 'taboo' && f.text === row.text);
    lock(true);
    warn('');
    let changed = false;
    try {
      await api('taboos?id=' + encodeURIComponent(row.id), 'DELETE');
      changed = true;
      if (item) await changeType(item, 'fact');
      notify('已撤回提醒屏蔽。');
    } catch (e) { warn((changed ? '屏蔽已撤回，记忆恢复未确认。' : '') + e.message); }
    finally { reload(); refresh(i => i + 1); lock(false); }
  }

  async function submit(e) {
    e.preventDefault();
    if (busy || !text.trim()) return;
    lock(true);
    fail('');
    try {
      await api('memory', 'POST', { scope:'global', text:text.trim() });
      edit('');
      filter('全部');
      finish('已记下来。');
    } catch (e) { fail(e.message); }
    finally { lock(false); }
  }

  return <div className="pc-page">
    <header className="pc-mem-head" data-compact={compact}>
      <MenuButton openMenu={openMenu}/><h2>记忆</h2>
    </header>
    <section className="pc-card">
      <h3>记着的事</h3>
      {source === '关于我' ? <button className="pc-btn" onClick={() => go('mine','profile')}>查看我的资料</button> : <>
        {source === '语音' && <VoiceNotes/>}
        <Result resource={memory}>{() => {
          const rows = source === '全部' ? facts : facts.filter(item => sourceOf(item) === source);
          return rows.length ? <Incremental key={source} items={rows}>{item =>
            <Fact key={item.factId} item={item} busy={busy} select={select} move={move}/>}
          </Incremental> : source !== '语音' && <p role="status" className="pc-empty">{source === '全部' ?
            '还没有。平时随口说说你的事，或者说“记住：……”，我就记在这里。' : '还没有从「' + source + '」来源记下的记忆。'}</p>;
        }}</Result>
      </>}
    </section>
    <section className="pc-card">
      <h3>不再提</h3>
      <Result resource={taboos}>{items => items.length ? items.map(row =>
        <div className="pc-line" key={row.id}>{row.text}
          <button className="pc-btn" disabled={busy || !memory.data || row.revocable === false} onClick={() => restore(row)}>恢复提醒</button>
        </div>) : <p className="pc-taboo">还没有。在对话里说“这个别再提了”，我就记在这里，以后不再主动说起。</p>}</Result>
      {warning && <p role="alert">{warning}</p>}
    </section>
    <MemoryFiles reload={reload}/>
    <details className="pc-more">
      <summary>更多：自己加一条、按来源看、记忆偏好</summary>
      <div className="pc-card pc-line">
        事实 {facts.length} 条 · 偏好 {prefCount} 条 · 禁忌 {taboos.data?.length || 0} 条
        <button className="pc-btn" onClick={() => show(true)}>关系库</button>
      </div>
      <div className="pc-toggle" role="group" aria-label="按来源看记忆">
        {sources.map(name => <button className="pc-btn" key={name} aria-pressed={source === name} onClick={() => {
          filter(name);
          window.scrollTo(0,0);
        }}>{name}</button>)}
      </div>
      <form className="tm-stack" onSubmit={submit}>
        <Input label="添加全局记忆" placeholder="记一条新事实，一句话就行" maxLength={1000} value={text}
          disabled={busy} error={error} onChange={e => edit(e.target.value)}/>
        <Button type="submit" disabled={busy || !text.trim()}>记下来</Button>
      </form>
      <Button tone="quiet" aria-expanded={manage} onClick={() => toggle(!manage)}>记忆管理</Button>
      {manage && <MemoryControls key={revision} reload={reload} refreshPreview={taboos.reload}/>}
      <Preferences count={count}/>
      <a href="/tomorrow.html?tab=memory">经典版记忆管理 →</a>
    </details>
    <details className="pc-log" onToggle={event => expand(event.currentTarget.open)}>
      <summary>变更记录（每条记忆什么时候、因为什么变的）</summary>
      {history && <ChangeLog/>}
    </details>
    {relations && <Modal title="关系库" onClose={() => show(false)}><Relations/></Modal>}
    {selection && <MemoryDialog {...selection} close={() => select(null)} finish={finish}/>}
    <Toast message={notice} onDismiss={notify}/>
  </div>;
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
