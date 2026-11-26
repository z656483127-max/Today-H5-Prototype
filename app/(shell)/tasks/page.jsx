'use client';
import { useState } from 'react';
import { actions, useDemo, useUiState } from '@/lib/demo';
import { EmptyState, Progress, Skeleton } from '@/components/ui';

const map = { queued:'排队中', running:'进行中', waiting_user:'等待你回复', done:'已完成', failed:'失败' };

export default function TasksPage() {
  const state = useUiState();
  const [d] = useDemo();
  const [title, setTitle] = useState('');
  const add = () => { if (title.trim()) { actions.addTask(title.trim()); setTitle(''); } };
  return (
    <div className="page">
      <div className="page-head"><h1>任务</h1><span className="footnote">共 {d.tasks.length} 个</span></div>
      <div className="inline-add">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="新建任务标题，例如：整理会议纪要" onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="pill primary" onClick={add}>新建任务</button>
      </div>
      {state === 'loading' ? <Skeleton lines={4} /> : state === 'empty' || !d.tasks.length ? (
        <EmptyState title="还没有任务" desc="在聊天里说「帮我创建一个任务：…」或点上方新建" />
      ) : (
        <div className="list-wrap">
          {d.tasks.map(t => (
            <div key={t.id} className="row-item">
              <div className="row-main">
                <div className="row-title">{t.title}</div>
                <div className="small">{map[t.status]} · {t.due}</div>
                <Progress value={t.status === 'done' ? 100 : t.progress} />
              </div>
              <span className={`tag ${t.status}`}>{map[t.status]}</span>
              <button className="pill" onClick={() => actions.toggleTask(t.id)}>{t.status === 'done' ? '重开' : '完成'}</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
