'use client';
import { useEffect, useState } from 'react';
import { EmptyState, Skeleton } from '@/components/ui';

export default function ModelPage() {
  const [state, setState] = useState('loading');
  const [options, setOptions] = useState([]);
  const [selected, setSelected] = useState('');
  const [display, setDisplay] = useState({});
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/pricing/status', { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!alive) return;
        const mo = (j.data && j.data.status && j.data.status.modelOptions) || null;
        if (!mo) { setState('empty'); return; }
        setOptions(mo.options || []);
        setSelected(mo.selectedOptionId || '');
        setDisplay(mo.display || {});
        setState((mo.options || []).length ? 'ready' : 'empty');
      } catch (e) { if (!alive) return; setError(e.message); setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  return (
    <div className="page">
      <div className="page-head">
        <h1>模型</h1>
        <span className="footnote">{display.title ? display.title : '来自 /v1/pricing/status.modelOptions'}</span>
      </div>
      {state === 'loading' ? <div className="list-wrap">{[1, 2, 3].map((i) => <Skeleton key={i} card />)}</div> : null}
      {state === 'error' ? <EmptyState title="模型列表加载失败" desc={error} actionLabel="重试" actionHref="/settings/model" /> : null}
      {state === 'empty' ? <EmptyState title="暂无模型选项" desc="pricing/status 未返回 modelOptions" actionLabel="刷新" actionHref="/settings/model" /> : null}
      {state === 'ready' ? (
        <>
          <div className="list-wrap">
            {options.map((o) => {
              const d = o.display || {};
              const on = o.id === selected;
              return (
                <div className={'row-item' + (on ? ' selected' : '')} key={o.id}>
                  <div className="row-main">
                    <div className="row-title">{d.title || o.id}{o.disabled ? <span className="tag" style={{ marginLeft: 6 }}>不可用</span> : null}</div>
                    <div className="small">{d.subtitle || d.description || ''}</div>
                    {d.availabilityLabel ? <div className="small">{d.availabilityLabel}</div> : null}
                  </div>
                  <span className={on ? 'tag accent' : 'tag'}>{on ? '当前' : (o.disabled ? '—' : '可选')}</span>
                </div>
              );
            })}
          </div>
          {display.tailNote ? <div className="footnote" style={{ marginTop: 10 }}>{display.tailNote}</div> : null}
        </>
      ) : null}
    </div>
  );
}
