'use client';
import { useEffect, useState } from 'react';
import { EmptyState, Skeleton } from '@/components/ui';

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
        const r = await fetch('/api/tasks?limit=50', { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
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
