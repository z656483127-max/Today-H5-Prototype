'use client';
import { DEVICES } from '@/lib/fake';

export default function DevicesPage() {
  return (
    <div className="page">
      <div className="page-head"><h1>连接设备</h1><span className="footnote">本机、云电脑、手机都可以接进来</span></div>
      <div className="muted-label">已连接的设备</div>
      <div className="list-wrap">
        {DEVICES.connected.map((d) => (
          <div className="row-item" key={d.id}>
            <span className="dev-icon">{d.icon}</span>
            <div className="row-main">
              <div className="row-title">{d.name}</div>
              <div className="small ok">● {d.status}</div>
            </div>
            {d.more ? <button className="icon-btn">⋯</button> : null}
          </div>
        ))}
      </div>
      <div className="muted-label" style={{ marginTop: 18 }}>连接更多设备</div>
      <div className="list-wrap">
        {DEVICES.more.map((d) => (
          <div className="row-item" key={d.id}>
            <div className="row-main"><div className="row-title">{d.name}</div></div>
            <span className="chev">›</span>
          </div>
        ))}
      </div>
    </div>
  );
}
