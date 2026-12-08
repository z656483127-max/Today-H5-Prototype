'use client';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Skeleton } from '@/components/ui';
import TaskResult from '@/components/tomorrow/TaskResult';
import {taskGet} from '@/lib/tomorrowClient';

// 任务详情（OWN 只读投影）：四态 loading/error/notfound/ready。
// 增强：plan 任务展示执行/处置两轴、成果事项、待确认、证据来源、taskId·runId 关联（TaskResult）。
// error 可重试；404 如实展示；刷新后读回同一对象。
export default function TaskDetailPage() {
  const { taskId } = useParams();
  const [state, setState] = useState('loading');
  const [task, setTask] = useState(null);
  const [err, setErr] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setState('loading');
    setErr('');
    (async () => {
      try {
        const r = await taskGet(taskId);
        if (r.status === 404) { if (alive) { setTask(null); setState('notfound'); } return; }
        if (!r.ok) throw new Error(r.message || r.error || ('HTTP ' + r.status));
        if (!r.task || r.task.id !== taskId) throw new Error('任务详情响应不完整');
        const j = {data:r.task};
        if (!alive) return;
        setTask(j.data);
        setState('ready');
      } catch (e) { if (alive) { setErr(String(e)); setState('error'); } }
    })();
    return () => { alive = false; };
  }, [taskId, reloadKey]);

  const isPlan = task && task.taskType === 'plan';
  const files = (task && task.outputFiles) || [];
  const hasResult = task && task.result && (Array.isArray(task.result.items) || task.result.title);

  return (
    <div className="page">
      <div className="page-head">
        <h1>任务详情</h1>
        <Link className="pill" href="/tasks">← 返回列表</Link>
      </div>
      {state === 'loading' ? <Skeleton card /> : null}
      {state === 'notfound' ? (
        <div className="empty-box tall">
          <div className="empty-title">任务不存在</div>
          <div className="empty-desc">id: {taskId}</div>
          <Link className="pill" href="/tasks" style={{ marginTop: 8 }}>返回列表</Link>
        </div>
      ) : null}
      {state === 'error' ? (
        <div className="card">
          <div className="small">加载失败：{err}</div>
          <button className="pill primary" style={{ marginTop: 8 }} onClick={() => setReloadKey((k) => k + 1)}>重试</button>
        </div>
      ) : null}
      {state === 'ready' && task ? (
        <div className="card">
          <div className="card-top">
            <span className="tag accent">{isPlan ? '行动清单' : (task.taskType || '任务')}</span>
            <span className="footnote">{task.id}</span>
          </div>
          <div className="row-title" style={{ marginTop: 8 }}>{task.name}</div>
          <div className="small" style={{ marginTop: 4 }}>原始状态：{task.status} · 类型：{task.taskType}</div>

          {isPlan || hasResult ? (
            <TaskResult result={task.result} taskId={task.id} executionStatus={task.status} disposition={task.disposition} progress={task.progress} />
          ) : (
            <div className="small" style={{ marginTop: 12 }}>非行动清单任务（无结构化成果，仅展示产物）</div>
          )}

          {files.length ? (
            <div className="list-wrap" style={{ marginTop: 12 }}>
              <div className="small">产物 {files.length} 个</div>
              {files.map((f, i) => (
                <div className="row-item" key={i}>
                  <div className="row-main">
                    <div className="row-title">{f.filename || f.title || f.name}</div>
                    <div className="small">{f.url ? '有产物 URL' : '无 URL'}</div>
                  </div>
                  <span className="tag">{f.type || 'file'}</span>
                </div>
              ))}
            </div>
          ) : null}

          <div className="footnote" style={{ marginTop: 12 }}>
            注：字段来自 /api/tomorrow/tasks/[taskId]（OWN 投影）；Today 详情独有字段未还原（UNKNOWN）
          </div>
        </div>
      ) : null}
    </div>
  );
}
