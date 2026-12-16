'use client';
import { useEffect, useState } from 'react';
import { EmptyState, Skeleton } from '@/components/ui';

export default function ConnectorsPage() {
  const [state, setState] = useState('loading');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/connectors', { cache: 'no-store' });
        if (r.status === 401) throw new Error('请重新登录后再查看参考清单。');
        if (r.status === 403) throw new Error('当前账号无权查看参考清单。');
        if (!r.ok) throw new Error('参考清单暂不可用，请稍后重试。');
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
        <h1>连接应用</h1>
        <span className="footnote">{state === 'ready' ? (Array.isArray(data) ? data.length : 0) + ' 项 · 演示数据（未接入真实连接器）' : '演示数据 · 未接入真实连接器'}</span>
      </div>
      <p className="small" role="status" style={{ marginBottom: 10 }}>这里是参考清单（fixture），不代表真实连接或授权状态；真实连接器接入尚未上线。</p>
      {state === 'loading' ? <div className="list-wrap">{[1, 2, 3].map((i) => <Skeleton key={i} card />)}</div> : null}
      {state === 'error' ? <EmptyState title="加载失败" desc={error} actionLabel="重试" actionHref="/settings/connectors" /> : null}
      {state === 'empty' ? <EmptyState title="暂无数据" desc="后端暂无返回" actionLabel="刷新" actionHref="/settings/connectors" /> : null}
      {state === 'ready' ? (<div className="list-wrap">{data.map((c) => (
            <div className="row-item" key={c.id}>
              <div className="row-main">
                <div className="row-title">{c.name}</div>
                <div className="small">{(c.description || '').slice(0, 80)}</div>
                <div className="small" style={{ marginTop: 4 }}>
                  {(c.platforms || []).map((p) => <span className="tag" key={p} style={{ marginRight: 4 }}>{p}</span>)}
                  {c.authMethod ? <span className="footnote">授权：{c.authMethod}</span> : null}
                </div>
              </div>
              <span className={c.connectable ? 'tag accent' : 'tag'}>{c.connectable ? '仅演示' : '未开放'}</span>
            </div>
          ))}</div>) : null}
    </div>
  );
}
