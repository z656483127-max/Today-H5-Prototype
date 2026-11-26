'use client';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Skeleton } from '@/components/ui';

// 任务详情（OWN 只读投影）：四态 loading/error/notfound/ready
export default function TaskDetailPage() {
  const { taskId } = useParams();
  const [state, setState] = useState('loading');
  const [task, setTask] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/tasks/' + encodeURIComponent(taskId), { cache: 'no-store' });
        if (r.status === 404) { if (alive) setState('notfound'); return; }
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!alive) return;
        setTask(j.data);
        setState('ready');
      } catch (e) { if (alive) setErr(String(e)); setState('error'); }
    })();
    return () => { alive = false; };
  }, [taskId]);

  const files = (task && task.outputFiles) || [];
  return (
    <div className="page">
      <div className="page-head">
        <h1>任务详情</h1>
        <Link className="pill" href="/tasks">← 返回列表</Link>
      </div>
      {state === 'loading' ? <Skeleton card /> : null}
      {state === 'notfound' ? <div className="empty-box tall"><div className="empty-title">任务不存在</div><div className="empty-desc">id: {taskId}</div></div> : null}
      {state === 'error' ? <div className="card"><div className="small">加载失败：{err}</div></div> : null}
      {state === 'ready' && task ? (
        <div className="card">
          <div className="card-top"><span className="tag accent">OWN 投影</span><span className="footnote">{task.id}</span></div>
          <div className="row-title" style={{ marginTop: 8 }}>{task.name}</div>
          <div className="small" style={{ marginTop: 4 }}>{task.status} · {task.taskType}</div>
          <div className="small" style={{ marginTop: 4 }}>产物 {files.length} 个</div>
          {files.length ? (
            <div className="list-wrap" style={{ marginTop: 8 }}>
              {files.map((f, i) => (
                <div className="row-item" key={i}>
                  <div className="row-main"><div className="row-title">{f.filename || f.title || f.name}</div><div className="small">{f.url ? '有产物 URL' : '无 URL'}</div></div>
                  <span className="tag">{f.type || 'file'}</span>
                </div>
              ))}
            </div>
          ) : null}
          <div className="footnote" style={{ marginTop: 8 }}>注：字段来自 /api/tasks 列表（OWN 投影）；Today 详情独有字段未还原（UNKNOWN）</div>
        </div>
      ) : null}
    </div>
  );
}