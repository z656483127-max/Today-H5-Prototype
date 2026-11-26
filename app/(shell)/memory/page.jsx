'use client';
import { useState } from 'react';
import { useDemo, useUiState, read, write } from '@/lib/demo';
import { EmptyState, Skeleton } from '@/components/ui';

const domainMap = { work:'工作', life:'生活', health:'健康', projects:'项目', people:'人物' };

export default function MemoryPage() {
  const state = useUiState();
  const [d] = useDemo();
  const [text, setText] = useState('');
  const del = (id) => { const s = read(); s.memories = s.memories.filter((m) => m.id !== id); write(s); };
  return (
    <div className="page">
      <div className="page-head"><h1>记忆</h1><span className="footnote">AI 记住的关于你的事 · {d.memories.length} 条</span></div>
      <div className="inline-add">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="手动添加一条记忆，例如：我每天 9 点看日报" />
        <button className="pill primary" onClick={() => { if (text.trim()) { const s = read(); s.memories = [{ id: 'm'+Date.now(), domain:'work', kind:'preference', content: text.trim(), createdAt: new Date().toISOString().slice(0,10) }, ...s.memories]; write(s); setText(''); } }}>添加</button>
      </div>
      {state === 'loading' ? <Skeleton lines={5} /> : state === 'empty' || !d.memories.length ? (
        <EmptyState title="还没有记忆" desc="聊天时会自动抽取，也可以手动添加一条" />
      ) : (
        <div className="list-wrap">
          {d.memories.map(m => (
            <div key={m.id} className="row-item">
              <div className="row-main">
                <div className="row-title">{m.content}</div>
                <div className="small">{domainMap[m.domain] || m.domain} · {m.createdAt}</div>
              </div>
              <button className="pill" onClick={() => del(m.id)}>删除</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
