'use client';
import { useEffect, useState } from 'react';
import { EmptyState, Skeleton } from '@/components/ui';

export default function BrowserPage() {
  const [state, setState] = useState('loading');
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/browser/sessions', { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!alive) return;
        const list = (j.data && j.data.items) || [];
        setItems(list);
        setState(list.length ? 'ready' : 'empty');
      } catch (e) { if (!alive) return; setError(e.message); setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  return (
    <div className="page">
      <div className="page-head"><h1>浏览器</h1><span className="footnote">来自本地后端 /v1/browser/sessions</span></div>
      {state === 'loading' ? <div className="grid">{[1].map((i) => <Skeleton key={i} card />)}</div> : null}
      {state === 'error' ? <EmptyState title="加载失败" desc={error} actionLabel="重试" actionHref="/browser" /> : null}
      {state === 'empty' ? (
        <div className="empty-box tall">
          <div className="empty-title">无法连接浏览器</div>
          <div className="empty-desc">安装浏览器扩展或连接云电脑后可用</div>
        </div>
      ) : null}
      {state === 'ready' ? (
        <div className="list-wrap">
          {items.map((s, i) => (
            <div className="row-item" key={s.id || i}>
              <div className="row-main"><div className="row-title">{s.title || s.url || '会话'}</div><div className="small">{s.status || ''}</div></div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
