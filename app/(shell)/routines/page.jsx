'use client';
import { useEffect, useState } from 'react';
import { EmptyState, Skeleton } from '@/components/ui';

export default function RoutinesPage() {
  const [state, setState] = useState('loading');
  const [templates, setTemplates] = useState([]);
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [t, a] = await Promise.all([
          fetch('/api/automations/templates', { cache: 'no-store' }).then((r) => r.json()),
          fetch('/api/automations', { cache: 'no-store' }).then((r) => r.json()),
        ]);
        if (!alive) return;
        setTemplates((t.data && t.data.items) || []);
        setItems((a && a.data) || []);
        setState('ready');
      } catch (e) { if (!alive) return; setError(e.message); setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  return (
    <div className="page">
      <div className="page-head">
        <h1>例程</h1>
        <span className="footnote">模板来自 /v1/automations/templates · 我的例程 {items.length} 条</span>
      </div>
      {state === 'loading' ? <div className="list-wrap">{[1, 2].map((i) => <Skeleton key={i} card />)}</div> : null}
      {state === 'error' ? <EmptyState title="加载失败" desc={error} actionLabel="重试" actionHref="/routines" /> : null}
      {state === 'ready' ? (
        <>
          <div className="muted-label">官方模板（{templates.length}）</div>
          <div className="list-wrap">
            {templates.map((t, i) => (
              <div className="row-item" key={t.name || i}>
                <div className="row-main">
                  <div className="row-title">{t.title || t.name}</div>
                  <div className="small">{(t.description || '').slice(0, 100)}</div>
                  {t.schedule || t.cron ? <div className="small">排期：{t.schedule || t.cron}</div> : null}
                </div>
                <span className="tag">{t.category || '模板'}</span>
              </div>
            ))}
          </div>
          {items.length === 0 ? (
            <div className="empty-box tall" style={{ marginTop: 12 }}>
              <div className="empty-title">还没有运行中的例程</div>
              <div className="empty-desc">从上方模板创建后，会按排期自动运行</div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
