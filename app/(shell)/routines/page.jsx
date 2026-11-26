'use client';
import { useState } from 'react';
import { actions, useDemo, useUiState } from '@/lib/demo';
import { EmptyState, Skeleton } from '@/components/ui';

const map = { active:'进行中', paused:'已暂停', closed:'已关闭' };

export default function RoutinesPage() {
  const state = useUiState();
  const [d] = useDemo();
  const [title, setTitle] = useState('每天 09:00 早间简报');
  return (
    <div className="page">
      <div className="page-head"><h1>例程</h1><span className="footnote">定时自动运行的任务</span></div>
      <div className="inline-add">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：每天早上 9 点给我日报" />
        <button className="pill primary" onClick={() => { actions.addRoutine(title, title.includes('9') ? '每天 09:00' : '自定义'); }}>新建例程</button>
      </div>
      {state === 'loading' ? <Skeleton lines={4} /> : state === 'empty' || !d.routines.length ? (
        <EmptyState title="还没有例程" desc="试试：每天早上 9 点给我日报" />
      ) : (
        <div className="list-wrap">
          {d.routines.map(r => (
            <div key={r.id} className="row-item">
              <div className="row-main">
                <div className="row-title">{r.title}</div>
                <div className="small">{r.schedule}</div>
              </div>
              <span className={`tag ${r.status === 'active' ? 'running' : r.status === 'paused' ? 'waiting_user' : 'done'}`}>{map[r.status]}</span>
              <button className="pill" onClick={() => actions.toggleRoutine(r.id)}>{r.status === 'active' ? '暂停' : '启用'}</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
