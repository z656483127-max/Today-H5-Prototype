'use client';
import { USAGE, PLANS } from '@/lib/fake';
import { actions, useDemo } from '@/lib/demo';

export default function SubscriptionPage() {
  const [d] = useDemo();
  const cur = d.plan || 'pro';
  return (
    <div className="page">
      <div className="page-head"><h1>用量</h1><span className="footnote">按订阅周期刷新</span></div>

      <div className="card usage-top">
        <div className="usage-head">
          <span className="muted-label">剩余</span>
          <span className="tag">按月刷新</span>
        </div>
        <div className="usage-big">{USAGE.remaining}%</div>
        <div className="usage-track"><div style={{ width: USAGE.remaining + '%' }} /></div>
        <div className="small">已使用 {USAGE.used}%</div>
      </div>

      <div className="row-item reset-row">
        <div className="row-main">
          <div className="row-title">重置用量</div>
          <div className="small">可用重置 {USAGE.resetLeft} 次</div>
        </div>
        <button className="pill" disabled>立即重置</button>
      </div>

      <div className="muted-label">用量明细 ⓘ</div>
      <div className="list-wrap">
        {USAGE.items.map((u) => (
          <div className="row-item" key={u.kind}>
            <div className="row-main">
              <div className="row-title">{u.kind}</div>
              <div className="small">{u.free ? '免费' : u.freeByModel ? '使用指定模型免费' : ''}</div>
            </div>
            {u.free ? <span className="tag free">免费</span> : <span className="usage-pct">{u.used}%</span>}
          </div>
        ))}
      </div>

      <h2 style={{ fontSize: 14, margin: '20px 0 8px' }}>套餐</h2>
      <div className="grid cols-2">
        {PLANS.map((p) => (
          <div key={p.id} className={`card plan ${cur === p.id ? 'on' : ''}`}>
            <div className="row-title">{p.name} {cur === p.id ? <span className="tag">当前</span> : null}</div>
            <div className="plan-price">{p.price}</div>
            <div className="small">{p.features.join(' · ')}</div>
            {cur !== p.id && p.id !== 'free' ? <button className="pill primary" onClick={() => actions.upgrade(p.id)}>升级</button> : null}
          </div>
        ))}
      </div>
    </div>
  );
}
