'use client';
import { useEffect, useState } from 'react';
import { EmptyState, Skeleton } from '@/components/ui';

// EVIDENCE: A -- 数据来自实测 /v1/pricing/status（plan/usage/breakdown）
export default function SubscriptionPage() {
  const [state, setState] = useState('loading');
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/pricing/status', { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!alive) return;
        const st = (j.data && j.data.status) || null;
        setStatus(st);
        setState(st ? 'ready' : 'empty');
      } catch (e) { if (!alive) return; setError(e.message); setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  const usage = status && status.usage ? status.usage : null;
  const bd = usage && usage.breakdown ? usage.breakdown : null;
  const items = (bd && Array.isArray(bd.items)) ? bd.items : [];

  return (
    <div className="page">
      <div className="page-head">
        <h1>订阅与用量</h1>
        <span className="footnote">来自本地后端 /v1/pricing/status</span>
      </div>

      {state === 'loading' ? <div className="grid">{[1, 2].map((i) => <Skeleton key={i} card />)}</div> : null}
      {state === 'error' ? <EmptyState title="加载失败" desc={error} actionLabel="重试" actionHref="/settings/subscription" /> : null}
      {state === 'empty' ? <EmptyState title="暂无订阅信息" desc="后端未返回状态" actionLabel="刷新" actionHref="/settings/subscription" /> : null}

      {state === 'ready' ? (
        <>
          <div className="card">
            <div className="card-top">
              <span className="tag accent">当前套餐</span>
              <span className="footnote">{status.accessPhase || ''}</span>
            </div>
            <div className="usage-big">{status.display && status.display.title ? status.display.title : status.plan}</div>
            <div className="small">{status.display && status.display.subtitle ? status.display.subtitle : ''}</div>
            <div className="small" style={{ marginTop: 6 }}>
              {status.subscriptionState ? '订阅状态：' + status.subscriptionState : ''}
              {status.serviceState ? ' · 服务：' + status.serviceState : ''}
            </div>
          </div>

          {usage ? (
            <div className="card usage-top">
              <div className="usage-head">
                <span className="muted-label">{usage.title || '用量'}</span>
                <span className="tag">{usage.period || ''}</span>
              </div>
              <div className="usage-big">{bd && bd.display && bd.display.remainingPercentText ? bd.display.remainingPercentText : usage.progressText}</div>
              <div className="usage-track"><div style={{ width: (100 - Number(usage.progress || 0)) + '%' }} /></div>
              <div className="small">{bd && bd.display && bd.display.totalUsedText ? bd.display.totalUsedText : usage.progressText}</div>
              <div className="small" style={{ marginTop: 4 }}>{usage.refreshText || ''}{usage.subtitle ? ' · ' + usage.subtitle : ''}</div>
            </div>
          ) : null}

          {items.length ? (
            <>
              <div className="muted-label">用量明细 ⓘ</div>
              <div className="list-wrap">
                {items.map((it) => (
                  <div className="row-item" key={it.key}>
                    <div className="row-main">
                      <div className="row-title">{it.display && it.display.title ? it.display.title : it.key}</div>
                      <div className="small">{it.key}</div>
                    </div>
                    <span className="usage-pct">{it.display && it.display.percentText ? it.display.percentText : (it.usedPercent != null ? it.usedPercent + '%' : '')}</span>
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
