'use client';
import {legacyRead} from '@/lib/tomorrowClient';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { EmptyState, Skeleton } from '@/components/ui';
import { tasksList, disposition } from '@/lib/tomorrowClient';

const STATUS_LABEL = { completed: '已完成', running: '进行中', pending: '排队中', failed: '失败', stopped: '已停止' };
const TYPE_LABEL = { background: '后台任务', general: '通用', work: '工作', life: '生活', health: '健康', information: '信息', money: '财务', family: '家庭', learning: '学习', people: '人物', interests: '兴趣', travel: '出行' };

export default function TasksPage() {
  const [state, setState] = useState('loading');
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await legacyRead('/api/tasks?limit=50');
        if (!r.ok) throw new Error(r.message || r.error || ('读取失败（HTTP ' + r.status + '）'));
        const j = r;
        if (!alive) return;
        setItems(j.data || []);
        setState((j.data || []).length ? 'ready' : 'empty');
      } catch (e) { if (!alive) return; setError(e.message); setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  return (
    <div className="page">
      <div className="page-head">
        <h1>任务</h1>
        <span className="footnote">{state === 'ready' ? items.length + ' 条（来自本地后端 /v1/tasks）' : '数据来自本地后端'}</span>
      </div>

      <TomorrowTasks />

      {state === 'loading' ? <div className="list-wrap">{[1, 2, 3].map((i) => <Skeleton key={i} card />)}</div> : null}
      {state === 'error' ? <EmptyState title="任务加载失败" desc={error} actionLabel="重试" actionHref="/tasks" /> : null}
      {state === 'empty' ? <EmptyState title="还没有任务" desc="后端 /v1/tasks 暂无数据" actionLabel="刷新" actionHref="/tasks" /> : null}

      {state === 'ready' ? (
        <div className="list-wrap">
          {items.map((t) => (
            <div className="row-item" key={t.id}>
              <div className="row-main">
                <div className="row-title">{t.name}</div>
                <div className="small">
                  {TYPE_LABEL[t.taskType] || t.taskType || '任务'} · {STATUS_LABEL[t.status] || t.status || '未知'}
                  {t.outputFiles && t.outputFiles.length ? ' · ' + t.outputFiles.length + ' 个产物' : ''}
                </div>
              </div>
              <span className={`tag ${t.status === 'completed' ? '' : 'accent'}`}>{STATUS_LABEL[t.status] || t.status}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// 缝合：行动清单（plan 任务）— 两轴状态、成果事项、完成/稍后/恢复
const ES_LABEL = { queued: '排队中', running: '执行中', succeeded: '已完成', failed: '失败', needs_reconciliation: '需对账' };
const DIS_LABEL = { pending: '待处置', done: '完成', deferred: '稍后' };

function TomorrowTasks() {
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const r = await tasksList();
      if (!r.ok) { setItems([]); return; }
      setItems((r.items || []).filter((t) => t.taskType === 'plan'));
    } catch (e) { setItems([]); }
  };
  useEffect(() => {
    load();
    const onUpd = () => load();
    window.addEventListener('tomorrow:updated', onUpd);
    return () => window.removeEventListener('tomorrow:updated', onUpd);
  }, []);
  const act = async (id, action) => {
    if (busy) return;
    setBusy(true);
    try { await disposition(id, action); await load(); } catch (e) {} finally { setBusy(false); }
  };
  if (items === null) return null;
  return (
    <div className="batch">
      <div className="batch-title">行动清单（规则版 · 本地 worker 执行 · 同一任务对象）</div>
      {items.length === 0 ? <div className="small">还没有行动清单。在左下对话输入待办→确认后生成。</div> : (
        <div className="list-wrap">
          {items.map((t) => (
            <div className="row-item" key={t.id} style={{ display: 'block' }}>
              <div className="row-main">
                <div className="row-title"><Link className="link" href={'/tasks/' + encodeURIComponent(t.id)}>{t.name}</Link></div>
                <div className="small">
                  执行：{ES_LABEL[t.status] || t.status} · 处置：{DIS_LABEL[t.disposition || 'pending']} · 第 {t.attempt || 0} 次尝试 · taskId：{t.id}
                </div>
                {t.result && Array.isArray(t.result.items) && t.result.items.length > 0 && (
                  <div className="small" style={{ marginTop: 4 }}>成果：{t.result.items.map((i) => i.what).join(' / ')}</div>
                )}
              </div>
              <div className="card-actions" style={{ marginTop: 6 }}>
                {t.status === 'succeeded' || t.status === 'failed' || t.status === 'needs_reconciliation' ? (
                  (t.disposition || 'pending') === 'pending' ? (
                    <>
                      <button className="pill primary" disabled={busy} onClick={() => act(t.id, 'complete')}>完成</button>
                      <button className="pill" disabled={busy} onClick={() => act(t.id, 'defer')}>稍后</button>
                    </>
                  ) : (
                    <button className="pill" disabled={busy} onClick={() => act(t.id, 'restore')}>恢复待办</button>
                  )
                ) : <span className="tag accent">{ES_LABEL[t.status] || t.status}</span>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
