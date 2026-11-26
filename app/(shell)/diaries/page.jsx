'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { EmptyState, Skeleton } from '@/components/ui';

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function fmt(d) {
  const dt = new Date(d + 'T00:00:00');
  if (Number.isNaN(dt.getTime())) return { weekday: '', day: d };
  return { weekday: WEEK[dt.getDay()], day: String(dt.getDate()), month: dt.getMonth() + 1 };
}

export default function DiariesPage() {
  const [state, setState] = useState('loading');
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/diaries?limit=50', { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!alive) return;
        setItems(j.data || []);
        setState((j.data || []).length ? 'ready' : 'empty');
      } catch (e) { if (!alive) return; setError(e.message); setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  const first = items[0] ? fmt(items[0].date) : null;

  return (
    <div className="page">
      <div className="page-head">
        <h1>日记</h1>
        <span className="footnote">{first ? `${new Date(items[0].date).getFullYear()} 年 ${first.month} 月` : '数据来自本地后端'}</span>
      </div>

      {state === 'loading' ? <div className="grid">{[1, 2, 3, 4].map((i) => <Skeleton key={i} card />)}</div> : null}
      {state === 'error' ? <EmptyState title="日记加载失败" desc={error} actionLabel="重试" actionHref="/diaries" /> : null}
      {state === 'empty' ? <EmptyState title="还没有日记" desc="后端 /v1/diaries 暂无数据" actionLabel="刷新" actionHref="/diaries" /> : null}

      {state === 'ready' ? (
        <div className="diary-grid">
          {items.map((d) => {
            const f = fmt(d.date);
            return (
              <Link key={d.date} href={'/diary/' + d.date} className="diary-card">
                <div className="date-badge">
                  <span className="weekday">{f.weekday}</span>
                  <span className="daynum">{f.day}</span>
                </div>
                <div className="row-title">{d.title}</div>
                <div className="small">{(d.diary || '').replace(/\n+/g, ' ').slice(0, 90)}</div>
              </Link>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
