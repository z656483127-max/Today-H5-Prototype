'use client';
import { useEffect, useState } from 'react';
import { EmptyState, Skeleton } from '@/components/ui';
import HealthMetricsCard from '@/components/HealthMetricsCard';

const SOURCES = [
  { id: 'apple', name: 'Apple Health', desc: '连接', icon: '🍎' },
  { id: 'whoop', name: 'WHOOP', desc: '即将开放', icon: 'Ⓦ' },
  { id: 'more', name: '更多', desc: '查看更多', icon: '◉' },
];

export default function HealthPage() {
  const [state, setState] = useState('loading');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/health/overview', { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!alive) return;
        setData(j.data || null);
        setState(j.data ? 'ready' : 'empty');
      } catch (e) { if (!alive) return; setError(e.message); setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  const signals = data?.sections?.keySignals?.items || [];
  const metricCount = data?.metricCount ?? 0;

  return (
    <div className="page">
      <div className="page-head">
        <h1>健康</h1>
        <span className="footnote">来自本地后端 /v1/health/overview{metricCount ? ' · ' + metricCount + ' 项指标' : ''}</span>
      </div>

      <div className="health-hero">
        <h2>让健康状况一目了然</h2>
        <p className="footnote">连接健康数据，在一处查看睡眠、恢复、活动等信息。</p>
        <div style={{ marginTop: 12 }}><HealthMetricsCard /></div>
        <div className="src-row">
          {SOURCES.map((s) => (
            <div key={s.id} className={'src-card ' + (s.status || '')}>
              <div className="src-icon">{s.icon}</div>
              <div className="src-name">{s.name}</div>
              <div className="src-desc">{s.desc}</div>
            </div>
          ))}
        </div>
      </div>

      {state === 'loading' ? <div className="grid cols-2">{[1, 2, 3, 4].map((i) => <Skeleton key={i} card />)}</div> : null}
      {state === 'error' ? <EmptyState title="健康数据加载失败" desc={error} actionLabel="重试" actionHref="/health" /> : null}
      {state === 'empty' ? <EmptyState title="暂无健康数据" desc="连接健康数据源后这里会显示指标" actionLabel="刷新" actionHref="/health" /> : null}

      {state === 'ready' ? (
        <>
          <div className="muted-label">今天</div>
          <div className="grid cols-2">
            {signals.map((m) => (
              <div className="card metric" key={m.key}>
                <div className="metric-head">
                  <span style={{ color: m.icon?.color || undefined }}>
                    {m.title}
                  </span>
                  <span className="footnote">{m.visualization?.type || ''}</span>
                </div>
                <div className="metric-value">{m.primary?.value || '--'}{m.primary?.unit ? ' ' + m.primary.unit : ''}</div>
                <div className="footnote">{m.primary?.type === 'time' && !m.primary?.value ? '未采集' : m.state}</div>
              </div>
            ))}
          </div>

          <div className="muted-label" style={{ marginTop: 16 }}>健康记录</div>
          <div className="card">
            <div className="empty-inline">连接 Apple Health 后，这里会出现你的健康记录与周报</div>
          </div>
        </>
      ) : null}
    </div>
  );
}
