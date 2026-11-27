'use client';
import {legacyRead} from '@/lib/tomorrowClient';
import { useEffect, useState } from 'react';
import { EmptyState, Skeleton } from '@/components/ui';

export default function FilesPage() {
  const [state, setState] = useState('loading');
  const [files, setFiles] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await legacyRead('/api/files');
        if (!r.ok) throw new Error(r.message || r.error || ('读取失败（HTTP ' + r.status + '）'));
        const j = r;
        if (!alive) return;
        setFiles(j.data || []);
        setState((j.data || []).length ? 'ready' : 'empty');
      } catch (e) { if (!alive) return; setError(e.message); setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  return (
    <div className="page">
      <div className="page-head"><h1>文件</h1><span className="footnote">{state === 'ready' ? files.length + ' 个产物 · 来自任务输出' : '来自任务输出'}</span></div>
      {state === 'loading' ? <div className="list-wrap">{[1, 2].map((i) => <Skeleton key={i} card />)}</div> : null}
      {state === 'error' ? <EmptyState title="加载失败" desc={error} actionLabel="重试" actionHref="/files" /> : null}
      {state === 'empty' ? <EmptyState title="还没有文件" desc="任务产生的产物会出现在这里" actionLabel="刷新" actionHref="/files" /> : null}
      {state === 'ready' ? (
        <div className="list-wrap">
          {files.map((f, i) => (
            <div className="row-item" key={f.url || i}>
              <div className="row-main">
                <div className="row-title">{f.title || f.filename}</div>
                <div className="small">{(f.taskName || '') + (f.sizeBytes ? ' · ' + Math.round(f.sizeBytes / 1024) + 'KB' : '') + (f.type ? ' · ' + f.type : '')}</div>
              </div>
              <a className="pill" href={f.url} target="_blank" rel="noreferrer">打开</a>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
