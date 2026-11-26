'use client';
import { useEffect, useState } from 'react';
import { EmptyState, Skeleton } from '@/components/ui';

const KIND_LABEL = { memorySummary: '记忆摘要', healthSummary: '健康摘要', recordingNoteSummary: '录音摘要' };

export default function MemoryPage() {
  const [state, setState] = useState('loading');
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/memories/overview', { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!alive) return;
        const list = j.data?.items || [];
        setItems(list);
        setState(list.some((x) => x.fullContent) ? 'ready' : 'empty');
      } catch (e) { if (!alive) return; setError(e.message); setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  return (
    <div className="page">
      <div className="page-head">
        <h1>记忆</h1>
        <span className="footnote">来自本地后端 /v1/memories/overview</span>
      </div>

      {state === 'loading' ? <div className="grid">{[1, 2].map((i) => <Skeleton key={i} card />)}</div> : null}
      {state === 'error' ? <EmptyState title="记忆加载失败" desc={error} actionLabel="重试" actionHref="/memory" /> : null}
      {state === 'empty' ? <EmptyState title="还没有记忆摘要" desc="后端 /v1/memories/overview 暂无内容" actionLabel="刷新" actionHref="/memory" /> : null}

      {state === 'ready' ? (
        <div className="list-wrap">
          {items.map((m, i) => (
            <div className="card" key={i} style={{ textAlign: 'left' }}>
              <div className="card-top">
                <span className="tag accent">{KIND_LABEL[m.type] || m.type}</span>
                <span className="footnote">{m.state}</span>
              </div>
              {m.fullContent ? (
                <div className="card-body" style={{ whiteSpace: 'pre-wrap' }}>{m.fullContent}</div>
              ) : (
                <div className="small">暂无内容（{m.state}）</div>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
