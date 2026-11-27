'use client';
import { useState } from 'react';
import { actions, useDemo } from '@/lib/demo';
import AgentProfileCard from '@/components/AgentProfileCard';
import ProfileStatsCard from '@/components/ProfileStatsCard';

export default function ProfilePage() {
  const [d] = useDemo();
  const [name, setName] = useState('');
  const [userName, setUserName] = useState('');
  const agent = d.agent;
  const save = () => actions.saveAgent({ name: name || agent.name, userName: userName || agent.userName });
  return (
    <div className="page">
      <div className="page-head"><h1>我的</h1><span className="footnote">助手人设与关系</span></div>
      <div className="card" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="tag accent">规则演示（模拟生成）</span>
        <span className="tag">真实模型：未接入</span>
        <span className="tag">观察/外部动作：关闭</span>
        <a className="link-like" href="/tomorrow">功能验证页 /tomorrow</a>
      </div>
      <div className="card" style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
        <div className="avatar lg">🫧</div>
        <div style={{ flex: 1 }}>
          <div className="row-title">{agent.name}</div>
          <div className="small">关系度 {agent.rapport.points} · {agent.rapport.level}（下一阶段：{agent.rapport.nextLevel}）</div>
        </div>
      </div>
      <div style={{ marginTop: 12 }}><AgentProfileCard /></div>
      <div style={{ marginTop: 12 }}><ProfileStatsCard /></div>
      <h2 style={{ fontSize: 14, margin: '18px 0 8px' }}>性格档位</h2>
      <div className="grid cols-2">
        {agent.characters.map(c => (
          <div key={c.id} className={`card character ${c.id === agent.character ? 'on' : ''}`} onClick={() => actions.saveAgent({ character: c.id })}>
            <div className="row-title">{c.label} {c.id === agent.character ? <span className="tag">当前</span> : null}</div>
            <div className="small">{c.desc}</div>
          </div>
        ))}
      </div>
      <h2 style={{ fontSize: 14, margin: '18px 0 8px' }}>更多</h2>
      <div className="grid cols-2">
        <a className="card entry" href="/health"><div className="row-title">健康</div><div className="small">睡眠、恢复、活动</div></a>
        <a className="card entry" href="/diaries"><div className="row-title">日记</div><div className="small">每天自动记下的片段</div></a>
        <a className="card entry" href="/calendar"><div className="row-title">日程</div><div className="small">今天与接下来的安排</div></a>
        <a className="card entry" href="/browser"><div className="row-title">浏览器</div><div className="small">让 AI 帮你操作网页</div></a>
      </div>
      <h2 style={{ fontSize: 14, margin: '18px 0 8px' }}>账号</h2>
      <div className="form">
        <div className="field"><label>称呼</label><input type="text" defaultValue={agent.userName} onChange={(e) => setUserName(e.target.value)} /></div>
        <div className="field"><label>助手名字</label><input type="text" defaultValue={agent.name} onChange={(e) => setName(e.target.value)} /></div>
        <div><button className="pill primary" onClick={save}>保存</button></div>
      </div>
    </div>
  );
}
