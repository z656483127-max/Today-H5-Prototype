'use client';
import { useEffect, useState } from 'react';
import { EmptyState, Skeleton } from '@/components/ui';

export default function THISPAGE() {
  const [state, setState] = useState('loading');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/channels', { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!alive) return;
        const list = Array.isArray(j) ? j : (j.data || j.items || []);
        setData(list);
        setState(list.length ? 'ready' : 'empty');
      } catch (e) { if (!alive) return; setError(e.message); setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  return (
    <div className="page">
      <div className="page-head">
        <h1>连接聊天工具</h1>
        <span className="footnote">{state === 'ready' ? (Array.isArray(data) ? data.length : 0) + ' 项 · 来自本地后端' : '来自本地后端'}</span>
      </div>
      {state === 'loading' ? <div className="list-wrap">{[1, 2, 3].map((i) => <Skeleton key={i} card />)}</div> : null}
      {state === 'error' ? <EmptyState title="加载失败" desc={error} actionLabel="重试" actionHref="/settings/channels" /> : null}
      {state === 'empty' ? <EmptyState title="暂无数据" desc="后端暂无返回" actionLabel="刷新" actionHref="/settings/channels" /> : null}
      {state === 'ready' ? (<div className="list-wrap">{data.map((c) => (
            <div className="row-item" key={c.id}>
              <div className="row-main">
                <div className="row-title">{c.name}</div>
                <div className="small">{c.description || ('类型：' + c.type)}</div>
              </div>
              <span className="tag accent">已连接</span>
            </div>
          ))}</div>) : null}
    </div>
  );
}
