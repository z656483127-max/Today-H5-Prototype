'use client';
import { useEffect, useState } from 'react';

// EVIDENCE: A -- 数据来自实测 /v1/agents/default（agentName/aboutMe/agentCharacter）
export default function AgentProfileCard() {
  const [state, setState] = useState('loading');
  const [agent, setAgent] = useState(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/agent', { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!alive) return;
        setAgent(j);
        setState(j && j.agentName ? 'ready' : 'empty');
      } catch (e) { if (!alive) return; setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  if (state === 'loading') return <div className="card"><div className="small">助理档案加载中…</div></div>;
  if (state === 'error') return <div className="card"><div className="small">助理档案加载失败（/api/agent）</div></div>;
  if (state === 'empty') return <div className="card"><div className="small">暂无助理档案</div></div>;

  const character = agent.agentCharacter || '';
  return (
    <div className="card" style={{ textAlign: 'left' }}>
      <div className="card-top">
        <span className="tag accent">助理档案 · 真实数据</span>
        <span className="footnote">/v1/agents/default</span>
      </div>
      <div className="row-title" style={{ marginTop: 6 }}>{agent.agentName}</div>
      <div className="small" style={{ marginTop: 4 }}>{agent.aboutMe}</div>
      {character ? (
        <>
          <div className="small" style={{ marginTop: 8, whiteSpace: 'pre-wrap' }}>
            {open ? character : character.slice(0, 60) + (character.length > 60 ? '…' : '')}
          </div>
          <button className="pill" style={{ marginTop: 8 }} onClick={() => setOpen(!open)}>{open ? '收起性格设定' : '展开性格设定'}</button>
        </>
      ) : null}
    </div>
  );
}
