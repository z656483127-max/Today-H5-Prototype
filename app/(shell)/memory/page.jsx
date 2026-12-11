'use client';
import {legacyRead} from '@/lib/tomorrowClient';
import FactMemory from '@/components/tomorrow/FactMemory';
import AgentDoings from '@/components/tomorrow/AgentDoings';
import { useEffect, useState } from 'react';
import { EmptyState, Skeleton } from '@/components/ui';
import { prefsList, prefSave, prefDelete, taskStates, taskState } from '@/lib/tomorrowClient';

const KIND_LABEL = { memorySummary: '记忆摘要', healthSummary: '健康摘要', recordingNoteSummary: '录音摘要' };

export default function MemoryPage() {
  const [state, setState] = useState('loading');
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await legacyRead('/api/memories/overview');
        if (!r.ok) throw new Error(r.message || r.error || ('读取失败（HTTP ' + r.status + '）'));
        const j = r;
        if (!alive) return;
        const list = j.data?.items || [];
        setItems(list);
        setState(list.some((x) => x.fullContent) ? 'ready' : 'empty');
      } catch (e) { if (!alive) return; setError(e.message); setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  return (
    <div className="page">
      <div className="page-head">
        <h1>记忆</h1>
        <span className="footnote">来自本地后端 /v1/memories/overview</span>
      </div>

      <FactMemory />
      <AgentDoings />
      <TomorrowMuted />

      <TomorrowPrefs />

      {state === 'loading' ? <div className="grid">{[1, 2].map((i) => <Skeleton key={i} card />)}</div> : null}
      {state === 'error' ? <EmptyState title="记忆加载失败" desc={error} actionLabel="重试" actionHref="/memory" /> : null}
      {state === 'empty' ? <EmptyState title="还没有记忆摘要" desc="后端 /v1/memories/overview 暂无内容" actionLabel="刷新" actionHref="/memory" /> : null}

      {state === 'ready' ? (
        <div className="list-wrap">
          {items.map((m, i) => (
            <div className="card" key={i} style={{ textAlign: 'left' }}>
              <div className="card-top">
                <span className="tag accent">{KIND_LABEL[m.type] || m.type}</span>
                <span className="footnote">{m.state}</span>
              </div>
              {m.fullContent ? (
                <div className="card-body" style={{ whiteSpace: 'pre-wrap' }}>{m.fullContent}</div>
              ) : (
                <div className="small">暂无内容（{m.state}）</div>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// 缝合：显式偏好（持久化查看/修改/删除；对今日呈现生效）
function TomorrowPrefs() {
  const [items, setItems] = useState(null);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try { const r = await prefsList(); setItems(r.ok ? (r.items || []) : []); } catch (e) { setItems([]); }
  };
  useEffect(() => { load(); }, []);
  const save = async (id, value) => {
    if (!value || !value.trim() || busy) return;
    setBusy(true);
    try { await prefSave(id ? { id, text: value } : { text: value }); setText(''); setEditing(null); await load(); window.dispatchEvent(new CustomEvent('tomorrow:updated')); } finally { setBusy(false); }
  };
  const del = async (id) => {
    if (busy) return;
    setBusy(true);
    try { await prefDelete(id); await load(); window.dispatchEvent(new CustomEvent('tomorrow:updated')); } finally { setBusy(false); }
  };
  if (items === null) return null;
  return (
    <div className="batch">
      <div className="batch-title">显式偏好（持久化 · 对今日呈现生效）</div>
      {items.length === 0 ? <div className="small">还没有显式偏好。例如「默认简洁呈现」会让今日卡片改为简洁形态。</div> : (
        <div className="list-wrap">
          {items.map((pf) => (
            <div className="row-item" key={pf.id}>
              <div className="row-main">
                <div className="row-title">{pf.text}</div>
                <div className="small">更新：{pf.updatedAt} · id：{pf.id}</div>
                {editing && editing.id === pf.id ? (
                  <div className="card-actions" style={{ marginTop: 6 }}>
                    <input className="input" value={editing.text} onChange={(e) => setEditing({ id: pf.id, text: e.target.value })} />
                    <button className="pill primary" disabled={busy} onClick={() => save(pf.id, editing.text)}>保存修改</button>
                    <button className="pill" disabled={busy} onClick={() => setEditing(null)}>取消</button>
                  </div>
                ) : null}
              </div>
              {!(editing && editing.id === pf.id) ? (
                <div className="card-actions">
                  <button className="pill" disabled={busy} onClick={() => setEditing({ id: pf.id, text: pf.text })}>修改</button>
                  <button className="pill" disabled={busy} onClick={() => del(pf.id)}>删除</button>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}
      <div className="card-actions" style={{ marginTop: 8 }}>
        <input className="input" placeholder="新增偏好，例如：默认简洁呈现" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="pill primary" disabled={busy || !text.trim()} onClick={() => save(null, text)}>新增偏好</button>
      </div>
    </div>
  );
}

// 缝合：已禁提/稍后的任务（用户入口：查看 + 恢复），数据来自 task-states 路由
const STATE_LABEL = { muted: '已禁提', deferred: '稍后（到期自动恢复）', pending: '已恢复' };

function TomorrowMuted() {
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try { const r = await taskStates(); setItems(r.ok ? (r.items || []).filter((x) => x.state !== 'pending') : []); } catch (e) { setItems([]); }
  };
  useEffect(() => { load(); }, []);
  const restore = async (taskId) => {
    if (busy) return;
    setBusy(true);
    try { await taskState(taskId, 'pending'); await load(); window.dispatchEvent(new CustomEvent('tomorrow:updated')); } finally { setBusy(false); }
  };
  if (items === null) return null;
  return (
    <div className="batch">
      <div className="batch-title">已禁提 / 稍后的任务（可恢复）</div>
      {items.length === 0 ? <div className="small">暂无禁提或稍后的任务。</div> : (
        <div className="list-wrap">
          {items.map((it) => (
            <div className="row-item" key={it.taskId}>
              <div className="row-main">
                <div className="row-title">{it.taskId}</div>
                <div className="small">{STATE_LABEL[it.state] || it.state}{it.deferredUntil ? '（到期：' + new Date(it.deferredUntil).toLocaleString('zh-CN') + '）' : ''}</div>
              </div>
              <div className="card-actions">
                <button className="pill primary" disabled={busy} onClick={() => restore(it.taskId)}>恢复</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
