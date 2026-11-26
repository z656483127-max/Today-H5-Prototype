'use client';
import { MODELS } from '@/lib/fake';
import { useState } from 'react';

export default function ModelPage() {
  const [cur, setCur] = useState(MODELS.find((m) => m.current)?.id || 'glm-5.3-flash');
  return (
    <div className="page">
      <div className="page-head"><h1>模型</h1><span className="footnote">倍率越高消耗越快；带「免费」的对话与任务执行不扣额度</span></div>
      <div className="muted-label">Today 提供</div>
      <div className="list-wrap">
        {MODELS.map((m) => (
          <button key={m.id} className={`row-item model-row ${cur === m.id ? 'selected' : ''}`} onClick={() => setCur(m.id)}>
            <div className="row-main">
              <div className="row-title">{m.name} {m.pro ? <span className="tag">Pro</span> : null}</div>
              <div className="small">消耗 {m.multiplier} 倍{m.free ? ' | 对话、任务执行免费' : ''}{m.note ? ' | ' + m.note : ''}</div>
            </div>
            <span className={`radio ${cur === m.id ? 'on' : ''}`} />
          </button>
        ))}
      </div>
    </div>
  );
}
