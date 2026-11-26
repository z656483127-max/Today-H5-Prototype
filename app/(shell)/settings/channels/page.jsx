'use client';
import { CHANNELS_LIVE } from '@/lib/fake';

export default function ChannelsPage() {
  return (
    <div className="page">
      <div className="page-head"><h1>连接聊天工具</h1></div>
      <div className="row-item">
        <div className="row-main">
          <div className="row-title">默认聊天工具</div>
          <div className="small">主动消息也会在这里推送给你</div>
        </div>
        <span className="pill">微信 ▾</span>
      </div>
      <div className="muted-label" style={{ marginTop: 16 }}>已连接</div>
      <div className="list-wrap">
        {CHANNELS_LIVE.connected.map((c) => (
          <div className="row-item" key={c.id}>
            <span className="dev-icon">{c.icon}</span>
            <div className="row-main">
              <div className="row-title">{c.name}</div>
              <div className="small">{c.desc}</div>
            </div>
            <span className="ok">✓</span>
          </div>
        ))}
      </div>
    </div>
  );
}
