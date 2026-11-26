'use client';
import { useEffect, useState } from 'react';

// EVIDENCE: A -- 数据来自实测 /v1/bff/profile（me/counters/sections）
export default function ProfileStatsCard() {
  const [state, setState] = useState('loading');
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/bff/profile', { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!alive) return;
        setData(j); setState('ready');
      } catch (e) { if (!alive) return; setState('error'); }
    })();
    return () => { alive = false; };
  }, []);

  if (state === 'loading') return <div className="card"><div className="small">档案统计加载中…</div></div>;
  if (state === 'error' || !data) return <div className="card"><div className="small">档案统计加载失败（/api/bff/profile）</div></div>;

  const me = (data.me && data.me.profile) || {};
  const c = data.counters || {};
  const diaries = (data.sections && data.sections.diaries && data.sections.diaries.items) || [];
  const devices = (data.sections && data.sections.devices && data.sections.devices.items) || [];
  const rows = [
    ['昵称', me.preferredName || '—'],
    ['技能', c.skills != null ? c.skills + ' 个' : '—'],
    ['连接器', c.connectors != null ? c.connectors + ' 个' : '—'],
    ['自动化', c.automations != null ? c.automations + ' 个' : '—'],
    ['渠道', c.channels != null ? c.channels + ' 个' : '—'],
    ['设备', devices.length + ' 台'],
    ['日记', diaries.length + ' 篇（近期）'],
    ['引导', data.me && data.me.onboarding && data.me.onboarding.finished ? '已完成' : '未完成'],
  ];
  return (
    <div className="card" style={{ textAlign: 'left' }}>
      <div className="card-top">
        <span className="tag accent">档案统计 · 真实数据</span>
        <span className="footnote">/v1/bff/profile</span>
      </div>
      <div className="numgrid" style={{ gridTemplateColumns: 'repeat(2, 1fr)', marginTop: 10 }}>
        {rows.map(([k, v]) => (
          <div className="numgrid-item" key={k}>
            <div className="numgrid-n">{k}</div>
            <div className="numgrid-k">{v}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
