'use client';
import { actions, useDemo } from '@/lib/demo';

export default function ConnectorsPage() {
  const [d] = useDemo();
  return (
    <div className="page">
      <div className="page-head"><h1>连接应用</h1><span className="footnote">连上之后，它才能读你的日程、邮件和笔记</span></div>
      <div className="list-wrap">
        {d.connectors.map(c => (
          <div key={c.id} className="row-item">
            <div className="row-main">
              <div className="row-title">{c.name}</div>
              <div className="small">{c.category} · {c.desc}</div>
            </div>
            {c.status === 'connected'
              ? <button className="pill" onClick={() => actions.toggleConnector(c.id)}>已连接（点此断开）</button>
              : <button className="pill primary" onClick={() => actions.toggleConnector(c.id)}>连接</button>}
          </div>
        ))}
      </div>
    </div>
  );
}
