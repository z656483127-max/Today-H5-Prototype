'use client';
import { useEffect, useState } from 'react';
import { EmptyState, Skeleton } from '@/components/ui';

export default function SkillsPage() {
  const [state, setState] = useState('loading');
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/skills', { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!alive) return;
        const list = j.data || j.items || [];
        setItems(list);
        setState(list.length ? 'ready' : 'empty');
      } catch (e) { if (!alive) return; setError(e.message); setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  return (
    <div className="page">
      <div className="page-head">
        <h1>技能</h1>
        <span className="footnote">{state === 'ready' ? items.length + ' 个技能 · 来自本地后端 /v1/skills' : '来自本地后端'}</span>
      </div>
      {state === 'loading' ? <div className="list-wrap">{[1, 2, 3].map((i) => <Skeleton key={i} card />)}</div> : null}
      {state === 'error' ? <EmptyState title="技能加载失败" desc={error} actionLabel="重试" actionHref="/settings/skills" /> : null}
      {state === 'empty' ? <EmptyState title="暂无技能" desc="后端 /v1/skills 返回为空" actionLabel="刷新" actionHref="/settings/skills" /> : null}
      {state === 'ready' ? (
        <div className="list-wrap">
          {items.map((s) => (
            <div className="row-item" key={s.name}>
              <div className="row-main">
                <div className="row-title">
                  {s.name}
                  {s.displaySourceName ? <span className="tag" style={{ marginLeft: 6 }}>{s.displaySourceName}</span> : null}
                </div>
                <div className="small">{(s.description || '').slice(0, 110)}</div>
                <div className="small" style={{ marginTop: 4 }}>
                  {(s.providers || []).slice(0, 3).map((p) => <span className="tag" key={String(p)} style={{ marginRight: 4 }}>{String(p)}</span>)}
                  {s.version ? <span className="footnote">v{s.version}</span> : null}
                </div>
              </div>
              <span className={s.enabled ? 'tag accent' : 'tag'}>{s.enabled ? '已启用' : '未启用'}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
