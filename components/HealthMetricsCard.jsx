'use client';
import { useEffect, useState } from 'react';

// EVIDENCE: A -- 实测 /v1/health/metrics（M7 扫描）
export default function HealthMetricsCard() {
  const [state, setState] = useState('loading');
  const [items, setItems] = useState([]);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const j = await fetch('/api/health/metrics', { cache: 'no-store' }).then((r) => r.json());
        if (!alive) return;
        setItems((j.data && j.data.items) || []);
        setState('ready');
      } catch (e) { if (!alive) return; setState('error'); }
    })();
    return () => { alive = false; };
  }, []);
  if (state === 'loading') return <div className="card"><div className="small">指标加载中…</div></div>;
  if (state === 'error') return <div className="card"><div className="small">指标加载失败</div></div>;
  return (
    <div className="card">
      <div className="card-top"><span className="tag accent">指标 · 真实数据</span><span className="footnote">/v1/health/metrics</span></div>
      {items.length === 0 ? (
        <div className="small" style={{ marginTop: 8 }}>暂无健康指标（未连接数据源）</div>
      ) : (
        <div className="list-wrap" style={{ marginTop: 8 }}>
          {items.map((m, i) => (
            <div className="row-item" key={m.id || i}>
              <div className="row-main"><div className="row-title">{m.name || m.metricKey}</div><div className="small">{m.unit || ''}</div></div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
