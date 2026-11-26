'use client';
import Link from 'next/link';
import { FLOWS, reset, useDemo } from '@/lib/demo';

export default function DemoPage() {
  const [d] = useDemo();
  const done = d.flows || {};
  return (
    <div className="page">
      <div className="page-head"><h1>演示导览（8 条主流程）</h1>
        <button className="pill" style={{ marginLeft: 'auto' }} onClick={() => reset()}>重置演示数据</button>
      </div>
      <p className="footnote">按顺序点一遍即可验收；打勾的状态会随你的操作自动记录。</p>
      <div className="flow-list">
        {FLOWS.map((f) => (
          <div key={f.key} className={`flow-item ${done[f.key] ? 'done' : ''}`}>
            <div className="flow-check">{done[f.key] ? '✓' : '○'}</div>
            <div className="row-main">
              <div className="row-title">{f.title}</div>
              <div className="small">{f.desc}</div>
            </div>
            <Link className="pill" href={f.href}>去操作 →</Link>
          </div>
        ))}
      </div>
      <div className="card" style={{ marginTop: 16 }}>
        <div className="tag">提示</div>
        <div className="card-body">每页右上角可切换「正常 / 空 / 加载中」三种状态；聊天用真实 DeepSeek（未配 Key 时自动 mock）。</div>
      </div>
    </div>
  );
}
